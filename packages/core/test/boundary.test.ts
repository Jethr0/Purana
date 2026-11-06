// SPDX-License-Identifier: AGPL-3.0-or-later
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const eslint = new ESLint({ cwd: fileURLToPath(new URL('../../..', import.meta.url)) });

async function lintAsCore(code: string) {
  const [result] = await eslint.lintText(code, {
    filePath: fileURLToPath(new URL('../src/x.ts', import.meta.url)),
  });
  return result?.messages ?? [];
}

describe('core import boundary', () => {
  it('rejects node imports in core src', async () => {
    const msgs = await lintAsCore(`import { readFile } from 'node:fs'; export const r = readFile;`);
    expect(msgs.map((m) => m.ruleId)).toContain('no-restricted-imports');
  });
  it('rejects node globals in core src', async () => {
    const msgs = await lintAsCore(`export const x = process.env.HOME;`);
    expect(msgs.map((m) => m.ruleId)).toContain('no-restricted-globals');
  });
  it('allows pure imports', async () => {
    expect(await lintAsCore(`import { parse } from 'yaml'; export const p = parse;`)).toEqual([]);
  });
});
