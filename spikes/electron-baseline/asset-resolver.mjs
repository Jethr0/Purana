// SPDX-License-Identifier: AGPL-3.0-or-later
// The `purana-asset://` resolver: serves world images, confined to the world folder like the Tauri shell's.
import { readFile, realpath, stat } from 'node:fs/promises';
import { join, sep } from 'node:path';

const TYPES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
};

const notFound = () => ({ status: 404, contentType: 'text/plain', body: new Uint8Array(0) });

/**
 * Serves the URL path (`/assets/pic.png`, percent-encoded) from `root`. Every failure is an empty 404 so
 * nothing about the file system leaks. Decodes first, then confines: no `..`, absolute paths,
 * backslashes or NULs, and the real path (symlinks resolved) must stay inside the real root.
 */
export async function serveAsset(root, uriPath) {
  if (!root) return notFound();
  let rel;
  try {
    rel = decodeURIComponent(uriPath.startsWith('/') ? uriPath.slice(1) : uriPath);
  } catch {
    return notFound();
  }
  if (rel === '' || rel.startsWith('/') || rel.includes('\\') || rel.includes('\0')) return notFound();
  if (rel.split('/').some((s) => s === '..' || s === '')) return notFound();
  try {
    const realRoot = await realpath(root);
    const abs = await realpath(join(realRoot, ...rel.split('/')));
    if (!abs.startsWith(realRoot.endsWith(sep) ? realRoot : realRoot + sep)) return notFound();
    if (!(await stat(abs)).isFile()) return notFound();
    const ext = rel.slice(rel.lastIndexOf('.') + 1).toLowerCase();
    return { status: 200, contentType: TYPES[ext] ?? 'application/octet-stream', body: await readFile(abs) };
  } catch {
    return notFound();
  }
}
