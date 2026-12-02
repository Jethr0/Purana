// SPDX-License-Identifier: AGPL-3.0-or-later
export type Severity = 'error' | 'warning' | 'info';

export type ProblemCode =
  | 'settings.missing'
  | 'settings.invalid'
  | 'settings.unknown-key'
  | 'settings.reserved-viewer-id'
  | 'settings.nested-group'
  | 'settings.duplicate-viewer-id'
  | 'frontmatter.invalid-yaml'
  | 'id.missing'
  | 'id.invalid'
  | 'id.duplicate'
  | 'file.sync-conflict'
  | 'file.unreadable'
  | 'link.ambiguous'
  | 'link.unresolved'
  | 'visibility.malformed-value'
  | 'visibility.unknown-id'
  | 'visibility.malformed-marker'
  | 'visibility.unclosed-marker'
  | 'visibility.unmatched-close'
  | 'visibility.possible-typo'
  | 'template.invalid'
  | 'template.reserved-key'
  | 'template.version-not-raised'
  | 'template.unknown'
  | 'field.kind-mismatch'
  | 'field.required-missing';

export interface Problem {
  path: string;
  code: ProblemCode;
  severity: Severity;
  message: string;
  startOffset?: number;
  data?: unknown;
}
