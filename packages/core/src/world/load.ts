// SPDX-License-Identifier: AGPL-3.0-or-later
import type { FileStore, Platform } from '../adapters.js';
import { isFileNotFoundError } from '../adapters.js';
import type { Problem } from '../problems.js';
import { parseTemplate, type Template } from '../templates/template.js';
import { classifyPath, syncConflictPattern, type PathKind } from './classify.js';
import { extractEntryFacts, type EntryContext, type EntryFacts, type FileMeta } from './entry-facts.js';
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
const decoder = new TextDecoder('utf-8');
const encoder = new TextEncoder();

export async function scanWorld(
  fs: FileStore,
  platform: Platform,
  opts: {
    knownPathForId?: (id: string) => string | undefined;
    previousTemplates?: ReadonlyMap<string, Template>;
  } = {},
): Promise<WorldScan> {
  const problems: Problem[] = [];

  const { bytes: settingsBytes, settings, registry, problems: settingsProblems } = await readWorldSettings(fs);
  problems.push(...settingsProblems);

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
      problems.push(unreadableProblem(path, e));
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
    const r = parseTemplateFile(f.path, bytes, opts.previousTemplates);
    problems.push(...r.problems);
    if (r.template) templates.set(r.id, r.template);
    else invalidTemplates.add(r.id);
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
      all.push(await extractMarkdownFacts(m, bytes, ctx, platform));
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

  const { quarantined, dropped } = resolveDuplicateIds(all, opts.knownPathForId);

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


/** Reads and parses purana.yaml; throws NotAWorldError when it is missing. */
export async function readWorldSettings(
  fs: FileStore,
): Promise<{ bytes: Uint8Array; settings: WorldSettings; registry: ViewerRegistry; problems: Problem[] }> {
  let bytes: Uint8Array;
  try {
    bytes = await fs.read('purana.yaml');
  } catch (e) {
    if (isFileNotFoundError(e)) throw new NotAWorldError();
    throw e;
  }
  const parsed = parseSettings(decoder.decode(bytes));
  return { bytes, settings: parsed.settings, registry: viewerRegistry(parsed.settings), problems: parsed.problems };
}

export function unreadableProblem(path: string, e: unknown): Problem {
  return {
    path,
    code: 'file.unreadable',
    severity: 'error',
    message: `Could not read file: ${e instanceof Error ? e.message : String(e)}`,
  };
}

/** Parses `templates/<id>.yaml`. */
export function parseTemplateFile(
  path: string,
  bytes: Uint8Array,
  previousTemplates?: ReadonlyMap<string, Template>,
): { id: string; template: Template | null; problems: Problem[] } {
  const id = path.slice('templates/'.length, -'.yaml'.length);
  const r = parseTemplate(id, decoder.decode(bytes), previousTemplates?.get(id));
  return { id, template: r.template, problems: r.problems };
}

/** Facts for one Markdown file, including the sync-conflict warning. */
export async function extractMarkdownFacts(
  file: FileMeta,
  bytes: Uint8Array,
  ctx: EntryContext,
  platform: Platform,
): Promise<EntryFacts> {
  const facts = await extractEntryFacts(file, decoder.decode(bytes), ctx, (s) => platform.sha256(encoder.encode(s)));
  if (syncConflictPattern(file.path)) {
    facts.problems.push({
      path: file.path,
      code: 'file.sync-conflict',
      severity: 'warning',
      message: 'This looks like a sync-conflict copy.',
    });
  }
  return facts;
}

/**
 * Picks one canonical file per real id among `all` (entries and generators) and quarantines the rest,
 * adding an `id.duplicate` problem to each and hiding it from every viewer. The known path for an id
 * wins when present; otherwise sync-conflict copies rank last, then code-point path order decides.
 */
export function resolveDuplicateIds(
  all: readonly EntryFacts[],
  knownPathForId?: (id: string) => string | undefined,
): { quarantined: WorldScan['quarantined']; dropped: Set<EntryFacts> } {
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
    const known = knownPathForId?.(id);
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
  return { quarantined, dropped };
}
