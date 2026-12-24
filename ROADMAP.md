# YouSub — Development Roadmap

> **Hub**: [YOUSUB_PROJECT_SPEC.md](YOUSUB_PROJECT_SPEC.md) (architecture, data flow, appendices) · [TODO.md](TODO.md) (active task checklist) · [ROADMAP_DONE.md](ROADMAP_DONE.md) (archived completed milestones)
> **Last updated**: 2026-12-24
> **Status**: **`v0.3.3` live on Firefox Add-ons, in review on the Chrome Web Store (`v0.3.2` live there)** (checked 2026-12-23; **1062/1062** tests across **67 suites**, ESLint `0`, Prettier clean, Chrome & Firefox `v0.3.3` ZIPs (`81` files, `0.81 MB`) `[VERIFY OK]`, E2E 4/4 on headless desktop Firefox and on the Firefox for Android emulator). `v0.3.4` is built and not submitted yet. All completed work (Phases `0–99` through `v0.3.3`) is archived in [`ROADMAP_DONE.md`](ROADMAP_DONE.md).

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
| Hotfix: Gemini subtitles vanish after the first minute (Decision 45) — code and unit tests | DONE (2026-12-24) |
| Live check of the `MM:SS` request with a real Gemini key | DONE (2026-12-24) |
| `v0.3.4`: Gemini lines stay long enough to be read (Decision 46) | DONE (2026-12-24) |
| `v0.3.4`: check by the developer in Chrome, then commit, push and store submission | OPEN (developer decides, see [`TODO.md`](TODO.md)) |

`v0.3.3` was submitted to both stores on 2026-12-23: Firefox Add-ons approved it the same day (AMO `6910522`), the Chrome Web Store review is pending.

`v0.3.3` (D10, D12 a/c, translation progress, D22, D23, D24) and all earlier milestones and releases are archived in [`ROADMAP_DONE.md`](ROADMAP_DONE.md).

- **Deferred (Trigger-Gated)**: `D13–D15`, `D20` (CI actions on Node.js 20) and `D25` are active in [`DEFERRED.md`](DEFERRED.md); `D1–D12`, `D16`, `D18`, `D19` and `D21–D24` are resolved; `D17` was dropped.
- **Optional Post-Release Tasks**: See [`TODO.md`](TODO.md).
