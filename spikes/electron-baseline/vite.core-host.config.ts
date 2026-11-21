// SPDX-License-Identifier: AGPL-3.0-or-later
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// core-host and adapter-node's query child, bundled for Node so the packaged app needs no node_modules.
// adapter-node forks `./query-worker.js` beside itself, so both entries keep their plain names.
export default defineConfig({
  resolve: {
    alias: [
      { find: /^@purana\/core$/, replacement: here('../../packages/core/src/index.ts') },
      { find: /^@purana\/adapter-node$/, replacement: here('../../packages/adapter-node/src/index.ts') },
    ],
  },
  build: {
    ssr: true,
    target: 'node24',
    outDir: 'dist/core',
    emptyOutDir: true,
    rollupOptions: {
      input: { 'core-host': here('./core-host.mjs'), 'query-worker': here('../../packages/adapter-node/src/query-worker.ts') },
      output: { format: 'es', entryFileNames: (c) => (c.name === 'query-worker' ? 'query-worker.js' : '[name].mjs') },
    },
  },
  ssr: { noExternal: true },
});
