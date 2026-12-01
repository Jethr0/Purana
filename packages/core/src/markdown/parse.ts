// SPDX-License-Identifier: AGPL-3.0-or-later
import type { Nodes, Root } from 'mdast';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';
import { wikiLinkFromMarkdown, wikiLinkSyntax } from './wikilink.js';

export type { Root } from 'mdast';
export type { WikiLink } from './wikilink.js';

export interface RawLink {
  kind: 'wikilink' | 'embed' | 'mdlink';
  raw: string;
  target: string;
  heading: string | null;
  blockId: string | null;
  label: string | null;
  /** UTF-16 offset into the body. */
  start: number;
}

export interface BodyFacts {
  links: RawLink[];
  tags: string[];
  text: { start: number; value: string }[];
  headings: { depth: number; text: string; start: number }[];
}

export function parseBody(body: string): Root {
  return fromMarkdown(body, {
    extensions: [gfm(), wikiLinkSyntax()],
    mdastExtensions: [gfmFromMarkdown(), wikiLinkFromMarkdown()],
  });
}

const SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const TAG = /#([\p{L}\p{N}_/-]+)/gu;
const WS = /\s/u;

function decode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function mdLink(url: string): { target: string; heading: string | null } | null {
  if (SCHEME.test(url) || url.startsWith('/') || url.startsWith('#')) return null;
  const hash = url.indexOf('#');
  const path = hash < 0 ? url : url.slice(0, hash);
  const frag = hash < 0 ? '' : url.slice(hash + 1);
  const target = decode(path);
  if (!target.toLowerCase().endsWith('.md')) return null;
  return { target, heading: frag ? decode(frag) : null };
}

/** Plain text of a node: text values, wikilinks as label-or-target; code and embeds excluded. */
function plainText(node: Nodes): string {
  if (node.type === 'text') return node.value;
  if (node.type === 'wikiLink') return node.embed ? '' : (node.label ?? node.target);
  if ('children' in node) return (node.children as Nodes[]).map(plainText).join('');
  return '';
}

export function extractBodyFacts(tree: Root, body: string): BodyFacts {
  const links: RawLink[] = [];
  const tags: string[] = [];
  const seen = new Set<string>();
  const text: BodyFacts['text'] = [];
  const headings: BodyFacts['headings'] = [];

  const addTags = (value: string, offset: number) => {
    for (const m of value.matchAll(TAG)) {
      const name = m[1] as string;
      if (!/[^\p{N}]/u.test(name)) continue;
      const prev = m.index === 0 ? (offset > 0 ? body[offset - 1] : undefined) : value[m.index - 1];
      if (prev !== undefined && !WS.test(prev)) continue;
      if (!seen.has(name)) {
        seen.add(name);
        tags.push(name);
      }
    }
  };

  const visit = (node: Nodes): void => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    switch (node.type) {
      case 'code':
      case 'inlineCode':
      case 'html':
      case 'definition':
      case 'image':
      case 'imageReference':
        return;
      case 'text':
        if (start !== undefined) {
          text.push({ start, value: node.value });
          addTags(node.value, start);
        }
        return;
      case 'wikiLink':
        if (start === undefined || end === undefined) return;
        links.push({
          kind: node.embed ? 'embed' : 'wikilink',
          raw: body.slice(start, end),
          target: node.target,
          heading: node.heading,
          blockId: node.blockId,
          label: node.label,
          start,
        });
        if (!node.embed) text.push({ start, value: node.label ?? node.target });
        return;
      case 'heading':
        if (start !== undefined) headings.push({ depth: node.depth, text: plainText(node), start });
        break;
      case 'link': {
        const parsed = mdLink(node.url);
        if (parsed && start !== undefined && end !== undefined) {
          links.push({
            kind: 'mdlink',
            raw: body.slice(start, end),
            target: parsed.target,
            heading: parsed.heading,
            blockId: null,
            label: plainText(node) || null,
            start,
          });
        }
        break;
      }
    }
    if ('children' in node) for (const c of node.children as Nodes[]) visit(c);
  };
  visit(tree);
  return { links, tags, text, headings };
}
