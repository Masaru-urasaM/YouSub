# YouSub — Active TODO & 1-Shot Execution Spec (Milestone 10)

> **Updated**: 2026-11-25 · **Status**: **Milestone 10 + Hotfix COMPLETE — `v0.2.9`** (**852/852** tests green across **59** suites, ESLint `0`, Prettier clean, Chrome & Firefox `v0.2.9` ZIPs `77` files `[VERIFY OK]`)
> **Canonical Docs**: [`CLAUDE.md`](CLAUDE.md) · [`ROADMAP.md`](ROADMAP.md) · [`YOUSUB_PROJECT_SPEC.md`](YOUSUB_PROJECT_SPEC.md) · [`YOUSUB_DESIGN_DECISIONS.md`](YOUSUB_DESIGN_DECISIONS.md)

---

## 1-SHOT EXECUTION INSTRUCTIONS FOR AI AGENT (`/goal` Runbook)

1. **Execute All Phases (`Phase 92` → `Phase 99`) in 1 Continuous Run**:
   - The legacy `"ONE PROMPT = ONE PHASE"` stop rule has been **removed**. Do **NOT** stop to ask for confirmation between phases.
   - Work strictly in order (`92 → 93 → 94 → 95 → 96 → 97 → 98 → 99`). Complete every `- [ ]` item in Phase `N`, run the **Per-Phase Verification Gate** below, tick `[x]` in `TODO.md`, update `CHANGELOG.md` + `ROADMAP.md`, and immediately begin `Phase N+1`.
2. **Mandatory Per-Phase Verification Gate (MUST pass before advancing to next phase)**:
   - `npm run lint` (`0` errors, `0` warnings)
   - `npm run format:check` (if needed, run `npx prettier --write .` first)
   - `npm run test:log` (`0` failing suites; total passing tests MUST be monotonically `>=` prior phase starting from `802`; coverage MUST exceed `84%` stmts / `72%` branches / `84%` funcs / `85%` lines)
   - `npm run package` (MUST output `[VERIFY OK]` for both Chrome and Firefox ZIPs)
3. **Non-Negotiable Engineering Guardrails**:
   - **100% English**: Every identifier, comment, UI label, `_locales/{en,ja}` string, log, and doc edit MUST be in English.
   - **Rule 12**: NEVER touch or modify `MAX_LINES_PER_BATCH` (`50`) in `src/background/translator.js`.
   - **Zero-Build-Step Manifest V3**:
     - Every ES module imported by `src/content/*` MUST be added to `manifest.json` → `web_accessible_resources[0].resources`.
     - Every stylesheet injected into YouTube (`src/shared/ui-tokens.css`, `src/content/overlay.css`) MUST be listed in `manifest.json` → `content_scripts[1].css` (never use CSS `@import` in content scripts).
   - **Trusted Types & Light DOM**:
     - Never assign raw strings to `.innerHTML` inside `src/content/*` — use `document.createElement`, `document.createElementNS('http://www.w3.org/2000/svg', ...)`, and `.textContent`.
     - Keep `#yousub-overlay` and `#yousub-mobile-fab-root` in Light DOM (do NOT wrap in Shadow DOM, which breaks `document.getElementById` across existing Jest suites and fullscreen reparenting).
   - **Release Safety**: Keep version at `0.2.7` unless asked; do **NOT** run `git push` or `npm run publish:*`.

---

## Milestone 10 Backlog — Phased 1-Shot Execution Plan (`Phases 92–99`)

### Phase 92 — Per-Video `PlaybackResumeStore` Refactor & Zombie Context Guard

- [x] **Storage Constants (`src/shared/constants.js`)**:
  - Add `RESUME_VIDEO_KEY_PREFIX = 'yousub_resume_v_'` and `RESUME_INDEX_KEY = 'yousub_resume_index'`. Keep `RESUME_STORAGE_KEY = 'yousub_playback_resume_v1'` exported solely for one-time migration detection.
- [x] **Per-Video Key Architecture (`src/shared/playback-resume-store.js`)**:
  - Replace monolithic full-map rewrites (which previously serialized 500–3,000 videos every 3s during playback) with individual per-video keys `yousub_resume_v_<videoId>` (~350–500 bytes per write).
  - Maintain a compact metadata index key `yousub_resume_index` (`{ v: 2, entries: { [videoId]: { u, d, l, f, b, t, c } } }` storing `updatedAt`, `durationSec`, `lastTimeSec`, `furthestTimeSec`, `bookmarkCount`, `title`, `channelName`).
  - **Write-Amplification Elimination**: On routine 3s `timeupdate` calls (`updateProgress` with `forceSyncFlush: false`), write **only** `{ [`yousub_resume_v_${videoId}`]: updatedRecord }` when the video is already in `yousub_resume_index` and its bookmark count/metadata did not change. Update `yousub_resume_index` (and run separate `historyLimit` vs. `bookmarkedLimit` LRU pruning via `storage.local.remove(evictedVideoKeys)`) **only** on first entry, metadata/bookmark mutation, `forceSyncFlush: true` (`pause`, `seeked`, `visibilitychange`, `pagehide`), or clear/delete actions.
  - **Lossless One-Time Migration**: Implement serialized `ensureMigrated()` inside `PlaybackResumeStore` that checks `yousub_playback_resume_v1` once per context; if present, writes all `yousub_resume_v_<id>` keys + `yousub_resume_index` (merging cleanly if any v2 keys already exist) and then removes `yousub_playback_resume_v1`.
  - Keep `yousub_resume_sync_v1` (`storage.sync` top-40 compact LRU mirror) and **100% of existing exported functions/signatures** (`getSettings`, `saveSettings`, `getVideoRecord`, `updateProgress`, `addBookmark`, `updateBookmarkLabel`, `removeBookmark`, `listRecentVideos`, `listBookmarkedVideos`, `clearHistoryRecords`, `clearAllBookmarks`, `clearAllRecords`, `clearVideoRecord`, `resolvePreferredSpeed`, `buildResumeTimelineModel`, `populateResumeTimelineDom`) intact.
- [x] **Extension Context Invalidation Guard (`src/content/playback-resume.js` & `src/shared/playback-resume-store.js`)**:
  - Detect invalidated extension context (`Error` matching `/Extension context invalidated/i` or dead runtime after extension reload in real browser contexts while keeping Jest `chrome` mocks working). When invalidated, silently invoke `PlaybackResume.onLeave()` to detach `timeupdate` / `visibilitychange` / `pagehide` listeners and suppress repeating `WARN` console logs.
- [x] **Scoped `storage.onChanged` Listeners (`popup-resume-view.js`, `mobile-drawer.js`, `tab-bookmarks.js`)**:
  - Listen to `RESUME_INDEX_KEY`, `RESUME_SYNC_KEY`, `RESUME_SETTINGS_KEY`, and `${RESUME_VIDEO_KEY_PREFIX}${activeVideoId}` (`tab-bookmarks.js` watches `RESUME_INDEX_KEY` and any `yousub_resume_v_*` change whose bookmark state changed) so unrelated background tabs ticking every 3s do not trigger unnecessary UI refreshes.
- [x] **Phase 92 Tests & Gate**:
  - Expand `tests/unit/playback-resume-store.test.js` & `tests/unit/playback-resume.test.js` to verify: (1) 1-time migration from `yousub_playback_resume_v1` with zero lost records/bookmarks, (2) 3s `updateProgress` writes only `yousub_resume_v_<id>` without rewriting `yousub_resume_index`, (3) split history/bookmark LRU eviction removes stale `yousub_resume_v_<id>` keys, (4) cross-tab concurrent `updateProgress` calls on two different `videoId`s never overwrite each other, and (5) context invalidation detaches video listeners cleanly. Run Gate (`lint`, `format:check`, `test:log`, `package`).

---

### Phase 93 — Subtitle Domino-Shift & Alignment Hardening (Option 3: Hybrid `{"n", "a", "t"}` Source-Anchor Lock + Heuristic Fallback)

- [x] **Setting Constant & Plumbing (`constants.js`, `service-worker.js`, `translator.js`)**:
  - Add `SOURCE_ANCHOR_LOCK_KEY = 'yousub_source_anchor_lock'` (default `true`) and pass `sourceAnchorLock: settings[SOURCE_ANCHOR_LOCK_KEY] !== false` into `Translator.translate(...)`.
- [x] **Part 1 — JSON Mini Source-Anchor Lock (`translator-prompts.js`, `providers.js`)**:
  - Implement `extractSourceAnchor(text)` and `normalizeAnchorText(text)`:
    - For strings containing CJK / Kana / Hangul / Thai characters: take the first `4–6` non-whitespace, non-punctuation characters.
    - For space-delimited scripts (English, European, Vietnamese, Cyrillic, etc.): take the first `2–3` words (capped at `24` chars).
  - When `supportsJsonMode` is enabled and `sourceAnchorLock !== false`, format JSON prompt input items as `{"n": i, "a": anchor, "s": segmentText}` and instruct the LLM to output `{"lines": [{"n": i, "a": anchor, "t": translatedText}]}` where `"a"` MUST echo input `"n"`'s `"a"` verbatim before translating `"t"`. Update Gemini's structured `responseSchema` in `src/background/providers.js` to include `"a"` (`STRING`) alongside `"n"` (`INTEGER`) and `"t"` (`STRING`), while keeping `parseJsonResponse()` backward-compatible if a provider omits `"a"`.
  - Implement deterministic `realignBySourceAnchors(items, segments, { maxShift = 3 })`:
    - Check each item's normalized `"a"` against `segments[idx].a`. If mismatched at `delta = 0` but uniquely matches `segments[idx + delta]` within `delta ∈ [-3..+3]`, deterministically assign `item.t` into true slot `idx + delta` with **zero API calls**, increment `anchorRealignments`, and collect any unoccupied/merged slots into `missingIndices` for targeted 1–2 line retranslation.
- [x] **Part 2 — Zero-Token `MergeFixer` Heuristic Fallback (`merge-fixer.js`, `translator-failover.js`, `translator-quality.js`)**:
  - Add sliding-window length cross-correlation (`detectLengthCorrelationShift` across `shift ∈ [-3..+3]`, window `>= 5` lines) and guarded JSON-mode tail-anomaly scanning when source anchors were absent/unmatched, catching domino shifts even when on-device `RoughTranslator` is unavailable.
  - Remove the `if (CJK_REGEX.test(text)) return [];` blind spot in `extractPreservedTokens()`: extract ASCII/full-width digits (`0-9`, `０-９`), percentages, years, embedded Latin acronyms (`>= 2` uppercase chars), and sentence-ending question/exclamation marks (`?`, `？`, `!`, `！`) for CJK & Latin cascade scoring.
  - Expand `detectCascadeShifts()` retranslation output from 2 neighbor lines `[k, k + dir]` to the full contiguous shifted span `[k .. convergence]` (bounded to `<= 12` lines per span) so mid-batch domino tails are fully repaired.
  - In `tryKeyForBatch()` (`src/background/translator-failover.js`), surface `missingIndices` from `parseJsonResponse()` whenever `validCount < segments.length` and feed them into `retranslateShiftedLines()` (`translator-quality.js`) so omitted JSON slots never silently fall back to untranslated short (`<= 4` words) or CJK source lines.
- [x] **Part 3 — Telemetry & Inspector Metrics (`translator.js`, `pipeline-telemetry.js`)**:
  - Add `anchorRealignments` to `PipelineTelemetry` `verification` snapshot and wire `verificationTotals.{anchorRealignments, cascadeShifts, retranslatedLines}` into `result.stats.verification`, `PipelineTelemetry.update(...)`, and `saveDebugBatch()`.
- [x] **Phase 93 Tests & Gate**:
  - Add unit tests in `merge-fixer.test.js`, `translator-helpers.test.js`, `translator-advanced.test.js`, and `providers.test.js` covering: (1) `{"n", "a", "t"}` prompt & Gemini schema generation, (2) deterministic `-1` / `+2` domino realignment via `"a"` anchors with zero extra API calls + exact missing-slot reporting, (3) CJK preserved-token cascade detection, (4) full-span `[k..convergence]` retranslation, and (5) `missingIndices` recovery on partial JSON batches. Run Gate.

---

### Phase 94 — 3-Mode Translation Source Selector & YouTube Shorts Control Engine

- [x] **Constants & Feature Toggles (`constants.js`, `feature-toggles.js`)**:
  - Add `TRANSLATION_SOURCE_MODE_KEY = 'yousub_source_mode'` (`'auto'` | `'transcript_only'`, default `'auto'`), `HIDE_SHORTS_KEY = 'yousub_hide_shorts'` (`false` default), and `SHORTS_QUALITY_KEY = 'yousub_shorts_quality'` (`'auto'` default; levels `'auto'`, `'hd2160'`, `'hd1440'`, `'hd1080'`, `'hd720'`, `'large'`, `'medium'`, `'small'`).
  - Add `popupSourceSelector: true` and `shortsControls: true` to `DEFAULT_FEATURE_TOGGLES` and `ESSENTIAL_FEATURE_PRESET` in `src/shared/feature-toggles.js`.
- [x] **3-Mode Translation Source Selector Pipeline (`src/content/main.js`)**:
  - Support 3 modes (Option B):
    1. `auto` (`Auto (Transcript → AI)` — default, persisted in `TRANSLATION_SOURCE_MODE_KEY`): tries `DOM/Innertube` → `timedtext` → `Gemini AI video URL`.
    2. `transcript_only` (`Transcript only` — persisted in `TRANSLATION_SOURCE_MODE_KEY`): tries `DOM/Innertube` → `timedtext` ONLY; never calls Gemini video fallback; shows clear status toast with `.srt`/`.vtt` import when captions are absent.
    3. `ai_video` (`AI Audio/Video (Gemini — this video)` — **ephemeral per-video override**, auto-resets to persisted `auto`/`transcript_only` when `videoId` changes or `onLeave` fires to prevent accidental Gemini quota burn!): skips YouTube captions and runs `_gen_` cache check → `startGeminiVideoFallback` directly; if no enabled Google Gemini key exists, blocks immediately with actionable status message `"Requires an active Google Gemini API key"`.
  - Expose `sourceMode` & `hasGeminiKey` in `YOUSUB_GET_STATE` and handle `sourceMode` in `YOUSUB_TOGGLE_TRANSLATION` + `YOUSUB_SET_SOURCE_MODE` (re-running pipeline immediately if translation is already active and the user switches source mode!).
- [x] **Hide YouTube Shorts & Shorts Quality Engine (`src/content/shorts-controller.js`, `main-world-resume.js`, `overlay.css`, `manifest.json`)**:
  - Create `src/content/shorts-controller.js`, register it in `manifest.json` → `web_accessible_resources[0].resources`, and initialize it globally in `src/content/main.js` across **all** `*://*.youtube.com/*` routes.
  - **Hide YouTube Shorts (`Option A — Hide-Only UI Filter`)**:
    - Sync `html.yousub-hide-shorts` live from `HIDE_SHORTS_KEY` (`storage.local` + `storage.onChanged`, zero page reload).
    - Set `html[data-yousub-shorts-direct="true"]` only when `location.pathname.startsWith('/shorts/')` so direct external `/shorts/<id>` URLs still render their active player normally (Option A), while CSS in `overlay.css` hides Shorts shelves (`ytd-rich-shelf-renderer[is-shorts]`, `ytd-reel-shelf-renderer`, `ytm-reel-shelf-renderer`, `grid-shelf-view-model:has(a[href^="/shorts/"])`), Shorts nav entries (Desktop sidebar `ytd-guide-entry-renderer`, mini-guide `ytd-mini-guide-entry-renderer`, Mobile bottom pivot `ytm-pivot-bar-item-renderer:has(.pivot-shorts)`, Channel `Shorts` tab), and Shorts cards (`:has(a[href^="/shorts/"])`, `ytm-shorts-lockup-view-model`) across Home, Search, Subscriptions, Channels, and Watch recommendations on both `www.youtube.com` and `m.youtube.com`.
  - **YouTube Shorts Video Quality Switcher (`Desktop + Mobile Best-Effort`)**:
    - Extend `src/content/main-world-resume.js` (`world: "MAIN"`) with `YOUSUB_SHORTS_APPLY_QUALITY` `window.postMessage` handler: locates `#shorts-player` or active reel `.html5-video-player`, inspects `getAvailableQualityLevels?.()`, selects best available quality `<= requestedQuality` (or `'auto'`), invokes `setPlaybackQualityRange?.(q, q)` + `setPlaybackQuality?.(q)`, and returns `{ appliedQuality, availableLevels, supported }`.
    - Automatically re-apply saved `SHORTS_QUALITY_KEY` on `/shorts/<id>` entry and reel swipe (`PageDetector` video change), handle `YOUSUB_SHORTS_SET_QUALITY` / `YOUSUB_SHORTS_GET_STATE` tab messages, and provide `getWatchFallbackUrl(videoId, currentTimeSec)` (`${location.origin}/watch?v=${videoId}`) for 1-tap standard-player fallback on Mobile Web.
- [x] **Phase 94 Tests & Gate**:
  - Create `tests/unit/shorts-controller.test.js` and expand `main-world-resume.test.js`, `main.test.js`, and `feature-toggles.test.js` covering all 3 source modes, auto-reset of `ai_video` on navigation, `html.yousub-hide-shorts` + direct `/shorts/` bypass, and `MAIN`-world quality level clamping/fallback. Run Gate.

---

### Phase 95 — Unified Studio Design System (`ui-tokens.css`), SVG Icons, Dark-Reader Shield & 2s Reorder Engine

- [x] **Studio Neutral Design System (`src/shared/ui-tokens.css` + `manifest.json`)**:
  - Register `src/shared/ui-tokens.css` in `manifest.json` → `content_scripts[1].css` (before `src/content/overlay.css`).
  - Define `--ys-*` scoped CSS variables on `:root, [data-ys-theme], #yousub-overlay, #yousub-mobile-fab-root` (never define unprefixed `--bg-*` or `--border` on YouTube's `:root`):
    - **Dark Theme (`default` / `[data-ys-theme="dark"]`)**: Neutral obsidian/zinc matching YouTube Dark Mode (`#0f0f11` base, `#18181b` card surface, `#222226` input/elevated, `#2c2c32` hover, `rgba(255,255,255,0.08)` subtle border, `#f4f4f5` primary text, `#a1a1aa` secondary text, `#ef4444` crisp YouSub Coral-Red accent, `#22c55e` success, `#f59e0b` warning, `#38bdf8` info).
    - **Light Theme (`[data-ys-theme="light"]`, and `[data-ys-theme="system"]` when `@media (prefers-color-scheme: light)`)**: Crisp neutral daylight surfaces (`#f4f4f6` base, `#ffffff` card surface, `#f1f1f4` input/elevated, `#e4e4e8` hover, `rgba(24,24,27,0.1)` border, `#18181b` primary text, `#52525b` secondary text, `#dc2626` accent).
  - Build clean, shared component classes (`.ys-switch`, `.ys-btn`, `.ys-btn-primary`, `.ys-btn-ghost`, `.ys-icon-btn`, `.ys-select`, `.ys-input`, `.ys-card`, `.ys-badge`, `.ys-hold-progress`) with **zero gradients**, **zero `-webkit-background-clip: text`**, `tabular-nums`, and WCAG AA contrast (`>= 4.5:1`).
- [x] **Trusted-Types-Safe Vector Icon Helper (`src/shared/ui-icons.js` + `manifest.json` WAR)**:
  - Implement `createIcon(name, { size = 16, className = '' })` using `document.createElementNS('http://www.w3.org/2000/svg', ...)` (zero `.innerHTML`) with crisp `1.5px` stroke icons replacing all UI emojis across Popup, Drawer, Options, and Inspector.
- [x] **Dark Reader & Host-Theme Resilience Shield (`src/content/dark-reader-shield.js` + `manifest.json` WAR)**:
  - Observe `document.documentElement` attributes (`data-darkreader-mode`, `data-darkreader-scheme`, `dark`).
  - **Filter / Filter+ Mode**: Detect `data-darkreader-mode="filter"` / `"filter+"` (or `invert(` on `html` computed `filter`), verify no intermediate ancestor between `<html>` and the target root already applies `invert(`, and toggle `.yousub-dr-counter-invert` (`filter: invert(1) hue-rotate(180deg) !important;`) on `#yousub-overlay` and `#yousub-mobile-fab-root` so white subtitles and dark drawer cards never invert to black-on-dark or blinding white.
  - **Dynamic Mode**: Observe and strip `data-darkreader-inline-*` attributes injected onto YouSub roots/children and keep solid high-contrast `--ys-*` backgrounds/borders legible.
  - **Host Theme Resolution**: Resolve effective in-page Drawer theme (`'dark'` vs `'light'`) when `uiTheme === 'system'` based on YouTube's `html[dark]` attribute and active Dark Reader state.
- [x] **2-Second Press-and-Hold Section Reorder & Collapse Engine (`src/shared/section-reorder.js` + `constants.js` + `manifest.json` WAR)**:
  - Add constants `PANEL_ORDER_POPUP_KEY = 'yousub_panel_order_popup'`, `PANEL_ORDER_DRAWER_KEY = 'yousub_panel_order_drawer'`, `PANEL_COLLAPSED_KEY = 'yousub_panel_collapsed'`.
  - Implement `initSectionReorder(containerEl, { surfaceId, storageKey, defaultOrder, onOrderChange })`:
    - **2,000ms Long-Press**: `pointerdown` on section card background/header (ignoring `button, select, input, textarea, a, label, [data-no-drag]`) arms a `2000ms` timer and displays a subtle `.ys-hold-progress` indicator after `180ms`. Moving `> 8px` or releasing before `2000ms` cancels cleanly so touch/wheel scrolling is effortless.
    - **Drag & Drop**: At `2000ms`, elevates the card (`.ys-section-dragging`), captures pointer, vibrates gently on mobile (`navigator.vibrate?.(15)`), renders `.ys-section-placeholder`, swaps slots smoothly with container edge auto-scrolling, and saves the new `sectionId[]` order on `pointerup`.
    - **Keyboard & Collapse Support**: `Alt+ArrowUp` / `Alt+ArrowDown` on section header reorders via keyboard; clicking collapse chevron toggles section body and persists state in `PANEL_COLLAPSED_KEY`; `resetSectionOrder()` restores `defaultOrder`.
- [x] **Phase 95 Tests & Gate**:
  - Add `tests/unit/section-reorder.test.js`, `tests/unit/dark-reader-shield.test.js`, and `tests/unit/ui-icons.test.js` testing exact `2000ms` timer activation, `< 2000ms` scroll-move cancellation, keyboard `Alt+ArrowUp/Down`, persistence/reset, and Dark Reader `filter`/`dynamic` shields. Run Gate.

---

### Phase 96 — Desktop Popup Complete UI/UX Overhaul (`src/popup/*`)

- [x] **Popup Architecture & Studio Visual Redesign (`popup.html`, `popup.css`, `popup.js`, `popup-resume-view.js`, `pipeline-flow-view.js`)**:
  - Load `../shared/ui-tokens.css` and apply `data-ys-theme` (`dark` | `light` | `system`) from `yousub_appearance.uiTheme` (live synced via `storage.onChanged`).
  - **Preserve ALL existing DOM IDs** listed in `ROADMAP.md` Guardrail #6 so existing integration logic and unit suites remain 100% compatible.
  - **Compact Sticky Header (`44px`)**: Logo + `YouSub` title + compact 1-line `#health-status` / `#health-text` status pill (clean green dot + concise provider readiness when healthy; full warning + `#popup-setup-wizard-btn` only when unconfigured/broken) + icon buttons `#popup-reset-order-btn` (reset layout order) & `#open-settings-btn` (SVG gear).
  - **6 Modular, Collapsible, 2s-Reorderable Section Cards (`section-reorder.js`)**:
    1. `translation` (**Subtitles** — open by default): Crisp primary toggle button `#get-sub-btn` + `#loading` status + properly aligned `Dual Subtitles` row (label left, `.ys-switch` `#dual-mode-toggle` right) + labeled 2-column control grid for `Language` (`#lang-selector`), `Source` (`#source-mode-selector`: `Auto`, `Transcript only`, `AI Audio/Video — this video` with Gemini key availability check), and `Style` (`#style-selector`).
    2. `shorts` (**YouTube Shorts** — governed by `shortsControls` feature toggle): `Hide All Shorts` `.ys-switch` (`#popup-hide-shorts-toggle`), `Shorts Quality` `<select id="popup-shorts-quality">`, and contextual `#popup-shorts-open-watch-btn` (`"Open as standard video"`) when active tab is `/shorts/`.
    3. `resume` (`#resume-section` — **Playback & Timeline**): Clean header (`#resume-auto-toggle` `.ys-switch` + `#resume-add-bookmark-btn`), `#resume-active-panel` (`#resume-bookmark-note`, `#resume-speed-badge`, refined `#resume-timeline-wrap`, and `#resume-bookmarks-list` with SVG edit/delete buttons).
    4. `tools` (**Listening Tools** — collapsed by default when inactive; shows live countdown / `A–B` badge in header when active): Segmented 1-tap `#resume-sleep-wrap` and `#resume-ab-wrap`.
    5. `recent` (**Recent Audio / Videos** — collapsed by default with `#resume-recent-count` badge): `#resume-recent-toggle` & `#resume-recent-list`.
    6. `diagnostics` (**Pipeline & Diagnostics** — **Progressive Disclosure**): Sleek 1-line live status summary bar (`Idle` / `Translating 142/310 cues · Gemini 2.5 Flash` / `Loaded from cache`) that expands on click to show `#pipeline-visualizer`, `#execution-stats`, `#popup-usage-savings`, `#clear-page-cache-btn`, and `#open-debug-btn`.
- [x] **Phase 96 Tests & Gate**:
  - Update and expand `tests/unit/popup-ui.test.js` & `tests/unit/popup-resume.test.js` to test Source Mode switching, Shorts quality/hide toggles, theme sync, progressive diagnostics disclosure, and 2s section reorder. Run Gate.

---

### Phase 97 — Mobile In-Page Drawer, Floating Pill & Video Overlay/Toast Overhaul (`src/content/*`)

- [x] **Eliminate the 3-Second Full-DOM Rebuild Bug (`src/content/mobile-drawer.js`)**:
  - Refactor `mobile-drawer.js` to mount its section card DOM once per `open()` (`mountDrawerStructure()`) and apply targeted in-place DOM updates (`syncSubtitleSection()`, `syncShortsSection()`, `syncResumeSection()`, `syncToolsSection()`, `syncRecentsSection()`). Never call `drawerEl.replaceChildren()` during `storage.onChanged` updates while open — preserving scroll position, `#ys-drawer-bookmark-note` input focus, `#ys-drawer-pos-slider` drags, and active 2s section drags.
- [x] **Mobile Drawer Product Redesign & New Controls (`mobile-drawer.js`, `overlay.css`)**:
  - Preserve all existing `#ys-drawer-*` IDs (`ROADMAP.md` Guardrail #6) while upgrading visuals to `--ys-*` tokens, crisp SVG icons (`ui-icons.js`), and real `.ys-switch` toggles.
  - Integrate `section-reorder.js` (`PANEL_ORDER_DRAWER_KEY`) across Drawer cards (`Subtitles`, `YouTube Shorts`, `Playback Resume`, `Listening Tools`, `Recent Videos`) with 2s press-and-hold drag & drop, collapsible card headers, and a `Reset Order` icon button (`#ys-drawer-reset-order-btn`).
  - Add **3-Mode Source Selector** (`#ys-drawer-source-select`) inside `#ys-drawer-subs`.
  - Add **YouTube Shorts Card** (`#ys-drawer-shorts`, governed by `shortsControls` feature toggle) inside the Drawer opened by the floating `YS` button:
    - `Hide All Shorts` live switch (`#ys-drawer-hide-shorts-toggle`)
    - `Shorts Quality` selector (`#ys-drawer-shorts-quality-select`)
    - 1-tap `"Open as standard video (/watch)"` fallback button (`#ys-drawer-shorts-open-watch-btn`, shown on `/shorts/` URLs).
- [x] **Dark Reader Protection & Overlay/Toast Polish (`overlay.js`, `overlay.css`)**:
  - Register `#yousub-overlay` and `#yousub-mobile-fab-root` with `DarkReaderShield` (`src/content/dark-reader-shield.js`) and detach cleanly on `destroy()` / `teardownDom()`.
  - Apply user subtitle color via `--yousub-font-color` CSS custom property (`#yousub-text-translated { color: var(--yousub-font-color, #ffffff) !important; }`) instead of `translatedElement.style.color` so Dark Reader Dynamic never mutates subtitle text color.
  - Refine `#yousub-mobile-fab`, `#yousub-stage-pill`, and `.yousub-status-msg` toasts onto neutral Studio cinema glass tokens.
- [x] **Phase 97 Tests & Gate**:
  - Expand `tests/unit/mobile-drawer.test.js` & `tests/unit/overlay.test.js` verifying: (1) storage updates while Drawer is open preserve `#ys-drawer-bookmark-note` focus/value (no DOM wipe), (2) Source Mode + Shorts Quality + Hide Shorts + `/watch` fallback inside Drawer, (3) 2s section reorder inside Drawer, and (4) `--yousub-font-color` + Dark Reader shield wiring. Run Gate.

---

### Phase 98 — Options Left-Sidebar Redesign, PNG Preview Retirement, Inspector Polish & EN/JA i18n Parity

- [x] **Left-Sidebar Architecture & 7 Focused ARIA Tabs (`options.html`, `options.css`, `options.js`)**:
  - Link `../shared/ui-tokens.css` and wire `uiTheme` (`dark` | `light` | `system`, default `'dark'`).
  - Convert `options.html` to a responsive Left-Sidebar layout (`240px` sticky sidebar with brand header, `#version-badge`, SVG-icon `.tab-list[role="tablist"]` supporting `ArrowUp`/`ArrowDown`/`ArrowLeft`/`ArrowRight`, `#save-status`, and `#reset-btn`; horizontal scrollable tab bar below `768px`).
  - Split the overloaded `Translation` tab cleanly into **7 tabs**:
    1. `tab-translation` (**Translation & Glossary** — default active): `#target-lang`, Default Source Mode (`#default-source-mode`), `#activation-mode`, `#skip-music-videos`, `#streaming-mode`, `#gemini-video-fallback`, `#source-anchor-lock` (default `checked`), and `#translation-style-card`.
    2. `tab-keys` (**API Keys & Quota**): `#onboarding-wizard-card`, `#api-config-card` (`#api-keys-list` modernized compact key cards up to 11 keys, Failover & 24h Rotation switches), `#usage-stats-section`, and `#clear-cache-btn`.
    3. `tab-features` (**Customize Panel**): **Delete all 13 stale `assets/previews/feat-*.png` files** and replace `<img>` boxes with a crisp 2-column vector-icon feature toggle grid (`data-feature-card`, `.feature-icon-svg`, `.feature-scope-badge`, including `popupSourceSelector` & `shortsControls`) + interactive Popup/Drawer Section Order manager & `Reset Panel Order` button.
    4. `tab-appearance` (**Appearance & Theme**): UI Theme selector (`#ui-theme`: `Dark` / `Light` / `Auto System`), Typography/Color/Opacity/Offset controls, and truthful `#subtitle-preview` (**remove `-webkit-background-clip: text` / `-webkit-text-fill-color: transparent`** so chosen font color renders accurately and survives Dark Reader).
    5. `tab-resume` (**Playback & Shorts**): Auto-Resume switches, **YouTube Shorts card** (`#options-hide-shorts` + `#options-shorts-quality`), Rewind/Min-Duration/Storage Quotas, and Danger Zone clear actions.
    6. `tab-bookmarks` (**Bookmarks**): Searchable bookmarked videos manager with SVG edit/delete/launch actions.
    7. `tab-about` (**Diagnostics & About**): `#about-version`, `Open Batch Inspector` button, `#export-logs-btn`, and issue link.
- [x] **Eliminate All Native Browser `alert()` / `confirm()` Calls**:
  - Replace `confirm(...)` in `src/options/options.js` (`#reset-btn`) and `src/debug/debug.js` (`#clear-debug-btn`) with accessible `showConfirmModal`.
  - Replace all `alert(...)` calls in `src/options/tab-translation.js` (`clear-cache-btn`) and `src/options/translation-row.js` (`reset-row-btn`, `connect-ollama-btn`, `fetch-ollama-models-btn`) with inline non-blocking status banners / `showSaveIndicator(msg)`.
- [x] **Batch Inspector (`src/debug/*`) & EN/JA `_locales` Full Sync**:
  - Restyle `src/debug/debug.html` & `src/debug/debug.css` onto `ui-tokens.css` (with Light/Dark theme support) and surface `anchorRealignments`, `cascadeShifts`, and `retranslatedLines` metrics in `debug.js`.
  - Add all new Milestone 10 locale keys to BOTH `_locales/en/messages.json` and `_locales/ja/messages.json` with **100% identical key sets** (never deleting existing keys tested by `tests/unit/i18n.test.js`).
- [x] **Phase 98 Known Test Updates & Gate**:
  - Update `tests/unit/options-a11y.test.js` (`tabs.length` & `panels.length` `6 → 7`), `tests/unit/options-ui.test.js` (`yousub_appearance` includes `uiTheme: 'dark'`; inline status assertions replace `window.alert`; inline `<svg>` feature icon assertions replace `expect(previewImgs.length).toBe(13)`), `tests/unit/debug-ui.test.js`, and `tests/unit/i18n.test.js`. Run Gate.

---

### Phase 99 — End-to-End Audit, Packaging Verification & Documentation Sync

- [x] **Final Codebase & Manifest Hygiene Audit**:
  - Verify zero `alert(` or `confirm(` calls remain in `src/`.
  - Verify `assets/previews/` directory and all 13 stale PNGs are completely removed with zero broken references.
  - Verify every module imported by `src/content/*` is present in `manifest.json` → `web_accessible_resources[0].resources` and `ui-tokens.css` is in `content_scripts[1].css`.
  - Verify `MAX_LINES_PER_BATCH` in `src/background/translator.js` remains untouched (`50`).
- [x] **Full Release-Grade Quality Gate**:
  - `npm run lint` → `0` errors, `0` warnings
  - `npm run format:check` → clean
  - `npm run test:log` → `0` failures, test count strictly `> 802` (**839/839** across **59** suites), coverage above `84/72/84/85` (`87.85%` / `72.15%` / `86.22%` / `90.68%`)
  - `npm run package` → Chrome & Firefox ZIPs both pass `[VERIFY OK]` (`77` files, `0.77 MB`)
- [x] **Canonical Documentation & Archive Sync (`CLAUDE.md` Rules 4, 7, 10)**:
  - Record **Decisions 26–29** in [`YOUSUB_DESIGN_DECISIONS.md`](YOUSUB_DESIGN_DECISIONS.md) (Per-Video Resume Store, Hybrid `{"n","a","t"}` Source-Anchor Lock, 3-Mode Source + Shorts Suite, Studio Neutral UI & Dark-Reader Shield).
  - Update [`YOUSUB_PROJECT_SPEC.md`](YOUSUB_PROJECT_SPEC.md) folder tree & module dependency graph (`v2.12`).
  - Finalize `## [Unreleased]` entries in [`CHANGELOG.md`](CHANGELOG.md) and archive completed Phases `92–99` from [`ROADMAP.md`](ROADMAP.md) into [`ROADMAP_DONE.md`](ROADMAP_DONE.md).

---

## Remaining Developer / Manual Post-Release Actions (Outside `/goal`)

- [ ] **Store Listing Visual Media Refresh (Optional, after Milestone 10 UI ships)**: Re-capture `assets/store/01–05-*.png` screenshots to showcase the new Studio UI before the next Chrome Web Store / Firefox AMO version bump.
- [ ] **Local Disk Hygiene**: Personal résumé `assets/icons/グエンバンフアン履歴書.docx` remains intentionally untouched on local disk (excluded from git and release ZIPs).

---

## Deferred (Trigger-Gated)

- **DEFERRED D8** — `LanguageDetector` source-language detection ([`DEFERRED.md`](DEFERRED.md)). Revisit only when on-device Chrome `Translator` models are observed resident as `'available'`.
