# YouSub — Development Roadmap

> **Hub**: [YOUSUB_PROJECT_SPEC.md](YOUSUB_PROJECT_SPEC.md) (architecture, data flow, appendices) · [TODO.md](TODO.md) (active task checklist) · [ROADMAP_DONE.md](ROADMAP_DONE.md) (archived completed milestones)
> **Last updated**: 2026-12-18
> **Status**: **`v0.3.1` Shipped** (**870/870 tests** across **60 suites**, ESLint `0`, Prettier clean, Chrome & Firefox `v0.3.1` ZIPs `78` files `[VERIFY OK]`). All completed phases (`0–99` through `v0.3.1`) are archived in [`ROADMAP_DONE.md`](ROADMAP_DONE.md).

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

### Hotfix v0.3.2 — Firefox for Android (`m.youtube.com`) translation & error UI (branch `hotfix/v0.3.2-mobile-transcript`)

| Step | Work | Status |
|------|------|--------|
| H1 | Transcript calls use the `WEB` client on `MWEB` pages; DOM fallback never clicks YouSub UI and is skipped on `m.*`; extractor diagnostics in JSONL + telemetry (Decision 32) | DONE (2026-12-18) |
| H2 | Stage pill: remove the non-interactive "Retry" chip, failure-aware past chip, ERROR pill auto-hides | DONE (2026-12-18) |
| H3 | Error toasts: Retry + ✕ on the no-subtitles and translation-failure toasts; ✕ also clears the pill | DONE (2026-12-18) |
| H4 | `SyncEngine` follows the `<video>` element that `m.youtube.com` swaps in on the first play (seek priority and the Gemini scheduler follow too) | DONE (2026-12-18) |
| H5 | Firefox for Android emulator E2E harness (RDP) + live Groq test tier with JSONL logs (Decision 35) | DONE (2026-12-18) |
| H6 | Version bump to `0.3.2` + release docs | PENDING |

All earlier milestones (`M1–M10`) and post-release updates through `v0.3.1` are archived in [`ROADMAP_DONE.md`](ROADMAP_DONE.md).

- **Deferred (Trigger-Gated)**: _None_ — all deferred items (`D1–D9`) are resolved in [`DEFERRED.md`](DEFERRED.md).
- **Optional Post-Release Tasks**: See [`TODO.md`](TODO.md).
