# YouSub — Development Roadmap

> **Hub**: [YOUSUB_PROJECT_SPEC.md](YOUSUB_PROJECT_SPEC.md) (architecture, data flow, appendices) · [TODO.md](TODO.md) (execution checklist)
> **Version**: 12.0
> **Last updated**: 2026-11-27
> **Status**: **Milestone 10 + `v0.3.0` Release COMPLETE (2026-11-27)** (**860/860 tests** across **60 suites**, ESLint `0`, Prettier clean, Chrome & Firefox `v0.3.0` ZIPs `78` files `[VERIFY OK]`). Completed phase history (`0–99` + Post-M9 `v0.2.7` + Post-M10 `v0.2.9` / `v0.3.0`) is archived in [`ROADMAP_DONE.md`](ROADMAP_DONE.md).

---

## INSTRUCTIONS FOR AI ASSISTANT — READ THIS ENTIRE SECTION BEFORE STARTING

### 1. Context & Mandatory Pre-Read

Before writing any code, read in order:
1. [`CLAUDE.md`](CLAUDE.md) — project-wide rules (100% English in code/UI/docs/commits; never touch `MAX_LINES_PER_BATCH`; monotonic test count)
2. [`ROADMAP.md`](ROADMAP.md) *(this file)* — architecture guardrails, DOM/test contracts, and sequential phase definitions (`Phases 92–99`)
3. [`TODO.md`](TODO.md) — granular file-by-file checklist to tick off (`[x]`) as each phase finishes
4. [`YOUSUB_DESIGN_DECISIONS.md`](YOUSUB_DESIGN_DECISIONS.md) — prior architectural decisions (`Decisions 1–25`) so you never re-introduce rejected patterns (e.g., network rough-translation egress, `<script src>` DOM injection, or raw `innerHTML` in content scripts)

### 2. 1-Shot Sequential Phase Execution Protocol

> **NOTE**: The legacy `"ONE PROMPT = ONE PHASE. STOP."` rule is **RETIRED**. When the developer triggers `/goal` or instructs you to execute the roadmap/TODO, run **all queued phases (`Phase 92` → `Phase 99`) continuously in 1 shot** without stopping to ask for human confirmation between phases.

**Mandatory Per-Phase Quality Gate (run at the end of EVERY phase `N` before starting `Phase N+1`)**:
1. `npm run lint` — MUST exit `0` (`0` errors, `0` warnings).
2. `npm run format:check` — MUST exit `0` (if formatting fails, run `npx prettier --write .` and re-verify).
3. `npm run test:log` — MUST exit `0` (writes `logs/jest-latest.json` + `logs/jest-latest.log`); total passing test count MUST strictly increase or stay equal (`>=` previous phase, starting from baseline `802`); global coverage MUST stay above `jest.config.cjs` gates (`84%` stmts / `72%` branches / `84%` funcs / `85%` lines).
4. `npm run package` — MUST exit `0` and print `[VERIFY OK]` for both Chrome and Firefox ZIPs (this catches missing `manifest.json` `web_accessible_resources` files immediately).
5. Update [`CHANGELOG.md`](CHANGELOG.md) under `## [Unreleased]`, mark completed checkboxes `[x]` in [`TODO.md`](TODO.md), and update the Phase `N` status to `DONE (YYYY-MM-DD)` in this file (`ROADMAP.md`).
6. **Self-Repair Before Stopping**: If any gate fails, read `logs/jest-latest.log` or the linter error, fix the root cause immediately, and re-run the gate. Only pause to ask the developer if an unrecoverable external blocker persists after 3 targeted fix attempts.
7. **Release Safety**: Do **NOT** bump `version` (`0.2.7` in `manifest.json` / `package.json` / `constants.js`), do **NOT** run `git push`, and do **NOT** run `npm run publish:*` unless the developer explicitly asks.

---

## HARD ARCHITECTURAL & ANTI-REGRESSION GUARDRAILS

1. **Do NOT Touch `MAX_LINES_PER_BATCH` (`CLAUDE.md` Rule 12)**: Never alter `MAX_LINES_PER_BATCH` (`50`) in `src/background/translator.js`.
2. **Zero-Build-Step Manifest V3 Wiring**:
   - There is NO bundler (`webpack`/`vite`/`esbuild`). Every ES module imported directly or transitively by `src/content/main.js` MUST be listed in `manifest.json` → `web_accessible_resources[0].resources`.
   - Every CSS file injected into YouTube (`src/shared/ui-tokens.css` and `src/content/overlay.css`) MUST be listed in `manifest.json` → `content_scripts[1].css`. Do **NOT** use CSS `@import` inside content-script stylesheets (blocked by browser/page CSP).
   - Declarative `MAIN`-world scripts live in `manifest.json` → `content_scripts[0].js` (`world: "MAIN"`, `run_at: "document_start"`). Reuse `src/content/main-world-resume.js` for the YouTube Shorts player quality bridge rather than injecting `<script>` tags.
3. **Keep Light DOM (No Shadow DOM on `#yousub-overlay` or `#yousub-mobile-fab-root`)**:
   - Existing unit suites (`overlay.test.js`, `mobile-drawer.test.js`, `main.test.js`) query elements via `document.getElementById(...)`, and fullscreen player reparenting expects Light DOM nodes. Isolate styles via `--ys-*` prefixed CSS variables and `#yousub-*` ID/class scoping instead of Shadow DOM.
4. **Strict YouTube Trusted Types Compliance (`src/content/*`)**:
   - NEVER assign raw strings to `.innerHTML` in content scripts (`mobile-drawer.js`, `shorts-controller.js`, `dark-reader-shield.js`, `playback-resume.js`). Build DOM nodes exclusively with `document.createElement(...)`, `document.createElementNS('http://www.w3.org/2000/svg', ...)`, and `.textContent` (only `overlay.js` status messages may use `TrustedTypes.toSafeHTML(...)`).
5. **100% English & Strict EN/JA Locale Parity (`tests/unit/i18n.test.js`)**:
   - All code, comments, UI labels, docs, and logs MUST be 100% in English.
   - `_locales/en/messages.json` and `_locales/ja/messages.json` MUST contain the **exact same set of keys** (`missingInJa = []`, `extraInJa = []`).
   - Do **NOT** delete existing locale keys (`optionsTabTranslation`, `popupSettingsBtn`, etc. are asserted directly by `tests/unit/i18n.test.js`).
   - Do **NOT** add `$NAME$` placeholders inside `messages.json` strings unless you declare matching `"placeholders"` blocks in BOTH `en` and `ja` (prefer `{token}` JS `.replace()` formatting).
6. **Preserved DOM IDs & Unit-Test Sync Points**:
   - **Popup (`src/popup/popup.html`)**: Preserve all existing interactive IDs (`#health-status`, `#health-text`, `#popup-setup-wizard-btn`, `#lang-selector`, `#style-selector`, `#get-sub-btn` with `.active` class toggle, `#dual-mode-toggle`, `#clear-page-cache-btn`, `#open-debug-btn`, `#open-settings-btn`, `#loading`, `#loading-text`, `#resume-section`, `#resume-auto-toggle`, `#resume-add-bookmark-btn`, `#resume-active-panel`, `#resume-bookmark-note`, `#resume-speed-badge`, `#resume-timeline-wrap`, `#resume-timeline-span`, `#resume-timeline-track`, `#resume-timeline-tree`, `#resume-bookmarks-list`, `#resume-ab-wrap`, `#resume-ab-badge`, `#resume-ab-set-a-btn`, `#resume-ab-set-b-btn`, `#resume-ab-clear-btn`, `#resume-sleep-wrap`, `#resume-sleep-badge`, `#resume-sleep-presets`, `#resume-sleep-custom-min`, `#resume-sleep-custom-btn`, `#resume-sleep-off-btn`, `#resume-recent-toggle`, `#resume-recent-count`, `#resume-recent-list`, `#pipeline-visualizer`, `#execution-stats`, `#stats-title-text`, `#stats-source-badge`, `#stats-model-name`, `#stats-requests`, `#stats-duration`, `#stats-input-tokens`, `#stats-output-tokens`, `#popup-usage-savings`, `#confirm-modal`, `#modal-title`, `#modal-message`, `#modal-cancel-btn`, `#modal-confirm-btn`). You may move `#open-settings-btn` into the top header as an icon button and place `#pipeline-visualizer` / `#execution-stats` inside a collapsible body, as long as their IDs and `.hidden` / `.feature-hidden` semantics remain intact.
   - **Mobile Drawer (`src/content/mobile-drawer.js`)**: Preserve existing IDs (`#yousub-mobile-fab-root`, `#yousub-mobile-fab`, `#yousub-mobile-backdrop`, `#yousub-mobile-drawer`, `#ys-drawer-settings-btn`, `#ys-drawer-close-btn`, `#ys-drawer-subs`, `#ys-drawer-translate-btn`, `#ys-drawer-dual-btn`, `#ys-drawer-lang-select`, `#ys-drawer-font-dec`, `#ys-drawer-font-val`, `#ys-drawer-font-inc`, `#ys-drawer-pos-slider`, `#ys-drawer-touch-handles-btn`, `#ys-drawer-reset-layout-btn`, `#ys-drawer-resume`, `#ys-drawer-resume-toggle`, `#ys-drawer-bookmark-note`, `#ys-drawer-bookmark-btn`, `#ys-drawer-timeline`, `#ys-drawer-timeline-track`, `#ys-drawer-timeline-tree`, `#ys-drawer-bookmarks`, `#ys-drawer-addons`, `#ys-drawer-hide-fab-btn`, `#ys-drawer-footer-settings-btn`).
   - **Options Known Test Updates (Phase 98)**:
     - `tests/unit/options-a11y.test.js` currently asserts `expect(tabs.length).toBe(6)` and `expect(panels.length).toBe(6)` — update cleanly to `7` when adding `tab-keys` alongside `tab-translation`, keeping `tab-translation` or `tab-keys` consistent with `selected[0]`.
     - `tests/unit/options-ui.test.js` lines `143–150` assert exact equality on `yousub_appearance` — include `uiTheme: 'dark'` (default) in both `tab-appearance.js` and that test expectation.
     - `tests/unit/options-ui.test.js` lines `266` & `278` assert `window.alert` on Ollama model fetch and cache clear — update those assertions when replacing blocking `window.alert()` / `window.confirm()` with accessible modal / inline toast feedback.
     - `tests/unit/options-ui.test.js` lines `515–522` assert `expect(previewImgs.length).toBe(13)` on `#tab-features .feature-preview-box img` — update to assert inline `<svg>` feature icons and `.feature-scope-badge` elements after retiring `assets/previews/*.png`.

---

## ACTIVE MILESTONE QUEUE

All phases through **Milestone 10 (`Phases 92–99`, Decisions 26–29)** are **DONE (2026-11-24)** and archived in [`ROADMAP_DONE.md`](ROADMAP_DONE.md).

- Next queued technical work: none active (see [`DEFERRED.md`](DEFERRED.md) for trigger-gated items such as **DEFERRED D8** `LanguageDetector`, and [`TODO.md`](TODO.md) for optional post-release store screenshot refresh).

---

## BUILD ORDER — QUICK REFERENCE

| Phases | Milestone / Area | Status |
|--------|------------------|--------|
| 0–61 | M1–M6 (MVP → Expansion) | DONE |
| 62–64 | M2/M3 (Overlay resize, batch distribution, streaming robustness) | DONE |
| 65–77 | **M7 — Professionalization & Hardening** | DONE (2026-06-25) |
| 78–80 | **Post-M7 Extensions** (Gemini fallback, Coalescer/Seek, Sparrow Telemetry) | DONE (2026-11-18) |
| Post-80 | **[Hotfix] Stabilization** (Overlay UX, `world: "MAIN"` silent extract, alignment v2) | DONE (2026-11-18) |
| 81–85 | **M8 — Firefox Mobile (`m.youtube.com`) & 3-Tier Audio/Video Auto-Resume Suite** | DONE (2026-11-18) |
| Post-85 | **Dark-Theme Popup Polish, CI/CLI Store Release Automation & `v0.2.5` Submissions** | DONE (2026-11-18) |
| 86–91 | **M9 — Mobile Drawer, Sleep Timer, Bookmarks/Speed/A–B, Smart Auto-Enable, Glossary & Onboarding** | DONE (2026-11-19) |
| Post-91 | **Store Listing Visual Media Kit (AMO & CWS Screenshots + Demo GIF) & `v0.2.6` AMO Release** | DONE (2026-11-19) |
| Post-M9 | **Features/Bookmarks UI, Auto Style, Linear Timeline, Horizontal Overlay, 24h Quota Rotation, 10 Backups & Furthest Resume (`v0.2.7`)** | DONE (2026-11-19) |
| **92–99** | **M10 — Product-Grade UI/UX Overhaul, Dark-Reader Resilience, Hybrid Source-Anchor Alignment, Per-Video Resume Store & YouTube Shorts Suite** | **DONE (2026-11-24)** |

> **Status format**: `DONE (YYYY-MM-DD)` · `IN PROGRESS` · `BLOCKED (reason)` · `TODO` = ready to execute.
