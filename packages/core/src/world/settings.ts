// SPDX-License-Identifier: AGPL-3.0-or-later
import { parseDocument } from 'yaml';
import type { Problem, ProblemCode, Severity } from '../problems.js';

export interface WorldSettings {
  format: number;
  name: string;
  language: string;
  modules: Record<string, unknown>;
  players: { id: string; name: string }[];
  groups: { id: string; name: string; members: string[] }[];
  ids: { autoAssign: 'ask' | 'always' | 'never' };
  ignore: string[];
  export: {
    targets: { id: string; viewer: string; out: string; allowUserImport: boolean }[];
    siteTitle: string | null;
    customCss: string | null;
  };
  passthroughKeys: string[];
}

export interface ViewerRegistry {
  players: ReadonlySet<string>;
  groups: ReadonlyMap<string, ReadonlySet<string>>;
}

const RESERVED = new Set(['dm', 'everyone', 'public', 'inherit']);
const KNOWN = new Set(['purana', 'name', 'language', 'modules', 'viewers', 'ids', 'ignore', 'export', 'passthrough_keys']);
const ID_RE = /^[a-z0-9-]+$/;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

export function defaultSettings(): WorldSettings {
  return {
    format: 1,
    name: '',
    language: 'en',
    modules: {},
    players: [],
    groups: [],
    ids: { autoAssign: 'ask' },
    ignore: [],
    export: { targets: [], siteTitle: null, customCss: null },
    passthroughKeys: [],
  };
}

export function parseSettings(text: string): { settings: WorldSettings; problems: Problem[] } {
  const settings = defaultSettings();
  const problems: Problem[] = [];
  const add = (code: ProblemCode, severity: Severity, message: string): void => {
    problems.push({ path: 'purana.yaml', code, severity, message });
  };

  const doc = parseDocument(text, { prettyErrors: true });
  if (doc.errors.length > 0) {
    add('settings.invalid', 'error', `purana.yaml is not valid YAML: ${doc.errors[0]?.message ?? ''}`);
    return { settings, problems };
  }
  const root: unknown = doc.toJS();
  if (!isObj(root)) {
    add('settings.invalid', 'error', 'purana.yaml must be a YAML map');
    return { settings, problems };
  }

  for (const key of Object.keys(root)) {
    if (!KNOWN.has(key)) add('settings.unknown-key', 'warning', `Unknown top-level key "${key}"`);
  }

  if (typeof root.purana === 'number' && Number.isInteger(root.purana)) settings.format = root.purana;
  else add('settings.invalid', 'warning', '"purana" (format version) should be an integer');

  const name = str(root.name);
  if (name === null || name === '') add('settings.invalid', 'warning', '"name" is missing');
  else settings.name = name;
  settings.language = str(root.language) ?? settings.language;
  if (isObj(root.modules)) settings.modules = root.modules;
  settings.ignore = strList(root.ignore);
  settings.passthroughKeys = strList(root.passthrough_keys);

  if (isObj(root.ids)) {
    const a = root.ids.auto_assign;
    if (a === 'ask' || a === 'always' || a === 'never') settings.ids.autoAssign = a;
    else if (a !== undefined) add('settings.invalid', 'warning', '"ids.auto_assign" must be ask, always or never');
  }

  // Viewers
  const viewers = isObj(root.viewers) ? root.viewers : {};
  const seen = new Set<string>();
  const checkId = (id: unknown, what: string): id is string => {
    if (typeof id !== 'string' || !ID_RE.test(id)) {
      add('settings.invalid', 'error', `${what} id must be lowercase letters, digits and "-"`);
      return false;
    }
    if (RESERVED.has(id)) {
      add('settings.reserved-viewer-id', 'error', `"${id}" is a reserved viewer name`);
      return false;
    }
    if (seen.has(id)) {
      add('settings.duplicate-viewer-id', 'error', `Duplicate viewer id "${id}"`);
      return false;
    }
    return true;
  };
  const playerIds = new Set<string>();
  for (const p of Array.isArray(viewers.players) ? (viewers.players as unknown[]) : []) {
    if (!isObj(p) || !checkId(p.id, 'Player')) continue;
    seen.add(p.id as string);
    playerIds.add(p.id as string);
    settings.players.push({ id: p.id as string, name: str(p.name) ?? (p.id as string) });
  }
  const rawGroups = (Array.isArray(viewers.groups) ? (viewers.groups as unknown[]) : []).filter(isObj);
  const groupIds = new Set(rawGroups.map((g) => g.id).filter((i): i is string => typeof i === 'string'));
  for (const g of rawGroups) {
    if (!checkId(g.id, 'Group')) continue;
    const id = g.id as string;
    seen.add(id);
    let ok = true;
    for (const m of strList(g.members)) {
      if (groupIds.has(m)) {
        add('settings.nested-group', 'error', `Group "${id}" contains group "${m}"; nesting is not supported`);
        ok = false;
      } else if (!playerIds.has(m)) {
        add('settings.invalid', 'error', `Group "${id}" has unknown member "${m}"`);
        ok = false;
      }
    }
    if (ok) settings.groups.push({ id, name: str(g.name) ?? id, members: strList(g.members) });
  }

  // Export
  if (isObj(root.export)) {
    const ex = root.export;
    settings.export.siteTitle = str(ex.site_title);
    settings.export.customCss = str(ex.custom_css);
    for (const t of Array.isArray(ex.targets) ? (ex.targets as unknown[]) : []) {
      if (!isObj(t) || typeof t.id !== 'string' || typeof t.viewer !== 'string' || typeof t.out !== 'string') {
        add('settings.invalid', 'error', 'Export target needs string "id", "viewer" and "out"');
        continue;
      }
      settings.export.targets.push({ id: t.id, viewer: t.viewer, out: t.out, allowUserImport: t.allow_user_import === true });
    }
  }

  return { settings, problems };
}

export function viewerRegistry(s: WorldSettings): ViewerRegistry {
  return {
    players: new Set(s.players.map((p) => p.id)),
    groups: new Map(s.groups.map((g) => [g.id, new Set(g.members)])),
  };
}
