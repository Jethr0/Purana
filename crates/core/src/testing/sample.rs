// SPDX-License-Identifier: AGPL-3.0-or-later
//! The sample world, "The Shattered Coast": a small world exercising settings, templates, visibility,
//! links and generators. Byte-identical to `sampleWorld()` in `packages/core/src/testing/index.ts`,
//! in the same key order.

/// Text files in key order; the asset after them is binary.
const TEXT_FILES: &[(&str, &str)] = &[
    (
        "purana.yaml",
        r##"purana: 1
name: The Shattered Coast
language: en
modules: {}
viewers:
  players:
    - id: ana
      name: Ana
    - id: bo
      name: Bo
  groups:
    - id: party
      name: The Party
      members: [ana, bo]
ids:
  auto_assign: ask
ignore:
  - "Scratch/**"
export:
  targets:
    - id: public
      viewer: everyone
      out: ../shattered-coast-site
    - id: ana
      viewer: ana
      out: ../shattered-coast-ana
  site_title: The Shattered Coast
  custom_css: assets/export.css
passthrough_keys: []
"##,
    ),
    (
        "templates/npc.yaml",
        r##"name: NPC
version: 2
folder: People
icon: user
portrait: portrait
name_from: [culture]
fields:
  - key: portrait
    kind: image
    label: Portrait
  - key: culture
    kind: entry
    label: Culture
    targets: [culture]
    relation: { label: Culture, inverse: People }
  - key: status
    kind: enum
    label: Status
    options: [alive, dead, missing]
    default: alive
  - key: age
    kind: number
    label: Age
    min: 0
    integer: true
  - key: born
    kind: date
    label: Born
  - key: allies
    kind: list
    label: Allies
    of: { kind: entry, targets: [npc, faction] }
    relation: { label: Allies, inverse: Allied with }
  - key: secret_goal
    kind: text
    label: Secret goal
    multiline: true
    visibility: dm
groups:
  - label: Basics
    fields: [status, age, born, culture]
body: |
  ## Appearance

  ## Personality
migrations:
  - from: 1
    to: 2
    rename: { faction: allies }
    convert: { allies: to_list }
"##,
    ),
    (
        "templates/culture.yaml",
        r##"name: Culture
version: 1
folder: Cultures
fields:
  - key: region
    kind: entry
    label: Region
"##,
    ),
    (
        "People/Maren Vos.md",
        r##"---
id: 01JC9X4ZQ6M5B8T2R7W3N0KDYA
template: npc
template_version: 2
visibility: [party]
aliases: [The Salt Widow]
tags: [saltmere, merchant]
portrait: assets/maren-vos.webp
culture: 01JC9X7B1VQ3H8E2D5K4M9TNPR
status: alive
secret_goal: Wants the lighthouse keys.
---

Maren runs the salt exchange in [[Saltmere]] ...
"##,
    ),
    (
        "Cultures/Saltmere Folk.md",
        r##"---
id: 01JC9X7B1VQ3H8E2D5K4M9TNPR
template: culture
template_version: 1
visibility: everyone
---

Salt-traders of the coast.
"##,
    ),
    (
        "Places/Saltmere.md",
        r##"---
id: 01JC9XA0000000000000000S7T
visibility: everyone
---

The harbourmaster greets everyone warmly.

%% purana:visible party %%
She is secretly paying the smugglers.

%% purana:visible dm %%
The smugglers are her brothers.
%% /purana:visible %%

%% /purana:visible %%

See [[Maren Vos]].
"##,
    ),
    (
        "generators/coastal-names.md",
        r##"---
fcg-generator: true
fcg-key: coastal-names
id: 01JC9XB2M4F6H8K0N2Q4S6V8XZ
---

```pattern
{Given} {Family}
{Given} of {Place}
```

## Given
- Maren
- Tobin | 2
- {Prefix}{Suffix}

## Family
- Vos
- Hallard

## Prefix
- Sal
- Bri

## Suffix
- wen
- dric

## Place
- {@harbour-towns}

## Coastal given (learn)
- Ysolde
- Corwen
- Maelis
"##,
    ),
];

/// The binary asset (a few bytes shaped like a WebP header).
const ASSET_PATH: &str = "assets/maren-vos.webp";
const ASSET_BYTES: [u8; 12] = [82, 73, 70, 70, 0, 1, 2, 3, 87, 69, 66, 80];

/// `sampleWorld()`: every file as (path, bytes), in the TypeScript key order.
pub fn sample_world() -> Vec<(String, Vec<u8>)> {
    let mut files: Vec<(String, Vec<u8>)> = TEXT_FILES
        .iter()
        .map(|(path, text)| ((*path).to_string(), text.as_bytes().to_vec()))
        .collect();
    files.push((ASSET_PATH.to_string(), ASSET_BYTES.to_vec()));
    files
}

/// The text of one sample file.
pub(crate) fn sample_text(path: &str) -> Option<&'static str> {
    TEXT_FILES
        .iter()
        .find(|(p, _)| *p == path)
        .map(|(_, text)| *text)
}
