# Spec template

Copy this file to `docs/specs/YYYY-MM-DD-<short-name>.md` and fill in every section. Number the sections and decisions so review comments can point at them. Write in plain Markdown. Diagrams use Mermaid.

---

# <Title>

- **Status:** Draft | In review | Approved (date, by whom) | Superseded by …
- **Scope:** what this spec covers, in one or two sentences.
- **Related:** roadmap milestone, ADRs, earlier specs.

## 1. Goals and non-goals

What this must achieve, as checkable outcomes. Then what it deliberately does not do.

## 2. Context

What this touches: packages, files on disk, the index, the UI, other tools. Draw it.

```mermaid
flowchart LR
  A[Component] --> B[Component]
```

## 3. Runtime sequence

The main path, step by step, from the user's action to the result.

```mermaid
sequenceDiagram
  participant U as User
  participant C as Core
  U->>C: action
  C-->>U: result
```

## 4. Lifecycle (only if something has states)

```mermaid
stateDiagram-v2
  [*] --> Draft
  Draft --> Saved
```

## 5. Decisions

Number every decision so it can be referenced (D-1, D-2, …).

### D-1. <Question>
- **Options:** A, B, C, with the trade-off of each.
- **Choice:** which, and why.
- **Agreed by:** who, and when.

## 6. Why it's safe

- **The one fact it's safe because of:** the single property everything else relies on, and how a test proves it.
- **Blast radius:** everything that changes or could break. Include what a text search won't find: data shapes, files users already have, the index schema, exports, plugins, other repos.

## 7. Architecture rules

List each architecture rule this touches (pure core, change API, `project()`, fail-closed visibility, derived index, ULID references, files written only on real change, no logic in the UI, renderer isolation). Say how the design keeps it. A design that has to break a rule needs that rule changed in a spec first.

## 8. Verification plan

- **Checks:** `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm licenses:check`, plus anything new.
- **Behaviour tests:** the cases that prove the goals in section 1, including failure cases. Anything touching export, `project()` or visibility needs leak-test coverage.
- **Evidence:** how a reviewer sees it working: test output, screenshots, recordings, benchmark numbers with their before values.

## 9. Open questions

| # | Question | Who answers | Status |
|---|---|---|---|
| Q-1 | … | … | open |
