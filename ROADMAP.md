# YouSub — Development Roadmap

> **Hub**: [YOUSUB_PROJECT_SPEC.md](YOUSUB_PROJECT_SPEC.md) (architecture, data flow, appendices) · [TODO.md](TODO.md) (active task checklist) · [ROADMAP_DONE.md](ROADMAP_DONE.md) (archived completed milestones)
> **Last updated**: 2026-12-21
> **Status**: **`v0.3.1` Shipped**; **`v0.3.2` packaged, awaiting developer review and store publishing** (**977/977 tests** across **62 suites**, ESLint `0`, Prettier clean, Chrome & Firefox `v0.3.2` ZIPs `78` files `[VERIFY OK]`, E2E 4/4 on the Firefox for Android emulator, on a real Galaxy S24 FE (Firefox Beta) and on headless desktop Firefox). All completed phases (`0–99` through the `v0.3.2` hotfix) are archived in [`ROADMAP_DONE.md`](ROADMAP_DONE.md).

---

## Mandatory Engineering & Quality Guardrails

1. **Mandatory Pre-Read (`CLAUDE.md`)**:
   - Read [`CLAUDE.md`](CLAUDE.md), [`ROADMAP.md`](ROADMAP.md), [`ROADMAP_DONE.md`](ROADMAP_DONE.md), [`YOUSUB_PROJECT_SPEC.md`](YOUSUB_PROJECT_SPEC.md), and [`YOUSUB_DESIGN_DECISIONS.md`](YOUSUB_DESIGN_DECISIONS.md) before planning or coding.
   - Communicate in Vietnamese; keep 100% of code, comments, UI strings, logs, commits, and documentation in English.
2. **Per-Phase Verification Gate**:
   - `npm run lint` — `0` errors, `0` warnings.
   - `npm run format:check` — Prettier clean.
   - `npm run test:log` — `0` failures; passing test count MUST stay monotonically `>= 860`; coverage MUST stay above `jest.config.cjs` thresholds (`84%` stmts / `72%` branches / `84%` funcs / `85%` lines).
   - `npm run package` — both Chrome and Firefox ZIPs MUST pass `[VERIFY OK]`.
   - Do **NOT** bump `version`, run `git push`, or run `npm run publish:*` unless explicitly requested by the developer.
3. **Architecture & Platform Contracts**:
   - **Rule 12**: Never modify `MAX_LINES_PER_BATCH` (`50`) in `src/background/translator.js`.
   - **Zero-Build-Step MV3**: Every ES module imported from `src/content/main.js` MUST be listed in `manifest.json` → `web_accessible_resources[0].resources`; injected stylesheets live in `content_scripts[1].css` (`ui-tokens.css` before `overlay.css`, zero CSS `@import`).
   - **Light DOM & Trusted Types**: Keep `#yousub-overlay` and `#yousub-mobile-fab-root` in Light DOM, and construct DOM in `src/content/*.js` exclusively with `document.createElement` / `createElementNS` / `.textContent` (zero `.innerHTML` / `outerHTML` / `insertAdjacentHTML`).
   - **Zero Blocking Dialogs & Locale Parity**: Zero native `alert()`/`confirm()` in `src/`; `_locales/en/messages.json` and `_locales/ja/messages.json` MUST maintain 100% identical key sets.

---

## Active Milestone Queue

### `v0.3.2` — developer review and store publishing (branch `hotfix/v0.3.2-mobile-transcript`)

The hotfix itself (H1–H11, including the developer's additions of 2026-12-21: D12 (b), D18 and the D19 measurement) is done and archived in [`ROADMAP_DONE.md`](ROADMAP_DONE.md).

Developer steps:

| Step | Work | Status |
|------|------|--------|
| R1 | Decide on the open items: D11 fixed in `0.3.2`; D16 kept as an exception (Decision 36); D17 dropped (reset by hand) — see [`DEFERRED.md`](DEFERRED.md) | DONE (2026-12-21) |
| R2 | Review the `v0.3.2` release notes in `scripts/amo-metadata.json` | DONE (2026-12-21: approved as drafted; reviewed again after H9–H11 and kept unchanged) |
| R3 | Check on the developer's phone (temporary install over USB, or after publishing) | DONE (2026-12-21: Galaxy S24 FE, Firefox Beta 163, E2E 4/4 in `20261221-015537-android`; the last run `20261221-023542-android` was 3/4: the harness missed the COMPLETE pill, see D19); new run on the final build DONE (2026-12-21, `20261221-040345-android`: 8/8, `autostart-from-cache` 5/5) |
| R4 | Merge the branch into `master`, push, publish (`npm run publish:*`) | PENDING (developer) |

All earlier milestones (`M1–M10`), post-release updates through `v0.3.1` and the `v0.3.2` hotfix (H1–H8) are archived in [`ROADMAP_DONE.md`](ROADMAP_DONE.md).

- **Deferred (Trigger-Gated)**: `D10` and `D12–D15` (found during the `v0.3.2` investigation and the phone check) are active in [`DEFERRED.md`](DEFERRED.md); `D1–D9`, `D11`, `D12 (b)`, `D16`, `D18` and `D19` are resolved; `D17` was dropped.
- **Optional Post-Release Tasks**: See [`TODO.md`](TODO.md).
