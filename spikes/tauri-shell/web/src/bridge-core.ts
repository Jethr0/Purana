// SPDX-License-Identifier: AGPL-3.0-or-later
import type { CallMessage, EventMessage, ReplyMessage } from './adapter-host/transport.js';

export interface BridgeDeps {
  invoke(cmd: string, args: unknown, options: { headers: Record<string, string> }): Promise<unknown>;
  listen(event: string, cb: (payload: unknown) => void): Promise<() => void>;
}
export type WorkerLike = {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: 'message', l: (e: MessageEvent) => void): void;
  removeEventListener(type: 'message', l: (e: MessageEvent) => void): void;
};

/** Forwards worker calls to `invoke` and shell events to the worker. Returns a dispose function. */
export function createBridge(worker: WorkerLike, { invoke, listen }: BridgeDeps): () => void {
  let active = true;
  const reply = (r: ReplyMessage) => {
    if (!active) return;
    try {
      worker.postMessage(r, r.ok && r.value instanceof ArrayBuffer ? [r.value] : []);
    } catch (err) {
      // e.g. a non-cloneable error: never leave the worker hanging.
      worker.postMessage({ id: r.id, ok: false, error: { kind: 'io', message: String(err) } } satisfies ReplyMessage);
    }
  };
  const onMessage = (e: MessageEvent) => {
    const { id, cmd, args, body, headers } = e.data as CallMessage;
    // Raw bodies go as the payload (binary IPC); otherwise JSON args.
    invoke(cmd, body ?? args ?? {}, { headers: headers ?? {} }).then(
      (value) => reply({ id, ok: true, value }),
      (error) => reply({ id, ok: false, error }),
    );
  };
  worker.addEventListener('message', onMessage);
  const unlisten = listen('purana://fs', (payload) => {
    if (!active) return;
    worker.postMessage({ event: 'purana://fs', payload } satisfies EventMessage);
  });
  return () => {
    active = false;
    worker.removeEventListener('message', onMessage);
    void unlisten.then((f) => f(), () => undefined);
  };
}
