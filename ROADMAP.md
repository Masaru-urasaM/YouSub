# YouSub — Development Roadmap

> **Hub**: [YOUSUB_PROJECT_SPEC.md](YOUSUB_PROJECT_SPEC.md) (architecture, data flow, appendices)
> **Version**: 10.3
> **Last updated**: 2026-11-19
> **Status**: **All Milestones & Post-M9 Polishing COMPLETE (`v0.2.7`) — Publishing to Chrome Web Store (`jlpgmjpekhnlncfdkmddoienleiljehk`) & Firefox AMO (`yousub@xinh.tools`, Desktop + Android).** Latest verified gate: **802/802 tests** across **54 suites** (`87.75%` stmts / `72.77%` branches / `84.64%` funcs / `90.4%` lines), ESLint `0`, Prettier clean, Chrome & Firefox `v0.2.7` ZIPs (`85` files, `0.77 MB`) `[VERIFY OK]`. Full phase history (`0–91` + Post-91 + Post-M9 `v0.2.7`) is archived in [`ROADMAP_DONE.md`](ROADMAP_DONE.md).

---

## INSTRUCTIONS FOR AI ASSISTANT — READ THIS ENTIRE SECTION BEFORE EVERY SESSION

### How to Use This Document

This file is the **single source of truth** for active/upcoming development work on YouSub. Before doing ANY work, you MUST:

1. Read `CLAUDE.md` — the single canonical hard-rules file for your behavior
2. Read this file (`ROADMAP.md`) — contains current status and any active upcoming phases
3. Read `ROADMAP_DONE.md` — contains all completed phases (Phases `0–91` and Post-M9)
4. Read `YOUSUB_DESIGN_DECISIONS.md` — contains resolved architectural decisions (Decisions `1–25`; do NOT re-propose rejected approaches)

For architecture diagrams, data flows, folder structure, YouTube references, and API specs — see [YOUSUB_PROJECT_SPEC.md](YOUSUB_PROJECT_SPEC.md).

### Phase Execution Protocol — STRICTLY ENFORCED

```
ONE PROMPT = ONE PHASE. NO EXCEPTIONS.
```

**Rules**:
1. **Never execute more than one phase in a single prompt.** If you finish Phase N, STOP. Do NOT start Phase N+1.
2. **Execute strictly in order** when a multi-phase milestone is queued. Each phase builds on verified exports from the prior phase.
3. **Never write code without checking existing module patterns first**:
   - All extension code must be written **100% in English** (no Vietnamese in code, comments, or commit messages).
   - **No build step / bundler**: all ES module files imported by content scripts (`src/shared/*`, `src/content/*`) MUST be listed in `manifest.json` → `web_accessible_resources[0].resources`. All `MAIN` world scripts MUST be registered declaratively in `manifest.json` → `content_scripts[0].js` (`world: "MAIN"`, `run_at: "document_start"`).
   - Use `browser.*` (with `src/shared/libs/browser-polyfill.js`) or guarded `chrome.*` consistently with neighboring code in the file you edit.
   - Maintain Trusted Types compliance in `src/content/*`: never inject raw HTML strings into YouTube DOM without `TrustedTypes.toSafeHTML(...)`, or prefer safe DOM element builders (`document.createElement` + `textContent`).
   - Do NOT touch `MAX_LINES_PER_BATCH` in `src/background/translator.js` (Rule 12).
4. **After completing any phase**:
   - Run `npm run test:log` (all tests must pass; test count must increase monotonically)
   - Run `npm run lint` (0 errors, 0 warnings)
   - Run `npm run format:check` (clean; run `npx prettier --write` if needed)
   - Run `npm run package` (verify both Chrome & Firefox ZIPs pass `[VERIFY OK]`)
   - Update `CHANGELOG.md`, mark the phase `DONE (YYYY-MM-DD)` in `ROADMAP.md`, archive completed phase details into `ROADMAP_DONE.md`, update `TODO.md` checkboxes, and update `MEMORY.md` (`CLAUDE.md` Rule 4 & Rule 10).
   - Report results to developer and propose the next phase, then wait for confirmation.

---

## ACTIVE & UPCOMING WORK

**No active development phases remain** — Milestones `1–9` and Post-M9 (`v0.2.7`) are 100% complete and archived in [`ROADMAP_DONE.md`](ROADMAP_DONE.md). Post-release operational checklist items live in [`TODO.md`](TODO.md#remaining-actions-developer--optional-post-release), and only **DEFERRED D8** (`LanguageDetector` — dormant pending resident on-device `Translator` models; see [`DEFERRED.md`](DEFERRED.md)) remains deferred.

---

## CURRENT STATUS — `v0.2.7` Package & Store Release Ready (2026-11-19)

- **Quality gate**: **802/802 tests green** across **54 suites** (`87.75%` stmts / `72.77%` branches / `84.64%` funcs / `90.4%` lines), ESLint `0`, Prettier clean, `dist/yousub-v0.2.7-{chrome,firefox}.zip` (`85` files, `0.77 MB`) `[VERIFY OK]`.
- **Firefox Add-ons (AMO)**: `yousub@xinh.tools` (Desktop + Android `>= 128.0`, `https://addons.mozilla.org/addon/yousub/`) — `v0.2.5` & `v0.2.6` live, `v0.2.7` queued/submitted via `npm run publish:firefox`.
- **Chrome Web Store**: Extension `jlpgmjpekhnlncfdkmddoienleiljehk` — `v0.2.5` live (`100%`), `v0.2.7` uploaded & submitted via `npm run publish:chrome`.
- **Store Media Kit**: `assets/store/` contains 5 `1280x800` screenshots + `yousub-demo.gif` (excluded from extension ZIPs via `scripts/package.js`).
- **Privacy Policy**: Canonical Gist `15f9846972ccb68a120d29e988f42847` synced with `privacy-policy.md`.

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
| Post-M9 | **Features/Bookmarks UI, Auto Style, Linear Timeline, Horizontal Overlay, 24h Quota Rotation, 10 Backups & Furthest Resume (`v0.2.7`)** | **DONE (2026-11-19)** |

> **Milestone key**: M1 = MVP, M2 = Features, M3 = Robustness, M4 = Quality, M5 = Distribution, M6 = Expansion, M7 = Professionalization & Hardening, M8 = Firefox Mobile & Cross-Platform Audio/Video Auto-Resume Suite, M9 = Mobile In-Page UX, Smart AI Context & Audiobook Power Suite.
> **Status format**: `DONE (YYYY-MM-DD)` · `IN PROGRESS` · `BLOCKED (reason)` · `TODO` = not started.
