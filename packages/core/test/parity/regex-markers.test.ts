// SPDX-License-Identifier: AGPL-3.0-or-later
// Records and checks fixtures/parity/regex/markers.json, which crates/core/tests/regions.rs reads.
// The four marker regexes are not exported, so they are restated here and each line is also run
// through parseVisibilityRegions: the class the regexes imply must equal the class the parser
// reports. Inputs are written by hand; expected values come from this runtime.
// With PURANA_PARITY_RECORD=1 the fixture is rewritten; otherwise it is compared.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseVisibilityRegions, type ViewerRegistry } from '../../src/index.js';

const file = fileURLToPath(new URL('../../../../fixtures/parity/regex/markers.json', import.meta.url));
const record = process.env.PURANA_PARITY_RECORD === '1';

const CANDIDATE = /%%\s*\/?\s*purana:/i;
const OPEN = /^\s*%%\s*purana:visible\s+([a-z0-9-]+(?:\s*,\s*[a-z0-9-]+)*)\s*%%\s*$/;
const CLOSE = /^\s*%%\s*\/purana:visible\s*%%\s*$/;
const VISIBLE = /visible/i;

const reg: ViewerRegistry = { players: new Set(['ana']), groups: new Map() };

const lines = [
  '%% purana:visible ana %%',
  '%% purana:visible dm %%',
  '%% purana:visible everyone %%',
  '%% /purana:visible %%',
  '  %% purana:visible ana %%  ',
  '%%purana:visible ana%%',
  '%% purana:visible\tana\t%%',
  '%%\tpurana:visible ana %%',
  '%% purana:visible ana %% trailing',
  'lead %% purana:visible ana %%',
  '%% / purana:visible %%',
  '%%/purana:visible%%',
  '%% /purana:visible %% trailing',
  '%% purana: %%',
  '%% purana:visble ana %%',
  '%% Purana:visible ana %%',
  '%% PURANA:visible ana %%',
  '%% purana:Visible ana %%',
  '%% /Purana:visible %%',
  '%% /purana:VISIBLE %%',
  '%% purana:visible Ana %%',
  '%% purana:visible ana, %%',
  '%% purana:visible ana ana %%',
  '%% purana:visible %%',
  '%% visible: party %%',
  '%% visible %%',
  '%% VISIBLE: ana %%',
  'visible %%',
  '%% visible',
  'visible without markers',
  'plain text',
  '',
  '%%',
  '%% purana:visible\u00a0ana %%',
  '\ufeff%% purana:visible ana %%\ufeff',
  '%%\ufeffpurana:visible ana %%',
  '%% purana:visible ana %%\u2028',
  '\u0085%% purana:visible ana %%',
  '%% purana:visible ana %%\u0085',
  '%%\u0085purana:visible ana %%',
  '%% purana:visible\u0085ana %%',
  '%% \u0085/purana:visible %%',
  '\u00a0\u3000%% /purana:visible %%\u2029',
  '\uff05\uff05 purana:visible ana \uff05\uff05',
  '\uff05\uff05 visible \uff05\uff05',
  '%% visible \uff05\uff05',
  '%% purana:vi\u017fible ana %%',
  '%% \u017fvisible ana %%',
  '%% vi\u017fible %%',
  '%% VI\u017fIBLE %%',
  '%% vi\u212aible %%',
  '%% \u212auisible %%',
  '%% pur\u212aana:visible ana %%',
  '%% pu\u017fana:visible ana %%',
  '%% purana:vi\u212aible ana %%',
  '%% \u212aurana:visible ana %%',
  '%% /\u017fpurana:visible %%',
  '%% \u0131visible %%',
  '%% \u0130visible %%',
  '\u{1F30A}%% purana:visible ana %%',
  '%% \u{1F30A} purana:visible ana %%',
  '%% purana:visible ana \u{1F30A} %%',
  '%% visible \u{1F30A} %%',
  '\u{1F30A} visible \u{1F30A}',
  '%% purana:visible ana,\u{1F30A} %%',
  'caf\u00e9 %% purana:visible ana %%',
  '%% purana:visible ana %%\t',
  '\t%% /purana:visible %%\t',
];

type Cls = 'open' | 'close' | 'malformed' | 'typo' | 'none';

function fromRegexes(t: string): Cls {
  if (CANDIDATE.test(t)) return OPEN.test(t) ? 'open' : CLOSE.test(t) ? 'close' : 'malformed';
  return t.includes('%%') && VISIBLE.test(t) ? 'typo' : 'none';
}

const CODE_CLASS: Record<string, Cls> = {
  'visibility.unclosed-marker': 'open',
  'visibility.unmatched-close': 'close',
  'visibility.malformed-marker': 'malformed',
  'visibility.possible-typo': 'typo',
};

function fromParser(t: string): Cls {
  const { problems } = parseVisibilityRegions(t, new Set(['ana', 'public']), reg);
  if (problems.length === 0) return 'none';
  expect(problems).toHaveLength(1);
  return CODE_CLASS[problems[0]!.code]!;
}

describe('marker regexes', () => {
  it('match the recorded fixture and agree with the parser', () => {
    const rows = lines.map((text) => {
      const cls = fromRegexes(text);
      expect(fromParser(text), JSON.stringify(text)).toBe(cls);
      return {
        text,
        candidate: CANDIDATE.test(text),
        open: OPEN.test(text),
        close: CLOSE.test(text),
        visible: VISIBLE.test(text),
        class: cls,
      };
    });
    const out = `{\n  "lines": [\n${rows.map((r) => `    ${JSON.stringify(r)}`).join(',\n')}\n  ]\n}\n`;
    if (record) {
      mkdirSync(file.slice(0, file.lastIndexOf('/')), { recursive: true });
      writeFileSync(file, out);
      return;
    }
    expect(readFileSync(file, 'utf8')).toBe(out);
  });
});
