// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { isFileNotFoundError } from '@purana/core';
import { QueryTimeoutError } from '../src/adapter-host/errors.js';
import { createHostDatabase } from '../src/adapter-host/database.js';
import { createHostFileStore } from '../src/adapter-host/file-store.js';
import { createHostWatcher } from '../src/adapter-host/watcher.js';
import { workerTransport } from '../src/adapter-host/transport.js';
import { createBridge } from '../src/bridge-core.js';
import type { Transport } from '../src/adapter-host/transport.js';

type Call = { cmd: string; args?: Record<string, unknown>; body?: ArrayBuffer; headers?: Record<string, string> };

function fakeTransport(handler: (c: Call) => unknown | Promise<unknown> = () => undefined) {
  const calls: Call[] = [];
  const listeners = new Map<string, Set<(p: unknown) => void>>();
  const t: Transport = {
    async call(cmd, args, body, headers) {
      const c = { cmd, args, body, headers };
      calls.push(c);
      return (await handler(c)) as never;
    },
    on(event, cb) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(cb);
      return () => listeners.get(event)!.delete(cb);
    },
  };
  return {
    t,
    calls,
    get last() {
      return calls[calls.length - 1]!;
    },
    emit: (event: string, payload: unknown) => listeners.get(event)?.forEach((cb) => cb(payload)),
    listenerCount: (event: string) => listeners.get(event)?.size ?? 0,
  };
}

describe('adapter-host', () => {
  it('maps not_found to FileNotFoundError', async () => {
    const fake = fakeTransport(() => Promise.reject({ kind: 'not_found', path: 'a.md' }));
    const err = await createHostFileStore(fake.t).read('a.md').catch((e) => e);
    expect(isFileNotFoundError(err)).toBe(true);
    expect(err.path).toBe('a.md');
  });

  it('maps other shell errors to Error carrying the kind and the original cause', async () => {
    const raw = { kind: 'outside_world', path: '../x' };
    const fake = fakeTransport(() => Promise.reject(raw));
    const err = await createHostFileStore(fake.t).stat('../x').catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain('outside_world');
    expect(err.cause).toBe(raw);
  });

  it('reads and writes bytes without base64', async () => {
    const big = new Uint8Array(5 * 1024 * 1024).map((_, i) => i % 251);
    let stored: ArrayBuffer | undefined;
    const fake = fakeTransport((c) => {
      if (c.cmd === 'fs_write_atomic') stored = c.body;
      if (c.cmd === 'fs_read') return stored;
    });
    const fs = createHostFileStore(fake.t);
    await fs.writeAtomic('assets/big.bin', big);
    expect(fake.last.body!.byteLength).toBe(big.byteLength);
    expect(fake.last.headers).toEqual({ 'x-purana-path': 'assets/big.bin' });
    expect(big.byteLength).toBe(5 * 1024 * 1024); // caller's buffer not detached
    expect(await fs.read('assets/big.bin')).toEqual(big);
  });

  it('percent-encodes non-Latin-1 paths in the header', async () => {
    const fake = fakeTransport();
    await createHostFileStore(fake.t).writeAtomic('lore/Ísland ✦.md', new Uint8Array([1]));
    expect(fake.last.headers).toEqual({ 'x-purana-path': encodeURI('lore/Ísland ✦.md') });
  });

  it('writes a sub-view without leaking surrounding bytes', async () => {
    const fake = fakeTransport();
    await createHostFileStore(fake.t).writeAtomic('a', new Uint8Array([9, 8, 7, 6]).subarray(1, 3));
    expect(new Uint8Array(fake.last.body!)).toEqual(new Uint8Array([8, 7]));
  });

  it('lists by yielding the array fs_list returns', async () => {
    const infos = [{ path: 'a.md', size: 1, mtimeMs: 2 }];
    const fake = fakeTransport(() => infos);
    const out = [];
    for await (const i of createHostFileStore(fake.t).list('', { recursive: true })) out.push(i);
    expect(out).toEqual(infos);
    expect(fake.last).toMatchObject({ cmd: 'fs_list', args: { dir: '' } });
  });

  it('serialises calls on one connection', async () => {
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const fake = fakeTransport(async (c) => {
      if (c.cmd === 'db_open') return 7;
      order.push(`start ${c.args!.sql}`);
      if (c.args!.sql === 'one') await gate;
      order.push(`end ${c.args!.sql}`);
      return [];
    });
    const conn = await createHostDatabase(fake.t).open(':memory:', 'readwrite');
    const a = conn.all('one');
    const b = conn.all('two');
    await new Promise((r) => setTimeout(r, 10));
    expect(order).toEqual(['start one']);
    release();
    await Promise.all([a, b]);
    expect(order).toEqual(['start one', 'end one', 'start two', 'end two']);
    expect(fake.calls[1]!.args).toMatchObject({ h: 7 });
  });

  it('passes camelCase all() options and runMany rows', async () => {
    const fake = fakeTransport((c) => (c.cmd === 'db_open' ? 1 : c.cmd === 'db_run_many' ? { changes: 2 } : []));
    const conn = await createHostDatabase(fake.t).open('x.db', 'readonly');
    expect(fake.calls[0]).toMatchObject({ cmd: 'db_open', args: { path: 'x.db', mode: 'readonly' } });
    await conn.all('s', [1], { timeoutMs: 5, maxRows: 9 });
    expect(fake.last.args).toEqual({ h: 1, sql: 's', params: [1], timeoutMs: 5, maxRows: 9 });
    expect(await conn.runMany('i', [[1], [2]])).toEqual({ changes: 2 });
    expect(fake.last).toMatchObject({ cmd: 'db_run_many', args: { h: 1, sql: 'i', rows: [[1], [2]] } });
  });

  it('transaction commits on success', async () => {
    const fake = fakeTransport((c) => (c.cmd === 'db_open' ? 1 : { changes: 1 }));
    const conn = await createHostDatabase(fake.t).open(':memory:', 'readwrite');
    await expect(conn.transaction(async () => (await conn.run('x'), 5))).resolves.toBe(5);
    expect(fake.calls.slice(1).map((c) => c.cmd)).toEqual(['db_begin', 'db_run', 'db_commit']);
  });

  it('transaction rolls back on throw', async () => {
    const fake = fakeTransport((c) => (c.cmd === 'db_open' ? 1 : { changes: 1 }));
    const conn = await createHostDatabase(fake.t).open(':memory:', 'readwrite');
    const boom = new Error('boom');
    await expect(
      conn.transaction(async () => {
        await conn.run('x');
        throw boom;
      }),
    ).rejects.toBe(boom);
    expect(fake.calls.slice(1).map((c) => c.cmd)).toEqual(['db_begin', 'db_run', 'db_rollback']);
  });

  it('maps query_timeout to QueryTimeoutError and keeps the queue alive', async () => {
    let n = 0;
    const fake = fakeTransport((c) => {
      if (c.cmd === 'db_open') return 1;
      if (n++ === 0) return Promise.reject({ kind: 'query_timeout' });
      return [1];
    });
    const conn = await createHostDatabase(fake.t).open(':memory:', 'readwrite');
    const err = await conn.all('slow', [], { timeoutMs: 1 }).catch((e) => e);
    expect(err).toBeInstanceOf(QueryTimeoutError);
    expect(err.name).toBe('QueryTimeoutError');
    await expect(conn.all('next')).resolves.toEqual([1]);
  });

  it('watcher forwards purana://fs events and dispose unsubscribes', () => {
    const fake = fakeTransport();
    const seen: unknown[] = [];
    const d = createHostWatcher(fake.t).watch('', (e) => seen.push(e));
    expect(fake.calls.map((c) => c.cmd)).toEqual(['watch_start']);
    fake.emit('purana://fs', { type: 'add', path: 'a.md' });
    expect(seen).toEqual([{ type: 'add', path: 'a.md' }]);
    d.dispose();
    fake.emit('purana://fs', { type: 'change', path: 'a.md' });
    expect(seen).toHaveLength(1);
    expect(fake.listenerCount('purana://fs')).toBe(0);
    expect(fake.calls.map((c) => c.cmd)).toEqual(['watch_start', 'watch_stop']);
  });

  it('watcher rejects non-root roots', () => {
    expect(() => createHostWatcher(fakeTransport().t).watch('lore', () => {})).toThrow(/world root/);
  });
});

describe('workerTransport', () => {
  it('round-trips calls, errors and events over a MessageChannel', async () => {
    const { port1, port2 } = new MessageChannel();
    const t = workerTransport(port1 as never);
    // Fake main-thread bridge on the other end.
    port2.addEventListener('message', (e) => {
      const { id, cmd, body } = e.data as { id: number; cmd: string; body?: ArrayBuffer };
      if (cmd === 'boom') port2.postMessage({ id, ok: false, error: { kind: 'not_found', path: 'p' } });
      else {
        port2.postMessage({ id, ok: true, value: body ? body.byteLength : 'v' });
        port2.postMessage({ event: 'purana://fs', payload: { type: 'add', path: 'z' } });
      }
    });
    port2.start();
    const got: unknown[] = [];
    t.on('purana://fs', (p) => got.push(p));
    await expect(t.call('x')).resolves.toBe('v');
    await expect(t.call('boom')).rejects.toEqual({ kind: 'not_found', path: 'p' });
    const body = new ArrayBuffer(8);
    await expect(t.call('w', undefined, body)).resolves.toBe(8);
    expect(body.byteLength).toBe(0); // transferred
    await new Promise((r) => setTimeout(r, 10));
    expect(got).toHaveLength(2);
    port1.close();
    port2.close();
  });
});

describe('hardening', () => {
  it('rejects a nested transaction without touching the outer one', async () => {
    const fake = fakeTransport((c) => (c.cmd === 'db_open' ? 1 : { changes: 1 }));
    const conn = await createHostDatabase(fake.t).open(':memory:', 'readwrite');
    let inner: unknown;
    await conn.transaction(async () => {
      inner = await conn.transaction(async () => 1).catch((e) => e);
    });
    expect(inner).toBeInstanceOf(Error);
    expect((inner as Error).message).toMatch(/transaction is already active on this connection/);
    expect(fake.calls.slice(1).map((c) => c.cmd)).toEqual(['db_begin', 'db_commit']);
  });

  it('rejects a concurrent transaction immediately; the first commits; a third then works', async () => {
    const fake = fakeTransport(async (c) => {
      await new Promise((r) => setTimeout(r, 1));
      return c.cmd === 'db_open' ? 1 : { changes: 1 };
    });
    const conn = await createHostDatabase(fake.t).open(':memory:', 'readwrite');
    const first = conn.transaction(async () => {
      await conn.run('a');
      await conn.run('b');
    });
    const second = conn.transaction(async () => 1);
    await expect(second).rejects.toThrow(/transaction is already active on this connection/);
    await first;
    await conn.transaction(async () => conn.run('c'));
    expect(fake.calls.slice(1).map((c) => c.cmd)).toEqual(['db_begin', 'db_run', 'db_run', 'db_commit', 'db_begin', 'db_run', 'db_commit']);
  });

  it('a rolled-back transaction frees the connection for the next one', async () => {
    const fake = fakeTransport((c) => (c.cmd === 'db_open' ? 1 : { changes: 1 }));
    const conn = await createHostDatabase(fake.t).open(':memory:', 'readwrite');
    await expect(
      conn.transaction(async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    await conn.transaction(async () => conn.run('b'));
    expect(fake.calls.slice(1).map((c) => c.cmd)).toEqual(['db_begin', 'db_rollback', 'db_begin', 'db_run', 'db_commit']);
  });

  it('encodes %, #, ? and spaces in the path header', async () => {
    const fake = fakeTransport();
    await createHostFileStore(fake.t).writeAtomic('a b/100%#why?.md', new Uint8Array([1]));
    expect(fake.last.headers).toEqual({ 'x-purana-path': 'a%20b/100%25#why?.md' });
  });

  it('watcher is reference counted and double dispose is a no-op', () => {
    const fake = fakeTransport();
    const w = createHostWatcher(fake.t);
    const a = w.watch('', () => {});
    const b = w.watch('', () => {});
    expect(fake.calls.map((c) => c.cmd)).toEqual(['watch_start']);
    a.dispose();
    a.dispose();
    expect(fake.calls.map((c) => c.cmd)).toEqual(['watch_start']);
    b.dispose();
    expect(fake.calls.map((c) => c.cmd)).toEqual(['watch_start', 'watch_stop']);
  });

  it('close() rejects pending and later calls, and messageerror rejects pending', async () => {
    const { port1, port2 } = new MessageChannel();
    const t = workerTransport(port1 as never);
    const pending = t.call('never');
    t.close('gone');
    await expect(pending).rejects.toThrow('gone');
    await expect(t.call('later')).rejects.toThrow('gone');
    port1.close();
    port2.close();

    const listeners: Record<string, (e: unknown) => void> = {};
    const t2 = workerTransport({ postMessage() {}, addEventListener: (type, l) => (listeners[type] = l as never) });
    const p2 = t2.call('x');
    listeners.messageerror!({});
    await expect(p2).rejects.toThrow(/messageerror/);
  });
});

describe('bridge', () => {
  function setup(invoke: (cmd: string) => Promise<unknown>) {
    const posted: unknown[] = [];
    let handler!: (e: MessageEvent) => void;
    let fsCb!: (p: unknown) => void;
    let unlistened = false;
    let removed = false;
    const worker = {
      postMessage(m: unknown) {
        if ((m as { error?: unknown }).error instanceof Function) throw new DOMException('nope', 'DataCloneError');
        posted.push(m);
      },
      addEventListener: (_: 'message', l: (e: MessageEvent) => void) => (handler = l),
      removeEventListener: () => (removed = true),
    };
    const dispose = createBridge(worker, {
      invoke: (cmd) => invoke(cmd),
      listen: async (_e, cb) => {
        fsCb = cb;
        return () => (unlistened = true);
      },
    });
    const send = (data: unknown) => handler({ data } as MessageEvent);
    return { posted, send, dispose, fire: (p: unknown) => fsCb(p), state: () => ({ unlistened, removed }) };
  }
  const tick = () => new Promise((r) => setTimeout(r, 5));

  it('replies with a plain io error when the reply is not cloneable', async () => {
    const b = setup(() => Promise.reject(() => 1));
    b.send({ id: 3, cmd: 'x' });
    await tick();
    expect(b.posted).toEqual([{ id: 3, ok: false, error: { kind: 'io', message: expect.stringContaining('nope') } }]);
  });

  it('forwards values and events, and dispose unlistens and stops handling', async () => {
    const b = setup(async () => 42);
    b.send({ id: 1, cmd: 'x' });
    await tick();
    b.fire({ type: 'add', path: 'a' });
    expect(b.posted).toEqual([{ id: 1, ok: true, value: 42 }, { event: 'purana://fs', payload: { type: 'add', path: 'a' } }]);
    b.dispose();
    await tick();
    expect(b.state()).toEqual({ unlistened: true, removed: true });
    b.fire({ type: 'add', path: 'b' });
    expect(b.posted).toHaveLength(2);
  });
});
