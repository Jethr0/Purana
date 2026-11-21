// SPDX-License-Identifier: AGPL-3.0-or-later
import { defineConfig } from 'vite';

// The page bundle: React, shell-shared's page entry and renderer/main.tsx. No Node, no core.
export default defineConfig({
  root: 'renderer',
  base: './',
  build: { outDir: '../dist/renderer', emptyOutDir: true },
});
