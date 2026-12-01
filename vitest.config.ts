// SPDX-License-Identifier: AGPL-3.0-or-later
import { defineConfig, mergeConfig } from 'vitest/config';
import shared from './vitest.shared.ts';

export default mergeConfig(
  shared,
  defineConfig({ test: { passWithNoTests: true, projects: ['packages/*'] } }),
);
