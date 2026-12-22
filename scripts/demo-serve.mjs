#!/usr/bin/env bun
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const port = process.env.PORT ?? '8787';
const host = process.env.HOST ?? '127.0.0.1';
const publicUrl = process.env.PUBLIC_GATEWAY_URL ?? `http://localhost:${port}`;
if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
  console.error('PORT must be an integer between 1 and 65535');
  process.exit(1);
}
const env = {
  ...process.env,
  HOST: host,
  PORT: port,
  PUBLIC_GATEWAY_URL: publicUrl,
  ALLOWED_BOOK_ORIGINS: process.env.ALLOWED_BOOK_ORIGINS ?? `http://localhost:${port}`,
  ENABLE_LOCAL_PREVIEW: process.env.ENABLE_LOCAL_PREVIEW ?? 'true',
  STATIC_DIR: process.env.STATIC_DIR ?? resolve(root, 'examples/book/_book'),
};
delete env.ALLOW_UNSAFE_TOKEN_MODE;
if (env.COOKIE_SECURE === undefined || env.COOKIE_SECURE === '') delete env.COOKIE_SECURE;
const child = spawn(process.execPath, ['apps/gateway/src/server.ts'], {
  cwd: root,
  env,
  stdio: 'inherit',
});
child.on('error', (error) => {
  console.error(`Unable to start the gateway: ${error.message}`);
  process.exitCode = 1;
});
const stop = () => {
  try {
    child.kill('SIGTERM');
  } catch {
    // Ignore.
  }
};
process.on('SIGINT', () => {
  stop();
  process.exit(0);
});
process.on('SIGTERM', () => {
  stop();
  process.exit(0);
});
child.on('exit', (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0);
});
