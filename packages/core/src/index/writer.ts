// SPDX-License-Identifier: AGPL-3.0-or-later
import type { DbConnection } from '../adapters.js';
import { buildLinkCatalog, resolveLink } from '../links/resolve.js';
import type { Problem } from '../problems.js';
import { audienceToJson } from '../visibility/audience.js';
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

const fileKind = (k: string): string => (k === 'markdown' ? 'entry' : k);

export async function writeScan(
  c: DbConnection,
  scan: WorldScan,
  meta: { schemaVersion: string; builtAt: string },
): Promise<Problem[]> {
  const problems: Problem[] = [...scan.problems];
  await c.transaction(async () => {
    for (const t of TABLES) await c.run(`DELETE FROM ${t}`);

    const catalog = buildLinkCatalog(
      scan.entries.map((e) => ({ id: e.id, path: e.file.path, title: e.title, aliases: e.aliases })),
      scan.assets.map((a) => a.path),
    );

    // files
    const generatorPaths = new Set(scan.generators.map((g) => g.file.path));
    const entryIds = new Map(scan.entries.filter((e) => e.hasId).map((e) => [e.file.path, e.id]));
    for (const f of scan.files) {
      const kind = generatorPaths.has(f.path) ? 'generator' : fileKind(f.kind);
      await c.run(`INSERT INTO files (path, kind, size, mtime_ms, sha256, entry_id) VALUES (?,?,?,?,?,?)`, [
        f.path, kind, f.size, f.mtimeMs, f.sha256, entryIds.get(f.path) ?? null,
      ]);
    }

    for (const [id, t] of scan.templates) {
      await c.run(`INSERT INTO templates (id, path, version, valid, def) VALUES (?,?,?,1,?)`, [
        id, `templates/${id}.yaml`, t.version, JSON.stringify(t),
      ]);
    }
    for (const g of scan.generators) {
      await c.run(`INSERT INTO generators (id, key, path, def) VALUES (?,?,?,'{}')`, [
        g.id, g.generatorKey ?? '', g.file.path,
      ]);
    }
    for (const a of scan.assets) {
      await c.run(`INSERT INTO assets (path, media_type, sha256) VALUES (?,?,?)`, [a.path, mediaType(a.path), a.sha256]);
    }

    const fts = async (id: string, row: { part: string; blockOrd: number | null; title: string; aliases: string; body: string; fields: string }) => {
      const params = [id, row.part, row.blockOrd, row.title, row.aliases, row.body, row.fields];
      for (const t of ['fts_words', 'fts_trigram']) {
        await c.run(`INSERT INTO ${t} (entry_id, part, block_ord, title, aliases, body, fields) VALUES (?,?,?,?,?,?,?)`, params);
      }
    };

    const entryIdSet = new Set(scan.entries.filter((e) => e.hasId).map((e) => e.id));
    for (const e of scan.entries) {
      await c.run(
        `INSERT INTO entries (id, path, title, template, template_version, visibility, fields, source, body_sha256, has_id, ctime_ms, mtime_ms)
         VALUES (?,?,?,?,?,?,?,?,?,?,NULL,?)`,
        [
          e.id, e.file.path, e.title, e.template, e.templateVersion, audienceToJson(e.audience),
          JSON.stringify(e.fields), e.source, e.bodySha256, e.hasId ? 1 : 0, e.file.mtimeMs,
        ],
      );
      for (const a of e.aliases) await c.run(`INSERT INTO aliases (entry_id, alias) VALUES (?,?)`, [e.id, a]);
      for (const t of e.tags) await c.run(`INSERT INTO tags (entry_id, tag) VALUES (?,?)`, [e.id, t]);
      for (const r of e.regions) {
        if (r.isMarker) continue;
        await c.run(`INSERT INTO blocks (entry_id, ord, start_offset, end_offset, visibility) VALUES (?,?,?,?,?)`, [
          e.id, r.ord, r.start, r.end, audienceToJson(r.audience),
        ]);
      }
      for (const row of e.fts) await fts(e.id, row);
      for (const r of e.relations) {
        if (!entryIdSet.has(r.dstId)) continue;
        await c.run(
          `INSERT INTO relations (src_id, field, dst_id, label, inverse_label, ord) VALUES (?,?,?,?,?,?)`,
          [e.id, r.field, r.dstId, r.label, r.inverseLabel, r.ord],
        );
      }
      for (const l of e.links) {
        const res = resolveLink(l, e.file.path, catalog);
        const status = res.status === 'resolved-asset' ? 'resolved' : res.status;
        const target = res.status === 'resolved' ? res.id : null;
        await c.run(`INSERT INTO links (src_id, block_ord, kind, raw, target_id, status, start_offset) VALUES (?,?,?,?,?,?,?)`, [
          e.id, l.regionOrd, l.kind, l.raw, target, status, l.start,
        ]);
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
    }

    // Quarantined files: files table (already written) and problems only.
    for (const p of problems) {
      await c.run(`INSERT INTO problems (path, code, severity, message, start_offset, data) VALUES (?,?,?,?,?,?)`, [
        p.path, p.code, p.severity, p.message, p.startOffset ?? null,
        p.data === undefined ? null : JSON.stringify(p.data),
      ]);
    }

    await c.run(`INSERT INTO meta (key, value) VALUES ('schema_version', ?)`, [meta.schemaVersion]);
    await c.run(`INSERT INTO meta (key, value) VALUES ('built_at', ?)`, [meta.builtAt]);
    await c.run(`INSERT INTO meta (key, value) VALUES ('world_format', ?)`, [String(scan.settings.format)]);
  });
  return problems;
}
