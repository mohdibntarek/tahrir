import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

interface Envelope {
  v: 1;
  iv: string;
  ct: string;
  tag: string;
}

function keyFromSecret(secret: string, purpose = ''): Buffer {
  return createHash('sha256').update(purpose ? `${secret}:${purpose}` : secret, 'utf8').digest();
}

/** AES-256-GCM encryption for small stateless cookie payloads. */
export function sealJson(payload: unknown, secret: string, purpose = ''): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFromSecret(secret, purpose), iv);
  const ct = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const envelope: Envelope = {
    v: 1,
    iv: iv.toString('base64url'),
    ct: ct.toString('base64url'),
    tag: tag.toString('base64url'),
  };
  return Buffer.from(JSON.stringify(envelope), 'utf8').toString('base64url');
}

export function openJson<T>(token: string, secret: string, purpose = ''): T | null {
  try {
    const envelope = JSON.parse(Buffer.from(token, 'base64url').toString('utf8')) as Partial<Envelope>;
    if (envelope.v !== 1 || !envelope.iv || !envelope.ct || !envelope.tag) return null;
    const decipher = createDecipheriv('aes-256-gcm', keyFromSecret(secret, purpose), Buffer.from(envelope.iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64url'));
    const plaintext = Buffer.concat([decipher.update(Buffer.from(envelope.ct, 'base64url')), decipher.final()]).toString('utf8');
    return JSON.parse(plaintext) as T;
  } catch {
    return null;
  }
}

export function randomToken(bytes = 24): string {
  return randomBytes(bytes).toString('base64url');
}

export function timingSafeEqualString(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
