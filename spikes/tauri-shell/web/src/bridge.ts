// SPDX-License-Identifier: AGPL-3.0-or-later
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { CallMessage, EventMessage, ReplyMessage } from './adapter-host/transport.js';

/** Main-thread side: forwards worker calls to Tauri `invoke` and shell events back to the worker. */
export function installBridge(worker: Worker): void {
  worker.addEventListener('message', (e: MessageEvent) => {
    const { id, cmd, args, body, headers } = e.data as CallMessage;
    // Raw bodies go as the payload (binary IPC); otherwise JSON args.
    const call = body ? invoke(cmd, body, { headers: headers ?? {} }) : invoke(cmd, args ?? {}, { headers: headers ?? {} });
    call.then(
      (value) => {
        const reply: ReplyMessage = { id, ok: true, value };
        worker.postMessage(reply, value instanceof ArrayBuffer ? [value] : []);
      },
      (error) => {
        const reply: ReplyMessage = { id, ok: false, error };
        worker.postMessage(reply);
      },
    );
  });
  void listen('purana://fs', (ev) => {
    const msg: EventMessage = { event: 'purana://fs', payload: ev.payload };
    worker.postMessage(msg);
  });
}
