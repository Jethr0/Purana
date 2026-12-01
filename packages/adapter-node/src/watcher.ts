// SPDX-License-Identifier: AGPL-3.0-or-later
import { watch as chokidarWatch } from 'chokidar';
import { resolve } from 'node:path';
import type { Disposable, FsEvent, Watcher } from '@purana/core';
import { toAbs, toRel } from './paths.js';

export type NodeWatcher = {
  /** `ready` resolves once the initial scan is done and events will be delivered. */
  watch(root: string, onEvent: (e: FsEvent) => void): Disposable & { ready: Promise<void> };
} & Watcher;

export function createNodeWatcher(rootDir: string): NodeWatcher {
  const world = resolve(rootDir);
  return {
    watch(root, onEvent) {
      const base = toAbs(world, root);
      const fsw = chokidarWatch(base, {
        ignoreInitial: true,
        // Dot-segments below the world root (e.g. `.purana/`, `.git/`, atomic-write temp files).
        ignored: (p) => toRel(world, p).split('/').some((seg) => seg.startsWith('.') && seg !== '.'),
      });
      for (const type of ['add', 'change', 'unlink'] as const) {
        fsw.on(type, (p) => onEvent({ type, path: toRel(world, p) }));
      }
      const ready = new Promise<void>((res) => fsw.once('ready', () => res()));
      return {
        ready,
        dispose: () => void fsw.close(),
      };
    },
  };
}
