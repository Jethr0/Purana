// SPDX-License-Identifier: AGPL-3.0-or-later
import type { Database, DbConnection, FileStore, Platform } from '../adapters.js';
import type { Problem } from '../problems.js';
import { scanWorld } from '../world/load.js';
import { applySchema, dropSchema, SCHEMA_VERSION } from './schema.js';
import { writeScan } from './writer.js';

export interface IndexDeps {
  fs: FileStore;
  db: Database;
  platform: Platform;
  /** e.g. '.purana/index.sqlite' or ':memory:' */
  indexPath: string;
}

export interface SyncReport {
  rebuilt: boolean;
  added: string[];
  changed: string[];
  removed: string[];
  renamed: { from: string; to: string; id: string }[];
  problemCount: number;
}

export interface WorldIndex {
  rebuild(): Promise<SyncReport>;
  sync(): Promise<SyncReport>;
  updatePaths(paths: string[]): Promise<SyncReport>;
  problems(): Promise<Problem[]>;
  connection(): DbConnection;
  close(): Promise<void>;
}

interface ProblemRow {
  path: string;
  code: Problem['code'];
  severity: Problem['severity'];
  message: string;
  start_offset: number | null;
  data: string | null;
}

export async function openIndex(deps: IndexDeps): Promise<WorldIndex> {
  const { fs, db, platform, indexPath } = deps;
  if (indexPath !== ':memory:') {
    const slash = indexPath.lastIndexOf('/');
    if (slash > 0) await fs.mkdirp(indexPath.slice(0, slash));
  }
  const c = await db.open(indexPath, 'readwrite');

  const rows = await c.all<{ name: string }>(`SELECT name FROM sqlite_master WHERE type='table' AND name='meta'`);
  let fresh = rows.length === 0;
  if (!fresh) {
    const v = await c.all<{ value: string }>(`SELECT value FROM meta WHERE key='schema_version'`);
    if (v[0]?.value !== SCHEMA_VERSION) {
      await dropSchema(c);
      fresh = true;
    }
  }
  if (fresh) await applySchema(c);

  const rebuild = async (): Promise<SyncReport> => {
    const scan = await scanWorld(fs, platform);
    const problems = await writeScan(c, scan, {
      schemaVersion: SCHEMA_VERSION,
      builtAt: new Date(platform.now()).toISOString(),
    });
    return {
      rebuilt: true,
      added: scan.files.map((f) => f.path),
      changed: [],
      removed: [],
      renamed: [],
      problemCount: problems.length,
    };
  };

  const index: WorldIndex = {
    rebuild,
    sync: rebuild,
    updatePaths: () => rebuild(),
    async problems() {
      const r = await c.all<ProblemRow>(
        `SELECT path, code, severity, message, start_offset, data FROM problems ORDER BY rowid`,
      );
      return r.map((p) => ({
        path: p.path,
        code: p.code,
        severity: p.severity,
        message: p.message,
        ...(p.start_offset !== null ? { startOffset: p.start_offset } : {}),
        ...(p.data !== null ? { data: JSON.parse(p.data) as unknown } : {}),
      }));
    },
    connection: () => c,
    close: () => c.close(),
  };
  return index;
}
