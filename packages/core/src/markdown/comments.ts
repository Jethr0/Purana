// SPDX-License-Identifier: AGPL-3.0-or-later

const blank = (s: string): string => s.replace(/[^\r\n]/g, ' ');

/**
 * Replaces every Obsidian comment span (`%% … %%`, inline or multi-line) with
 * whitespace of the same UTF-16 length, keeping line breaks so every offset into
 * the result still points at the same place in the input. Comments are DM notes
 * and are never indexed (spec 6.2). An unclosed `%%` blanks to the end of the
 * text (fail closed).
 */
export function blankComments(text: string): string {
  let out = '';
  let pos = 0;
  for (;;) {
    const open = text.indexOf('%%', pos);
    if (open < 0) return out + text.slice(pos);
    const close = text.indexOf('%%', open + 2);
    const end = close < 0 ? text.length : close + 2;
    out += text.slice(pos, open) + blank(text.slice(open, end));
    pos = end;
  }
}
