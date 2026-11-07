// SPDX-License-Identifier: AGPL-3.0-or-later
import type { DbConnection, FileInfo, FileStore, Platform } from '../adapters.js';
import { isFileNotFoundError } from '../adapters.js';
import { buildLinkCatalog, resolveLink, type CatalogEntry, type LinkCatalog } from '../links/resolve.js';
import { extractBodyFacts, parseBody, type RawLink } from '../markdown/parse.js';
import type { Problem } from '../problems.js';
import type { Template } from '../templates/template.js';
import { classifyPath, type PathKind } from '../world/classify.js';
import type { EntryContext, EntryFacts, FileMeta } from '../world/entry-facts.js';
import {
  extractMarkdownFacts,
  parseTemplateFile,
  readWorldSettings,
  resolveDuplicateIds,
  unreadableProblem,
} from '../world/load.js';
import {
  catalogEntry,
  deletePathRows,
  fileKind,
  insertAsset,
  insertEntry,
  insertFile,
  insertGenerator,
  insertProblems,
  insertTemplate,
  resolutionKey,
} from './writer.js';

/** Thrown inside the incremental transaction when only a full rebuild can be correct. */
export class NeedsRebuild extends Error {
  constructor(reason: string) {
    super(reason);
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = 'NeedsRebuild';
  }
}

export interface IncrementalResult {
  added: string[];
  changed: string[];
  removed: string[];
  renamed: { from: string; to: string; id: string }[];
}

/** Returns the file's current info, or null when it does not exist. */
export type Probe = (path: string) => Promise<FileInfo | null>;

type ReadState =
  | { state: 'present'; meta: FileMeta; bytes: Uint8Array }
  | { state: 'missing' }
  | { state: 'unreadable'; problem: Problem };

interface Snapshot {
  files: Map<string, { kind: string; size: number; mtime_ms: number; sha256: string }>;
  /** Entry id at each entry path (canonical, non-generator; temporary ids included). */
  entryAt: Map<string, string>;
  /** Real id previously indexed at each Markdown path: entries, generators and quarantined copies. */
  realIdAt: Map<string, string>;
  canonicalPath: Map<string, string>;
  quarantinedPaths: Map<string, string[]>;
  catalog: CatalogEntry[];
  assets: string[];
  realEntryIds: Set<string>;
}

const MAX_ROUNDS = 6;
const isRealId = (id: string): boolean => !id.startsWith('~');
const byCodePoint = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

async function snapshot(c: DbConnection): Promise<Snapshot> {
  const files = new Map(
    (await c.all<{ path: string; kind: string; size: number; mtime_ms: number; sha256: string }>(
      `SELECT path, kind, size, mtime_ms, sha256 FROM files`,
    )).map((f) => [f.path, f]),
  );
  const entries = await c.all<{ id: string; path: string; title: string; has_id: number }>(
    `SELECT id, path, title, has_id FROM entries`,
  );
  const aliases = new Map<string, string[]>();
  for (const a of await c.all<{ entry_id: string; alias: string }>(`SELECT entry_id, alias FROM aliases ORDER BY rowid`)) {
    const list = aliases.get(a.entry_id) ?? [];
    list.push(a.alias);
    aliases.set(a.entry_id, list);
  }
  const generators = await c.all<{ id: string; path: string }>(`SELECT id, path FROM generators`);
  const quarantined = await c.all<{ path: string; id: string }>(
    `SELECT path, json_extract(data, '$.id') AS id FROM problems WHERE code = 'id.duplicate'`,
  );
  const entryAt = new Map<string, string>();
  const realIdAt = new Map<string, string>();
  const canonicalPath = new Map<string, string>();
  const quarantinedPaths = new Map<string, string[]>();
  for (const e of entries) {
    entryAt.set(e.path, e.id);
    if (e.has_id === 1) {
      realIdAt.set(e.path, e.id);
      canonicalPath.set(e.id, e.path);
    }
  }
  for (const g of generators.filter((x) => isRealId(x.id))) {
    realIdAt.set(g.path, g.id);
    canonicalPath.set(g.id, g.path);
  }
  for (const q of quarantined) {
    realIdAt.set(q.path, q.id);
    quarantinedPaths.set(q.id, [...(quarantinedPaths.get(q.id) ?? []), q.path]);
  }
  return {
    files,
    entryAt,
    realIdAt,
    canonicalPath,
    quarantinedPaths,
    catalog: entries.map((e) => ({ id: e.id, path: e.path, title: e.title, aliases: aliases.get(e.id) ?? [] })),
    assets: (await c.all<{ path: string }>(`SELECT path FROM assets`)).map((a) => a.path),
    realEntryIds: new Set(entries.filter((e) => e.has_id === 1).map((e) => e.id)),
  };
}

const catalogSignature = (entries: readonly CatalogEntry[], assets: readonly string[]): string =>
  JSON.stringify([
    [...entries].sort((a, b) => byCodePoint(a.id, b.id)).map((e) => [e.id, e.path, e.title, e.aliases]),
    [...assets].sort(byCodePoint),
  ]);

/**
 * Brings the index up to date with the files at `candidates` (and everything that depends on them),
 * producing exactly the rows a full rebuild would. Runs inside the caller's transaction.
 */
export async function applyIncremental(
  c: DbConnection,
  fs: FileStore,
  platform: Platform,
  candidates: Iterable<string>,
  probe: Probe,
): Promise<IncrementalResult> {
  const { settings, registry, bytes: settingsBytes } = await readWorldSettings(fs);
  const settingsRow = await c.all<{ sha256: string }>(`SELECT sha256 FROM files WHERE path = 'purana.yaml'`);
  if (settingsRow[0]?.sha256 !== (await platform.sha256(settingsBytes))) throw new NeedsRebuild('settings changed');

  // Reads are cached for the whole call: the world is treated as one consistent picture.
  const reads = new Map<string, Promise<ReadState>>();
  const read = (path: string): Promise<ReadState> => {
    let r = reads.get(path);
    if (!r) {
      r = (async (): Promise<ReadState> => {
        const info = await probe(path);
        if (!info) return { state: 'missing' };
        let bytes: Uint8Array;
        try {
          bytes = await fs.read(path);
        } catch (e) {
          if (isFileNotFoundError(e)) return { state: 'missing' };
          return { state: 'unreadable', problem: unreadableProblem(path, e) };
        }
        const meta = { path, size: info.size, mtimeMs: info.mtimeMs, sha256: await platform.sha256(bytes) };
        return { state: 'present', meta, bytes };
      })();
      reads.set(path, r);
    }
    return r;
  };
  const kindOf = (path: string): PathKind => classifyPath(path, settings);

  // Per-path state before the call and after it, for the report.
  const before = new Map<string, { sha: string | null; id: string | undefined }>();
  const after = new Map<string, { sha: string | null; id: string | undefined }>();

  const targetMemo = new Map<string, string | null>();
  /** Re-derives a stored link's target from its raw text; null when that is not reliable. */
  const targetOf = (kind: string, raw: string): string | null => {
    const key = kind + '\u0000' + raw;
    if (!targetMemo.has(key)) {
      const hit = extractBodyFacts(parseBody(raw), raw).links.find((l) => l.start === 0 && l.raw === raw && l.kind === kind);
      targetMemo.set(key, hit ? hit.target : null);
    }
    return targetMemo.get(key)!;
  };

  const round = async (input: Set<string>, forced: Set<string>): Promise<Set<string>> => {
    const snap = await snapshot(c);
    const dirty = new Set<string>();
    const touch = (path: string) => {
      if (!before.has(path)) before.set(path, { sha: snap.files.get(path)?.sha256 ?? null, id: snap.realIdAt.get(path) });
    };

    // 1. Which candidate files really changed (content), and which only moved in time.
    const mtimeOnly: FileMeta[] = [];
    for (const path of [...input, ...forced]) {
      const kind = kindOf(path);
      if (kind === 'ignored') continue;
      const old = snap.files.get(path);
      const r = await read(path);
      if (!forced.has(path) && r.state === 'present' && old?.sha256 === r.meta.sha256) {
        if (old.size !== r.meta.size || old.mtime_ms !== r.meta.mtimeMs) mtimeOnly.push(r.meta);
        continue;
      }
      if (r.state === 'missing' && !old && !forced.has(path)) {
        // Never indexed and gone now; drop any stale problem recorded for it (e.g. unreadable).
        dirty.add(path);
        continue;
      }
      if (kind === 'settings') continue; // unchanged, or we would have rebuilt
      dirty.add(path);
    }

    // 2. Templates: every template file is parsed (they are few) so entries see the current set.
    const templatePaths = new Set([...snap.files].filter(([, f]) => f.kind === 'template').map(([p]) => p));
    for (const p of dirty) if (kindOf(p) === 'template') templatePaths.add(p);
    const templates = new Map<string, Template>();
    const invalidTemplates = new Set<string>();
    const templateProblems = new Map<string, Problem[]>();
    const dirtyTemplateIds: string[] = [];
    for (const p of [...templatePaths].sort(byCodePoint)) {
      const r = await read(p);
      if (r.state === 'present') {
        const t = parseTemplateFile(p, r.bytes);
        templateProblems.set(p, t.problems);
        if (t.template) templates.set(t.id, t.template);
        else invalidTemplates.add(t.id);
      }
      if (r.state !== 'present' || r.meta.sha256 !== snap.files.get(p)?.sha256) {
        dirty.add(p);
        dirtyTemplateIds.push(p.slice('templates/'.length, -'.yaml'.length));
      }
    }
    if (dirtyTemplateIds.length > 0) {
      for (const id of dirtyTemplateIds) {
        for (const e of await c.all<{ path: string }>(`SELECT path FROM entries WHERE template = ?`, [id])) dirty.add(e.path);
      }
      // Generators and quarantined copies are not in `entries` but their facts depend on templates too.
      for (const [path] of snap.realIdAt) if (!snap.entryAt.has(path)) dirty.add(path);
      for (const [path, f] of snap.files) if (f.kind === 'generator') dirty.add(path);
    }
    const ctx: EntryContext = { settings, registry, templates, invalidTemplates };

    // 3. Markdown facts, closed over duplicate-id groups so canonical choice sees every member.
    const facts = new Map<string, EntryFacts>();
    const extracted = new Set<string>();
    for (let grew = true; grew; ) {
      grew = false;
      for (const path of [...dirty]) {
        if (extracted.has(path) || kindOf(path) !== 'markdown') continue;
        extracted.add(path);
        const r = await read(path);
        if (r.state === 'present') facts.set(path, await extractMarkdownFacts(r.meta, r.bytes, ctx, platform));
        const ids = [snap.realIdAt.get(path), facts.get(path)?.hasId ? facts.get(path)!.id : undefined];
        for (const id of ids) {
          if (id === undefined) continue;
          for (const member of [snap.canonicalPath.get(id), ...(snap.quarantinedPaths.get(id) ?? [])]) {
            if (member !== undefined && !dirty.has(member)) {
              dirty.add(member);
              grew = true;
            }
          }
        }
      }
    }
    const all = [...facts.values()];
    const { dropped } = resolveDuplicateIds(all, (id) => snap.canonicalPath.get(id));
    const kept = all.filter((e) => !dropped.has(e));
    const keptEntries = kept.filter((e) => !e.isGenerator);
    const keptGenerators = new Set(kept.filter((e) => e.isGenerator));
    const keptEntrySet = new Set(keptEntries);

    // 4. The catalog and real-id set after this round.
    const catalog = [
      ...snap.catalog.filter((e) => !dirty.has(e.path)),
      ...keptEntries.map(catalogEntry),
    ];
    const assets = snap.assets.filter((a) => !dirty.has(a));
    const realIds = new Set(
      [...snap.realEntryIds].filter((id) => !dirty.has(snap.canonicalPath.get(id) ?? '')),
    );
    for (const e of keptEntries) if (e.hasId) realIds.add(e.id);

    const states = new Map<string, ReadState>();
    for (const p of dirty) {
      if (kindOf(p) === 'ignored') continue;
      const r = await read(p);
      states.set(p, r);
      if (r.state === 'present' && kindOf(p) === 'asset') assets.push(p);
    }
    const linkCatalog: LinkCatalog = buildLinkCatalog(catalog, assets);

    // 5. Write: all deletes first (a renamed entry keeps its id), then inserts.
    for (const p of dirty) {
      touch(p);
      await deletePathRows(c, p, snap.entryAt.get(p));
    }
    const problems: Problem[] = [];
    for (const p of [...dirty].sort(byCodePoint)) {
      const r = states.get(p);
      const kind = kindOf(p);
      after.set(p, { sha: r?.state === 'present' ? r.meta.sha256 : null, id: undefined });
      if (!r || r.state === 'missing') continue;
      if (r.state === 'unreadable') {
        problems.push(r.problem);
        continue;
      }
      if (kind === 'template') {
        const id = p.slice('templates/'.length, -'.yaml'.length);
        await insertFile(c, r.meta, 'template', null);
        const t = templates.get(id);
        if (t) await insertTemplate(c, id, t);
        problems.push(...(templateProblems.get(p) ?? []));
      } else if (kind === 'markdown') {
        const e = facts.get(p)!;
        const isEntry = keptEntrySet.has(e);
        await insertFile(c, r.meta, fileKind(kind, keptGenerators.has(e)), isEntry && e.hasId ? e.id : null);
        if (e.hasId) after.set(p, { sha: r.meta.sha256, id: e.id });
        if (isEntry) problems.push(...(await insertEntry(c, e, linkCatalog, realIds)));
        if (keptGenerators.has(e)) await insertGenerator(c, e);
        problems.push(...e.problems);
      } else {
        await insertFile(c, r.meta, fileKind(kind), null);
        if (kind === 'asset') await insertAsset(c, r.meta);
      }
    }
    await insertProblems(c, problems);
    for (const m of mtimeOnly) {
      if (dirty.has(m.path)) continue;
      await c.run(`UPDATE files SET size = ?, mtime_ms = ? WHERE path = ?`, [m.size, m.mtimeMs, m.path]);
      await c.run(`UPDATE entries SET mtime_ms = ? WHERE path = ?`, [m.mtimeMs, m.path]);
    }

    // 6. What else must be reprocessed: entries whose links now resolve differently, and entries
    //    whose relations point at ids that appeared or disappeared.
    const next = new Set<string>();
    if (catalogSignature(snap.catalog, snap.assets) !== catalogSignature(catalog, assets)) {
      const oldCatalog = buildLinkCatalog(snap.catalog, snap.assets);
      const links = await c.all<{ path: string; kind: RawLink['kind']; raw: string }>(
        `SELECT e.path AS path, l.kind AS kind, l.raw AS raw FROM links l JOIN entries e ON e.id = l.src_id`,
      );
      for (const l of links) {
        if (dirty.has(l.path) || next.has(l.path)) continue;
        const target = targetOf(l.kind, l.raw);
        const link = { kind: l.kind, target: target ?? '' };
        if (
          target === null ||
          resolutionKey(resolveLink(link, l.path, oldCatalog)) !== resolutionKey(resolveLink(link, l.path, linkCatalog))
        ) {
          next.add(l.path);
        }
      }
    }
    const idChanges = [...realIds].filter((id) => !snap.realEntryIds.has(id));
    idChanges.push(...[...snap.realEntryIds].filter((id) => !realIds.has(id)));
    for (const id of idChanges) {
      for (const e of await c.all<{ path: string }>(`SELECT path FROM entries WHERE instr(fields, ?) > 0`, [id])) {
        if (!dirty.has(e.path)) next.add(e.path);
      }
    }
    return next;
  };

  let next = await round(new Set(candidates), new Set());
  for (let i = 1; next.size > 0; i++) {
    if (i >= MAX_ROUNDS) throw new NeedsRebuild('incremental update did not settle');
    next = await round(new Set(), next);
  }

  // Report: compare each touched path before and after the whole call.
  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];
  for (const [path, b] of before) {
    const a = after.get(path)!;
    if (b.sha === null && a.sha !== null) added.push(path);
    else if (b.sha !== null && a.sha === null) removed.push(path);
    else if (b.sha !== null && a.sha !== b.sha) changed.push(path);
  }
  added.sort(byCodePoint);
  removed.sort(byCodePoint);
  changed.sort(byCodePoint);
  const renamed: IncrementalResult['renamed'] = [];
  for (const from of [...removed]) {
    const id = before.get(from)!.id;
    if (id === undefined) continue;
    const to = added.find((p) => after.get(p)!.id === id);
    if (to === undefined) continue;
    renamed.push({ from, to, id });
    removed.splice(removed.indexOf(from), 1);
    added.splice(added.indexOf(to), 1);
  }
  return { added, changed, removed, renamed };
}
