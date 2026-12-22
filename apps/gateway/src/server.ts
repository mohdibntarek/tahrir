import { lstat, readFile, realpath } from 'node:fs/promises';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { dirname, extname, resolve, sep } from 'node:path';
import { serve } from '@hono/node-server';
import { createApp } from './app';
import { loadConfig } from './config';

function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return normalized === '127.0.0.1' || normalized === 'localhost' || normalized === '::1';
}

const config = loadConfig();
const port = Number.parseInt(process.env.PORT ?? '8787', 10);
const hostname = (process.env.HOST ?? '').trim() || '127.0.0.1';
const oauth = Boolean(config.githubClientId && config.githubClientSecret);
const publicHostname = new URL(config.publicUrl).hostname;
function isLoopbackOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    return isLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
}

if (!oauth && config.githubToken && (!isLoopbackHost(hostname) || !isLoopbackHost(publicHostname))) {
  console.error('Refusing to bind trusted token sign-in to a non-loopback host or public URL. Use GitHub OAuth for public review.');
  process.exit(1);
}
if (config.enableLocalPreview && (!isLoopbackHost(hostname) || !isLoopbackHost(publicHostname) || !config.allowedOrigins.every(isLoopbackOrigin))) {
  console.error(
    'Refusing to enable local Quarto preview on a non-loopback host/public URL or with non-loopback allowed book origins. Local Quarto is localhost-only; use static previews for public deployments.',
  );
  process.exit(1);
}
const app = createApp(config);

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.ipynb': 'application/json; charset=utf-8',
  '.qmd': 'text/markdown; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.webp': 'image/webp',
  '.txt': 'text/plain; charset=utf-8',
};

let staticRoot: { root: string; realRoot: string } | null = null;
if (config.staticDir) {
  try {
    const root = resolve(config.staticDir);
    const realRoot = realpathSync(root);
    if (root === dirname(root) || realRoot === dirname(realRoot)) throw new Error('filesystem root');
    if (!statSync(realRoot).isDirectory()) throw new Error('not a directory');
    if (existsSync(`${realRoot}${sep}.git`) || existsSync(`${realRoot}${sep}_quarto.yml`)) {
      throw new Error('source/configuration directory');
    }
    staticRoot = { root, realRoot };
  } catch {
    console.error(`Static directory is missing, invalid, or looks like a source tree: ${config.staticDir}`);
    process.exit(1);
  }
}

if (staticRoot) {
  const { realRoot } = staticRoot;
  app.get('*', async (c) => {
    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(c.req.url).pathname);
    } catch {
      return c.text('Bad request', 400);
    }
    if (pathname.includes('\0') || pathname.includes('\\')) return c.text('Not found', 404);
    if (pathname.endsWith('/')) pathname += 'index.html';
    const segments = pathname.split('/');
    if (segments.some((segment) => segment === '.' || segment === '..' || segment.startsWith('.'))) {
      return c.text('Not found', 404);
    }
    const candidate = resolve(realRoot, `.${pathname}`);
    if (candidate !== realRoot && !candidate.startsWith(`${realRoot}${sep}`)) return c.text('Not found', 404);
    try {
      const info = await lstat(candidate);
      if (!info.isFile()) return c.text('Not found', 404);
      const realTarget = await realpath(candidate);
      if (realTarget !== candidate || (realTarget !== realRoot && !realTarget.startsWith(`${realRoot}${sep}`))) {
        return c.text('Not found', 404);
      }
      const data = await readFile(realTarget);
      // Book pages host the review window and its submit dialog. Allow framing by
      // the same origin only, so other sites cannot overlay decoys on it.
      c.header('X-Frame-Options', 'SAMEORIGIN');
      c.header('Content-Security-Policy', "frame-ancestors 'self'");
      return c.body(data, 200, {
        'Content-Type': MIME[extname(realTarget).toLowerCase()] ?? 'application/octet-stream',
        'Cache-Control': pathname.startsWith('/review/') ? 'no-cache' : 'public, max-age=300',
      });
    } catch {
      return c.text('Not found', 404);
    }
  });
}

serve({ fetch: app.fetch, port, hostname }, (info) => {
  const tokenAuth = !oauth && Boolean(config.githubToken);
  console.log(`Tahrir demo/gateway listening on http://${hostname}:${info.port}`);
  console.log(
    `GitHub login: ${oauth ? 'OAuth' : tokenAuth ? 'trusted token (loopback/local only)' : 'not configured (manual handoff only)'}`,
  );
  const preview = config.enableLocalPreview ? 'Local Quarto (localhost only)' : 'disabled (no code execution / static previews)';
  console.log(`Local preview: ${preview}`);
  if (staticRoot) console.log(`Serving static book from ${staticRoot.realRoot}`);
  console.log(`Allowed book origins: ${config.allowedOrigins.join(', ')}`);
  console.log(`Allowed repositories: ${config.allowedRepos.join(', ') || '(none)'}`);
});
