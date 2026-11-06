// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { classifyPath, parseSettings, syncConflictPattern } from '../src/index.js';

const settingsWithIgnore = (ignore: string[]) => ({ ...parseSettings('purana: 1\nname: X').settings, ignore });

describe('classifyPath', () => {
  it.each([
    ['purana.yaml', 'settings'], ['templates/npc.yaml', 'template'], ['templates/old/npc.yaml', 'other'],
    ['People/Maren Vos.md', 'markdown'], ['generators/coastal-names.md', 'markdown'], ['.obsidian/app.json', 'ignored'],
    ['.purana/index.sqlite', 'ignored'], ['Scratch/a.md', 'ignored'], ['assets/m.webp', 'asset'],
    ['maps/coast.yaml', 'ignored'], ['generators/favourites.yaml', 'other'],
    ['maps/n.md', 'ignored'], ['calendars/x.md', 'ignored'], ['templates/x.md', 'other'], ['assets/notes.md', 'asset'],
  ])('%s -> %s', (p, k) => expect(classifyPath(p, settingsWithIgnore(['Scratch/**']))).toBe(k));
});

describe('ignore globs use POSIX semantics on every OS', () => {
  it('treats backslash as an escape, not a separator', () => {
    const s = settingsWithIgnore(['we\\*ird.md']);
    expect(classifyPath('we*ird.md', s)).toBe('ignored');
    expect(classifyPath('weird.md', s)).toBe('markdown');
  });
});

describe('syncConflictPattern', () => {
  it('detects sync conflicts', () => {
    expect(syncConflictPattern("People/Maren Vos (Ana's conflicted copy 2026-11-06).md")).toBe('dropbox');
    expect(syncConflictPattern('People/Maren Vos.sync-conflict-20261106-120000-ABCDEF1.md')).toBe('syncthing');
    expect(syncConflictPattern('People/Maren Vos (conflict 2026-11-06 1200).md')).toBe('generic');
    expect(syncConflictPattern('People/Maren Vos 2.md')).toBeNull();
  });
});
