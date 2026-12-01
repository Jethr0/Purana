// SPDX-License-Identifier: AGPL-3.0-or-later
// The minimal spike page, shared by the Tauri app and the Electron baseline.
import type { SpikeResult } from './result.js';

export const PROBE_PATH = 'assets/probe.png';

/** Tauri serves custom schemes as `http://<scheme>.localhost/` on Windows (WebView2). */
function isTauriOnWindows(): boolean {
  return '__TAURI_INTERNALS__' in globalThis && typeof navigator !== 'undefined' && navigator.userAgent.includes('Windows');
}

/** The URL of a world-relative asset under the shell's `purana-asset` scheme. */
export function assetUrl(rel: string, opts: { windowsHttp: boolean } = { windowsHttp: isTauriOnWindows() }): string {
  const path = rel.split('/').map(encodeURIComponent).join('/');
  return opts.windowsHttp ? `http://purana-asset.localhost/${path}` : `purana-asset://localhost/${path}`;
}

export function detectOs(userAgent: string = navigator.userAgent): SpikeResult['os'] {
  if (userAgent.includes('Windows')) return 'windows';
  if (userAgent.includes('Mac')) return 'macos';
  return 'linux';
}

type ImageLike = {
  complete: boolean;
  naturalWidth: number;
  addEventListener(type: 'load' | 'error', cb: () => void): void;
  removeEventListener(type: 'load' | 'error', cb: () => void): void;
};

/** Resolves true when the image has loaded with a width, false on error or after `timeoutMs`. */
export function waitForImage(img: ImageLike, timeoutMs: number): Promise<boolean> {
  if (img.complete) return Promise.resolve(img.naturalWidth > 0);
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      img.removeEventListener('load', done);
      img.removeEventListener('error', done);
      resolve(img.naturalWidth > 0);
    };
    const timer = setTimeout(done, timeoutMs);
    img.addEventListener('load', done);
    img.addEventListener('error', done);
  });
}

export function SpikePage({ status }: { status: string }) {
  return (
    <main>
      <p role="status">{status}</p>
      <img id="probe" alt="probe" width={16} height={16} src={assetUrl(PROBE_PATH)} />
    </main>
  );
}
