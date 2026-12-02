// SPDX-License-Identifier: AGPL-3.0-or-later
// Stands in for `vitest` in the worker bundle (vite.config.ts aliases it), so Plan 1's contract suite
// runs unchanged inside the app: describe/it register tests, runAll() runs them one by one.
// @vitest/expect re-exports its own chai, so the plugins attach to the instance they were built for.
import { chai, JestChaiExpect, JestExtend, type ExpectStatic } from '@vitest/expect';

chai.use(JestExtend);
chai.use(JestChaiExpect);

export const expect = chai.expect as unknown as ExpectStatic;

type Fn = () => unknown;
interface Suite {
  name: string;
  parent?: Suite;
  before: Fn[];
  after: Fn[];
}
interface Test {
  name: string;
  suite: Suite;
  fn: Fn;
}

const root = (): Suite => ({ name: '', before: [], after: [] });
let current = root();
let tests: Test[] = [];

export function describe(name: string, fn: () => void): void {
  const parent = current;
  current = { name, parent, before: [], after: [] };
  try {
    fn();
  } finally {
    current = parent;
  }
}

export function it(name: string, fn: Fn): void {
  tests.push({ name, suite: current, fn });
}
export const test = it;

export function beforeEach(fn: Fn): void {
  current.before.push(fn);
}

export function afterEach(fn: Fn): void {
  current.after.push(fn);
}

/** Outermost first. */
function chain(s: Suite): Suite[] {
  const out: Suite[] = [];
  for (let x: Suite | undefined = s; x; x = x.parent) out.unshift(x);
  return out;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface RunResult {
  passed: number;
  failed: number;
  failures: string[];
}

/** Runs every registered test in order, then clears the registry. Failures read `outer > inner > test: message`. */
export async function runAll(): Promise<RunResult> {
  const run = tests;
  tests = [];
  current = root();
  const result: RunResult = { passed: 0, failed: 0, failures: [] };
  for (const t of run) {
    const suites = chain(t.suite);
    const name = [...suites.map((s) => s.name).filter(Boolean), t.name].join(' > ');
    let error: unknown;
    let failed = false;
    try {
      for (const s of suites) for (const h of s.before) await h();
      await t.fn();
    } catch (e) {
      failed = true;
      error = e;
    }
    for (const s of suites.reverse()) {
      for (const h of s.after) {
        try {
          await h();
        } catch (e) {
          if (!failed) {
            failed = true;
            error = e;
          }
        }
      }
    }
    if (failed) {
      result.failed++;
      result.failures.push(`${name}: ${message(error)}`);
    } else {
      result.passed++;
    }
  }
  return result;
}
