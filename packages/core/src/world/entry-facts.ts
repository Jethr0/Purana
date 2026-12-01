// SPDX-License-Identifier: AGPL-3.0-or-later
import { isUlid } from '../ids/ulid.js';
import { blankComments } from '../markdown/comments.js';
import { extractBodyFacts, parseBody, type RawLink } from '../markdown/parse.js';
import { splitFrontmatter } from '../parse/frontmatter.js';
import type { Problem } from '../problems.js';
import { checkFieldValues, relationRefs, type Template } from '../templates/template.js';
import { normaliseVisibility, type Audience } from '../visibility/audience.js';
import { parseVisibilityRegions, type Region } from '../visibility/regions.js';
import type { ViewerRegistry, WorldSettings } from './settings.js';

export interface FileMeta {
  path: string;
  size: number;
  mtimeMs: number;
  sha256: string;
}

export interface EntryContext {
  settings: WorldSettings;
  registry: ViewerRegistry;
  /** Valid templates only. */
  templates: ReadonlyMap<string, Template>;
  /** Ids of templates that exist but failed validation (only used to word template.unknown). */
  invalidTemplates?: ReadonlySet<string>;
}

export interface FtsRow {
  part: string;
  blockOrd: number | null;
  title: string;
  aliases: string;
  body: string;
  fields: string;
}

export interface EntryFacts {
  file: FileMeta;
  id: string;
  hasId: boolean;
  title: string;
  template: string | null;
  templateVersion: number | null;
  isGenerator: boolean;
  generatorKey: string | null;
  audience: Audience;
  fields: Record<string, unknown>;
  aliases: string[];
  tags: string[];
  source: string | null;
  generators: string[];
  /** UTF-16 offset of the body within the file (BOM removed). Region, link and fts offsets are body-relative. */
  bodyStart: number;
  bodySha256: string;
  regions: Region[];
  links: (RawLink & { regionOrd: number })[];
  relations: ReturnType<typeof relationRefs>;
  fts: FtsRow[];
  invalidYaml: boolean;
  problems: Problem[];
}

const strList = (v: unknown): string[] =>
  typeof v === 'string' ? [v] : Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

function renderField(v: unknown): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  if (Array.isArray(v)) return v.map(renderField).filter((s) => s !== '').join(', ');
  if (typeof v === 'object' && v !== null && typeof (v as { text?: unknown }).text === 'string') {
    return (v as { text: string }).text;
  }
  return '';
}

export function titleFromPath(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return name.replace(/\.md$/i, '').normalize('NFC');
}

export async function extractEntryFacts(
  file: FileMeta,
  text: string,
  ctx: EntryContext,
  sha256: (s: string) => Promise<string>,
): Promise<EntryFacts> {
  const path = file.path;
  const title = titleFromPath(path);
  const problems: Problem[] = [];
  const add = (p: Omit<Problem, 'path'>) => problems.push({ path, ...p });
  const split = splitFrontmatter(text);
  const none: Audience = new Set<string>();

  const base = {
    file,
    title,
    template: null,
    templateVersion: null,
    isGenerator: false,
    generatorKey: null,
    fields: {},
    aliases: [],
    tags: [],
    source: null,
    generators: [],
    relations: [],
    links: [],
  } satisfies Partial<EntryFacts>;

  const tempId = async () => '~' + (await sha256(path)).slice(0, 25);

  if (split.error) {
    const body = split.bom ? text.slice(1) : text;
    add({
      code: 'frontmatter.invalid-yaml',
      severity: 'error',
      message: `Invalid YAML frontmatter: ${split.error.message}`,
      data: { line: split.error.line, column: split.error.column },
    });
    return {
      ...base,
      id: await tempId(),
      hasId: false,
      audience: none,
      bodyStart: 0,
      bodySha256: await sha256(body),
      regions: [{ ord: 0, start: 0, end: body.length, audience: none, isMarker: false }],
      fts: [
        { part: 'head', blockOrd: null, title, aliases: '', body: '', fields: '' },
        { part: 'body', blockOrd: 0, title, aliases: '', body: blankComments(body), fields: '' },
      ],
      invalidYaml: true,
      problems,
    };
  }

  const fm = split.data ?? {};
  const body = split.body;

  // Identity
  const rawId = fm.id;
  let id: string;
  let hasId = false;
  if (typeof rawId === 'string' && isUlid(rawId)) {
    id = rawId;
    hasId = true;
  } else {
    id = await tempId();
    if (rawId !== undefined && rawId !== null) {
      add({ code: 'id.invalid', severity: 'error', message: `The id "${String(rawId)}" is not a valid ULID.` });
    }
    add({ code: 'id.missing', severity: 'info', message: 'This file has no valid id.' });
  }

  const gen = fm['fcg-generator'];
  const isGenerator = gen !== undefined && gen !== null && gen !== '' && gen !== false;
  const generatorKey = typeof fm['fcg-key'] === 'string' ? fm['fcg-key'] : null;

  // Visibility
  let audience: Audience;
  const vis = normaliseVisibility(fm.visibility, ctx.registry);
  if (vis.problem) add({ code: vis.problem.code, severity: 'error', message: vis.problem.message });
  audience = vis.audience;
  if (!hasId || isGenerator) audience = none;

  // Regions
  const parsed = parseVisibilityRegions(body, audience, ctx.registry);
  for (const p of parsed.problems) {
    problems.push({
      ...p,
      path,
      ...(p.startOffset !== undefined ? { startOffset: split.bodyStart + p.startOffset } : {}),
    });
  }
  const regions = parsed.regions;

  // Per-region parse: text and tags of a region come only from that region's own slice,
  // so hidden text can never be merged into a wider region by Markdown paragraph joining.
  const sameSet = (x: Audience, y: Audience) => x.size === y.size && [...x].every((v) => y.has(v));
  const regionFacts = new Map<number, ReturnType<typeof extractBodyFacts>>();
  for (const r of regions) {
    if (r.isMarker) continue;
    // Comments are DM notes: blank them (same length, line breaks kept) before parsing.
    const slice = blankComments(body.slice(r.start, r.end));
    regionFacts.set(r.ord, extractBodyFacts(parseBody(slice), slice));
  }

  // Links come from the per-region parse too, so a link never spans a region boundary.
  const links: EntryFacts['links'] = [];
  for (const r of regions) {
    if (r.isMarker) continue;
    for (const l of regionFacts.get(r.ord)?.links ?? []) links.push({ ...l, start: r.start + l.start, regionOrd: r.ord });
  }

  // Tags: frontmatter plus inline tags from regions with exactly the entry's audience.
  const inlineTags: string[] = [];
  for (const r of regions) {
    if (!r.isMarker && sameSet(r.audience, audience)) inlineTags.push(...(regionFacts.get(r.ord)?.tags ?? []));
  }
  const tags: string[] = [];
  const seenTags = new Set<string>();
  for (const t of [...strList(fm.tags).map((s) => s.replace(/^#/, '')), ...inlineTags]) {
    if (t === '' || seenTags.has(t.toLowerCase())) continue;
    seenTags.add(t.toLowerCase());
    tags.push(t);
  }

  const aliases = strList(fm.aliases);
  const generators = (Array.isArray(fm.generators) ? fm.generators : []).filter(
    (x): x is string => typeof x === 'string' && isUlid(x),
  );
  const source = typeof fm.source === 'string' ? fm.source : null;

  // Template and fields
  const template = typeof fm.template === 'string' ? fm.template : null;
  const templateVersion =
    typeof fm.template_version === 'number' && Number.isInteger(fm.template_version) ? fm.template_version : null;
  let fields: Record<string, unknown> = {};
  let relations: EntryFacts['relations'] = [];
  const ftsFields: FtsRow[] = [];
  if (template !== null) {
    const t = ctx.templates.get(template);
    if (!t) {
      const invalid = ctx.invalidTemplates?.has(template) === true;
      add({
        code: 'template.unknown',
        severity: 'warning',
        message: invalid ? `Template "${template}" is invalid.` : `Template "${template}" does not exist.`,
      });
    } else {
      const checked = checkFieldValues(t, fm, new Set(ctx.settings.passthroughKeys));
      fields = checked.values;
      relations = relationRefs(t, fields, checked.mismatched);
      for (const key of checked.mismatched) {
        add({ code: 'field.kind-mismatch', severity: 'warning', message: `Field "${key}" does not match its template kind.` });
      }
      for (const key of checked.missingRequired) {
        add({ code: 'field.required-missing', severity: 'warning', message: `Required field "${key}" is missing.` });
      }
      for (const f of t.fields) {
        if (!(f.key in fields) || checked.mismatched.includes(f.key)) continue;
        const rendered = renderField(fields[f.key]);
        if (rendered !== '') {
          ftsFields.push({ part: `field:${f.key}`, blockOrd: null, title: '', aliases: '', body: '', fields: rendered });
        }
      }
    }
  }

  // FTS
  const fts: FtsRow[] = [
    { part: 'head', blockOrd: null, title, aliases: aliases.join(' '), body: '', fields: '' },
  ];
  for (const r of regions) {
    if (r.isMarker) continue;
    const runs = (regionFacts.get(r.ord)?.text ?? []).map((x) => x.value);
    if (runs.length === 0) continue;
    fts.push({ part: 'body', blockOrd: r.ord, title: '', aliases: '', body: runs.join(' '), fields: '' });
  }
  fts.push(...ftsFields);

  return {
    file,
    id,
    hasId,
    title,
    template,
    templateVersion,
    isGenerator,
    generatorKey,
    audience,
    fields,
    aliases,
    tags,
    source,
    generators,
    bodyStart: split.bodyStart,
    bodySha256: await sha256(body),
    regions,
    links,
    relations,
    fts,
    invalidYaml: false,
    problems,
  };
}
