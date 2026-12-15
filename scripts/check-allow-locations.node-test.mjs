// SPDX-License-Identifier: AGPL-3.0-or-later
// Run with: node --test scripts/check-allow-locations.node-test.mjs
// The file name does not match the pattern vitest collects, so `pnpm test` does not run it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'check-allow-locations.mjs');
const made = [];
after(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

const CLIPPY = `# SPDX-License-Identifier: AGPL-3.0-or-later
allow-unwrap-in-tests = true
disallowed-methods = [
  { path = "std::fs::write", reason = "writes go through change.rs [see D-12]" },
  { path = "std::fs::read", reason = "reads go through read.rs" },
  { path = "std::fs::canonicalize", reason = "scope.rs only" },
  { path = "std::fs::symlink_metadata", reason = "open.rs only" },
  { path = "std::fs::File::open", reason = "read.rs only" },
  { path = "std::fs::OpenOptions::open", reason = "open.rs only" },
  { path = "cap_std::fs::Dir::write", reason = "change.rs only" },
  { path = "cap_std::fs::Dir::remove_file", reason = "change.rs and open.rs" },
  { path = "cap_std::fs::Dir::rename", reason = "change.rs only" },
  { path = "cap_std::fs::Dir::open_ambient_dir", reason = "scope.rs only" },
  { path = "cap_std::ambient_authority", reason = "scope.rs only" },
  { path = "rusqlite::Connection::open_with_flags", reason = "open.rs only" },
  { path = "rusqlite::Connection::open", reason = "open.rs only" },
]
`;
const ALLOW = '#[allow(clippy::disallowed_methods, reason = "placeholder")]';
const WS_LINTS = `[workspace.lints.rust]
unsafe_code = "forbid"
[workspace.lints.clippy]
all = { level = "deny", priority = -1 }
`;
const CRATE = '[package]\nname = "x"\n[lints]\nworkspace = true\n';

// Builds a temp repo from { relative path: content }. The root clippy.toml and Cargo.toml are added unless given.
function tree(files) {
  const root = mkdtempSync(join(tmpdir(), 'allow-locations-'));
  made.push(root);
  const all = { 'clippy.toml': CLIPPY, 'Cargo.toml': `[workspace]\nmembers = ["crates/*"]\n${WS_LINTS}`, ...files };
  for (const [rel, content] of Object.entries(all)) {
    const p = join(root, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
  return root;
}
const run = (root) => spawnSync(process.execPath, [SCRIPT, root], { encoding: 'utf8' });
const rs = (rel, content) => ({ [`crates/world-fs/${rel}`]: content });
const ok = (files) => {
  const r = run(tree(files));
  assert.equal(r.status, 0, r.stderr);
};
const fails = (files, ...mentions) => {
  const r = run(tree(files));
  assert.equal(r.status, 1, `expected exit 1, got ${r.status}\n${r.stdout}${r.stderr}`);
  for (const m of mentions) assert.ok(r.stderr.includes(m), `stderr should mention ${m}:\n${r.stderr}`);
};
const scopeFn = (name, body, attr = ALLOW) =>
  rs('src/scope.rs', `// SPDX-License-Identifier: AGPL-3.0-or-later\n${attr}\nfn ${name}() {\n${body}\n}\n`);

describe('repo shape', () => {
  it('passes a repo with no Rust at all', () => {
    const root = mkdtempSync(join(tmpdir(), 'allow-locations-'));
    made.push(root);
    assert.equal(run(root).status, 0);
  });
  it('passes a repo without a root Cargo.toml', () => {
    const root = mkdtempSync(join(tmpdir(), 'allow-locations-'));
    made.push(root);
    writeFileSync(join(root, 'README.md'), 'x\n');
    assert.equal(run(root).status, 0);
  });
  it('needs a root argument', () => {
    assert.equal(spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' }).status, 2);
  });
});

describe('module-level allows', () => {
  it('permits change.rs and read.rs', () => {
    ok({
      ...rs('src/change.rs', '#![allow(clippy::disallowed_methods)]\nfn a() {}\n'),
      ...rs('src/read.rs', '#![allow(clippy::disallowed_methods)]\nfn b() {}\n'),
    });
  });
  it('refuses the same attribute in another file and names it', () => {
    fails(rs('src/other.rs', '#![allow(clippy::disallowed_methods)]\n'), 'other.rs');
    fails(rs('src/other.rs', `${ALLOW}\nfn f() {}\n`), 'other.rs');
  });
  it('refuses an item-level allow in change.rs (module-level only)', () => {
    fails(rs('src/change.rs', `${ALLOW}\nfn f() {}\n`), 'change.rs');
  });
  it('refuses expect anywhere else', () => {
    fails(rs('src/other.rs', '#[expect(clippy::disallowed_methods, reason = "x")]\nfn f() {}\n'), 'other.rs');
  });
  it('refuses clippy::style, clippy::all and unsafe_code anywhere, including change.rs', () => {
    fails(rs('src/other.rs', '#[allow(clippy::style)]\nfn f() {}\n'), 'other.rs');
    fails(rs('src/other.rs', '#![allow(clippy::all)]\n'), 'other.rs');
    fails(rs('src/other.rs', '#[allow(unsafe_code)]\nfn f() {}\n'), 'other.rs');
    fails(rs('src/change.rs', '#![allow(unsafe_code)]\n'), 'change.rs');
    fails(rs('src/other.rs', '#[allow( clippy :: all , dead_code )]\nfn f() {}\n'), 'other.rs');
  });
  it('refuses cfg_attr allows outside test code', () => {
    fails(rs('src/other.rs', '#[cfg_attr(test, allow(clippy::disallowed_methods))]\nfn f() {}\n'), 'other.rs');
  });
  it('does not read an allow that sits in a comment or string', () => {
    ok(rs('src/other.rs', '// #[allow(clippy::all)]\nfn f() { let _ = "#[allow(unsafe_code)]"; }\n'));
  });
});

describe('test code', () => {
  const inTests = '#[cfg(test)]\nmod tests {\n    #![allow(clippy::disallowed_methods)]\n    #[allow(clippy::disallowed_methods)]\n    fn t() { let _ = "}"; }\n}\n';
  it('permits an allow inside a #[cfg(test)] module', () => {
    ok(rs('src/other.rs', inTests));
    ok(rs('src/other.rs', '#[cfg(test)]\n#[allow(clippy::disallowed_methods)]\nfn helper() {}\n'));
  });
  it('permits the file-level unwrap, expect and panic allow under tests/', () => {
    ok({
      'apps/desktop/src-tauri/tests/config.rs': '#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]\nfn helper() { None::<u8>.unwrap(); }\n',
      ...rs('tests/x.rs', '#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]\n'),
    });
  });
  it('permits an allow under a tests/ folder', () => {
    ok(rs('tests/x.rs', '#![allow(clippy::disallowed_methods)]\nfn t() {}\n'));
  });
  it('refuses the same allow after the closing brace of the test module', () => {
    fails(rs('src/other.rs', `${inTests}\n#[allow(clippy::disallowed_methods)]\nfn late() {}\n`), 'other.rs:');
  });
  it('still refuses allow(unsafe_code) and clippy::all in test code', () => {
    fails(rs('src/other.rs', '#[cfg(test)]\nmod tests {\n#[allow(unsafe_code)]\nfn t() {}\n}\n'), 'unsafe_code');
    fails(rs('tests/x.rs', '#![allow(clippy::all)]\n'), 'clippy::all');
  });
});

describe('item-level allows in scope.rs', () => {
  it('permits a reasoned allow on open_ambient_dir that makes only permitted calls', () => {
    ok(scopeFn('open_ambient_dir', 'let _ = cap_std::fs::Dir::open_ambient_dir(p, cap_std::ambient_authority());\nlet _ = std::fs::canonicalize(p);'));
  });
  it('permits canonical_dir', () => {
    ok(scopeFn('canonical_dir', 'let _ = std::fs::canonicalize(p);'));
  });
  it('refuses a module-level allow', () => {
    fails(rs('src/scope.rs', '#![allow(clippy::disallowed_methods)]\nfn open_ambient_dir() {}\n'), 'scope.rs', 'module-level');
  });
  it('refuses an allow without a reason', () => {
    fails(scopeFn('open_ambient_dir', '', '#[allow(clippy::disallowed_methods)]'), 'reason');
    fails(scopeFn('open_ambient_dir', '', '#[allow(clippy::disallowed_methods, reason = "")]'), 'reason');
  });
  it('refuses the allow on any other function', () => {
    fails(scopeFn('sneaky', 'let _ = std::fs::write(p, b);'), 'scope.rs', 'sneaky');
  });
  it('refuses the allow on a non-function item', () => {
    fails(rs('src/scope.rs', `${ALLOW}\nimpl X {\nfn open_ambient_dir() {}\n}\n`), 'not a named function');
  });
  it('refuses a disallowed call in the body and names it', () => {
    fails(scopeFn('open_ambient_dir', 'let _ = std::fs::write(p, b);'), 'std::fs::write');
    fails(scopeFn('open_ambient_dir', 'let _ = cap_std::fs::Dir::write(d, p, b);'), 'cap_std::fs::Dir::write');
  });
  it('sees a call through a use import by its last two segments', () => {
    fails(
      rs('src/scope.rs', `use std::fs;\nuse cap_std::fs::Dir;\n${ALLOW}\nfn open_ambient_dir() {\n    let _ = fs::write(p, b);\n}\n`),
      'std::fs::write',
    );
    fails(scopeFn('open_ambient_dir', 'let _ = Dir::write(d, p, b);'), 'Dir::write');
    fails(scopeFn('open_ambient_dir', 'let _ = ambient_authority();\nlet _ = rusqlite::Connection::open(p);'), 'Connection::open');
    // a similar name is not the same call
    ok(scopeFn('open_ambient_dir', 'let _ = MyDir::write_all(d);'));
  });
  it('sees method-call syntax and names the method', () => {
    fails(scopeFn('open_ambient_dir', 'let _ = dir.write(p, b);'), '.write(');
    fails(scopeFn('open_ambient_dir', 'let _ = dir\n    .remove_file(p);'), '.remove_file(');
    fails(scopeFn('open_ambient_dir', 'let _ = dir.write::<u8>(p, b);'), '.write(');
    ok(scopeFn('canonical_dir', 'let _ = p.canonicalize();'));
    ok(scopeFn('open_ambient_dir', 'let _ = p.canonicalize();'));
    // a longer method name, or a method name only in a comment or string, is not a match
    ok(scopeFn('open_ambient_dir', 'let _ = dir.write_all(b); // dir.write(x)\nlet _ = "dir.write(x)";'));
  });
  it('does not check the body of a function that has no allow', () => {
    ok(rs('src/scope.rs', `fn plain() { std::fs::write(p, b); }\n${ALLOW}\nfn open_ambient_dir() {}\n`));
  });
  it('fails closed when the call set cannot be read from clippy.toml', () => {
    fails({ ...scopeFn('open_ambient_dir', ''), 'clippy.toml': '# empty\n' }, 'clippy.toml');
  });
});

describe('item-level allows in open.rs', () => {
  const open = (name, body, attr = ALLOW) => ({
    'crates/index-db/src/open.rs': `${attr}\nfn ${name}() {\n${body}\n}\n`,
  });
  it('permits the table functions with their calls', () => {
    ok(open('open_file_handle', 'let _ = Connection::open_with_flags(p, f);\nlet _ = std::fs::symlink_metadata(p);'));
    ok(open('check_index_files', 'let _ = std::fs::symlink_metadata(p);'));
    ok(open('open_memory_handle', ''));
    ok(open('reset_files', 'let _ = Dir::remove_file(d, "x");'));
  });
  it('permits dir.remove_file( and refuses dir.rename( in a permitted function', () => {
    ok(open('reset_files', 'let _ = dir.remove_file("x");'));
    fails(open('reset_files', 'let _ = dir.rename("a", &dir, "b");'), '.rename(');
  });
  it('refuses a module-level allow', () => {
    fails({ 'crates/index-db/src/open.rs': '#![allow(clippy::disallowed_methods)]\n' }, 'open.rs', 'module-level');
  });
  it('refuses std::fs::write in open_file_handle', () => {
    fails(open('open_file_handle', 'let _ = std::fs::write(p, b);'), 'std::fs::write');
  });
  it('refuses a function outside the table', () => {
    fails(open('open_anything', ''), 'open_anything');
  });
});

describe('brace matching ignores comments, strings and chars', () => {
  const call = 'std::fs::write(p, b);';
  it('finds a call after a closing brace in a string, char, comment or raw string', () => {
    for (const lead of ['let _ = "}";', "let _ = '}';", '// }', '/* } */', 'let _ = r#"}"#;', 'let _ = b"}";', 'let _ = "\\"}";', "let _ = '\\'';\nlet _ = '}';"])
      fails(scopeFn('open_ambient_dir', `${lead}\n${call}`), 'std::fs::write');
  });
  it('is not extended by an opening brace in a string, char, comment or raw string', () => {
    for (const lead of ['let _ = "{";', "let _ = '{';", '// {', '/* { */', 'let _ = r#"{"#;', '/* /* { */ { */'])
      ok(rs('src/scope.rs', `${ALLOW}\nfn open_ambient_dir() {\n${lead}\n}\nfn other() { ${call} }\n`));
  });
  it('ignores a disallowed path that appears only in a comment or string', () => {
    ok(scopeFn('open_ambient_dir', '// std::fs::write\nlet _ = "std::fs::write";\n/* std::fs::read */'));
  });
  it('does not treat a lifetime as a char literal', () => {
    fails(
      rs('src/scope.rs', `${ALLOW}\nfn open_ambient_dir<'a>(x: &'a str) -> &'a str {\n let _ = "}";\n ${call}\n x\n}\n`),
      'std::fs::write',
    );
  });
});

describe('Cargo.toml', () => {
  it('permits crates that inherit and a workspace table at deny or forbid', () => {
    ok({ 'Cargo.toml': `[workspace]\nmembers = ["crates/*"]\n${WS_LINTS}`, 'crates/a/Cargo.toml': CRATE });
  });
  it('refuses a crate with its own [lints.clippy] table', () => {
    fails({ 'crates/a/Cargo.toml': '[package]\nname = "a"\n[lints.clippy]\nall = "allow"\n' }, 'crates/a/Cargo.toml');
  });
  it('refuses a crate that does not inherit the workspace lints', () => {
    fails({ 'crates/a/Cargo.toml': '[package]\nname = "a"\n' }, 'crates/a/Cargo.toml');
  });
  it('refuses workspace lints set below deny, and unsafe_code below forbid', () => {
    for (const body of [
      '[workspace.lints.clippy]\nall = "warn"\n',
      '[workspace.lints.clippy]\nstyle = { level = "allow", priority = -1 }\n',
      '[workspace.lints.clippy]\ndisallowed_methods = "allow"\n',
      '[workspace.lints.clippy.all]\nlevel = "warn"\n',
      '[workspace.lints.rust]\nunsafe_code = "deny"\n',
      '[workspace]\nlints.rust.unsafe_code = "allow"\n',
    ])
      fails({ 'Cargo.toml': `[workspace]\n${body}` }, 'Cargo.toml');
  });
});

describe('other config', () => {
  it('refuses a second clippy.toml, also .clippy.toml', () => {
    fails({ 'crates/a/clippy.toml': '# x\n' }, 'crates/a/clippy.toml');
    fails({ 'crates/a/.clippy.toml': '# x\n' }, '.clippy.toml');
    fails({ '.clippy.toml': '# x\n' }, '.clippy.toml');
    fails({ 'apps/desktop/clippy.toml': '# x\n' }, 'apps/desktop/clippy.toml');
    fails({ 'crates/a/clippy.toml': '# x\n' }, 'only clippy.toml at the repo root');
  });
  it('permits crates/core/clippy.toml when it repeats every disallowed-methods path of the root file', () => {
    ok({ 'crates/core/clippy.toml': `${CLIPPY}disallowed-types = [{ path = "std::fs::File", reason = "x" }]\n` });
    ok({ 'crates/core/clippy.toml': CLIPPY.replace(']\n', '  { path = "std::time::Instant::now", reason = "x" },\n]\n') });
  });
  it('refuses crates/core/clippy.toml when it lacks a root disallowed-methods path, and names the path', () => {
    fails({ 'crates/core/clippy.toml': CLIPPY.replace(/ {2}\{ path = "std::fs::read",[^\n]*\n/, '') }, 'crates/core/clippy.toml', 'std::fs::read');
    fails({ 'crates/core/clippy.toml': '# x\n' }, 'crates/core/clippy.toml', 'std::fs::write');
    fails({ 'crates/core/clippy.toml': 'disallowed-methods = []\n' }, 'std::fs::canonicalize');
  });
  it('still refuses a clippy config in any other crate, and .clippy.toml in crates/core', () => {
    fails({ 'crates/core/clippy.toml': CLIPPY, 'crates/other/clippy.toml': CLIPPY }, 'crates/other/clippy.toml');
    fails({ 'crates/core/.clippy.toml': CLIPPY }, 'crates/core/.clippy.toml');
    fails({ 'crates/core/src/clippy.toml': CLIPPY }, 'crates/core/src/clippy.toml');
  });
  it('permits the root clippy.toml and a stray one is named', () => {
    ok({ 'Cargo.toml': '[workspace]\nmembers = ["crates/*"]\n' + WS_LINTS });
  });
  it('refuses any .cargo/config or config.toml anywhere in the repo, even a harmless one', () => {
    const harmless = '[build]\njobs = 4\n';
    for (const rel of ['.cargo/config', '.cargo/config.toml', 'crates/a/.cargo/config', 'packages/core/.cargo/config.toml'])
      fails({ [rel]: harmless }, rel);
    for (const body of ['[build]\nrustflags = ["-Aclippy::all"]\n', '[alias]\nc = "clippy -- --allow clippy::style"\n'])
      fails({ '.cargo/config.toml': body }, '.cargo/config.toml');
  });
  it('refuses CLIPPY_CONF_DIR and CLIPPY_ARGS in workflows and Rust check scripts', () => {
    fails({ '.github/workflows/desktop-rust.yml': 'env:\n  CLIPPY_CONF_DIR: /tmp/x\n' }, 'desktop-rust.yml');
    fails({ '.github/workflows/desktop-rust.yml': 'env:\n  CLIPPY_ARGS: -A all\n' }, 'desktop-rust.yml');
    fails({ 'scripts/desktop-check.mjs': "process.env.CLIPPY_CONF_DIR = 'x';\n" }, 'scripts/desktop-check.mjs');
    fails({ '.github/workflows/desktop-rust.yml': 'env:\n  RUSTFLAGS: -A clippy::all\n' }, 'RUSTFLAGS');
    ok({ 'scripts/other.mjs': 'CLIPPY_CONF_DIR\n' });
  });
  it('refuses every lint-changing variable whatever the layout, including YAML block scalars', () => {
    for (const name of ['RUSTFLAGS', 'CARGO_ENCODED_RUSTFLAGS', 'CARGO_ALIAS_C', 'CARGO_BUILD_RUSTC_WRAPPER', 'RUSTC_WRAPPER', 'RUSTC_WORKSPACE_WRAPPER', 'CLIPPY_CONF_DIR', 'CLIPPY_ARGS', 'CARGO_BUILD_RUSTFLAGS']) {
      fails({ '.github/workflows/desktop-rust.yml': `jobs:\n  a:\n    steps:\n      - run: |\n          echo 1\n          export ${name}=x\n` }, 'is not permitted');
      fails({ '.github/workflows/desktop-rust.yml': `env:\n  ? ${name}\n  : x\n` }, 'is not permitted');
      fails({ 'scripts/desktop-check.mjs': `const e = { ${name}: 'x' };\n` }, 'desktop-check.mjs');
    }
  });
  it('refuses lint flags in a workflow or Rust check script that mentions clippy', () => {
    for (const flag of ['-A clippy::all', '--allow clippy::style', '--cap-lints allow', '--force-warn x', '-W clippy::all', '--warn clippy::all', '-Aclippy::all'])
      fails({ '.github/workflows/desktop-rust.yml': `jobs:\n  a:\n    steps:\n      - run: |\n          cargo clippy -- ${flag}\n` }, 'desktop-rust.yml');
    fails({ 'scripts/desktop-check.mjs': "run('cargo', ['clippy', '--', '-A', 'clippy::all']);\n" }, 'desktop-check.mjs');
    ok({ '.github/workflows/desktop-rust.yml': 'jobs:\n  a:\n    steps:\n      - run: cargo clippy --workspace -- -D warnings\n' });
  });
});

describe('bypass closing', () => {
  const sneaky = '#![allow(clippy::disallowed_methods)]\nfn f() {}\n';
  it('scans gen, target and node_modules folders outside the root target and src-tauri/gen', () => {
    for (const dir of ['gen', 'target', 'node_modules'])
      fails(rs(`src/${dir}/evil.rs`, sneaky), `src/${dir}/evil.rs`);
    ok({ 'target/debug/x.rs': sneaky, 'apps/desktop/src-tauri/gen/x.rs': sneaky });
  });
  it('skips the root target/ but scans a crate-level target/', () => {
    ok({ 'target/debug/x.rs': sneaky });
    fails({ 'crates/a/target/x.rs': sneaky }, 'crates/a/target/x.rs');
  });
  it('permits the test-file allow under apps/desktop/src-tauri/tests/', () => {
    ok({ 'apps/desktop/src-tauri/tests/x.rs': sneaky });
  });
  it('refuses #[path], include!, include_str! and include_bytes! in non-test Rust', () => {
    for (const body of [
      '#[path = "evil.txt"]\nmod m;\n',
      '#[cfg_attr(unix, path = "evil.txt")]\nmod m;\n',
      'include!("evil.txt");\n',
      'const A: &str = include_str!("evil.txt");\n',
      'const A: &[u8] = include_bytes!("../tests/x.rs");\n',
      'fn f() { include ! ("x") }\n',
    ])
      fails(rs('src/other.rs', body), 'other.rs');
    ok(rs('src/other.rs', '#[cfg(test)]\nmod t { include!("x"); }\n'));
    ok(rs('tests/x.rs', 'const A: &str = include_str!("x.txt");\n'));
    // a similar name is fine
    ok(rs('src/other.rs', 'fn included() {}\nfn f() { included(); let _ = my_include!(1); }\n'));
  });
  it('permits a #[path] attribute under crates/core/tests/ and refuses it under crates/core/src/', () => {
    ok({ 'crates/core/tests/a.rs': '#[path = "support/x.rs"]\nmod x;\n' });
    fails({ 'crates/core/src/a.rs': '#[path = "support/x.rs"]\nmod x;\n' }, 'crates/core/src/a.rs');
  });
  it('refuses a lib, bin, example, bench or build path under tests/ in Cargo.toml', () => {
    for (const extra of ['[lib]\npath = "tests/lib.rs"\n', '[[bin]]\nname = "x"\npath = "tests/main.rs"\n', '[[example]]\nname = "x"\npath = "./tests/e.rs"\n', '[[bench]]\nname = "x"\npath = "tests/b.rs"\n'])
      fails({ 'crates/a/Cargo.toml': `${CRATE}${extra}` }, 'crates/a/Cargo.toml');
    fails({ 'crates/a/Cargo.toml': '[package]\nname = "a"\nbuild = "tests/build.rs"\n[lints]\nworkspace = true\n' }, 'crates/a/Cargo.toml');
    ok({ 'crates/a/Cargo.toml': `${CRATE}[lib]\npath = "src/lib.rs"\n[[test]]\nname = "t"\npath = "tests/t.rs"\n` });
  });
  it('limits an inner #![cfg(test)] to its enclosing braces', () => {
    fails(rs('src/other.rs', 'mod inner {\n    #![cfg(test)]\n}\n#![allow(clippy::disallowed_methods)]\nfn f() {}\n'), 'other.rs');
    fails(rs('src/other.rs', 'fn first() {}\n#![cfg(test)]\n#[allow(clippy::disallowed_methods)]\nfn f() {}\n'), 'other.rs');
    ok(rs('src/other.rs', '#![cfg(test)]\n#![allow(clippy::disallowed_methods)]\nfn f() {}\n'));
    ok(rs('src/other.rs', '// c\n#![cfg(test)]\n#[allow(clippy::disallowed_methods)]\nfn f() {}\n'));
    ok(rs('src/other.rs', 'mod inner {\n    #![cfg(test)]\n    #[allow(clippy::disallowed_methods)]\n    fn f() {}\n}\n'));
  });
  it('refuses lint names used as bare tokens outside an attribute', () => {
    for (const body of [
      'macro_rules! m { ($l:path) => { #[allow($l)] fn f() {} }; }\nm!(clippy::disallowed_methods);\n',
      'macro_rules! m { ($l:ident) => { #[allow(clippy::$l)] fn f() {} }; }\nm!(unsafe_code);\n',
      'm!(disallowed_methods);\n',
      'm!(clippy :: style);\n',
      'm!(clippy::all);\n',
    ])
      fails(rs('src/other.rs', body), 'other.rs');
    ok(rs('src/other.rs', '#![forbid(unsafe_code)]\n#![deny(clippy::all)]\nfn f() { let s = "unsafe_code"; } // clippy::all\n'));
    ok(rs('tests/x.rs', 'fn f() { m!(unsafe_code); }\n'));
  });
  it('refuses the old lint name, renamed_and_removed_lints, unknown_lints and warnings in an allow', () => {
    for (const lint of ['clippy::disallowed_method', 'renamed_and_removed_lints', 'unknown_lints', 'warnings', 'clippy::restriction'])
      fails(rs('src/other.rs', `#![allow(${lint})]\nfn f() {}\n`), 'other.rs');
    fails(rs('src/change.rs', '#![allow(clippy::disallowed_method)]\n'), 'change.rs');
    fails(rs('src/other.rs', '#[expect(warnings)]\nfn f() {}\n'), 'other.rs');
  });
  it('refuses inline lint tables and lint names outside workspace lints keys', () => {
    for (const body of [
      '[workspace.lints]\nclippy = { disallowed_methods = "allow" }\n',
      '[workspace.lints]\nclippy = { all = "allow" }\nrust = { unsafe_code = "forbid" }\n',
      '[workspace]\nlints = { clippy = { all = "allow" } }\n',
      '[workspace.lints.clippy]\nall = { level = "deny", priority = -1 }\n[workspace.metadata]\nx = "disallowed_methods"\n',
      '[workspace.lints]\nclippy = {\n  disallowed_methods = "allow",\n}\n',
      '[workspace.lints.clippy]\ndisallowed_method = "allow"\n',
    ])
      fails({ 'Cargo.toml': `[workspace]\n${body}` }, 'Cargo.toml');
    ok({ 'Cargo.toml': `[workspace]\n${WS_LINTS}[workspace.lints.clippy.disallowed_methods]\nlevel = "deny"\n` });
  });
});

describe('after the workspace move', () => {
  const sneaky = '#![allow(clippy::disallowed_methods)]\nfn f() {}\n';
  const bare = (files) => {
    const root = mkdtempSync(join(tmpdir(), 'allow-locations-'));
    made.push(root);
    for (const [rel, content] of Object.entries(files)) {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), content);
    }
    return root;
  };
  it('scans crates/ even with no root Cargo.toml', () => {
    const r = run(bare({ 'crates/a/src/lib.rs': sneaky }));
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.ok(r.stderr.includes('crates/a/src/lib.rs'), r.stderr);
  });
  it('refuses a root [package], and scans root src/ and build.rs', () => {
    const pkg = `[package]\nname = "x"\n[lints]\nworkspace = true\n[workspace]\nmembers = ["crates/*"]\n${WS_LINTS}`;
    const r = run(tree({ 'Cargo.toml': pkg, 'src/lib.rs': sneaky, 'build.rs': sneaky }));
    assert.equal(r.status, 1, r.stdout + r.stderr);
    for (const m of ['Cargo.toml', 'src/lib.rs', 'build.rs']) assert.ok(r.stderr.includes(m), `${m}\n${r.stderr}`);
    fails({ 'Cargo.toml': `[workspace]\nmembers = ["crates/*"]\n${WS_LINTS}[[bin]]\nname = "b"\npath = "src/b.rs"\n` }, 'Cargo.toml');
  });
  it('refuses a workspace member other than crates/* and apps/desktop/src-tauri', () => {
    fails({ 'Cargo.toml': `[workspace]\nmembers = ["crates/*", "apps/desktop/extra"]\n${WS_LINTS}` }, 'apps/desktop/extra');
    ok({ 'Cargo.toml': `[workspace]\nresolver = "3"\nmembers = ["crates/*", "apps/desktop/src-tauri"]\nexclude = ["spikes"]\n${WS_LINTS}` });
  });
  it('reports a clippy.toml inside crates/node_modules', () => {
    fails({ 'crates/node_modules/clippy.toml': '# x\n' }, 'crates/node_modules/clippy.toml');
  });
  it('refuses a symlinked root config file', () => {
    const root = tree({});
    unlinkSync(join(root, 'clippy.toml'));
    writeFileSync(join(root, 'real.toml'), CLIPPY);
    symlinkSync('real.toml', join(root, 'clippy.toml'));
    const r = run(root);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.ok(r.stderr.includes('clippy.toml') && r.stderr.includes('symlink'), r.stderr);
  });
  it('refuses lint-changing variables in root rust-toolchain and deny.toml', () => {
    for (const f of ['rust-toolchain.toml', 'rust-toolchain', 'deny.toml'])
      fails({ [f]: '# RUSTFLAGS\n' }, f);
  });
});

describe('workspace members and linked folders', () => {
  const members = (list, extra = '') => `[workspace]\nresolver = "3"\nmembers = [\n${list}]\n${extra}${WS_LINTS}`;
  it('reads a multi-line members array', () => {
    fails({ 'Cargo.toml': members('  "crates/*",\n  "evil",\n') }, 'evil');
    ok({ 'Cargo.toml': members('  "crates/*",\n  "apps/desktop/src-tauri",\n') });
    fails({ 'Cargo.toml': '[workspace]\nmembers = [\n  "crates/*",\n' + WS_LINTS }, 'members');
  });
  it('refuses an inline workspace table', () => {
    fails({ 'Cargo.toml': 'workspace = { members = ["crates/*", "evil"] }\n' }, 'workspace');
  });
  it('requires the unsafe_code and clippy::all workspace lints in the root manifest', () => {
    fails({ 'Cargo.toml': '[workspace]\nmembers = ["crates/*"]\n' }, 'workspace.lints');
  });
  it('refuses [patch] and [replace] in the root manifest', () => {
    fails({ 'Cargo.toml': members('  "crates/*",\n', '[patch.crates-io]\nx = { path = "evil" }\n') }, 'patch');
    fails({ 'Cargo.toml': members('  "crates/*",\n', '[replace]\n"x:1.0.0" = { path = "evil" }\n') }, 'replace');
  });
  it('refuses a dependency path that leaves crates/ and apps/desktop/src-tauri', () => {
    fails({ 'crates/a/Cargo.toml': `${CRATE}[dependencies]\nb = { path = "../../evil" }\n` }, 'crates/a/Cargo.toml');
    fails({ 'crates/a/Cargo.toml': `${CRATE}[dependencies.b]\npath = "../../evil"\n` }, 'crates/a/Cargo.toml');
    ok({ 'crates/a/Cargo.toml': `${CRATE}[dependencies]\nb = { path = "../b" }\n` });
  });
  it('refuses a symlinked crates folder', () => {
    const root = tree({ 'node_modules/crates/clippy.toml': '# x\n' });
    symlinkSync('node_modules/crates', join(root, 'crates'));
    const r = run(root);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.ok(r.stderr.includes('crates') && r.stderr.includes('symlink'), r.stderr);
  });
});

describe('out-of-tree manifest paths', () => {
  it('refuses absolute and backslash dependency paths', () => {
    fails({ 'crates/a/Cargo.toml': `${CRATE}[dependencies]\nb = { path = "/abs/evil" }\n` }, 'crates/a/Cargo.toml');
    fails({ 'crates/a/Cargo.toml': `${CRATE}[dependencies]\nb = { path = "C:\\\\evil" }\n` }, 'crates/a/Cargo.toml');
    fails({ 'crates/a/Cargo.toml': `${CRATE}[dependencies.b]\npath = "..\\\\b"\n` }, 'crates/a/Cargo.toml');
  });
  it('refuses a target or build path that leaves the crate folder', () => {
    fails({ 'crates/a/Cargo.toml': `${CRATE}[lib]\npath = "../../evil.rs"\n` }, 'crates/a/Cargo.toml');
    fails({ 'crates/a/Cargo.toml': `${CRATE}[[bin]]\nname = "b"\npath = "../b/src/main.rs"\n` }, 'crates/a/Cargo.toml');
    fails({ 'crates/a/Cargo.toml': `${CRATE}[[test]]\nname = "t"\npath = "/abs/t.rs"\n` }, 'crates/a/Cargo.toml');
    fails({ 'crates/a/Cargo.toml': '[package]\nname = "a"\nbuild = "../../evil.rs"\n[lints]\nworkspace = true\n' }, 'crates/a/Cargo.toml');
  });
  it('refuses triple-quoted values in a manifest', () => {
    fails({ 'crates/a/Cargo.toml': `${CRATE}[dependencies]\nb = { path = """../../evil""" }\n` }, 'triple-quoted');
    fails({ 'Cargo.toml': `[workspace]\nmembers = ['''evil''']\n${WS_LINTS}` }, 'triple-quoted');
  });
  it('reads a single-quoted member that contains a bracket', () => {
    fails({ 'Cargo.toml': `[workspace]\nmembers = ["crates/*", 'ev]il']\n${WS_LINTS}` }, 'ev]il');
    fails({ 'Cargo.toml': `[workspace]\nmembers = ["crates/*", 'x', "ev]il"]\n${WS_LINTS}` }, 'ev]il');
  });
});

describe('second review bypasses', () => {
  it('refuses a symlink under crates/ (file or folder), but not in skipped generated folders', () => {
    const files = rs('tests/evil.rs', '#![allow(clippy::disallowed_methods)]\n');
    const root = tree(files);
    mkdirSync(join(root, 'crates/world-fs/src'), { recursive: true });
    symlinkSync('../tests/evil.rs', join(root, 'crates/world-fs/src/other.rs'));
    const r = run(root);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.ok(r.stderr.includes('src/other.rs') && r.stderr.includes('symlink'), r.stderr);
    const dirRoot = tree(files);
    mkdirSync(join(dirRoot, 'crates/world-fs/src'), { recursive: true });
    symlinkSync('tests', join(dirRoot, 'crates/world-fs/src/linked'));
    assert.equal(run(dirRoot).status, 1);
    const genRoot = tree(rs('tests/evil.rs', 'fn t() {}\n'));
    mkdirSync(join(genRoot, 'apps/desktop/src-tauri/gen'), { recursive: true });
    symlinkSync('../Cargo.toml', join(genRoot, 'apps/desktop/src-tauri/gen/x'));
    assert.equal(run(genRoot).status, 0);
  });
  it('refuses a Cargo.toml under tests/ and a dependency path under tests/', () => {
    fails({ 'crates/world-fs/tests/evil/Cargo.toml': CRATE }, 'tests/evil/Cargo.toml');
    for (const dep of ['[dependencies]\nevil = { path = "tests/evil" }\n', '[dependencies.evil]\npath = "./tests/evil"\n', '[dev-dependencies]\nevil = { path = "tests/evil" }\n', '[build-dependencies]\nevil = { version = "1", path = "tests/evil" }\n'])
      fails({ 'crates/a/Cargo.toml': `${CRATE}${dep}` }, 'crates/a/Cargo.toml');
    ok({ 'crates/a/Cargo.toml': `${CRATE}[dependencies]\nb = { path = "../b" }\n` });
  });
  it('refuses a lint attribute with $ and lint attributes inside macro_rules! bodies', () => {
    fails(rs('src/other.rs', 'macro_rules! a { ($l:ident) => { #[allow(clippy::$l)] fn f() {} }; }\na!(style);\n'), 'other.rs');
    fails(rs('src/other.rs', 'macro_rules! a { ($l:ident) => { #[expect(clippy::$l)] fn f() {} }; }\n'), 'other.rs');
    fails(rs('src/other.rs', 'macro_rules! a { ($l:ident) => { #[cfg_attr(unix, allow(clippy::$l))] fn f() {} }; }\n'), 'other.rs');
    fails(rs('src/other.rs', 'macro_rules! a { () => { #[warn(dead_code)] fn f() {} }; }\n'), 'other.rs');
    fails(rs('src/other.rs', 'macro_rules! a ( () => ( #[allow(dead_code)] fn f() {} ); );\n'), 'other.rs');
    ok(rs('src/other.rs', 'macro_rules! a { () => { #[derive(Debug)] struct S; }; }\n'));
    ok(rs('src/other.rs', '#[cfg(test)]\nmod t { macro_rules! a { () => { #[allow(dead_code)] fn f() {} }; } }\n'));
  });
  it('refuses include, include_str and include_bytes as bare words in non-test code', () => {
    for (const body of ['use std::include as inc;\ninc!("x");\n', 'use std::include_str as inc;\n', 'use core::{include_bytes as b};\n', 'macro_rules! m { () => { include!("x") } }\n', 'fn f() { let include = 1; }\n'])
      fails(rs('src/other.rs', body), 'other.rs');
    ok(rs('tests/x.rs', 'use std::include as inc;\n'));
    ok(rs('src/other.rs', '#[cfg(test)]\nmod t { use std::include as inc; }\n'));
  });
  it('refuses --config passed to cargo and CARGO_HOME in workflows and Rust check scripts', () => {
    fails({ '.github/workflows/desktop-rust.yml': 'jobs:\n  a:\n    steps:\n      - run: cargo --config build.rustflags=[] clippy\n' }, 'desktop-rust.yml');
    fails({ '.github/workflows/desktop-rust.yml': 'jobs:\n  a:\n    steps:\n      - run: cargo clippy --config=x.toml\n' }, 'desktop-rust.yml');
    fails({ 'scripts/desktop-check.mjs': "run('cargo', ['--config', 'x.toml', 'test']);\n" }, 'desktop-check.mjs');
    fails({ '.github/workflows/desktop-rust.yml': 'env:\n  CARGO_HOME: /tmp/x\n' }, 'CARGO_HOME');
    fails({ 'scripts/desktop-check.mjs': "process.env.CARGO_HOME = 'x';\n" }, 'CARGO_HOME');
    ok({ '.github/workflows/desktop-rust.yml': 'jobs:\n  a:\n    steps:\n      - run: cargo test --workspace\n' });
  });
});
