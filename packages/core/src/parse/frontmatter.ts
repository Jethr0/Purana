// SPDX-License-Identifier: AGPL-3.0-or-later
import { parseDocument } from 'yaml';

export interface FrontmatterSplit {
  bom: boolean;
  eol: '\n' | '\r\n';
  data: Record<string, unknown> | null;
  error: { message: string; line: number; column: number } | null;
  /** UTF-16 offset (BOM removed) just after the closing delimiter text; 0 when there is no block. */
  frontmatterEnd: number;
  body: string;
  /** UTF-16 offset (BOM removed) where the body starts. */
  bodyStart: number;
}

const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function splitFrontmatter(input: string): FrontmatterSplit {
  const bom = input.charCodeAt(0) === 0xfeff;
  const text = bom ? input.slice(1) : input;
  const firstNl = text.indexOf('\n');
  const eol: '\n' | '\r\n' = firstNl > 0 && text[firstNl - 1] === '\r' ? '\r\n' : '\n';
  const none: FrontmatterSplit = { bom, eol, data: null, error: null, frontmatterEnd: 0, body: text, bodyStart: 0 };

  if (firstNl < 0 || text.slice(0, firstNl).replace(/\r$/, '') !== '---') return none;

  const yamlStart = firstNl + 1;
  let pos = yamlStart;
  while (pos <= text.length) {
    let nl = text.indexOf('\n', pos);
    const lineEnd = nl < 0 ? text.length : nl;
    const line = text.slice(pos, lineEnd).replace(/\r$/, '');
    if (line === '---' || line === '...') {
      const frontmatterEnd = pos + line.length;
      const bodyStart = nl < 0 ? text.length : nl + 1;
      const yamlText = text.slice(yamlStart, pos);
      const base = { bom, eol, frontmatterEnd, body: text.slice(bodyStart), bodyStart };
      const doc = parseDocument(yamlText, { prettyErrors: true });
      const err = doc.errors[0];
      if (err) {
        const lp = err.linePos?.[0];
        // Errors reported at end-of-input point past the last content line; clamp to it.
        const contentLines = Math.max(1, yamlText.replace(/\r?\n$/, '').split('\n').length);
        const line = Math.min(lp?.line ?? 1, contentLines);
        return { ...base, data: null, error: { message: err.message, line: line + 1, column: lp?.col ?? 1 } };
      }
      const value: unknown = doc.toJS();
      if (value === null || value === undefined) return { ...base, data: {}, error: null };
      if (!isMap(value)) return { ...base, data: null, error: { message: 'Frontmatter must be a YAML map', line: 2, column: 1 } };
      return { ...base, data: value, error: null };
    }
    if (nl < 0) break;
    nl += 1;
    pos = nl;
  }
  return none;
}
