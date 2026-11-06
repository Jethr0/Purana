// SPDX-License-Identifier: AGPL-3.0-or-later
import type { FileStore, Platform } from '../adapters.js';
import { isFileNotFoundError } from '../adapters.js';
import type { Problem } from '../problems.js';
import { parseTemplate, type Template } from '../templates/template.js';
import { classifyPath, syncConflictPattern, type PathKind } from './classify.js';
import { extractEntryFacts, type EntryFacts, type FileMeta } from './entry-facts.js';
import { parseSettings, viewerRegistry, type ViewerRegistry, type WorldSettings } from './settings.js';

export class NotAWorldError extends Error {
  constructor() {
    super('Not a Purana world: purana.yaml is missing.');
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = 'NotAWorldError';
  }
}

export interface WorldScan {
  settings: WorldSettings;
  registry: ViewerRegistry;
  templates: Map<string, Template>;
  /** Canonical entries only, sorted by path. */
  entries: EntryFacts[];
  quarantined: { facts: EntryFacts; reason: 'duplicate-id'; canonicalPath: string }[];
  /** Sorted by path. */
  generators: EntryFacts[];
  assets: FileMeta[];
  files: (FileMeta & { kind: PathKind })[];
  problems: Problem[];
}

const byPath = <T extends { path: string }>(a: T, b: T): number => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
const factsByPath = (a: EntryFacts, b: EntryFacts): number => byPath(a.file, b.file);

export async function scanWorld(
  fs: FileStore,
  platform: Platform,
  opts: {
    knownPathForId?: (id: string) => string | undefined;
    previousTemplates?: ReadonlyMap<string, Template>;
  } = {},
): Promise<WorldScan> {
  const decoder = new TextDecoder('utf-8');
  const encoder = new TextEncoder();
  const problems: Problem[] = [];

  let settingsBytes: Uint8Array;
  try {
    settingsBytes = await fs.read('purana.yaml');
  } catch (e) {
    if (isFileNotFoundError(e)) throw new NotAWorldError();
    throw e;
  }
  const parsedSettings = parseSettings(decoder.decode(settingsBytes));
  const settings = parsedSettings.settings;
  problems.push(...parsedSettings.problems);
  const registry = viewerRegistry(settings);

  const infos: FileInfoLite[] = [];
  for await (const f of fs.list('', { recursive: true })) infos.push(f);
  infos.sort(byPath);

  const classified = infos.map((f) => ({ ...f, kind: classifyPath(f.path, settings) }));

  // Reads a file; null when it vanished or could not be read (a problem is recorded for the latter).
  const readFile = async (path: string): Promise<Uint8Array | null> => {
    try {
      return await fs.read(path);
    } catch (e) {
      if (isFileNotFoundError(e)) return null;
      problems.push({
        path,
        code: 'file.unreadable',
        severity: 'error',
        message: `Could not read file: ${e instanceof Error ? e.message : String(e)}`,
      });
      return null;
    }
  };

  const files: WorldScan['files'] = [];
  const meta = async (f: FileInfoLite, bytes: Uint8Array): Promise<FileMeta> => ({
    path: f.path,
    size: f.size,
    mtimeMs: f.mtimeMs,
    sha256: await platform.sha256(bytes),
  });

  // Templates
  const templates = new Map<string, Template>();
  const invalidTemplates = new Set<string>();
  for (const f of classified.filter((x) => x.kind === 'template')) {
    const bytes = await readFile(f.path);
    if (!bytes) continue;
    files.push({ ...(await meta(f, bytes)), kind: 'template' });
    const id = f.path.slice('templates/'.length, -'.yaml'.length);
    const r = parseTemplate(id, decoder.decode(bytes), opts.previousTemplates?.get(id));
    problems.push(...r.problems);
    if (r.template) templates.set(id, r.template);
    else invalidTemplates.add(id);
  }

  // Markdown and assets
  const ctx = { settings, registry, templates, invalidTemplates };
  const all: EntryFacts[] = [];
  const assets: FileMeta[] = [];
  for (const f of classified) {
    if (f.kind === 'settings') {
      files.push({ ...(await meta(f, settingsBytes)), kind: 'settings' });
    } else if (f.kind === 'markdown') {
      const bytes = await readFile(f.path);
      if (!bytes) continue;
      const m = await meta(f, bytes);
      files.push({ ...m, kind: 'markdown' });
      const facts = await extractEntryFacts(m, decoder.decode(bytes), ctx, (s) => platform.sha256(encoder.encode(s)));
      if (syncConflictPattern(f.path)) {
        facts.problems.push({
          path: f.path,
          code: 'file.sync-conflict',
          severity: 'warning',
          message: 'This looks like a sync-conflict copy.',
        });
      }
      all.push(facts);
    } else if (f.kind === 'asset') {
      const bytes = await readFile(f.path);
      if (!bytes) continue;
      const m = await meta(f, bytes);
      assets.push(m);
      files.push({ ...m, kind: 'asset' });
    } else if (f.kind === 'other') {
      const bytes = await readFile(f.path);
      if (!bytes) continue;
      files.push({ ...(await meta(f, bytes)), kind: 'other' });
    }
  }

  // Duplicate ids span entries and generators; temporary ids are unique per path.
  const groups = new Map<string, EntryFacts[]>();
  for (const e of all) {
    if (!e.hasId) continue;
    const g = groups.get(e.id);
    if (g) g.push(e);
    else groups.set(e.id, [e]);
  }
  const quarantined: WorldScan['quarantined'] = [];
  const dropped = new Set<EntryFacts>();
  for (const [id, group] of groups) {
    if (group.length < 2) continue;
    // Code-point order, except that sync-conflict copies never outrank a regular file
    // (' (' sorts before '.md', so plain code-point order would pick the copy).
    const conflict = (e: EntryFacts) => (syncConflictPattern(e.file.path) ? 1 : 0);
    group.sort((a, b) => conflict(a) - conflict(b) || factsByPath(a, b));
    const known = opts.knownPathForId?.(id);
    const canonical = group.find((e) => e.file.path === known) ?? group[0]!;
    for (const e of group) {
      if (e === canonical) continue;
      e.problems.push({
        path: e.file.path,
        code: 'id.duplicate',
        severity: 'error',
        message: `Duplicate id ${id}; the canonical file is ${canonical.file.path}.`,
        data: { id, canonicalPath: canonical.file.path },
      });
      // Defence in depth: a quarantined file is never visible to anyone.
      const none = new Set<string>();
      e.audience = none;
      e.regions = e.regions.map((r) => ({ ...r, audience: none }));
      quarantined.push({ facts: e, reason: 'duplicate-id', canonicalPath: canonical.file.path });
      dropped.add(e);
    }
  }
  quarantined.sort((a, b) => factsByPath(a.facts, b.facts));

  const kept = all.filter((e) => !dropped.has(e)).sort(factsByPath);
  for (const e of all) problems.push(...e.problems);

  return {
    settings,
    registry,
    templates,
    entries: kept.filter((e) => !e.isGenerator),
    quarantined,
    generators: kept.filter((e) => e.isGenerator),
    assets: assets.sort(byPath),
    files: files.sort(byPath),
    problems,
  };
}

type FileInfoLite = { path: string; size: number; mtimeMs: number };
