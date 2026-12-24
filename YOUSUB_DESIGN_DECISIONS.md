# YouSub — Design Decisions Record

> Technical decisions documented here to prevent AI assistants from re-proposing rejected approaches in future sessions.

---

### Decision 1 — Cascade Shift Detection: Multi-Signal Weighted Scoring

**Date**: 2026-05-07
**Status**: RESOLVED

**Problem**: LLMs (especially Llama 3.3 70B) produce cascade shift patterns where content from input[i] leaks into output[i+1]. These shifts have normal word counts per line, making the existing ratio-only detection (`MERGE_RATIO_HIGH = 2.0`) completely blind to them.

**Options considered**:
1. **Lower the ratio threshold** — Pros: simple. Cons: massive false positive rate on verbose translations.
2. **Rough-translation-only verification** — Pros: reuses existing infrastructure. Cons: requires API calls (rate-limited), fails when Google Translate is down.
3. **Offline multi-signal scoring** — Pros: zero API calls, works without rough translation, catches patterns invisible to ratio analysis. Cons: more complex, needs threshold tuning.

**Resolution**: Option 3 chosen. Three weighted signals combined:
- Token-anchor matching (weight 0.4): preserved tokens (numbers, all-caps acronyms) from input[i] must appear in output[i], not neighbors
- Sentence boundary alignment (weight 0.3): terminal punctuation (.?!) must match between input/output
- Per-line length ratio consistency (weight 0.3): outliers vs batch median

Two-signal minimum guardrail: at least 2 of 3 signals must fire to prevent false positives from a single noisy signal. Combined score threshold: 0.6.

**References**: `src/background/merge-fixer.js` — `detectCascadeShifts()`, `_computeLineCascadeScore()`

---

### Decision 2 — Secondary Merge Threshold (MERGE_RATIO_MEDIUM)

**Date**: 2026-05-07
**Status**: RESOLVED

**Problem**: `MERGE_RATIO_HIGH = 2.0` misses small merges where only 2-5 words are absorbed from an adjacent line, producing ratios of 1.3-1.5.

**Options considered**:
1. **Lower MERGE_RATIO_HIGH to 1.5** — Pros: catches small merges. Cons: false positives on naturally verbose translations.
2. **Add secondary threshold with cascade confirmation** — Pros: catches small merges only when offline signals confirm the anomaly. Cons: slightly more complex detection loop.

**Resolution**: Option 2 chosen. Added `MERGE_RATIO_MEDIUM = 1.5`. When ratio is between 1.5 and 2.0, cascade signals are computed for that line. Only if cascade score >= threshold AND two-signal minimum is met, the line is treated as a merge candidate. This avoids false positives on verbose translations while catching genuine small merges.

**References**: `src/background/merge-fixer.js` — `detectMerges()`

---

### Decision 3 — 3-Tier RoughTranslator Architecture

**Date**: 2026-05-07
**Status**: REVISED by [Decision 15](#decision-15--remove-google-translate-fallback-from-roughtranslator-privacy) (2026-06-30) — Tier 2 (Google Translate) removed for privacy; `RoughTranslator` is now on-device only (Tier 1) + return-null (Tier 3).

**Problem**: `RoughTranslator` only used Google Translate scraping via undocumented API endpoint (`translate.googleapis.com`). This is rate-limited, unreliable, and may break without notice.

**Options considered**:
1. **Keep Google-only, add retry/backoff** — Pros: minimal change. Cons: still single point of failure.
2. **Replace Google with Chrome Translator API only** — Pros: on-device, unlimited. Cons: Chrome 138+ only, may not be available in Service Worker.
3. **3-tier fallback chain** — Pros: best availability, graceful degradation. Cons: more code, feature detection complexity.

**Resolution**: Option 3 chosen. Tier 1: Chrome Translator API (on-device, `self.translation.createTranslator` or `self.ai.translator.create`, 3s timeout). Tier 2: Google Translate scraping (existing, 5s timeout). Tier 3: return null (rely on offline cascade signals or proportional split). Availability cached per language pair. Translator instances cached and reused. Public API (`translate`, `translateBatch`) unchanged — zero caller modifications needed.

**Key constraint**: Rough translation is NOT for user display. It exists solely for merge/shift detection word-count comparison. Translation quality is irrelevant.

**References**: `src/background/rough-translator.js`

---

### Decision 4 — Tail Detection Gap Tolerance

**Date**: 2026-05-07
**Status**: RESOLVED

**Problem**: `detectTailAnomalies()` broke immediately on the first non-anomalous line when scanning backward. If a normal line was sandwiched between two anomalous lines at the tail, the anomaly before the gap was never detected.

**Options considered**:
1. **Pre-scan all lines, then find longest anomalous suffix** — Pros: optimal detection. Cons: O(n) pre-computation, more complex.
2. **Allow small gaps in backward scan** — Pros: simple gap counter, handles sandwiched anomalies. Cons: may include a few non-anomalous lines in the tail count.

**Resolution**: Option 2 chosen. Added `TAIL_MAX_GAPS = 2` — up to 2 consecutive non-anomalous lines are bridged. When an anomalous line is found after gaps, the gap lines are included in the tail count. Also added bidirectional overlap check (both `outputLines[i-1]` and `outputLines[i+1]`).

**References**: `src/background/merge-fixer.js` — `detectTailAnomalies()`

---

### Decision 5 — Log Persistence: `storage.session` + ERROR-only `storage.local`

**Date**: 2026-05-07
**Status**: RESOLVED

**Problem**: Log persistence via `storage.local` was disabled in Phase 47-48 because the per-entry read-modify-write cycle caused I/O deadlocks during active translation. This broke the Export Debug Logs feature and `Logger.tail()`.

**Options considered**:
1. **`chrome.storage.session` + ERROR-only `storage.local`** — Pros: session storage is memory-backed (no disk I/O contention), errors survive browser close, batched/debounced writes (5s). Cons: non-error logs lost on browser close.
2. **Fully in-memory buffer, export on demand** — Pros: zero I/O. Cons: logs lost on service worker restart, export unreliable.
3. **Batched debounced writes to `storage.local`** — Pros: full persistence. Cons: re-introduces the I/O pattern that caused the Phase 47-48 deadlocks, requires translation-active flag coordination.

**Resolution**: Option 1 chosen. In-memory ring buffer (10,000 entries) flushed to `storage.session` every 5s (debounced). ERROR entries additionally written to `storage.local` (max 200). Fallback chain for reading: session → error local → in-memory. Firefox 128+ supports `browser.storage.session` (manifest requires 128.0).

**References**: `src/shared/logger.js`

---

### Decision 6 — YouTube Innertube API Fallback for Shorts Caption Tracks

**Date**: 2026-05-07
**Status**: RESOLVED

**Problem**: YouTube Shorts subtitle extraction fails because (1) many Shorts lack a "Show transcript" button (DOM scraping fails), and (2) the 3 existing metadata sources (`movie_player.getPlayerResponse()`, `window.ytInitialPlayerResponse`, `reel.data.playerResponse`) frequently return no caption tracks or tracks with empty `baseUrl` — especially for swiped-to Shorts.

**Options considered**:
1. **Enhanced DOM metadata extraction** — Pros: no new API calls. Cons: fragile, depends on YouTube's DOM structure which changes frequently.
2. **Network request interception** — Pros: gets exact data YouTube uses. Cons: complex timing issues, may miss already-loaded data.
3. **YouTube Innertube API direct call** — Pros: reliable, works for all video types, same-origin (no CORS), returns fresh URLs with valid auth. Cons: uses undocumented API (may change).

**Resolution**: Option 3 chosen. Added `fetchTracksViaInnertube(videoId)` in `main-world-extractor.js`. Calls `POST /youtubei/v1/player` via XHR (not fetch, to avoid YouTube's Service Worker interception). Only fires when no usable tracks (with non-empty `baseUrl`) exist from existing metadata sources. Always resolves (never rejects). 8s XHR timeout + 12s safety timeout. Uses `window.ytcfg` for dynamic API key and client version.

**Key constraint**: Trigger condition checks `tracks.some(t => t.baseUrl)` — not just `tracks.length`. This catches the case where metadata returns tracks with empty `baseUrl` (common on Shorts).

**References**: `src/content/main-world-extractor.js` — `fetchTracksViaInnertube()`

---

### Decision 7 — Foreign Script Detection: Detect-then-Retranslate vs Strip-only

**Date**: 2026-05-07
**Status**: RESOLVED

**Problem**: LLMs (especially Groq/Llama) inject CJK characters into Vietnamese translations. The existing `sanitizeForeignScript()` stripped foreign characters destructively, leaving broken/incomplete text.

**Options considered**:
1. **Strip-only (existing)** — Pros: Simple, no API calls. Cons: Destroys content, "lệnh封锁" becomes "lệnh" (loses meaning)
2. **Detect + re-translate + strip safety net (chosen)** — Pros: Attempts clean re-translation first, falls back to strip. Cons: Extra API call per contaminated batch
3. **Detection in merge-fixer.js** — Pros: All detection in one file. Cons: MergeFixer has 3 return paths requiring detection at each; adds complexity to an already 560-line file; foreign script is content quality issue, not structural

**Resolution**: Option 2, implemented in `translator.js` (not `merge-fixer.js`). Detection runs after MergeFixer completes, uses existing `retranslateShiftedLines()` infrastructure. `sanitizeForeignScript()` remains as final safety net.

**Additional decision**: Greek script (Ͱ-Ͽ) intentionally excluded from detection regex to avoid false positives on math/science content (α, β, γ, π commonly appear in educational subtitles). Can be added if Greek contamination is observed in production.

**References**: `src/background/translator.js` — `detectForeignScriptLines()`, `sanitizeForeignScript()`

---

### Decision 8 — Subtitle Overlay Resize/Move: Dual CSS Positioning Modes

**Date**: 2026-05-12
**Status**: RESOLVED

**Problem**: The subtitle overlay is fixed-position (centered horizontally, pinned to bottom). Users cannot reposition or resize it for different video layouts and screen setups.

**Options considered**:
1. **CSS-only approach with custom properties** — Pros: simple. Cons: cannot support arbitrary positioning, only bottom offset adjustable.
2. **Single positioning mode with offset variables** — Pros: avoids mode switching. Cons: `transform: translateX(-50%)` used for centering conflicts with custom positioning; show/hide animation uses same `transform` property.
3. **Dual CSS modes via `.yousub-custom-position` class** — Pros: clean separation, default mode unchanged, custom mode uses `left`/`top` percentages with `transform: none`. Cons: two code paths.

**Resolution**: Option 3 chosen. Default mode retains current centering (`left: 50%; transform: translateX(-50%); bottom: calc(...)`). Custom mode (`.yousub-custom-position`) sets `left`/`top` as percentages of player dimensions, `bottom: auto`, `transform: none`. Resolves the `transform` conflict since `.yousub-visible` asserts `transform: translateX(-50%)` which would clobber custom positioning.

Layout stored in `yousub_overlay_layout` (separate from `yousub_appearance`). Regular and Shorts layouts stored independently. Percentages survive fullscreen/theater/window resize without recomputation. `ResizeObserver` on player element handles boundary re-clamping. Pointer Events API with `setPointerCapture` ensures drag continues even when pointer leaves the handle element.

**References**: `src/content/overlay.js` — `enterCustomMode()`, `exitCustomMode()`, `attachMoveHandler()`, `attachResizeHandler()`; `src/content/overlay.css` — `.yousub-custom-position`

---

### Decision 9 — Batch Distribution: Round-Robin + Model Rotation

**Date**: 2026-05-14
**Status**: RESOLVED

**Problem**: The translation pipeline always starts every batch from key index 0 (sequential failover). Key 0 absorbs all load until rate-limited, exhausting free-tier quotas while other keys sit idle. Additionally, cooldown is keyed by `apiKey` alone — a 429 on one model (e.g., Groq/llama-70b) blocks all models of the same provider despite separate per-model quotas.

**Options considered**:
1. **Simple round-robin on flat key list** — Pros: minimal change. Cons: doesn't leverage model rotation; cooldown still blocks all models of same key.
2. **Two-tier scheduling: key group round-robin + intra-group model rotation** — Pros: distributes load across keys AND models; model-specific cooldown preserves per-model quotas; health-based ordering for optimal routing. Cons: more complex iteration logic.
3. **Parallel batch execution across keys** — Pros: maximum throughput. Cons: race conditions, duplicate translations, complex merge logic, wastes API quota.

**Resolution**: Option 2 chosen. Two-tier scheduling with 4 new functions: `getCooldownKey()` (model-aware cooldown), `groupByPhysicalKey()`, `sortGroupsByHealth()`, `selectGroupForBatch()`. Batches rotate across key groups; within each group, 429 triggers model rotation (try next model of same provider). 413 skips entire group (payload limit is provider-level). Groq waterfall path unchanged (specialized for oversized payloads). Legacy flat iteration preserved for recursive 413-split calls.

**References**: `src/background/translator.js` — `groupByPhysicalKey()`, `selectGroupForBatch()`, `translateBatchWithFailover()`

---

### Decision 10 — Streaming Timeout Reconciliation: Idle Watchdog + Per-Batch Cap + Completeness Sweep

**Date**: 2026-06-08
**Status**: RESOLVED

**Problem**: Users hit `Translation failed: TIMEOUT_BACKGROUND` on Chrome and Firefox — the first batch rendered, then mid-translation every batch vanished. Root cause: the content script armed a **fixed 60s** deadline (`requestTranslationStreaming`) that was never reset by streaming `CHUNK` progress, while the background allowed itself **100s** (`_translateInternal`). The two budgets were created in separate phases for separate goals (60s = Phase 42-46 UI spinner "Request Heartbeat"; 55s→100s = Phase 47-48 zombie-fetch killer) and never reconciled. For any multi-batch video the 60s content deadline fired first, while the background was still healthy and streaming; `processEntries` then ran `SyncEngine.stop()` + `Overlay.destroy()`, discarding all rendered partials.

**Options considered**:
1. **Just raise the 60s number** — Pros: one-line. Cons: any fixed total-time deadline eventually breaks on a longer video; doesn't fix partial-loss or the orphaned-background burn.
2. **Reset the fixed deadline on each CHUNK** — Pros: simple. Cons: an idle reset alone doesn't bound a single over-amplified/stalled batch that emits no CHUNK for 30-90s.
3. **Idle watchdog (CHUNK-reset) + per-batch background cap + completeness sweep + preserve partials** — Pros: deadline measures *silence* not total time; one batch can't hang the job; long videos finish; partials survive failure; honest completeness guarantee. Cons: larger, touches both content and background protocol.

**Resolution**: Option 3.
- **Watchdog (a)**: content deadline replaced by a 150s idle watchdog re-armed on `CHUNK` **and** on a per-batch `PROGRESS` heartbeat (the background emits one at every batch boundary, success or failure). Deliberately **NOT** reset on `PONG` — that would reduce it to an "is the SW process alive" check (SW death already surfaces as `PORT_DISCONNECTED` via `onDisconnect`). The heartbeat closes a gap found in review: a `CHUNK` is sent only on batch *success*, so several consecutive failing/rate-limited batches (each up to the 90s cap) would otherwise produce >150s of `CHUNK` silence and false-fire the watchdog on a job that is in fact still advancing. With the heartbeat, the watchdog measures true stall (no batch boundary crossed) while the window (150s) still sits above one batch cap (90s) + a sweep cooldown wait (15s) + margin. (Abort propagation was also fixed so the 90s cap is real: `retranslateWithVerification` now honors the abort `signal` — previously its `Providers.chat` calls ran unbounded.)
- **Per-batch cap + scaled backstop (c)**: each batch is wrapped in a 90s `AbortController` chained to `globalAbort`; the fixed 100s job cap is replaced by `computeForceTimeoutMs` (floor 180s, +2.5s/line, ceiling 600s) so total time scales with batch count. The content watchdog now calls `port.disconnect()` on fire, so the background aborts in-flight work instead of running orphaned (~40s of wasted quota under the old design).
- **Completeness sweep**: after the main pass, failed batches (`failedRanges`) are retried up to 3 rounds, cooldown-aware via `soonestCooldownWaitMs` (waits for the soonest key-cooldown expiry, capped at 15s, so the sweep doesn't burn rounds hammering a 429'd key). Recovered batches stream via `onBatchComplete`.
- **Success-semantics flip (deliberate)**: success now requires `anyBatchSucceeded && !incompleteAfterSweep`. A run still missing batches after 3 sweeps returns `success:false` / `INCOMPLETE_AFTER_SWEEP`. This is stricter than the old `anyBatchSucceeded`, honoring the explicit requirement "nếu gặp vấn đề thì trả về lỗi". UX is preserved because the content side keeps the already-streamed partials (preserve-partials path) and shows a soft "Translation incomplete: X/Y" notice instead of wiping the overlay.
- **Preserve partials (b)**: `processEntries` keeps rendered partials on any `success:false` when `SyncEngine.getTranslatedCount() > 0`; only tears down when nothing was translated.
- **Rate-limit UX (d)**: `'cooldown'` failover status is tagged `status:429` so the UI shows a clear `[429]` row + "Rate limited — add more API keys" hint instead of a cryptic `cooldown`.

**Tradeoff accepted**: a video with one permanently-failing batch (e.g. a single exhausted free-tier key) now shows an "incomplete" warning instead of silent success-with-fallback. This is intentional honesty; partials remain on screen. `BATCH_TIMEOUT_MS` (90s) and `STREAM_IDLE_TIMEOUT_MS` (120s) are tunable if real traces show legitimate batches exceeding them.

**References**: `src/content/main.js` — `requestTranslationStreaming` (watchdog), `processEntries` (preserve partials); `src/background/translator.js` — `computeForceTimeoutMs`, `soonestCooldownWaitMs`, per-batch timeout + sweep in `_translateInternal`; `src/content/sync-engine.js` — `getTranslatedCount`.

### Decision 11 — Phase 66 Behavioral Forks: Keep Shipped Cache TTL (30d) and Circuit Threshold (10)

**Date**: 2026-06-23
**Status**: RESOLVED

**Problem**: The Phase 66 audit found two places where a test/comment encoded a different value than the shipped code, forcing a choice between changing live behavior or updating the test/comment:
- **Cache TTL**: `cache.js` ships `TTL_MS = 30 days`, but the file comment and `cache.test.js` fixture (8-day-old entry expected to expire) both encoded a **7-day** intent.
- **Circuit-breaker threshold**: `health.js:65` opens the breaker at `consecutiveFails >= 10`, but `health.test.js` expected it open after **3** failures.

**Options considered**:
1. **Keep shipped behavior, fix the doc/test** — Pros: zero change to v0.2.2 runtime behavior users already rely on; lowest risk; no re-validation of cache/backoff dynamics needed. Cons: the original (possibly intended) 7-day / 3-fail design is overridden by what shipped.
2. **Revert to the doc/test values (7-day TTL, 3-fail threshold)** — Pros: honors the apparent original design intent. Cons: changes shipped behavior — a 7-day TTL shortens cache lifetime (more re-translation → more user API cost), and a 3-fail threshold makes backoff more aggressive (cuts keys sooner); both need browser re-validation. No evidence the shipped values are wrong.

**Resolution**: Option 1 for both (developer decision, 2026-06-23).
- **Cache TTL → keep 30 days.** Corrected the `cache.js` comment ("7-day" → "30-day") and updated the `cache.test.js` fixture (8-day → 31-day) so the test exercises the real 30-day boundary. Rationale: the 30-day value is what users run; shortening it only increases API cost with no demonstrated benefit.
- **Circuit threshold → keep 10.** `health.js` is unchanged; only `health.test.js` was corrected (loop to 10 fails, renamed). The `>= 10` site notes it was "Relaxed from 5", i.e. a deliberate tuning choice, not drift.

**Tradeoff accepted**: the older 7-day / 3-fail "intent" (if it ever was intent) is now formally superseded by the shipped 30-day / 10-fail behavior. Both remain single-constant tunables (`TTL_MS`, the `>= 10` check) if real usage data later argues for a change.

**References**: `src/background/cache.js` (`TTL_MS`), `src/background/health.js:65` (circuit threshold), `tests/unit/cache.test.js`, `tests/unit/health.test.js`; Phase 66 in `ROADMAP.md` / `CHANGELOG.md`.

### Decision 12 — Phase 69 Coverage Strategy: Honest Denominator + Achieved-Level Ratchet (70% = Milestone-7 Exit, not Phase 69)

**Date**: 2026-06-24
**Status**: RESOLVED (developer-approved)

**Problem**: ROADMAP Phase 69 targets "≥70% global coverage." With an honest denominator (all `src/**` minus the vendored `browser-polyfill.js`) the measured baseline was **23%**. Reaching 70% in one phase is structurally impossible without either (a) the Phase 75 `translator.js` refactor (2052 lines at 12% — ~¼ of testable LOC), (b) grinding low-value DOM-glue tests for `tab-translation.js` (818 L), `popup.js`, `options/*` and the entry scripts — all slated for the Phase 76 UI rework and likely to churn, or (c) gaming the metric by excluding orchestration/UI from measurement.

**Options considered**:
1. **Realistic ratchet** — write honest high-value tests now (providers, overlay, translator pure helpers, light content modules), set `coverageThreshold` at the achieved number, and complete the big modules with their own refactor phases (translator → 75, UI → 76). 70% becomes the Milestone-7 *exit* goal. Pros: every test written is durable and meaningful; no churn; no gaming. Cons: Phase 69 lands ~40% global, not 70%.
2. **Force 70% now** — also test UI glue + entries via jsdom. Pros: hits the number this phase. Cons: large effort on brittle, low-value DOM-glue tests that Phase 76 will likely rewrite; effectively wasted work.
3. **Scope the gate to "core logic"** — measure everything but gate only background/content logic modules. Pros: 70%-on-core achievable now. Cons: a scoped gate can read as hiding the UI/entry gap; needs careful documentation to stay honest.

**Resolution**: Option 1 (developer choice, 2026-06-24; advisor concurred). Coverage measured over `src/**` minus vendored libs only (no orchestration/UI exclusions — "hard to test" ≠ "exclude from the metric"). Phase 69 raised global **23% → 39.9%** with +202 honest tests (providers 97%, overlay 61%, page-detector/trusted-types/utils 100%, subtitle-extractor 90%, video-binder 88%, translator helpers 11%→24%). `coverageThreshold` set a hair below the achieved global (lines/stmts 38, branches 34, funcs 36) so it ratchets without blocking minor changes. Deep `translator.js` coverage deferred to Phase 75 (test the extracted modules, not the soon-to-be-rewritten orchestration); UI-glue coverage to Phase 76.

**Tradeoff accepted**: "≥70% global" is reinterpreted as a Milestone-7 exit criterion reached incrementally across Phases 69/75/76, not a Phase-69 deliverable. The threshold must be raised (never lowered) as those phases land.

**References**: `jest.config.cjs` (`collectCoverageFrom`, `coverageThreshold`); `src/background/translator.js` (`_internals`); Phase 69 in `ROADMAP.md` / `CHANGELOG.md`; the 8 new `tests/unit/*.test.js` files.

### Decision 13 — Phase 71 SPEC Reconciliation: Phantom Modules Were Specced but Never Built (do not re-add)

**Date**: 2026-06-24
**Status**: RESOLVED

**Problem**: `YOUSUB_PROJECT_SPEC.md` (§2.5 folder map and §2.7 dependency graph) listed three source files that do not exist in the repo, and described an outdated loading model. A SPEC-vs-reality audit confirmed the code is correct and the SPEC was stale — so the docs were reconciled to the code, not vice-versa.

**Findings & resolution**:
1. **`src/content/toast.js`** — never existed. Toast/status messaging is implemented inside `overlay.js` (`showStatus`), not a separate component. SPEC reference removed.
2. **`src/options/tab-about.js`** — never existed. The About tab is plain markup inline in `options.html` (no JS module). SPEC reference removed; a note clarifies the inline markup.
3. **`assets/options/logo.svg`** — never existed; the settings page uses PNG icons. SPEC reference removed.
4. **Loading model** — §2.6/§2.7 claimed sequential IIFE content scripts sharing `window.YouSub`. Reality (since the Phase 30s ESM refactor): the manifest injects a single `src/content/loader.js`, which dynamic-`import()`s `main.js`; all modules are real ESM (`import`/`export`) and `window.YouSub` is only a compatibility shim. §2.6/§2.7 rewritten to match, including `web_accessible_resources`.
5. **Undocumented-but-real** modules added to the SPEC map: `loader.js`, `shared/trusted-types.js`, `shared/utils.js`, `shared/libs/browser-polyfill.js`, `background/merge-fixer.js`, `background/rough-translator.js`, and the `src/debug/` diagnostics panel.

**Tradeoff accepted**: the SPEC is now descriptive of the shipped code. If any of the three phantom features (a standalone toast component, a `tab-about.js` module, an SVG logo) is ever wanted, it is a **new** feature — not a "missing" one — and should be added deliberately.

**References**: `YOUSUB_PROJECT_SPEC.md` §2.5–2.7; `src/content/loader.js`, `src/content/overlay.js` (`showStatus`), `src/options/options.html` (inline About tab); `README.md` (new, Phase 71); Phase 71 in `ROADMAP.md` / `CHANGELOG.md`.

### Decision 14 — Phase 74: Store BYOK API Keys in Plaintext `chrome.storage.local`

**Date**: 2026-06-24
**Status**: RESOLVED (documents existing shipped behavior)

**Problem**: YouSub is BYOK — users paste LLM API keys that are persisted in `chrome.storage.local` in plaintext. Should they be encrypted at rest?

**Options considered**:
1. **Plaintext in `chrome.storage.local`** (current) — Pros: zero UX friction; `chrome.storage.local` is sandboxed per-extension (isolated from web pages and other extensions); standard practice for BYOK extensions. Cons: a local attacker with filesystem/profile access can read the keys.
2. **Encrypt with a user passphrase** — Pros: protects keys at rest from casual disk access. Cons: the user must enter a passphrase every session (heavy UX cost for a convenience tool); the derived key still lives in the extension's JS context while in use; an attacker who can read the profile can usually also keylog the passphrase — so the real-world gain against the actual threat model is small.
3. **OS keychain / WebAuthn-backed storage** — Pros: strongest. Cons: no portable MV3 API; platform-specific; disproportionate for BYOK.

**Resolution**: Option 1 — keep plaintext `chrome.storage.local`, and **document the tradeoff** (this decision + the privacy policy). Rationale: the threat model that encryption-at-rest would mitigate (an attacker with full local profile access) can defeat a session passphrase too, so option 2 adds real UX cost for little practical security. The keys are never transmitted to the developer — only to the user's own configured provider (see `privacy-policy.md`).

**Tradeoff accepted**: keys are readable by anyone with local access to the browser profile. Users on shared/untrusted machines should remove keys after use. Revisit if a portable, low-friction secret-storage API becomes available in MV3.

**References**: `src/background/api-manager.js`, `src/options/tab-translation.js` (key storage); `privacy-policy.md`; `manifest.json` `data_collection_permissions`; Phase 74 in `ROADMAP.md` / `CHANGELOG.md`.

---

### Decision 15 — Remove Google Translate Fallback from RoughTranslator (Privacy)

**Date**: 2026-06-30
**Status**: RESOLVED (revises Decision 3)

**Problem**: Decision 3's 3-tier `RoughTranslator` kept Google Translate (`translate.googleapis.com`, `client=gtx`) as Tier 2. The 2026-06-30 professionalization audit found this sends subtitle text to a third party with **no user opt-in** whenever a line-merge/shift is suspected (and always on browsers with no on-device Translator), directly contradicting `privacy-policy.md` and undercutting YouSub's "no third-party / no first-party server" positioning. Removal-grade Chrome Web Store policy + ethics issue.

**Options considered**:
1. **Keep Google, disclose it in the privacy policy** — Pros: smallest change; preserves merge-verification quality everywhere. Cons: still sends subtitle text to a non-chosen third party; dents the core privacy positioning.
2. **Make Google opt-in (off by default)** — Pros: keeps the safety net for users who opt in. Cons: adds a setting + UI + a storage read on a hot path; more surface for marginal benefit on a Chrome-only release.
3. **Remove Google entirely; on-device only** — Pros: clean, truthful privacy story; permission reduction; surgical change. Cons: when on-device translation is unavailable, merge-verification loses its back-translation cross-check.

**Resolution**: Option 3 (developer-chosen, 2026-06-30). Tier 2 (Google) deleted; the `translate.googleapis.com` host permission removed from `manifest.json`.

**Verified caveat (2026-06-30, Chrome docs)**: Tier 1 (on-device) does **not** actually run in YouSub's background service worker. Chrome documents the Translator API as unavailable in Web/Service Workers ("The Translator API isn't available in Web Workers…"), and the code only probed the **deprecated** `self.translation` / `self.ai.translator` shapes (the stable API since Chrome 138 is the top-level `Translator` global). So on-device rough-translation was already inert in the SW and Google was carrying 100% of it. Removing Google therefore disables the back-translation merge-verification layer: `MergeFixer.verifyAndRefineMerge` always takes its `fallback: true` path, making the `verifyRatio` false-alarm rejection (`merge-fixer.js:351-357`) and the rough-based best-fit inert. The fully-offline cascade/heuristic signals (Decision 1) are unaffected and remain the primary merge detector; the strict `json_schema` P1 will further reduce merges at the source. Whether to RESTORE on-device verification by moving rough-translation to a content-script/document context (where the `Translator` global works) is an open follow-up.

**Tradeoff accepted**: loss of the back-translation merge-verification layer (false-alarm rejection + rough-based best-fit) in exchange for a literally-true "no third-party transmission" privacy guarantee; the offline cascade/heuristic merge detection is retained. **Do NOT re-introduce a network-based rough-translation fallback.** If stronger merge-verification is later required, move rough-translation to a document/content-script context and adopt the stable `Translator` global API.

**Phase B follow-up (2026-07-06 — the "open follow-up" above is now RESOLVED)**: Phase B (sub-phases B-a…B-d) restored the back-translation merge-verification layer **on-device only**, by moving rough-translation to the YouTube page's MAIN world — where the stable `Translator` global works — and having the service worker delegate to it: `finalizeSuccessfulBatch` → `buildRoughTranslateDelegate` → `browser.tabs.sendMessage` → content `YOUSUB_ROUGH_TRANSLATE` handler → `RoughTranslateBridge` → `main-world-translator.js`. The "**Do NOT re-introduce a network-based rough-translation fallback**" constraint holds — a 6-lens / 10-agent adversarial review (2026-07-06) confirmed **zero network egress** and zero code defects (all findings were test-coverage gaps). It is **best-effort**: gated to `availability === 'available'` with no in-path model download, so it stays dormant until an on-device model is resident (2026-07-01 spike: all pairs `downloadable`) and degrades to the offline heuristic otherwise. The on-device API needs a concrete source language, derived conservatively (Decision 16). See `CHANGELOG.md` (Phase B, 2026-07-06); the on-device-availability follow-up is DEFERRED **D8**, and the untested `main.js` handler seam is DEFERRED **D9**.

**References**: `src/background/rough-translator.js`, `src/background/merge-fixer.js` (`verifyAndRefineMerge` fallback), `manifest.json`, `privacy-policy.md`, `CHANGELOG.md` ([Privacy P0], 2026-06-30; Phase B, 2026-07-06); revises Decision 3; enabled by Decision 16 · `src/content/main-world-translator.js`, `src/content/rough-translate-bridge.js`, `src/background/translator.js` (`buildRoughTranslateDelegate`).

---

### Decision 16 — Phase B: Conservative Single-Track Source-Language Derivation

**Date**: 2026-07-01
**Status**: RESOLVED

**Problem**: Restoring on-device rough back-translation (Phase B) requires a **concrete** source language — the Chrome `Translator` API rejects `'auto'`. But the pipeline hardcoded `'auto'` (`main.js`, `requestTranslationStreaming`'s 3rd arg), and the primary extraction path scrapes the transcript **panel DOM** without recording which caption track it rendered. A **wrong** source language is worse than `'auto'`: `'auto'` cleanly disables on-device rough translation (→ heuristic fallback), whereas a wrong concrete language makes the on-device translator back-translate text it can't actually read, producing garbage word-counts that could corrupt `MergeFixer`'s merge verification.

**Options considered**:
1. **Always guess `tracks[0].languageCode`** — Pros: trivial; usually correct (panel defaults to the primary track). Cons: silently wrong for multi-track videos; a wrong guess actively harms verification.
2. **`LanguageDetector` on the scraped text** — Pros: the truly-correct signal; immune to the panel-switched-to-translation edge case. Cons: added scope (async main-world API, confidence thresholds) for a feature that is currently **dormant** (spike 2026-07-01: all pairs `downloadable`, model not resident).
3. **Conservative single-track rule** — assert a concrete language only when unambiguous: exactly one caption track with a truthy `languageCode`; otherwise `'auto'`. The fallback-fetch path (which chose a specific track) uses that track's `languageCode` directly.

**Resolution**: Option 3 (2026-07-01). `deriveSourceLang(tracks)` lives in `src/content/subtitle-extractor.js` (imported ESM, already under test) rather than the `main-world-extractor.js` IIFE — the rule is a pure function of `tracks`, which the envelope already carries verbatim, so there is **zero fidelity loss** and the mapping becomes genuinely unit-testable (the IIFE is not). `main-world-extractor.js` is left untouched. Rejected Option 1 (wrong-guess harm) and deferred Option 2 (dormant feature; see `DEFERRED.md`).

**Known edge cases (accepted, deferred to `LanguageDetector`)**:
- Single-track video whose transcript panel was previously switched to a *translation* language → scraped text ≠ track's `languageCode` (rare; would yield a wrong concrete language).
- Multi-track video → conservatively `'auto'` even though the panel default is usually the primary track.

**Notes**: `sourceLang` participates in the **cache key** (`service-worker.js`), so the derivation must be deterministic per video (the single-track rule is, given stable track metadata) and there is a one-time cache miss for videos previously cached under `'auto'` (accepted). Empty `languageCode` (`''`, from the extractor's `t.languageCode || ''` mapping) is guarded both in `deriveSourceLang` and by `main.js`'s `sourceLang || 'auto'`.

**Review follow-up (2026-07-01, adversarial review of Phase B-c)**: putting `sourceLang` in the cache key introduced a regression the plan missed — the auto-start probe `YOUSUB_CHECK_CACHE` fires on page enter **before** extraction, so it cannot know the concrete source language and always keyed `'auto'`. After B-c a single-track video's stream result is cached under its concrete code (e.g. `'en'`), so the probe missed it and **auto-start-from-cache silently stopped firing** for the common single-track case. Fixed (developer-chosen **Option A**, 2026-07-01) with a **source-language-agnostic** existence probe: `Cache.hasAnyForVideoTarget(videoId, tl)` matches any entry for `(videoId, tl)` regardless of source language; the stream/request **serve** still uses the precise `(videoId, sl, tl)` key. It reads **only the metadata index** (a single storage key) via a structured `videoId`+`tl` match — this runs on every page enter, so it must not `get(null)` the whole cache (that would deserialize every cached subtitle payload), and structured matching also removes any videoId-prefix-collision ambiguity. TTL is intentionally deferred: a probe match only triggers auto-start, and the serve-time `Cache.get` re-checks TTL (expired → miss → re-translate), so a stale metadata entry costs at most one correct re-translation, never a wrong serve. Residual, accepted: a multi-track video whose DOM-scrape path (`'auto'`) and fallback-fetch path (concrete `languageCode`) run in different sessions can create two stream cache entries — fail-safe (one redundant re-translation on the user's own key; never wrong content; auto-start still fires via the agnostic probe).

**Test coverage note**: `deriveSourceLang` and the extractor→callback wiring are unit-tested (`subtitle-extractor.test.js`); `hasAnyForVideoTarget` is unit-tested (`cache.test.js`). The threading **downstream** of the extract callback lives in `main.js` (`processEntries` sourceLang param, the two `startSubtitlePipeline` paths, the `sourceLang || 'auto'` post) which has no unit harness — verified in-browser at B-d (tracked in `DEFERRED.md`).

**References**: `src/content/subtitle-extractor.js` (`deriveSourceLang`), `src/content/main.js` (`processEntries` sourceLang param), `src/background/service-worker.js` / `translator.js` (`options.src`, cache key), `tests/unit/subtitle-extractor.test.js`, `DEFERRED.md` (LanguageDetector follow-up); enables Phase B / Decision 15 restoration.

---

### Decision 17 — Phase 78: Gemini YouTube URL Fallback (Windowed 1-Batch Lookahead + Manual SRT/VTT Import)

**Date**: 2026-11-17
**Status**: RESOLVED

**Problem**: When a YouTube video has neither a Transcript panel nor usable `captionTracks` (CC disabled, no ASR, or `pot`-gated empty `timedtext`), YouSub halted with `"Could not find subtitles"`. Downloading `adaptiveFormats` audio streams directly in the extension risks `signatureCipher`/POT breakage and Chrome Web Store policy rejection; `tabCapture` + Whisper only works in real time (no seeking ahead) and breaks Chromium/Firefox parity.

**Options considered**:
1. **Whole-video Gemini YouTube URL request** — Pros: single call. Cons: default 1 FPS (~300 tok/s) easily breaches Gemini Free Tier TPM ceilings (`429 RESOURCE_EXHAUSTED`) on 20–60m videos, risks output truncation/drift, and wastes quota if the user stops watching early.
2. **Playback-driven fixed-window 1-batch lookahead via Gemini YouTube URL + `.srt`/`.vtt` import** — Pros: zero new manifest permissions (`generativelanguage.googleapis.com` already permitted), works on Chrome & Firefox, stays ~80%+ below Free Tier TPM ceilings (`240s` windows at `MEDIA_RESOLUTION_LOW` + `fps: 0.2`), aborts stale prefetches on seek jumps, and covers private/unlisted/live videos cleanly via drag-and-drop `.srt`/`.vtt` import. Cons: AI fallback requires a Google Gemini key and public VODs; LLM timestamps are less exact than forced alignment.

**Resolution**: Option 2 chosen (`video-transcriber.js`, `gemini-fallback-scheduler.js`, `subtitle-parser.js`, `overlay.js`, `sync-engine.js`, `cache.js`). 1-pass structured JSON output (`[{ startSec, endSec, original, translated }]`) keeps latency and quota usage minimal while preserving Dual Mode (`original` + `text`) and incremental `sl='gen'` cache persistence (`yousub_vcache_<videoId>_gen_<tl>`). Includes automatic relative-vs-absolute timestamp detection for `startOffset`/`endOffset` chunks.

**Tradeoff accepted**: Live-API empirical calibration of `DEFAULT_WINDOW_SEC` (`240s`) and `fps` (`0.2`) against a live Gemini key remains a post-implementation manual verification item since no Gemini key was present in the local test environment.

**References**: `src/background/video-transcriber.js`, `src/content/gemini-fallback-scheduler.js`, `src/content/subtitle-parser.js`, `src/content/sync-engine.js`, `src/content/overlay.js`, `src/background/cache.js`, `privacy-policy.md`.

---

### Decision 18 — Phase 79: In-Place Cascade Repair, Semantic Sentence Coalescing & Seek-Aware Batch Queue

**Date**: 2026-11-18
**Status**: RESOLVED

**Problem**: Live production logs (`watch?v=WPyRAcdZHDo`) uncovered progressive misalignment on later batches and `Translator: Cannot read properties of undefined (reading 'startMs')` crashes plus repeated 15s timeout aborts (`signal is aborted without reason`) on `gemini-2.5-*`. Three mechanisms compounded: (1) `MergeFixer.fix()` called `buildRealignment()` on cascade detections in JSON mode, shifting every valid subsequent index down by `+1..+K` and pushing out-of-bounds index `50` into `pendingIndices`; (2) `_computeLineCascadeScore()` fired without preserved-token evidence whenever punctuation and length varied; (3) raw unpunctuated 2–3s ASR fragments split clauses across adjacent translation items while the sequential batch loop ignored playhead seeks.

**Options considered**:
1. **Fix bounds crashes only** — Pros: minimal edit. Cons: leaves cross-line ASR clause reordering and sequential wait on seek unresolved.
2. **Tier A 4 bugfixes + Upgrade B1 Semantic Sentence Coalescer + Upgrade B2 Seek-Aware Batch Priority Queue** — Pros: stops all crashes/timeouts/cascade shifts immediately, coalesces incomplete ASR fragments (`<= 500ms` gap / `<= 1500ms` bridged DOM, `<= 7s` duration, `<= 120` Latin / `<= 60` CJK chars) into complete sentences before translation, and dynamically prioritizes `[playheadBatch, lookahead, forward, backfill]` via `SEEK_PRIORITY` without modifying `MAX_LINES_PER_BATCH` (`50`).

**Resolution**: Option 2 chosen (`merge-fixer.js`, `translator-quality.js`, `providers.js`, `translator-failover.js`, `subtitle-coalescer.js`, `translator.js`, `service-worker.js`, `main.js`). Keeping `MAX_LINES_PER_BATCH = 50` honors Rule 12 while preventing 15s aborts via `thinkingBudget: 0` on Gemini 2.5 and `BATCH_REQUEST_TIMEOUT_MS = 35000`. Legacy pre-coalesce cache entries with mismatched lengths are bypassed cleanly in `service-worker.js`.

**References**: `src/background/merge-fixer.js`, `src/background/translator-quality.js`, `src/background/providers.js`, `src/background/translator-failover.js`, `src/content/subtitle-coalescer.js`, `src/background/translator.js`, `src/background/service-worker.js`.

---

### Decision 19 — Phase 80: Unified `PipelineTelemetry` Store & Sparrow-Style Flow Visualizer

**Date**: 2026-11-18
**Status**: RESOLVED

**Problem**: Users had no clear visual feedback showing extraction fallback source, coalescing reduction, active provider/model/failover route, or seek-priority progress across streaming and Gemini video fallback runs, partly because `yousub_stats_<videoId>` only wrote on legacy `YOUSUB_TRANSLATE_REQUEST` and `storage.session` is inaccessible to content scripts by default in Chrome MV3.

**Options considered**:
1. **Session-storage-only telemetry + popup DOM text** — Pros: zero local storage writes. Cons: content script overlay cannot observe `storage.session` in Chrome MV3 without changing session access levels, and text labels fail to show multi-route failover structure.
2. **Unified `PipelineTelemetry` mirrored across `storage.session` and LRU-pruned `storage.local` (`<= 5` snapshots) + shared SVG Sparrow-style flow renderer (`PipelineFlowView`)** — Pros: works identically across Popup, interactive Debug Inspector (`debug.html`), Content Overlay stage pill, and Chrome/Firefox MV3, with a soft low-glare dark palette.

**Resolution**: Option 2 chosen (`src/shared/pipeline-telemetry.js`, `src/popup/pipeline-flow-view.js`). All dynamic text in SVG/HTML is escaped via `escapeHtml()` (`utils.js`), keeping content-script overlay compatible with YouTube's Trusted Types policy via DOM text nodes.

**References**: `src/shared/pipeline-telemetry.js`, `src/popup/pipeline-flow-view.js`, `src/popup/`, `src/debug/`, `src/content/overlay.js`.

---

### Decision 20 — Overlay Auto-Fit Width, Bottom-Anchored Growth & Dynamic `.ytp-chrome-bottom` Bar Dodge

**Date**: 2026-11-18
**Status**: RESOLVED

**Problem**: Short subtitles could not shrink below hardcoded `min-width: 200px` in default mode, and dragging/resizing entered `yousub-custom-position` which locked `width: widthPct%` and anchored `top: topPct%` with `bottom: auto`. That caused two UX issues: (1) short lines stayed trapped inside wide empty boxes and multi-line cues expanded downward instead of upward from a fixed bottom edge; (2) `bottom: auto` disabled `--yousub-offset`, causing low-placed subtitles to be hidden or overlap when YouTube raised `.ytp-chrome-bottom` on hover (including taller modern/fullscreen `.ytp-delhi-modern` bars >52px).

**Options considered**:
1. **JS-measured explicit `px` width transitions + additive `userBottom + barOffset` push** — Pros: smooth animated width on single-line text. Cons: animating `width` alongside `height: auto` causes temporary multi-line wrap bounce mid-transition; additive offsets needlessly jump already high subtitles whenever controls appear.
2. **Pure CSS `width: fit-content` + bottom-anchored `(centerXPct, bottomPct, maxWidthPct)` + DOM-measured dynamic floor `max(userBottom, barClearance)`** — Pros: zero wrap-bounce (instant 1-frame line layout, smooth CSS `bottom` glide), short cues tightly fit content while respecting drag `maxWidthPct` ceiling, upward-only vertical growth, live `.ytp-chrome-bottom` clearance across normal/Theater/Fullscreen via `MutationObserver` + `ResizeObserver` (suspended while dragging), ignoring `.ytp-tooltip` thumbnail popups to avoid cursor-sweep jitter, and backward-compatible migration for legacy `{ leftPct, topPct, widthPct }` storage entries.

**Resolution**: Option 2 chosen (`src/content/overlay.js`, `src/content/overlay.css`).

**References**: `src/content/overlay.js`, `src/content/overlay.css`, `tests/unit/overlay.test.js`.

---

### Decision 21 — Declarative `world: "MAIN"` Content Scripts & Silent-First Transcript Extraction

**Date**: 2026-11-18
**Status**: RESOLVED (developer-approved)

**Problem**: Two UX/platform issues affected YouTube sessions:
1. Content bridges (`subtitle-extractor.js`, `subtitle-parser.js`, `rough-translate-bridge.js`) injected DOM `<script src="chrome-extension://...">` elements via `web_accessible_resources`, creating cross-origin `<script>` loads from `https://www.youtube.com/` and leaving Chrome `chrome://extensions` `Errors` warnings on `main-world-extractor.js` (alongside `loader.js`'s cache-busted `?v=` dynamic ESM import).
2. `main-world-extractor.js` clicked YouTube's `"Show transcript"` button BEFORE attempting silent Innertube `/youtubei/v1/get_panel`, and lacked the promised "Close the panel" step — causing the YouTube Transcript sidebar (and expanded description) to pop open visibly and stay cluttering the player on every translation.

**Options considered**:
1. **Declarative `"world": "MAIN"` in `manifest.json` (`run_at: document_start`) + silent Innertube first** — Pros: zero new permissions (supported in Chrome 111+ and Firefox 128+ matching `strict_min_version: "128.0"`), eliminates all 3 `<script src="chrome-extension://...">` DOM injections and drops `main-world-*.js` from `web_accessible_resources`, preserves zero-build-step `loader.js` ESM unpacked workflow (with `?v=` cache-buster removed), and avoids opening YouTube's visible Transcript sidebar on `get_panel`/`get_transcript` hits while automatically closing the panel & collapsing `#collapse` on DOM fallback. Cons: keeps the 3 lightweight `window.addEventListener('message', ...)` listeners registered on matching YouTube pages at `document_start`, and retains `loader.js` dynamic ESM `import()` (eliminating `loader.js` completely would require a bundler such as `esbuild`).
2. **Add `"scripting"` permission (`chrome.scripting.executeScript({ world: "MAIN" })`) + introduce `esbuild` bundle step** — Pros: lazy main-world execution and single classic content bundle. Cons: adds a new `"scripting"` permission and breaks the zero-build-step unpacked loading flow (`CLAUDE.md`).

**Resolution**: Option 1 chosen (`manifest.json`, `src/content/loader.js`, `src/content/subtitle-extractor.js`, `src/content/subtitle-parser.js`, `src/content/rough-translate-bridge.js`, `src/content/main-world-fetcher.js`, `src/content/main-world-extractor.js`). `MainWorldExtractor` now correlates `requestId` per extraction, reuses already-open user transcripts untouched, prioritizes silent `/youtubei/v1/get_panel` + `/next` (`PAmodern_transcript_view` and classic `getTranscriptEndpoint` → `/get_transcript`), and closes the engagement panel + description collapse button in `finally` whenever DOM fallback opens them.

**References**: `manifest.json`, `src/content/loader.js`, `src/content/main-world-extractor.js`, `src/content/subtitle-extractor.js`, `src/content/subtitle-parser.js`, `src/content/rough-translate-bridge.js`, `YOUSUB_PROJECT_SPEC.md` §2.5/2.7.

---

### Decision 22 — Eliminate JSON-Mode `buildRealignment` Index Shifting, Fail-Closed `RoughTranslator`-Absent Merges & `CACHE_SCHEMA_VERSION = 2`

**Date**: 2026-11-18
**Status**: RESOLVED (developer-approved)

**Problem**: Live production translation continued exhibiting multi-cue index shifting ("dịch vẫn bị lệch") after Phase 79. Investigation revealed four compounding defects:
1. Phase 79 bypassed `buildRealignment()` on `detectCascadeShifts`, leaving the sibling `detectTailAnomalies` + `findShiftCandidates` → `buildRealignment()` path active in `MergeFixer.fix()`. Any batch ending with a naturally short cue (`<= 2` words, even when matched by a short source cue) plus a single earlier EN→VI expansion (`ratio >= 1.8`) triggered fail-open verification when on-device `RoughTranslator` returned `null` (`src === 'auto'` or model absent) and shifted every subsequent cue in that batch by `+1..+K` indices.
2. In Pass 1–3 (`detectMerges`), unavailable `RoughTranslator` (`fallback: true`) ran `proportionalSplit()` on non-empty EN→VI followers, splitting valid cues into half-fragments.
3. Cache lookups checked only `cached.length === segments.length`, continuing to serve previously shifted cached arrays, while `parseJsonResponse` dropped string `"n"` / shifted 1-based `"n"` indices, `provider: 'auto'` bypassed JSON mode in `tryKeyForBatch()`, `inFlightRequests` lacked `videoId` in its dedup key, `SubtitleCoalescer` left tied whole-second or overlapping intervals for `SyncEngine` binary search, and `video-transcriber.js` dropped early Batch 1 relative cues if a trailing cue slightly crossed `240s`.

**Options considered**:
1. **Disable `tailInfo -> buildRealignment` only + bump cache version** — Pros: smallest patch. Cons: leaves fail-open `proportionalSplit()`, `'auto'` non-JSON fallback, tied whole-second interval overlap, and `video-transcriber.js` Batch 1 boundary drop unresolved.
2. **Full Option A: isolate JSON Indexed Mode (`isIndexedJson: true`), fail-closed absent `RoughTranslator` non-empty splits, harden JSON/extractor/coalescer/session/Gemini-clip boundaries, and enforce `CACHE_SCHEMA_VERSION = 2`** — Pros: eliminates every index-shift and overlap vector at the root while keeping legacy text-mode recovery intact. Cons: one-time invalidation of pre-v2 cached translations on upgrade.

**Resolution**: Option 2 chosen across `src/background/merge-fixer.js`, `src/background/translator-quality.js`, `src/background/translator-failover.js`, `src/background/translator-prompts.js`, `src/background/translator.js`, `src/background/cache.js`, `src/background/video-transcriber.js`, `src/content/main-world-extractor.js`, `src/content/subtitle-coalescer.js`, and `src/content/main.js`.

**References**: `src/background/merge-fixer.js`, `src/background/translator-failover.js`, `src/background/translator-prompts.js`, `src/background/cache.js`, `src/content/subtitle-coalescer.js`, `src/content/main-world-extractor.js`, `src/background/video-transcriber.js`, `src/content/main.js`.

---

### Decision 23 — Milestone 8: Firefox Mobile (`m.youtube.com`) Support & 3-Tier Playback Auto-Resume with Hardened YouTube Account Watchtime Sync

**Date**: 2026-11-18
**Status**: RESOLVED (developer-approved)

**Problem**: The developer listens to long-form audiobooks on YouTube (10–50+ hours) across PC (Chrome/Firefox) and Mobile (Firefox for Android on `m.youtube.com`). YouTube's native resume feature intermittently loses progress due to four failure modes: (1) reopening a video that initializes at `0:00` immediately sends a `/api/stats/watchtime` ping at `cmt=0..2`, overwriting the 15-hour server timestamp; (2) falling asleep lets playback reach >95% duration, causing YouTube to mark the video complete and reset `startSeconds` to `0`; (3) mobile OS tab suspension kills pending `watchtime` heartbeats; and (4) adblockers / Firefox ETP block `s.youtube.com/api/stats/watchtime`. Meanwhile, `chrome.storage.sync` (Google) and `browser.storage.sync` (Mozilla) do not bridge Chrome ↔ Firefox, and YouSub's privacy policy prohibits developer-operated backend servers.

**Options considered**:
1. **Local-only storage (`storage.local`)** — Pros: simple, zero network calls. Cons: no cross-device sync when switching from Chrome PC to Firefox Mobile.
2. **External cloud database or mandatory 3rd-party token (Firebase / GitHub Gist)** — Pros: syncs arbitrary JSON across browsers. Cons: requires external accounts/tokens or developer servers, complicating store compliance and user setup.
3. **3-Tier Hybrid Architecture (`storage.local` + `storage.sync` + Hardened YouTube Account `watchtime`/`startSeconds`) + 4-Timestamp Audiobook Safety Net + Full `m.youtube.com` Compatibility** — Pros:
   - **Zero-config Chrome ↔ Firefox sync via the user's existing YouTube login**: reads `playerConfig.playbackStartConfig.startSeconds` from Innertube `/youtubei/v1/player` and actively pushes credentialed watchtime pings to `window.location.origin + '/api/stats/watchtime'` (bypassing `s.youtube.com` adblock filters) on `pause`, `seeked`, `visibilitychange`, `pagehide`, and every 30s.
   - **Main-World Watchtime Guard**: intercepts outgoing `/api/stats/watchtime` calls during the first 15s of page load to block premature `cmt < target - 10` pings from wiping server state, and clamps `cmt >= 0.95 * duration` on long videos (`>= 600s`) so falling asleep never triggers YouTube's 100% completion reset.
   - **4-Timestamp Audiobook Safety Net**: stores `lastTimeSec`, `furthestTimeSec` (accidental seek protection), `lastInteractionTimeSec` (sleep protection: records playhead at last user input), rolling 30-minute `checkpoints`, and manual `bookmarks` in `storage.local` (500 videos LRU) + compact `storage.sync` (40 videos LRU).
   - **Zero new permissions or privacy policy violations**: operates strictly within existing `*://*.youtube.com/*` and `storage` permissions.

**Resolution**: Option 3 chosen, structured into 5 sequential phases (Phases 81–85):
- **Phase 81**: Firefox Mobile (`m.youtube.com`) compatibility (`gecko_android` manifest target, History/URL-polling SPA detector in `page-detector.js`, `window.location.origin` Innertube XHR fix in `main-world-extractor.js`, mobile control bar clearance in `overlay.js`/`overlay.css`).
- **Phase 82**: `src/shared/playback-resume-store.js` (CRUD, LRU eviction, `storage.local` + debounced `storage.sync` mirror, deterministic conflict resolution between local, sync, and YouTube account `startSeconds`, smart `-3s` rewind).
- **Phase 83**: `src/content/main-world-resume.js` (declarative `world: "MAIN"` script: extracts `startSeconds` + `videostatsWatchtimeUrl`, intercepts/blocks premature `0:00` and `>95%` watchtime pings, dispatches same-origin credentialed watchtime sync requests).
- **Phase 84**: `src/content/playback-resume.js` (content-script lifecycle independent of subtitle translation, 3s throttled save, user interaction tracker for `lastInteractionTimeSec`, rolling 30m checkpoints, auto-seek on video bind, standalone on-video toast with `[0:00]`, `[Furthest]`, and `[Last Active]` quick-jump actions).
- **Phase 85**: Popup & Options UI (`popup.html`/`.js`/`.css`, `options.html`/`.js`, `_locales/en` & `_locales/ja` parity, `privacy-policy.md` & `YOUSUB_PROJECT_SPEC.md` updates).

**References**: `manifest.json`, `src/content/page-detector.js`, `src/content/main-world-extractor.js`, `src/shared/playback-resume-store.js`, `src/content/main-world-resume.js`, `src/content/playback-resume.js`, `src/content/main.js`, `src/content/overlay.js`, `src/popup/`, `src/options/`.

---

### Decision 24 — Milestone 9: Mobile In-Page Floating Pill & Drawer, Sleep Timer, Labeled Bookmarks/Speed/A–B, Opt-In Smart Auto-Enable & Style/Glossary Context (`v0.2.6`)

**Date**: 2026-11-19
**Status**: RESOLVED (developer-approved)

**Problem & Key Design Choices**:
1. **Mobile In-Page Controls vs Floating Pill Everywhere**: Android users switching browser tabs to access Popup controls found mobile operation cumbersome, while showing a permanent floating pill on Desktop YouTube clutters mouse-first setups. **Decision**: Auto-show `#yousub-mobile-fab` + `#yousub-mobile-drawer` (`src/content/mobile-drawer.js`) on `m.youtube.com` or `(hover: none) and (pointer: coarse)` touch viewports, and expose an opt-in Appearance toggle (`showDesktopFab`, default `false`). Build drawer DOM purely with `document.createElement` + `textContent` (zero `innerHTML`, Trusted Types safe).
2. **Activation Mode Default (`manual` vs `smart_auto`)**: Auto-enabling LLM translation on every foreign YouTube video risks silently draining BYOK API quotas for first-time users. **Decision**: Keep `yousub_activation_mode` defaulting to `'manual'`, with opt-in `'smart_auto'` (skips native-language videos matching `targetLang`, music videos, uncaptioned videos, and per-session manually stopped videos) and `'always_auto'`.
3. **Backward-Compatible Style Variant Caching & Glossary Prompting**: Adding translation style presets (`natural`, `technical`, `academic`, `anime`, `custom`) and custom glossary rules alters output style for the same `(videoId, sl, tl)` subtitle stream. **Decision**: Compute an FNV-1a cache variant suffix (`computeStyleCacheVariant()` in `src/shared/video-context.js`) that returns `''` for default `'natural'` with empty glossary/prompt — keeping existing cache keys 100% compatible while isolating custom preset/glossary translations cleanly (keeping `MAX_LINES_PER_BATCH` untouched per Rule 12).
4. **Local-Only Onboarding & Cache Savings Telemetry**: **Decision**: Store token/cache-hit savings strictly in `storage.local` (`yousub_usage_stats_v1` via serialized `usage-stats.js`) with reset support, preserving YouSub's zero-developer-backend privacy model.
5. **Release Deployment Sequencing (`v0.2.6`)**: Because Chrome Web Store `v0.2.5` is currently `PENDING_REVIEW`, overwriting CWS with `v0.2.6` mid-review would cancel/reset the active review slot. **Decision**: Ship `v0.2.6` immediately to Firefox AMO (approved platform, rapid pipeline) and stage `dist/yousub-v0.2.6-chrome.zip` locally for immediate `:publish` once CWS `v0.2.5` clears review.

**References**: `src/content/mobile-drawer.js`, `src/content/playback-resume.js`, `src/shared/playback-resume-store.js`, `src/shared/video-context.js`, `src/shared/usage-stats.js`, `src/background/{cache,translator,service-worker}.js`, `src/popup/`, `src/options/`, `assets/store/`, `scripts/package.js`.

---

### Decision 25 — Post-M9 (`v0.2.7`): Feature Toggles, Auto Style Detection, Horizontal Anchored Overlay, 24h Quota Model Rotation & Furthest Auto-Resume Toast

**Date**: 2026-11-19
**Status**: RESOLVED (developer-approved)

**Problem & Key Design Choices**:
1. **Categorized Feature Controls Without Reload**: Expanding Popup & Mobile Drawer controls made power-user toggles cluttered for users wanting fewer buttons. **Decision**: Centralize 13 visibility toggles in `src/shared/feature-toggles.js` (`yousub_feature_toggles`), expose them in a dedicated **Features** Options tab (`tab-features.js`) with inline `300x110` visual previews (`assets/previews/*.png`), and propagate updates live over `storage.onChanged` without page reloads.
2. **Default Style Selector (`'auto'` vs Fixed `'natural'`)**: Requiring users to pick `technical` / `anime` / `academic` manually before every video added friction. **Decision**: Default `#style-selector` to `'auto'` (`Auto (AI Detects)`), injecting register/genre inference instructions into the existing `generateContextSummary()` LLM call so detection costs zero extra API round-trips (`cache.js` still keeps `'natural'` backward-compatible and keys `'auto'` separately).
3. **Horizontal Wide Subtitle Layout vs Vertical Wrapping**: Subtitles often displayed as 3–5 short stacked lines, and corner-only resize anchored downward when wrapped lines grew. **Decision**: Default `#yousub-overlay` to `width: max-content; max-width: 90%;`, flatten ragged source `\n` breaks inside `normalizeSubtitleDisplayText()` while keeping dialogue bullets, add `w`/`e` horizontal edge handles (`8` handles total), and store `{ customMode: true, leftPct, widthPct, bottomPct }` anchored along the bottom edge so wrapped lines expand strictly upward.
4. **24h Quota Model Rotation vs Short Memory Cooldown**: Switching models only temporarily in RAM forced repeated failing requests on the exhausted primary model throughout a 24-hour daily quota window, while raising backup keys eased high-volume batch sessions. **Decision**: Persist daily/credit quota locks (`MODEL_ROTATION_STATE_KEY`, `QUOTA_ROTATION_LOCK_MS = 24h`) in `src/shared/model-rotation-state.js` separate from transient RPM/TPM 429 cooldowns, expose read-only `.active-model-box` below `Model` in Options, clear locks on 24h expiry / primary model edit / `Reset Stats`, and raise `MAX_BACKUP_KEYS` to `10` (`MAX_API_KEYS = 11`).
5. **`Furthest` Auto-Resume + Always-Available Toast Buttons & 10-Min Checkpoints**: Reopening a video previously resumed to `lastTimeSec` and suppressed identical `Last`/`Furthest` buttons or lost `Last Active` when `F5`/`Ctrl+R`/auto-seek fired. **Decision**: Auto-resume to `Furthest` (`resolveResumeTarget()`), ALWAYS show `[0:00]`, `[Last]`, `[Last Active]` (hidden only if uninteracted `< 5s`), and `[Furthest]` buttons below the toast (with `.yousub-status-dismissible` `padding-right: 28px`), protect `Last` & `Last Active` from `F5`/`Ctrl+R`/unload/synthetic `auto-seek` writes, render a unified Linear Playback Timeline with `10-minute` (`600s`, max `18`) rolling checkpoints, and split history (`500`) vs bookmarked (`1000`) local retention with a dedicated `Bookmarked` Options tab (`tab-bookmarks.js`).

**References**: `src/shared/{feature-toggles,model-rotation-state,playback-resume-store,video-context,constants}.js`, `src/content/{overlay,playback-resume,mobile-drawer,main}.js`, `src/background/{api-manager,translator-failover,service-worker}.js`, `src/options/{tab-features,tab-bookmarks,tab-resume,tab-translation,translation-row,options-modal}.js`, `src/popup/{popup,popup-resume-view}.js`.

---

### Decision 26 — Per-Video `PlaybackResumeStore` Architecture (`yousub_resume_v_<id>` + `yousub_resume_index`) & Zombie Context Guard (Phase 92)

**Date**: 2026-11-24
**Status**: RESOLVED (developer-approved)

**Problem**: Prior versions persisted the entire watch history & bookmarks map (`500–3,000` records) under a single monolithic `chrome.storage.local` key (`yousub_playback_resume_v1`). Every 3-second `timeupdate` tick serialized and rewrote the entire map, causing storage write amplification, cross-tab race overwrites when two YouTube tabs played concurrently, and noisy UI refreshes across unrelated views. Additionally, stale tabs left open after an extension reload emitted repeating `Extension context invalidated` `WARN` logs every 3 seconds.

**Options considered**:
1. **Increase throttle interval (e.g., 15–30s) while keeping a single monolithic key** — Pros: minimal diff. Cons: increases timestamp loss on mobile tab kills and does not solve cross-tab overwrites or O(N) serialization.
2. **Per-video keys (`yousub_resume_v_<videoId>`) + compact `v: 2` index (`yousub_resume_index`) + one-time lossless migration + context-invalidation detach guard** — Pros: routine 3s saves touch only ~350–500 bytes for the active video, two tabs never overwrite each other's records, `storage.onChanged` listeners scope tightly to active video + index, and stale tabs cleanly tear down on context invalidation. Cons: requires atomic migration from `yousub_playback_resume_v1` and LRU eviction cleanup across individual keys.

**Resolution**: Option 2 chosen. Routine 3s `updateProgress(..., { forceSyncFlush: false })` writes only `yousub_resume_v_<videoId>` once the video is indexed; `yousub_resume_index` updates only on first entry, bookmark/metadata changes, explicit flushes (`pause`/`seeked`/`visibilitychange`/`pagehide`), or LRU pruning. `ensureMigrated()` migrates `yousub_playback_resume_v1` once losslessly and removes the legacy key while keeping 100% of exported API signatures and `yousub_resume_sync_v1` (`storage.sync` top-40 mirror) unchanged.

**References**: `src/shared/{constants,playback-resume-store}.js`, `src/content/{playback-resume,mobile-drawer}.js`, `src/popup/popup-resume-view.js`, `src/options/tab-bookmarks.js`.

---

### Decision 27 — Hybrid `{"n","a","t"}` Source-Anchor Alignment Lock & CJK/Sliding-Window `MergeFixer` Fallback (Phase 93)

**Date**: 2026-11-24
**Status**: RESOLVED (developer-approved)

**Problem**: Even in JSON indexed mode (`{"lines": [{"n": i, "t": "..."}]}`), LLMs occasionally skipped or merged a mid-batch line and shifted subsequent translations by `±1..±3` cues ("domino shift") while continuing to emit sequential `"n"` integers. Meanwhile, `MergeFixer.extractPreservedTokens()` returned `[]` on CJK strings, `detectCascadeShifts()` repaired only 2 lines instead of the shifted tail span, and partially valid JSON batches could leave omitted indices stuck as untranslated source text.

**Options considered**:
1. **Post-hoc LLM verification pass on every batch** — Pros: semantic checking. Cons: doubles API token cost and latency on every translation.
2. **Hybrid `{"n","a","t"}` Source-Anchor Lock + zero-token `MergeFixer` heuristic fallback** — Pros: forces the model to echo a compact 4–6 char / 2–3 word source anchor `"a"` verbatim before translating `"t"`, enabling deterministic O(N) `realignBySourceAnchors()` over `delta ∈ [-3..+3]` with **zero extra API calls** and exact `missingIndices` recovery; when `"a"` is absent/disabled, falls back to CJK-aware preserved tokens, sliding-window length cross-correlation (`detectLengthCorrelationShift`), and bounded full-span `[k..convergence]` (`<= 12` lines) cascade repair. Cons: ~4–6% extra prompt/output tokens when anchor lock is enabled (user-togglable via `yousub_source_anchor_lock`, default `true`).

**Resolution**: Option 2 chosen (`SOURCE_ANCHOR_LOCK_KEY = 'yousub_source_anchor_lock'`, Gemini structured `responseSchema` extended with `"a"` while remaining tolerant of providers omitting `"a"`). Wired `anchorRealignments`, `cascadeShifts`, and `retranslatedLines` end-to-end into `result.stats.verification`, `PipelineTelemetry`, and `src/debug/`. `MAX_LINES_PER_BATCH` (`50`) remains untouched per Rule 12.

**References**: `src/background/{translator-prompts,providers,merge-fixer,translator-failover,translator-quality,translator,service-worker}.js`, `src/shared/{constants,pipeline-telemetry}.js`, `src/debug/debug.js`.

---

### Decision 28 — 3-Mode Translation Source Selector (Ephemeral Per-Video `ai_video`) & YouTube Shorts Control Suite (Phase 94)

**Date**: 2026-11-24
**Status**: RESOLVED (developer-approved)

**Problem**: Users wanted explicit control over whether YouSub translates YouTube captions or runs Gemini direct audio/video transcription (`Auto` vs `Transcript only` vs `AI Audio/Video`), without accidentally burning Gemini video quota on subsequent videos. Separately, users requested (1) a live toggle to completely hide YouTube Shorts across Home/Search/Subscriptions/Sidebar/Recommendations while keeping direct `/shorts/<id>` links playable, and (2) an in-UI Shorts video quality selector for Desktop and Firefox Android.

**Options considered**:
1. **Persist `ai_video` globally in `storage.local` + redirect `/shorts/` pages automatically when Hide Shorts is on** — Pros: fewer state rules. Cons: silent Gemini quota drain across every subsequent video; breaks shared direct `/shorts/<id>` links.
2. **3-Mode Source Selector with ephemeral per-video `ai_video` override + Option A Hide-Only Shorts CSS filter + `MAIN`-world Shorts quality bridge with `/watch` mobile fallback** — Pros: `auto` and `transcript_only` persist safely, whereas `ai_video` resets automatically on navigation/leave and requires an active Google Gemini key; `html.yousub-hide-shorts` with `data-yousub-shorts-direct="true"` hides every Shorts shelf, nav tab, and card with zero reload while preserving direct `/shorts/<id>` playback; `main-world-resume.js` applies requested quality (`setPlaybackQualityRange`/`setPlaybackQuality`) with best-effort nearest-level clamping and a 1-tap `"Open as standard video (/watch)"` fallback for Mobile Web ABR limits. Cons: Mobile Web `m.youtube.com/shorts/` player APIs occasionally ignore programmatic quality hints (mitigated cleanly by the 1-tap `/watch` fallback).

**Resolution**: Option 2 chosen (`src/content/shorts-controller.js` initialized globally across all `*://*.youtube.com/*` routes, `YOUSUB_SHORTS_APPLY_QUALITY` in `src/content/main-world-resume.js`, `html.yousub-hide-shorts` in `src/content/overlay.css`, and `popupSourceSelector` / `shortsControls` toggles in `src/shared/feature-toggles.js`).

**References**: `src/content/{shorts-controller,main-world-resume,main,overlay.css}`, `src/shared/{constants,feature-toggles}.js`, `src/background/service-worker.js`, `manifest.json`.

---

### Decision 29 — Studio Neutral Design System (`ui-tokens.css`), Dark-Reader Shield, Persistent-DOM Mobile Drawer, 2s Reorder Engine & 7-Tab Left-Sidebar Options (Phases 95–98)

**Date**: 2026-11-24
**Status**: RESOLVED (developer-approved)

**Problem**: Across Milestones 1–9, YouSub accumulated inconsistent dark-slate palettes, decorative CSS gradients, `-webkit-background-clip: text` preview hacks, raw Unicode emojis instead of vector icons, blocking `window.alert()`/`confirm()` dialogs, an overloaded 500-line `Translation` Options tab, 13 stale raster preview PNGs (`assets/previews/feat-*.png`), a Mobile Drawer bug that wiped and rebuilt the entire DOM on every 3-second playback storage tick (killing input focus, slider drags, and scroll position), and broken subtitle/drawer readability whenever Dark Reader ran in `Filter`, `Filter+`, or `Dynamic` mode.

**Options considered**:
1. **Shadow DOM encapsulation + third-party UI framework / build step** — Pros: isolated CSS. Cons: violates zero-build-step Vanilla ESM architecture and breaks Light DOM `document.getElementById(...)` selectors and YouTube fullscreen player reparenting.
2. **Scoped `--ys-*` Studio Neutral Token System (`ui-tokens.css`) + Pure-SVG `ui-icons.js` + `DarkReaderShield` + Persistent-DOM Drawer + 2s Press-and-Hold `section-reorder.js` + 7-Tab Left-Sidebar Options** — Pros:
   - Zero build step, Light DOM preserved, zero gradients, zero `-webkit-background-clip: text`, zero native `alert()`/`confirm()`, and full Dark / Light / System (`yousub_appearance.uiTheme`) support across Popup, Mobile Drawer, Options, and Batch Inspector (`src/debug/`).
   - `DarkReaderShield` (`src/content/dark-reader-shield.js`) counter-inverts `Filter`/`Filter+` without double-inversion, strips `data-darkreader-inline-*` in `Dynamic` mode, and pairs with `--yousub-font-color` CSS variable (`!important`) on `#yousub-text-translated`.
   - Persistent `mountDrawerStructure()` + in-place section patching eliminates the 3s DOM wipe bug completely.
   - `initSectionReorder()` (`src/shared/section-reorder.js`) supports exact `2000ms` press-and-hold drag-and-drop (canceling cleanly on `> 8px` scroll movement) plus `Alt+ArrowUp`/`Alt+ArrowDown` keyboard reordering across Popup and Mobile Drawer.
   - Retiring all 13 `assets/previews/feat-*.png` files in favor of 15 inline vector-icon cards shrinks packaged release ZIPs from `90` → `77` files while splitting Options cleanly into 7 focused ARIA tabs (`Translation`, `Keys`, `Features`, `Appearance`, `Playback & Shorts`, `Bookmarks`, `About`) with 100% EN/JA locale parity (`306` keys each).

**Resolution**: Option 2 chosen across Phases 95–98 and permanently guarded by automated contract tests (`tests/unit/manifest-hygiene.test.js`).

**References**: `src/shared/{ui-tokens.css,ui-icons.js,section-reorder.js}`, `src/content/{dark-reader-shield.js,mobile-drawer.js,overlay.js,overlay.css}`, `src/popup/*`, `src/options/*`, `src/debug/*`, `_locales/{en,ja}/messages.json`, `manifest.json`, `tests/unit/manifest-hygiene.test.js`.

---

### Decision 30 — Anthropic Claude 5.5 Adaptive Thinking + JSON Schema (`output_config`), 24h Public Model Catalog Sync & Searchable Options Combobox

**Date**: 2026-11-27
**Status**: RESOLVED (developer-approved)

**Problem**:
1. Anthropic's Claude 5.5 generation (`claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`) removed sampling parameters (`temperature` throws `HTTP 400`) and keeps Adaptive Thinking always active (emitting `{ type: "thinking" }` at `data.content[0]` before `{ type: "text" }` at `data.content[1]`, causing `data.content?.[0]?.text` to fail with `Empty response text from provider`), while legacy built-in `claude-3-5-*` IDs were retired by Anthropic.
2. Native HTML `<datalist>` on Options `.model-select` filtered options strictly by `input.value`, hiding 100% of provider models whenever the field held default `'auto'`, and `updateRealtimeStatuses()` reassigned `apiKeys = keys` on `storage.onChanged`, detaching row closures so newly added Backup Keys reverted `Active Model:` to `auto (Primary)` and dropped edits.

**Options considered**:
1. **Minimal text-mode patch + static hardcoded model array** — Pros: small diff. Cons: misses Source-Anchor Lock JSON alignment on Anthropic and goes stale as providers ship new models.
2. **Option B: Full Anthropic `output_config` (`effort` + `json_schema` with `400` fallback) + 24h CORS Model Catalog Sync (`crosstrans /v1/config`, `credentials: 'omit'`) + Searchable `.model-combobox` + In-Place `apiKeys` Sync** — Pros: enables hybrid `{"n","a","t"}` Source-Anchor Lock on Anthropic (`additionalProperties: false`, no unsupported `minItems`/`maxItems`) with automatic retry safety for older proxies, keeps core rotation pools curated while refreshing the full provider dropdown catalog every 24h without new `host_permissions` or secrets in `src/`, reveals all models immediately even when `Model` is `'auto'`, and preserves live row object references across `storage.onChanged`.

**Resolution**: Option 2 chosen across `src/shared/{constants,providers-registry,remote-models}.js`, `src/background/{providers,translator-prompts,service-worker}.js`, and `src/options/{options.html,options.css,translation-row.js,tab-translation.js}`.

**References**: `src/shared/providers-registry.js`, `src/shared/remote-models.js`, `src/background/providers.js`, `src/background/translator-prompts.js`, `src/options/translation-row.js`, `src/options/tab-translation.js`.

---

### Decision 31 — Mobile Status Toast Portal, Segmented `"Source"` Chips (Option 3) & Opportunistic On-Device `LanguageDetector` (D8)

**Date**: 2026-12-03
**Status**: RESOLVED (developer-approved)

**Problem**:
1. **Unclickable Resume toast buttons on Firefox for Android (`m.youtube.com`)**: `#yousub-overlay` (which hosted `#yousub-status-container` and the Playback Resume quick-jump buttons `0:00`, `Last`, `Last Active`, `Furthest`, `✕`) was mounted inside `#movie_player` at `z-index: 60`. On `m.youtube.com`, `#player-control-container` / `ytm-custom-control` sits in a higher sibling stacking context above `#movie_player`, intercepting every tap before it could reach `.yousub-status-btn`, while `.yousub-status-msg` also lacked `touchstart`/`touchend` `stopPropagation()`.
2. **Firefox Mobile `"Source"` `<select>` freeze & flicker**: On GeckoView, native `<select>` delegates to Android's `PromptDelegate` (`SelectChild.sys.mjs`), whose `MutationObserver` tears down/rebuilds the native picker dialog on any child `<option>` DOM mutation. Periodic `1.5s` `openLiveTimer` and `3s` playback storage ticks triggered double `syncSubtitleSection()` calls and unconditional `aiOpt` / `addonHost.replaceChildren()` mutations.
3. **DEFERRED D8 (`src === 'auto'`)**: Multi-track videos fell back to `sourceLang = 'auto'` via `deriveSourceLang()`, bypassing on-device `Translator` rough back-translation even when Chrome's on-device `LanguageDetector` API is available.

**Options considered**:
1. **In-place `z-index` bump + keep native `<select>` + retire D8** — Pros: minimal diff. Cons: cannot escape `#movie_player`'s sibling stacking context on `m.youtube.com`, still vulnerable to GeckoView `<select>` prompt teardown, and leaves multi-track Chrome videos without on-device detection.
2. **Top-level Fixed Status Portal (`#yousub-status-portal`) on Mobile + 1-Tap Segmented `"Source"` Chips + DOM Diff/Focus Guards (Option 3) + Opportunistic On-Device `LanguageDetector` (D8-A)** — Pros:
   - `#yousub-status-portal` mounts on `document.fullscreenElement || document.body` (`position: fixed; z-index: 2147482900`, just below `#yousub-mobile-fab-root` `2147483000`) with `fullscreenchange` reparenting, `DarkReaderShield`, full `click`/`pointerdown`/`mousedown`/`touchstart`/`touchend` isolation, and `min-height: 34px` touch targets, while keeping `#yousub-overlay` subtitles inside `#movie_player`.
   - 1-tap Light-DOM segmented chips (`#ys-drawer-source-chips`: `Auto` · `Transcript` · `AI Video`, zero `innerHTML`) bypass GeckoView's native `<select>` prompt IPC completely; paired with DOM diff-guards (`popup.js` + `mobile-drawer.js`), active-`<select>` focus guards, `openLiveTimer` pause while a `<select>` is focused, single-pass `syncDrawerContent()`, and `buildToolsSignature()` in `syncToolsSection()`.
   - Opportunistic `LanguageDetector` (`availability() === 'available'`, cached `create()` promise, 20-line / 1000-char sample, `confidence >= 0.7`, rejecting `'und'` and same-as-target results, zero in-path downloads, fail-open all-null) closes D8 cleanly with zero network egress or Firefox impact.

**Resolution**: Option 2 chosen and shipped in `v0.3.1` (`870/870` tests across `60` suites, Chrome Web Store `PENDING_REVIEW`, Firefox AMO `Version ID 6800828`).

**References**: `src/content/{overlay.js,overlay.css,mobile-drawer.js,main-world-translator.js}`, `src/popup/popup.js`, `src/background/translator-quality.js`, `DEFERRED.md`.

---

### Decision 32 — Mobile Web Transcript Client Override (`MWEB` → `WEB`), YouSub-UI Exclusion in the DOM Fallback & Extractor Diagnostics (Hotfix v0.3.2)

**Date**: 2026-12-18
**Status**: RESOLVED (developer-approved)

**Problem**:
1. **Every transcript request failed on `m.youtube.com`**: the MAIN-world extractor sent YouTube's own page context (`ytcfg.get('INNERTUBE_CONTEXT')`) to `/youtubei/v1/get_panel`. On mobile web that context is the `MWEB` client, and `get_panel` answers **HTTP 400 `FAILED_PRECONDITION`** for it on every video that has captions. The identical request with `clientName: 'WEB'` answers 200 with the full transcript (19/19 videos, with and without cookies, with the real Firefox for Android user agent, and on a Firefox for Android 162 emulator through the extension's own XHR path). The Phase 81 unit test deleted `ytcfg` and mocked 200 for every request, so the bug never surfaced in CI.
2. **Self-click on YouSub's own UI (v0.3.1 regression)**: after the 400, the DOM fallback searched for a "Transcript" button by aria-label/text and matched the drawer's `Transcript` source chip (`.yousub-drawer-source-chip`), clicked it, started a second pipeline and persisted `yousub_source_mode = 'transcript_only'`. Each run then waited about 10 s for segments that never appear; the user saw `NO_SUBTITLES_TRANSCRIPT_ONLY` on every video.
3. **No evidence in the logs**: the HTTP status of the failed call was not logged anywhere, so the failure could not be diagnosed from an exported log.

**Options considered**:
1. **`WEB` client only for the transcript panel calls, only when the page client is `MWEB`** — Pros: smallest change that fixes the 400; `/player` and all other requests keep the page context; `ytcfg` is never mutated (deep clone). Cons: relies on an undocumented endpoint accepting a client that differs from the page; YouTube could reject it later (no workaround then, see rejected alternatives).
2. **`WEB` client for every non-`WEB` page client (for example `music.youtube.com`)** — Pros: covers hosts that may have the same problem. Cons: those hosts were never tested; wider blast radius.
3. **No change; developer finds another path** — for example capturing the player's own `timedtext` request (which carries a PO token). Cons: large, fragile, and leaves every phone broken meanwhile.
4. **Chip self-click**: (a) exclude YouSub UI only; (b) exclude YouSub UI and skip the DOM fallback on `m.*` hosts.

Alternatives measured and rejected on mobile web: `/next` with `MWEB` (no transcript panel params), `get_transcript` with `MWEB` (400), the DOM "Show transcript" button (not rendered on `m.youtube.com`), `timedtext` without a PO token (200 with an empty body).

**Resolution**: Option 1 + 4(b), chosen by the developer.
- `buildTranscriptContext()` deep-clones the page context and maps `MWEB` → `WEB` (`TRANSCRIPT_CLIENT_OVERRIDES`); `X-YouTube-Client-Name` follows the body client (`WEB` = 1, `MWEB` = 2).
- `isElementUsable()` rejects every element inside a `[id^="yousub-"]` root. Class names are deliberately not used: YouSub toggles `yousub-*` classes on `<html>`, so a class selector would match every element.
- The DOM fallback is skipped on `m.*` hosts (YouTube has no transcript button there).
- Every extractor result carries `diagnostics` (`host`, `pageClient`, `transcriptClient`, `strategy`, `domFallback`, `calls[]` with endpoint/status/ms/client). `main.js` logs one `Extractor` JSONL entry per attempt: INFO on success, WARN on an empty result whose calls all succeeded, ERROR when a call failed (ERROR also persists in `yousub_error_logs` across browser restarts). The trace is stored in `yousub_pipeline_<videoId>.error.extractor`.
- Rejected: option 2 (untested hosts), option 3 (no fix for users), option 4(a) (still wastes seconds searching a DOM that has no transcript button).

**References**: `src/content/main-world-extractor.js` (`TRANSCRIPT_CLIENT_OVERRIDES`, `buildTranscriptContext`, `isYouSubUiElement`, `isMobileWebHost`, `createDiagnostics`), `src/content/subtitle-extractor.js`, `src/content/main.js` (`summarizeExtractorDiagnostics`, `logExtractionResult`), `tests/unit/mobile-youtube-compat.test.js`, `tests/unit/main-world-extractor.test.js`.

### Decision 33 — Error Surfaces on Touch Devices: the Toast Owns Retry / Dismiss, the Stage Pill Is Passive (Hotfix v0.3.2)

**Date**: 2026-12-18
**Status**: RESOLVED (developer-approved, option C)

**Problem**: On Firefox for Android an error could not be retried or closed (TODO bug 2). The stage pill showed a `Retry` chip, but the pill sits in a `pointer-events: none` overlay, so a tap went to the YouTube player; the ERROR pill never hid itself. The translation failure toast auto-hid after 20 s with no close button, exceptions inside a run stopped the spinner with no message, and the only way out was toggling translation off and on.

**Options considered**:
1. **A — Retry + ✕ on the toast only** — Pros: smallest change. Cons: the pill could still stay on screen on some error paths.
2. **B — Make the pill interactive** (Retry/✕ on the pill, pill moved to the top layer on mobile) — Pros: one surface. Cons: most complex; duplicates the toast controls; fights YouTube's own control layer for touches.
3. **C — Toast Retry + ✕, ✕ also clears the pill, the ERROR pill hides after 8 s, every error path gets a dismissible toast** — Pros: the toast already receives touches on mobile (status portal, Decision 31); one place for actions; the pill can never get stuck. Cons: two phases of work; the pill no longer hints at Retry.

**Resolution**: Option C, chosen by the developer.
- The stage pill is a passive status indicator: no future chip on ERROR, `Extract ✗` when nothing was extracted, auto-hide after `STAGE_PILL_ERROR_HIDE_MS` (8 s; COMPLETE keeps 2.5 s).
- Error toasts own the actions. `no-subtitles` (Retry except for live streams), `translation-failed` (sticky, Retry) and `pipeline-error` (exceptions, sticky, Retry) all have ✕; `Overlay.showStatus(..., { onDismiss })` lets ✕ clear the pill as well. The partial-failure notice gets ✕ but no Retry, because the partial result stays on screen.
- Retry restarts the pipeline for the same video (same path as the drawer button) only while the user is still on that video and no other run is active. A new run removes stale error toasts and the pill. A superseded run never shows its late errors (generation checks after every `await` that can end in an error toast, and in the exception handlers).
- Rejected: A (pill could still get stuck), B (complexity, duplicated controls, touch conflicts with the YouTube player).

**References**: `src/content/overlay.js` (`updateStagePill`, `STAGE_PILL_ERROR_HIDE_MS`, `showStatus` `onDismiss`), `src/content/main.js` (`createPipelineRetryAction`, `clearPipelineErrorUi`, `dismissPipelineError`, `showPipelineCrashToast`), `tests/unit/overlay.test.js`, `tests/unit/main.test.js` (`error toast Retry & dismiss (hotfix v0.3.2 H3)`).

### Decision 34 — SyncEngine Follows a Replaced `<video>` Element (Hotfix v0.3.2)

**Date**: 2026-12-18
**Status**: RESOLVED (developer-approved, option A)

**Problem**: Measured on Firefox for Android 162: after a full page load `m.youtube.com` renders a placeholder `<video>` (readyState 0, no `src`). The first tap on play removes it and inserts a new element; pause/play, seek, SPA navigation and fullscreen keep the element (ads and quality changes not measured). `VideoBinder` binds once, so a pipeline started before the first play (Translate tapped first, or auto-start from cache on page load) translated everything but rendered nothing: `SyncEngine` stayed bound to the removed element and its Phase 50.7 guard skips hidden elements. The seek-priority listeners and the Gemini fallback scheduler held the same stale element.

**Options considered**:
1. **A — SyncEngine follows the player's new video** — a capture-phase document listener for `playing`/`timeupdate` adopts another video when the bound one is gone or hidden. Pros: one place covers all six `VideoBinder.bind` call sites and later swaps; translated lines are kept. Cons: must filter unrelated videos (inline previews, another page's video).
2. **B — VideoBinder re-invokes its callbacks on a swap** — Pros: generic. Cons: the callbacks restart `SyncEngine` with the entries captured at bind time (translations streamed since then would be lost); six call sites to audit; highest risk.
3. **C — Bind only after the first `playing` event** — Pros: simple. Cons: covers only the measured first-play swap, not swaps at other moments.

**Resolution**: Option A, chosen by the developer.
- `SyncEngine.start()` registers capture-phase `playing`/`timeupdate` listeners on `document` (media events do not bubble but do pass the capture phase); `stop()` removes them.
- Adoption requires all of: the event target is another `<video>`; the bound video is disconnected or has no layout size; the new video has a layout size and sits inside a YouTube player root (`#movie_player`, `.html5-video-player`, `#player-container-id`, `#shorts-player`, `ytd-shorts`, `ytd-reel-video-renderer`); the page video id (`v` parameter, or the `/shorts/` or `/live/` id) is unchanged since `start()`. A follow therefore never crosses into another video (Shorts swipe, SPA navigation): the PageDetector leave/enter path restarts the pipeline there.
- `SyncEngine.onVideoChange(listener)` lets the other consumers of the bound element follow: the streaming seek-priority listeners (`requestTranslationStreaming`) and the Gemini fallback scheduler (`setVideoElement`). Each unsubscribes when its run ends.
- Every follow writes an INFO `SyncEngine` JSONL entry (`videoKey`, `previousConnected`).
- Rejected: B (loses streamed translations, six call sites), C (partial coverage).

**References**: `src/content/sync-engine.js` (`onDocumentMediaEvent`, `adoptVideo`, `onVideoChange`, `getVideo`), `src/content/gemini-fallback-scheduler.js` (`setVideoElement`), `src/content/main.js` (`requestTranslationStreaming`, `startGeminiVideoFallback`, `stopActiveGeminiFallback`), `tests/unit/sync-engine-follow.test.js`, `tests/unit/gemini-fallback-scheduler.test.js`, `tests/unit/main.test.js` (`replaced <video> wiring (hotfix v0.3.2 H4)`).

### Decision 35 — End-to-End Harness on Real Firefox over the Remote Debugging Protocol (Hotfix v0.3.2)

**Date**: 2026-12-18
**Status**: RESOLVED (built under the developer's request to create missing tests and logs and to test on an emulator; the tool choice below was Claude's and can be revisited)

**Problem**: H1–H4 only appeared in a real Firefox for Android on `m.youtube.com`. The jsdom unit tests could not catch them: the Phase 81 extractor tests used a mocked `get_panel` response that YouTube never returns to the `MWEB` client, and jsdom has no layout, no touch dispatch and no `<video>` swap. A repeatable test was needed that installs the packaged build, taps the real controls, plays a real video and reads the extension's own JSONL logs, on an emulator now and on the developer's phone later.

**Options considered**:
1. **A — `web-ext run -t firefox-android` plus manual checks** — Pros: official Mozilla tool; installs and live-reloads the add-on on a device. Cons: it does not drive the page or assert anything; adds a large dev-dependency tree.
2. **B — WebDriver (geckodriver) or Appium** — Pros: standard automation APIs and reporters. Cons: extra binaries pinned to Firefox versions and the Marionette setup on the device; reading the add-on's background page (`storage.session` logs) is outside WebDriver, so a second channel would still be needed.
3. **C — A small Firefox Remote Debugging Protocol (RDP) client in the repository** — Pros: no new dependency (Node built-ins and the existing `adm-zip`); the protocol `about:debugging` and `web-ext` use, reachable on Android through `adb forward` and on desktop through `-start-debugger-server`; one channel installs the temporary add-on, evaluates in the page and in the add-on's background page. Taps on Android go through `adb input tap`, so real touch dispatch and hit testing are exercised. Cons: RDP is not a stable public API (verified on Firefox 160 and 162; actor names or packets may change); about 2,200 lines to maintain; the scenarios depend on live YouTube and a live provider, so they cannot run in `npm run verify`.

**Resolution**: Option C.
- `tests/e2e/run.js` + `tests/e2e/lib/*`: four scenarios (`translate-and-render`, `autostart-from-cache`, `no-subtitles-retry-dismiss`, `invalid-key-retry-dismiss`) assert outcomes the user sees (pill text, toasts, hit-testable buttons, rendered subtitle) and the extension's own log entries (`Extractor` diagnostics, the `SyncEngine` follow entry).
- Every tap is preceded by an `elementFromPoint` hit test at the tap point; a covered or untouchable control fails the run.
- Logs follow Rule 9: `logs/e2e-latest.json` (summary with expected/actual per assertion), `logs/e2e-latest.jsonl` (events), `logs/e2e/<runId>/` (events, the extension's `yousub_session_logs` per scenario, screenshots and page state on failure); the last 10 runs are kept.
- Safety: an Android serial is required and no other device is touched; keys come only from the named `.env` lines (`API_GROQ_1`, `API_GROQ_2`, optionally `API_CLAUDE_1`); key values are redacted from all output; keys are removed from the add-on storage after the run; desktop runs use a throwaway profile that is deleted afterwards.
- Kept out of `npm run verify` (device, network, YouTube and provider quota dependent); run at milestones and before a release (`npm run e2e:android -- --serial <serial>`, `npm run e2e:desktop`). The pure parts (framing, `.env` parsing and redaction, geometry, waits, report rotation) are unit-tested in `tests/unit/e2e-harness.test.js`.
- Rejected: A (no assertions), B (extra binaries and still a second channel for the add-on logs).

**References**: `tests/e2e/README.md`, `tests/e2e/run.js`, `tests/e2e/scenarios.js`, `tests/e2e/lib/`, `tests/unit/e2e-harness.test.js`, Decisions 32–34.

### Decision 36 — Pre-Existing Vietnamese-Language Literals Stay as a Documented Exception (Hotfix v0.3.2)

**Date**: 2026-12-21
**Status**: RESOLVED (developer decision)

**Problem**: The working rules say code, comments, tests and docs are written in English or Japanese only. The repository already holds Vietnamese-language literals written before that rule (listed under D16): YouTube UI label matching in `src/content/main-world-extractor.js` and a category name in `src/shared/video-context.js`, example placeholders in `src/options/options.html` and `_locales/en/messages.json`, Vietnamese translation fixtures in 8 files under `tests/unit/`, the store showcase `assets/store/showcase.html`, and quotes in `CHANGELOG.md`, `YOUSUB_DESIGN_DECISIONS.md` and `ISSUE.md` (`ISSUE.md` was removed on 2026-12-21). Several are functional: the extractor recognizes YouTube's Vietnamese interface labels, and Vietnamese is a supported target language.

**Options considered**:
1. **A — Keep them as a documented exception** — Pros: no behavior change; label matching for users with a Vietnamese YouTube interface keeps working; tests keep covering Vietnamese as a target. Cons: the files still contain Vietnamese text.
2. **B — Rewrite them as `\u` escape sequences** — Pros: same behavior, no Vietnamese letters in the source. Cons: unreadable data, churn in many files and tests, no functional gain.
3. **C — Remove them** — Pros: the rule holds literally. Cons: breaks label matching for Vietnamese YouTube interfaces and drops test coverage for a supported target language.

**Resolution**: Option A, chosen by the developer. The exception covers only the existing literals listed above, which are functional data, fixtures or historical quotes. Everything newly written (code, comments, tests, docs, commits) stays English or Japanese, and the pre-commit scan applies to added lines. Do not propose B or C again unless the developer asks.

**References**: `DEFERRED.md` (D16 tombstone), `src/content/main-world-extractor.js`, `src/shared/video-context.js`.

---

### Decision 37 — A Stopped Translation Run Is Not a Result (Hotfix v0.3.2, D12 b)

**Date**: 2026-12-21
**Status**: RESOLVED (developer decision)

**Problem**: When the external signal stopped a run while the batch loop waited between two batches (the port disconnects on navigation or when a new run replaces it; the force timeout also aborts), `_translateInternal` broke out of the loop with batches still `PENDING`. No range was marked failed, so the sweep had nothing to do, and the run returned `success: true` with `null` lines. The streaming path cached it with `Cache.set`, and every later view served those lines untranslated until the 30-day TTL ran out. Entries written that way may already exist on users' devices.

**Options considered**:
1. **Success only when every batch is `DONE`; a stopped run returns `ABORTED`** — Pros: states the real invariant instead of inferring it from failed ranges; also covers any other path that leaves a batch unprocessed. Cons: a new failure reason (only the service worker sees it; the port is already gone).
2. **Mark pending batches as failed ranges when the loop breaks** — Pros: reuses `INCOMPLETE_AFTER_SWEEP`. Cons: mislabels a stop as a translation failure, and the sweep is skipped on abort anyway.
3. **Cache guard only** — Pros: one place. Cons: the run would still report success and `COMPLETE` to telemetry.
For old entries: (a) treat an entry with missing lines as a miss on read, or (b) guard writes only.

**Resolution**: Option 1 plus a write guard and a read guard, with (a) for old entries (developer's choice).
- `translator.js`: `succeeded = anyBatchSucceeded && every batch DONE`; when the run was aborted the reason is `ABORTED` (it takes precedence over `INCOMPLETE_AFTER_SWEEP`). An aborted run writes **no terminal telemetry stage**: not `COMPLETE` (it is not), and not `ERROR` (nothing failed, and a replacement run or the force-timeout snapshot may own the video by then). This matches the Gemini fallback path, which skips the `ERROR` stage for `ABORTED`. It logs `[ABORTED] Run stopped with N of M batch(es) not translated.` A stop after the last batch keeps the finished result.
- `cache.js`: `Cache.set` refuses a translation with `null`/`undefined` lines (one place for both service-worker callers). `Cache.get` treats such an entry as a miss and removes it with its metadata, like an expired or old-schema entry; the video is translated once more. `hasAnyForVideoTarget` still reads only the metadata index (by design it does not open entries), so a damaged entry can trigger one auto-start, which then translates again. An empty string remains a valid line.
- Rejected: option 2 (wrong label) and option 3 alone (wrong result and telemetry).

**References**: `src/background/translator.js`, `src/background/cache.js`, `tests/unit/translator-translate.test.js`, `tests/unit/cache.test.js`, `DEFERRED.md` (D12).
---

### Decision 38 — A Key the Provider Rejects Is Skipped for the Rest of the Run; Streaming Errors Carry the HTTP Status (Hotfix v0.3.2, D18)

**Date**: 2026-12-21
**Status**: RESOLVED (developer decision)

**Problem**: One invalid Groq key was sent 27 requests in 4.4 s per run (E2E on the Galaxy S24 FE and desktop): model rotation lists the key as 3 key/model entries, and every step tried all of them: the context summary (3), the 2 batches (6) and 3 sweep rounds over both failed batches (18). A 401 is not transient, so `callProviderWithRetry` did not retry inside one request; the count came from the model fallback and the sweep. The circuit breaker could not help, because `getValidKeys()` filters keys once per run. Separately, `chatStream` errors had no `statusCode`, so in streaming mode no status-based rule (429 cooldown, 413 split, 5xx retry) ever applied.

**Options considered**:
1. **Per-run list of rejected keys; 401 = whole key, 403 = that model** — Pros: a bad key costs one request; a key blocked for one model keeps its other models. Cons: one more option threaded through the failover.
2. **401 and 403 both reject the whole key** — Pros: simpler. Cons: Groq and Anthropic also answer 403 for a single model the key may not use, so working models would be lost for the run.
3. **Re-check the circuit breaker before each batch** — Pros: reuses `HealthManager`. Cons: needs 10 failures first, and mixes a temporarily unhealthy key with an invalid one.
For streaming: (a) read 401/403 from the error text only, or (b) return `statusCode` from `chatStream` like `chat`.

**Resolution**: Option 1 with (b), both chosen by the developer.
- `createKeyRejections()` in `translator-failover.js`, created per run in `_translateInternal` (run scope: a Retry after fixing the key starts clean). Consumers: the context summary, the top of `tryKeyForBatch` (returns `rejected` without a request), the batch loop (stops sending when every key is rejected; the unsent batches keep their original text and count as failed) and the sweep (skipped). The failure reason and the toast lines stay as before: rejected slots carry the provider's message.
- `chatStream` returns `statusCode` and `retryAfterMs`; in streaming mode (OpenRouter, Ollama) 429, 413 and 5xx are now handled as in non-streaming mode.
- Limits: Gemini answers an invalid key with HTTP 400, which this rule does not treat as a rejection (documented rather than widening the rule to 400). `HealthManager` now records an invalid key once per run instead of up to 27 times, so its circuit breaker opens only after several runs; each such run costs one request and shows the provider's 401.
- Rejected: option 2 (loses working models) and option 3 (too slow to react, wrong signal).

**References**: `src/background/translator-failover.js`, `src/background/translator.js`, `src/background/providers.js`, `tests/unit/translator-translate.test.js`, `tests/unit/translator-advanced.test.js`, `tests/unit/providers.test.js`, `tests/e2e/scenarios.js` (`invalid-key-retry-dismiss`), `DEFERRED.md` (D18).

### Decision 39 — E2E harness: when a pipeline counts as finished

**Date**: 2026-12-21
**Status**: RESOLVED

**Problem**: the E2E harness judged the end of a pipeline only by the stage pill ("Synced N cues") or a pipeline error toast. The COMPLETE pill hides itself after 2.5 s, and a translation loaded from cache completes about 0.6 s after the page starts, so the harness's first poll sometimes came after the pill had hidden. That made `autostart-from-cache` fail about 1 run in 5 and was recorded as a product defect (D19).

**Options considered**:
1. **Keep the COMPLETE pill on screen longer** — Pros: the harness stays as it is. Cons: changes what users see to suit a test; any fixed delay can still be missed by a slow poll.
2. **Watch the pill from inside the page** (a MutationObserver that records it) — Pros: sees every pill. Cons: the observer can only be installed after the page loads, which can already be after the pill.
3. **Also read the pipeline telemetry snapshot** (`yousub_pipeline_<videoId>`, which stays after the pill hides) — Pros: no product change; the snapshot is what the pill is drawn from. Cons: an older snapshot of the same video could end the wait, so it must be tied to this run.

**Resolution**: option 3. `waitForPipelineEnd({ videoId, after })` accepts the pill, a new error toast, or a COMPLETE/ERROR snapshot newer than `after` (the snapshot time read before the run; if it cannot be read, `after` is infinite and only the pill counts). `autostart-from-cache` then checks in the session log that this page load found the cache and started the pipeline, and that a snapshot end was written after this page load was entered. A negative control (translation off, cache present) still fails. Options 1 and 2 were rejected for the reasons above.

**References**: `tests/e2e/lib/yousub.js` (`pipelineEndedOnPage`, `isNewTerminalSnapshot`, `summarizeSnapshot`, `lastPageLoad`), `tests/e2e/scenarios.js`, D19 in `DEFERRED.md`, runs `20261221-032032-android`, `20261221-033128-android`, `20261221-034027-android`.

### Decision 40 — Store releases are submitted from the developer machine; no `v*` tag is pushed

**Date**: 2026-12-21
**Status**: RESOLVED

**Problem**: `.github/workflows/release.yml` runs on `workflow_dispatch` and on every pushed `v*` tag. On a tag push the `dry_run` input is empty, so the job calls `scripts/publish.js` without `--dry-run` and publishes for real. A tag pushed after a local publish would submit the same version a second time. No release has been tagged so far.

**Options considered**:
1. **Publish locally, no tag** (`npm run publish:firefox`, then `npm run publish:chrome`) — Pros: a deliberate step with the `.env` credentials; one store at a time, so a Chrome failure does not skip Firefox; the uploaded ZIPs are the ones built and checked on `master` right before. Cons: git history has no release tags.
2. **Push a `v*` tag and let CI publish** — Pros: a clean CI build; tags mark releases. Cons: the store credentials must be stored as GitHub secrets (not checked); publishing starts from a push instead of a deliberate command.
3. **Publish locally, then tag** — Pros: release tags in history. Cons: the tag push runs `release.yml` and publishes again, unless the tag trigger is removed or made a dry run first.

**Resolution**: option 1, the practice since the first store release, confirmed by the developer at the `v0.3.2` release (2026-12-21). The release commit is recorded in `CHANGELOG.md` and `ROADMAP_DONE.md` instead of a tag. If tags are wanted later, first make a tag push a dry run in `release.yml` (or drop the tag trigger); that is option 3.

**References**: `.github/workflows/release.yml`, `scripts/publish.js`, `package.json` (`publish:*` scripts), `CHANGELOG.md` `[0.3.2]` "Release — merged, pushed and submitted to the stores".

### Decision 41 — While an ad plays, the player's time is not the video's time (D10)

**Date**: 2026-12-23
**Status**: RESOLVED (the developer approved doing D10; the option was Claude's choice and can be revisited)

**Problem**: YouTube plays video ads in the same `<video>` element as the video. YouSub drew subtitles over ads, saved ad times as the watch position, and its auto-resume sought the ad. Measured on www.youtube.com (Firefox 162): the player has `ad-showing` and `ad-interrupting` during an ad and between two ads; `ad-created` stays afterwards; the element is reused; the classes go just before the element loads the video.

**Options considered**:
1. **One shared check (`isAdPlaying`), asked by every reader of the playhead** — Pros: one rule, no new listeners; `timeupdate` (about 4 per second) is enough. Cons: depends on YouTube's class names; a new reader must remember to ask.
2. **Pause `SyncEngine` and `PlaybackResume` from an observer on the player** — Pros: reacts at once. Cons: the player element is replaced on `m.youtube.com`; two states to keep in step.
3. **Compare the element's duration with the video's duration** — Pros: no class names. Cons: the duration is not known in time on in-page navigation.

**Resolution**: option 1, plus the clip check from option 3 only for the moment after the classes go. Subtitles hide during an ad; the status and messages stay. Jumps (auto-resume, or chosen by the user) wait for the end of the ad. If YouTube renames the classes, YouSub behaves as before `0.3.3`.

**References**: `src/content/ad-state.js`, `src/content/sync-engine.js`, `src/content/playback-resume.js`, `src/content/gemini-fallback-scheduler.js`, `src/content/main.js`, D10 in `DEFERRED.md`.

### Decision 42 — A stopped translation run gives up its video (D12 a, c)

**Date**: 2026-12-23
**Status**: RESOLVED (developer approval to fix D12)

**Problem**: a stopped run needs a moment to end. In that time a new request for the same video joined it and got `ABORTED`, and its late writes replaced the snapshot of the new run or `TRANSLATOR_FORCE_TIMEOUT`.

**Options considered**:
1. **Do not join a stopped run, and let only the current run write** — Pros: small, uses the abort signal that already exists. Cons: a run stopped in its very last step is translated again.
2. **Make the new request wait for the old run, then start** — Pros: never two runs. Cons: the user waits for work nobody needs.

**Resolution**: option 1. A joined request whose owner is stopped starts its own run. A finished result of a replaced run is still cached.

**References**: `src/background/translator.js` (`translate`, `emitTelemetry`), `src/background/service-worker.js`, D12 in `DEFERRED.md`.

### Decision 43 — Translation progress is a track above the progress bar plus one line of text (replaces the stage pill)

**Date**: 2026-12-23
**Status**: RESOLVED (developer's choice from 14 mock-ups)

**Problem**: the stage pill drew several rounded chips above the subtitles. It covered the picture, was hard to read, and showed internal terms.

**Options considered** (the main ones from the design workbook):
1. **B1: translated ranges on a thin track at YouTube's progress bar** — Pros: shows where the translation is ready, uses a place people already look at, covers almost nothing. Cons: depends on YouTube's layout.
2. **D1: a thin line on the top edge of the subtitle box, text only at the start and on errors** — Pros: no new element, independent of YouTube's layout. Cons: no information about positions.
3. **Keep the pill with a new style** — Pros: small change. Cons: still a box over the picture.

**Resolution**: option 1, with the model name in small text above the right end of the bar, as the developer asked. The element is a child of the player, not of `#yousub-overlay`, and stays passive (Decision 33). If the progress bar is not found or not on screen, it rests on the bottom edge of the player. On Shorts it sits on the top edge, because the title and YouTube's own bar take the bottom.

Second round on the same day, after the developer had tried it: 6 px, one block per batch with a gap, solid blue only for translated blocks, a moving light for the one at work. Keeping the track after the end was offered and declined: everything hides 2.5 s after the end.

**References**: `src/content/translation-progress.js`, `src/content/overlay.js`, `src/content/overlay.css`, `tests/unit/translation-progress.test.js`.

### Decision 44 — Claude's lines are shown while the batch is still being written (D24)

**Date**: 2026-12-23
**Status**: RESOLVED (developer's choice, option A)

**Problem**: a batch was shown only when all of it had arrived. Claude needs 10 s and more for 50 lines, so a short video seemed to be translated "all at once" after a long wait.

**Options considered**:
1. **A: stream Claude only** — Pros: fixes the reported case with little risk. Cons: other providers still show whole batches.
2. **B: stream every provider** — Pros: the same everywhere. Cons: every API has to be tested; Groq answers fast already.
3. **Smaller batches** — rejected: Rule 12.

**Resolution**: option A. The streamed lines are a preview: only a line whose source anchor matches is shown, the finished batch goes through the unchanged checks and replaces it, and only the finished batch is cached or counted as a result. A line can therefore change once.

**References**: `src/background/line-stream.js`, `src/background/providers.js` (`chatStream`), `src/background/translator-failover.js`, `src/background/translator.js` (`openLinePreview`), `src/content/sync-engine.js`.

### Decision 45 — Gemini video times are asked for as MM:SS, checked, and only then cached

**Date**: 2026-12-24
**Status**: RESOLVED (developer's choice: A, B and C together); B confirmed with the live API on 2026-12-24 (notation right, mostly whole seconds)

**Problem**: asked for seconds, Gemini can switch to minutes.seconds in the middle of an answer (`59.99`, then `1.01` for 1:01). Three minutes of subtitles were squeezed into four seconds, and the segment was cached as finished, so no new attempt could repair it.

**Options considered**:
1. **A: recognize and convert minutes.seconds** — Pros: no extra quota, repairs the known case completely. Cons: only this kind of error.
2. **B: ask for `MM:SS` text** — Pros: Gemini's own notation, treats the origin. Cons: possibly less exact below one second; needs a live check.
3. **C: check an answer before it is cached** — Pros: also stops unknown errors from becoming permanent. Cons: can cost more requests.

**Resolution**: all three. The conversion needs evidence in the lines themselves (a jump back, or lines far too short to be real), so plain seconds stay untouched. An unusable answer goes to the next model, at most 3 per segment. The health of the key is not reduced, because the key worked. Old cache segments are transcribed again only when they look unsound; dropping all of them would cost quota for good ones.

**References**: `src/background/subtitle-timing.js`, `src/background/video-transcriber.js` (`readGeminiVideoAnswer`), `src/background/cache.js` (`dropUnsoundWindows`), `src/content/gemini-fallback-scheduler.js`, Decision 17, [Gemini video understanding](https://ai.google.dev/gemini-api/docs/video-understanding).

### Decision 46 — The time a Gemini line is on screen is derived, not taken from the answer

**Date**: 2026-12-24
**Status**: RESOLVED

**Problem**: Gemini's times are mostly whole seconds and its line ends are often too early. Shown exactly from start to end, half of the lines were on screen for about one second, too short to read a translation.

**Options considered**:
1. **Longer times in the prompt** — Pros: no code. Cons: the model already ignores the 2-7 s it is asked for; costs new requests for every cached video.
2. **Correct the times before caching** — Pros: one place. Cons: later segments would merge with changed times; cached videos stay bad; every tuning of the numbers needs a new cache version.
3. **Derive the time on screen in the engine** — Pros: the cache keeps the facts; works for cached videos at once; easy to tune. Cons: a line can start up to 0.75 s after its speech.
4. **Join short lines into longer ones** — Pros: calmer. Cons: mixes speakers, because the answer does not name them.

**Resolution**: option 3, for lines marked `isAiGenerated` only. Numbers from the Netflix guides: 17 characters per second (Vietnamese and Latin scripts), 12 Korean, 9 Chinese, 7 Japanese (the guide for hearing-impaired viewers, because our lines are close to word for word), at most 7 s, gaps under 0.5 s closed. Educated guesses, chosen on the 98 real lines: at least 1.2 s, a hold of 1 s after the end (one unit of Gemini's precision) and a delay of at most 0.75 s (below the error of the start times). No line gets less time than it needs or than Gemini gave it, whichever is shorter.

**Not covered**: the reading time is not adapted to the playback speed; dialogue that is faster than 17 characters per second without a pause stays fast.

**References**: `src/content/cue-display-times.js`, `src/content/sync-engine.js`, `src/background/video-transcriber.js` (`separateLines`), Decision 45, Netflix [timing](https://partnerhelp.netflixstudios.com/hc/en-us/articles/360051554394-Timed-Text-Style-Guide-Subtitle-Timing-Guidelines), [general](https://partnerhelp.netflixstudios.com/hc/en-us/articles/215758617-Timed-Text-Style-Guide-General-Requirements) and [Vietnamese](https://partnerhelp.netflixstudios.com/hc/en-us/articles/220447048-Vietnamese-Timed-Text-Style-Guide) guides.
