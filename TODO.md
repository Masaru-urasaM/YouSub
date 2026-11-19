# YouSub — Active TODO

> **Updated**: 2026-11-19 · **Status**: **All Milestones & `v0.2.7` Release COMPLETE** · **Verified**: **802/802** tests green (**54** suites, `87.75%` stmts / `90.4%` lines) · ESLint `0` · Prettier clean · Chrome & Firefox `v0.2.7` ZIPs (`85` files, `0.77 MB`) `[VERIFY OK]`
> Completed engineering history (`0–91` + Post-M9 `v0.2.7`) is archived in [`ROADMAP_DONE.md`](ROADMAP_DONE.md), [`CHANGELOG.md`](CHANGELOG.md), and [`YOUSUB_DESIGN_DECISIONS.md`](YOUSUB_DESIGN_DECISIONS.md).
> **Architecture & Mission**: [`CONTEXT.md`](CONTEXT.md) · [`YOUSUB_PROJECT_SPEC.md`](YOUSUB_PROJECT_SPEC.md) · [`ROADMAP.md`](ROADMAP.md).

---

## Completed (`v0.2.7` — 2026-11-19)

All engineering tasks, UI refinements, documentation sync, packaging (`v0.2.7`), and store submissions are complete:
- **Features & Settings Reorganization**: Added categorized **Features** tab (`tab-features.js`) with 13 `300x110` preview cards + live toggles (`feature-toggles.js`) and dedicated **Bookmarked** tab (`tab-bookmarks.js`) with separate history vs. bookmark storage limits (`tab-resume.js`).
- **Translation & Quota Resilience**: Defaulted Style Selector to `'auto'` (`Auto (AI Detects)`), raised backup key capacity to **10 backups / 11 total keys**, added persistent **24h quota model rotation** (`model-rotation-state.js`) separating transient RPM/TPM 429s from daily quota locks, and added the read-only **Active rotated model** box in Options.
- **Overlay & Playback Resume UX**: Horizontal `max-content` subtitle box + `w`/`e` edge resize handles with bottom-anchored upward growth; unified **Linear Playback Timeline** with **10-minute rolling checkpoints** (`MAX_CHECKPOINTS = 18`); **`Furthest` auto-resume** with full clickable `[0:00]`, `[Last]`, `[Last Active]`, `[Furthest]` buttons, dismissible `✕` padding fix, and reload interaction hygiene.

---

## Remaining Actions (Developer / Optional Post-Release)

- [ ] **Store Listing Visual Media Polish (Console UI)**: Upload `assets/store/01-dual-subtitles.png` through `05-byok-presets-glossary.png` in **Chrome Web Store Developer Console → Store listing → Screenshots** and **Firefox AMO → Manage Listing → Images** (plus `assets/store/yousub-demo.gif` on AMO); optionally remove any extra tester address from CWS *Trusted tester accounts*.
- [ ] **Manual Cross-Browser Smoke Verification (`v0.2.7`)**: Smoke-test live Desktop Chrome + Firefox Android (`m.youtube.com`) when convenient.
- [ ] **Local Disk Hygiene**: Personal résumé `assets/icons/グエンバンフアン履歴書.docx` remains intentionally untouched on local disk (excluded from git and release ZIPs).

---

## Deferred (Trigger-Gated)

- **DEFERRED D8** — `LanguageDetector` source-language detection ([`DEFERRED.md`](DEFERRED.md)). Revisit only when on-device Chrome `Translator` models are observed resident as `'available'`.
