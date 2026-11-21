// SPDX-License-Identifier: AGPL-3.0-or-later
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { createBridge } from './bridge-core.js';

/** Main-thread side: forwards worker calls to Tauri `invoke` and shell events back to the worker. Returns dispose. */
export function installBridge(worker: Worker): () => void {
  return createBridge(worker, {
    invoke: (cmd, args, options) => invoke(cmd, args as Record<string, unknown>, options),
    listen: (event, cb) => listen(event, (ev) => cb(ev.payload)),
  });
}
