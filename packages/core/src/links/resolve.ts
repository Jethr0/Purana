// SPDX-License-Identifier: AGPL-3.0-or-later
import type { RawLink } from '../markdown/parse.js';

export function normaliseKey(s: string): string {
  return s.normalize('NFC').toLowerCase();
}

export interface CatalogEntry {
  id: string;
  path: string;
  title: string;
  aliases: string[];
}

export interface LinkCatalog {
  readonly _brand: 'LinkCatalog';
  /** key (path without .md) -> ids */
  readonly paths: ReadonlyMap<string, readonly string[]>;
  readonly titles: ReadonlyMap<string, readonly string[]>;
  readonly aliases: ReadonlyMap<string, readonly string[]>;
  /** normalised asset path -> original path */
  readonly assets: ReadonlyMap<string, string>;
  /** normalised entry path (with .md) -> id */
  readonly byPath: ReadonlyMap<string, string>;
}

export type Resolution =
  | { status: 'resolved'; id: string }
  | { status: 'resolved-asset'; path: string }
  | { status: 'unresolved' }
  | { status: 'ambiguous'; candidates: string[] };

const stripMd = (p: string): string => p.replace(/\.md$/i, '');

export function linkKeys(e: CatalogEntry): string[] {
  return [...new Set([stripMd(e.path), e.title, ...e.aliases].map(normaliseKey))];
}

function add(m: Map<string, Set<string>>, key: string, id: string): void {
  const set = m.get(key) ?? new Set<string>();
  set.add(id);
  m.set(key, set);
}

const sorted = (m: Map<string, Set<string>>): Map<string, string[]> =>
  new Map([...m].map(([k, v]) => [k, [...v].sort()]));

export function buildLinkCatalog(entries: Iterable<CatalogEntry>, assets: Iterable<string>): LinkCatalog {
  const paths = new Map<string, Set<string>>();
  const titles = new Map<string, Set<string>>();
  const aliases = new Map<string, Set<string>>();
  const byPath = new Map<string, string>();
  for (const e of entries) {
    add(paths, normaliseKey(stripMd(e.path)), e.id);
    add(titles, normaliseKey(e.title), e.id);
    for (const a of e.aliases) add(aliases, normaliseKey(a), e.id);
    byPath.set(normaliseKey(e.path), e.id);
  }
  const assetMap = new Map<string, string>();
  for (const a of assets) assetMap.set(normaliseKey(a), a);
  return {
    _brand: 'LinkCatalog',
    paths: sorted(paths),
    titles: sorted(titles),
    aliases: sorted(aliases),
    assets: assetMap,
    byPath,
  };
}

function decide(ids: readonly string[] | undefined): Resolution | null {
  if (!ids || ids.length === 0) return null;
  const [first] = ids;
  return ids.length === 1 && first !== undefined
    ? { status: 'resolved', id: first }
    : { status: 'ambiguous', candidates: [...ids] };
}

/** Full-path match first, then Obsidian-style partial path (suffix) match. */
function resolvePath(path: string, cat: LinkCatalog): Resolution | null {
  const key = normaliseKey(path);
  const exact = decide(cat.paths.get(key));
  if (exact) return exact;
  const suffix = '/' + key;
  const ids = new Set<string>();
  for (const [p, list] of cat.paths) if (p.endsWith(suffix)) for (const id of list) ids.add(id);
  return decide([...ids].sort());
}

function resolveAsset(target: string, cat: LinkCatalog): Resolution {
  const key = normaliseKey(target);
  const exact = cat.assets.get(key);
  if (exact !== undefined) return { status: 'resolved-asset', path: exact };
  const name = key.slice(key.lastIndexOf('/') + 1);
  const hits: string[] = [];
  for (const [k, original] of cat.assets) if (k.slice(k.lastIndexOf('/') + 1) === name) hits.push(original);
  hits.sort();
  const [only] = hits;
  if (hits.length === 1 && only !== undefined) return { status: 'resolved-asset', path: only };
  return hits.length > 1 ? { status: 'ambiguous', candidates: hits } : { status: 'unresolved' };
}

/** Joins `target` onto the folder of `fromPath` (or the world root if it starts with `/`); null if it escapes the root. */
function joinRelative(fromPath: string, target: string): string | null {
  const out = target.startsWith('/') ? [] : fromPath.split('/').slice(0, -1);
  for (const seg of target.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (out.length === 0) return null;
      out.pop();
    } else out.push(seg);
  }
  return out.join('/');
}

const hasNonMdExtension = (t: string): boolean => {
  const last = t.slice(t.lastIndexOf('/') + 1);
  return /\.[^./\s]+$/.test(last) && !/\.md$/i.test(last);
};

/** Non-.md extension: asset lookup decides unless it finds nothing (the target may be a dotted title). */
function assetFirst(target: string, cat: LinkCatalog): Resolution | null {
  if (!hasNonMdExtension(target)) return null;
  const r = resolveAsset(target, cat);
  return r.status === 'unresolved' ? null : r;
}

export function resolveLink(link: Pick<RawLink, 'kind' | 'target'>, fromPath: string, cat: LinkCatalog): Resolution {
  const { kind, target } = link;
  if (kind === 'mdlink') {
    const joined = joinRelative(fromPath, target);
    if (joined === null) return { status: 'unresolved' };
    const asset = assetFirst(joined, cat);
    if (asset) return asset;
    // Exact relative path only: a broken relative link must not bind to another file.
    return decide(cat.paths.get(normaliseKey(stripMd(joined)))) ?? { status: 'unresolved' };
  }
  if (target === '') {
    const id = cat.byPath.get(normaliseKey(fromPath));
    return id === undefined ? { status: 'unresolved' } : { status: 'resolved', id };
  }
  const asset = assetFirst(target, cat);
  if (asset) return asset;
  const name = stripMd(target);
  const key = normaliseKey(name);
  if (name.includes('/')) return resolvePath(name, cat) ?? { status: 'unresolved' };
  return (
    decide(cat.paths.get(key)) ?? decide(cat.titles.get(key)) ?? decide(cat.aliases.get(key)) ?? { status: 'unresolved' }
  );
}

/**
 * The normalised key a stored link is looked up by (`links.target_key`): a link's resolution can only
 * change when an entry whose `linkKeys`/`pathSuffixKeys` contain this key, or an asset matching it by
 * path or basename, appears, disappears or changes. '' for links that depend only on their own file
 * (`[[#Heading]]`) or can never resolve (a relative link escaping the world root).
 */
export function linkTargetKey(link: Pick<RawLink, 'kind' | 'target'>, fromPath: string): string {
  if (link.kind === 'mdlink') {
    const joined = joinRelative(fromPath, link.target);
    return joined === null ? '' : normaliseKey(stripMd(joined));
  }
  return normaliseKey(stripMd(link.target));
}

/** Every '/'-suffix of an entry's path key ('a/b/c' -> 'a/b/c', 'b/c', 'c'), for partial-path links. */
export function pathSuffixKeys(path: string): string[] {
  const key = normaliseKey(stripMd(path));
  const out = [key];
  for (let i = key.indexOf('/'); i >= 0; i = key.indexOf('/', i + 1)) out.push(key.slice(i + 1));
  return out;
}
