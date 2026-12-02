/**
 * Serve a local directory as a regression reference, for one run only.
 *
 * A design reference (a pattern library, a prototype export) is usually a
 * folder in the same repository as the candidate. Serving it here keeps the
 * comparison on the same commit, with no hosting and no host-injected scripts.
 * Read-only by construction: GET and HEAD only, loopback only, and every path
 * must resolve inside the real path of the directory, so traversal and
 * symlinks pointing elsewhere are refused.
 */
import { createServer } from 'node:http';
import { createReadStream, realpathSync, statSync } from 'node:fs';
import { extname, join, sep } from 'node:path';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.map': 'application/json', '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.pdf': 'application/pdf',
};

/**
 * Resolve a URL path to a file inside root, or null when it would leave root.
 *
 * @param {string} root Real path of the served directory.
 * @param {string} pathname Decoded URL path.
 * @returns {{file: string, directory: boolean}|null}
 */
export function resolveStaticPath(root, pathname) {
  if (pathname.includes('\0') || pathname.split('/').some(segment => segment === '..')) return null;
  let file;
  try { file = realpathSync(join(root, pathname)); } catch { return null; }
  if (file !== root && !file.startsWith(root + sep)) return null;
  return { file, directory: statSync(file).isDirectory() };
}

/**
 * Start serving a directory on an ephemeral loopback port.
 *
 * @param {string} directory
 * @returns {Promise<{origin: string, root: string, close: () => Promise<void>}>}
 */
export async function serveDirectory(directory) {
  let root;
  try { root = realpathSync(directory); } catch { throw new Error(`Reference directory not found: ${directory}`); }
  if (!statSync(root).isDirectory()) throw new Error(`Reference directory is not a directory: ${directory}`);

  const server = createServer((request, response) => {
    if (!['GET', 'HEAD'].includes(request.method)) {
      response.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    let url, pathname;
    try {
      url = new URL(request.url, 'http://127.0.0.1');
      pathname = decodeURIComponent(url.pathname);
    } catch {
      response.writeHead(400).end();
      return;
    }
    const resolved = resolveStaticPath(root, pathname);
    if (!resolved) {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
      return;
    }
    // Directories behave as static hosts do: redirect to the slashed path, then serve index.html.
    if (resolved.directory && !url.pathname.endsWith('/')) {
      response.writeHead(301, { Location: url.pathname + '/' + url.search }).end();
      return;
    }
    const target = resolved.directory ? resolveStaticPath(root, join(pathname, 'index.html')) : resolved;
    if (!target || target.directory) {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
      return;
    }
    response.writeHead(200, { 'Content-Type': TYPES[extname(target.file).toLowerCase()] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
    if (request.method === 'HEAD') { response.end(); return; }
    createReadStream(target.file).pipe(response);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  return {
    origin: `http://127.0.0.1:${port}`,
    root,
    close: () => new Promise(resolve => { server.closeAllConnections?.(); server.close(() => resolve()); }),
  };
}
