// SPDX-License-Identifier: AGPL-3.0-or-later
import type { FsEvent, Watcher } from '@purana/core';
import { callMapped } from './errors.js';
import type { Transport } from './transport.js';

/** Only the world root is watched. The shell has one watcher: started on the first watch, stopped on the last dispose. */
export function createHostWatcher(t: Transport): Watcher {
  let count = 0;
  return {
    watch(root, onEvent) {
      if (root !== '') throw new Error(`host watcher only supports the world root, got "${root}"`);
      const off = t.on('purana://fs', (payload) => onEvent(payload as FsEvent));
      if (count++ === 0) void callMapped<void>(t, 'watch_start').catch((e) => console.error('watch_start failed', e));
      let disposed = false;
      return {
        dispose() {
          if (disposed) return;
          disposed = true;
          off();
          if (--count === 0) void callMapped<void>(t, 'watch_stop').catch((e) => console.error('watch_stop failed', e));
        },
      };
    },
  };
}
