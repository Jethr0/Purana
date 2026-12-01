// SPDX-License-Identifier: AGPL-3.0-or-later
import type { CompileContext, Extension as FromMarkdownExtension } from 'mdast-util-from-markdown';
import type { Literal } from 'mdast';
import type { Code, Extension, State, Tokenizer } from 'micromark-util-types';

export interface WikiLink extends Literal {
  type: 'wikiLink';
  embed: boolean;
  target: string;
  heading: string | null;
  blockId: string | null;
  label: string | null;
}

declare module 'mdast' {
  interface PhrasingContentMap {
    wikiLink: WikiLink;
  }
  interface RootContentMap {
    wikiLink: WikiLink;
  }
}

declare module 'micromark-util-types' {
  interface TokenTypeMap {
    wikiLink: 'wikiLink';
  }
}

const BANG = 33;
const LBRACKET = 91;
const RBRACKET = 93;

const tokenizeWikiLink: Tokenizer = function (effects, ok, nok) {
  let hasContent = false;

  const start: State = (code) => {
    effects.enter('wikiLink');
    if (code === BANG) {
      effects.consume(code);
      return afterBang;
    }
    return open1(code);
  };
  const afterBang: State = (code) => (code === LBRACKET ? open1(code) : nok(code));
  const open1: State = (code) => {
    if (code !== LBRACKET) return nok(code);
    effects.consume(code);
    return open2;
  };
  const open2: State = (code) => {
    if (code !== LBRACKET) return nok(code);
    effects.consume(code);
    return inside;
  };
  const inside: State = (code: Code) => {
    // eof, line endings (-5, -4, -3) and nested `[` end the attempt
    if (code === null || code < -2 || code === LBRACKET) return nok(code);
    if (code === RBRACKET) {
      effects.consume(code);
      return closing;
    }
    if (code !== 32 && code !== -2 && code !== -1) hasContent = true;
    effects.consume(code);
    return inside;
  };
  const closing: State = (code) => {
    if (code === RBRACKET) {
      if (!hasContent) return nok(code);
      effects.consume(code);
      effects.exit('wikiLink');
      return ok;
    }
    return inside(code);
  };
  return start;
};

const construct = { name: 'wikiLink', tokenize: tokenizeWikiLink };

export function wikiLinkSyntax(): Extension {
  return { text: { [BANG]: construct, [LBRACKET]: construct } };
}

/** Parse the exact source of a wikilink/embed (`[[...]]` or `![[...]]`). */
export function parseWikiLinkSource(raw: string): Omit<WikiLink, 'type' | 'value' | 'position'> {
  const embed = raw.startsWith('!');
  const inner = raw.slice(embed ? 3 : 2, -2);
  let split = -1;
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === '\\') i++;
    else if (inner[i] === '|') {
      split = i;
      break;
    }
  }
  const left = split < 0 ? inner : inner.slice(0, split);
  const label = split < 0 ? '' : inner.slice(split + 1).trim();
  let before = left;
  let blockId = '';
  const b = left.indexOf('#^');
  if (b >= 0) {
    blockId = left.slice(b + 2).trim();
    before = left.slice(0, b);
  }
  const h = before.indexOf('#');
  const target = (h < 0 ? before : before.slice(0, h)).trim();
  const heading = h < 0 ? '' : before.slice(h + 1).trim();
  return {
    embed,
    target,
    heading: heading || null,
    blockId: blockId || null,
    label: label || null,
  };
}

export function wikiLinkFromMarkdown(): FromMarkdownExtension {
  return {
    enter: {
      wikiLink(this: CompileContext, token) {
        const raw = this.sliceSerialize(token);
        const node: WikiLink = { type: 'wikiLink', value: raw, ...parseWikiLinkSource(raw) };
        this.enter(node, token);
      },
    },
    exit: {
      wikiLink(this: CompileContext, token) {
        this.exit(token);
      },
    },
  };
}
