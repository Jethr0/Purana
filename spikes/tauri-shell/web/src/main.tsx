// SPDX-License-Identifier: AGPL-3.0-or-later
// The page: renders the spike page, bridges the worker to Tauri, and reports results for automation.
import { invoke } from '@tauri-apps/api/core';
import { createRoot } from 'react-dom/client';
import { detectOs, SpikePage, waitForImage } from 'shell-shared/page';
import type { ContractReport, ErrorReport, SpikeResult } from 'shell-shared/result';
import { installBridge } from './bridge.js';
import type { InitMessage, SpikeConfig, WorkerMessage } from './worker.js';

const WATCHDOG_MS = 120_000;
const IMAGE_TIMEOUT_MS = 5_000;
const base = { shell: 'tauri', os: detectOs() } as const;

const root = createRoot(document.getElementById('root')!);
const render = (status: string) => root.render(<SpikePage status={status} />);

let config: SpikeConfig | undefined;
let exiting = false;

async function report(r: SpikeResult | ContractReport | ErrorReport): Promise<void> {
  if (config?.out) await invoke('spike_report', { json: JSON.stringify(r, null, 2) });
}

async function exit(code: number): Promise<void> {
  exiting = true;
  await invoke('spike_exit', { code });
}

const describe = (e: unknown) => (e instanceof Error ? `${e.message}${e.stack ? `\n${e.stack}` : ''}` : String(e));

/** Any failure: report what we can and exit, so a measurement script never hangs. */
async function fail(e: unknown, code = 2): Promise<void> {
  if (exiting) return;
  exiting = true;
  const error = typeof e === 'string' ? e : describe(e);
  console.error(error);
  render(`Failed: ${error}`);
  try {
    await report({ ...base, error });
  } catch (err) {
    console.error('spike_report failed', err);
  }
  await invoke('spike_exit', { code });
}

async function onWorker(m: WorkerMessage): Promise<void> {
  switch (m.type) {
    case 'status':
      render(m.status);
      return;
    case 'error':
      return fail(m.error);
    case 'scenario': {
      // The <img> lives on this thread, so the page decides imageLoaded.
      const probe = document.getElementById('probe') as HTMLImageElement;
      const result: SpikeResult = { ...base, ...m.result, imageLoaded: await waitForImage(probe, IMAGE_TIMEOUT_MS) };
      render(JSON.stringify(result));
      await report(result);
      if (config?.mode === 'scenario') await exit(0);
      return;
    }
    case 'contract': {
      const r: ContractReport = { ...base, contract: m.contract };
      render(`Contract: ${m.contract.passed} passed, ${m.contract.failed} failed`);
      await report(r);
      await exit(m.contract.failed === 0 ? 0 : 1);
      return;
    }
  }
}

async function main(): Promise<void> {
  render('Starting…');
  config = await invoke<SpikeConfig>('spike_config');
  if (config.mode !== 'idle') setTimeout(() => void fail(`watchdog: no result within ${WATCHDOG_MS / 1000} s`, 3), WATCHDOG_MS);

  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  worker.addEventListener('error', (e) => void fail(`worker error: ${e.message}`));
  worker.addEventListener('message', (e: MessageEvent<WorkerMessage>) => void onWorker(e.data).catch(fail));
  // Shell calls go over their own channel, so they never mix with the page messages above.
  const channel = new MessageChannel();
  installBridge(channel.port1);
  channel.port1.start();
  worker.postMessage({ port: channel.port2, config } satisfies InitMessage, [channel.port2]);
}

window.addEventListener('error', (e) => void fail(e.error ?? e.message));
window.addEventListener('unhandledrejection', (e) => void fail(e.reason));
main().catch(fail);
