# Contributing to Purana

Thanks for helping! Purana is a community project: a local-first, open worldbuilding and campaign app. This guide covers how to contribute code, docs, design and art.

Before you start, read:

- [The Milestone 1 core design spec](docs/specs/2026-11-06-milestone-1-core-design.md): the project's architecture rules and content rules. Specs are the source of truth.
- [`REVIEW.md`](REVIEW.md): the checklist every pull request is reviewed against.
- [`docs/roadmap.md`](docs/roadmap.md): what is being built, and in which order.

## How specs work

Purana is built in milestones. Every milestone (and every large feature) follows the same path:

1. **Spec.** A design document in `docs/specs/` describes what will be built, why, and the rules it must follow. New specs start from [`docs/specs/TEMPLATE.md`](docs/specs/TEMPLATE.md). The maintainer approves a spec before any code is written.
2. **Plan.** An implementation plan in `docs/plans/` breaks the spec into small tasks. Each task ends in a state you can check, and starts with a failing test where that's practical.
3. **Code.** Pull requests into `develop` implement plan tasks and report the checks they ran (`pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm licenses:check`). The maintainer reviews and merges; releases go from `develop` to `main`.
4. **Decisions.** Significant choices and their reasons are recorded as ADRs in `docs/decisions/`.

If you want to change how something works, open an issue or a spec change first, not a large PR. Small fixes and docs improvements can go straight to a PR.

## Sign your commits (DCO)

Every commit needs a [Developer Certificate of Origin](https://developercertificate.org/) sign-off. It is your statement that you have the right to contribute the work. Sign off with:

```bash
git commit -s
```

This adds `Signed-off-by: Your Name <you@example.com>`. CI rejects pull requests with unsigned commits. There is no CLA.

## Code contributions

- Follow test-driven development: write a failing test, make it pass, then tidy up.
- Changes that touch visibility, `project()`, export or MCP need canary leak test coverage. See `REVIEW.md`.
- Keep `packages/core` free of Node, Electron and Tauri imports, and never add native Node modules.
- Use Conventional Commit messages (`feat(core): …`, `fix(export): …`).
- New dependencies must be AGPL-compatible. CI checks this.
- Commands (as tooling lands in milestone 1): `pnpm install`, `pnpm lint`, `pnpm typecheck`, `pnpm test`.

## Content rules

- Test fixtures and examples are **synthetic only**. Use made-up worlds, never content from a real campaign.
- **No copyrighted game content.** Rules content comes only from SRD/ORC/CC-licensed packs with a license manifest.
- **Never name commercial books** in code, docs or tests.
- **Real-world name data must cite its source.**

## Design and art

- UI layouts are expected to change. Design research, flows and mockups go in `docs/design/`, and accepted redesigns get a short decision record there.
- Contributed art (icons, illustrations, theme art, export-site visuals) goes in `art/` and is licensed **CC-BY-SA-4.0**. Add yourself and each file to `art/CREDITS.md`.
- Only contribute art you made yourself, or art already under CC-BY-SA-4.0, CC-BY-4.0 or CC0, with its source recorded.
- If art is AI-generated, say so, and it will be marked in `CREDITS.md`.
- Art contributions need a DCO sign-off too.

## License

By contributing, you agree that your code is licensed under AGPL-3.0-or-later (with the project's GPLv3 §7 plugin permission). Code in `@purana/plugin-api` is licensed under MIT. Art is licensed under CC-BY-SA-4.0. See [`LICENSE`](LICENSE).
