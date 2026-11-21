// SPDX-License-Identifier: AGPL-3.0-or-later
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { serveAsset } from '../asset-resolver.mjs';

let dir: string;
let world: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'purana-asset-test-'));
  world = join(dir, 'world');
  mkdirSync(join(world, 'assets'), { recursive: true });
  writeFileSync(join(world, 'assets/pic.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  writeFileSync(join(world, 'assets/my pic.JPG'), Buffer.from([1, 2, 3]));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const notFound = (r: { status: number; body: Uint8Array }) => r.status === 404 && r.body.length === 0;

describe('serveAsset', () => {
  it('serves a file inside the world with its content type', async () => {
    const ok = await serveAsset(world, '/assets/pic.png');
    expect([ok.status, ok.contentType]).toEqual([200, 'image/png']);
    expect([...ok.body]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    const spaced = await serveAsset(world, '/assets/my%20pic.JPG');
    expect([spaced.status, spaced.contentType]).toEqual([200, 'image/jpeg']);
  });

  it('answers every escape or miss with an empty 404', async () => {
    for (const bad of [
      '/../x', '/%2e%2e/x', '/assets/%2E%2E/%2e%2e/x', '/assets/..%2Fpic.png', '/assets/missing.png',
      '/assets', '/', '', '/assets%5Cpic.png', '/assets\\pic.png', '/%00', '/%ff', '//etc/passwd', '/%2Fetc/passwd',
    ]) {
      expect(notFound(await serveAsset(world, bad)), bad).toBe(true);
    }
    expect(notFound(await serveAsset(undefined, '/assets/pic.png'))).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('refuses symlinks that leave the world', async () => {
    const outside = join(dir, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 's.png'), 'secret');
    symlinkSync(outside, join(world, 'link'));
    symlinkSync(join(outside, 's.png'), join(world, 's.png'));
    expect(notFound(await serveAsset(world, '/link/s.png'))).toBe(true);
    expect(notFound(await serveAsset(world, '/s.png'))).toBe(true);
  });

  it('maps extensions to content types', async () => {
    for (const [name, ct] of [['a.svg', 'image/svg+xml'], ['a.webp', 'image/webp'], ['a.gif', 'image/gif'], ['a.bin', 'application/octet-stream']]) {
      writeFileSync(join(world, name!), 'x');
      expect((await serveAsset(world, `/${name}`)).contentType, name).toBe(ct);
    }
  });
});
