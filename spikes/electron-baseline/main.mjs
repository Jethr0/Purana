// SPDX-License-Identifier: AGPL-3.0-or-later
/* global Response */
// Electron main process: one sandboxed window, core in a utilityProcess, results relayed to the page.
import { app, BrowserWindow, ipcMain, net, protocol, utilityProcess } from 'electron';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { serveAsset } from './asset-resolver.mjs';

const mode = process.env.PURANA_SPIKE_MODE === 'scenario' ? 'scenario' : 'idle';
const out = process.env.PURANA_SPIKE_OUT ?? null;
const world = process.env.PURANA_SPIKE_WORLD;
const rendererDir = join(import.meta.dirname, 'dist/renderer');

// The page itself is served from a scheme too: file:// cannot load Vite's module scripts.
protocol.registerSchemesAsPrivileged([
  { scheme: 'purana-app', privileges: { standard: true, secure: true } },
  { scheme: 'purana-asset', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

let win;
let host;

function startHost() {
  host = utilityProcess.fork(join(import.meta.dirname, 'dist/core/core-host.mjs'), [], { env: process.env, serviceName: 'purana-core' });
  const send = (m) => win?.webContents.send('spike:message', m);
  host.on('message', send);
  host.on('exit', (code) => {
    if (code !== 0) send({ type: 'error', error: `core host exited with code ${code}` });
  });
}

app.whenReady().then(() => {
  protocol.handle('purana-asset', async (req) => {
    const r = await serveAsset(world, new URL(req.url).pathname);
    return new Response(r.body, { status: r.status, headers: { 'content-type': r.contentType } });
  });
  protocol.handle('purana-app', (req) => {
    const rel = decodeURIComponent(new URL(req.url).pathname).replace(/^\/+/, '') || 'index.html';
    const file = join(rendererDir, rel);
    if (!file.startsWith(rendererDir + '/') && !file.startsWith(rendererDir + '\\')) return new Response(null, { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });

  ipcMain.handle('spike:config', () => ({ mode, out }));
  ipcMain.handle('spike:start', startHost);
  ipcMain.handle('spike:report', (_e, json) => {
    if (out) writeFileSync(out, json);
  });
  ipcMain.handle('spike:exit', (_e, code) => app.exit(code));

  win = new BrowserWindow({
    width: 900,
    height: 600,
    title: 'Purana shell spike',
    webPreferences: { preload: join(import.meta.dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.loadURL('purana-app://app/index.html');
});

app.on('window-all-closed', () => app.quit());
