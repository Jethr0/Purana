// SPDX-License-Identifier: AGPL-3.0-or-later
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const core = (p: string) => fileURLToPath(new URL(`./packages/core/src/${p}`, import.meta.url));
const adapterNode = fileURLToPath(new URL('./packages/adapter-node/src/index.ts', import.meta.url));

/** Resolve workspace core and adapter-node to their source so tests never see a stale or second (dist) copy. */
export default defineConfig({
  resolve: {
    alias: [
      { find: /^@purana\/core\/testing$/, replacement: core('testing/index.ts') },
      { find: /^@purana\/core$/, replacement: core('index.ts') },
      { find: /^@purana\/adapter-node$/, replacement: adapterNode },
    ],
  },
  test: { passWithNoTests: true },
});
