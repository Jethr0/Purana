// SPDX-License-Identifier: AGPL-3.0-or-later
import { fileURLToPath } from 'node:url';
import { defineConfig, mergeConfig } from 'vitest/config';
import shared from '../vitest.shared.ts';

// The root config runs the packages as projects; benchmarks live here and never run under `pnpm test`.
export default mergeConfig(
  shared,
  defineConfig({
    root: fileURLToPath(new URL('..', import.meta.url)),
    test: { benchmark: { include: ['bench/**/*.bench.ts'] }, testTimeout: 300_000, hookTimeout: 300_000 },
  }),
);
