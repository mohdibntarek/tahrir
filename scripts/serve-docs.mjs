#!/usr/bin/env bun
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join, extname, resolve, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDocs } from './build-docs.mjs';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

export function createDocsRequestHandler(outDir) {
  const outReal = realpathSync(resolve(outDir));
  return (request) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });
    const url = new URL(request.url);
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return new Response('Bad request', { status: 400 });
    }
    if (pathname.includes('\0') || pathname.includes('\\')) return new Response('Not found', { status: 404 });
    const segments = pathname.split('/');
    if (segments.some((segment) => segment === '.' || segment === '..' || segment.startsWith('.'))) {
      return new Response('Not found', { status: 404 });
    }
    if (pathname.endsWith('/')) pathname += 'index.html';
    const target = resolve(outReal, `.${pathname}`);
    if (target !== outReal && !target.startsWith(`${outReal}${sep}`)) return new Response('Not found', { status: 404 });
    try {
      let file = target;
      if (existsSync(file)) {
        const info = lstatSync(file);
        if (info.isSymbolicLink()) return new Response('Not found', { status: 404 });
        if (info.isDirectory()) file = join(file, 'index.html');
      }
      if (!existsSync(file)) return new Response('Not found', { status: 404 });
      const info = lstatSync(file);
      if (info.isSymbolicLink() || !info.isFile()) return new Response('Not found', { status: 404 });
      const realFile = realpathSync(file);
      if (!realFile.startsWith(`${outReal}${sep}`)) return new Response('Not found', { status: 404 });
      return new Response(request.method === 'HEAD' ? null : readFileSync(realFile), {
        headers: {
          'Content-Type': mime[extname(realFile).toLowerCase()] ?? 'application/octet-stream',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
        },
      });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const outDir = join(rootDir, '.docs-site');
  buildDocs({ outDir, basePath: '' });
  const port = Number(process.env.PORT ?? 4173);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer between 1 and 65535');
  Bun.serve({
    port,
    hostname: '127.0.0.1',
    fetch: createDocsRequestHandler(outDir),
  });
  console.log(`Tahrir docs preview: http://localhost:${port}/`);
}
