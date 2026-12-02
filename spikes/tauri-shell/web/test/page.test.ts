// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { assetUrl, detectOs, waitForImage } from 'shell-shared/page';

describe('assetUrl', () => {
  it('uses the purana-asset scheme with each path segment encoded', () => {
    expect(assetUrl('assets/probe.png', { windowsHttp: false })).toBe('purana-asset://localhost/assets/probe.png');
    expect(assetUrl('Côte Brisée/a#b?.png', { windowsHttp: false })).toBe(
      'purana-asset://localhost/C%C3%B4te%20Bris%C3%A9e/a%23b%3F.png',
    );
  });

  it('uses the http form Tauri serves custom schemes under on Windows', () => {
    expect(assetUrl('assets/probe.png', { windowsHttp: true })).toBe('http://purana-asset.localhost/assets/probe.png');
  });
});

describe('detectOs', () => {
  it('maps user agents to the three operating systems', () => {
    expect(detectOs('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15')).toBe('macos');
    expect(detectOs('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/140')).toBe('windows');
    expect(detectOs('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15')).toBe('linux');
  });
});

function fakeImage(init: { complete: boolean; naturalWidth: number }) {
  const listeners = new Map<string, () => void>();
  return {
    ...init,
    addEventListener: (type: string, cb: () => void) => void listeners.set(type, cb),
    removeEventListener: (type: string) => void listeners.delete(type),
    fire(type: 'load' | 'error', naturalWidth: number) {
      this.naturalWidth = naturalWidth;
      this.complete = true;
      listeners.get(type)?.();
    },
  };
}

describe('waitForImage', () => {
  it('is true once the image loads with a width', async () => {
    const img = fakeImage({ complete: false, naturalWidth: 0 });
    const p = waitForImage(img, 1000);
    img.fire('load', 16);
    expect(await p).toBe(true);
  });

  it('is false on error', async () => {
    const img = fakeImage({ complete: false, naturalWidth: 0 });
    const p = waitForImage(img, 1000);
    img.fire('error', 0);
    expect(await p).toBe(false);
  });

  it('answers at once for an image that already finished', async () => {
    expect(await waitForImage(fakeImage({ complete: true, naturalWidth: 16 }), 1000)).toBe(true);
    expect(await waitForImage(fakeImage({ complete: true, naturalWidth: 0 }), 1000)).toBe(false);
  });

  it('is false after the timeout', async () => {
    expect(await waitForImage(fakeImage({ complete: false, naturalWidth: 0 }), 10)).toBe(false);
  });
});
