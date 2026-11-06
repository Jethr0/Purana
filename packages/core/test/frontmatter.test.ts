// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { splitFrontmatter } from '../src/index.js';

describe('splitFrontmatter', () => {
  it('splits LF', () => expect(splitFrontmatter('---\nid: A\n---\nBody\n')).toMatchObject({ bom: false, eol: '\n', data: { id: 'A' }, body: 'Body\n' }));
  it('splits CRLF with BOM', () => {
    const r = splitFrontmatter('﻿---\r\nid: A\r\nvisibility: [party]\r\n---\r\nBody\r\n');
    expect(r).toMatchObject({ bom: true, eol: '\r\n', data: { id: 'A', visibility: ['party'] }, body: 'Body\r\n' });
    expect(r.bodyStart).toBe('---\r\nid: A\r\nvisibility: [party]\r\n---\r\n'.length);
  });
  it('no frontmatter', () => expect(splitFrontmatter('# Title\n')).toMatchObject({ data: null, error: null, body: '# Title\n', bodyStart: 0 }));
  it('empty block', () => expect(splitFrontmatter('---\n---\nx')).toMatchObject({ data: {}, body: 'x' }));
  it('unclosed block is body', () => expect(splitFrontmatter('---\nid: A\n')).toMatchObject({ data: null, error: null, bodyStart: 0 }));
  it('invalid YAML reports position', () => {
    const r = splitFrontmatter('---\nid: [\n---\n');
    expect(r.error).toMatchObject({ line: 2 });
    expect(r.data).toBeNull();
  });
  it('non-map YAML is an error', () => expect(splitFrontmatter('---\n- a\n---\n').error).not.toBeNull());
  it('accepts ... as closer', () => expect(splitFrontmatter('---\nid: A\n...\nB')).toMatchObject({ data: { id: 'A' }, body: 'B' }));
});
