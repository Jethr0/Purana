// SPDX-License-Identifier: AGPL-3.0-or-later
import type { DbConnection } from '../adapters.js';

export const SCHEMA_VERSION = '2';

const DDL = `
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE files (
  path TEXT PRIMARY KEY, kind TEXT NOT NULL,
  size INTEGER NOT NULL, mtime_ms INTEGER NOT NULL, sha256 TEXT NOT NULL,
  entry_id TEXT
);
CREATE TABLE entries (
  id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
  template TEXT, template_version INTEGER,
  visibility TEXT NOT NULL,
  fields TEXT NOT NULL,
  source TEXT, body_sha256 TEXT NOT NULL,
  has_id INTEGER NOT NULL,
  ctime_ms INTEGER, mtime_ms INTEGER
);
CREATE TABLE aliases   (entry_id TEXT NOT NULL, alias TEXT NOT NULL);
CREATE TABLE tags      (entry_id TEXT NOT NULL, tag TEXT NOT NULL);
CREATE TABLE blocks (
  entry_id TEXT NOT NULL, ord INTEGER NOT NULL,
  start_offset INTEGER NOT NULL, end_offset INTEGER NOT NULL,
  visibility TEXT NOT NULL,
  PRIMARY KEY (entry_id, ord)
);
CREATE TABLE links (
  src_id TEXT NOT NULL, block_ord INTEGER,
  kind TEXT NOT NULL,
  raw TEXT NOT NULL, target_id TEXT,
  target_key TEXT NOT NULL,
  status TEXT NOT NULL,
  start_offset INTEGER NOT NULL
);
CREATE TABLE relations (
  src_id TEXT NOT NULL, field TEXT NOT NULL, dst_id TEXT NOT NULL,
  label TEXT NOT NULL, inverse_label TEXT NOT NULL, ord INTEGER NOT NULL
);
CREATE VIEW relations_all AS
  SELECT src_id AS from_id, dst_id AS to_id, label, field, 0 AS inverse FROM relations
  UNION ALL
  SELECT dst_id, src_id, inverse_label, field, 1 FROM relations;
CREATE TABLE templates  (id TEXT PRIMARY KEY, path TEXT NOT NULL, version INTEGER, valid INTEGER NOT NULL, def TEXT NOT NULL);
CREATE TABLE generators (id TEXT PRIMARY KEY, key TEXT NOT NULL, path TEXT NOT NULL, def TEXT NOT NULL);
CREATE TABLE assets     (path TEXT PRIMARY KEY, media_type TEXT, sha256 TEXT NOT NULL);
CREATE TABLE problems   (path TEXT NOT NULL, code TEXT NOT NULL, severity TEXT NOT NULL,
                         message TEXT NOT NULL, start_offset INTEGER, data TEXT);
CREATE VIRTUAL TABLE fts_words   USING fts5(entry_id UNINDEXED, part UNINDEXED, block_ord UNINDEXED, title, aliases, body, fields,
                                            tokenize = 'unicode61 remove_diacritics 2');
CREATE VIRTUAL TABLE fts_trigram USING fts5(entry_id UNINDEXED, part UNINDEXED, block_ord UNINDEXED, title, aliases, body, fields,
                                            tokenize = 'trigram');
CREATE INDEX links_target ON links(target_id);
CREATE INDEX links_src ON links(src_id);
CREATE INDEX links_target_key ON links(target_key);
CREATE INDEX relations_dst ON relations(dst_id);
CREATE INDEX relations_src ON relations(src_id);
CREATE INDEX tags_tag ON tags(tag);
CREATE INDEX tags_entry ON tags(entry_id);
CREATE INDEX aliases_alias ON aliases(alias);
CREATE INDEX aliases_entry ON aliases(entry_id);
CREATE INDEX entries_template ON entries(template);
CREATE INDEX problems_path ON problems(path);
CREATE INDEX generators_path ON generators(path);
CREATE INDEX templates_path ON templates(path);
CREATE VIEW q_entries AS
  SELECT e.id AS id, e.title AS title, e.path AS path, e.template AS template,
         e.template_version AS template_version, e.visibility AS visibility, e.fields AS fields,
         (SELECT COALESCE(json_group_array(tag), '[]') FROM (SELECT tag FROM tags WHERE entry_id = e.id ORDER BY rowid)) AS tags,
         (SELECT COALESCE(json_group_array(alias), '[]') FROM (SELECT alias FROM aliases WHERE entry_id = e.id ORDER BY rowid)) AS aliases
  FROM entries e;
CREATE VIEW q_links AS SELECT src_id, target_id, kind, raw, status FROM links;
CREATE VIEW q_tags AS SELECT entry_id, tag FROM tags;
CREATE VIEW q_aliases AS SELECT entry_id, alias FROM aliases;
CREATE VIEW q_relations AS SELECT * FROM relations_all;
`;

const q = (name: string): string => '"' + name.replace(/"/g, '""') + '"';

/** Drops every table, view and virtual table (including FTS shadow tables). */
export async function dropSchema(c: DbConnection): Promise<void> {
  const objs = await c.all<{ name: string; type: string }>(
    `SELECT name, type FROM sqlite_master WHERE type IN ('view','table') AND name NOT LIKE 'sqlite_%'`,
  );
  for (const o of objs.filter((x) => x.type === 'view')) await c.exec(`DROP VIEW IF EXISTS ${q(o.name)}`);
  // Virtual tables first; their shadow tables disappear with them.
  for (const o of objs.filter((x) => x.type === 'table' && x.name.startsWith('fts_'))) {
    await c.exec(`DROP TABLE IF EXISTS ${q(o.name)}`);
  }
  const rest = await c.all<{ name: string }>(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`,
  );
  for (const o of rest) await c.exec(`DROP TABLE IF EXISTS ${q(o.name)}`);
}

export async function applySchema(c: DbConnection): Promise<void> {
  await c.exec(DDL);
  await c.run(`INSERT INTO meta (key, value) VALUES ('schema_version', ?)`, [SCHEMA_VERSION]);
}
