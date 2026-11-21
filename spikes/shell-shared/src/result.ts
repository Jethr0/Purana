// SPDX-License-Identifier: AGPL-3.0-or-later
// Pure TS (no DOM, Node or React): imported by the Tauri worker and by Electron's utility process.

export interface SpikeResult {
  shell: 'tauri' | 'electron';
  os: 'macos' | 'windows' | 'linux';
  entries: number;
  coldRebuildMs: number;
  editMs: number;
  imageLoaded: boolean;
  contract?: { passed: number; failed: number; failures: string[] };
}

export interface Measurement {
  shell: SpikeResult['shell'];
  os: SpikeResult['os'];
  installerBytes: number;
  idleMemoryBytes: number;
  result: SpikeResult;
}

/** What a contract run reports (no world, so no timings). */
export type ContractReport = Pick<SpikeResult, 'shell' | 'os'> & { contract: NonNullable<SpikeResult['contract']> };

/** What any run reports when it fails before producing a result. */
export type ErrorReport = Pick<SpikeResult, 'shell' | 'os'> & { error: string };
