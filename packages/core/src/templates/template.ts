// SPDX-License-Identifier: AGPL-3.0-or-later
import { parseDocument } from 'yaml';
import { isUlid } from '../ids/ulid.js';
import type { Problem } from '../problems.js';

export type FieldKind = 'text' | 'entry' | 'enum' | 'number' | 'date' | 'image' | 'list';

export interface FieldDef {
  key: string;
  kind: FieldKind;
  label: string;
  help?: string;
  default?: unknown;
  required: boolean;
  /** Raw; normalised by the caller. */
  visibility: 'inherit' | unknown;
  multiline?: boolean;
  maxLength?: number;
  targets?: string[];
  relation?: { label: string; inverse: string };
  options?: string[];
  min?: number;
  max?: number;
  integer?: boolean;
  of?: Omit<FieldDef, 'key' | 'label' | 'required' | 'visibility' | 'relation'>;
}

export interface Template {
  id: string;
  name: string;
  version: number;
  folder: string | null;
  icon: string | null;
  portrait: string | null;
  nameFrom: string[];
  fields: FieldDef[];
  groups: { label: string; fields: string[] }[];
  body: string | null;
  /** Validated shape; executed in a later plan. */
  migrations: unknown[];
}

export const RESERVED_KEYS: ReadonlySet<string> = new Set([
  'id',
  'template',
  'template_version',
  'visibility',
  'aliases',
  'tags',
  'generators',
  'source',
  '_orphaned',
  'cssclasses',
  'publish',
  'permalink',
]);

const KINDS: readonly string[] = ['text', 'entry', 'enum', 'number', 'date', 'image', 'list'];
const NAME_RE = /^[a-z0-9_-]+$/;
const MIGRATION_KEYS = new Set(['from', 'to', 'rename', 'convert', 'default', 'remove']);
const CONVERSIONS = new Set(['to_list', 'to_text', 'to_number']);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const isStrList = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

export function parseTemplate(
  id: string,
  yamlText: string,
  previous?: Template,
): { template: Template | null; problems: Problem[] } {
  const path = `templates/${id}.yaml`;
  const problems: Problem[] = [];
  const invalid = (message: string) =>
    problems.push({ path, code: 'template.invalid', severity: 'error', message });

  if (!NAME_RE.test(id)) invalid(`Template id "${id}" must match ${NAME_RE.source}`);

  const doc = parseDocument(yamlText);
  if (doc.errors.length > 0) {
    invalid(`Invalid YAML: ${doc.errors[0]!.message}`);
    return { template: null, problems };
  }
  const root: unknown = doc.toJS();
  if (!isObj(root)) {
    invalid('Template must be a YAML map');
    return { template: null, problems };
  }

  if (typeof root.name !== 'string' || root.name === '') invalid('`name` must be a non-empty string');
  if (!isInt(root.version) || root.version < 1) invalid('`version` must be a positive integer');

  const fields: FieldDef[] = [];
  if (!Array.isArray(root.fields)) {
    invalid('`fields` must be a list');
  } else {
    const seen = new Set<string>();
    root.fields.forEach((raw, i) => {
      const where = `fields[${i}]`;
      if (!isObj(raw)) return invalid(`${where} must be a map`);
      const key = raw.key;
      if (typeof key !== 'string' || !NAME_RE.test(key)) {
        return invalid(`${where}: \`key\` must match ${NAME_RE.source}`);
      }
      if (RESERVED_KEYS.has(key)) {
        problems.push({
          path,
          code: 'template.reserved-key',
          severity: 'error',
          message: `Field key "${key}" is a reserved key`,
        });
        return;
      }
      if (seen.has(key)) return invalid(`Duplicate field key "${key}"`);
      seen.add(key);
      const def = parseField(raw, key, (m) => invalid(`field "${key}": ${m}`), false);
      if (def) fields.push(def as unknown as FieldDef);
    });
  }

  const keyKind = new Map(fields.map((f) => [f.key, f.kind]));

  const optStr = (k: string): string | null => {
    const v = root[k];
    if (v === undefined || v === null) return null;
    if (typeof v !== 'string') {
      invalid(`\`${k}\` must be a string`);
      return null;
    }
    return v;
  };
  const folder = optStr('folder');
  const icon = optStr('icon');
  const body = optStr('body');

  let portrait = optStr('portrait');
  if (portrait !== null && keyKind.get(portrait) !== 'image') {
    invalid(`\`portrait\` "${portrait}" must name an image field`);
    portrait = null;
  }

  let nameFrom: string[] = [];
  if (root.name_from !== undefined && root.name_from !== null) {
    if (!isStrList(root.name_from)) invalid('`name_from` must be a list of field keys');
    else {
      nameFrom = root.name_from;
      for (const k of nameFrom) {
        if (keyKind.get(k) !== 'entry') invalid(`\`name_from\` "${k}" must name an entry field`);
      }
    }
  }

  const groups: { label: string; fields: string[] }[] = [];
  if (root.groups !== undefined && root.groups !== null) {
    if (!Array.isArray(root.groups)) invalid('`groups` must be a list');
    else {
      for (const g of root.groups) {
        if (!isObj(g) || typeof g.label !== 'string' || !isStrList(g.fields)) {
          invalid('each group needs a string `label` and a list of field keys');
          continue;
        }
        for (const k of g.fields) if (!keyKind.has(k)) invalid(`group "${g.label}" names unknown field "${k}"`);
        groups.push({ label: g.label, fields: g.fields });
      }
    }
  }

  const migrations: unknown[] = [];
  if (root.migrations !== undefined && root.migrations !== null) {
    if (!Array.isArray(root.migrations)) invalid('`migrations` must be a list');
    else {
      root.migrations.forEach((m, i) => {
        const err = migrationError(m);
        if (err) invalid(`migrations[${i}]: ${err}`);
        else migrations.push(m);
      });
    }
  }

  if (problems.length > 0) return { template: null, problems };

  const template: Template = {
    id,
    name: root.name as string,
    version: root.version as number,
    folder,
    icon,
    portrait,
    nameFrom,
    fields,
    groups,
    body,
    migrations,
  };

  if (previous && previous.version === template.version && !sameFields(previous.fields, template.fields)) {
    problems.push({
      path,
      code: 'template.version-not-raised',
      severity: 'error',
      message: `Template "${id}" changed its fields without raising \`version\` (still ${template.version})`,
    });
    return { template: previous, problems };
  }
  return { template, problems };
}

function migrationError(m: unknown): string | null {
  if (!isObj(m)) return 'must be a map';
  for (const k of Object.keys(m)) if (!MIGRATION_KEYS.has(k)) return `unknown key "${k}"`;
  if (!isInt(m.from) || !isInt(m.to) || m.from >= m.to) return '`from` and `to` must be integers with from < to';
  if (m.rename !== undefined && !(isObj(m.rename) && Object.values(m.rename).every((v) => typeof v === 'string'))) {
    return '`rename` must map old keys to new keys';
  }
  if (
    m.convert !== undefined &&
    !(isObj(m.convert) && Object.values(m.convert).every((v) => typeof v === 'string' && CONVERSIONS.has(v)))
  ) {
    return '`convert` values must be to_list, to_text or to_number';
  }
  if (m.default !== undefined && !isObj(m.default)) return '`default` must be a map';
  if (m.remove !== undefined && !isStrList(m.remove)) return '`remove` must be a list of keys';
  return null;
}

/** Parses one field (or an `of` inner field when `inner`). Reports problems via `bad`. */
function parseField(raw: Obj, key: string, bad: (m: string) => void, inner: boolean): Obj | null {
  const kind = raw.kind;
  if (typeof kind !== 'string' || !KINDS.includes(kind)) {
    bad('`kind` must be one of ' + KINDS.join(', '));
    return null;
  }
  const out: Obj = { kind };
  if (!inner) {
    out.key = key;
    out.label = typeof raw.label === 'string' ? raw.label : key;
    out.required = raw.required === true;
    out.visibility = raw.visibility === undefined ? 'inherit' : raw.visibility;
  }
  if (typeof raw.help === 'string') out.help = raw.help;
  if (raw.default !== undefined) out.default = raw.default;
  if (typeof raw.multiline === 'boolean') out.multiline = raw.multiline;
  if (typeof raw.max_length === 'number') out.maxLength = raw.max_length;
  if (isStrList(raw.targets)) out.targets = raw.targets;
  if (typeof raw.min === 'number') out.min = raw.min;
  if (typeof raw.max === 'number') out.max = raw.max;
  if (typeof raw.integer === 'boolean') out.integer = raw.integer;

  if (kind === 'enum') {
    const o = raw.options;
    if (!isStrList(o) || o.length === 0) bad('enum needs a non-empty `options` list');
    else if (o.some((x) => !NAME_RE.test(x))) bad(`enum options must match ${NAME_RE.source}`);
    else if (new Set(o).size !== o.length) bad('enum options must be unique');
    else out.options = o;
  }

  if (kind === 'list') {
    if (!isObj(raw.of)) bad('list needs an `of` map');
    else if (raw.of.kind === 'list') bad('`of` may not be a list');
    else {
      const of = parseField(raw.of, key, bad, true);
      if (of) out.of = of;
    }
  }

  if (raw.relation !== undefined) {
    const ok = kind === 'entry' || (kind === 'list' && isObj(raw.of) && raw.of.kind === 'entry');
    const r = raw.relation;
    if (inner || !ok) bad('`relation` is only allowed on entry or list-of-entry fields');
    else if (!isObj(r) || typeof r.label !== 'string' || typeof r.inverse !== 'string') {
      bad('`relation` needs string `label` and `inverse`');
    } else out.relation = { label: r.label, inverse: r.inverse };
  }
  return out;
}

function sameFields(a: FieldDef[], b: FieldDef[]): boolean {
  const sig = (fs: FieldDef[]) => fs.map((f) => `${f.key}:${f.kind}:${f.of?.kind ?? ''}`).sort().join('|');
  return sig(a) === sig(b);
}

const isAbsent = (v: unknown) => v === null || v === undefined;

function fits(f: Omit<FieldDef, 'key' | 'label' | 'required' | 'visibility' | 'relation'>, v: unknown): boolean {
  switch (f.kind) {
    case 'text':
      return (
        typeof v === 'string' &&
        (f.maxLength === undefined || v.length <= f.maxLength) &&
        (f.multiline === true || !v.includes('\n'))
      );
    case 'number':
      return (
        typeof v === 'number' &&
        Number.isFinite(v) &&
        (f.min === undefined || v >= f.min) &&
        (f.max === undefined || v <= f.max) &&
        (f.integer !== true || Number.isInteger(v))
      );
    case 'enum':
      return typeof v === 'string' && (f.options ?? []).includes(v);
    case 'entry':
      return typeof v === 'string' && isUlid(v);
    case 'image':
      return typeof v === 'string' && v !== '';
    case 'date': {
      if (!isObj(v) || typeof v.text !== 'string') return false;
      if (!isAbsent(v.day) && !isInt(v.day)) return false;
      return isAbsent(v.precision) || (typeof v.precision === 'string' && ['year', 'month', 'day'].includes(v.precision));
    }
    case 'list':
      return Array.isArray(v) && f.of !== undefined && v.every((x) => fits(f.of!, x));
  }
}

export function checkFieldValues(
  t: Template,
  fm: Record<string, unknown>,
  passthrough: ReadonlySet<string>,
): { values: Record<string, unknown>; mismatched: string[]; missingRequired: string[]; unknownKeys: string[] } {
  const values: Record<string, unknown> = {};
  const mismatched: string[] = [];
  const missingRequired: string[] = [];
  const known = new Set<string>();
  for (const f of t.fields) {
    known.add(f.key);
    const v = fm[f.key];
    if (isAbsent(v)) {
      if (f.required) missingRequired.push(f.key);
      continue;
    }
    values[f.key] = v;
    if (f.required && (v === '' || (Array.isArray(v) && v.length === 0))) missingRequired.push(f.key);
    if (!fits(f, v)) mismatched.push(f.key);
  }
  const unknownKeys = Object.keys(fm).filter((k) => !RESERVED_KEYS.has(k) && !known.has(k) && !passthrough.has(k));
  return { values, mismatched, missingRequired, unknownKeys };
}

export function relationRefs(
  t: Template,
  values: Record<string, unknown>,
  mismatched: readonly string[],
): { field: string; dstId: string; label: string; inverseLabel: string; ord: number }[] {
  const refs: { field: string; dstId: string; label: string; inverseLabel: string; ord: number }[] = [];
  for (const f of t.fields) {
    if (!f.relation || mismatched.includes(f.key)) continue;
    const v = values[f.key];
    const items = f.kind === 'list' ? (Array.isArray(v) ? v : []) : [v];
    items.forEach((item, ord) => {
      if (typeof item === 'string' && isUlid(item)) {
        refs.push({ field: f.key, dstId: item, label: f.relation!.label, inverseLabel: f.relation!.inverse, ord });
      }
    });
  }
  return refs;
}
