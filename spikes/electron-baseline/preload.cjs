// SPDX-License-Identifier: AGPL-3.0-or-later
/* eslint-disable no-undef, @typescript-eslint/no-require-imports -- sandboxed preloads are CommonJS */
// Sandboxed preloads must be CommonJS. Exposes the page's whole shell API: config and start in,
// status/result messages in, report and exit out.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('spike', {
  config: () => ipcRenderer.invoke('spike:config'),
  start: () => ipcRenderer.invoke('spike:start'),
  report: (json) => ipcRenderer.invoke('spike:report', json),
  exit: (code) => ipcRenderer.invoke('spike:exit', code),
  onMessage: (cb) => ipcRenderer.on('spike:message', (_e, m) => cb(m)),
});
