// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { parseFootprint, parseSmapsRollup } from './measure.mjs';

describe('memory parsers', () => {
  it('parses phys_footprint from footprint output', () => {
    const out = 'zsh [1]: 64-bit    Footprint: 1491304 B (16384 bytes per page)\n\nAuxiliary data:\n    phys_footprint: 1507688 B\n    phys_footprint_peak: 1507688 B\n';
    expect(parseFootprint(out)).toBe(1507688);
    expect(parseFootprint('nothing')).toBeUndefined();
  });
  it('parses Pss from smaps_rollup', () => {
    expect(parseSmapsRollup('Rss:   100 kB\nPss:   42 kB\nPss_Anon: 1 kB\n')).toBe(42 * 1024);
  });
});
