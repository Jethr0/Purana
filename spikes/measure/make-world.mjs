#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Writes a synthetic measurement world: generateWorld({ seed: 1, entries }) plus assets/probe.png.
// Usage: node spikes/measure/make-world.mjs --entries <n> --out <dir>
// Node cannot run core's TypeScript source directly (its `.js` specifiers name `.ts` files), so this
// builds packages/core with `tsc -b` (incremental, fast when up to date) and imports its dist.
import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { crc32, deflateSync } from 'node:zlib';

const { values } = parseArgs({ options: { entries: { type: 'string' }, out: { type: 'string' } } });
const entries = Number(values.entries);
if (!Number.isInteger(entries) || entries < 0 || !values.out) {
  console.error('Usage: node spikes/measure/make-world.mjs --entries <n> --out <dir>');
  process.exit(64);
}
const out = resolve(values.out);
if (existsSync(out) && readdirSync(out).length > 0) {
  console.error(`Refusing to write into a non-empty folder: ${out}`);
  process.exit(1);
}

const require = createRequire(import.meta.url);
const core = resolve(import.meta.dirname, '../../packages/core');
const build = spawnSync(process.execPath, [require.resolve('typescript/bin/tsc'), '-b', core], { stdio: 'inherit' });
if (build.status !== 0) process.exit(build.status ?? 1);
const { generateWorld } = await import('@purana/core/testing');

/** A valid 16×16 RGBA PNG: a diagonal two-colour pattern. */
function probePng() {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const size = 16;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, 6, 0, 0, 0], 8); // 8-bit depth, RGBA, deflate, no filter, no interlace
  const rows = Buffer.alloc(size * (1 + size * 4));
  for (let y = 0; y < size; y++) {
    const row = y * (1 + size * 4); // first byte of each row: filter type 0
    for (let x = 0; x < size; x++) rows.set(x > y ? [0x2a, 0x6f, 0x97, 0xff] : [0xe0, 0xc0, 0x60, 0xff], row + 1 + x * 4);
  }
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([signature, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

const files = { ...generateWorld({ seed: 1, entries }), 'assets/probe.png': probePng() };
for (const [path, data] of Object.entries(files)) {
  const abs = join(out, path);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, data);
}
console.log(`Wrote ${Object.keys(files).length} files (${entries} entries) to ${out}`);
