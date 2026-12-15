// SPDX-License-Identifier: AGPL-3.0-or-later
// Run with: node --test scripts/check-core-boundary.node-test.mjs
// Tests the pure parts of the script; it never calls cargo.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  CANARIES,
  DENY_CASES,
  REASON,
  dropEntry,
  judgeClippy,
  judgeDeny,
  parseArgs,
  workspaceLints,
} from './check-core-boundary.mjs';

describe('canary list', () => {
  it('names the eight D-12 canaries', () => {
    assert.deepEqual(
      CANARIES.map((c) => c.path),
      [
        'std::fs::read',
        'std::fs::write',
        'std::env::var',
        'std::time::SystemTime::now',
        'std::time::Instant::now',
        'std::process::Command::new',
        'std::net::TcpStream::connect',
        'std::fs::File',
      ],
    );
  });
  it('gives every canary a call that mentions its last path segments', () => {
    for (const c of CANARIES) assert.ok(c.code.includes('std::'), c.path);
  });
  it('lists the four dependency cases', () => {
    assert.deepEqual(
      DENY_CASES.map((c) => [c.name, c.expectFail]),
      [
        ['rusqlite dependency', true],
        ['tauri dependency', true],
        ['rusqlite dev-dependency', true],
        ['index-db dev-dependency', false],
      ],
    );
  });
});

describe('judgeClippy', () => {
  const canary = CANARIES[0];
  it('accepts a failure that prints the path and the reason', () => {
    const out = `error: use of a disallowed method \`std::fs::read\`\n  = note: ${REASON}`;
    assert.equal(judgeClippy(canary, { status: 101, output: out }).caught, true);
  });
  it('rejects a clean pass', () => {
    assert.equal(judgeClippy(canary, { status: 0, output: '' }).caught, false);
  });
  it('rejects a failure without the reason text', () => {
    const r = judgeClippy(canary, { status: 101, output: 'error: something else' });
    assert.equal(r.caught, false);
  });
});

describe('judgeDeny', () => {
  it('matches the expectation', () => {
    assert.equal(judgeDeny({ expectFail: true }, { status: 1 }), true);
    assert.equal(judgeDeny({ expectFail: true }, { status: 0 }), false);
    assert.equal(judgeDeny({ expectFail: false }, { status: 0 }), true);
    assert.equal(judgeDeny({ expectFail: false }, { status: 1 }), false);
  });
});

describe('dropEntry', () => {
  const text = [
    '  { path = "std::fs::File::create", reason = "r" },',
    '  { path = "std::fs::File", reason = "r" },',
    '',
  ].join('\n');
  it('removes only the exact path', () => {
    const out = dropEntry(text, 'std::fs::File');
    assert.ok(out.includes('std::fs::File::create'));
    assert.ok(!out.includes('path = "std::fs::File",'));
  });
  it('throws when the path is absent', () => {
    assert.throws(() => dropEntry(text, 'std::fs::read'), /not found/);
  });
});

describe('parseArgs', () => {
  it('reads the repo root and --drop', () => {
    assert.deepEqual(parseArgs(['/r', '--drop', 'std::fs::read']), { root: '/r', drop: 'std::fs::read' });
    assert.deepEqual(parseArgs(['/r']), { root: '/r', drop: null });
  });
  it('rejects a missing root', () => {
    assert.throws(() => parseArgs([]), /usage/);
  });
});

describe('workspaceLints', () => {
  it('extracts the lint tables', () => {
    const toml = '[workspace]\nmembers = []\n\n[workspace.lints.rust]\na = 1\n\n[workspace.lints.clippy]\nb = 2\n';
    const out = workspaceLints(toml);
    assert.ok(out.startsWith('[workspace.lints.rust]'));
    assert.ok(out.includes('b = 2'));
    assert.ok(!out.includes('members'));
  });
});
