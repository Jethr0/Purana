// SPDX-License-Identifier: AGPL-3.0-or-later
// Records and checks fixtures/parity/worlds/generated.json: the files generateWorld and sampleWorld
// produce, which crates/core/tests/generate_world.rs must reproduce byte for byte. For each case the
// file holds the options, a SHA-256 over every file in generator order (path, NUL, content bytes, NUL)
// and, for the small cases, the files themselves. With PURANA_PARITY_RECORD=1 the file is rewritten;
// otherwise it is compared.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { generateWorld, sampleWorld } from '../../src/testing/index.js';

const file = fileURLToPath(new URL('../../../../fixtures/parity/worlds/generated.json', import.meta.url));
const record = process.env.PURANA_PARITY_RECORD === '1';
const enc = new TextEncoder();

type Opts = { seed: number; entries: number; players?: number; groups?: number };

function digest(files: Record<string, string | Uint8Array>): string {
  const h = createHash('sha256');
  const nul = new Uint8Array([0]);
  for (const [path, content] of Object.entries(files)) {
    h.update(enc.encode(path));
    h.update(nul);
    h.update(typeof content === 'string' ? enc.encode(content) : content);
    h.update(nul);
  }
  return h.digest('hex');
}

const CASES: { options: Opts; inline: boolean }[] = [
  { options: { seed: 1, entries: 200 }, inline: true },
  { options: { seed: 2, entries: 200 }, inline: true },
  { options: { seed: 1, entries: 10000 }, inline: false },
  { options: { seed: 1, entries: 10000, players: 5, groups: 2 }, inline: false },
];

function build(): string {
  const cases = CASES.map(({ options, inline }) => {
    const files = generateWorld(options);
    return {
      options,
      fileCount: Object.keys(files).length,
      sha256: digest(files),
      ...(inline ? { files } : {}),
    };
  });
  const sample = sampleWorld();
  return JSON.stringify({ cases, sample: { paths: Object.keys(sample), sha256: digest(sample) } }, null, 1) + '\n';
}

describe('generated worlds', () => {
  it('match the recorded files and hashes', () => {
    const text = build();
    if (record) {
      writeFileSync(file, text);
      return;
    }
    expect(text).toBe(readFileSync(file, 'utf8'));
  });
});
