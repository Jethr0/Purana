// SPDX-License-Identifier: AGPL-3.0-or-later
import type { Database, DbConnection, FileInfo, FileStore, Platform } from '../adapters.js';
import type { Problem } from '../problems.js';
import { classifyPath } from '../world/classify.js';
import { NotAWorldError, readWorldSettings, scanWorld } from '../world/load.js';
import { applyIncremental, NeedsRebuild, type Probe } from './incremental.js';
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

/**
 * The derived SQLite index of a world. `rebuild`, `sync` and `updatePaths` are queued: calls made while
 * another is running wait for it (each runs in its own transaction), so they may be fired without awaiting.
 */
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
  // Never create directories or open a database in a folder that is not a world.
  if (!(await fs.stat('purana.yaml'))) throw new NotAWorldError();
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

  // A new or version-mismatched index has no rows to compare against.
  let needsRebuild = fresh;

  // Serialises writers: a second transaction cannot start inside the first.
  let queue: Promise<unknown> = Promise.resolve();
  const queued = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.then(fn);
    queue = run.catch(() => undefined);
    return run;
  };

  /**
   * Canonical path per id (entries and generators) from the current index, so a full rebuild keeps the
   * same canonical file of a duplicate id (spec 4.2). Empty when the index has no valid rows.
   */
  const knownPaths = async (): Promise<Map<string, string>> => {
    const known = new Map<string, string>();
    const v = await c.all<{ value: string }>(`SELECT value FROM meta WHERE key='schema_version'`);
    if (v[0]?.value !== SCHEMA_VERSION) return known;
    const rows = await c.all<{ id: string; path: string }>(
      `SELECT id, path FROM entries UNION ALL SELECT id, path FROM generators`,
    );
    for (const r of rows) known.set(r.id, r.path);
    return known;
  };

  const rebuild = async (): Promise<SyncReport> => {
    const known = await knownPaths();
    const scan = await scanWorld(fs, platform, { knownPathForId: (id) => known.get(id) });
    const problems = await writeScan(c, scan, {
      schemaVersion: SCHEMA_VERSION,
      builtAt: new Date(platform.now()).toISOString(),
    });
    needsRebuild = false;
    return {
      rebuilt: true,
      added: scan.files.map((f) => f.path),
      changed: [],
      removed: [],
      renamed: [],
      problemCount: problems.length,
    };
  };

  /** One transaction; falls back to a full rebuild when the change set requires it. */
  const incremental = async (candidates: () => Promise<{ paths: Iterable<string>; probe: Probe }>): Promise<SyncReport> => {
    if (needsRebuild) return rebuild();
    try {
      return await c.transaction(async () => {
        const { paths, probe } = await candidates();
        const r = await applyIncremental(c, fs, platform, paths, probe);
        const count = await c.all<{ n: number }>(`SELECT COUNT(*) AS n FROM problems`);
        return { rebuilt: false, ...r, problemCount: count[0]?.n ?? 0 };
      });
    } catch (e) {
      if (e instanceof NeedsRebuild) return rebuild();
      throw e;
    }
  };

  // Files whose size or mtime differ from the index (plus vanished and never-readable ones).
  const syncCandidates = async (): Promise<{ paths: Iterable<string>; probe: Probe }> => {
    const { settings } = await readWorldSettings(fs);
    const listing = new Map<string, FileInfo>();
    for await (const f of fs.list('', { recursive: true })) {
      if (classifyPath(f.path, settings) !== 'ignored') listing.set(f.path, f);
    }
    const indexed = await c.all<{ path: string; size: number; mtime_ms: number }>(`SELECT path, size, mtime_ms FROM files`);
    const paths = new Set<string>();
    const known = new Set<string>();
    for (const f of indexed) {
      known.add(f.path);
      const now = listing.get(f.path);
      if (!now || now.size !== f.size || now.mtimeMs !== f.mtime_ms) paths.add(f.path);
    }
    for (const p of listing.keys()) if (!known.has(p)) paths.add(p);
    const unreadable = await c.all<{ path: string }>(`SELECT DISTINCT path FROM problems WHERE code = 'file.unreadable'`);
    for (const u of unreadable) paths.add(u.path);
    return { paths, probe: (p) => Promise.resolve(listing.get(p) ?? null) };
  };

  const updatePaths = async (paths: string[]): Promise<SyncReport> => {
    if (paths.includes('purana.yaml')) return rebuild();
    return incremental(() => Promise.resolve({ paths, probe: (p) => fs.stat(p) }));
  };

  const index: WorldIndex = {
    rebuild: () => queued(rebuild),
    sync: () => queued(() => incremental(syncCandidates)),
    updatePaths: (paths) => queued(() => updatePaths(paths)),
    async problems() {
      const r = await c.all<ProblemRow>(
        `SELECT path, code, severity, message, start_offset, data FROM problems ORDER BY path, start_offset, code, message, severity, data`,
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
