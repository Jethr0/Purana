// SPDX-License-Identifier: AGPL-3.0-or-later
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNodeFileStore } from '../../adapter-node/src/index.js';
import { afterAll, describe, expect, it } from 'vitest';
import { FileNotFoundError, isFileNotFoundError } from '../src/index.js';

const root = mkdtempSync(join(tmpdir(), 'purana-guard-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('isFileNotFoundError', () => {
  it('accepts instances and same-named errors, rejects others', () => {
    expect(isFileNotFoundError(new FileNotFoundError('a.md'))).toBe(true);
    const foreign = Object.assign(new Error('x'), { name: 'FileNotFoundError' });
    expect(isFileNotFoundError(foreign)).toBe(true);
    expect(isFileNotFoundError(new Error('x'))).toBe(false);
    expect(isFileNotFoundError({ name: 'FileNotFoundError' })).toBe(false);
    expect(isFileNotFoundError(undefined)).toBe(false);
  });

  it('recognises (and instanceof matches) an error thrown by the Node file store', async () => {
    const err = await createNodeFileStore(root)
      .read('missing.md')
      .catch((e: unknown) => e);
    expect(isFileNotFoundError(err)).toBe(true);
    expect(err).toBeInstanceOf(FileNotFoundError);
  });
});
