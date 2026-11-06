// SPDX-License-Identifier: AGPL-3.0-or-later
import picomatch from 'picomatch';
import type { WorldSettings } from './settings.js';

export type PathKind = 'settings' | 'template' | 'markdown' | 'asset' | 'other' | 'ignored';

export function classifyPath(path: string, settings: WorldSettings): PathKind {
  if (path === 'purana.yaml') return 'settings';
  const segments = path.split('/');
  if (segments.some((s) => s.startsWith('.'))) return 'ignored';
  if (settings.ignore.length > 0 && picomatch(settings.ignore, { dot: false })(path)) return 'ignored';
  if (segments.length === 2 && segments[0] === 'templates' && path.endsWith('.yaml')) return 'template';
  if (/\.md$/i.test(path)) return 'markdown';
  if (segments[0] === 'maps' || segments[0] === 'calendars') return 'ignored';
  if (/\.(ya?ml|json)$/i.test(path)) return 'other';
  return 'asset';
}

export function syncConflictPattern(path: string): 'dropbox' | 'syncthing' | 'generic' | null {
  if (/ \([^)]*conflicted copy[^)]*\)\.md$/i.test(path)) return 'dropbox';
  if (/\.sync-conflict-\d{8}-\d{6}-[0-9A-Z]{7}\.md$/.test(path)) return 'syncthing';
  if (/ \(conflict[^)]*\)\.md$/i.test(path)) return 'generic';
  return null;
}
