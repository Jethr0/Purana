// SPDX-License-Identifier: AGPL-3.0-or-later
// The world harness of the parity suite (spec D-16 item 9). For each world under
// fixtures/parity/worlds/<name>/ (every file except steps.json): load the files into the memory store
// in the FileStore list order (depth-first, UTF-16 order inside each folder), open the index in memory
// with a fixed clock, rebuild and dump to 00-rebuild.jsonl; then apply each step of steps.json, run
// updatePaths with the touched paths and dump to NN-<label>.jsonl; finally sync and dump to
// 99-sync.jsonl. Dumps live in fixtures/parity/dumps/<name>/. With PURANA_PARITY_RECORD=1 this test
// writes the dumps (and the shattered-coast files from sampleWorld()); otherwise it compares.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createNodeDatabase } from '../../../adapter-node/src/index.js';
import { openIndex } from '../../src/index.js';
import { memoryFileStore, sampleWorld, testPlatform } from '../../src/testing/index.js';
import { dumpIndex } from './dump.js';

const root = fileURLToPath(new URL('../../../../fixtures/parity/', import.meta.url));
const record = process.env.PURANA_PARITY_RECORD === '1';
const enc = new TextEncoder();

interface Step {
  label: string;
  op: 'write' | 'rename' | 'remove';
  path: string;
  to?: string;
  content?: string;
}

const utf16 = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Files under `dir` as world-relative POSIX paths, depth-first, each folder's entries in UTF-16 order. */
function listFiles(dir: string, prefix = ''): string[] {
  const out: string[] = [];
  const entries = readdirSync(dir + prefix, { withFileTypes: true }).sort((a, b) => utf16(a.name, b.name));
  for (const e of entries) {
    if (e.isDirectory()) out.push(...listFiles(dir, `${prefix}${e.name}/`));
    else if (prefix !== '' || e.name !== 'steps.json') out.push(prefix + e.name);
  }
  return out;
}

function writeSample(dir: string): void {
  for (const [path, content] of Object.entries(sampleWorld())) {
    mkdirSync(dirname(dir + path), { recursive: true });
    writeFileSync(dir + path, content);
  }
}

function emit(dumpDir: string, name: string, text: string, written: string[]): void {
  written.push(name);
  if (record) {
    mkdirSync(dumpDir, { recursive: true });
    writeFileSync(dumpDir + name, text);
  } else {
    expect(text, name).toBe(readFileSync(dumpDir + name, 'utf8'));
  }
}

async function runWorld(name: string): Promise<void> {
  const worldDir = `${root}worlds/${name}/`;
  const dumpDir = `${root}dumps/${name}/`;
  if (record && name === 'shattered-coast') writeSample(worldDir);
  const steps = JSON.parse(readFileSync(`${worldDir}steps.json`, 'utf8')) as Step[];

  const fs = memoryFileStore();
  for (const path of listFiles(worldDir)) await fs.writeAtomic(path, readFileSync(worldDir + path));
  const idx = await openIndex({ fs, db: createNodeDatabase(), platform: testPlatform({ now: 0 }), indexPath: ':memory:' });
  const written: string[] = [];
  try {
    await idx.rebuild();
    emit(dumpDir, '00-rebuild.jsonl', await dumpIndex(idx.connection()), written);
    for (const [i, step] of steps.entries()) {
      const touched = [step.path];
      if (step.op === 'write') await fs.writeAtomic(step.path, enc.encode(step.content ?? ''));
      else if (step.op === 'rename') {
        await fs.rename(step.path, step.to ?? '');
        touched.push(step.to ?? '');
      } else await fs.remove(step.path);
      await idx.updatePaths(touched);
      emit(dumpDir, `${String(i + 1).padStart(2, '0')}-${step.label}.jsonl`, await dumpIndex(idx.connection()), written);
    }
    await idx.sync();
    emit(dumpDir, '99-sync.jsonl', await dumpIndex(idx.connection()), written);
  } finally {
    await idx.close();
  }
  // No stale dump may linger in the folder.
  expect(readdirSync(dumpDir).sort()).toEqual([...written].sort());
}

describe('parity worlds', () => {
  it('the shattered-coast files are sampleWorld()', () => {
    if (record) return;
    const dir = `${root}worlds/shattered-coast/`;
    const sample = sampleWorld();
    expect(listFiles(dir).sort()).toEqual(Object.keys(sample).sort());
    for (const [path, content] of Object.entries(sample)) {
      expect(Buffer.from(readFileSync(dir + path)).equals(typeof content === 'string' ? Buffer.from(enc.encode(content)) : Buffer.from(content)), path).toBe(true);
    }
  });

  for (const name of readdirSync(`${root}worlds/`, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)) {
    it(`${name}: rebuild, each step and sync dump as recorded`, async () => {
      await runWorld(name);
    });
  }
});
