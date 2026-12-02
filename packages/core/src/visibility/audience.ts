// SPDX-License-Identifier: AGPL-3.0-or-later
import type { ViewerRegistry } from '../world/settings.js';

/** Player ids plus the principal 'public'. The empty set means DM only. */
export type Audience = ReadonlySet<string>;

export interface VisibilityProblem {
  code: 'visibility.malformed-value' | 'visibility.unknown-id';
  message: string;
}

const ID_RE = /^[a-z0-9-]+$/;

const dm = (problem: VisibilityProblem | null): { audience: Audience; problem: VisibilityProblem | null } => ({
  audience: new Set<string>(),
  problem,
});
const malformed = (message: string) => dm({ code: 'visibility.malformed-value', message });

/** Fail closed: anything missing, malformed or unknown is DM-only (empty audience). */
export function normaliseVisibility(
  raw: unknown,
  reg: ViewerRegistry,
): { audience: Audience; problem: VisibilityProblem | null } {
  if (raw === undefined || raw === 'dm') return dm(null);
  if (raw === 'everyone') return { audience: new Set([...reg.players, 'public']), problem: null };
  if (!Array.isArray(raw)) {
    return malformed('Visibility must be "dm", "everyone", or a list of player and group ids.');
  }
  if (raw.length === 0) return malformed('Visibility list is empty.');
  const ids: string[] = [];
  for (const x of raw) {
    if (typeof x !== 'string' || !ID_RE.test(x)) return malformed('Visibility list entries must be ids (a-z, 0-9, "-").');
    if (x === 'dm' || x === 'everyone') return malformed(`"${x}" cannot be combined with ids in a list.`);
    ids.push(x);
  }
  const unknown = ids.filter((id) => !reg.players.has(id) && !reg.groups.has(id));
  if (unknown.length > 0) {
    return dm({ code: 'visibility.unknown-id', message: `Unknown player or group id: ${[...new Set(unknown)].join(', ')}.` });
  }
  const out = new Set<string>();
  for (const id of ids) {
    if (reg.players.has(id)) out.add(id);
    else for (const m of reg.groups.get(id) ?? []) out.add(m);
  }
  return { audience: out, problem: null };
}

export function audienceToJson(a: Audience): string {
  return JSON.stringify([...a].sort());
}

export type Viewer = { kind: 'everyone' } | { kind: 'player'; id: string } | { kind: 'group'; id: string };

/** Principal set of a viewer; null for an unknown viewer or an empty group. */
export function viewerPrincipals(v: Viewer, reg: ViewerRegistry): Audience | null {
  if (v.kind === 'everyone') return new Set(['public']);
  if (v.kind === 'player') return reg.players.has(v.id) ? new Set([v.id]) : null;
  const members = reg.groups.get(v.id);
  return members && members.size > 0 ? new Set(members) : null;
}

/** Visible iff principals is non-empty and a subset of the item's audience. */
export function isVisibleTo(item: Audience, principals: Audience): boolean {
  if (principals.size === 0) return false;
  for (const p of principals) if (!item.has(p)) return false;
  return true;
}

export function intersect(a: Audience, b: Audience): Audience {
  return new Set([...a].filter((x) => b.has(x)));
}

