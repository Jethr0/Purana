// SPDX-License-Identifier: AGPL-3.0-or-later
import { existsSync, mkdirSync, readdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sampleWorld } from '@purana/core/testing';
import { main } from '../src/main.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'purana-cli-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function write(files: Record<string, string | Uint8Array>): void {
  for (const [p, v] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), v);
  }
}

function run(args: string[], cwd = dir) {
  const out: string[] = [];
  const err: string[] = [];
  return main(args, { stdout: (s) => out.push(s), stderr: (s) => err.push(s), cwd }).then((code) => ({ code, out, err }));
}

describe('purana check', () => {
  it('reports problems and exits 1 on errors', async () => {
    write({ ...sampleWorld(), 'Broken.md': '---\nid: [\n---\n' });
    const { code, out } = await run(['check', '--world', dir]);
    expect(code).toBe(1);
    expect(out.join('\n')).toMatch(/^error frontmatter\.invalid-yaml Broken\.md:2 /m);
    expect(out.at(-1)).toMatch(/^\d+ errors?, \d+ warnings?$/);
  });

  it('prints exactly one line per problem, even for multi-line messages', async () => {
    write({ ...sampleWorld(), 'Broken.md': '---\nid: [\n---\n' });
    const { out } = await run(['check', '--world', dir]);
    for (const chunk of out) expect(chunk).not.toContain('\n');
    for (const line of out.slice(0, -1)) expect(line).toMatch(/^(error|warning|info) [a-z-]+\.[a-z-]+ \S+/);
  });

  it('computes a line from startOffset (CRLF and BOM aware)', async () => {
    write({
      ...sampleWorld(),
      'Odd.md': '\uFEFF---\r\nid: 01JC9XA0000000000000000S7Z\r\nvisibility: everyone\r\n---\r\nline one\r\n%% purana:visible party %%\r\nnever closed\r\n',
    });
    const { out } = await run(['check', '--world', dir]);
    expect(out.join('\n')).toMatch(/^\w+ visibility\.unclosed-marker Odd\.md:6 /m);
  });

  it('computes a line from startOffset with lone CR line breaks', async () => {
    write({
      ...sampleWorld(),
      'Cr.md': '---\rid: 01JC9XA0000000000000000S7Y\rvisibility: everyone\r---\rone\r%% purana:visible party %%\rnever closed\r',
    });
    const { out } = await run(['check', '--world', dir]);
    expect(out.join('\n')).toMatch(/^\w+ visibility\.unclosed-marker Cr\.md:6 /m);
  });

  it('resolves --world against cwd', async () => {
    write({ ...sampleWorld(), 'Broken.md': '---\nid: [\n---\n' });
    const { code } = await run(['check', '--world', '.']);
    expect(code).toBe(1);
  });

  it('--json is valid JSON', async () => {
    write({ ...sampleWorld(), 'Broken.md': '---\nid: [\n---\n' });
    const { code, out } = await run(['check', '--world', dir, '--json']);
    expect(code).toBe(1);
    const parsed = JSON.parse(out.join('\n')) as { code: string; path: string; severity: string }[];
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed.some((p) => p.code === 'frontmatter.invalid-yaml' && p.path === 'Broken.md' && p.severity === 'error')).toBe(true);
  });

  it('exits 0 when there are no errors', async () => {
    write(sampleWorld());
    const { code, out } = await run(['check', '--world', dir]);
    expect(code).toBe(0);
    expect(out.at(-1)).toMatch(/^0 errors, \d+ warnings?$/);
  });

  it('exits 2 outside a world', async () => {
    const { code, err } = await run(['check', '--world', dir]);
    expect(code).toBe(2);
    expect(err.join('\n')).toMatch(/^Not a Purana world: /);
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe('purana index', () => {
  it('creates .purana/index.sqlite', async () => {
    write(sampleWorld());
    const { code, out } = await run(['index', '--world', dir]);
    expect(code).toBe(0);
    expect(existsSync(join(dir, '.purana', 'index.sqlite'))).toBe(true);
    expect(out.join('\n')).toMatch(/added/);
  });

  it('leaves a non-world folder untouched', async () => {
    const { code } = await run(['index', '--world', dir]);
    expect(code).toBe(2);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('--rebuild rebuilds', async () => {
    write(sampleWorld());
    await run(['index', '--world', dir]);
    const { code, out } = await run(['index', '--world', dir, '--rebuild']);
    expect(code).toBe(0);
    expect(out.join('\n')).toMatch(/rebuilt: yes/);
  });
});

describe('usage', () => {
  it('rejects unknown commands with exit 2', async () => {
    const { code, err } = await run(['frobnicate']);
    expect(code).toBe(2);
    expect(err.join('\n')).toMatch(/Usage/);
  });
});
