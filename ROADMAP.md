# YouSub — Development Roadmap

> **Hub**: [YOUSUB_PROJECT_SPEC.md](YOUSUB_PROJECT_SPEC.md) (architecture, data flow, appendices) · [TODO.md](TODO.md) (active task checklist) · [ROADMAP_DONE.md](ROADMAP_DONE.md) (archived completed milestones)
> **Last updated**: 2026-12-24
> **Status**: **`v0.3.3` live on both stores, `v0.3.4` in review on both** (checked 2026-12-24; **1103/1103** tests across **70 suites**, ESLint `0`, Prettier clean, Chrome & Firefox `v0.3.4` ZIPs (`83` files, `0.81 MB`) `[VERIFY OK]`; E2E not run for `v0.3.4`, last 4/4 with `v0.3.3`). All completed work (Phases `0–99` through `v0.3.4`) is archived in [`ROADMAP_DONE.md`](ROADMAP_DONE.md).

---

## Mandatory Engineering & Quality Guardrails

1. **Mandatory Pre-Read (`CLAUDE.md`)**:
   - Read [`CLAUDE.md`](CLAUDE.md), [`ROADMAP.md`](ROADMAP.md), [`ROADMAP_DONE.md`](ROADMAP_DONE.md), [`YOUSUB_PROJECT_SPEC.md`](YOUSUB_PROJECT_SPEC.md), and [`YOUSUB_DESIGN_DECISIONS.md`](YOUSUB_DESIGN_DECISIONS.md) before planning or coding.
   - Communicate in Vietnamese; keep 100% of code, comments, UI strings, logs, commits, and documentation in English.
2. **Per-Phase Verification Gate**:
   - `npm run lint` — `0` errors, `0` warnings.
   - `npm run format:check` — Prettier clean.
   - `npm run test:log` — `0` failures; passing test count MUST stay monotonically `>= 1103`; coverage MUST stay above `jest.config.cjs` thresholds (`84%` stmts / `72%` branches / `84%` funcs / `85%` lines).
   - `npm run package` — both Chrome and Firefox ZIPs MUST pass `[VERIFY OK]`.
   - Do **NOT** bump `version`, run `git push`, or run `npm run publish:*` unless explicitly requested by the developer.
3. **Architecture & Platform Contracts**:
   - **Rule 12**: Never modify `MAX_LINES_PER_BATCH` (`50`) in `src/background/translator.js`.
   - **Zero-Build-Step MV3**: Every ES module imported from `src/content/main.js` MUST be listed in `manifest.json` → `web_accessible_resources[0].resources`; injected stylesheets live in `content_scripts[1].css` (`ui-tokens.css` before `overlay.css`, zero CSS `@import`).
   - **Light DOM & Trusted Types**: Keep `#yousub-overlay` and `#yousub-mobile-fab-root` in Light DOM, and construct DOM in `src/content/*.js` exclusively with `document.createElement` / `createElementNS` / `.textContent` (zero `.innerHTML` / `outerHTML` / `insertAdjacentHTML`).
   - **Zero Blocking Dialogs & Locale Parity**: Zero native `alert()`/`confirm()` in `src/`; `_locales/en/messages.json` and `_locales/ja/messages.json` MUST maintain 100% identical key sets.

---

## Active Milestone Queue

| Work item | Status |
|---|---|
| `v0.3.4`: store reviews, and the developer's check in Chrome | OPEN (see [`TODO.md`](TODO.md)) |

`v0.3.4` was submitted to both stores on 2026-12-24 (AMO `6917771`, Chrome Web Store `PENDING_REVIEW`). `v0.3.3` is live on both.

`v0.3.4` (Gemini subtitles, Decisions 45 and 46, D21) and all earlier milestones and releases are archived in [`ROADMAP_DONE.md`](ROADMAP_DONE.md).

- **Deferred (Trigger-Gated)**: `D13–D15`, `D20` (CI actions on Node.js 20) and `D25` are active in [`DEFERRED.md`](DEFERRED.md); `D1–D12`, `D16`, `D18`, `D19` and `D21–D24` are resolved; `D17` was dropped.
- **Optional Post-Release Tasks**: See [`TODO.md`](TODO.md).
