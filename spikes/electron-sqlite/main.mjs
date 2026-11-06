// SPDX-License-Identifier: AGPL-3.0-or-later
// Electron main process, no window: forks the checks in a utilityProcess and reports.
import { app, utilityProcess } from 'electron';
import { fileURLToPath } from 'node:url';

app.whenReady().then(() => {
  const child = utilityProcess.fork(fileURLToPath(new URL('./checks.mjs', import.meta.url)));
  let done = false;
  const fail = (failures, code = 1) => {
    if (done) return;
    done = true;
    console.log(JSON.stringify({ ok: false, failures }));
    app.exit(code);
  };
  const timer = setTimeout(() => fail(['spike timed out after 60s']), 60_000);
  child.once('message', (m) => {
    clearTimeout(timer);
    done = true;
    console.log(JSON.stringify({ ok: m.ok, failures: m.failures }));
    console.log(`info ${JSON.stringify({ ...m.info, electronMain: process.versions.electron, chrome: process.versions.chrome })}`);
    app.exit(m.ok ? 0 : 1);
  });
  child.once('exit', (code) => {
    clearTimeout(timer);
    fail([`utility process exited with code ${code} before reporting`]);
  });
});
