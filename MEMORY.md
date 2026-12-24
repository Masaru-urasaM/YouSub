# AI Memory — YouSub Project

## Project Overview
**Status**: `v0.3.3` live on **Firefox Add-ons** (`addons.mozilla.org/addon/yousub/`, `yousub@xinh.tools`, Desktop + Android `>= 128.0`) and `v0.3.2` live on the **Chrome Web Store** (`jlpgmjpekhnlncfdkmddoienleiljehk`), checked 2026-12-23. `v0.3.3` was submitted for store review 2026-12-23 (AMO `6910522` approved the same day, Chrome Web Store `PENDING_REVIEW`): **1062/1062** tests across **67 suites**, ESLint `0`, Prettier clean, Chrome & Firefox `v0.3.3` ZIPs (`81` files, `0.81 MB`) `[VERIFY OK]`, E2E 4/4 on headless desktop Firefox and on the Firefox for Android emulator.
**Current Milestone**: `v0.3.4` (Gemini subtitles, Decisions 45 and 46) is built, not submitted; `v0.3.3` waits for the Chrome Web Store review.
**Last Updated**: 2026-12-24

## Implementation Log

> Condensed on 2026-12-21: one line per milestone. The full detail is in [`ROADMAP_DONE.md`](ROADMAP_DONE.md) and [`CHANGELOG.md`](CHANGELOG.md); git history keeps the long form of this file. New phases add one line here.

- **M1 MVP** (2026-04-03, Phases 1–10): MV3 skeleton, SPA navigation, video binding, transcript extraction, Lingva translation, overlay, sync engine.
- **M2 Features** (2026-04-03 → 04-04, Phases 12–22): transcript DOM scraping, Options + provider registry + BYOK keys, multi-provider engine with health/circuit breaker, dual subtitles, JSONL logging, caching, tests, Firefox/Edge.
- **M3 Robustness** (2026-04-06 → 04-09, Phases 23–48): packaging, translation stabilization, absolute IDs, ESM refactor, Trusted Types, service-worker lifecycle, anti-deadlock.
- **M4 Quality** (2026-04-10 → 04-25, Phases 50–60): Shorts, streaming (SSE), Ollama, security hardening, JSON output + MergeFixer, error/quota visibility.
- **M5–M6 + Post-M6** (2026-05-07 → 06-08, Phases 49, 51.1, 61–64): production bundling and log persistence, cascade-shift detection + RoughTranslator, Innertube caption fallback for Shorts, overlay resize/move, round-robin key groups + model rotation, streaming timeouts + completeness sweep.
- **M7 Professionalization** (2026-06-23 →, Phases 65–77): ESLint/Prettier/husky, test recovery, coverage ratchet, CI (`test.yml`), SPEC audit + README + LICENSE, `CLAUDE.md` as the single rules file (Rule 12/13), repo hygiene, privacy policy + `data_collection_permissions`, translator refactor, a11y, EN/JA i18n. Tests 218 → 443.
- **Post-M7 DEFERRED D1–D7** (2026-06-25 → 06-30): `escapeHtml` extraction, providers timeout message, `ws` override, translator retry/parser split, D4 git-history scrub (see Lessons), D7 closed without CSS dedup. Tests → 468.
- **Privacy P0 + Phase B** (2026-06-30 → 07-06; `CHANGELOG.md`, Decisions 15–16): no Google Translate network fallback; on-device rough back-translation runs in the YouTube MAIN world and the service worker delegates to it. Tests → 521.
- **Technical-debt pass T1–T21 + `v0.2.5` hotfix + Phases 78–80 + Post-80** (2026-11-17 → 11-18; `CHANGELOG.md`): `npm audit` 0, `npm run test:log`, coverage 90 % lines, translator/options module splits; Groq model updates + Shorts fixes; Gemini URL fallback + SRT/VTT import; alignment overhaul, `SubtitleCoalescer`, seek-aware queue, `PipelineTelemetry` + Sparrow views; declarative `world: "MAIN"` silent extraction (Decisions 20–22). Tests → 683.
- **M8** (2026-11-18, Phases 81–85 + Post-85): Firefox for Android, Playback Auto-Resume suite (store, watchtime guard, toast, popup/options UI), `scripts/publish.js` + `release.yml`, first AMO approval (`v0.2.5`). Tests → 743.
- **M9 + `v0.2.6`/`v0.2.7`** (2026-11-19, Phases 86–91 + Post-M9): mobile drawer, sleep timer, labeled bookmarks, speed memory, A–B loop, smart auto-enable, style presets + glossary, usage stats, feature toggles, Bookmarks tab, 24h quota rotation, Furthest resume. Tests → 802.
- **M10 + `v0.2.8`–`v0.3.1`** (2026-11-24 → 12-03, Phases 92–99): per-video resume keys, source-anchor alignment, 3-mode source selector, Shorts controls, Studio Neutral UI, `v0.2.9` mobile hotfix, `v0.3.0` (Claude structured JSON, 24h Cloudflare model sync), `v0.3.1` (status toast portal, source chips, D8 `LanguageDetector`). Decisions 26–31. Tests → 870.
- **`v0.3.2` hotfix** (2026-12-18 → 12-21, H1–H11, R1–R4): `WEB` client for transcript calls on `MWEB`, the DOM fallback never clicks YouSub UI, touch-usable error toasts (Retry + ✕), `SyncEngine` follows a swapped `<video>`, E2E harness (`tests/e2e/`, emulator + phone + desktop), D11 force-timeout timer, D12 (b) stopped run is not a result, D18 rejected keys skipped, auto-start JSONL log (D19 was a harness race). Decisions 32–40. Tests → 977. Submitted 2026-12-21 (AMO `6897260`, CWS `PENDING_REVIEW`).
- **Post-release docs cleanup** (2026-12-21): `TODO.md`, `DEFERRED.md` (D20, D15 note), Decision 40, gate minimum `>= 977`; `ISSUE.md` removed; this file condensed; stale comments fixed; `claude-start.bat` untracked.
- **`v0.3.4`** (2026-12-24, not submitted): Gemini video timestamps are asked for as `MM:SS.s`, repaired and checked before caching (Decision 45, `src/background/subtitle-timing.js`); D21 resolved. Gemini lines stay on screen until they can be read (Decision 46, `src/content/cue-display-times.js`). 1103 tests.
- **`v0.3.3`** (2026-12-23, live on Firefox, in review on Chrome): ads recognized by `src/content/ad-state.js` (D10, Decision 41); stopped translation runs give up their video (D12 a/c, Decision 42); translation progress above YouTube's progress bar with the model name replaces the stage pill (Decision 43); 1062 tests. Claude's lines appear while the batch is still being written (D24, Decision 44).

## Lessons & Gotchas

- **Chrome Web Store "Yellow Argon"** (keyword spam): never stack several third-party provider brand names in the store listing description, default or localized.
- **`chrome.i18n`**: a `$INDEX$` substitution without a `placeholders` entry renders blank in Chrome; the messages use `{index}` tokens.
- **Translator tests**: mock the `providers.js` module, not `fetch` (`Providers.chat` returns `{ success, text }`).
- **Store privacy fields**: `data_collection_permissions` is `["websiteContent"]`, because the transcript is sent to the user's LLM provider.
- **Git history was rewritten once** (D4, 2026-06-25) to purge a private `.docx` and junk binaries; `*.docx`, `*.zip`, `*-original.png` and `tmp/` stay gitignored.
- **`tmp/cws-key.json`** is the Chrome Web Store service-account key (`CWS_SERVICE_ACCOUNT_PATH` in `.env`): never delete or commit it.
- **E2E devices**: AVD `yousub_fx_api35` on port 5556 (Firefox 162); `emulator-5554` belongs to another project. On the developer's phone use Firefox Beta only: the main Firefox holds the real YouSub and keys, and the harness refuses a Firefox with a permanently installed YouSub.
- **Releases**: `npm run publish:firefox`, then `npm run publish:chrome`, from the developer machine; never push a `v*` tag (Decision 40).
- **Rule 12**: `MAX_LINES_PER_BATCH` stays `50`.

## Key Concepts
- **Extraction**: Declarative `world: "MAIN"` silent Innertube (`/get_panel` → `/next` → `/get_transcript`, `WEB` client on `m.youtube.com`) first, resilient DOM scraping fallback with auto-close, timedtext XHR/background fetch, plus Gemini 240s URL multimodal & `.srt`/`.vtt` fallbacks.
- **Translation**: Seek-aware multi-provider LLM pipeline with context summary, JSON structured output (`{"lines": [{n, t}]}`), and `[HH:MM:SS]` fallback; a key rejected with 401 is skipped for the rest of the run (403: that model).
- **Alignment & Repair**: JSON key `"n"` index mapping (`_isIndexedJson` bypasses slot-shifting `buildRealignment`), semantic `SubtitleCoalescer` monotonic intervals, and on-device `RoughTranslator` (`MAIN` world delegate, zero third-party egress).
- **Cache**: Versioned (`CACHE_SCHEMA_VERSION = 2`) `(videoId, sl, tl)` + source-agnostic auto-start probe + `sl='gen'` generated cache, LRU (100 entries) / 30-day TTL; entries with untranslated lines are never stored and are dropped on read.
- **Telemetry & Logging**: `PipelineTelemetry` (`storage.session` + `storage.local` mirror) powering Sparrow SVG DAG views; `Logger` (`storage.session` 10K ring buffer + `ERROR` dual-write to `storage.local`); every auto-start step is logged.
- **Testing**: Jest unit tests (`npm run test:log` → `logs/jest-latest.*`); E2E harness on a real Firefox (`npm run e2e:android -- --serial <serial>`, `npm run e2e:desktop` → `logs/e2e-latest.*`, `tests/e2e/README.md`).
- **Build & Distribution**: Zero-build-tool packaging (`scripts/package.js`) with pre/post validation & metadata injection; store publishing with `scripts/publish.js` (CWS API v2 + AMO API v5). CWS Item ID: `jlpgmjpekhnlncfdkmddoienleiljehk`; AMO ID: `yousub@xinh.tools`.
