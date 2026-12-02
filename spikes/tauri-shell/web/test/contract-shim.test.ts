// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe as vDescribe, expect as vExpect, it as vIt } from 'vitest';
import * as shim from '../src/contract-shim.js';

vDescribe('contract-shim', () => {
  vIt('runs registered tests sequentially, with nested names, and records pass/fail', async () => {
    const order: string[] = [];
    shim.describe('outer', () => {
      shim.it('first', async () => {
        await new Promise((r) => setTimeout(r, 5));
        order.push('first');
      });
      shim.describe('inner', () => {
        shim.it('second', () => {
          order.push('second');
          shim.expect(1).toBe(2);
        });
      });
      shim.it('third', () => {
        order.push('third');
      });
    });
    const r = await shim.runAll();
    vExpect(order).toEqual(['first', 'second', 'third']);
    vExpect(r.passed).toBe(2);
    vExpect(r.failed).toBe(1);
    vExpect(r.failures).toHaveLength(1);
    vExpect(r.failures[0]).toMatch(/^outer > inner > second: /);
    vExpect(r.failures[0]).toMatch(/expected 1 to be 2/);
  });

  vIt('runs beforeEach outer-first and afterEach inner-first, afterEach even on failure', async () => {
    const log: string[] = [];
    shim.describe('a', () => {
      shim.beforeEach(() => void log.push('before a'));
      shim.afterEach(() => void log.push('after a'));
      shim.describe('b', () => {
        shim.beforeEach(async () => void log.push('before b'));
        shim.afterEach(() => void log.push('after b'));
        shim.it('t', () => {
          log.push('t');
          throw new Error('boom');
        });
      });
    });
    const r = await shim.runAll();
    vExpect(log).toEqual(['before a', 'before b', 't', 'after b', 'after a']);
    vExpect(r).toEqual({ passed: 0, failed: 1, failures: ['a > b > t: boom'] });
  });

  vIt('clears the registry after a run', async () => {
    shim.it('top', () => undefined);
    vExpect(await shim.runAll()).toEqual({ passed: 1, failed: 0, failures: [] });
    vExpect(await shim.runAll()).toEqual({ passed: 0, failed: 0, failures: [] });
  });

  vIt('expect supports the matchers the FileStore contract uses', async () => {
    shim.it('matchers', async () => {
      shim.expect([['a', 1]]).toEqual([['a', 1]]);
      shim.expect(null).toBeNull();
      shim.expect({ path: 'p', size: 3, mtimeMs: 1 }).toMatchObject({ path: 'p', size: 3 });
      shim.expect([1]).toHaveLength(1);
      shim.expect('x').not.toBe('y');
    });
    shim.it('toMatchObject fails on a mismatch', () => {
      shim.expect({ path: 'p' }).toMatchObject({ path: 'q' });
    });
    const r = await shim.runAll();
    vExpect(r.passed).toBe(1);
    vExpect(r.failures).toHaveLength(1);
    vExpect(r.failures[0]).toMatch(/^toMatchObject fails on a mismatch: /);
  });
});
