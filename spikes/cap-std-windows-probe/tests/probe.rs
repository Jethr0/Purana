// SPDX-License-Identifier: AGPL-3.0-or-later
//! Throwaway probe: does `cap-std` confine paths on Windows the way it does on Unix?
//! Every test opens `world/` once with `Dir::open_ambient_dir` and then uses only that handle.
//! Each test prints `PROBE <name> PASS` or `PROBE <name> FAIL <reason>`.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use cap_fs_ext::OpenOptions;
#[cfg(windows)]
use cap_fs_ext::{FollowSymlinks, OpenOptionsFollowExt, OpenOptionsMaybeDirExt};
use cap_std::ambient_authority;
use cap_std::fs::Dir;

const SECRET: &str = "outside secret: synthetic\n";
const PERSON: &str = "# Maren Vos\nHarbour clerk of the Shattered Coast.\n";

struct Fixture {
    // Declared first so the handle drops before the temp folder is removed.
    world: Dir,
    world_path: PathBuf,
    outside_path: PathBuf,
    _tmp: tempfile::TempDir,
}

fn fixture() -> Fixture {
    let tmp = tempfile::tempdir().expect("tempdir");
    let base = tmp.path().join("My Worlds").join("Côte Brisée");
    let world_path = base.join("world");
    let outside_path = base.join("outside");
    fs::create_dir_all(world_path.join("People")).expect("make world");
    fs::create_dir_all(&outside_path).expect("make outside");
    fs::write(world_path.join("People").join("Maren Vos.md"), PERSON).expect("write person");
    fs::write(outside_path.join("secret.md"), SECRET).expect("write secret");
    let world = Dir::open_ambient_dir(&world_path, ambient_authority()).expect("open root");
    Fixture {
        world,
        world_path,
        outside_path,
        _tmp: tmp,
    }
}

/// Run one probe body, print its result line, and fail the test if it failed.
fn run(name: &str, body: impl FnOnce() -> Result<(), String>) {
    match body() {
        Ok(()) => println!("PROBE {name} PASS"),
        Err(reason) => {
            println!("PROBE {name} FAIL {reason}");
            panic!("probe {name} failed: {reason}");
        }
    }
}

fn expect(cond: bool, what: &str) -> Result<(), String> {
    if cond { Ok(()) } else { Err(what.to_string()) }
}

fn secret_unchanged(f: &Fixture) -> Result<(), String> {
    let got = fs::read_to_string(f.outside_path.join("secret.md"))
        .map_err(|e| format!("secret unreadable: {e}"))?;
    expect(got == SECRET, "secret.md changed")?;
    let names: Vec<_> = fs::read_dir(&f.outside_path)
        .map_err(|e| e.to_string())?
        .map(|e| e.map(|e| e.file_name()))
        .collect::<Result<_, _>>()
        .map_err(|e| e.to_string())?;
    expect(names.len() == 1, "outside/ gained or lost entries")
}

#[cfg(windows)]
fn make_junction(link: &Path, target: &Path) -> Result<(), String> {
    let out = std::process::Command::new("cmd")
        .arg("/c")
        .arg("mklink")
        .arg("/J")
        .arg(link)
        .arg(target)
        .output()
        .map_err(|e| format!("mklink did not start: {e}"))?;
    expect(
        out.status.success(),
        &format!(
            "mklink /J failed: {}",
            format!(
                "{} {}",
                String::from_utf8_lossy(&out.stdout),
                String::from_utf8_lossy(&out.stderr)
            )
        ),
    )
}

#[cfg(windows)]
fn make_dir_symlink(link: &Path, target: &Path) -> Result<(), String> {
    std::os::windows::fs::symlink_dir(target, link).map_err(|e| format!("symlink_dir refused: {e}"))
}

#[cfg(unix)]
fn make_dir_symlink(link: &Path, target: &Path) -> Result<(), String> {
    std::os::unix::fs::symlink(target, link).map_err(|e| format!("symlink refused: {e}"))
}

/// ERROR_STOPPED_ON_SYMLINK
#[cfg(windows)]
const STOPPED_ON_SYMLINK: i32 = 1281;

#[cfg(windows)]
fn expect_stopped_on_symlink<T>(r: std::io::Result<T>, what: &str) -> Result<(), String> {
    match r {
        Ok(_) => Err(format!("{what} succeeded")),
        Err(e) => {
            println!(
                "PROBE detail {what}: error={e} raw_os_error={:?}",
                e.raw_os_error()
            );
            expect(
                e.raw_os_error() == Some(STOPPED_ON_SYMLINK),
                &format!(
                    "{what} failed with {e} ({:?}), not ERROR_STOPPED_ON_SYMLINK",
                    e.raw_os_error()
                ),
            )
        }
    }
}

#[cfg(windows)]
fn no_follow_open(dir: &Dir, rel: &str) -> std::io::Result<cap_std::fs::File> {
    let mut opts = OpenOptions::new();
    opts.read(true).maybe_dir(true).follow(FollowSymlinks::No);
    dir.open_with(rel, &opts)
}

/// The five calls from the plan, for a link named `name` that points outside the world.
#[cfg(windows)]
fn outside_link_checks(f: &Fixture, name: &str) -> Result<(), String> {
    expect(
        f.world.open(format!("{name}/secret.md")).is_err(),
        "open through the link succeeded",
    )?;
    expect(
        f.world.open_dir(name).is_err(),
        "open_dir on the link succeeded",
    )?;
    // Control: a plain folder opens with these options, so a refusal below is about the link.
    no_follow_open(&f.world, "People")
        .map_err(|e| format!("control no-follow open of People failed: {e}"))?;
    expect_stopped_on_symlink(no_follow_open(&f.world, name), "no-follow open of the link")?;
    expect(
        f.world.metadata(name).is_err(),
        "metadata followed the link",
    )?;
    let meta = f
        .world
        .symlink_metadata(name)
        .map_err(|e| format!("symlink_metadata failed: {e}"))?;
    let ft = meta.file_type();
    println!(
        "PROBE detail {name}: symlink_metadata is_symlink={} is_dir={} is_file={}",
        ft.is_symlink(),
        ft.is_dir(),
        ft.is_file()
    );
    expect(ft.is_symlink(), "symlink_metadata did not report a symlink")?;
    secret_unchanged(f)
}

#[test]
fn open_root_and_read() {
    run("open_root_and_read", || {
        let f = fixture();
        let text = f
            .world
            .read_to_string("People/Maren Vos.md")
            .map_err(|e| e.to_string())?;
        expect(text == PERSON, "wrong content")?;
        let names: Vec<String> = f
            .world
            .read_dir("People")
            .map_err(|e| e.to_string())?
            .map(|e| e.map(|e| e.file_name().to_string_lossy().into_owned()))
            .collect::<Result<_, _>>()
            .map_err(|e| e.to_string())?;
        expect(names == ["Maren Vos.md"], "listing mismatch")
    });
}

#[cfg(windows)]
#[test]
fn junction_is_refused() {
    run("junction_is_refused", || {
        let f = fixture();
        make_junction(&f.world_path.join("link"), &f.outside_path)?;
        outside_link_checks(&f, "link")
    });
}

#[cfg(windows)]
#[test]
fn directory_symlink_is_refused() {
    run("directory_symlink_is_refused", || {
        let f = fixture();
        make_dir_symlink(&f.world_path.join("slink"), &f.outside_path)?;
        outside_link_checks(&f, "slink")
    });
}

#[cfg(windows)]
#[test]
fn inside_pointing_junction_is_refused() {
    run("inside_pointing_junction_is_refused", || {
        let f = fixture();
        make_junction(
            &f.world_path.join("inner-link"),
            &f.world_path.join("People"),
        )?;
        let plain = f.world.open("inner-link/Maren Vos.md");
        match &plain {
            Ok(_) => {
                println!("PROBE detail inner-link: plain open through inside-pointing junction ok")
            }
            Err(e) => println!(
                "PROBE detail inner-link: plain open refused: {e} raw_os_error={:?}",
                e.raw_os_error()
            ),
        }
        no_follow_open(&f.world, "People")
            .map_err(|e| format!("control no-follow open of People failed: {e}"))?;
        let nofollow = no_follow_open(&f.world, "inner-link");
        println!(
            "PROBE detail inner-link: no-follow open ok={}",
            nofollow.is_ok()
        );
        expect_stopped_on_symlink(nofollow, "no-follow open of the inside-pointing junction")
    });
}

#[test]
fn rename_and_remove_stay_inside() {
    run("rename_and_remove_stay_inside", || {
        let f = fixture();
        f.world.write("a.md", "a").map_err(|e| e.to_string())?;
        f.world
            .rename("a.md", &f.world, "b.md")
            .map_err(|e| format!("rename: {e}"))?;
        f.world
            .remove_file("b.md")
            .map_err(|e| format!("remove file: {e}"))?;
        f.world
            .create_dir("folder")
            .map_err(|e| format!("create_dir: {e}"))?;
        f.world
            .remove_dir("folder")
            .map_err(|e| format!("remove_dir: {e}"))?;

        let link = f.world_path.join("link");
        #[cfg(windows)]
        make_junction(&link, &f.outside_path)?;
        #[cfg(unix)]
        make_dir_symlink(&link, &f.outside_path)?;

        f.world.write("c.md", "c").map_err(|e| e.to_string())?;
        expect(
            f.world
                .rename("link/secret.md", &f.world, "moved.md")
                .is_err(),
            "rename out of the link succeeded",
        )?;
        expect(
            f.world.rename("c.md", &f.world, "link/c.md").is_err(),
            "rename into the link succeeded",
        )?;
        expect(
            f.world.remove_file("link/secret.md").is_err(),
            "remove through the link succeeded",
        )?;
        expect(
            f.world.create_dir("link/made").is_err(),
            "create_dir through the link succeeded",
        )?;
        secret_unchanged(&f)
    });
}

#[test]
fn dot_dot_is_refused() {
    run("dot_dot_is_refused", || {
        let f = fixture();
        expect(
            f.world.open("../outside/secret.md").is_err(),
            "../ open succeeded",
        )?;
        expect(
            f.world.open("People/../../outside/secret.md").is_err(),
            "People/../../ open succeeded",
        )?;
        secret_unchanged(&f)
    });
}

#[cfg(any(windows, target_os = "macos"))]
#[test]
fn names_are_case_insensitive() {
    run("names_are_case_insensitive", || {
        let f = fixture();
        let text = f
            .world
            .read_to_string("people/MAREN VOS.MD")
            .map_err(|e| format!("case-variant open: {e}"))?;
        expect(text == PERSON, "case-variant open read different content")?;
        let again = f.world.open_with(
            "people/MAREN VOS.MD",
            OpenOptions::new().write(true).create_new(true),
        );
        let kind = again.as_ref().err().map(|e| e.kind());
        expect(
            kind == Some(ErrorKind::AlreadyExists),
            &format!("create-new of a case variant gave {kind:?}"),
        )?;
        f.world
            .write("Index.SQLITE", "x")
            .map_err(|e| e.to_string())?;
        let got = f
            .world
            .read_to_string("index.sqlite")
            .map_err(|e| format!("lowercase lookup: {e}"))?;
        expect(got == "x", "index.sqlite did not resolve to Index.SQLITE")
    });
}
