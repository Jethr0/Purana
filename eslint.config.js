// SPDX-License-Identifier: AGPL-3.0-or-later
import { builtinModules } from 'node:module';
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

// Every Node built-in, bare (exact name, e.g. 'fs', 'fs/promises') and with any subpath; 'node:*'
// covers the prefixed forms, including prefix-only modules such as 'node:sqlite'.
const nodeBuiltins = builtinModules.filter((m) => !m.startsWith('node:'));

export default tseslint.config(
  { ignores: ['**/dist/**', '**/coverage/**', '**/node_modules/**', '**/src-tauri/target/**', '**/src-tauri/gen/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.mjs', '**/*.js'],
    languageOptions: { globals: {
        console: 'readonly',
        process: 'readonly',
        URL: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
      } },
  },
  {
    // packages/core is pure TypeScript: no Node built-ins, Electron, Tauri, DOM or adapter-node.
    files: ['packages/core/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [...nodeBuiltins, 'electron', '@purana/adapter-node'],
          patterns: ['node:*', ...nodeBuiltins.map((m) => `${m}/*`), 'electron/*', '@tauri-apps/*', '@purana/adapter-node/*'],
        },
      ],
      'no-restricted-globals': [
        'error',
        'process',
        'Buffer',
        'require',
        '__dirname',
        '__filename',
        'window',
        'document',
      ],
    },
  },
);
