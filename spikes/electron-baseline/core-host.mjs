// SPDX-License-Identifier: AGPL-3.0-or-later
// Runs in Electron's utilityProcess: the only place core runs. Reports to the main process over parentPort.
import { performance } from 'node:perf_hooks';
import { createNodeDatabase, createNodeFileStore, createNodePlatform } from '@purana/adapter-node';
import { runScenario } from 'shell-shared/scenario';

const post = (m) => process.parentPort.postMessage(m);
const describe = (e) => (e instanceof Error ? `${e.message}${e.stack ? `\n${e.stack}` : ''}` : String(e));

try {
  const rootDir = process.env.PURANA_SPIKE_WORLD;
  if (!rootDir) throw new Error('PURANA_SPIKE_WORLD is not set');
  post({ type: 'status', status: 'Indexing…' });
  const result = await runScenario({
    fs: createNodeFileStore(rootDir),
    db: createNodeDatabase({ rootDir }),
    platform: createNodePlatform(),
    now: () => performance.now(),
  });
  post({ type: 'scenario', result });
} catch (e) {
  post({ type: 'error', error: describe(e) });
}
