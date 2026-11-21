// SPDX-License-Identifier: AGPL-3.0-or-later
import type { DbConnection } from '../adapters.js';
import { buildLinkCatalog, linkTargetKey, resolveLink, type CatalogEntry, type LinkCatalog } from '../links/resolve.js';
import type { Problem } from '../problems.js';
import type { Template } from '../templates/template.js';
import { audienceToJson } from '../visibility/audience.js';
import type { PathKind } from '../world/classify.js';
import type { EntryFacts, FileMeta } from '../world/entry-facts.js';
import type { WorldScan } from '../world/load.js';

const TABLES = [
  'meta', 'files', 'entries', 'aliases', 'tags', 'blocks', 'links', 'relations',
  'templates', 'generators', 'assets', 'problems', 'fts_words', 'fts_trigram',
];

const mediaTypes: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif', mp3: 'audio/mpeg',
  ogg: 'audio/ogg', wav: 'audio/wav', mp4: 'video/mp4', webm: 'video/webm', pdf: 'application/pdf',
};
const mediaType = (path: string): string | null => {
  const m = /\.([^./]+)$/.exec(path);
  return (m && mediaTypes[m[1]!.toLowerCase()]) || null;
};

/** `files.kind` for a classified path; a canonical generator file is 'generator'. */
export const fileKind = (k: PathKind, canonicalGenerator = false): string =>
  canonicalGenerator ? 'generator' : k === 'markdown' ? 'entry' : k;

export const catalogEntry = (e: EntryFacts): CatalogEntry => ({
  id: e.id, path: e.file.path, title: e.title, aliases: e.aliases,
});

/**
 * Collects rows per INSERT statement so a write round can send each table in one `runMany`.
 * Note: flush() reorders inserts across tables (grouped by statement, in first-seen order), so any future
 * foreign key, trigger or other cross-table ordering dependency must account for it.
 */
export class RowBuffer {
  #rows = new Map<string, unknown[][]>();
  add(sql: string, row: unknown[]): void {
    const rows = this.#rows.get(sql);
    if (rows) rows.push(row);
    else this.#rows.set(sql, [row]);
  }
  async flush(c: DbConnection): Promise<void> {
    const pending = [...this.#rows];
    this.#rows.clear();
    for (const [sql, rows] of pending) await c.runMany(sql, rows);
  }
}

export function insertFile(buf: RowBuffer, f: FileMeta, kind: string, entryId: string | null): void {
  buf.add(`INSERT INTO files (path, kind, size, mtime_ms, sha256, entry_id) VALUES (?,?,?,?,?,?)`, [
    f.path, kind, f.size, f.mtimeMs, f.sha256, entryId,
  ]);
}

export async function insertTemplate(c: DbConnection, id: string, t: Template): Promise<void> {
  await c.run(`INSERT INTO templates (id, path, version, valid, def) VALUES (?,?,?,1,?)`, [
    id, `templates/${id}.yaml`, t.version, JSON.stringify(t),
  ]);
}

export async function insertGenerator(c: DbConnection, g: EntryFacts): Promise<void> {
  await c.run(`INSERT INTO generators (id, key, path, def) VALUES (?,?,?,'{}')`, [g.id, g.generatorKey ?? '', g.file.path]);
}

export async function insertAsset(c: DbConnection, a: FileMeta): Promise<void> {
  await c.run(`INSERT INTO assets (path, media_type, sha256) VALUES (?,?,?)`, [a.path, mediaType(a.path), a.sha256]);
}

export function insertProblems(buf: RowBuffer, problems: readonly Problem[]): void {
  for (const p of problems) {
    buf.add(`INSERT INTO problems (path, code, severity, message, start_offset, data) VALUES (?,?,?,?,?,?)`, [
      p.path, p.code, p.severity, p.message, p.startOffset ?? null,
      p.data === undefined ? null : JSON.stringify(p.data),
    ]);
  }
}

/**
 * Writes a canonical (non-generator) entry and its dependent rows. Relations are written only when
 * their target is in `entryIds`. Returns the link problems (the caller writes `e.problems`).
 */
export async function insertEntry(
  c: DbConnection,
  buf: RowBuffer,
  e: EntryFacts,
  catalog: LinkCatalog,
  entryIds: ReadonlySet<string>,
): Promise<Problem[]> {
  const problems: Problem[] = [];
  await c.run(
    `INSERT INTO entries (id, path, title, template, template_version, visibility, fields, source, body_sha256, has_id, ctime_ms, mtime_ms)
     VALUES (?,?,?,?,?,?,?,?,?,?,NULL,?)`,
    [
      e.id, e.file.path, e.title, e.template, e.templateVersion, audienceToJson(e.audience),
      JSON.stringify(e.fields), e.source, e.bodySha256, e.hasId ? 1 : 0, e.file.mtimeMs,
    ],
  );
  for (const a of e.aliases) buf.add(`INSERT INTO aliases (entry_id, alias) VALUES (?,?)`, [e.id, a]);
  for (const t of e.tags) buf.add(`INSERT INTO tags (entry_id, tag) VALUES (?,?)`, [e.id, t]);
  for (const r of e.regions) {
    if (r.isMarker) continue;
    buf.add(`INSERT INTO blocks (entry_id, ord, start_offset, end_offset, visibility) VALUES (?,?,?,?,?)`, [
      e.id, r.ord, r.start, r.end, audienceToJson(r.audience),
    ]);
  }
  for (const row of e.fts) {
    const params = [e.id, row.part, row.blockOrd, row.title, row.aliases, row.body, row.fields];
    for (const t of ['fts_words', 'fts_trigram']) {
      buf.add(`INSERT INTO ${t} (entry_id, part, block_ord, title, aliases, body, fields) VALUES (?,?,?,?,?,?,?)`, params);
    }
  }
  for (const r of e.relations) {
    if (!entryIds.has(r.dstId)) continue;
    buf.add(`INSERT INTO relations (src_id, field, dst_id, label, inverse_label, ord) VALUES (?,?,?,?,?,?)`, [
      e.id, r.field, r.dstId, r.label, r.inverseLabel, r.ord,
    ]);
  }
  for (const l of e.links) {
    const res = resolveLink(l, e.file.path, catalog);
    const status = res.status === 'resolved-asset' ? 'resolved' : res.status;
    const target = res.status === 'resolved' ? res.id : null;
    buf.add(
      `INSERT INTO links (src_id, block_ord, kind, raw, target_id, target_key, status, start_offset) VALUES (?,?,?,?,?,?,?,?)`,
      [e.id, l.regionOrd, l.kind, l.raw, target, linkTargetKey(l, e.file.path), status, l.start],
    );
    if (res.status === 'unresolved') {
      problems.push({
        path: e.file.path, code: 'link.unresolved', severity: 'info',
        message: `Link ${l.raw} does not resolve.`, startOffset: e.bodyStart + l.start,
      });
    } else if (res.status === 'ambiguous') {
      problems.push({
        path: e.file.path, code: 'link.ambiguous', severity: 'warning',
        message: `Link ${l.raw} is ambiguous.`, startOffset: e.bodyStart + l.start,
        data: { candidates: res.candidates },
      });
    }
  }
  return problems;
}

/** Runs `sql` over `values` in chunks; the marker `(?*)` in `sql` becomes each chunk's placeholder list. */
export async function inChunks(c: DbConnection, sql: string, values: readonly string[]): Promise<void> {
  const CHUNK = 500; // well under SQLite's bound-parameter limit
  for (let i = 0; i < values.length; i += CHUNK) {
    const part = values.slice(i, i + CHUNK);
    await c.run(sql.replace('(?*)', `(${part.map(() => '?').join(',')})`), part);
  }
}

/** Deletes, in bulk, every row derived from the files at `paths` whose entries had ids `entryIds`. */
export async function deleteRowsFor(c: DbConnection, paths: readonly string[], entryIds: readonly string[]): Promise<void> {
  for (const t of ['files', 'templates', 'generators', 'assets', 'problems']) {
    await inChunks(c, `DELETE FROM ${t} WHERE path IN (?*)`, paths);
  }
  await inChunks(c, `DELETE FROM entries WHERE id IN (?*)`, entryIds);
  for (const t of ['aliases', 'tags', 'blocks', 'fts_words', 'fts_trigram']) {
    await inChunks(c, `DELETE FROM ${t} WHERE entry_id IN (?*)`, entryIds);
  }
  for (const t of ['links', 'relations']) await inChunks(c, `DELETE FROM ${t} WHERE src_id IN (?*)`, entryIds);
}

export async function writeScan(
  c: DbConnection,
  scan: WorldScan,
  meta: { schemaVersion: string; builtAt: string },
): Promise<Problem[]> {
  const problems: Problem[] = [...scan.problems];
  await c.transaction(async () => {
    for (const t of TABLES) await c.run(`DELETE FROM ${t}`);

    const catalog = buildLinkCatalog(scan.entries.map(catalogEntry), scan.assets.map((a) => a.path));

    const generatorPaths = new Set(scan.generators.map((g) => g.file.path));
    const entryIds = new Map(scan.entries.filter((e) => e.hasId).map((e) => [e.file.path, e.id]));
    const buf = new RowBuffer();
    for (const f of scan.files) {
      insertFile(buf, f, fileKind(f.kind, generatorPaths.has(f.path)), entryIds.get(f.path) ?? null);
    }
    for (const [id, t] of scan.templates) await insertTemplate(c, id, t);
    for (const g of scan.generators) await insertGenerator(c, g);
    for (const a of scan.assets) await insertAsset(c, a);

    const entryIdSet = new Set(entryIds.values());
    for (const e of scan.entries) problems.push(...(await insertEntry(c, buf, e, catalog, entryIdSet)));

    // Quarantined files: files table (already written) and problems only.
    insertProblems(buf, problems);
    await buf.flush(c);

    await c.run(`INSERT INTO meta (key, value) VALUES ('schema_version', ?)`, [meta.schemaVersion]);
    await c.run(`INSERT INTO meta (key, value) VALUES ('built_at', ?)`, [meta.builtAt]);
    await c.run(`INSERT INTO meta (key, value) VALUES ('world_format', ?)`, [String(scan.settings.format)]);
  });
  return problems;
}
