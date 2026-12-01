// SPDX-License-Identifier: AGPL-3.0-or-later
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { NotAWorldError } from '@purana/core';
import { runCheck } from './commands/check.js';
import { runIndex } from './commands/index.js';

export interface Io {
  stdout: (s: string) => void;
  stderr: (s: string) => void;
  cwd: string;
}

const USAGE = `Usage:
  purana check --world <path> [--json]
  purana index --world <path> [--rebuild]

Exit codes: 0 ok, 1 the world has errors, 2 usage error or not a world, 3 unexpected failure.`;

/** Runs the CLI and returns the process exit code. */
export async function main(argv: string[], io: Io): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        world: { type: 'string' },
        json: { type: 'boolean', default: false },
        rebuild: { type: 'boolean', default: false },
      },
    });
  } catch (e) {
    io.stderr(`${(e as Error).message}\n${USAGE}`);
    return 2;
  }
  const [command, ...extra] = parsed.positionals;
  const { world, json, rebuild } = parsed.values;
  if ((command !== 'check' && command !== 'index') || extra.length > 0 || world === undefined) {
    io.stderr(USAGE);
    return 2;
  }
  const worldAbs = resolve(io.cwd, world);
  try {
    return command === 'check' ? await runCheck(worldAbs, { json: json === true }, io) : await runIndex(worldAbs, { rebuild: rebuild === true }, io);
  } catch (e) {
    if (e instanceof NotAWorldError) {
      io.stderr(`Not a Purana world: ${worldAbs} (no purana.yaml)`);
      return 2;
    }
    throw e;
  }
}
