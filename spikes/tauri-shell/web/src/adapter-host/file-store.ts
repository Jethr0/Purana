// SPDX-License-Identifier: AGPL-3.0-or-later
import type { FileInfo, FileStore } from '@purana/core';
import { callMapped } from './errors.js';
import type { Transport } from './transport.js';

export function createHostFileStore(t: Transport): FileStore {
  return {
    async *list(dir) {
      for (const info of await callMapped<FileInfo[]>(t, 'fs_list', { dir })) yield info;
    },
    async read(path) {
      return new Uint8Array(await callMapped<ArrayBuffer>(t, 'fs_read', { path }));
    },
    async writeAtomic(path, data) {
      // Copy: the body is transferred to the main thread and would detach the caller's buffer.
      const body = data.slice().buffer;
      // HTTP headers cannot carry non-Latin-1 text; Rust percent-decodes.
      await callMapped<void>(t, 'fs_write_atomic', undefined, body, { 'x-purana-path': encodeURI(path) });
    },
    async rename(from, to) {
      await callMapped<void>(t, 'fs_rename', { from, to });
    },
    async remove(path) {
      await callMapped<void>(t, 'fs_remove', { path });
    },
    async mkdirp(path) {
      await callMapped<void>(t, 'fs_mkdirp', { path });
    },
    stat(path) {
      return callMapped<FileInfo | null>(t, 'fs_stat', { path });
    },
  };
}
