// SPDX-License-Identifier: AGPL-3.0-or-later
import { fileURLToPath } from 'node:url';
import { defaultClientConditions, defineConfig, type Plugin } from 'vite';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const core = (p: string) => here(`../../../packages/core/src/${p}`);

/** Worker bundle only: Plan 1's contract suite imports `vitest`; give it the in-app runner instead. */
const vitestShim: Plugin = {
  name: 'purana-vitest-shim',
  enforce: 'pre',
  resolveId: (id) => (id === 'vitest' ? here('./src/contract-shim.ts') : undefined),
};

export default defineConfig({
  // Core from source, as in vitest.shared.ts, so the app never bundles a stale dist.
  resolve: {
    // Core runs in a worker: prefer packages' `worker` builds (decode-named-character-reference's
    // `browser` build needs `document`). The page itself imports only React and the Tauri API.
    conditions: ['worker', ...defaultClientConditions],
    alias: [
      { find: /^@purana\/core\/testing$/, replacement: core('testing/index.ts') },
      { find: /^@purana\/core$/, replacement: core('index.ts') },
    ],
  },
  worker: { format: 'es', plugins: () => [vitestShim] },
  build: { outDir: 'dist', emptyOutDir: true },
});
