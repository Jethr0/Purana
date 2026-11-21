// SPDX-License-Identifier: AGPL-3.0-or-later
// Core in a Web Worker: adapter-host over a MessagePort that the page bridges to Tauri `invoke`.
import { runScenario, type ScenarioDeps } from 'shell-shared/scenario';
// Plan 1's suite, unchanged; its `vitest` import is aliased to contract-shim in the worker bundle.
import { fileStoreContract } from '../../../../packages/core/test/contracts/file-store.contract.js';
import { createHostDatabase } from './adapter-host/database.js';
import { callMapped } from './adapter-host/errors.js';
import { createHostFileStore } from './adapter-host/file-store.js';
import { workerTransport, type PortLike, type Transport } from './adapter-host/transport.js';
import { runAll, type RunResult } from './contract-shim.js';
import { webCryptoPlatform } from './web-platform.js';

export interface SpikeConfig {
  mode: 'scenario' | 'contract' | 'idle';
  out: string | null;
}
/** Page → worker, once: the bridged port and the run configuration. */
export interface InitMessage {
  port: MessagePort;
  config: SpikeConfig;
}
/** Worker → page. */
export type WorkerMessage =
  | { type: 'status'; status: string }
  | { type: 'scenario'; result: Awaited<ReturnType<typeof runScenario>> }
  | { type: 'contract'; contract: RunResult }
  | { type: 'error'; error: string };

const scope = self as unknown as {
  postMessage(m: WorkerMessage): void;
  addEventListener(type: 'message', l: (e: MessageEvent<InitMessage>) => void, opts?: { once: boolean }): void;
  addEventListener(type: 'unhandledrejection', l: (e: PromiseRejectionEvent) => void): void;
};
const post = (m: WorkerMessage) => scope.postMessage(m);

function describeError(e: unknown): string {
  if (e instanceof Error) return e.stack ? `${e.message}\n${e.stack}` : e.message;
  try {
    return JSON.stringify(e);
  } catch {
    return String(e);
  }
}

async function contract(t: Transport, fs: ScenarioDeps['fs']): Promise<RunResult> {
  const enc = new TextEncoder();
  // The contract writes only into existing directories, so seed files get their parents first.
  fileStoreContract('tauri-shell', async (files) => {
    await callMapped<void>(t, 'spike_reset_temp_world');
    for (const [path, text] of Object.entries(files)) {
      const slash = path.lastIndexOf('/');
      if (slash > 0) await fs.mkdirp(path.slice(0, slash));
      await fs.writeAtomic(path, enc.encode(text));
    }
    return fs;
  });
  return runAll();
}

async function main({ port, config }: InitMessage): Promise<void> {
  const t = workerTransport(port as PortLike);
  const fs = createHostFileStore(t);
  if (config.mode === 'contract') {
    post({ type: 'status', status: 'Running the FileStore contract…' });
    post({ type: 'contract', contract: await contract(t, fs) });
    return;
  }
  post({ type: 'status', status: 'Indexing…' });
  const result = await runScenario({ fs, db: createHostDatabase(t), platform: webCryptoPlatform(), now: () => performance.now() });
  post({ type: 'scenario', result });
}

scope.addEventListener('unhandledrejection', (e) => post({ type: 'error', error: describeError(e.reason) }));
scope.addEventListener(
  'message',
  (e) => void main(e.data).catch((err: unknown) => post({ type: 'error', error: describeError(err) })),
  { once: true },
);
