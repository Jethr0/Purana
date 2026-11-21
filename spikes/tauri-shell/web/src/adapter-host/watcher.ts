// SPDX-License-Identifier: AGPL-3.0-or-later
import type { FsEvent, Watcher } from '@purana/core';
import { callMapped } from './errors.js';
import type { Transport } from './transport.js';

/** Only the world root is watched; the shell has a single watcher (no per-subtree roots). */
export function createHostWatcher(t: Transport): Watcher {
  return {
    watch(root, onEvent) {
      if (root !== '') throw new Error(`host watcher only supports the world root, got "${root}"`);
      const off = t.on('purana://fs', (payload) => onEvent(payload as FsEvent));
      void callMapped<void>(t, 'watch_start').catch((e) => console.error('watch_start failed', e));
      return {
        dispose() {
          off();
          void callMapped<void>(t, 'watch_stop').catch((e) => console.error('watch_stop failed', e));
        },
      };
    },
  };
}
