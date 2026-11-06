// SPDX-License-Identifier: AGPL-3.0-or-later
import type { Problem } from '../problems.js';
import type { ViewerRegistry } from '../world/settings.js';
import { intersect, normaliseVisibility, type Audience } from './audience.js';

export interface Region {
  ord: number;
  start: number;
  end: number;
  audience: Audience;
  isMarker: boolean;
}

const CANDIDATE = /%%\s*\/?\s*purana:/i;
const OPEN = /^\s*%%\s*purana:visible\s+([a-z0-9-]+(?:\s*,\s*[a-z0-9-]+)*)\s*%%\s*$/;
const CLOSE = /^\s*%%\s*\/purana:visible\s*%%\s*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const TYPO = /%%.*visible/i;

interface OpenBlock {
  audience: Audience;
  start: number;
}

/**
 * Splits a body into contiguous audience regions. Every malformed, unclosed or
 * unmatched marker fails closed: everything from it to the end is DM-only.
 */
export function parseVisibilityRegions(
  body: string,
  entry: Audience,
  reg: ViewerRegistry,
): { regions: Region[]; problems: Problem[] } {
  const regions: Region[] = [];
  const problems: Problem[] = [];
  const none: Audience = new Set<string>();
  const stack: OpenBlock[] = [];
  const add = (start: number, end: number, audience: Audience, isMarker: boolean) => {
    if (end > start) regions.push({ ord: regions.length, start, end, audience, isMarker });
  };
  const problem = (code: Problem['code'], severity: Problem['severity'], message: string, startOffset: number) =>
    problems.push({ path: '', code, severity, message, startOffset });
  const current = () => stack[stack.length - 1]?.audience ?? entry;

  let pos = 0; // start of the pending content region
  let fence: { ch: string; len: number } | null = null;
  let ls = 0;
  while (ls < body.length) {
    const nl = body.indexOf('\n', ls);
    const le = nl === -1 ? body.length : nl + 1;
    const text = body.slice(ls, nl === -1 ? body.length : nl).replace(/\r$/, '');

    // Fail closed from this marker line to the end of the body.
    const failFrom = (code: Problem['code'], message: string) => {
      add(pos, ls, current(), false);
      add(ls, body.length, none, false);
      problem(code, 'error', message, ls);
      pos = body.length;
    };

    if (fence) {
      const m = FENCE.exec(text);
      if (m && m[1]![0] === fence.ch && m[1]!.length >= fence.len && text.slice(m[0].length).trim() === '') fence = null;
    } else {
      const f = FENCE.exec(text);
      if (f) {
        fence = { ch: f[1]![0]!, len: f[1]!.length };
      } else if (CANDIDATE.test(text)) {
        const open = OPEN.exec(text);
        if (open) {
          const ids = open[1]!.split(/\s*,\s*/);
          const special = ids.length === 1 && (ids[0] === 'dm' || ids[0] === 'everyone');
          if (!special && (ids.includes('dm') || ids.includes('everyone'))) {
            failFrom('visibility.malformed-marker', 'Visibility marker value cannot combine "dm"/"everyone" with ids.');
            return { regions, problems };
          }
          const n = normaliseVisibility(special ? ids[0] : ids, reg);
          if (n.problem) problem('visibility.unknown-id', 'error', n.problem.message, ls);
          add(pos, ls, current(), false);
          add(ls, le, none, true);
          stack.push({ audience: intersect(current(), n.audience), start: ls });
          pos = le;
        } else if (CLOSE.test(text)) {
          if (stack.length === 0) {
            failFrom('visibility.unmatched-close', 'Closing visibility marker without a matching open.');
            return { regions, problems };
          }
          add(pos, ls, current(), false);
          add(ls, le, none, true);
          stack.pop();
          pos = le;
        } else {
          failFrom('visibility.malformed-marker', 'Malformed visibility marker; the rest of the entry is DM-only.');
          return { regions, problems };
        }
      } else if (TYPO.test(text)) {
        problem('visibility.possible-typo', 'warning', 'Comment mentions "visible" but is not a purana:visible marker.', ls);
      }
    }
    ls = le;
  }

  if (stack.length > 0) {
    const first = stack[0]!.start;
    while (regions.length > 0 && regions[regions.length - 1]!.start >= first) regions.pop();
    add(first, body.length, none, false);
    for (const b of stack) {
      problem('visibility.unclosed-marker', 'error', 'Visibility block is never closed; the rest of the entry is DM-only.', b.start);
    }
    return { regions, problems };
  }
  add(pos, body.length, current(), false);
  return { regions, problems };
}
