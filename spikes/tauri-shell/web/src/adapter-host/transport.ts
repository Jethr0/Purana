// SPDX-License-Identifier: AGPL-3.0-or-later

/** Call/event channel to the shell. The worker has no `invoke`, so calls hop through the main thread. */
export interface Transport {
  call<T>(cmd: string, args?: Record<string, unknown>, body?: ArrayBuffer, headers?: Record<string, string>): Promise<T>;
  on(event: string, cb: (payload: unknown) => void): () => void;
}

export type CallMessage = {
  id: number;
  cmd: string;
  args?: Record<string, unknown>;
  body?: ArrayBuffer;
  headers?: Record<string, string>;
};
export type ReplyMessage = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: unknown };
export type EventMessage = { event: string; payload: unknown };

/** The slice of MessagePort / worker global scope that the transport needs. */
export interface PortLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: 'message', listener: (e: MessageEvent) => void): void;
  start?(): void;
}

export function workerTransport(port: PortLike): Transport {
  let nextId = 1;
  const pending = new Map<number, { resolve(v: never): void; reject(e: unknown): void }>();
  const listeners = new Map<string, Set<(payload: unknown) => void>>();

  port.addEventListener('message', (e) => {
    const m = e.data as { id?: number; ok?: boolean; value?: unknown; error?: unknown; event?: string; payload?: unknown };
    if (typeof m.event === 'string') {
      for (const cb of listeners.get(m.event) ?? []) cb(m.payload);
      return;
    }
    const p = m.id === undefined ? undefined : pending.get(m.id);
    if (!p) return;
    pending.delete(m.id!);
    if (m.ok) p.resolve(m.value as never);
    else p.reject(m.error);
  });
  port.start?.();

  return {
    call<T>(cmd: string, args?: Record<string, unknown>, body?: ArrayBuffer, headers?: Record<string, string>) {
      const id = nextId++;
      return new Promise<T>((resolve, reject) => {
        pending.set(id, { resolve: resolve as (v: never) => void, reject });
        const msg: CallMessage = { id, cmd, args, body, headers };
        port.postMessage(msg, body ? [body] : []);
      });
    },
    on(event, cb) {
      let set = listeners.get(event);
      if (!set) listeners.set(event, (set = new Set()));
      set.add(cb);
      return () => {
        set.delete(cb);
      };
    },
  };
}
