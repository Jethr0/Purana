// SPDX-License-Identifier: AGPL-3.0-or-later
// Run with: node --test scripts/check-core-boundary.node-test.mjs
// Tests the pure parts of the script; it never calls cargo.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  CANARIES,
  REEXPORT_CANARY,
  DENY_CASES,
  REASON,
  SHADOW_CONTROL,
  childEnv,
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
    for (const c of CANARIES) {
      const tail = c.path.split('::').slice(-2).join('::');
      assert.ok(c.code.includes(tail), c.path);
    }
  });
  it('marks std::fs::File as a type and the rest as methods', () => {
    for (const c of CANARIES) assert.equal(c.kind, c.path === 'std::fs::File' ? 'type' : 'method', c.path);
  });
  it('has a re-export canary that calls the re-exported method', () => {
    assert.ok(REEXPORT_CANARY.code.includes('pub use std::fs::read'));
    assert.ok(REEXPORT_CANARY.code.includes('read_file("x")'));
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
  it('rejects the echoed source line plus a disallowed type message for a method canary', () => {
    const c = CANARIES.find((x) => x.path === 'std::process::Command::new');
    const out = `error: use of a disallowed type \`std::process::Command\`\n  = note: ${REASON}\n  | ${c.code}`;
    assert.equal(judgeClippy(c, { status: 101, output: out }).caught, false);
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
  const out = 'error[banned]: crate \'rusqlite = 0.0.0\' is explicitly banned';
  it('matches the expectation', () => {
    assert.equal(judgeDeny({ expectFail: true, dep: 'rusqlite' }, { status: 1, output: out }), true);
    assert.equal(judgeDeny({ expectFail: true, dep: 'rusqlite' }, { status: 0, output: out }), false);
    assert.equal(judgeDeny({ expectFail: false }, { status: 0, output: '' }), true);
    assert.equal(judgeDeny({ expectFail: false }, { status: 1, output: '' }), false);
  });
  it('ignores a stray mention of the crate name elsewhere in the output', () => {
    const stray = "error: failed to parse manifest near rusqlite (banned words)";
    assert.equal(judgeDeny({ expectFail: true, dep: 'rusqlite' }, { status: 1, output: stray }), false);
    const other = "error[banned]: crate 'tauri = 0.0.0' is explicitly banned\nnote: rusqlite";
    assert.equal(judgeDeny({ expectFail: true, dep: 'rusqlite' }, { status: 1, output: other }), false);
  });
  it('requires a refusal to name the banned crate', () => {
    const broken = 'error: failed to parse manifest';
    assert.equal(judgeDeny({ expectFail: true, dep: 'rusqlite' }, { status: 1, output: broken }), false);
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
  it('stops at the first table that is not a lint table', () => {
    const toml = '[workspace.lints.rust]\na = 1\n\n[profile.release]\nlto = true\n';
    const out = workspaceLints(toml);
    assert.ok(out.includes('a = 1'));
    assert.ok(!out.includes('profile'));
  });
});

describe('childEnv', () => {
  it('drops CLIPPY_CONF_DIR and keeps the rest', () => {
    const env = childEnv({ CLIPPY_CONF_DIR: '/x', PATH: '/bin' }, { A: '1' });
    assert.equal('CLIPPY_CONF_DIR' in env, false);
    assert.equal(env.PATH, '/bin');
    assert.equal(env.A, '1');
  });
});

describe('SHADOW_CONTROL', () => {
  it('uses a local module named like a builtin', () => {
    assert.ok(SHADOW_CONTROL.includes('mod fs'));
    assert.ok(!SHADOW_CONTROL.includes('std::'));
  });
});
