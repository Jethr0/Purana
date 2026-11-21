// SPDX-License-Identifier: AGPL-3.0-or-later
// The page: renders the spike page, receives the core host's messages from the main process, and
// reports results for automation. Mirrors the Tauri page.
import { createRoot } from 'react-dom/client';
import { detectOs, SpikePage, waitForImage } from 'shell-shared/page';
import type { ErrorReport, SpikeResult } from 'shell-shared/result';

interface SpikeConfig {
  mode: 'scenario' | 'idle';
  out: string | null;
}
type HostMessage =
  | { type: 'status'; status: string }
  | { type: 'scenario'; result: Pick<SpikeResult, 'entries' | 'coldRebuildMs' | 'editMs'> }
  | { type: 'error'; error: string };
declare const spike: {
  config(): Promise<SpikeConfig>;
  start(): Promise<void>;
  report(json: string): Promise<void>;
  exit(code: number): Promise<void>;
  onMessage(cb: (m: HostMessage) => void): void;
};

const WATCHDOG_MS = 120_000;
const IMAGE_TIMEOUT_MS = 5_000;
const base = { shell: 'electron', os: detectOs() } as const;

const root = createRoot(document.getElementById('root')!);
const render = (status: string) => root.render(<SpikePage status={status} />);

let config: SpikeConfig | undefined;
let exiting = false;

async function report(r: SpikeResult | ErrorReport): Promise<void> {
  if (config?.out) await spike.report(JSON.stringify(r, null, 2));
}

async function exit(code: number): Promise<void> {
  exiting = true;
  await spike.exit(code);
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
    console.error('spike report failed', err);
  }
  await spike.exit(code);
}

async function onHost(m: HostMessage): Promise<void> {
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
  }
}

async function main(): Promise<void> {
  render('Starting…');
  config = await spike.config();
  if (config.mode !== 'idle') setTimeout(() => void fail(`watchdog: no result within ${WATCHDOG_MS / 1000} s`, 3), WATCHDOG_MS);
  spike.onMessage((m) => void onHost(m).catch(fail));
  await spike.start();
}

window.addEventListener('error', (e) => void fail(e.error ?? e.message));
window.addEventListener('unhandledrejection', (e) => void fail(e.reason));
main().catch(fail);
