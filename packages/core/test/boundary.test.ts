// SPDX-License-Identifier: AGPL-3.0-or-later
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const eslint = new ESLint({ cwd: fileURLToPath(new URL('../../..', import.meta.url)) });

async function lintAsCore(code: string, file = 'x.ts') {
  const [result] = await eslint.lintText(code, {
    filePath: fileURLToPath(new URL(`../src/${file}`, import.meta.url)),
  });
  return result?.messages ?? [];
}

describe('core import boundary', () => {
  it('rejects node imports in core src', async () => {
    const msgs = await lintAsCore(`import { readFile } from 'node:fs'; export const r = readFile;`);
    expect(msgs.map((m) => m.ruleId)).toContain('no-restricted-imports');
  });
  it.each(['util', 'stream/promises', 'url', 'node:sqlite', 'http', 'fs/promises', 'electron', '@tauri-apps/api', '@tauri-apps/api/core', '@tauri-apps/plugin-fs', '@purana/adapter-node'])(
    'rejects %s in core src',
    async (mod) => {
      const msgs = await lintAsCore(`import * as m from '${mod}'; export const r = m;`);
      expect(msgs.map((m) => m.ruleId)).toContain('no-restricted-imports');
    },
  );
  it.each([
    `import type { Window } from '@tauri-apps/api/window'; export type W = Window;`,
    `export { invoke } from '@tauri-apps/api/core';`,
    `export * from 'electron';`,
    `import 'node:fs';`,
  ])('rejects other import forms: %s', async (code) => {
    const msgs = await lintAsCore(code);
    expect(msgs.map((m) => m.ruleId)).toContain('no-restricted-imports');
  });
  it.each([
    `export const r = () => import('@tauri-apps/api/core');`,
    `export const r = (m: string) => import(m);`,
    `export type R = typeof import('electron');`,
  ])('rejects dynamic imports and import types: %s', async (code) => {
    const msgs = await lintAsCore(code);
    expect(msgs.map((m) => m.ruleId)).toContain('no-restricted-syntax');
  });
  it.each(['x.tsx', 'x.mts', 'x.cts'])('applies the boundary to %s files', async (file) => {
    const msgs = await lintAsCore(`import * as m from '@tauri-apps/api'; export const r = m;`, file);
    expect(msgs.map((m) => m.ruleId)).toContain('no-restricted-imports');
  });
  it('does not restrict packages whose subpaths share a builtin name', async () => {
    expect(await lintAsCore(`import * as m from 'mdast-util-gfm/test'; export const r = m;`)).toEqual([]);
  });
  it('rejects node globals in core src', async () => {
    const msgs = await lintAsCore(`export const x = process.env.HOME;`);
    expect(msgs.map((m) => m.ruleId)).toContain('no-restricted-globals');
  });
  it('allows pure imports', async () => {
    expect(await lintAsCore(`import { parse } from 'yaml'; export const p = parse;`)).toEqual([]);
  });
});
