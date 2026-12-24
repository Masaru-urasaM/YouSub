# Changelog

All notable changes to the YouSub project will be documented in this file.

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [0.3.4] — 2026-12-24

**Release Summary**: subtitles made by Gemini for videos without captions (submitted to the stores for review on 2026-12-24: Firefox AMO Version ID `6917771`, Chrome Web Store `PENDING_REVIEW`). They no longer vanish after the first minute, and every line stays on screen long enough to be read.

### Release — pushed and submitted to the stores (2026-12-24)

**Changed**
- `d5c9d9b` pushed to `master`; GitHub CI green (run `51554516544`). No `v*` tag was pushed (Decision 40).
- Submitted `v0.3.4` with `scripts/publish.js`, Firefox first, then Chrome: Firefox AMO Version ID `6917771` (`listed`); Chrome Web Store upload `SUCCEEDED`, state `PENDING_REVIEW` (`DEFAULT_PUBLISH`). Release notes as in `scripts/amo-metadata.json`.
- The Chrome Web Store has published `0.3.3` at 100 % (checked before the submission); it stays live until `0.3.4` is approved.
- Status lines in `CLAUDE.md`, `README.md`, `YOUSUB_PROJECT_SPEC.md`, `ROADMAP.md`, `TODO.md` and `MEMORY.md`.

**Tests**: 1103/1103 (unchanged); both ZIPs `[VERIFY OK]` (83 files, 0.81 MB), built from `d5c9d9b` and compared with it file by file.

### `v0.3.4` — Gemini lines stay long enough to be read (Decision 46) (2026-12-24)

Reported by the developer after the hotfix below: lines were cut off, or appeared and slipped away.

**Cause** (measured on the 98 stored lines of the reported video)
- `gemini-2.5-flash-lite` writes most times in whole seconds, and two runs of the same video disagree by up to two seconds about the end of a line. 57 of 98 lines were on screen for less than 1.5 s, although a pause often followed.
- The engine hid a line exactly at that end.

**Added**
- `src/content/cue-display-times.js`: derives the time on screen from the time of the speech. A line stays until it can be read (17 characters per second, less for Chinese, Japanese and Korean) and up to 1 s after its end if there is room; the next line waits for it by 0.75 s at most; blanks under 0.5 s are closed; 7 s is the limit.
- Tests: `cue-display-times.test.js`, `sync-engine-display-times.test.js` and a transcriber case.

**Changed**
- `sync-engine.js` looks lines up by these times. The cache keeps the times of the speech, so videos that are already translated improve without a new request. YouTube captions and imported files keep their own times.
- Lines that start in the same second share the time up to the next line. Before, all but one of them were lost.
- Version `0.3.4` in `manifest.json`, `package.json`, `package-lock.json` and `src/shared/constants.js`; release notes in `scripts/amo-metadata.json`.

**Measured** (same 98 lines): median time on screen 1.1 s -> 2.0 s; lines under 1.2 s 50 -> 3; lines faster than 17.5 characters per second 52 -> 8. In return, 32 lines start later, by 0.14 s on average over all lines and 0.75 s at most. Played in an isolated Chromium with these lines, with and without the change: the display follows these times.

**Live check of Decision 45**: the answer of 2026-12-24 17:42 used `MM:SS.s` for all 62 lines, and the segment ran to its end (3:59) without a conversion. Only the first lines had real decimals.

**Fixed during implementation** (independent review, 7 findings)
- Of two lines in the same second, the second one would still have flashed by for half a second; they now share the time according to their length.
- A line held over the 240 s border could stay on screen when the next segment arrived late, and the last line could stay over the end screen.
- An answer of only three lines, all in the same second, was refused as impossible.
- Left as it is: five or more lines with exactly the same second inside a good answer are accepted and unreadable for that second (never seen in a real answer).

**Tests**: 1085 -> 1103 (68 -> 70 suites). Coverage 89.49 / 74.89 / 87.93 / 92.34. ESLint 0, Prettier clean, both `v0.3.4` ZIPs `[VERIFY OK]` (83 files, 0.81 MB). No E2E run with the harness: it has no Gemini key.

### [Hotfix] Gemini subtitles vanished after the first minute and could not be brought back (Decision 45) (2026-12-24)

Reported by the developer on a video without captions: the subtitles were right for a minute, then the box disappeared, and every new press of Translate showed it only for a moment.

**Cause** (read from the stored answer of that run and replayed)
- `gemini-2.5-flash-lite` wrote seconds up to `59.99` and then minutes.seconds (`1.01` for 1:01). 47 of the 57 lines ended up between 1 s and 4 s, so 1:00-4:01 stayed blank.
- The segment was cached as finished, so each further press loaded the same broken lines and asked Gemini for nothing.

**Added**
- `src/background/subtitle-timing.js`: recognizes minutes.seconds in the middle of an answer or from its start, converts it, and detects timing that cannot be real (five lines within one second).
- Tests: `subtitle-timing.test.js` (with the timestamps of the real answer) and new cases in the transcriber, cache, scheduler, service-worker and `main.js` suites.

**Changed**
- Gemini is asked for `MM:SS.s` text, its own notation for video time, instead of numbers of seconds. Checked with the live API on the same day (see above).
- An unusable answer (broken JSON, times outside the segment, impossible timing) is no longer taken for "no speech" and never cached. The next model is asked, with at most 3 unusable answers per segment; then the message names the segment and offers Retry AI. The time limit per segment is 185 s instead of 95 s, so that the second request is not cut off.
- Generated cache records carry a version. In older records, segments that are empty, squeezed or blank at the end are transcribed again once; sound segments and imported files are kept.
- A prefetch that failed runs again when playback enters its segment. Before, the segment stayed blank without a message.

**Fixed during implementation**
- The loading state stayed on when the current segment came from the cache, and the "transcribing" message stayed after a seek to a finished segment (D21).
- Independent review: a revoked spare key after unusable answers would have stopped the whole run as "invalid key"; a failed prefetch showed "Translation stopped" on the player; tokens of discarded answers were missing from the statistics.

**Measured**: the real answer now gives all 57 lines up to 3:56; the longest gap is 16 s instead of 181 s. In a stress check with about 48,000 generated answers in four notations, 2 were read wrongly, and both were rejected instead of cached.

**Tests**: 1062 -> 1085 (67 -> 68 suites). Coverage 89.42 / 74.83 / 87.86 / 92.29. ESLint 0, Prettier clean, both ZIPs `[VERIFY OK]` (82 files, 0.81 MB). No E2E run: the harness has no Gemini key.

## [0.3.3] — 2026-12-23

**Release Summary**: ad awareness and translation progress (submitted to the stores for review on 2026-12-23: Firefox AMO Version ID `6910522`, Chrome Web Store `PENDING_REVIEW`). Subtitles, saved positions, bookmarks and playback speed are no longer disturbed by YouTube's video ads; a thin line above YouTube's progress bar shows which parts are translated and by which model; Claude's lines appear while the model is still writing; turning Translate off and on again quickly starts a fresh run.

### Release — pushed and submitted to the stores (2026-12-23)

**Changed**
- `710bc1e` pushed to `master`; GitHub CI green (run `51259558750`). No `v*` tag was pushed (Decision 40).
- Submitted `v0.3.3` with `scripts/publish.js`, Firefox first, then Chrome: Firefox AMO Version ID `6910522` (`listed`, `unreviewed`, Firefox and Firefox for Android `>= 128.0`); Chrome Web Store upload `SUCCEEDED`, state `PENDING_REVIEW` (`DEFAULT_PUBLISH`; `0.3.2` stays live at 100 % until approval). Release notes as in `scripts/amo-metadata.json`.
- Firefox Add-ons approved `0.3.3` on 2026-12-23 (`6910522`, `public`); the Chrome Web Store still served `0.3.2` at that check.
- Status lines in `CLAUDE.md`, `README.md`, `YOUSUB_PROJECT_SPEC.md`, `ROADMAP.md`, `TODO.md` and `MEMORY.md`.

**Tests**: 1062/1062 (unchanged); both ZIPs `[VERIFY OK]` (81 files, 0.81 MB), built from `710bc1e` and compared with it file by file.

### `v0.3.3` — Claude lines appear while the batch is still being written (D24, Decision 44) (2026-12-23)

Option A (Claude only), chosen by the developer.

**Added**
- `src/background/line-stream.js`: finds each finished subtitle line in the JSON answer while it arrives. A line is shown only when its number and its echoed source anchor point to the same subtitle.
- Progress: the running block fills up with the lines on screen, and the percentage counts them.
- Tests: `line-stream.test.js`, and new cases in the providers, translator, service-worker, `main.js`, sync-engine and progress suites.

**Changed**
- `providers.js`: Claude batches are requested as a stream, with the same JSON schema; tokens, HTTP errors, errors inside the stream, a cut-off answer and an empty answer are reported like those of `chat()`. The time limit is 35 s without data instead of 35 s for the whole answer; the 90 s limit per batch is unchanged.
- `translator.js`: finished lines go to the page at once, then every 300 ms (`onPartialLines`); the telemetry snapshot is written at most once per second. The finished batch still passes every check, replaces the preview, and is the only thing kept and cached. The batch size is unchanged (Rule 12). Other providers work as before.

**Fixed during implementation** (independent review)
- A run in which no batch finished would have ended with the short "Translation incomplete" notice because of its preview lines; it keeps the error with its reasons and Retry.
- A stalled Claude would have been tried again with the same key until the batch ran out of time; it gives way to the next key at once, as before.
- The percentage no longer goes back when a batch fails after showing lines.

**Measured** (desktop Firefox, `claude-haiku-5-5`, time from the start to the first translated line): 103 lines in 3 batches 19.5 s -> 6.7 s; 34 lines in 1 batch 18.3 s (end of the batch) -> 6.5 s. The total time is about the same.

**Tests**: 1035 -> 1062 (66 -> 67 suites). Coverage 89.23 / 74.44 / 87.62 / 92.14. ESLint 0, Prettier clean, both ZIPs `[VERIFY OK]` (81 files, 0.81 MB). E2E with Claude: desktop 4/4 (`20261223-053314-desktop`, `20261223-053318-desktop`, `20261223-053322-desktop`; the scenario without subtitles calls no provider) and Android emulator 4/4 (`20261223-054021-android`); `translate-and-render` with Groq passed as well (`20261223-053326-desktop`). Not checked: a real Chrome, a real phone.

### Docs — roadmap cleanup (2026-12-23)

**Changed**
- `ROADMAP_DONE.md`: the finished part of `v0.3.3` is archived; `ROADMAP.md` and `TODO.md` keep only D24, the store submission and the deferred items.
- Status lines in `CLAUDE.md`, `README.md`, `YOUSUB_PROJECT_SPEC.md`, `ROADMAP.md`, `TODO.md` and `MEMORY.md`: `v0.3.2` is live on both stores (checked 2026-12-23), `v0.3.3` is in progress.

**Tests**: no code change; 1035/1035.

### `v0.3.3` — Translation progress on the player instead of the stage pill (Decision 43) (2026-12-23)

Design B1 chosen by the developer from the design workbook, plus one line with the model name.

**Added**
- `src/content/translation-progress.js` (in `web_accessible_resources`): a 6 px track just above YouTube's progress bar has one block per batch, at its real position in the video: solid blue when translated, grey with a moving light while it is being translated, plain grey while it waits. One line of small text at its right end names the model (`Translating with claude-haiku-5-5 · 48%`). With the player controls hidden both rest on the bottom edge; on Shorts they sit on the top edge. It follows the desktop and the `m.youtube.com` progress bar, hides during ads, takes no taps, and leaves 2.5 s after the end and 8 s after an error.
- Six locale keys `playerProgress*` in EN and JA.
- `tests/unit/translation-progress.test.js` and new cases in the overlay, `main.js` and sync-engine suites.

**Changed**
- `Overlay.updateStagePill` / `clearStagePill` are now `updateTranslationProgress` / `clearTranslationProgress`; the pill, its chips and its styles are gone. The setting keeps its stored name `showStagePill`; its label and description are new.
- The toasts "Translation complete!" and "Loaded from cache" over the subtitles appear only when the progress line is turned off.
- A subtitle wide enough to reach the text is raised above it.
- The E2E harness reads the data attributes of `#yousub-progress`.

**Fixed**
- The model name is the one that really works on the batch: `translator-failover.js` reports each request (`onAttempt`), so it is right with keys of several providers and after a failover. It used to name the model of the batch before.
- A restarted translation stops the old run before the subtitles are read again (`main.js`), so the old blocks and percentage do not show up in the new run.
- Gemini mode: a cancelled part of the video goes back to waiting (`service-worker.js`); nothing is shown until a part is requested; a partial cache without a Gemini key leaves no status behind.
- D22: the status no longer stays after a lost background connection.
- D23: a line whose translation equals the original counts as translated at once.

**Fixed during implementation**
- On `m.youtube.com` YouTube rebuilds its controls when the video starts, so an observer on them missed the change; the position is now checked every 300 ms while the status is shown.
- The text was hard to read on a white picture; it got a stronger outline.
- The first version (3 px, one colour family, no gaps) was easy to miss: the blocks, the thicker track and the clearly different states are the developer's second request. The gap shrinks when a long video has many narrow blocks, a long model name no longer hides the percentage, and a subtitle moves away when the text moves.
- On Shorts the bottom edge holds the title and YouTube's own bar, which hid the track; both moved to the top edge there.
- Two more places still showed "Loaded from cache" over the subtitles; all now use `announceTranslationReady` in `main.js`.

**Measured, no change**: "everything appears at the end" with Claude (`claude-haiku-5-5`, 103 lines in 3 batches). Batches do appear one by one, but the first line comes after about 17 s (4 s for the context summary, 12 s for the first batch) and the last after about 31 s; a video of up to 50 lines is one batch. The proposal is D24.

**Tests**: 1009 -> 1035 (65 -> 66 suites). Coverage 89.13 / 74.23 / 87.5 / 92.07. ESLint 0, Prettier clean, both ZIPs `[VERIFY OK]` (80 files, 0.80 MB). E2E desktop 4/4 (`20261223-045609-desktop`, `20261223-045612-desktop`, `20261223-045616-desktop`). E2E 4/4 on the Firefox for Android emulator (`20261223-050117-android`). Looked at by screenshot in desktop Firefox: 3 and 13 batches, normal and theater view, white and dark picture, during an ad, Shorts. The packaged Chrome build ran in a separate Chromium and showed the first version of the track. Six of the new tests were run against the code without the fixes and failed there. Not checked: real full screen, the developer's own Chrome, a real phone, Shorts on `m.youtube.com`.

### `v0.3.3` — Ads are recognized (D10) and stopped translation runs stay out of the way (D12 a, c) (2026-12-23)

Approved by the developer on 2026-12-23.

**Added**
- `src/content/ad-state.js` (`isAdPlaying`, in `web_accessible_resources`): the player shows a video ad while `ad-showing` or `ad-interrupting` is set. It still counts as an ad until the `<video>` has loaded another clip (3 s at most), because the classes go before the clip does. Decision 41.
- Tests: `ad-state.test.js`, `sync-engine-ad.test.js`, `playback-resume-ad.test.js`, and new cases in the translator, Gemini scheduler and `main.js` suites.

**Fixed**
- Subtitles are no longer drawn over ads (`sync-engine.js`); they return with the video.
- An ad no longer changes the saved position. Measured on `v0.3.2`: a 64.7 s ad left `furthestTimeSec` 62.7 on a video played for 25 s. During an ad `playback-resume.js` saves and pushes nothing of the ad; bookmarks, A-B points, the sleep timer and the popup use the last position of the video; the speed of an ad is not saved.
- Auto-resume waits for the end of the ad. It used to seek the ad: a 6 s ad ended at once, and the video itself was not sought. The 0:00 watchtime guard covers the wait. A position picked during or right after the ad wins over the waiting resume.
- An ad's playhead no longer sets the translation priority (`main.js`), and starts or cancels no Gemini segment (`gemini-fallback-scheduler.js`).
- D12 (a): turning Translate off and on quickly starts a new run (`translator.js`). The new request used to get the stopped run's `ABORTED` result.
- D12 (c): a stopped or timed-out run writes no more progress, stats or terminal stage over `TRANSLATOR_FORCE_TIMEOUT` or over the run that replaced it. Decision 42.

**Changed**
- Version `0.3.2` -> `0.3.3`; `scripts/amo-metadata.json` holds a release-notes draft for the developer to review.
- E2E: the `D10` warning is now an assertion (no subtitle characters while an ad shows) whenever an ad is seen long enough.

**Fixed during implementation** (independent review, reproduced before fixing)
- A position picked just after an ad could be overridden by the waiting resume; an ad starting right after the resume seek was still sought; the last frame of an ad could still be saved; Auto-Resume turned off during an ad had no effect until the next video.

**Checked, no change**: batch-by-batch display works. Desktop Firefox, 103 lines in 4 batches: batch 1 done at 4.0 s and its line on screen at 4.0 s, the whole video at 9.0 s; the same after a start at 400 s. Lines whose translation equals the original stay dimmed until the run ends (D23).

**Tests**: 977 -> 1009 (62 -> 65 suites). Coverage 88.96 / 73.94 / 87.15 / 91.89. ESLint 0, Prettier clean, both ZIPs `[VERIFY OK]` (79 files, 0.80 MB). E2E desktop 4/4 (`20261223-023535-desktop`, `20261223-023540-desktop`). Not run on Android or in a real Chrome. One earlier run (`20261223-022414-desktop`) failed two extraction checks because YouTube answered `get_panel` with HTTP 400; the DOM fallback delivered the transcript, and the next runs got HTTP 200.

### Docs — post-release cleanup (2026-12-21)

**Added**
- `DEFERRED.md` **D20**: the GitHub Actions in `test.yml` and `release.yml` still target Node.js 20 (CI warning on `1604d2d`). **D15** now also lists the Chrome build, which was never run in a real Chrome.
- `YOUSUB_DESIGN_DECISIONS.md` **Decision 40**: store releases are submitted from the developer machine with `scripts/publish.js`; no `v*` tag is pushed, because a tag push runs `release.yml` and publishes again.

**Changed**
- `TODO.md`: the finished `v0.3.2` checklist (H1–H11, R1–R4) is removed (archived in `ROADMAP_DONE.md`); new post-release task: confirm the store reviews and the phone update.
- `ROADMAP.md`: the minimum test count in the gate is `>= 977` (was `>= 860`); the deferred list names D20.
- `MEMORY.md` condensed from 42 KB to 8 KB: one line per milestone pointing to `ROADMAP_DONE.md` / `CHANGELOG.md`, plus a "Lessons & Gotchas" section for the facts that were recorded only there (CWS "Yellow Argon", the `chrome.i18n` `$INDEX$` blank, mocking `providers.js`, the D4 history rewrite, `tmp/cws-key.json`, E2E devices, releases).
- Stale text fixed: `CONTEXT.md` no longer states old store versions (points to `README.md` / `ROADMAP.md`); the `.github/workflows/test.yml` header no longer says the repo is local-only; the `.prettierignore` comment for `tmp/` (it holds the CWS key and the E2E build dir); five test comments no longer point to old `TODO.md` IDs.
- `.env.example` lists the E2E key names (`API_GROQ_1`, `API_GROQ_2`, `API_CLAUDE_1`).

**Removed**
- `ISSUE.md`: its only issue (foreign-script contamination, resolved 2026-05-07) is long closed and nothing referenced the file.
- `claude-start.bat` is no longer tracked (a personal launcher; kept on the developer machine and listed in `.gitignore`).
- Local only (gitignored, never in git): 25 `logs/phase*-*` gate logs from 2026-12-18 and three 2026-04-21 screenshots in `dist/`.

**Tests**: no code change; 977/977.

## [0.3.2] — 2026-12-21

**Release Summary**: Firefox for Android hotfix (submitted to the stores for review on 2026-12-21: Firefox AMO Version ID `6897260`, Chrome Web Store `PENDING_REVIEW`). On `m.youtube.com` every translation failed: YouTube rejects the mobile (`MWEB`) InnerTube client for transcript requests (HTTP 400 `FAILED_PRECONDITION`), so transcript calls now use the `WEB` client there, and the DOM fallback no longer clicks YouSub's own "Transcript" chip (which switched the Source to Transcript-only). Error toasts carry working `Retry` and ✕ buttons on touch devices, and the stage pill has no dead "Retry" chip and hides itself after an error. Subtitles follow the `<video>` element that `m.youtube.com` swaps in on the first play, so a translation started before playback now renders. A translation that finished no longer turns into a false `TRANSLATOR_FORCE_TIMEOUT` error minutes later. A translation stopped between batches (for example by leaving the video) is no longer saved with untranslated lines, and such saved translations are translated again. An API key the provider rejects (HTTP 401) is tried once per translation instead of up to 27 times, and streaming mode now handles rate limits, oversized requests and server errors like the normal mode. Every auto-start step is written to the JSONL log. A real-browser E2E harness (Firefox for Android emulator and headless desktop Firefox) with JSONL logs covers these paths; it also passed on a real Galaxy S24 FE in Firefox Beta. 870 -> **977/977 tests** across **62 suites**; Chrome & Firefox `v0.3.2` ZIPs (`78` files, `0.79 MB`) `[VERIFY OK]`.

### Release — merged, pushed and submitted to the stores (2026-12-21)

**Changed**
- `hotfix/v0.3.2-mobile-transcript` fast-forwarded into `master` (`1604d2d`) and pushed; GitHub CI green (run `50727489882`). No `v*` tag was pushed: a tag push runs `.github/workflows/release.yml`, which would publish a second time.
- Submitted `v0.3.2` with `scripts/publish.js`, Firefox first, then Chrome: Firefox AMO Version ID `6897260` (`listed`, `unreviewed`, Firefox and Firefox for Android `>= 128.0`); Chrome Web Store upload `SUCCEEDED`, state `PENDING_REVIEW` (`DEFAULT_PUBLISH`; `0.3.1` stays live at 100 % until approval). Release notes unchanged (developer decision).
- Status lines in `CLAUDE.md`, `README.md`, `YOUSUB_PROJECT_SPEC.md`, `TODO.md`, `ROADMAP.md` and `MEMORY.md` now say "submitted for store review"; the `v0.3.2` developer steps (R1–R4) are archived in `ROADMAP_DONE.md`.

**Tests**: 977/977 (unchanged), re-run on `master` before the push; ESLint `0`, Prettier clean, both ZIPs `[VERIFY OK]` (78 files, 0.79 MB) built from `1604d2d`.

### [Hotfix] Auto-start steps in the JSONL log; the D19 failures were the E2E harness missing a 2.5 s pill (2026-12-21)

Approved by the developer on 2026-12-21: log every auto-start step in `0.3.2`, measure, then propose the fix. After the phone run the developer closed D19 (no product change) and kept the release notes unchanged.

**Added**

- `src/content/main.js`: the auto-start path writes JSONL entries (tag `AutoStart`) for every step and exit: watch page entered, `<video>` bound (wait and `readyState`), settings read (only `enabled` and the one-time auto-start flag; the storage result also holds the API keys and is never logged), cache hit, miss, check timeout, check error and send failure, settings read failure, translation off; `startSubtitlePipeline` logs `Subtitle pipeline started` (tag `Pipeline`). Store builds dropped these steps before (they went to `devLog` / `console` only).
- `src/content/video-binder.js`: `Video element found` (found at once or by the observer, wait, `readyState`), and on the 10 s timeout a `WARN` with the size, `readyState` and player membership of up to 5 `<video>` elements (no text), replacing a `console.error` that store builds never kept.
- E2E harness: `--repeat <scenario id>=<n>` runs one selected scenario n times in the same browser session (labels `-r2`, `-r3`, ...; `tests/e2e/lib/run-plan.js`); `autostart-from-cache` logs the auto-start steps of each page load (tag `D19`) and reads them at once if the pipeline has not ended after 25 s, before the idle event page stops.

**Fixed during implementation**

- D19 measured on the emulator (`20261221-032032-android`, 10 runs): 2 runs failed, and in both the log shows auto-start running exactly as in the 8 passing runs (cache hit, pipeline started 16 ms and 111 ms after the page started). The COMPLETE stage pill hides itself 2.5 s after it appears and a cached translation completes about 0.6 s after the page starts; the harness looked only at the pill and its first poll came 2.8–2.95 s after the page started, so a slightly later poll missed the pill and waited 60 s for nothing. The earlier phone failure (`20261221-023542-android`) shows the same page state. D19 was a harness race, not a product defect; no product code changed for it.
- Harness (Decision 39): `waitForPipelineEnd({ videoId, after })` also accepts a COMPLETE or ERROR telemetry snapshot newer than the one read before the run (unreadable: only the pill counts), in all three pipeline-end waits. `autostart-from-cache` checks in the session log that this page load found the cache and started the pipeline, and that a snapshot end was written after this page load was entered. Result: 10/10 (`20261221-033128-android`; in one run the pill had hidden before the first poll, the end came from the snapshot, and playback rendered the translated subtitle). Negative control (translation off, cache present): the scenario fails as it must (`20261221-034027-android`).
- Harness: the first Firefox start after an emulator boots can hang on a blank page with no debugger socket; setup now restarts a Firefox it started itself once, on emulators only (never on a phone).

**Tests**: 963 -> 977. `video-binder.test.js`: the timeout test now checks the `WARN` with the `<video>` description (it checked a `console.error` that no longer exists), and the found-video entry records `immediate` or `observer`. `main.test.js`: the auto-start trail on a cache hit (and the API key never appears in the log), and every exit (cache check timeout, settings error, cache miss, check error, send failure). `e2e-harness.test.js`: `--repeat` parsing and plan, the auto-start trail, the pipeline-end helpers (`pipelineEndedOnPage`, `isNewTerminalSnapshot`, `summarizeSnapshot`) and `lastPageLoad`. Diff coverage of the new source lines: 100 %. ESLint 0, Prettier clean, both ZIPs `[VERIFY OK]`. E2E after the last harness change: emulator 4/4 (`20261221-034220-android`, 46 assertions), desktop 4/4 (`20261221-034508-desktop`, 35 assertions), and on the developer's Galaxy S24 FE in Firefox Beta 163 8/8 with `autostart-from-cache` 5/5 (`20261221-040345-android`, 71 assertions; the pill had hidden before the first poll in all 5, and the snapshot path ended the wait). The phone was cleaned up after the run (debug app cleared, test files and keys removed).

### [Hotfix] A key the provider rejects is not tried again in the same run (D18) (2026-12-21)

Approved by the developer on 2026-12-21: HTTP 401 rejects the whole key, HTTP 403 only that model; streaming errors carry the HTTP status.

**Fixed**

- `src/background/translator-failover.js`: new `createKeyRejections()`, one list per run. A 401 answer (invalid or revoked key) rejects every model of that physical key for the rest of the run; a 403 rejects only that key + model, because Groq and Anthropic also answer 403 for a model the key may not use. `tryKeyForBatch` returns `rejected` for such a key without a request; the group failover, the Groq waterfall and the non-Groq fallback move on and keep the provider's message for the failure toast; the 413 split and the context-free retry keep the list. One `WARN` per rejection names provider, model, status and scope, never the key.
- `src/background/translator.js`: the context summary skips rejected keys and records 401/403; when every key is rejected the remaining batches are not sent (`[KEYS_REJECTED]`, they keep their original text and count as failed) and the sweep is skipped. The failure reason (`INCOMPLETE_AFTER_SWEEP`) and the toast lines are unchanged. One invalid Groq key (3 models) used to be sent 27 requests per run; it is now sent 1.
- `src/background/providers.js`: `chatStream` errors now carry `statusCode` (and `retryAfterMs` for 429), like `chat`. In streaming mode (OpenRouter, Ollama) this also turns on the existing handling of 429 (cooldown), 413 (split) and 5xx (retry), which only saw the status in non-streaming mode before.
- Not covered: Gemini answers an invalid key with HTTP 400, which stays a normal failure. `HealthManager` now hears of an invalid key once per run instead of up to 27 times, so its circuit breaker opens later; each later run costs one request and shows the provider's 401 in the toast.

**Tests**: 954 -> 963. `translator-translate.test.js`: invalid key sent 1 request instead of 18 (failure reason, original text and toast lines unchanged, key not in the log); mixed keys (the bad key is tried once, the good key translates everything); 403 skips only that model; 429 and 500 are not rejections; streaming 401 (1 request instead of 8). `translator-advanced.test.js`: the Groq waterfall skips a rejected key in the next batch (2 requests before the fix); a streaming 5xx is retried in the same attempt. `providers.test.js`: `chatStream` errors carry `statusCode` and `retryAfterMs`. Each of these fails on the old code except the 429/500 guards and the streaming retry contract. E2E `invalid-key-retry-dismiss` now counts this run's log entries: 1 rejection, 0 provider errors, 0 sweep rounds on desktop (`20261221-030656-desktop`). Diff coverage of the new source lines: 100 % of lines. ESLint 0, Prettier clean, both ZIPs `[VERIFY OK]`.

### [Hotfix] A translation stopped between batches is no longer stored as complete (D12 b) (2026-12-21)

Approved by the developer on 2026-12-21 (fix D12 (b) in `0.3.2`; treat cached entries with missing lines as a miss).

**Fixed**

- `src/background/translator.js`: a run is a success only when every batch is translated. When the run was stopped (port disconnect on navigation or a new run, or the force timeout) while the loop waited between two batches, later batches stayed `PENDING` with `null` lines and no failed range, and the run returned `success: true`; the streaming path then cached it, and later views served those lines untranslated until the 30-day TTL. Such a run now returns `failureReason: 'ABORTED'`, logs `[ABORTED] Run stopped with N of M batch(es) not translated.`, and writes no terminal telemetry stage (no `COMPLETE`; no `ERROR` either, since a replacement run or the force timeout may own the video's snapshot by then). A stop after the last batch keeps the finished translation.
- `src/background/cache.js`: `Cache.set` refuses a translation with `null`/`undefined` lines (covers both callers in `service-worker.js`) and logs `Not caching a translation with missing lines`. `Cache.get` treats an entry with missing lines, written before this fix, as a miss, removes it from storage and from the metadata index, and logs `Cache INCOMPLETE ...`; the video is translated once more. An empty string is still a valid translation.

**Tests**: 949 -> 954. `tests/unit/translator-translate.test.js`: a stop between batches ends as `ABORTED` with the missing lines `null` and no `COMPLETE`/`ERROR` stage (failed before the fix), and a stop after the last batch keeps the result; the batch size comes from the key's `maxLinesPerBatch`, not the batch-size constant. `tests/unit/cache.test.js`: `set` refuses missing lines (failed before the fix), stores empty strings, and `get` drops an old entry with missing lines (failed before the fix). ESLint 0, Prettier clean.

### [Hotfix] Check on the developer's phone (R3), harden the E2E harness and close the last test gaps (2026-12-21)

**Verified**

- On the developer's Galaxy S24 FE (SCG30, Android 16) over USB, in Firefox Beta 163.0b6 with the `v0.3.2` store build as a temporary add-on: 4/4 scenarios, 46 assertions (run `20261221-015537-android`). The transcript request used the `WEB` client and `get_panel` answered HTTP 200 (34 cues), the player replaced its `<video>` on the first play and `SyncEngine` followed it, and the toast `Retry` and ✕ buttons were hit-testable and worked by real taps. The main Firefox, which has YouSub from addons.mozilla.org, was not touched; the test keys were removed after each run.
- With the final harness: emulator 4/4 (`20261221-023312-android`), desktop 4/4 on the build with the D11 fix (`20261221-015816-desktop`; the two playback scenarios again in `20261221-020819-desktop`), phone 3/4 (`20261221-023542-android`): `autostart-from-cache` did not start, a pre-existing intermittent failure now recorded as D19 (also 1 of 5 emulator runs).
- A secret scan (count only) found none of the `.env` values in `logs/`, the tracked files, the git history or `tmp/e2e`.

**Added**

- `tests/unit/main.test.js`: a synchronous throw from `SubtitleExtractor.extract` (the outer `catch` of `startSubtitlePipeline`) shows the `pipeline-error` toast with `Retry` and ✕, clears the "Checking video subtitles..." toast, logs it, and `Retry` starts a fresh extraction.
- `tests/unit/main-world-extractor.test.js`: the desktop DOM fallback reports `clicked-no-segments` when the transcript panel never fills (the only DOM fallback outcome without a test).
- E2E harness (`tests/e2e/lib/yousub.js`, `tests/e2e/run.js`): native prompts over the page are declined with the answer that changes nothing (Firefox's notification invitation and Translations sheet: "Not now"; Android's notification permission: "Don't allow"; the default-browser question: "Cancel"). A page-level hit test cannot see them, and on the emulator they took the taps aimed at the YouSub button. A failed scenario logs which known prompts were on screen.
- E2E harness: saved session logs keep only the length of the `[BATCH_RESULT] ... sample=` text, so no subtitle text reaches disk (24 entries in older local logs were scrubbed the same way). Unit tests for both in `tests/unit/e2e-harness.test.js`.

**Changed**

- `tests/e2e/scenarios.js`: the render check passed on the phone while a pre-roll ad played, because YouSub draws the main video's lines over ads (D10). It now needs two probes in a row without `ad-showing` and with the video time moving, waits up to 120 s for an ad to end, saves a screenshot when an ad is showing, and logs a `D10` warning with the number of ad probes.
- `tests/e2e/README.md`: notes for a real phone (Samsung Auto Blocker, Stay awake, cleanup), the native prompts and the ad handling.
- `DEFERRED.md`: D10 seen on the phone; D15 notes that the harness runs on a phone; new D18 (an invalid key is sent 27 requests in one run: model fallback × context summary, batches and sweep) and D19 (auto-start sometimes never runs on `m.youtube.com` and nothing is logged).

**Tests**: 939 -> 949 (+2 for the extension in `main.test.js` and `main-world-extractor.test.js`; +8 for the E2E harness in `e2e-harness.test.js`: subtitle-text stripping and native prompts). Both new extension tests fail when the code they cover is removed. Diff coverage of the hotfix's new source lines: 98.5 % (the three uncovered lines are defensive `catch` blocks). ESLint 0, Prettier clean, both `v0.3.2` ZIPs `[VERIFY OK]` (no source change).

### [Hotfix] Clear the translator force timeout when a run settles (D11) and close the developer decisions (2026-12-21)

**Fixed**

- `src/background/translator.js` (`_translateInternal`): the run raced its work against `setTimeout(forceTimeoutMs)` and never cleared the timer, so a translation that had finished still fired the force timeout 180–600 s after its start whenever the background was awake by then: an ERROR `Translator` entry "Force timeout after 180s", an abort of the finished run and the pipeline telemetry set to `ERROR` / `TRANSLATOR_FORCE_TIMEOUT` (a red stage pill). The timer id is now kept and cleared when the race settles (`.finally`); a run that really hangs still ends with `TRANSLATOR_FORCE_TIMEOUT`.

**Changed**

- `DEFERRED.md`: D11 resolved; D16 (pre-existing Vietnamese-language literals) kept as they are by the developer's decision, recorded as Decision 36 in `YOUSUB_DESIGN_DECISIONS.md`; D17 (a Source saved as Transcript-only by the `v0.3.1` bug) removed at the developer's request, who resets it by hand (the release-note line stays). The `v0.3.2` release notes were approved as drafted.
- `tests/unit/translator-translate.test.js`: the fake-timer comment no longer says a finished run leaves the force timeout pending.

**Verified**: on the old code the finished-run and failed-run tests fail (a "Force timeout after 180s" entry; the late timer replaced `NO_API_KEYS` with `TRANSLATOR_FORCE_TIMEOUT`), and all three pass with the fix. An adversarial review (two independent reviewers) found no defect in the fix; it reproduced a separate, older defect, now recorded as D12 (b): an abort between batches can return `success: true` with untranslated lines, which then get cached. Desktop probe on the repackaged store build: the same event page instance stayed awake past 180 s after a 34-cue translation (a marker set in the background survived every tick), and no red pill, no `ERROR` stage and no "Force timeout" entry appeared.

**Tests**: 936 -> 939 (+3 in `tests/unit/translator-translate.test.js`: a finished run reports no force timeout; a failed run keeps its own failure reason; a hung run still ends with `TRANSLATOR_FORCE_TIMEOUT`). Coverage 88.35 / 73.16 / 86.56 / 91.32. ESLint 0, Prettier clean, both `v0.3.2` ZIPs repackaged `[VERIFY OK]`.

### [Hotfix] Version 0.3.2, release notes and E2E harness hardening (2026-12-18)

**Changed**

- Version `0.3.1` -> `0.3.2` in `manifest.json`, `package.json`, `package-lock.json` and `src/shared/constants.js` (`VERSION`).
- `scripts/amo-metadata.json`: `v0.3.2` release notes (a draft for the developer to review before publishing).
- Status lines in `CLAUDE.md`, `README.md`, `ROADMAP.md`, `TODO.md`, `MEMORY.md` and `YOUSUB_PROJECT_SPEC.md`; the hotfix plan (H1–H6) is archived in `ROADMAP_DONE.md`.

**Added**

- E2E harness: it now refuses a Firefox where YouSub is installed for real (from addons.mozilla.org). The temporary copy has the same add-on ID and therefore the same storage, so a run would have overwritten that copy's settings and removed its API keys (`installedCopyProblem` in `tests/e2e/lib/yousub.js`). `tests/e2e/README.md` now tells phone users to run it against Firefox Beta or Nightly.

**Fixed during implementation**

- E2E harness: on the first Android run against the `0.3.2` ZIP the invalid-key scenario judged Retry 20 ms after the tap and read the previous failure toast, because `adb input tap` returns before Firefox has handled the touch. The toasts on screen are now marked before each Retry or restart, and only a new toast or a `Synced N cues` pill counts as the result (`pageMarkToasts` in `tests/e2e/lib/page-scripts.js`, `freshToast` in `tests/e2e/scenarios.js`).
- E2E harness: when the installed-copy guard refused the install, the cleanup in `tests/e2e/run.js` still removed `yousub_api_keys`, which on a phone would have been the user's own YouSub (same add-on ID, same storage). Found in review and reproduced on the emulator with a simulated refusal: the old condition took the stored keys from 2 records to 0, the fixed one leaves 2. The cleanup now runs only after this run's own install succeeded (`shouldRemoveTestKeys` in `tests/e2e/lib/yousub.js`).

**Verified** (store build `dist/yousub-v0.3.2-firefox.zip`): Firefox for Android 162 on the Android 15 emulator, 4/4 scenarios and 44 assertions in four consecutive full runs after the race fix (last run `20261218-112122-android`); headless desktop Firefox 162, 4/4 scenarios and 33 assertions (`20261218-112313-desktop`). `--provider anthropic` (`API_CLAUDE_1`, `claude-haiku-5-5`): `translate-and-render` passed on desktop, 34 cues (`20261218-111545-desktop`). A count-only scan found none of the `.env` secret values in `logs/`, the tracked files, the git history or `tmp/e2e`.

**Tests**: 933 -> 936 (+3 in `tests/unit/e2e-harness.test.js`: installed-copy guard, key cleanup only after this run's install). Coverage 88.27 / 73.11 / 86.49 / 91.23 (the branch figure moves by 0.01 between runs). ESLint 0, Prettier clean, Chrome & Firefox `v0.3.2` ZIPs (`78` files, `0.79 MB`) `[VERIFY OK]`. Not pushed, not published.

### [Hotfix] End-to-end test harness on a real Firefox for Android and desktop Firefox (2026-12-18)

**Added**

- `tests/e2e/`: a Node harness that drives a real Firefox over the Firefox Remote Debugging Protocol (Firefox for Android on an emulator or a USB device through `adb forward`, or a headless desktop Firefox with a throwaway profile), installs the packaged build (`dist/yousub-v<version>-firefox.zip`) as a temporary add-on and runs four scenarios against live YouTube:
  - `translate-and-render`: Translate before the first play, then play (H1 extractor diagnostics: page client, transcript client `WEB`, `get_panel` 200, entries; H4 follow entry after the `<video>` swap; a rendered translated line).
  - `autostart-from-cache`: translation already on, the pipeline auto-starts from cache on page load, then play (H4 on the auto-start path).
  - `no-subtitles-retry-dismiss`: caption-less video: toast with Retry, ✕ and Import, pill `Extract ✗` auto-hides, Retry re-runs the extraction, ✕ removes toast and pill, playback untouched, source mode stays Auto (H1–H3).
  - `invalid-key-retry-dismiss`: an invalid key gives a sticky failure toast; Retry after fixing the key finishes the translation; a second failure is closed with ✕ (H2, H3).
- On Android every input is a real `adb input tap`, preceded by an `elementFromPoint` hit test at the tap point, so a covered or untouchable control fails the run.
- Translation uses the developer's Groq keys from `.env` (`API_GROQ_1`, `API_GROQ_2`; `--provider anthropic` uses `API_CLAUDE_1`). Only those named lines are read, key values are redacted from every log line and artifact, and the keys are removed from the add-on storage after the run.
- Logs for Claude Code (Rule 9): `logs/e2e-latest.json` (summary with expected and actual for every assertion), `logs/e2e-latest.jsonl` (all events), and `logs/e2e/<runId>/` (events, the extension's own `yousub_session_logs` for each scenario, screenshots and page state on failure). The last 10 runs are kept. Exit codes: 0 pass, 1 fail, 2 setup error; the last stdout line is `E2E_SUMMARY {...}`.
- `npm run e2e:android -- --serial <serial>` and `npm run e2e:desktop`; `tests/e2e/README.md` documents the one-time emulator setup, the options, the logs and the safety rules; `tests/e2e/geckoview-config.yaml` holds the GeckoView prefs for the device. Decision 35 records the design. The harness is not part of `npm run verify` (it needs a device, network, YouTube and provider quota).
- `tests/unit/e2e-harness.test.js`: 24 unit tests for the harness's pure parts (RDP framing, `.env` parsing and secret redaction, CSS-to-screen geometry and `uiautomator` parsing, `waitFor`, report summary and rotation).

**Fixed during implementation**

- `RunReport.finish()` crashed with ENOENT when a run had logged nothing; found by the rotation unit test. `events.jsonl` is now created up front.
- Desktop: right after a page load the content script was not listening yet, so the first `YOUSUB_START_TRANSLATION` was lost ("Receiving end does not exist"). The harness re-sends it until the pipeline visibly starts.
- The ERROR stage pill is updated through `storage.onChanged` shortly after the toast appears; the scenario now waits for it instead of reading it at once.
- The H4 check tags the `<video>` when the pipeline completes (the element `SyncEngine` is bound to) instead of at page load: on desktop the element present right after load was not always the one the pipeline bound to, which looked like a swap `SyncEngine` never had to follow.

**Found with the harness, not fixed** (recorded in `DEFERRED.md`): YouSub has no ad detection; during a pre-roll ad on `m.youtube.com` it shows the main video's translated lines timed by the ad's `currentTime`. A one-off probe built on the harness also confirmed that the translator's force-timeout timer is never cleared: while the background stays awake, a finished translation is marked `ERROR` / `TRANSLATOR_FORCE_TIMEOUT` 180 s after it started (D11).

**Verified** (2026-12-18, store build `dist/yousub-v0.3.1-firefox.zip` with H1–H4): Firefox for Android 162 on an Android 15 emulator (`npm run e2e:android -- --serial emulator-5556`): 4/4 scenarios, 44 assertions passed (run `20261218-103720-android`). Headless desktop Firefox 162 with a throwaway profile (`npm run e2e:desktop`): 4/4 scenarios, 33 assertions passed (run `20261218-103438-desktop`).

**Tests**: 909 -> 933 (+24, new `tests/unit/e2e-harness.test.js`); suites 61 -> 62. Coverage 88.27 / 73.12 / 86.49 / 91.23 (the harness is outside `src/`). ESLint 0, Prettier clean, both ZIPs `[VERIFY OK]`.

### [Hotfix] Subtitles follow the `<video>` element that `m.youtube.com` swaps in on the first play (2026-12-18)

**Fixed**

- `src/content/sync-engine.js`: On `m.youtube.com` the first tap on play replaces the placeholder `<video>` with a new element. A translation started before that play (Translate tapped first, or auto-start from cache on page load) finished but showed no subtitles, because `SyncEngine` stayed bound to the removed element. `SyncEngine` now follows the player's new video (capture-phase `playing`/`timeupdate` listener on `document`). It adopts only when the bound video is gone or hidden, the new one is visible inside a YouTube player, and the page video id is unchanged, so inline previews and another page's video are never adopted. Each follow writes an INFO `SyncEngine` JSONL entry.
- `src/content/main.js`, `src/content/gemini-fallback-scheduler.js`: The seek-priority listeners of a streaming translation and the Gemini fallback scheduler held the same stale element (seeks no longer reprioritised batches; the scheduler stopped advancing after the first windows). Both now follow through `SyncEngine.onVideoChange()` and unsubscribe when their run ends; the scheduler gained `setVideoElement()`.

**Added**

- `SyncEngine.onVideoChange(listener)` (returns an unsubscribe function) and `SyncEngine.getVideo()`. Decision 34 records the design.

**Verified on device** (Firefox for Android 162 emulator, store build, real taps): Translate tapped before the first play on a captioned video, translation finished against the placeholder; after tapping play the player swapped the element and the Japanese subtitles rendered on the new element and advanced to the next cue. Passed for a fresh Groq translation (34 cues) and for the cache path. `yousub_session_logs` shows `PlaybackResume [VIDEO_REBOUND]` followed by the new `SyncEngine` follow entry.

**Tests**: 897 -> 909 (+12: new `sync-engine-follow.test.js` with 8 tests, +2 `gemini-fallback-scheduler.test.js`, +2 `main.test.js`); suites 60 -> 61. All 12 fail against the previous code. Coverage 88.27 / 73.11 / 86.49 / 91.23. ESLint 0, Prettier clean, both ZIPs `[VERIFY OK]`.

### [Hotfix] Error toasts on touch devices: Retry + ✕ on every pipeline error, stale-run guards (2026-12-18)

**Fixed**

- `src/content/main.js`: An error could not be retried or closed on Firefox for Android (TODO bug 2). The `no-subtitles` toast now has `Retry` (not for live streams) next to ✕ and Import. The translation failure toast was a 20 s auto-hiding toast without a close button; it is now sticky (`id: translation-failed`) with `Retry` and ✕. ✕ on either toast also clears the stage pill. The partial-failure notice gets ✕ (no Retry: the partial translation stays on screen).
- `src/content/main.js`: An exception inside a run (`processEntries`, the extraction callback, or the pipeline start) stopped the spinner and showed nothing. It now shows a sticky `pipeline-error` toast with `Retry` and ✕, writes an ERROR `Pipeline` JSONL entry, and sets the pipeline telemetry to `ERROR` / `INTERNAL_ERROR`.
- `src/content/main.js`: A superseded run could still show its late "Could not find subtitles" toast and reset `isPipelineActive` of the run that replaced it. Generation checks now follow `SubtitleParser.fetch`, `YOUSUB_GET_GENERATED_CACHE` and `YOUSUB_CHECK_GEMINI_AVAILABLE`, and guard the exception handlers.
- `src/content/main.js`: Every new run removes stale error toasts (`no-subtitles`, `translation-failed`, `pipeline-error`) and the stage pill before it starts.

**Added**

- `createPipelineRetryAction(videoId, targetLang)` (exported): Retry restarts the pipeline for the same video only while the user is still on that video and no other run is active; otherwise it only closes the toast. Also `clearPipelineErrorUi`, `dismissPipelineError`, `showPipelineCrashToast`. Decision 33 records the error-surface design.

**Verified on device** (Firefox for Android 162 emulator, store build, real `adb input tap`): caption-less video: pill `Extract ✗→NO_SUBTITLES` hides after 8 s while the toast stays; `Retry` re-ran the pipeline twice (3 `Extractor` WARN entries in `yousub_session_logs`), ✕ removed the toast and the pill, the video stayed paused, `yousub_source_mode` stayed unset (Auto). Captioned video with an invalid Groq key: sticky `translation-failed` toast still visible after 30 s, ✕ dismissed it; after restoring a valid key, `Retry` translated all 34 cues in about 6 s (`Synced 34 cues → Cached ✓`).

**Tests**: 889 -> 897 (+8, `main.test.js` `error toast Retry & dismiss (hotfix v0.3.2 H3)`). Four existing assertions changed on purpose: the three translation-failure toasts (`error, 20000` -> sticky with Retry), the partial notice (now dismissible) and the live-stream prompt (asserts no Retry). The 8 new tests and the 3 changed failure tests fail against the previous `main.js`. Coverage 88.20 / 73.03 / 86.45 / 91.18. ESLint 0, Prettier clean, both ZIPs `[VERIFY OK]`.

### [Hotfix] Stage pill on touch devices: no dead "Retry" chip, ERROR pill auto-hides, `onDismiss` for toasts (2026-12-18)

**Fixed**

- `src/content/overlay.js`: The ERROR stage pill showed a "Retry" chip that was only a `<span>` inside a `pointer-events: none` overlay, so tapping it reached the YouTube player instead (TODO bug 2: "Retry does nothing on mobile"). The ERROR pill now has no future chip, never shows `Next #N`, and hides itself after 8 s (`STAGE_PILL_ERROR_HIDE_MS`; COMPLETE keeps 2.5 s). Before, it stayed on screen until translation was toggled off and on.
- `src/content/overlay.js`: The past chip read `Extract ✓` even when nothing was extracted. An ERROR with zero cues now reads `Extract ✗`.

**Added**

- `Overlay.showStatus(..., { onDismiss })`: runs once when the user taps ✕ (not on the auto timeout); a throwing handler cannot block the dismissal. Used by H3 to clear the pill together with its error toast.

**Tests**: 885 -> 889 (+4, `overlay.test.js`): ERROR pill text/auto-hide, ERROR after extraction keeps the cue count and shows no Next chip, a newer stage cancels the ERROR auto-hide, `onDismiss` on ✕ only. 3 of the 4 fail against the previous `overlay.js`. Coverage 88.12 / 73.04 / 86.41 / 91.08. ESLint 0, Prettier clean, both ZIPs `[VERIFY OK]`.

### [Hotfix] Mobile transcript extraction on `m.youtube.com`: `WEB` client for transcript calls, no self-click on YouSub UI, extractor diagnostics (2026-12-18)

**Fixed**

- `src/content/main-world-extractor.js`: Every transcript request failed on `m.youtube.com` (TODO bug 1: "no video translates on the phone, with or without a transcript"). The page context there is the `MWEB` client, and `/youtubei/v1/get_panel` answers **HTTP 400 `FAILED_PRECONDITION`** for it; the identical request with the `WEB` client returns the transcript. `fetchTranscriptViaGetPanel` now sends a deep-cloned context with `clientName: 'WEB'` when the page client is `MWEB` (`get_panel`, `next` and `get_transcript` only). `/player` and `ytcfg` are untouched, and `X-YouTube-Client-Name` follows the body client (`WEB` = 1, `MWEB` = 2). On a Firefox for Android 162 emulator the test video now yields 34 entries in about 0.1 s and Groq translates it in about 7 s; before, the run ended in an error after about 11.7 s.
- `src/content/main-world-extractor.js`: v0.3.1 regression — the DOM fallback matched the drawer's own `Transcript` source chip, clicked it, started a second pipeline and persisted `yousub_source_mode = 'transcript_only'` (the `NO_SUBTITLES_TRANSCRIPT_ONLY` error in the bug report). `isElementUsable` now rejects every element inside a `[id^="yousub-"]` root, and the DOM fallback is skipped on `m.*` hosts, where YouTube renders no transcript button. A caption-less video now fails in about 0.1 s and the source mode stays `Auto` (verified on the emulator).

**Added**

- Extraction diagnostics: every `YOUSUB_CAPTION_TRACKS` message carries `diagnostics` (`host`, `pageClient`, `transcriptClient`, `strategy`, `domFallback`, `calls[]` with endpoint / HTTP status / ms / client). `SubtitleExtractor.extract` passes it as the 5th callback argument. `main.js` (`summarizeExtractorDiagnostics`, `logExtractionResult`) writes one `Extractor` JSONL entry per attempt — INFO on success, WARN on an empty result whose calls all succeeded, ERROR when a call failed (ERROR entries also persist in `yousub_error_logs`) — and stores the trace in `yousub_pipeline_<videoId>.error.extractor`. Verified in the store build: the entry reaches `yousub_session_logs` within about 10 s (two 5 s flush stages).
- `YOUSUB_DESIGN_DECISIONS.md`: Decision 32 (client override, own-UI exclusion, diagnostics).

**Changed**

- `tests/unit/mobile-youtube-compat.test.js`: rewritten. The Phase 81 version deleted `ytcfg` and answered 200 to every request, so it passed while every phone failed. The new fake Innertube server rejects `MWEB` with 400 like YouTube does; all 5 tests fail against the v0.3.1 extractor and pass against the fix.
- `tests/unit/main-world-extractor.test.js`, `tests/unit/subtitle-extractor.test.js`: result-shape assertions now include `diagnostics` (new message field / 5th callback argument).

**Known issue (open)**: on `m.youtube.com`, YouTube replaces the placeholder `<video>` element on the first play after a page load (pause, seek, in-page navigation and fullscreen keep the element). When translation starts before that first play, `SyncEngine` stays bound to the removed element and no subtitle is rendered, although the translation completes. Starting translation after playback begins renders correctly. The fix awaits a design decision (see `TODO.md`).

**Tests**: 870 -> 885 (+15): `mobile-youtube-compat` 1 -> 5 (MWEB→WEB body + header, no leak into `ytcfg` or `/player`, DOM fallback skipped, chip never clicked), `main-world-extractor` +5 (own-UI exclusion in 3 roots, real button still found, desktop `WEB` unchanged), `subtitle-extractor` +2 (diagnostics forwarded / malformed value dropped), `main` +4 (summary sanitizing, ERROR / WARN / INFO entries, telemetry trace). Coverage 88.06 / 72.96 / 86.41 / 91.01. ESLint 0, Prettier clean, both ZIPs `[VERIFY OK]`. No regressions.

## [0.3.1] — 2026-12-03

**Release Summary**: Firefox for Android & Mobile UX reliability release + DEFERRED D8 completion — top-level fixed Mobile Status Toast Portal (`#yousub-status-portal`) making Playback Resume quick-jump buttons (`0:00`, `Last`, `Last Active`, `Furthest`, `✕`) 100% interactive on `m.youtube.com` with touch isolation and fullscreen reparenting, 1-tap Light-DOM segmented `"Source"` chips (`Auto` · `Transcript` · `AI Video`) eliminating GeckoView `<select>` freeze/flicker plus DOM diff-guards & focus guards, Mobile Drawer `"Translate to null"` i18n substitution fix, `'auto'` provider Gemini key alignment across Popup & Mobile Drawer, and opportunistic on-device `LanguageDetector` resolution for `src === 'auto'` (**870/870** tests across **60** suites, ESLint `0`, Prettier clean, Chrome & Firefox `v0.3.1` ZIPs `78` files `[VERIFY OK]`; submitted to Chrome Web Store `PENDING_REVIEW` & Firefox AMO `Version ID 6800828`).

### [Hotfix] Mobile Status Toast Portal (Interactive `Furthest`/`Last` Buttons) & D8 On-Device `LanguageDetector` (2026-12-03)

**Fixed**

- `src/content/overlay.js` & `src/content/overlay.css`: Fixed unclickable Playback Resume toast buttons (`0:00`, `Last`, `Last Active`, `Furthest`, `✕`) on YouTube Firefox Mobile (`m.youtube.com`) by adding a top-level fixed status portal (`#yousub-status-portal`, `z-index: 2147482900`, mounted on `document.fullscreenElement || document.body` with `fullscreenchange` reparenting and `DarkReaderShield` attachment) for `m.youtube.com` and coarse/narrow touch viewports (`shouldUseStatusPortal()`), bypassing `m.youtube.com`'s `#player-control-container` sibling stacking context while keeping `#yousub-overlay` subtitles inside `#movie_player`. Hardened interactive toasts with full `stopPropagation()` across `click`, `pointerdown`, `mousedown`, `touchstart`, and `touchend` plus mobile-friendly `min-height: 34px` / `touch-action: manipulation` targets.

**Added**

- `src/content/main-world-translator.js` & `src/background/translator-quality.js` (Resolves **DEFERRED D8**): Enabled `buildRoughTranslateDelegate(tabId, src)` when `src === 'auto'` and added strictly opportunistic on-device `LanguageDetector` source-language resolution (`availability() === 'available'`, cached `create()` promise, 20-line / 1000-char sample, `confidence >= 0.7`, rejecting `'und'` and same-as-target results, zero in-path downloads, fail-open all-null on unavailability/error). Archived `D8` under `## Resolved` in `DEFERRED.md`.

**Tests**: Expanded `tests/unit/overlay.test.js` (+2 tests for `shouldUseStatusPortal`, top-level `#yousub-status-portal` mounting, touch event isolation, and fullscreen reparenting) and `tests/unit/main-world-translator.test.js` (+4 tests for D8 `LanguageDetector` happy path, download gating, confidence/und/same-target filtering, and error resilience), and synced `tests/unit/rough-delegate.test.js` + `tests/unit/translator-translate.test.js` (864 → **870 tests** across **60 suites**; ESLint `0`; Prettier clean; Chrome & Firefox `v0.3.0` ZIPs `78` files `[VERIFY OK]`).

### [Hotfix] Mobile Drawer i18n Substitution, `'auto'` Gemini Key Detection & Firefox Mobile Source Selector Freeze Fix (2026-12-02)

**Fixed**

- `src/content/mobile-drawer.js`: Forwarded `substitutions` in `msg(key, fallback, substitutions)` to `browser.i18n.getMessage(key, substitutions)` and passed `[langName.toUpperCase()]` for `popupTranslateTo` in `syncSubtitleSection()`, eliminating `"Translate to null"` on Firefox / Firefox Android (and blank language names on Chrome).
- `src/popup/popup.js` & `src/content/mobile-drawer.js`: Updated `hasActiveGeminiKey(keys)` to also detect `k.provider === 'auto'` keys when `YOUSUB_PROVIDERS.detectProviderFromKey(apiKey) === 'google'`, matching `getActiveGeminiKeys()` in `src/background/video-transcriber.js`.
- `src/content/mobile-drawer.js`, `src/content/overlay.css`, `src/popup/popup.js`: Fixed Firefox for Android (GeckoView) `"Source"` selector freeze & flicker (Option 3) by replacing `#ys-drawer-source-select` with a 1-tap Light-DOM 3-button segmented chip group (`#ys-drawer-source-chips`: `Auto` · `Transcript` · `AI Video`, pure `document.createElement` + `textContent`, zero `innerHTML`) with disabled/dimmed `AI Video` gating when no active Gemini key is configured, diff-guarding `updateSourceModeUI()` in `popup.js` and `syncSubtitleSection()`/`syncShortsSection()` in `mobile-drawer.js`, guarding active `<select>`/`<input>` focus and pausing `openLiveTimer` while a `<select>` inside `drawerEl` is focused, removing the redundant double `syncSubtitleSection()`/`syncShortsSection()` call in `syncDrawerContent()`, and adding a `buildToolsSignature()` guard in `syncToolsSection()` so `addonHost.replaceChildren()` runs only when Sleep Timer / A–B Loop / feature-toggle state changes.

**Tests**: Expanded `tests/unit/mobile-drawer.test.js` (+3 tests) and `tests/unit/popup-ui.test.js` (+1 test) covering `popupTranslateTo` substitutions, `'auto'` provider Gemini key detection, 3-chip source switching, focus-guard behavior, and zero redundant DOM mutations across live-sync ticks (860 → **864 tests** across **60 suites**; ESLint `0`; Prettier clean; Chrome & Firefox `v0.3.0` ZIPs `78` files `[VERIFY OK]`).

## [0.3.0] — 2026-11-27

**Release Summary**: Anthropic Claude 5.5 Adaptive Thinking + Structured JSON Schema (`output_config`) support, automatic 24h Cloudflare Worker (`/v1/config`) model catalog sync with 3-tier offline fallback, interactive searchable `.model-combobox` dropdown in Options, and in-place `apiKeys` persistence fix (**860/860** tests across **60** suites, ESLint `0`, Prettier clean, Chrome & Firefox `v0.3.0` ZIPs `78` files `[VERIFY OK]`).

### Anthropic Claude 5.5 Structured JSON, 24h Cloudflare Model Catalog Sync & Options Combobox (2026-11-27)

**Added**

- `src/shared/remote-models.js` & `src/shared/constants.js`: Added `REMOTE_MODELS_CACHE_KEY` (`yousub_remote_models_cache`), `REMOTE_MODELS_TTL_MS` (`24h`), `REMOTE_MODELS_ENDPOINT` (`https://crosstrans.trial-api.workers.dev/v1/config`), and `syncRemoteModelsCatalog()` (unauthenticated `credentials: 'omit'` CORS fetch with concurrent request deduplication, Schema v2 validation, and graceful offline cache preservation), wired into `service-worker.js` (`onInstalled`, `onStartup`, `YOUSUB_SYNC_REMOTE_MODELS`) and `tab-translation.js`.
- `tests/unit/remote-models.test.js`: Added dedicated unit suite covering 24h TTL staleness checks, concurrent sync deduplication, `credentials: 'omit'` fetch hygiene, and fallback cache preservation across HTTP/schema/network errors.

**Changed**

- `src/shared/providers-registry.js`: Enabled `supportsJsonMode: true` on Anthropic, updated Anthropic built-in models to Claude 5.5 / 4.x (`claude-haiku-5-5` default, `claude-sonnet-5-5`, `claude-opus-5-5`, `claude-fable-5-2`, `claude-sonnet-4-6`, `claude-opus-4-6`, `claude-haiku-4-5`), added `deprecatedModels` migration for retired `claude-3-5-*` / `claude-3-*` IDs and dotted/`batch` ID normalization (`claude-opus-5.5` → `claude-opus-5-5`), and seeded full live `catalogModels` across all providers (`getCatalogModelsForProvider()`, `normalizeRemoteModelsConfig()`).
- `src/background/providers.js` & `src/background/translator-prompts.js`: Updated `callAnthropic()` for Claude 5.x Adaptive Thinking (`isAnthropicAdaptiveModel()`: omits deprecated `temperature`, omits empty `system`, configures `output_config.effort = 'low'`, floors `max_tokens >= 4096`), added strict Anthropic JSON Schema structured output (`output_config.format` with `additionalProperties: false` and zero unsupported `minItems`/`maxItems` constraints + automatic 1-shot retry without `output_config.format` on `400` proxy/legacy rejections), and updated `handleResponse()` / `handleStreamResponse()` to skip `thinking` / `redacted_thinking` / `thinking_delta` / `signature_delta` blocks.
- `src/options/options.html`, `src/options/options.css`, `src/options/translation-row.js`, `src/options/tab-translation.js`: Replaced native `<datalist>` (which hid all provider models whenever the input held `'auto'`) with an accessible searchable `.model-combobox` dropdown (`ArrowDown`/`ArrowUp`/`Enter`/`Escape`, live query filtering, custom model support, and live 24h catalog updates). Fixed the detached `apiKeys` reference bug in `updateRealtimeStatuses()` by mutating `apiKeys[index]` in-place (`!memKey._dirtyInput`) instead of reassigning `apiKeys = keys`, preventing `Active Model:` from reverting to `auto (Primary)` and ensuring newly added backup keys persist reliably.

**Tests**: Added `remote-models.test.js` (+3) and expanded `providers-registry.test.js` (+2), `providers.test.js` (+1 + thinking delta stream assertions), `translator-helpers.test.js` (+1 Anthropic JSON schema test), and `options-ui.test.js` (+1 searchable combobox + Backup Key persistence regression test) (852 → **860 tests** across 59 → **60 suites**).

## [0.2.9] — 2026-11-25

**Release Summary**: Firefox Mobile (`m.youtube.com`) & Desktop Playback Resume + Live Playback Timeline reliability hotfix — pure DOM status toast builder eliminating YouTube CSP Trusted Types Xray crashes, `2500ms` timeout + `5m` backoff around `browser.storage.sync` so Firefox Android GeckoView stalls never block `storage.local` position saves, persistent deferred `<video>` activation for autoplay-blocked posters and background tabs, `.html5-video-player` selector priority + capture-phase `<video>` swap re-binding in YouTube Premium playlists, live `Auto: OFF -> ON` activation without reload, immediate `0:00` + live `1500ms` open-panel timeline progression in Mobile Drawer and Popup, and `/watch/` + `/live/<videoId>` route detection (**852/852** tests across **59** suites, ESLint `0`, Prettier clean, Chrome & Firefox `v0.2.9` ZIPs `77` files `[VERIFY OK]`).

### [Hotfix] Firefox Mobile Playback Resume & Live Timeline Reliability (2026-11-25)

**Fixed**

- `src/content/overlay.js` & `src/shared/trusted-types.js`: Replaced `bodyEl.innerHTML = TrustedTypes.toSafeHTML(message)` in `Overlay.showStatus()` with a pure DOM node builder (`appendSafeStatusMarkup()`, zero `innerHTML`) and added Firefox Xray `globalThis.cloneInto(..., window, { cloneFunctions: true })` + runtime `createHTML` try/catch guards in `TrustedTypes` so YouTube CSP Trusted Types on Firefox Android/Desktop can never throw when rendering resume or translation status toasts.
- `src/content/playback-resume.js` & `src/content/main-world-resume.js`: Eliminated the 10-second video-wait death timeout via persistent deferred video activation (`armDeferredVideoActivation` for Firefox Mobile autoplay-blocked posters and background tabs), prioritized nested `.html5-video-player` before `#player-container-id` wrapper on `m.youtube.com`, moved `attachSessionListeners()` ahead of auto-seek / toast rendering with isolated `try/catch`, added capture-phase `<video>` swap re-binding (`[VIDEO_REBOUND]`) + hidden-tab primary player discovery for YouTube Premium Playlists, wired live `yousub_resume_settings` (`Auto: OFF -> ON`) activation without reload, and flushed live playhead deltas (`>= 3s`) inside `getCurrentState()`.
- `src/shared/playback-resume-store.js`, `src/content/mobile-drawer.js`, `src/popup/popup-resume-view.js`, `src/content/page-detector.js`: Guarded all `browser.storage.sync` I/O with a `2500ms` timeout (`SYNC_IO_TIMEOUT_MS`) and `5m` backoff (`SYNC_BACKOFF_MS`) against Firefox Android GeckoView stalls (Bugzilla 1625257), ensured `buildResumeTimelineModel()` renders immediately from `0:00` whenever `durationSec > 0` and reflects live playhead progression even when `Auto: OFF`, added a `1500ms` live open-panel ticker in Mobile Drawer & Popup (preserving inline bookmark edits), and added `/watch/` + `/live/<videoId>` route detection.

**Tests**: Expanded `trusted-types.test.js` (+2), `overlay.test.js` (+1), `manifest-hygiene.test.js` (+1 zero-`innerHTML` isolated content-script contract), `page-detector.test.js` (+1), `main-world-resume.test.js` (+1), `playback-resume-store.test.js` (+1 + early/live timeline assertions), `mobile-drawer.test.js` (+1), `popup-resume.test.js` (`/watch/` & `/live/` URLs), and `playback-resume.test.js` (+5) (839 → **852 tests** across **59 suites**).

## [0.2.8] — 2026-11-25

**Release Summary**: Milestone 10 (`Phases 92–99`) — Per-video `PlaybackResumeStore` keys (`yousub_resume_v_<id>` + `yousub_resume_index`) & zombie context guard, hybrid `{"n","a","t"}` Source-Anchor alignment lock + CJK/sliding-window `MergeFixer` hardening, 3-mode Translation Source selector (`auto`, `transcript_only`, ephemeral per-video `ai_video`) & YouTube Shorts Control Suite (Option A Hide All Shorts + `MAIN`-world quality switcher with `/watch` fallback), unified Studio Neutral `--ys-*` Dark/Light/System design system (`ui-tokens.css`), Trusted-Types-safe SVG icon library (`ui-icons.js`), `DarkReaderShield` (`Filter`/`Filter+`/`Dynamic`), `2000ms` press-and-hold section reordering across Desktop Popup & persistent-DOM Mobile Drawer, 7-tab Left-Sidebar Options redesign retiring all 13 `assets/previews/*.png` files, zero blocking `alert()`/`confirm()`, Inspector verification chips, 100% EN/JA parity (`306` keys), and permanent manifest/hygiene contract tests (**839/839** tests across **59** suites, `87.85%` stmts / `72.15%` branches / `86.22%` funcs / `90.68%` lines, ESLint `0`, Prettier clean, Chrome & Firefox `v0.2.8` ZIPs `77` files `[VERIFY OK]`).

### Phase 99 — End-to-End Integration Audit, Packaging Verification & Documentation Sync (2026-11-24)

**Added**

- `tests/unit/manifest-hygiene.test.js`: Added 6 permanent release-hygiene contract tests enforcing complete `web_accessible_resources` coverage for every ES module reachable from `src/content/main.js`, `src/shared/ui-tokens.css` load order ahead of `src/content/overlay.css`, zero blocking `alert()`/`confirm()` calls in `src/`, full retirement of `assets/previews/`, zero `background-clip: text` / `-webkit-text-fill-color: transparent` CSS rules, and Rule 12 (`MAX_LINES_PER_BATCH === 50`).

**Changed**

- `YOUSUB_DESIGN_DECISIONS.md`: Recorded Decisions 26–29 (Per-Video `PlaybackResumeStore`, Hybrid `{"n","a","t"}` Source-Anchor Lock, 3-Mode Source Selector & YouTube Shorts Suite, and Studio Neutral UI / Dark-Reader Shield / 2s Reorder Engine / 7-Tab Options).
- `YOUSUB_PROJECT_SPEC.md` (`v2.12`), `ROADMAP.md`, `ROADMAP_DONE.md`, `TODO.md`: Updated architecture maps (`27` WAR entries, `content_scripts[1].css`, `306` EN/JA keys, retired `assets/previews/`), ticked all Milestone 10 tasks complete, and archived Phases 92–99 into `ROADMAP_DONE.md`.

**Tests**: Added `manifest-hygiene.test.js` (+6 tests: 833 → **839 tests** across **59 suites**; global coverage `87.85%` stmts / `72.15%` branches / `86.22%` funcs / `90.68%` lines; ESLint `0`; Prettier clean; Chrome & Firefox `v0.2.7` ZIPs `77` files `[VERIFY OK]`).

### Phase 98 — Options Left-Sidebar Redesign, PNG Preview Retirement, Inspector Polish & EN/JA i18n Parity (2026-11-24)

**Added**

- `src/options/options.html`, `src/options/options.css`, `src/options/options.js`: Built responsive Left-Sidebar Studio Neutral settings shell (`248px` sticky sidebar collapsing to horizontal tab bar `< 768px`) with 7 ARIA tabs (`tab-translation`, `tab-keys`, `tab-features`, `tab-appearance`, `tab-resume`, `tab-bookmarks`, `tab-about`), full `ArrowUp`/`ArrowDown`/`ArrowLeft`/`ArrowRight` keyboard navigation, `#ui-theme` (`dark`/`light`/`system`), `#default-source-mode`, `#source-anchor-lock`, YouTube Shorts settings card (`#options-hide-shorts`, `#options-shorts-quality`), interactive Popup/Drawer Section Order manager (`#popup-order-list`, `#drawer-order-list`), and `#open-inspector-btn` in About.
- `_locales/en/messages.json` & `_locales/ja/messages.json`: Added all Milestone 10 locale keys across EN and JA with 100% key parity.

**Changed**

- `src/options/options.js`, `src/options/tab-translation.js`, `src/options/translation-row.js`, `src/debug/debug.js`: Eliminated all native blocking `alert()` and `confirm()` calls in favor of accessible `showConfirmModal` dialogs and inline non-blocking status feedback (`#clear-cache-status`, row `.status-text`, `#save-status`).
- `src/options/tab-features.js`, `src/options/tab-appearance.js`, `src/options/tab-resume.js`, `src/options/tab-bookmarks.js`: Replaced raster preview cards with 15 inline SVG vector-icon feature toggle cards (`data-feature-card`, `.feature-icon-svg`, `.feature-scope-badge`, including `popupSourceSelector` and `shortsControls`), truthful `#subtitle-preview` rendering with zero `-webkit-background-clip: text`, and SVG edit/delete bookmark buttons.
- `src/debug/debug.html`, `src/debug/debug.css`, `src/debug/debug.js`: Tokenized Batch Inspector onto `src/shared/ui-tokens.css` (Light/Dark/System theme sync) and surfaced `anchorRealignments`, `cascadeShifts`, and `retranslatedLines` verification metric chips.

**Removed**

- Deleted all 13 stale `assets/previews/feat-*.png` raster preview screenshots and removed the empty `assets/previews/` directory (shrinking release ZIPs from 90 → **77 files**).

**Tests**: Synced & expanded `options-a11y.test.js` (7 tabs), `options-resume.test.js` (+1 Shorts settings test), `options-ui.test.js` (`uiTheme`, zero `alert()`/`confirm()`, 15 vector feature cards, panel order controls, `#default-source-mode`, `#source-anchor-lock`), and `debug-ui.test.js` (confirm modal, verification chips, live theme sync) (832 → **833 tests** across 58 suites; ESLint `0`; Prettier clean; Chrome & Firefox ZIPs `[VERIFY OK]`).

### Phase 97 — Mobile In-Page Drawer, Floating Pill & Overlay/Toast Overhaul (2026-11-24)

**Changed**

- `src/content/mobile-drawer.js`: Refactored Drawer rendering from full-DOM `drawerEl.replaceChildren()` wipes to persistent `mountDrawerStructure()` + targeted in-place section patching (`syncSubtitleSection`, `syncShortsSection`, `syncResumeSection`, `syncToolsSection`, `syncRecentsSection`) so 3-second playback storage ticks preserve scroll position, `#ys-drawer-bookmark-note` focus/typing, `#ys-drawer-pos-slider` drags, inline bookmark edits, and active 2s section drags. Integrated `section-reorder.js` (`PANEL_ORDER_DRAWER_KEY` + `#ys-drawer-reset-order-btn`), `ui-icons.js` Trusted-Types-safe SVG icons, `DarkReaderShield` (with `syncTheme: true`), 3-mode Source Selector (`#ys-drawer-source-select`), and the YouTube Shorts card (`#ys-drawer-shorts` with `#ys-drawer-hide-shorts-toggle`, `#ys-drawer-shorts-quality-select`, and 1-tap `#ys-drawer-shorts-open-watch-btn` fallback on `/shorts/`).
- `src/content/overlay.js` & `src/content/overlay.css`: Attached `DarkReaderShield` to `#yousub-overlay` (detached cleanly on `destroy()`), switched user subtitle color from `translatedElement.style.color` to `--yousub-font-color` CSS custom property (`#yousub-text-translated { color: var(--yousub-font-color, #ffffff) !important; }`) for Dark Reader Dynamic resilience, and tokenized `#yousub-mobile-fab`, `#yousub-mobile-drawer`, `#yousub-stage-pill`, and `.yousub-status-msg` onto `--ys-*` Studio Neutral tokens.

**Tests**: Updated & expanded `tests/unit/overlay.test.js` (+1) and `tests/unit/mobile-drawer.test.js` (+1), plus expanded `tests/unit/section-reorder.test.js` (830 → **832 tests** across 58 suites; ESLint `0`; Prettier clean; Chrome & Firefox ZIPs `[VERIFY OK]`).

### Phase 96 — Desktop Popup Complete UI/UX Overhaul (2026-11-24)

**Changed**

- `src/popup/popup.html` & `src/popup/popup.css`: Rebuilt Desktop Popup onto `src/shared/ui-tokens.css` Studio Neutral tokens (`dark`/`light`/`system` synced live from `yousub_appearance.uiTheme`) with zero gradients and zero dead `#status-text` rules. Added sticky `46px` header with compact health pill + SVG icon actions (`#popup-reset-order-btn`, `#open-settings-btn`) and 6 collapsible, 2s press-and-hold reorderable section cards (`translation`, `shorts`, `resume`, `tools`, `recent`, `diagnostics`) while preserving 100% of existing interactive DOM IDs.
- `src/popup/popup.js`, `src/popup/popup-resume-view.js`, `src/popup/pipeline-flow-view.js`: Wired 3-mode Source Selector (`#source-mode-selector`, disabling `ai_video` without an active Google Gemini key and keeping it ephemeral per video), YouTube Shorts controls (`#popup-hide-shorts-toggle`, `#popup-shorts-quality`, contextual `/watch` fallback button `#popup-shorts-open-watch-btn`), SVG bookmark/header icons, progressive-disclosure diagnostics summary (`PipelineFlowView.formatCompactSummary()`), and live Listening Tools header badge (`#popup-tools-badge`).

**Tests**: Expanded `tests/unit/popup-ui.test.js` (+1 comprehensive Phase 96 integration test: 829 → **830 tests** across 58 suites; ESLint `0`; Prettier clean; Chrome & Firefox ZIPs `[VERIFY OK]`).

### Phase 95 — Unified Studio Design System, SVG Icons, Dark-Reader Shield & 2s Reorder Engine (2026-11-24)

**Added**

- `src/shared/ui-tokens.css` & `manifest.json`: Added scoped `--ys-*` Studio Neutral design tokens (Dark default, Light, and System `prefers-color-scheme`) and shared component primitives (`.ys-switch`, `.ys-btn*`, `.ys-icon-btn`, `.ys-select`, `.ys-input`, `.ys-badge*`, `.ys-section-card`, `.ys-hold-progress`, `.yousub-dr-counter-invert`) with zero gradients and zero `-webkit-background-clip: text`; registered `src/shared/ui-tokens.css` in `content_scripts[1].css`.
- `src/shared/ui-icons.js`: Created Trusted-Types-safe inline SVG icon factory (`ICON_NAMES`, `createIcon()`, `setButtonIcon()`) using pure `document.createElementNS` with zero `.innerHTML`.
- `src/content/dark-reader-shield.js`: Created `DarkReaderShield` detecting Dark Reader `filter`/`filter+` (ancestor-aware `.yousub-dr-counter-invert` to prevent double inversion), stripping Dark Reader Dynamic `data-darkreader-inline-*` attributes on attach and live mutations, and resolving host theme (`dark`/`light`/`system`).
- `src/shared/section-reorder.js` & `src/shared/constants.js`: Added `PANEL_ORDER_POPUP_KEY`, `PANEL_ORDER_DRAWER_KEY`, `PANEL_COLLAPSED_KEY`, and `initSectionReorder()` implementing exact `2000ms` press-and-hold drag-and-drop (progress reveal at `180ms`, `> 8px` scroll cancellation, `Alt+ArrowUp`/`Alt+ArrowDown` keyboard reorder, collapse state persistence, and `resetOrder()`).
- Registered `ui-icons.js`, `section-reorder.js`, and `dark-reader-shield.js` in `manifest.json` → `web_accessible_resources[0].resources`.
- Added unit suites `tests/unit/ui-icons.test.js`, `tests/unit/dark-reader-shield.test.js`, and `tests/unit/section-reorder.test.js`.

**Tests**: Added 3 new unit suites (+9 tests: 820 → **829 tests** across 55 → **58 suites**; ESLint `0`; Prettier clean; Chrome & Firefox ZIPs `[VERIFY OK]`).

### Phase 94 — 3-Mode Translation Source Selector & YouTube Shorts Control Engine (2026-11-24)

**Added**

- `src/content/shorts-controller.js` & `manifest.json`: Created global `ShortsController` (registered in `web_accessible_resources`) synchronizing `html.yousub-hide-shorts` and `data-yousub-shorts-direct` live across all `*://*.youtube.com/*` routes with zero page reloads, auto-applying saved Shorts quality preferences on `/shorts/<id>` entry/swipes, and providing `/watch?v=<id>&t=<sec>s` fallback URLs for Mobile Web.
- `src/shared/constants.js` & `src/shared/feature-toggles.js`: Added `TRANSLATION_SOURCE_MODE_KEY`, `HIDE_SHORTS_KEY`, `SHORTS_QUALITY_KEY`, `SHORTS_QUALITY_OPTIONS`, and `popupSourceSelector` / `shortsControls` feature toggles.
- `tests/unit/shorts-controller.test.js`: Added dedicated unit suite covering Shorts path helpers, Option A hide filter & live `storage.onChanged`, `MAIN`-world quality bridge, and delayed-mount retry.

**Changed**

- `src/content/main.js` & `src/background/service-worker.js`: Implemented 3-mode Translation Source Selector (`auto`, `transcript_only`, and ephemeral per-video `ai_video` override that auto-resets on video navigation/leave to protect Gemini quota), added `YOUSUB_SET_SOURCE_MODE` / `YOUSUB_SHORTS_SET_QUALITY` / `YOUSUB_SHORTS_GET_STATE` handlers, and ensured `YOUSUB_CHECK_GEMINI_AVAILABLE` always computes `hasKey` for explicit `ai_video` runs.
- `src/content/main-world-resume.js`: Added `pickBestShortsQuality()` and `YOUSUB_SHORTS_APPLY_QUALITY` `MAIN`-world bridge targeting `#shorts-player` / active reel players.
- `src/content/overlay.css`: Added Option A `html.yousub-hide-shorts` rules hiding Shorts shelves, sidebar/mini-guide/pivot-bar/channel tabs, and recommendation cards across Desktop & Mobile YouTube while keeping direct `/shorts/<id>` URLs playable.

**Tests**: Added `shorts-controller.test.js` (+4) and expanded `main-world-resume.test.js` (+2), `main.test.js` (+1), and `feature-toggles.test.js` (813 → **820 tests** across 54 → **55 suites**; ESLint `0`; Prettier clean; Chrome & Firefox ZIPs `[VERIFY OK]`).

### Phase 93 — Subtitle Domino-Shift & Alignment Hardening (Hybrid Source-Anchor Lock + Heuristic Fallback) (2026-11-24)

**Added**

- `src/shared/constants.js`: Added `SOURCE_ANCHOR_LOCK_KEY` (`yousub_source_anchor_lock`, default `true`).
- `src/background/translator-prompts.js`: Added `extractSourceAnchor()`, `normalizeAnchorText()`, and deterministic `realignBySourceAnchors()` (`delta ∈ [-3..+3]`) enabling zero-API-call realignment of domino-shifted JSON items via echoed `"a"` source anchors plus exact `missingIndices` detection.
- `src/background/merge-fixer.js`: Added sliding-window length cross-correlation detector (`detectLengthCorrelationShift`) and full-span contiguous cascade expansion (`expandCascadePendingIndices`, capped at `<= 12` lines per span).

**Changed**

- `src/background/translator-prompts.js`: Upgraded JSON mode (`getProviderJsonConfig`, `buildJsonSystemPrompt`, `buildJsonUserPrompt`, `parseJsonResponse`, `splitForGroqPayload`) to emit `{"n","a","s"}` → `{"n","a","t"}` with Gemini `responseSchema` `"a"` field when `sourceAnchorLock !== false`, while staying 100% backward-compatible when providers omit `"a"` or the lock is disabled.
- `src/background/merge-fixer.js`: Removed the CJK early-return blind spot in `extractPreservedTokens()`, extracting ASCII & full-width digits/percentages and embedded Latin acronyms across CJK/Latin text and matching CJK terminal punctuation (`。？！`).
- `src/background/translator-failover.js`, `src/background/translator-quality.js`, `src/background/translator.js`, `src/background/service-worker.js`, `src/shared/pipeline-telemetry.js`: Threaded `sourceAnchorLock` end-to-end, surfaced partial-batch `missingIndices` into `retranslateShiftedLines()`, and wired `anchorRealignments`, `cascadeShifts`, and `retranslatedLines` telemetry into `result.stats.verification`, `PipelineTelemetry`, and `saveDebugBatch()` (`MAX_LINES_PER_BATCH` untouched per Rule 12).

**Tests**: Expanded `translator-helpers.test.js` (+3), `merge-fixer.test.js` (+2), and `translator-advanced.test.js` (+1), and updated JSON wire mocks in `translator-translate.test.js` & `translator-advanced.test.js` (807 → **813 tests** across 54 suites; ESLint `0`; Prettier clean; Chrome & Firefox ZIPs `[VERIFY OK]`).

### Phase 92 — Per-Video `PlaybackResumeStore` Refactor & Zombie Context Guard (2026-11-24)

**Added**

- `src/shared/constants.js`: Added `RESUME_VIDEO_KEY_PREFIX` (`yousub_resume_v_`) and `RESUME_INDEX_KEY` (`yousub_resume_index`), retaining `RESUME_STORAGE_KEY` (`yousub_playback_resume_v1`) as a one-time legacy migration key.
- `src/shared/playback-resume-store.js`: Added `resumeVideoKey()`, `isExtensionContextInvalidated()`, and idempotent `ensureMigrated()` migrating legacy monolithic maps losslessly into per-video keys + compact `v: 2` metadata index (`{ u, d, l, f, b, t, c }`) before deleting the legacy key.

**Changed**

- `src/shared/playback-resume-store.js`: Eliminated 3-second monolithic full-map rewrites so routine `timeupdate` writes touch only `{ yousub_resume_v_<videoId>: record }`, updating `yousub_resume_index` and split `historyLimit` / `bookmarkedLimit` LRU eviction only on first entry, metadata/bookmark changes, explicit flushes (`pause`/`seeked`/`visibilitychange`/`pagehide`), or deletions.
- `src/content/playback-resume.js`: Added extension context invalidation guard that detects `chrome.runtime.id` loss or `Extension context invalidated` errors and detaches playback listeners cleanly via `onLeave()` without WARN/ERROR log spam.
- `src/popup/popup-resume-view.js`, `src/content/mobile-drawer.js`, `src/options/tab-bookmarks.js`: Scoped `storage.onChanged` listeners to `RESUME_INDEX_KEY`, `RESUME_SYNC_KEY`, `RESUME_SETTINGS_KEY`, and only the active video's per-video key (or bookmark deltas in `tab-bookmarks.js`).

**Fixed during implementation**

- `src/content/mobile-drawer.js`: Added a `renderGen` generation guard across async `await` boundaries inside `renderDrawerContent()` so stale in-flight renders cannot overwrite newly opened drawer views after navigation.

**Tests**: Expanded `playback-resume-store.test.js` (+4) and `playback-resume.test.js` (+1), synced storage key assertions in `mobile-drawer.test.js`, `options-bookmarks.test.js`, `options-resume.test.js`, and `popup-resume.test.js` (802 → **807 tests** across 54 suites; ESLint `0`; Prettier clean; Chrome & Firefox ZIPs `[VERIFY OK]`).

## [0.2.7] — 2026-11-19

**Release Summary**: Categorized Features & Controls tab with live toggles & visual previews, dedicated Bookmarked Videos tab & split history/bookmark retention, `'auto'` AI-detected default Style preset, unified Linear Playback Timeline with rolling 10-minute checkpoints, `Furthest` auto-resume with full clickable quick-jump buttons & toast padding/interaction hygiene fixes, horizontal bottom-anchored subtitle overlay with `w`/`e` edge resize handles, 24-hour persistent quota model rotation with active rotated model readout, and 10 backup API keys (**802/802** tests across **54** suites, `87.75%` stmts / `72.77%` branches / `84.64%` funcs / `90.4%` lines, ESLint `0`, Prettier clean, Chrome & Firefox `v0.2.7` ZIPs `[VERIFY OK]`).

### Post-M9 — UX Reorganization, Quota Resilience, Horizontal Overlay & Playback Resume Polish (2026-11-19)

**Added**

- `src/shared/feature-toggles.js`, `src/options/tab-features.js`, `assets/previews/*.png`, `manifest.json`: Added categorized feature toggles (`FEATURE_TOGGLES_KEY`, `yousub_feature_toggles`, 13 toggles with `300x110` visual previews in Options → Features) wired live via `storage.onChanged` across Popup (`popup.js`, `popup-resume-view.js`), Mobile Drawer (`mobile-drawer.js`), Overlay (`overlay.js`), and `main.js` without requiring page reloads. Registered `feature-toggles.js` in `web_accessible_resources` (23 entries).
- `src/options/tab-bookmarks.js` & `src/options/options.html`: Added 6th ARIA-compliant Options tab (`Bookmarked`) showing all bookmarked videos with search by title/channel/ID/label, inline bookmark editing/deletion, `&t=...s` launch links, and Clear All support (`options-modal.js`).
- `src/shared/model-rotation-state.js` & `src/options/translation-row.js`: Added persistent 24-hour quota model rotation tracking (`MODEL_ROTATION_STATE_KEY`, `QUOTA_ROTATION_LOCK_MS = 86400000`) plus read-only `.active-model-box` right below the `Model` selector in API key cards when `Try different models on failure` is enabled.
- `scripts/publish.js`: Added `cancelPending` (`--cancel-pending` / `CWS_CANCEL_PENDING=true`) pre-check in `publishChrome()` to cancel an active `PENDING_REVIEW` submission cleanly before uploading a newer ZIP.

**Changed**

- `src/shared/constants.js`, `src/options/tab-translation.js`, `src/background/api-manager.js`, `src/background/translator-failover.js`, `src/background/translator.js`: Raised `MAX_BACKUP_KEYS` from `3` to `10` (`MAX_API_KEYS = 11`: 1 Primary + 10 Backups), kept transient RPM/TPM 429 cooldowns in RAM while persisting daily/credit quota exhaustion in 24h locks that stick to the fallback model and auto-reset after `24h`, on primary model change, or via `Reset Stats` (`MAX_LINES_PER_BATCH` untouched per Rule 12).
- `src/shared/video-context.js`, `src/background/service-worker.js`, `src/background/translator-prompts.js`, `src/popup/popup.html`, `src/popup/popup.js`, `src/options/options.html`, `src/options/tab-translation.js`: Changed default style preset from `'natural'` to `'auto'` (`Auto (AI Detects)`), automatically inferring genre/tone/register from video/channel metadata and opening cues inside the existing `generateContextSummary()` call.
- `src/content/overlay.js` & `src/content/overlay.css`: Switched default subtitle box sizing to horizontal `width: max-content; max-width: 90%;` with `normalizeSubtitleDisplayText()` flattening ragged mid-sentence newlines while keeping speaker dialogue breaks (`- ` / `— `), added horizontal edge resize handles (`w`, `e`) alongside corners/top/bottom, and persisted bottom-anchored fixed-width `{ customMode: true, leftPct, widthPct, bottomPct }` layouts so extra lines expand strictly upward.
- `src/shared/playback-resume-store.js`, `src/content/playback-resume.js`, `src/popup/popup.css`, `src/popup/popup-resume-view.js`, `src/content/mobile-drawer.js`, `src/options/tab-resume.js`:
  - Built unified Linear Playback Timeline (`buildResumeTimelineModel()`, `populateResumeTimelineDom()`) across widened `380px` Popup and Mobile Drawer.
  - Changed rolling checkpoints from `1800s` (30m) to `600s` (10m) with `MAX_CHECKPOINTS = 18` and updated Options UI/preview/i18n.
  - Separated `historyLimit` (`500` default) vs `bookmarkedLimit` (`1000` default) and split clear-history vs clear-bookmarks actions in Options → Playback.
  - Updated `resolveResumeTarget()` to auto-resume to `Furthest` while always surfacing clickable `[0:00]`, `[Last]`, `[Last Active]` (hidden only if uninteracted `< 5s`), and `[Furthest]` buttons below the resume toast; guarded `F5`/`Ctrl+R`/tab-unload events (`markInteraction: false`) and synthetic `isAutoSeeking` `seeked`/`pause` events from overwriting `Last` / `Last Active`.
- `_locales/en/messages.json` & `_locales/ja/messages.json`: Synced complete EN/JA strings for Features, Bookmarks, Auto Style, 10-Min Checkpoints, Active Model box, and History/Bookmark retention limits.

**Fixed**

- `src/content/overlay.js` & `src/content/overlay.css`: Added `.yousub-status-dismissible` (`padding-right: 28px`) and `.yousub-status-btn` `white-space: nowrap` so the `✕` close button never overlaps timestamps on narrow `Resumed at ...` toasts.

**Tests**: Added `feature-toggles.test.js`, `model-rotation-state.test.js`, and `options-bookmarks.test.js`, updated `options-a11y.test.js` (6 tabs), and expanded `api-manager.test.js`, `mobile-drawer.test.js`, `options-resume.test.js`, `options-ui.test.js`, `overlay.test.js`, `playback-resume-store.test.js`, `playback-resume.test.js`, `popup-resume.test.js`, `popup-ui.test.js`, `publish.test.js`, `translator-translate.test.js`, and `video-context.test.js` (773 → **802 tests** across 51 → **54 suites**; ESLint `0`; Prettier clean).

## [0.2.6] — 2026-11-19

**Release Summary**: Mobile In-Page Floating Pill & Glassmorphism Bottom Sheet Drawer, Smart Sleep Timer with 5s Fade-Out & `"Sleep stop"` Bookmark, Labeled Bookmark Notes + Per-Channel Speed Memory + A–B Repeat Loop, Opt-In Smart Auto-Enable, Style Presets + Custom Glossary + Video/Channel Context, 30-Second BYOK Onboarding Wizard + Token/30-Day Cache Savings Dashboard, and Store Listing Visual Media Kit (**773/773** tests across **51** suites, `87.29%` stmts / `89.85%` lines, ESLint `0`, Prettier clean, `addons-linter` 0 errors, Chrome & Firefox `v0.2.6` ZIPs `[VERIFY OK]`, Firefox AMO `v0.2.6` submitted `6731209`).

### Post-91 — Store Listing Visual Media Kit (2026-11-19)

**Added**

- `assets/store/`: Created crisp `1280x800` Chrome Web Store & Firefox AMO promotional screenshots (`01-dual-subtitles.png`, `02-audiobook-resume-sleep.png`, `03-mobile-drawer-android.png`, `04-sparrow-pipeline-visualizer.png`, `05-byok-presets-glossary.png`), animated walkthrough `yousub-demo.gif` (20 frames, `960x600`), reproducible `showcase.html` deck, and [`assets/store/README.md`](assets/store/README.md).
- `scripts/package.js`: Excluded `assets/store/` cleanly inside `shouldExcludeAsset()` so visual marketing media stays out of Chrome & Firefox distribution ZIPs.

### Phase 91 — 30-Second BYOK Onboarding Wizard & Token / 30-Day Cache Savings Dashboard (2026-11-19)

**Added**

- `src/shared/usage-stats.js`: Created local-only usage & 30-day cache savings store (`yousub_usage_stats_v1`) with pure helpers (`normalizeUsageStats()`, `estimateSavedUsage()`, `applyCacheHitStats()`, `applyApiRunStats()`) and serialized queue writes (`recordCacheHitUsage()`, `recordApiRunUsage()`, `readUsageStats()`, `resetUsageStats()`).
- `src/background/service-worker.js`: Recorded live token/batch counts and cache-hit savings across streaming (`YOUSUB_TRANSLATE_STREAM`), non-stream (`YOUSUB_TRANSLATE_REQUEST`), and Gemini video fallback (`TRANSCRIBE_WINDOW`) pipelines.
- `src/options/options.html`, `src/options/options.css`, `src/options/tab-translation.js`, `src/popup/popup.html`, `src/popup/popup.css`, `src/popup/popup.js`, `_locales/{en,ja}/messages.json`: Added the auto-opening/reopenable **30-Second Quick Setup (Free BYOK)** card (direct Gemini AI Studio & Groq Console links, paste + provider auto-detect, 1-click Test & Activate saving directly into primary slot), the **Token & 30-Day Cache Savings** 4-metric dashboard with reset confirmation modal, Popup quick-setup CTA & live savings footer line, and EN/JA localization.

**Tests**: Added `tests/unit/usage-stats.test.js` and expanded `tests/unit/service-worker.test.js`, `tests/unit/options-ui.test.js`, and `tests/unit/popup-ui.test.js` (targeted 6 suites, 50/50 passed; ESLint 0; Prettier clean).

### Phase 90 — Translation Style Presets, Custom Glossary & Video/Channel Metadata Context (2026-11-19)

**Added**

- `src/shared/video-context.js`, `src/background/cache.js`, `src/background/translator.js`, `src/background/service-worker.js`: Added `TRANSLATION_STYLE_PRESETS` (`natural`, `technical`, `academic`, `anime`, `custom`), `computeStyleCacheVariant()` (FNV-1a variant suffix keeping default `'natural'` cache keys 100% backward-compatible), style-isolated cache lookup/set (`Cache.get`/`set`/`remove`), and bounded style + glossary + `{ videoTitle, channelName }` metadata context injection inside `generateContextSummary()` and translator system guidance (`MAX_LINES_PER_BATCH` untouched per Rule 12).
- `src/content/main.js`: Threaded `videoTitle` and `channelName` (probed or DOM-extracted) into `YOUSUB_TRANSLATE_STREAM` and reset video metadata cleanly on `onLeave()`.
- `src/popup/popup.html`, `src/popup/popup.js`, `src/options/options.html`, `src/options/options.css`, `src/options/tab-translation.js`, `_locales/{en,ja}/messages.json`: Added Popup `#style-selector` quick preset switcher, Options `#translation-style-card` (preset selector, custom prompt editor, kept terms, `source => target` glossary pairs, and pronoun/addressing rules) with real-time `storage.onChanged` sync and full EN/JA localization.

**Tests**: Expanded `video-context.test.js`, `cache.test.js`, `translator-translate.test.js`, `service-worker.test.js`, `options-ui.test.js`, `popup-ui.test.js`, and `main.test.js` (targeted 9 suites, 104/104 passed; ESLint 0; Prettier clean).

### Phase 89 — Smart Auto-Enable Translation with Music & Native-Language Bypass (2026-11-19)

**Added**

- `src/shared/video-context.js` & `manifest.json`: Added shared pure module exposing `normalizeBaseLang()`, `isLikelyMusicVideo()`, `evaluateSmartAutoEnable()` (plus `parseGlossaryConfig()` & `buildTranslationGuidanceBlock()` ready for Phase 90) and registered `src/shared/video-context.js` in `web_accessible_resources`.
- `src/content/main-world-resume.js`: Added `defaultCaptionLang` detection (`asr` preferred, else first track) to `extractPlayerResumeData()` and `YOUSUB_RESUME_PLAYER_DATA`.
- `src/content/main.js`: Added `TRANSLATION_ACTIVATION_KEY` (`manual` default | `smart_auto` | `always_auto`), `SKIP_MUSIC_VIDEOS_KEY`, per-session `manuallyStoppedVideos` guard, and lightweight `probePageVideoMetadata()` + DOM fallback (`readDomVideoMetadata()`) to trigger translation automatically on foreign-language non-music watch pages while preserving safe `manual` defaults for BYOK quota protection.
- `src/options/options.html`, `src/options/tab-translation.js`, `_locales/{en,ja}/messages.json`: Added Auto-Enable Mode selector (`#activation-mode`) and Music Skip toggle (`#skip-music-videos`) under Translation Settings with EN/JA localization.

**Tests**: Added `tests/unit/video-context.test.js`, plus integration tests in `tests/unit/main.test.js` and `tests/unit/options-ui.test.js` (targeted 52/52 passed).

### Phase 88 — Labeled Bookmark Notes, Speed Memory & A–B Repeat Loop (2026-11-19)

**Added**

- `src/shared/playback-resume-store.js` & `src/shared/constants.js`: Added `updateBookmarkLabel()`, `savePlaybackSpeed()`, `resolvePreferredSpeed()` (`yousub_channel_speeds_v1` LRU capped at 200 channels + per-video `playbackRate` with compact sync mirror `r`), legacy numeric bookmark normalization, `channelName` tracking, and `rememberPlaybackSpeed` (`true` default) in `DEFAULT_RESUME_SETTINGS`.
- `src/content/main-world-resume.js`: Extended `extractPlayerResumeData()` and `YOUSUB_RESUME_PLAYER_DATA` with `channelName`, `category`, and `captionLanguages`.
- `src/content/playback-resume.js`: Restores saved per-video/channel `playbackRate`, persists manual `ratechange` updates, tracks `activeChannelName`, and implements `setLoopPointA()`, `setLoopPointB()`, `clearLoop()`, `getLoopState()`, and `timeupdate` A–B Repeat enforcement (auto-cleared on `onLeave()`).
- `src/popup/popup.html`, `src/popup/popup.css`, `src/popup/popup-resume-view.js`, `src/content/mobile-drawer.js`, `src/content/main.js`, `src/options/options.html`, `src/options/tab-resume.js`, `_locales/{en,ja}/messages.json`: Added optional bookmark note input, inline bookmark rename (`✎`), speed badge (`1.25x`), A–B Repeat Loop controls (`Set A`, `Set B`, `Clear`) + `YOUSUB_RESUME_SET_AB_LOOP` handler, Mobile Drawer `'ab-loop'` addon, Options `Remember playback speed` toggle, and EN/JA i18n strings.

**Tests**: Expanded `playback-resume-store.test.js`, `playback-resume.test.js`, `popup-resume.test.js`, `options-resume.test.js`, `main-world-resume.test.js`, and `main.test.js` (targeted suites 84/84 passed; ESLint 0; Prettier clean).

### Phase 87 — Smart Sleep Timer with 5s Fade-Out & "Sleep stop" Bookmark (2026-11-19)

**Added**

- `src/content/playback-resume.js`: Added countdown Sleep Timer (`setSleepTimer(minutes)`, `cancelSleepTimer()`, `getSleepTimerState()`, `onSleepTimerChange()`), 5-second linear `volume` fade-out (`SLEEP_FADE_DURATION_MS = 5000` over 10 steps) preserving & restoring original `video.volume`, automatic `video.pause()`, progress + watchtime sync flush, `"Sleep stop"` bookmark creation at pause timestamp, status toast, and fade-abort rescue when user interacts or cancels.
- `src/shared/playback-resume-store.js`: Exported shared `SLEEP_TIMER_PRESETS` (`[15, 30, 45, 60]`) and `formatCountdown()`.
- `src/popup/popup.html`, `src/popup/popup.css`, `src/popup/popup-resume-view.js`: Added live Sleep Timer presets, custom minute setter, countdown badge, and Off button inside `#resume-active-panel` (visible on all `/watch` tabs including fresh `0:00` loads).
- `src/content/main.js` & `_locales/{en,ja}/messages.json`: Added `YOUSUB_RESUME_SET_SLEEP_TIMER` message handler, wired `PlaybackResume.onSleepTimerChange` countdown badge into `MobileDrawer.setBadgeText()`, registered `'sleep-timer'` addon inside Mobile Drawer, and added EN/JA i18n keys.

**Tests**: Added unit tests across `tests/unit/playback-resume.test.js` (+2 fake-timer tests), `tests/unit/popup-resume.test.js` (+1), `tests/unit/main.test.js` (+1 sleep IPC assertions). Targeted suites 44/44 passed; ESLint 0; Prettier clean.

### Phase 86 — Mobile In-Page Floating Pill & Bottom Sheet Control Drawer (2026-11-19)

**Added**

- `src/content/mobile-drawer.js`: Created `MobileDrawer` in-page floating pill (`#yousub-mobile-fab`) and Glassmorphism Bottom Sheet (`#yousub-mobile-drawer`) with `shouldShowMobileFab()` mobile/touch auto-detection (`m.youtube.com` and `(hover: none) and (pointer: coarse)`), vertical edge dragging persisted under `yousub_mobile_fab_pos`, 3.5s passive auto-dimming, fullscreen element reparenting (`fullscreenchange`), safe DOM builders (zero `innerHTML`), quick Subtitle controls (Translate/Stop, Dual Subtitles, Target Language, `A-/A+` font sizing, bottom offset slider, touch-handle toggle, Reset Position), Auto-Resume controls (`+ Bookmark`, shared `buildQuickJumpPills`, clickable bookmarks/checkpoints, Recent Audio/Videos list), addon extension hook (`registerAddon`), and full Settings shortcut.
- `tests/unit/mobile-drawer.test.js`: Added unit tests covering `shouldShowMobileFab()`, pill dimming, vertical drag clamping + persistence, subtitle & appearance actions, Resume pills/bookmark CRUD, Shorts hiding, fullscreen reparenting, and `onLeave()` cleanup.

**Changed**

- `src/shared/playback-resume-store.js` & `src/popup/popup-resume-view.js`: Extracted shared `buildQuickJumpPills()` helper so Popup and Mobile Drawer share one deduplicated quick-jump calculation.
- `src/content/overlay.js` & `src/content/overlay.css`: Exposed `Overlay.resetLayout()`, `Overlay.setTouchHandlesVisible()`, and `Overlay.areTouchHandlesVisible()`, enlarged coarse-pointer touch drag handles, and added `#yousub-mobile-fab` / `#yousub-mobile-drawer` responsive dark-slate styles.
- `src/content/main.js`, `manifest.json`, `src/options/options.html`, `src/options/tab-appearance.js`, `_locales/{en,ja}/messages.json`: Added `"src/content/mobile-drawer.js"` to `web_accessible_resources`, wired `MobileDrawer` into `PageDetector` & translation state updates, added Appearance option `Always show floating control pill on Desktop` (`showDesktopFab`, default `false`), and synced EN/JA i18n keys.

**Tests**: 743 → 748 tests across 49 suites (`tests/unit/mobile-drawer.test.js`, `overlay.test.js`, `main.test.js`, `options-ui.test.js`), ESLint 0, Prettier clean, Chrome & Firefox ZIPs `[VERIFY OK]`.

### Post-85 — Dark-Theme UI Polish, Automated Store Release Tooling & `v0.2.5` Submissions (2026-11-18)

- **Dark-Theme Contrast Fix (`src/popup/popup.css`, `src/options/options.css`)**: Added `color-scheme: dark` across Popup & Options, converted Playback Resume pills/chips/recent rows from light translucent backgrounds to YouSub's native dark slate palette (`#182030`, `#212b3f`, `#1f293b`, `#93c5fd`, `#d1fae5`), brightened `.resume-danger-row .danger-text`, and corrected `@media (max-width: 600px)` selectors in `options.css` (`.settings-container`, `.settings-header`, `.tab-list`).
- **Automated Store Release Pipeline (`scripts/publish.js`, `scripts/amo-metadata.json`, `.github/workflows/release.yml`, `.env.example`, `package.json`)**: Built zero-dependency CLI + CI publisher supporting Chrome Web Store **API v2** (Google Service Account RS256 JWT assertion, OAuth2 refresh token, or raw access token → `:upload` / `:fetchStatus` / `:publish`) and Mozilla **AMO API v5** (HS256 JWT → upload → validation polling → automatic initial add-on creation vs version submission for Firefox Desktop + Android under `AGPL-3.0-only`). Added `publish:dry-run`, `publish:chrome`, `publish:firefox`, and `publish:stores` npm scripts.
- **Privacy Gist & Store Submissions**:
  - Updated live GitHub Gist `15f9846972ccb68a120d29e988f42847` with `privacy-policy.md` (`November 18, 2026`).
  - Validated `dist/yousub-v0.2.5-firefox.zip` with Mozilla `addons-linter` (**0 errors**), submitted `v0.2.5` (`yousub@xinh.tools`, Version ID `6728292`, `listed`, Desktop + Android `>= 128.0`), and **approved live** on AMO (`https://addons.mozilla.org/addon/yousub/`; updated `.env` `FIREFOX_AMO`).
  - Resolved true Chrome Web Store Item ID (`jlpgmjpekhnlncfdkmddoienleiljehk`, live at `0.2.0`), updated Draft Privacy permission justifications & Store listing description/Homepage URL, resolved initial `Yellow Argon` (*Keyword Spam* rejection on stacked LLM provider names across both `English – en` and `Japanese – ja` descriptions) with brand-free wording, and **resubmitted `v0.2.5`** (`Pending review`).
- **Verification**: Added `tests/unit/publish.test.js` (+7 tests). Suite **736 → 743 tests** across **48 suites** (`88.59%` stmts / `91.03%` lines), ESLint `0`, Prettier clean, and Chrome & Firefox `v0.2.5` packages `[VERIFY OK]`.

### Phase 85 — Popup & Options Playback Resume UI, Bookmarks, Recent History & Full Documentation Sync (2026-11-18)

- **Popup Playback Resume UI (`src/popup/popup.html`, `src/popup/popup.css`, `src/popup/popup-resume-view.js`, `src/popup/popup.js`)**: Added a compact `#resume-section` card with an auto-resume toggle, `/watch`-only `+ Bookmark` action and active-video jump panel (`Last` / `Last Active` / `Furthest` quick-jump pills, rolling 30m checkpoints, and clickable/removable bookmark chips while keeping Shorts clean), collapsible Recent Audio / Videos list with safe DOM text rendering, progress bars, and delete buttons, live `storage.onChanged` updates, and `@media (hover: none) and (pointer: coarse)` responsive rules so Firefox for Android full-tab popups expand cleanly with `40px` touch targets without affecting the `340px` desktop popup layout.
- **Options Playback Tab (`src/options/options.html`, `src/options/options.css`, `src/options/tab-resume.js`, `src/options/options.js`)**: Added a 4th ARIA-wired `Playback` tab (`#tab-resume-tab` / `#tab-resume` between Appearance and About) exposing toggles for Auto-Resume, Browser Sync & YouTube Account Watchtime Sync, `>95%` sleep completion-reset protection, Smart Rewind (`0/3/5/10s`), Minimum Duration (`60/180/300/600s`), accessible Clear Playback History confirmation modal (`showConfirmModal`), and `@media (max-width: 600px)` mobile layout refinements.
- **Localization, Privacy Policy & Architecture Spec (`_locales/en/`, `_locales/ja/`, `privacy-policy.md`, `YOUSUB_PROJECT_SPEC.md`)**: Added 20 matching EN/JA UI strings (`popupResume*`, `optionsTabResume`, `optionsResume*`), updated `privacy-policy.md` (`November 18, 2026`) documenting local/synced playback resume storage & first-party `/api/stats/watchtime` sync behavior, and updated `YOUSUB_PROJECT_SPEC.md` (`v2.8`) with §2.5, §2.7 (19 WAR modules), and §3.6.
- **Verification**: Added `tests/unit/popup-resume.test.js` & `tests/unit/options-resume.test.js` and updated `tests/unit/options-a11y.test.js` (4 tabs/panels). Suite grew **724 → 736 tests** across **47 suites** (`88.59%` stmts / `91.03%` lines), ESLint `0`, Prettier clean, and Chrome & Firefox `v0.2.5` packages `[VERIFY OK]`.

### Phase 84 — Content Auto-Resume Controller, Standalone Toast & Unified Content->SW Logging (2026-11-18)

**Added**

- `src/content/playback-resume.js`: Created `PlaybackResume` controller running independently of subtitle translation on all non-Shorts, non-Live `/watch` videos `>= minDurationSec`. Performs parallel `YOUSUB_RESUME_PROBE_PLAYER` + independent `<video>` DOM binding (never clobbering `VideoBinder.bind`), arms the 15s `0:00` guard immediately from stored state, auto-seeks with a 3.5s early-reset re-assert guard, renders a standalone 6.5s status toast with `[0:00]`, `[Last Active]`, and `[Furthest]` quick-jump buttons, throttles `timeupdate` writes to 3s, flushes + pushes YouTube account watchtime on `pause`/`seeked`/`visibilitychange`/`pagehide` and every 30s, tracks a 5s real-user-interaction window for sleep recovery, and relays `YOUSUB_RESUME_LOG` events into `Logger`.
- `manifest.json`: Exposed `src/content/playback-resume.js` in `web_accessible_resources`.
- `tests/unit/playback-resume.test.js`: Added comprehensive tests covering eligibility filters, auto-seek + early-reset re-assert, toast action callbacks, 3s throttling, sleep vs active interaction tracking, pause/visibilitychange/pagehide flush+push, cross-world log relay, bookmarks/state queries, and `onLeave()` cancellation.

**Changed**

- `src/content/overlay.js`: Added `Overlay.init()` + a 3-item `pendingStatusQueue` so `Overlay.showStatus()` works reliably even when invoked before `#movie_player` finishes mounting, and cleans up queued items/timers in `destroy()`.
- `src/content/main.js`: Wired `PlaybackResume.onEnter(videoId)` (post-`Overlay.destroy`), `PlaybackResume.onLeave()`, and `YOUSUB_RESUME_GET_STATE` / `YOUSUB_RESUME_SEEK_TO` / `YOUSUB_RESUME_ADD_BOOKMARK` runtime messages.
- `src/shared/logger.js` & `src/background/service-worker.js`: Added `YOUSUB_LOG_BATCH` content-script relay fallback in `Logger._flush()` (whenever `storage.session` is inaccessible, e.g. Chrome MV3 content scripts) and `Logger.appendExternalEntries()` ingestion in `service-worker.js` so `Export Debug Logs (.jsonl)` captures all content-script and MAIN-world diagnostic traces alongside background logs without adding `storage.local` contention.
- Expanded `tests/unit/main.test.js`, `tests/unit/overlay.test.js`, `tests/unit/logger.test.js`, and `tests/unit/service-worker.test.js`.

**Tests**: 715 → **724** across **45 suites** (`playback-resume.js` `83.91%` lines, `overlay.js` `93.18%` lines); ESLint `0`, Prettier clean, Chrome & Firefox ZIPs `[VERIFY OK]`.

### Phase 83 — Main-World YouTube Account Watchtime Guard & `startSeconds` Bridge (2026-11-18)

**Added**

- `src/content/main-world-resume.js`: Declarative `world: "MAIN"` script registered in `manifest.json` (`run_at: document_start`). Extracts `playerConfig.playbackStartConfig.startSeconds`, `videostatsWatchtimeUrl.baseUrl`, `lengthSeconds`, `isLive`, and `title` from active player / `ytInitialPlayerResponse` / Innertube `/youtubei/v1/player`; intercepts outgoing `/api/stats/watchtime` pings (`fetch`, `XMLHttpRequest.prototype.open`, `navigator.sendBeacon` across own/prototype descriptors) to rewrite premature `0:00` pings during the 15s startup guard window, clamp `>= 95%` completion pings on long videos (`>= 600s`) down to `90%`, capture live session `cpn`/template URLs, and dispatch same-origin credentialed `keepalive` watchtime pushes (`www.youtube.com` / `m.youtube.com`). Emits structured `YOUSUB_RESUME_LOG` events for cross-world audit logging.
- `tests/unit/main-world-resume.test.js`: 10 unit tests covering `rewriteWatchtimeUrl`, `buildActiveWatchtimePushUrl`, `YOUSUB_RESUME_PROBE_PLAYER` (active player + SPA Innertube fallback), `YOUSUB_RESUME_SET_GUARD`, `fetch`/`XHR`/`sendBeacon` interception + `YOUSUB_RESUME_PUSH_WATCHTIME` with captured `cpn`, and duplicate registration guard.

**Tests**: 705 → **715** across **44 suites** (`main-world-resume.js` `82.74%` lines); ESLint `0`, Prettier clean, Chrome & Firefox ZIPs `[VERIFY OK]`.

### Phase 82 — Multi-Tier Playback Resume Store & Conflict Resolution Engine (2026-11-18)

**Added**

- `src/shared/constants.js`: Added `RESUME_STORAGE_KEY`, `RESUME_SYNC_KEY`, `RESUME_SETTINGS_KEY`, and `DEFAULT_RESUME_SETTINGS` (`enabled`, `rewindSec: 3`, `minDurationSec: 60`, `syncEnabled`, `preventCompletionReset`).
- `src/shared/playback-resume-store.js`: Created `PlaybackResumeStore` managing the 4-timestamp audiobook safety net (`lastTimeSec`, `furthestTimeSec`, `lastInteractionTimeSec`, rolling 30-minute `checkpoints` max 6) + manual `bookmarks` (max 20/video), write serialization queue, LRU pruning (`500` local / `40` compact sync capped at `7500` UTF-8 bytes), cross-device `storage.sync` preservation merge, anti-zero-overwrite guard, deterministic `resolveResumeTarget()` with `-3s` smart rewind & sleep/furthest alternatives, and structured JSONL `Logger` telemetry.
- `manifest.json`: Exposed `src/shared/playback-resume-store.js` in `web_accessible_resources`.
- `tests/mocks/chrome.js` & `tests/unit/playback-resume-store.test.js`: Added `chrome.storage.sync` mock + 18 comprehensive unit tests covering normalization, merge, conflict resolution, anti-zero-lock, sleep detection, LRU pruning, UTF-8 byte capping, sync throttling, and bookmark CRUD.

**Tests**: 687 → **705** across **43 suites** (`playback-resume-store.js` `99.25%` lines); ESLint `0`, Prettier clean, Chrome & Firefox ZIPs `[VERIFY OK]`.

### Phase 81 — Firefox Mobile (`m.youtube.com`) Compatibility & Cross-Origin Innertube Hardening (2026-11-18)

**Added**

- `manifest.json`: Added `"gecko_android": { "strict_min_version": "128.0" }` inside `browser_specific_settings` for Firefox for Android distribution and `world: "MAIN"` MV3 support.
- `tests/unit/mobile-youtube-compat.test.js` (plus expanded `tests/unit/page-detector.test.js` and `tests/unit/overlay.test.js`) covering `m.youtube.com` origin Innertube XHR, History `pushState` polling, `popstate`/`state-navigateend`/`yt-page-data-updated`, and mobile control bar clearance.

**Changed**

- `scripts/package.js`: Firefox build transform now converts `options_page` into `options_ui: { page, open_in_tab: true }` (eliminating AMO `addons-linter` compatibility warnings while keeping Chrome `options_page` unchanged), and `verifyZip` verifies `gecko_android` and `options_ui`.
- `src/content/page-detector.js`: Added `popstate`, `state-navigateend`, `yt-page-data-updated`, and a 1000ms URL polling backstop (`urlPollInterval`, cleaned up on `destroy()`) for reliable `m.youtube.com` SPA transitions.
- `src/content/main-world-extractor.js`: Resolved Innertube XHR origin dynamically from `window.location.origin` on `*.youtube.com` hosts (preventing CORS blocks on `m.youtube.com`) and added `#player-container-id` / `.html5-video-player` mobile player fallbacks.
- `src/content/overlay.js` & `src/content/overlay.css`: Added `#player-container-id` / `ytm-player` detection, mobile control bar clearance measurement (`.player-controls-bottom`, honoring `#player-control-overlay[aria-hidden="true"]`), and `@media (max-width: 600px)` portrait viewport responsiveness.

**Tests**: 683 → **687** across **42 suites**; ESLint `0`, Prettier clean, Chrome & Firefox ZIPs `[VERIFY OK]`.

### [Hotfix] Comprehensive translation alignment overhaul (`MergeFixer` JSON isolation, cache schema v2 & extractor/coalescer timing guards) (2026-11-18)

**Fixed / Improved**

- **Eliminated remaining `MergeFixer` index-shift path (`src/background/merge-fixer.js`, `src/background/translator-quality.js`, `src/background/translator-failover.js`)**:
  - Threaded `_isIndexedJson` from `tryKeyForBatch()` through `finalizeSuccessfulBatch()` to `MergeFixer.fix(..., { isIndexedJson })`. On JSON indexed batches (where every entry carries an explicit `"n"` slot), disabled the `detectTailAnomalies` + `findShiftCandidates` → `buildRealignment()` path (which had been shifting valid lines forward by `+1..+K` indices whenever a batch ended in a natural short cue and had a normal EN→VI word ratio >= 1.8 while `RoughTranslator` returned `null`) and blocked blind fail-open `proportionalSplit()` over non-empty followers.
  - Updated `detectTailAnomalies(outputLines, segments)` so naturally short cues matching short source text (`wordCount(source) <= 4`) and identical consecutive cues are no longer misclassified as tail garbage or reverted in duplicate-tail checks, and stopped empty `MAX_FIX_PASSES` loops early when nothing changed.
- **Hardened JSON index normalization, `'auto'` key resolution, request dedup & stale session cancellation (`src/background/translator-prompts.js`, `src/background/translator-failover.js`, `src/background/translator.js`, `src/content/main.js`)**:
  - `parseJsonResponse()` now parses numeric string keys (`"0"`) and normalizes 1-based `"n"` (`1..N` → `0..N-1`) without shifting all cues by `+1`.
  - `tryKeyForBatch()` now resolves `provider === 'auto'` via `YOUSUB_PROVIDERS.detectProviderFromKey()` before `getProviderJsonConfig()` so auto-detected Google/OpenAI/Groq keys stay in JSON mode rather than falling back to timestamp-queue text mode.
  - Added `videoId` to `translator.js`'s `inFlightRequests` `dedupKey` (`${tabId}_${videoId}_${src}_${tgt}`), tracked `activeStreamPort` in `main.js`, and gated `CHUNK`/`COMPLETE` handling on `pipelineSessionGen` to prevent fast video navigation from applying stale batches.
- **Cache schema invalidation (`src/background/cache.js`)**: Added `CACHE_SCHEMA_VERSION = 2` to `Cache.set`/`Cache.get` so pre-v2 cached translations produced under the buggy alignment path are cleanly evicted and re-translated once instead of being re-served.
- **Extractor, Coalescer & Gemini clip timestamp alignment (`src/content/main-world-extractor.js`, `src/content/subtitle-coalescer.js`, `src/background/video-transcriber.js`)**:
  - `main-world-extractor.js`: validated `parseTimestamp()` against empty/non-numeric strings (returning `NaN` cleanly instead of `0`), rejected `ENGAGEMENT_PANEL_VISIBILITY_COLLAPSED`/`MINIMIZED` stale panels in `isElementUsable()`, added support for `vm.startMs`, `vm.endMs`, and structured `vm.timestamp` objects via `extractRunsText()` in `parseGetPanelResponse()`, and stably sorted parsed `get_panel` entries by `startMs`.
  - `subtitle-coalescer.js`: added `normalizeCueIntervals()` to evenly split tied whole-second `startMs` cues and clamp overlapping intervals so `SyncEngine.findSubtitleAt` binary search always receives strictly monotonic non-overlapping ranges.
  - `video-transcriber.js`: fixed `sanitizeGeminiVideoEntries()` relative-vs-absolute detection on Batch #1 (`240s`) when a trailing relative cue slightly exceeds `240s` (`<= windowMs + 15000`), preventing premature dropping of `[0..239s]` cues.
- **Docs & Tests**: Recorded Decision 22 in `YOUSUB_DESIGN_DECISIONS.md` and added 9 regression tests across `tests/unit/merge-fixer.test.js`, `tests/unit/translator-helpers.test.js`, `tests/unit/translator-advanced.test.js`, `tests/unit/cache.test.js`, `tests/unit/subtitle-coalescer.test.js`, `tests/unit/main-world-extractor.test.js`, `tests/unit/video-transcriber.test.js`, and `tests/unit/main.test.js` (**674 → 683** across **41 suites**, **88.91% stmts / 76.10% branches / 88.82% funcs / 91.15% lines**).

### [Hotfix] Declarative `world: "MAIN"` content scripts & silent-first transcript extraction (2026-11-18)

**Fixed / Improved**

- **Eliminated MAIN-world `<script src="chrome-extension://...">` DOM injection (`manifest.json`, `src/content/subtitle-extractor.js`, `src/content/subtitle-parser.js`, `src/content/rough-translate-bridge.js`, `src/content/main-world-*.js`)**: Registered `main-world-extractor.js`, `main-world-fetcher.js`, and `main-world-translator.js` declaratively under `manifest.json` `content_scripts` with `"world": "MAIN"` and `"run_at": "document_start"` (supported in Chrome 111+ and Firefox 128+ with zero new permissions), removed DOM `<script>` injection in the 3 content bridges, dropped all 3 `main-world-*.js` files from `web_accessible_resources`, added double-registration guards + `requestId` correlation (`YOUSUB_EXTRACT_CAPTIONS` → `YOUSUB_CAPTION_TRACKS`), and removed the `?v=` timestamp cache-buster & pre-import production log from `src/content/loader.js` (Decision 21).
- **Silent Innertube transcript extraction & auto-close panel fallback (`src/content/main-world-extractor.js`)**: Reversed Watch extraction priority to try silent background Innertube APIs (`/youtubei/v1/get_panel` `PAmodern_transcript_view`, `/youtubei/v1/next` parameter discovery, and classic `getTranscriptEndpoint` → `/youtubei/v1/get_transcript`) BEFORE touching the DOM, eliminating visible Transcript panel flashes on supported videos while still reusing already-open user panels untouched. When the DOM `"Show transcript"` fallback is needed, `closeTranscriptPanel()` now automatically closes the panel (`#visibility-button button`) and collapses `#collapse` in `finally` right after parsing so YouTube's transcript UI never stays open on screen.
- **Docs & Tests**: Reconciled `YOUSUB_PROJECT_SPEC.md` §2.5/2.7/Appendix E and recorded Decision 21 in `YOUSUB_DESIGN_DECISIONS.md`; updated & expanded `tests/unit/main-world-extractor.test.js`, `tests/unit/subtitle-extractor.test.js`, `tests/unit/subtitle-parser.test.js`, `tests/unit/rough-translate-bridge.test.js`, and `tests/unit/main-world-fetcher.test.js` (**669 → 674** across **41 suites**, **88.59% stmts / 74.99% branches / 88.15% funcs / 90.88% lines**). Verified live Chromium `"world": "MAIN"` cross-world `postMessage` extraction + DOM auto-close in headless Edge `157.0.4341.60` against local `https://www.localhost`.

### [Hotfix] Async error & rejection resilience audit (2026-11-18)

**Fixed / Improved**

- **Unhandled promise & fallback error cleanup (`src/content/subtitle-parser.js`, `src/content/video-binder.js`, `src/background/service-worker.js`, `src/popup/popup.js`, `src/options/tab-translation.js`, `src/options/translation-row.js`)**:
  - Added `script.onerror` cleanup and downgraded expected missing-caption empty fallback in `SubtitleParser.fetch()` (`console.error` → `devWarn`) so captionless videos using Gemini fallback no longer emit spurious red console errors.
  - Guarded `VideoBinder` `MutationObserver.observe()` target with `document.body || document.documentElement`.
  - Wrapped `browser.runtime.openOptionsPage()`, `browser.tabs.query()`, `PipelineTelemetry` unawaited calls, `browser.storage.local.*`, `browser.permissions.request()`, and `YOUSUB_CLEAR_CACHE` / `YOUSUB_CLEAR_VIDEO_CACHE` `sendMessage` chains with safe rejection handlers so Popup/Options/SW do not leak unhandled rejections or freeze the Clear Page Cache button.
- **Tests**: Added regression tests for `SubtitleParser` `script.onerror`, `Popup` `YOUSUB_CLEAR_VIDEO_CACHE` rejection recovery, and `Options` `YOUSUB_CLEAR_CACHE` rejection handling (+3 tests, **666 → 669** across **41 suites**, **88.84% stmts / 75.07% branches / 87.83% funcs / 91.12% lines**).

### [Hotfix] Stage pill race fix, human-readable labels & Appearance toggle (2026-11-18)

**Fixed / Improved**

- **Tight subtitle backdrop padding (`src/content/overlay.css`)**: Added `#yousub-status-container:empty { display: none; }` and `#yousub-text-translated:empty { display: none; }` (removing the phantom `8px margin-bottom + 8px flex gap = 16px` empty cushion above subtitle text when no toast is shown), tightened `#yousub-overlay` padding (`2px 6px`, Shorts `2px 6px`), container gap (`4px`), border-radius (`6px`), and `.yousub-text-line` line-height (`1.2`).

- **Eliminated cross-context telemetry race (`src/shared/pipeline-telemetry.js`, `src/content/main.js`)**: `readSnapshotFromStorage()` now queries `storage.session` and `storage.local` in parallel and selects the freshest snapshot via `pickFreshestSnapshot()` (timestamp-first with same-run stage tie-breaking) so privileged background updates no longer miss newer content-script writes in `storage.local`. Parallelized `persistSnapshot()` writes across both areas. `processEntries()` now awaits `PipelineTelemetry.reset()` (with a shared `runId` threaded from `startSubtitlePipeline()` through `processEntries()` and `startGeminiVideoFallback()`) before opening `yousub-stream`, while `isStaleStageRegression()` prevents delayed same-run resets (such as `COALESCE`) from overwriting later stages (`ROUTE` / `COMPLETE`). `processEntries()` error handling also clears the stage pill cleanly.
- **Readable on-player stage pill (`src/content/overlay.js`)**: Replaced terse shorthand/internal stage names (`229c`, `COALESCE`, `EXTRACT`) with clear labels (`229 cues`, `Merging cues...`, `Translating...`, `Scanning subtitles...`, `Verifying...`, `Syncing...`), and hides the `Next` chip and trailing arrow whenever no follow-up step/batch exists (`Next: —` removed).
- **Appearance setting to disable pill (`src/options/options.html`, `src/options/tab-appearance.js`, `src/content/overlay.js`, `_locales/{en,ja}/messages.json`)**: Added `"Show translation status pill on video"` (`#show-stage-pill`, saved as `yousub_appearance.showStagePill`, default `true`) in Settings → Appearance; disabling it hides the pill immediately while leaving Popup and Debug Inspector graphs active.
- **Tests**: Added 2 race/freshest-snapshot regression tests in `tests/unit/pipeline-telemetry.test.js`, updated `tests/unit/options-ui.test.js`, aligned microtask drain turns in `tests/unit/main.test.js` & `tests/unit/debug-ui.test.js`, and added pill readability/toggle test in `tests/unit/overlay.test.js` (+3 tests, **663 → 666** across **41 suites**, **88.78% stmts / 75.07% branches / 89.38% funcs / 91.07% lines**).

### [Hotfix] Overlay auto-fit width, bottom-anchored upward growth & dynamic control-bar dodge (2026-11-18)

**Fixed / Improved**

- **Auto-shrinking width & upward-only vertical growth (`src/content/overlay.js`, `src/content/overlay.css`)**: Replaced fixed custom `width: <widthPct>%` and hardcoded `min-width: 200px` with `width: fit-content; min-width: 0; max-width: <maxWidthPct>%`, shrinking snugly around short cues while wrapping cleanly at the user's chosen `maxWidthPct`. Migrated custom layout state from `(leftPct, topPct, widthPct)` to bottom-anchored centered `(centerXPct, bottomPct, maxWidthPct)` (`top: auto`, flex `justify-content: flex-end`, dynamic edge clamping in `syncOverlayBounds()` and backward-compatible `normalizeLayout()` migration) so multi-line cues grow strictly upward from the fixed bottom baseline. Corner resize handles temporarily activate `.yousub-resizing` for clear max-width boundary preview during drag, while corner handles use `z-index: 2` over slightly narrower `30px` move/reset handles for crisp corner grip on short pills.
- **Dynamic `.ytp-chrome-bottom` bar dodge (`src/content/overlay.js`, `src/content/overlay.css`)**: Replaced the hardcoded `52px` default-only `--yousub-offset` with live control-bar measurement via `MutationObserver` (`.ytp-autohide` / `.ytp-autohide-active` / `.ytp-hide-controls`) + `ResizeObserver` on both `playerElement` and `.ytp-chrome-bottom` (`playerBottom - barTop + 10px` saved to `--yousub-bar-clearance`), governed by a unified CSS dynamic floor `bottom: min(var(--yousub-max-bottom, 100%), max(userBottom, var(--yousub-bar-clearance, 0px)))` across both default and custom positions. Bar clearance suspends during drag (`z-index: 70`) so users can place subtitles near the bottom edge, then smoothly glides the box above controls on hover and drops it back on autohide.
- **Tests**: Updated 4 layout/geometry assertions and added 2 unit tests in `tests/unit/overlay.test.js` (+2 tests, **661 → 663** across **41 suites**, **88.77% stmts / 74.93% branches / 89.40% funcs / 91.05% lines**; `overlay.js` **92.96% lines**).

### [Hotfix] Sparrow flow stage accuracy & model label readability (2026-11-18)

**Fixed**

- **Accurate per-stage node & pipe states (`src/popup/pipeline-flow-view.js`)**: Extracted `deriveFlowVisualState()`, `deriveRouteVisualState()`, and `resolveActiveRouteIndex()` so unreached downstream stages (`Verify / Fix`, `Sync & Cache`) stay `node-standby` / `flow-pipe-standby` with `'Waiting...'` labels instead of glowing `node-active` or showing `'Verify Clean'` during `EXTRACT` / `COALESCE` / initial `ROUTE`. Replaced the misleading Router → Sync shortcut split with a linear sequential flow (`Extract ↓ Coalescer -> Router -> Verify / Fix ↓ Sync & Cache`), localized `NO_SUBTITLES` / `LIVE_STREAM_DETECTED` errors to `1. Extract` in both stepper and DAG, and accurately displayed `'Checking...'` / streaming partial progress during multi-batch translation.
- **Full model name legibility (`src/popup/pipeline-flow-view.js`, `src/popup/popup.css`, `src/debug/debug.css`)**: Widened the center compact router column (`midW` 86 → 104, label cap 13 → 22), added `.is-compact-long` font scaling and native `<title>` hover tooltips so models like `gemini-2.5-flash-lite` render completely without clipping to `gemini-2.5-f…`.
- **Tests**: Added unit test suite `tests/unit/pipeline-flow-view.test.js` (+5 tests, **656 → 661** across **41 suites**, **88.75% stmts / 75% branches / 89.28% funcs / 90.98% lines**).

### [Hotfix] No-transcript button feedback, fast no-caption probing & stale-tab recovery (2026-11-18)

**Fixed**

- **Stale-tab & instant UI feedback (`src/popup/popup.js`, `src/popup/popup.css`)**: Clicking `TRANSLATE` now includes `videoId`, renders an optimistic initial `EXTRACT` Sparrow flow card immediately inside `#pipeline-visualizer`, uses distinct inviting button contrast (`.primary-btn` vs active `.primary-btn.active`), and automatically schedules `yousub_autostart_video` + reloads the active YouTube tab when `browser.tabs.sendMessage` rejects on an already-open tab after an extension reload.
- **Extraction feedback, autostart & active-state tracking (`src/content/main.js`)**: Added immediate `PipelineTelemetry.reset(..., { stage: 'EXTRACT' })` and a `'Checking video subtitles...'` status toast inside `startSubtitlePipeline()` (cleared upon extractor callback), consumed `yousub_autostart_video` in `onEnter()`, tracked `isPipelineActive` + `activeGeminiFallback` inside `YOUSUB_GET_STATE` and `showNoSubtitlesPrompt()`, and guarded overlapping extraction sessions via `pipelineSessionGen`.
- **Fast no-caption probing (`src/content/main-world-extractor.js`, `src/content/page-detector.js`)**: Added JSDOM-safe `isElementUsable()` filtering so hidden/stale SPA transcript nodes are ignored, skipped expanding description / 10s segment polling / unnecessary `get_panel` requests on trackless regular watch videos when no transcript button exists, and added initialized `window.location` fallback to `PageDetector.getCurrentVideoId()`.
- **Gemini router visibility (`src/background/service-worker.js`)**: Pre-populated `router: { activeProvider: 'google', activeModel }` at `TRANSCRIBE_WINDOW` dispatch so the live UI shows the active model while the first video window is in flight.
- **Tests**: **652 → 656** passing across 40 suites (**88.65% stmts / 74.41% branches / 89.17% funcs / 90.92% lines**; ESLint 0, Prettier clean, `[VERIFY OK]`).

### Phase 80 — Sparrow-Style Pipeline & Flow Visualizer (Past / Present / Future Telemetry + Soft Non-Glaring Palette) (2026-11-18)

**Added**

- `src/shared/pipeline-telemetry.js` — unified cross-context telemetry store (`yousub_pipeline_<videoId>` mirrored across `storage.session` and LRU-pruned `storage.local` index max 5), tracking extraction waterfall steps, `SubtitleCoalescer` stats (`rawCount -> coalescedCount`), multi-key/model router & failover routes, `MergeFixer` / verification counts, per-batch states (`DONE`, `IN_FLIGHT`, `PREFETCH`, `PENDING`, `FAILED`), playhead seek jumps (`SEEK_PRIORITY`), sync/cache sinks, and computed `Past / Present / Future` horizon summaries.
- `src/popup/pipeline-flow-view.js` — reusable Sparrow Wallet-inspired Left-to-Right SVG node & cubic-bezier pipe graph (`Inputs + Coalescer -> Model Router -> Verify & Sync/Cache`), 4-stage stepper, segmented batch timeline bar with playhead marker and seek highlight, and 3-horizon status rows rendered inside Popup (`#pipeline-visualizer`) and Batch Inspector (`#pipeline-inspector`).
- On-player compact stage indicator pill `#yousub-stage-pill` (`Overlay.updateStagePill` / `clearStagePill`) showing `[Past] -> [Present] -> [Next]` during active translation/seek with auto-hide 2.5s after `COMPLETE`.
- Synchronized EN and JA i18n keys (`pipelineStage*`, `pipelineHorizon*`) in `_locales/{en,ja}/messages.json`.
- Unit test suite `tests/unit/pipeline-telemetry.test.js` and expanded tests in `health.test.js`, `service-worker.test.js`, `popup-ui.test.js`, `debug-ui.test.js`, and `overlay.test.js`.

**Changed**

- Fixed all telemetry gaps: `service-worker.js` now writes `yousub_stats_<videoId>` during streaming translation (`YOUSUB_TRANSLATE_STREAM` cache hit, live progress, and completion) and Gemini video fallback (`yousub-gemini-video`), `video-transcriber.js` now records `saveDebugBatch()` entries with `windowRange` metadata, and `HealthManager.getSummary()` (`src/background/health.js`) resolves `'auto'` providers and migrates deprecated model IDs via `YOUSUB_PROVIDERS.resolveModel()`.
- Refactored `src/popup/popup.css`, `src/debug/debug.css`, and `src/content/overlay.css` onto a calm, non-glaring dark palette (`#111622` canvas, `#182030` cards, sage teal `#34d399`, periwinkle sky `#60a5fa`, muted lavender `#a78bfa`, warm ochre `#f59e0b`, soft rose coral `#f87171`).
- Upgraded `src/debug/debug.html` + `src/debug/debug.js` (`type="module"`) to an interactive Pipeline & Batch Inspector with live `storage.onChanged` refresh and clickable batch filter pills.

**Tests**: Included in Phase 79–80 combined verification (**623 → 652 tests** across **40 suites**).

### Phase 79 — Subtitle Alignment Overhaul, Core Bugfixes, Semantic Coalescing & Seek-Aware Priority (2026-11-18)

**Added**

- `src/content/subtitle-coalescer.js` (`SubtitleCoalescer`) — coalesces consecutive fragmented ASR/transcript cues into complete semantic clauses/sentences prior to batching & translation when lacking terminal punctuation, gap `<= 500ms` (`<= 1500ms` for bridged DOM transcripts), duration `<= 7000ms`, and text length `<= 120` Latin chars (`<= 60` CJK chars), preserving exact `[first.startMs, last.endMs]` timing.
- Seek-aware batch priority queue in `src/background/translator.js` (`buildBatchQueue`, `findBatchIndexForPlayhead`, `selectNextPendingBatchIndex`): orders translation by playhead anchor batch -> 1-batch lookahead -> forward batches -> earlier backfill, dynamically interrupted by `{ type: 'SEEK_PRIORITY', playheadMs }` over `yousub-stream` when seeking in `src/content/main.js`. (`MAX_LINES_PER_BATCH` kept at `50` per Rule 12.)
- Unit test suite `tests/unit/subtitle-coalescer.test.js` and regression tests in `merge-fixer.test.js`, `providers.test.js`, `translator-helpers.test.js`, `translator-translate.test.js`, `translator-advanced.test.js`, `service-worker.test.js`, and `main.test.js`.

**Changed**

- **Fix A1 (`src/background/merge-fixer.js`)**: `buildRealignment()` now stops pushing indices at `corrected.length >= N` (eliminating out-of-bounds index `50` on 50-line batches); `MergeFixer.fix()` handles `detectCascadeShifts()` in-place (`[position, position + direction]`) without shifting later valid lines downward.
- **Fix A2 (`src/background/merge-fixer.js`)**: `_computeLineCascadeScore()` now requires a misplaced preserved-token signal (`tokenScore !== null && tokenScore > 0.3`) before flagging a cascade shift, preventing punctuation/length variance false positives.
- **Fix A3 (`src/background/translator-quality.js`)**: `retranslateShiftedLines()` and `retranslateWithVerification()` filter `pendingIndices` to valid integer bounds within `0 .. segments.length - 1` and guard `segments[idx]` access, fixing `Cannot read properties of undefined (reading 'startMs')`.
- **Fix A4 (`src/background/providers.js`, `src/background/translator-failover.js`)**: `Providers.callGemini()` defaults `thinkingConfig: { thinkingBudget: 0 }` on `gemini-2.5-*` models unless overridden, and `callProviderWithRetry()` sets `BATCH_REQUEST_TIMEOUT_MS = 35000` (up from 15s) to eliminate `signal is aborted without reason` timeouts.
- `src/background/service-worker.js` skips length-mismatched legacy cache entries when coalescing changes segment counts.

**Tests**: 623 → **652** (+29 tests across 40 suites; global coverage **88.67% stmts / 74.13% branches / 89.00% funcs / 90.91% lines**; ESLint 0, Prettier clean, `[VERIFY OK]`; `npm audit`: 0 runtime / 37 high dev-only `picomatch` advisories in `jest`/`lint-staged`).

### Phase 78 — Gemini YouTube URL Fallback (Playback-Driven 1-Batch Lookahead) & SRT/VTT Import (2026-11-17)

**Added**

- `src/background/video-transcriber.js` — multimodal Gemini YouTube URL (`fileData.fileUri`) transcription & translation fallback for public VODs/Shorts lacking transcripts (`DEFAULT_WINDOW_SEC = 240`, `DEFAULT_FPS = 0.2`, `MEDIA_RESOLUTION_LOW`, `thinkingBudget: 0` on Gemini 2.5+, automatic relative-vs-absolute timestamp offset normalization, overlap/drift clamping, error classification).
- `src/content/gemini-fallback-scheduler.js` — playback-driven 1-batch lookahead + seek-jump state machine (`createGeminiFallbackScheduler`) and MV3 keepalive port fetcher (`createGeminiPortFetcher`). Processes the active window first, prefetches at most 1 window ahead, waits until playback enters the prefetched window before requesting the next, and aborts stale prefetches immediately on seek jumps.
- `.srt` and `.vtt` subtitle parsing (`SubtitleParser.parseTimestampMs`, `parseSrt`, `parseVtt`, `parseSubtitleFile`) in `src/content/subtitle-parser.js`.
- Interactive `"Import .srt / .vtt"` button + drag-and-drop zone directly inside `"Could not find subtitles"` / fallback status toasts (`Overlay.showStatus` sticky/action options + `Overlay.clearStatus` + `overlay.css` styles), plus a `"Use Gemini AI fallback when video has no captions"` toggle in `options.html` / `tab-translation.js` (EN/JA i18n in `_locales/`).
- `SyncEngine.startDynamic` / `start(..., { allowEmpty: true })` and `SyncEngine.mergeBatchEntries` for out-of-order dynamic batch merging; incremental `Cache.getGenerated` / `setGenerated` / `mergeGeneratedBatch` (`sl = 'gen'`) in `src/background/cache.js`.
- New test suites `tests/unit/video-transcriber.test.js` and `tests/unit/gemini-fallback-scheduler.test.js`, plus expanded unit coverage across `subtitle-parser.test.js`, `sync-engine.test.js`, `overlay.test.js`, `cache.test.js`, `providers.test.js`, `service-worker.test.js`, `main.test.js`, and `options-ui.test.js`.

**Changed**

- `src/background/providers.js` — extended `callGemini()` with optional `parts`, `mediaResolution`, `thinkingBudget`, and non-thought `parts` aggregation in `handleResponse()`.
- `src/background/service-worker.js` — added `yousub-gemini-video` port (`TRANSCRIBE_WINDOW`, `CANCEL_BATCH`, `PING`/`PONG`, disconnect abort) and `YOUSUB_CHECK_GEMINI_AVAILABLE`, `YOUSUB_GET_GENERATED_CACHE`, `YOUSUB_SAVE_GENERATED_CACHE` message handlers.
- `src/content/main.js` & `manifest.json` — wired generated cache restoration, live-stream skip, Gemini fallback scheduler, and `.srt`/`.vtt` file import on missing-transcript paths; exposed `gemini-fallback-scheduler.js` in `web_accessible_resources`.
- `privacy-policy.md` — disclosed optional transmission of public YouTube video URLs to the user's configured Google Gemini endpoint when transcripts are unavailable.

**Tests**: 592 → **623** (+31 tests across 38 suites; ESLint 0, Prettier clean, `npm audit` 0 vulnerabilities, coverage threshold met).

## [0.2.5] - 2026-11-17

### [Hotfix] Live Groq model/JSON-mode compatibility & 2026 YouTube Shorts extraction (2026-11-17)

**Problem**: Live `.env` smoke testing against `v0.2.4` caught two real-world regressions: (1) Groq removed `llama-3.3-70b-versatile` (404), and `openai/gpt-oss-120b`/`20b` failed with `HTTP 400 json_validate_failed` on short batches because `estimatedOutputTokens = segments.length * 130` (390 tokens for 3 lines) was exhausted by reasoning tokens; (2) 2026 desktop web YouTube Shorts dropped `[is-active]` / `#menu` -> `Description` -> `Show transcript` DOM controls and returned empty `timedtext` bodies (`pot=`-gated), causing `Could not find subtitles` across all tested Shorts.

**Changed**

- `src/shared/providers-registry.js` — updated Groq built-in models to live endpoints (`openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3.8-27b`), set `defaultModel: 'openai/gpt-oss-120b'`, added `deprecatedModels` map + `resolveModel()` helper.
- `src/background/providers.js` — extracted `resolveTarget()` shared by `chat()`/`chatStream()` to migrate deprecated Groq models; added `reasoning_effort: 'low'` for Groq `gpt-oss-*` models and capped Groq `qwen/qwen3.8-27b` `max_tokens` at `900` (within 1000 OTPM limit).
- `src/background/api-manager.js`, `src/background/translator-failover.js`, `src/background/translator-quality.js`, `src/background/translator.js` — normalized stored deprecated Groq model IDs without duplicate rotation clones; raised minimum `maxTokens` floors (`>= 1500` JSON / `>= 1024` text, `>= 1500` verification, `800` context summary).
- `src/content/main-world-extractor.js` — added active `#shorts-player` metadata lookup (ignoring stale `ytInitialPlayerResponse` from prior Shorts), normalized `\u00a0` spaces, and added XHR Innertube `/youtubei/v1/get_panel` (`PAmodern_transcript_view`) transcript extractor with `/youtubei/v1/next` param discovery fallback.
- `src/content/overlay.js`, `src/content/overlay.css`, `src/content/video-binder.js` — added `#shorts-player` / `ytd-shorts` selectors and non-destructive stale check when `[is-active]` is absent; changed `.yousub-shorts` width from `90vw` to `max-width: 90%; width: max-content;` so vertical Shorts subtitles do not clip horizontally.
- `package.json`, `package-lock.json`, `manifest.json`, `src/shared/constants.js` — bumped version `0.2.4` -> `0.2.5`.

**Tests**: 583 -> **592** (+9 tests across 36 suites) covering Groq model migration, token/reasoning safeguards, Shorts `#shorts-player` + `get_panel` + `/next` extraction, overlay reuse, and video binding.

### Technical Debt Hardening Pass (`TODO.md` T1–T17, T19–T21) (2026-11-17)

**Added**

- `tests/unit/main.test.js` (resolves DEFERRED **D9**): harnesses `src/content/main.js` without timer/observer leaks; covers `YOUSUB_ROUGH_TRANSLATE` (`return true`, length preservation, `.catch` → all-null), DOM-scrape + fallback-fetch `sourceLang` threading (`'' → 'auto'`), streaming idle watchdog/partial preservation, and `PageDetector` lifecycle.
- `tests/unit/service-worker.test.js` — unit tests for all `runtime.onMessage` handlers and `yousub-stream` port lifecycle/disconnect abort.
- `tests/unit/translator-advanced.test.js` — characterization tests for streaming (`Providers.chatStream`), MergeFixer/foreign-script retranslation, untranslated LLM verification, 3-round completeness sweep, Groq oversized waterfall, and 413 context-strip retry.
- `tests/unit/popup-ui.test.js`, `tests/unit/options-ui.test.js`, `tests/unit/debug-ui.test.js` — jsdom UI glue tests mounted against the real HTML pages (`popup.html`, `options.html`, `debug.html`).
- `tests/unit/main-world-fetcher.test.js`, `tests/unit/main-world-extractor.test.js` — MAIN-world IIFE tests with mocked `XMLHttpRequest` and YouTube watch/Shorts/Innertube fixtures.
- `src/background/translator-prompts.js`, `src/background/translator-quality.js`, `src/background/translator-failover.js` — cohesive DAG split extracted from `translator.js` (Rule 12 honored: `MAX_LINES_PER_BATCH` stays 50; `_internals` preserved identically).
- `src/options/options-modal.js`, `src/options/translation-row.js` — extracted shared accessible modal and row/health-badge helpers from `tab-translation.js`.
- `scripts/test-log.js` (`npm run test:log`, Rule 6.5) — writes test runs to `logs/jest-latest.log` and structured JSON to `logs/jest-latest.json`.
- `npm run verify` script + `.husky/pre-push` hook mirroring `.github/workflows/test.yml` (`lint` + `format:check` + `test:log` + `package`).

**Changed**

- **Dependencies & security (T1–T4, resolves DEFERRED D5)**: bumped `adm-zip` `^0.5.17` → `^0.6.1`, updated minor dev deps (`jest`/`@jest/globals`/`jest-environment-jsdom` `30.3.0` → `30.5.2`, `eslint`/`@eslint/js` `9.39.4` → `9.39.5`, `globals` `17.7` → `17.14`, `prettier` `3.8.4` → `3.10.1`), and added version-scoped `package.json` `overrides` (`"glob@>=9.0.0": "^14.0.6"`, `"minimatch@>=7.0.0": "^11.0.9"`). `npm audit`: **0 vulnerabilities** (down from 16 = 1 low / 11 moderate / 4 high).
- `tests/mocks/chrome.js` — silenced expected SUT `console.{log,warn,error,info,debug,group,groupEnd}` noise during tests (override with `YOUSUB_TEST_VERBOSE_CONSOLE=1`); added `_listeners` tracking on `runtime.onMessage`, `runtime.onConnect`, `storage.onChanged` plus `runtime.connect`, `permissions`, `tabs.create` mocks.
- `tests/unit/subtitle-parser.test.js`, `tests/unit/overlay.test.js` — added fetch pipeline/fallback and drag/resize/clamping/Shorts/ResizeObserver coverage.
- `jest.config.cjs` — ratcheted global `coverageThreshold` from `38/34/36/38` → `84/72/84/85` (exceeds Milestone-7 exit target ≥ 70%).
- `assets/preview_bg.jpg` (1.15 MB → 132 KB at 640x640 Q82) + `scripts/package.js` excludes unused `assets/logo_618.png`.
- Docs synced (`CLAUDE.md`, `YOUSUB_PROJECT_SPEC.md`, `DEFERRED.md`, `ROADMAP.md`, `MEMORY.md`, `TODO.md`); cleaned scratch files `tmp/test_logic.js`, `tmp/test_parser.js`, `tests/unit/jest_output.txt` (preserved personal/source files in `assets/icons/` untouched on disk for manual developer handling).
- Synced published privacy-policy gist (`15f9846972ccb68a120d29e988f42847`) with `privacy-policy.md`, created private GitHub repository `Masaru-urasaM/YouSub`, and slimmed `TODO.md` after clearing the technical-debt backlog.

**Tests**: 521 → **583** (+62 tests across 36 suites; monotonic, Rule 6). Coverage: **88.76% stmts / 75.12% branches / 88.79% funcs / 90.14% lines** (up from 47.34% / 43.99% / 44.42% / 47.26%). ESLint 0, Prettier clean, `npm audit` 0 vulnerabilities, `npm run package` `[VERIFY OK]`.

## [0.2.4] - 2026-07-06

### Phase B — Restore on-device rough back-translation for merge verification (best-effort) (2026-07-06)

**Problem**: The [Privacy P0] fix (below) removed the Google Translate network fallback from `RoughTranslator`, and the pre-existing on-device tier never actually ran in the service worker (Chrome's `Translator` API is documented as unavailable in Web/Service Workers, and the old code only probed the deprecated `self.translation` / `self.ai.translator` shapes). Net effect: `MergeFixer`'s back-translation cross-check — the layer that rejects false-alarm line-merges (`verifyRatio < VERIFY_THRESHOLD`) plus the rough-based best-fit — was fully inert. Phase B restores it **without** re-introducing any network egress, by moving rough back-translation to the YouTube page's MAIN world (where the stable on-device `Translator` global is available, Chrome 138+) and having the service worker delegate to it. Pre-approved as a 4-sub-phase epic (B-a…B-d). Resolves the "open follow-up" in Decision 15; the source-language derivation it requires is Decision 16.

**Added**

- `src/content/main-world-translator.js` — MAIN-world IIFE that runs the on-device `Translator`. Opportunistic: translates only when `availability === 'available'` (never triggers/awaits an in-path model download — that can require user activation and would stall merge-fixing), caches the `create()` **promise** per `${src}->${tgt}` pair, maps each line via `Promise.allSettled` (rejected/empty → `null`), and always replies with `translations.length === texts.length`. Registers no Trusted Types policy (it has no HTML/script-URL sink). Double-injection guarded; performs **NO network request**.
- `src/content/rough-translate-bridge.js` — content-world ESM bridge: injects the main-world script on demand (idempotent), correlates requests by `requestId`, defers the post, and resolves to all-`null` on a ~2.5s content-side timeout (**never rejects**; empty batch → `[]` with no round-trip).
- `tests/unit/main-world-translator.test.js`, `tests/unit/rough-translate-bridge.test.js`, `tests/unit/rough-delegate.test.js` — unit coverage for the main-world IIFE, the content bridge, and the SW-side delegate factory.

**Changed**

- `src/background/merge-fixer.js` (B-b) — `MergeFixer.fix` and `verifyAndRefineMerge` gained an optional trailing `roughTranslate` delegate, forwarded to **both** the classic and shift-realignment verification call sites; absent → byte-identical prior behavior (falls back to the in-worker `RoughTranslator` seam). Hardened the result coercion: a non-array / wrong-length / non-string-element / rejecting delegate degrades to per-line `null`.
- `src/content/subtitle-extractor.js` (B-c) — new pure `deriveSourceLang(tracks)` (a concrete language only for the unambiguous single-track case, else `'auto'` — a wrong concrete language is worse than `'auto'`, which cleanly disables on-device translation); passed as a 4th callback argument. See Decision 16.
- `src/content/main.js` (B-a/B-c) — threads the derived `sourceLang` through `processEntries` / `requestTranslationStreaming` (was a hardcoded `'auto'`), coerced `sourceLang || 'auto'`; added the `YOUSUB_ROUGH_TRANSLATE` `onMessage` handler that delegates to the bridge (`return true` to keep the async channel open; `.catch` → all-`null`).
- `src/background/translator.js` (B-d) — `finalizeSuccessfulBatch` builds `buildRoughTranslateDelegate(tabId, options.src)`, which round-trips to the content script via `browser.tabs.sendMessage` (3s timeout backstop, `ROUGH_DELEGATE_TIMEOUT_MS`) and forwards it into `MergeFixer.fix`. Gated: returns `undefined` (→ in-worker seam) when `src === 'auto'` or there is no `tabId`, so clean batches (no merge detected) add **zero** extra round-trips.
- `src/background/cache.js` + `src/background/service-worker.js` (B-c review, Option A) — added `Cache.hasAnyForVideoTarget(videoId, tl)`, a **source-language-agnostic** auto-start existence probe. `sourceLang` now participates in the cache key (Decision 16), but `YOUSUB_CHECK_CACHE` fires on page enter **before** extraction (source unknown); a probe pinned to `'auto'` missed single-track entries cached under a concrete code and silently stopped auto-start. The probe now matches any `(videoId, tl)` via a structured read of the **metadata index only** (a single storage key — never `get(null)` the whole cache), deferring TTL to the serve-time `Cache.get`.
- `manifest.json` (B-a) — added `src/content/main-world-translator.js` to `web_accessible_resources` (the injected main-world script; the ESM bridge needs no WAR entry).

**Verification (2026-07-06 adversarial review)**: a 6-lens / 10-agent review (contract chain · hot-path perf · MAIN-world/MV3 · privacy continuity · source-language derivation · tests), each finding independently refuted before acceptance, found **zero code defects** — no correctness, contract, privacy, performance, or MV3 issue. All 4 confirmed findings were test-coverage gaps: added tests for the main-world IIFE (`coverage-2`, P1) and the `finalizeSuccessfulBatch → delegate → MergeFixer.fix` forwarding seam (`coverage-1`, P2), and strengthened the delegate-argument assertions on both `MergeFixer.fix` verification call sites (`coverage-4`, P3). The `main.js` `YOUSUB_ROUGH_TRANSLATE` handler coverage gap (`coverage-3`, P2) is folded into DEFERRED **D9** (no `main.js` unit harness; the handler code was verified correct by the review — building a partial harness risks leaking observers/timers into the jest env).

**Tests**: 469 → **521** (+52 across Phase B; monotonic, Rule 6). Full suite **521/521 green** (28 suites); ESLint 0, Prettier clean; coverage gate green (`main-world-translator.js` 0% → covered). `MAX_LINES_PER_BATCH` untouched (Rule 12).

### [Privacy P0] Remove the Google Translate fallback from rough-translation (2026-06-30)

**Problem**: `RoughTranslator` (used internally by `MergeFixer` to verify suspected subtitle-line merges) had a two-tier design: Chrome's on-device Translator first, then a fallback that sent the subtitle text to `translate.googleapis.com` (`client=gtx`). That fallback fired without user opt-in whenever a line-merge/shift was suspected, and always fired on browsers without an on-device Translator (Firefox / older Chrome). It contradicted `privacy-policy.md` ("never transmitted to any third party" / "No data is sent to any other external service") — a Chrome Web Store removal-grade policy + ethics issue that also undercut YouSub's "no third-party / no first-party server" positioning. Surfaced by the 2026-06-30 multi-agent professionalization audit; verified against source (`rough-translator.js:64-67`, `merge-fixer.js:466`).

**Changed**

- `src/background/rough-translator.js` — removed `_translateWithGoogle` and the network fallback; `RoughTranslator.translate()` is now **on-device only** and returns `null` when on-device translation is unavailable. Removed the now-orphaned `GT_TIMEOUT_MS` constant and the `_translateWithGoogle` entry from `_internals`. Added a module header documenting the no-network / privacy intent and the service-worker limitation (below).
- `manifest.json` — removed the now-unused `https://translate.googleapis.com/*` host permission (a permission **reduction** — shrinks the install-time host warning, no re-justification needed). The Gemini provider host `generativelanguage.googleapis.com` is unrelated and stays.
- `privacy-policy.md` — corrected the display-settings storage area (`chrome.storage.sync` → `chrome.storage.local`, matching the code at `tab-appearance.js:34,98`); added a transparency note that the on-device translation API runs locally with no network transmission; added a "Limited Use" disclosure section.

**Behavioral impact (verified against Chrome docs, 2026-06-30)**: Chrome's on-device Translator API is documented as **not available in Web/Service Workers**, and this module only probed the **deprecated** `self.translation` / `self.ai.translator` shapes (the stable API since Chrome 138 is the top-level `Translator` global). Both facts mean the on-device tier **never actually ran** in YouSub's background service worker — Google Translate was carrying **100%** of rough-translation. Removing it therefore makes `RoughTranslator.translate()` return `null` in the SW, so `MergeFixer.verifyAndRefineMerge` always takes its pre-existing `fallback: true` path: the **back-translation cross-check** (the `verifyRatio < VERIFY_THRESHOLD` false-alarm rejection at `merge-fixer.js:351-357`, plus the rough-translation best-fit) is now inert. The fully-offline cascade/heuristic merge signals (Decision 1) are **unaffected** and remain the primary detector. Net: privacy is now literally correct; merge/shift handling continues via the offline signals but loses the back-translation confirmation layer. The planned strict `json_schema` upgrade (audit P1) reduces line-merges at the source, blunting this. The inert on-device scaffolding is retained pending a decision on whether to move rough-translation to a content-script context where the `Translator` global works (see Decision 15).

**Tests**: `tests/unit/rough-translator.test.js` rewritten — dropped the obsolete Google-fallback tests, added assertions that `RoughTranslator` **never** performs a network request, plus on-device empty-result / creation-failure / batch-order cases. Suite total **468 → 469** (net +1; monotonic, Rule 6). Full suite **469/469 green**, ESLint 0, Prettier clean. `merge-fixer.test.js` unaffected (it stubs `RoughTranslator.translateBatch`).

**Manual follow-up (developer)**: update the canonical published privacy-policy gist (linked by the store listings) to match `privacy-policy.md`.

## [0.2.3] - 2026-06-30

> Built and committed (`e7dde7a`) but **never uploaded to the store**; superseded by 0.2.4 (which folds in the [Privacy P0] fix + Phase B above). Retained here as the historical build boundary.

### [Hotfix] Chrome dev-load warning `'background.scripts' requires manifest version of 2 or lower` (2026-06-25)

**Problem**: Loading the project root unpacked in Chrome (the daily dev workflow) showed a warning on `chrome://extensions`. The source `manifest.json` carried **both** `background.service_worker` (Chrome MV3) and `background.scripts` (Firefox MV3) for cross-browser support; Chrome warns on the Firefox-only `scripts` key. Non-fatal (Chrome still loads via `service_worker`), but noise. The shipped ZIPs were already clean — the build strips the foreign key per platform.

**Changed**

- `manifest.json` — removed the Firefox-only `"scripts": ["src/background/service-worker.js"]` line from `background`; the source manifest is now Chrome-clean (`service_worker` + `type: module` only) → no `chrome://extensions` warning on dev-load.
- `scripts/package.js` — the Firefox build transform now **injects** `background.scripts` (derived from the `service_worker` path) before deleting `service_worker`, instead of relying on it being present in source. The Chrome transform is unchanged (its `delete m.background.scripts` is now a defensive no-op). Firefox ZIP output is functionally identical (key order differs only).
- `scripts/package.js` — hardened `verifyZip`: the Firefox ZIP is now asserted to **contain** `background.scripts` (catches a regression in the new transform).

**Decision rationale**: Developer confirmed YouSub is only ever tested/released on **Chrome** (never Firefox), so making the source manifest Chrome-clean has no downside. (Tradeoff noted: this would break Firefox dev-from-source, which Firefox stable can't run with `service_worker`-only — but that workflow does not exist here. The Firefox **ZIP** build remains correct for any future Firefox release.)

**Verification**: `node scripts/package.js all` → both `[VERIFY OK]` (Chrome ZIP `{service_worker, type}`, Firefox ZIP `{scripts, type}`, source `{service_worker, type}`); full suite **468/468 passed**. **Manual**: developer reloads the source-unpacked extension in Chrome to confirm the warning is gone (the native "Load unpacked" dialog / privileged `chrome://extensions` page can't be driven by automation).

### DEFERRED Backlog — D4 resolved: scrub résumé + junk from git history (2026-06-25)

**Security / hygiene (developer-approved, destructive history rewrite)**

- Rewrote the full local git history with `git filter-repo --invert-paths` to purge 4 blobs that were untracked (`git rm --cached` in Phase 73) but still retrievable from history: the personal résumé `assets/icons/グエンバンフアン履歴書.docx` and 3 junk binaries (`icon128-original.png`, `icons.zip`, `tests/unit/jest_output.txt`).
- The résumé was matched via `regex:.*\.docx$` (the only `.docx` in history) after a literal UTF-8 paths-file entry failed to match the non-ASCII filename — a Windows/encoding quirk caught by the mandatory **dry-run** before the real run.
- **Safety**: a full-history `git bundle` backup (`../yousub-pre-d4-scrub.bundle`) was created **and restore-verified** (test-clone → 44 commits, blob present) before the rewrite.
- **Result**: all **44 commits preserved**, only the blobs removed; commit hashes changed (HEAD `883800d` → `9428c69`); `master` + working tree intact; **full suite 468/468 green**; **build VERIFY OK** (both ZIPs, 49 files). No remote exists, so only the local repo was affected; the on-disk untracked copies remain (gitignored).
- **Verification**: `git rev-list --all --objects | grep -iE 'docx|履歴書|icon128-original|icons.zip|jest_output'` returns nothing; `git cat-file -e <résumé-blob>` now fails (gone).

### DEFERRED Backlog — D7 resolved: CSS dedup investigated, declined (2026-06-25)

**Investigated, no code change (developer-approved outcome)**

- Compared `src/popup/popup.css` vs `src/options/options.css` rule-by-rule. The "duplicated modal/button CSS" turned out to be **shared selector names with divergent values**, not real duplication: only `.modal-overlay` + `@keyframes modalFadeIn` are byte-identical. `.secondary-btn`, `.modal-content`, `.danger-btn`, `modalSlideUp`, and the modal heading/body rules all differ by design (compact hard-coded popup vs wider CSS-variable options, with a different modal DOM — `.modal-content h3`/`p` vs `.modal-header h3`/`.modal-body p`). Merging would risk the visual regression the deferral flagged; extracting only the 2 identical blocks would split the `modalSlideUp` pair for ~15 lines. **D7 closed as "investigated — not meaningfully dedupable"; no files changed.**

### DEFERRED Backlog — D6 (extraction): tryKeyForBatch split, behavior-preserving (2026-06-25)

Developer-approved during the backlog pass. Done behind the just-built characterization gate.

**Changed — `src/background/translator.js`**

- Extracted the provider-call **retry loop** out of `tryKeyForBatch` into a new `callProviderWithRetry({...}) → { result, duration }` helper (verbatim move; same transient-only retry on Timeout/5xx, `RETRY_ATTEMPTS`, `wait`, break conditions).
- Extracted the **timestamp text parser** block into a new `parseTimestampedText(responseText, segments) → { lines, validCount }` helper (verbatim; mirrors `parseJsonResponse`'s shape). The threshold / finalize / `parse_fail` / `quality_fail` decisions stay in `tryKeyForBatch`.
- Verified by reading `git diff`: both function bodies are **character-identical** to the removed blocks (sole deltas — `callProviderWithRetry` adds `return { result, duration }`; `parseTimestampedText` reads its `responseText` param instead of `result.text`). The only other change is the two call-site replacements + the `_internals` export.

**Added**

- `parseTimestampedText` exposed via `_internals`; 6 focused unit tests in `tests/unit/translator-helpers.test.js` (in-order mapping, zero-match→originals, duplicate-timestamp FIFO `shift()`, consecutive-tag accumulation, `#<n> ` index-marker strip, partial-match fallback) — the branches the `translate()` harness does not pin directly.

**Tests**: 462 → **468** (+6). Full suite green; the D6-gate harness (5xx-retry, text-parse, 413-split, accept-on-last-key) passes unchanged, confirming the move is behavior-preserving.

**⚠ Manual verification still required (developer)**: the harness deliberately stubs the sanitize / foreign-script / untranslated-re-translation / MergeFixer cascades, so the unit suite proves the *move* but not the full shipped translation path. A browser smoke-test (one real video + one Shorts with a live API key) is recommended before the next release.

### DEFERRED Backlog — D6 (gate): translator characterization harness extended (2026-06-25)

**Added**

- `tests/unit/translator-translate.test.js` — 4 characterization tests pinning the previously-uncovered branches of `tryKeyForBatch` (the stated gate for any future D6 extraction): (1) a 5xx transient failure retries the **same** key and recovers (drives the `wait(RETRY_DELAYS_MS[0])` retry through fake timers); (2) a non-JSON timestamped-text response falls through to the `[HH:MM:SS]` text parser and maps lines in order; (3) a 413 on the full batch triggers the failover layer's recursive split and still translates every line; (4) a zero-valid-line JSON response is accepted on the last/only key (accept-on-last-key escape hatch), preserving the originals. Each asserts observable outputs/decisions of `translate()`, not line execution.

**Tests**: 458 → **462** (+4). Full suite green; coverage gate passes.

**Still deferred (D6)**: the actual structural extraction of the retry loop / text parser out of `tryKeyForBatch` is cleanliness-only on the shipped core and is left for an explicit developer go-ahead — the harness is the safe, valuable half; the extraction is the risky half.

### DEFERRED Backlog — D5 (partial): high-severity `ws` advisory closed (2026-06-25)

**Security (dev-only toolchain)**

- `package.json` — added an `overrides: { "ws": "^8.21.0" }` entry forcing the transitive `ws` dependency (`jest-environment-jsdom → jsdom@26 → ws@8.20.0`) to the patched `8.21.0`, closing the single **high**-severity advisory (`GHSA-58qx-3vcg-4xpx` uninitialized-memory disclosure + `GHSA-96hv-2xvq-fx4p` memory-exhaustion DoS). `ws` is **dev-only** (absent from the shipped extension ZIP), so this is hardening, not a user-facing exposure — but the override is clean: lockfile diff is 3 lines and the full suite stays 458/458 green.

**Investigated, intentionally NOT applied**

- A plain `npm audit fix` (no `--force`) was tried and **reverted** — it reshuffles jest's internal package tree and breaks the whole suite with `TypeError: this._moduleMocker.clearMocksOnScope is not a function` (jest-runtime ↔ jest-mock version desync). The remaining advisories live in the `babel-jest` / `@jest/transform` / `babel-plugin-istanbul` dev chain and need a deliberate jest/babel major migration — kept deferred (D5).

**Audit**: 19 → **18** vulnerabilities (1 high removed; 1 low + 17 moderate remain, all dev-only). **Tests**: 458/458 unchanged.

### DEFERRED Backlog — D3 resolved (2026-06-25)

**Fixed**

- `src/background/providers.js` — the default `Providers.chat()` timeout message now derives from the actual `timeoutMs` (`` `Request timed out (${Math.round(timeoutMs / 1000)}s)` ``) instead of a hardcoded "30s". The default `timeoutMs` is 15000, so the old literal misreported every default abort as "(30s)"; the message now reads "(15s)" by default and reflects any caller-supplied `timeoutMs`. A caller-supplied `timeoutMsg` still takes precedence. Only the `chat()` 336–337 mismatch was touched — the genuine 30s defaults on the `fetchQuota()` path (lines 33/172) are unrelated and left alone.

**Added**

- `tests/unit/providers.test.js` — 2 tests pinning the derived message: default abort → "Request timed out (15s)", and a caller-supplied `timeoutMs: 90000` → "Request timed out (90s)". The existing custom-`timeoutMsg` and `/timed out/i` tests still pass unchanged.

**Tests**: 456 → **458** (+2). Full suite 458/458 green; coverage gate passes.

**Left deferred (out of scope)**: the two harmless dead-defensive branches noted alongside D3 (`chat()` "Unknown API style" return, `fetchQuota()` trailing `return null`) — defense-in-depth, reachable only on a corrupted provider registry.

### DEFERRED Backlog — D1 + D2 resolved (2026-06-25)

Closing out the post-Milestone-7 deferred backlog (see `DEFERRED.md`). This entry covers **D1** (code + test) and **D2** (doc-only — re-confirmed already resolved in Phase 76).

**Added**

- `src/shared/utils.js` — exported `escapeHtml(s)`, the HTML-metacharacter escaper extracted **verbatim** from the un-exported `esc()` closure in `src/content/main.js` (DEFERRED D1). Scope unchanged: `& < >` only (text-node contexts; no quote escaping), `&`-first replacement order, `String(s || '')` falsy→`''` coercion.
- `tests/unit/utils.test.js` — 13 `escapeHtml` tests locking behavior: falsy coercion (`null`/`undefined`/`0`/`''`), `&`/`<`/`>` escaping, `&`-first double-escape ordering (`&lt;` → `&amp;lt;`), quote-scope exclusion, and crafted `<script>` / `<img onerror>` API-error payloads.

**Changed**

- `src/content/main.js` — imports `escapeHtml as esc` from `../shared/utils.js` and removed the local 5-line `esc` closure; all six `esc(...)` call sites are **byte-identical** (behavior-preserving). Comment updated to note the import.
- `DEFERRED.md` — moved D1 + D2 from the active list to a new `## Resolved` tombstone section.

**Tests**: 443 → **456** (+13). Full suite 456/456 green; coverage gate passes; `eslint` 0 on touched files; `utils.js` now 100% covered.

### Phase 77b — Japanese UI Internationalization (2026-06-25)

Adds full Japanese UI localization via the standard WebExtensions `i18n` API, with graceful English fallback for any untagged/missing string.

**Added**

- `_locales/en/messages.json` + `_locales/ja/messages.json` — Chrome-format catalogs, **identical key set** (98 keys each), every entry a non-empty `message`. JA translations are natural (not literal MT): "翻訳" / "設定" / "外観" / "概要" / "二言語字幕" / "APIキー", `YouSub` kept as a brand.
- `src/shared/i18n.js` — `applyI18n(root = document)` ESM helper. Localizes `data-i18n` (textContent) + `data-i18n-placeholder` / `data-i18n-aria-label` / `data-i18n-title` (attributes); only applies a message when `getMessage` is non-empty, so missing keys keep the hardcoded English.
- `tests/unit/i18n.test.js` — 8 tests: locale-catalog validity + identical-key-set + non-empty + placeholder parity; `applyI18n` DOM text/attribute wiring, graceful fallback, and cloned-template path.

**Changed**

- `manifest.json` — added `"default_locale": "en"`. `name`/`description` left **literal** (deliberate: "YouSub" is a brand; localizing `name` is a no-op and keeps the identical-key-set test clean).
- `src/popup/popup.html` + `src/options/options.html` — `data-i18n*` tags on the visible static UI (incl. the cloned `api-key-row` template labels/placeholders/titles).
- `src/popup/popup.js`, `src/options/options.js`, `src/options/tab-translation.js` — import + call `applyI18n` on load (and `applyI18n(clone)` per rendered API-key row); the most visible **dynamic** strings (translate-button label, health statuses, clear-cache flow, save indicator, row enable/disable/show-hide/not-tested) now resolve via `browser.i18n.getMessage` with English fallback.
- `scripts/package.js` — added `'_locales'` to `includeList` so the folder is packaged. **Verified**: both ZIPs contain `_locales/en/messages.json` + `_locales/ja/messages.json`, `default_locale=en` survives the manifest transform.
- `tests/mocks/chrome.js` — added a `chrome.i18n` mock (`getMessage` loads `_locales/en/messages.json`, applies `$NAME$`/`$N$` substitutions, falls back to ''; load wrapped in try/catch so a path slip can't wipe the suite) + `getUILanguage`.

**Scope notes**: content-script **overlay** status strings were **skipped** (optional per the phase brief; overlay is a content script that would also need a `web_accessible_resources` entry — deferred). OK/Failed API-test status lines that embed server text are left literal.

**Tests**: 435 → **443** (+8). Full suite **443/443** green; `eslint .` = 0; `prettier --check` clean on touched files; `npm run package` VERIFY OK both platforms; `manifest.json` valid JSON.

### Phase 77a — Transcript-Button Locale Resilience (2026-06-25)

Makes the fast DOM-scrape path work on non-English YouTube UIs (e.g. Japanese), instead of falling back to the slow Innertube path.

**Changed — `src/content/main-world-extractor.js` `findTranscriptButton()`**
- Strategy B (aria-label): `button[aria-label="Show transcript"]` (English exact) → `button[aria-label*="transcript" i], button[aria-label*="文字起こし"]` (EN case-insensitive substring + JA).
- Strategy D (text search): exact `'show transcript'`/`'transcript'` → a label list `['show transcript', 'transcript', '文字起こしを表示', '文字起こし']`.
- The primary, **language-agnostic** structural selectors (`ytd-video-description-transcript-section-renderer`, Strategies A/C) are unchanged — they already work in any locale; this hardens the aria-label/text fallbacks.

**Scope note**: per the project's hard rule (code in English + Japanese only, never Vietnamese), the label list is EN + JA; other locales are covered by the structural selectors. `main-world-extractor.js` is a page-injected MAIN-world script (not unit-testable in jsdom, consistent with the Phase 69 coverage finding) — verified by lint + the full suite (435 green, no regression) + build VERIFY OK.

### Phase 76 — UI/UX Accessibility + Hygiene (2026-06-25)

Adds accessibility to the popup + options UI and fixes UI hygiene items. Surgical — no redesign. Full suite **429 → 435** green; lint 0; `npm run package` VERIFY OK.

**Accessibility (76a)**
- **Options tabs** → full ARIA tab pattern: `role="tablist"` / `role="tab"` (with `id`, `aria-controls`, `aria-selected`, roving `tabindex`) / `role="tabpanel"` (`aria-labelledby`). `options.js` `setupTabs` now syncs `aria-selected`/`tabindex` on switch and supports ArrowLeft/ArrowRight focus movement.
- **Confirm modals** (both popup & options) → `role="dialog"`, `aria-modal="true"`, `aria-labelledby`/`aria-describedby`; both `showConfirmModal` helpers now move focus to the cancel button on open, close on **Escape**, and return focus to the opener on close.
- **Icon-only ✕** button (`delete-custom-model`) → `aria-label`. **Popup** `health-status` + `loading` → `role="status"` `aria-live="polite"`.

**Hygiene (76c)**
- Dead About-tab links: removed the placeholder **GitHub Repository** link (private repo, no public URL); pointed **Report an Issue** at `mailto:` the contact address.
- `chrome.*` → `browser.*` in `tab-appearance.js` (1) and `tab-translation.js` (3) — the 3 callback-style calls were properly converted to `.then()` (the vendored polyfill returns Promises and rejects extra args; `permissions` confirmed supported).
- **Version badge from source of truth**: `options.js` now imports `Constants` and sets the header badge + About-tab version from `Constants.VERSION` (no more hardcoded `v0.2.2` drift risk).

**Added**: `tests/unit/options-a11y.test.js` (6 tests) asserting the ARIA wiring (tablist/tab/tabpanel + dialog) is present. **Tests 429 → 435.**

**Notes**
- DEFERRED **D2** (Appearance form population) — **RESOLVED**: investigation found `loadSettings()` already populates the form from `yousub_appearance`; the dead `loadAppearance()` removed in 67b was a duplicate. No fix needed.
- **76b** (deduplicate shared modal/button CSS) → **DEFERRED D7**: maintainability-only, needs visual-regression verification; the user-facing a11y + hygiene wins were prioritized.

### Phase 75c — Deduplicate `tryKeyForBatch` Post-Success Pipeline (2026-06-25)

The behavior-preserving decomposition (developer-approved go), gated by the Phase 75b harness + full suite + manual review.

**Changed — `src/background/translator.js`**
- `tryKeyForBatch` had **two near-identical ~95-line blocks** running the post-success pipeline (`MergeFixer.fix` → shifted-line re-translation → foreign-script sanitize → untranslated verification → final sanitize → build the success result) — one after a successful JSON parse, one after a successful text parse. They differed only in the input lines (`jsonResult.lines` vs `resultLines`) and the `hadFallback` signal.
- Extracted that pipeline **verbatim** into a single `finalizeSuccessfulBatch(rawLines, segments, key, tabId, options, hadFallback, result)` helper; both call sites now `report(true)` then `return await finalizeSuccessfulBatch(...)`. Net **−96 lines**, removes the duplication, no logic change.

**Why behavior-preserving**: the two blocks were byte-for-byte identical except the two parameterized values (verified by reading both); the helper is the same code with those two values passed in. The error branches (`parse_fail`/`quality_fail`/`413`/`429`/`error`/`exception`), the retry loop, and the JSON→text fallthrough are untouched.

**Verify**: full suite **429/429** green (incl. the 75b `translate()` harness: happy path, 429-failover, abort, input guards) + coverage gate exit 0; `npm run lint` 0; `prettier` clean. `translator.js` coverage 48.5% → **50.6%** (the shared helper is now hit by both paths).

**Scope note**: this completes Phase 75's headline win (de-duplication + the 75a health-score unify). Further structural splitting of `tryKeyForBatch` (extracting the retry loop / the text-timestamp parser into their own functions) is **lower-value, non-duplicated code on the shipped engine** and is left as optional future work (DEFERRED D6) rather than spent against the Phase 76/77 + deploy budget.

### Phase 75b — `translate()` Characterization Harness (2026-06-25)

Adds a behavior-pinning safety net for the translation orchestration, as the gate for the upcoming `tryKeyForBatch` decomposition (developer chose to proceed with the full refactor). Pure value regardless — advances the Decision-12-deferred translator coverage.

**Added — `tests/unit/translator-translate.test.js` (5 tests)**
- Drives the exported `translate()` end-to-end by mocking the `providers.js` **module** (`Providers.chat`/`chatStream`) — not `fetch` — and seeding `chrome.storage.local` with a config. Pins observable behavior (not line execution):
  - **Happy path**: N segments → same-length, in-order translated output, one batch call.
  - **Failover**: batch call #1 returns HTTP 429 → next attempt/key recovers; translation still completes.
  - **Abort**: an already-aborted `externalSignal` resolves fast with no batch calls.
  - **Input guards**: `[]` and all-invalid-segment inputs return `{ translated: [], hadFallback: false }` with zero provider calls.
- Mocks `merge-fixer.js` to a 1:1 pass-through and uses a `ja` target to keep the foreign-script/untranslated cascades out of scope for these baseline tests.

**Coverage**: `translator.js` **24% → 48.5%** lines. **Tests**: 424 → **429** (all green); gate exit 0.

**Honest scope note**: this pins the *common* paths (JSON-success, 429-failover, abort, guards) but not yet the 5xx-transient retry loop, the non-JSON text-parser fallback, 413/recursive-split, the parse/quality thresholds, or the real MergeFixer contract. The decomposition (75c) extends this and treats uncovered branches as verbatim-move-only.

### Phase 75a — Unify the Health-Score Formula (2026-06-24)

First slice of the [EPIC] Phase 75 translator refactor — the safe, behavior-preserving part.

**Context**: The key health score was computed by two divergent formulas — an inline copy in `api-manager.getValidKeys()` (10s speed cap) and `HealthManager.getScore()` (5s cap). Investigation found `getScore()` is **dead in production** (only called from tests); the live key-ordering uses the inline api-manager formula.

**Changed (behavior-preserving)**
- Added `HealthManager.computeScore(entry)` — the single source of truth, using the **live production 10s-cap** formula. `getScore()` and `api-manager.getValidKeys()` both now call it. Production key ordering is provably unchanged (same formula, hoisted); only the dead `getScore()` path changes (5s → 10s), and nothing in `src/` calls it.

**Added**
- 4 `computeScore` unit tests pinning the formula (neutral default, 10s-capped speed weighting, 0.1 floor, untimed no-penalty). `health.js` coverage 69% → 80%.

**Tests**: 420 → **424** (all green); `npm test` exit 0 with the coverage gate; lint + prettier clean.

**Note**: the rest of Phase 75 (decomposing the ~420-line `tryKeyForBatch`) is **gated on developer go/no-go** — it is pure structural cleanup of the shipped engine (no bug), and the translator suite can't yet certify behavior-identical. Characterization tests for the `translate()` path are being added first as the safety net (per Decision 12, which deferred deep translator coverage to Phase 75).

### Phase 74 — Privacy / Store Compliance (2026-06-24)

**Added**
- `privacy-policy.md` — in-repo mirror of the canonical published gist (`Masaru-urasaM/15f9846…`), with a header noting the gist is the store-linked source of truth. So the policy is now versioned in the repo, not solely an external gist.
- `YOUSUB_DESIGN_DECISIONS.md` **Decision 14** — documents the plaintext BYOK-key storage tradeoff (keep plaintext `chrome.storage.local`; passphrase encryption adds UX cost for little real-world gain).

**Changed — `manifest.json`**
- `browser_specific_settings.gecko.data_collection_permissions.required`: `["none"]` → **`["websiteContent"]`**. The extension transmits the YouTube transcript (website content) to the user's chosen third-party LLM, so declaring "none" was inaccurate. ⚠️ This Firefox key is relatively new — the developer should confirm the exact accepted category set against current AMO review guidance when next submitting to AMO.

**Verified (no change)**
- `translate.googleapis.com` host_permission is **in use** (`rough-translator.js:66`, the rough-translation tier's Google-Translate `translate_a/single` call) → kept, not removed.

**Verify**: `manifest.json` re-validated as JSON; `npm run package` builds Chrome + Firefox ZIPs with VERIFY OK.

### Phase 73 — Repo Hygiene Cleanup (2026-06-24)

Stops tracking committed junk and removes dead tooling. No source/behavior change; build output is byte-identical (the packager already skip-listed these files).

**Removed (untracked via `git rm --cached`, kept on disk)**
- Personal résumé `assets/icons/グエンバンフアン履歴書.docx`, `assets/icons/icons.zip`, `assets/icons/icon128-original.png`, `tests/unit/jest_output.txt`, `tmp/test_logic.js`, `tmp/test_parser.js`.

**Removed (deleted)**
- `tests/unit/translator_test.html` — stale manual test page.
- `resize_icons.js` — doubly-dead: hard-coded source path into another tool's temp folder + jimp v0.x API (`.resize(128,128).writeAsync`) incompatible with the installed jimp 1.6, and only emitted 3 of the 6 icon sizes. Not relocated (would need a rewrite to be usable).
- The orphaned **`jimp` dependency** (its only consumer was `resize_icons.js`) → `npm audit` **38 → 19** vulnerabilities. The remaining 19 are dev-only transitive deps (jest/eslint), not shipped (see DEFERRED D5).

**Changed**
- `.gitignore`: added `tmp/`, `*.docx`, `*.zip`, `*_output.txt`, `*-original.png`.
- `eslint.config.js`: dropped the now-unneeded `resize_icons.js` ignore; reworded the `tmp/**` ignore comment.
- `package.json` / `package-lock.json`: `jimp` removed.

**Notes**
- `src/debug/` is **kept** (developer-confirmed) — shipped advanced-diagnostics panel wired via `popup.js`; documented in the SPEC (Phase 71).
- **Privacy (DEFERRED D4)**: untracking does not scrub git history — the résumé `.docx` is still retrievable from past commits. Private repo → no urgent action, but it must be scrubbed (`git filter-repo`/BFG) before any public push.

**Verify**: `git status` clean; `npm run lint` 0; `npm test` 420/420 + coverage gate; `npm run package` produces valid Chrome + Firefox ZIPs (VERIFY OK, unchanged).

### Phase 72 — AI-Governance Consolidation (2026-06-24)

Makes `CLAUDE.md` the single canonical AI-rules file.

**Removed**
- `GEMINI.md` (deleted) — it was a near-verbatim duplicate of `CLAUDE.md` with "Gemini" substituted for "Claude". Its one unique item (the `MAX_LINES_PER_BATCH` "do not touch / stop blaming it" guard) was folded into `CLAUDE.md`.

**Changed — `CLAUDE.md`**
- Added **Rule 12** (do not change/propose changing `MAX_LINES_PER_BATCH` while diagnosing — it's not the cause of merge/timeout/alignment bugs) and **Rule 13** (single canonical rules file + post-v0.2.2 maintenance mode with `[Hotfix]` logging).
- Replaced the stale "A new software project / Tech Stack: To be determined" Project-Overview boilerplate with the real YouSub description and tech stack.
- Removed the phantom `PROMPT.md` from the Documentation Architecture table + Directory Structure; added `README.md`/`CONTEXT.md`; fixed the `.Claude/` casing.
- `ROADMAP.md`: updated the session-instructions note — `GEMINI.md` is now retired, not "being retired".

**Verify**: a single source of AI rules; the only remaining "Gemini" references are the LLM provider (CHANGELOG/SPEC), not the retired file. `CONTEXT.md` confirmed to exist (kept in the doc map).

### Phase 71 — SPEC Reconciliation + README (2026-06-24)

Brings the documentation back in line with the shipped code.

**Changed — `YOUSUB_PROJECT_SPEC.md`**
- Removed three phantom files from §2.5/§2.7 (audit-confirmed never existed): `src/content/toast.js` (status messaging lives in `overlay.js` `showStatus`), `src/options/tab-about.js` (About tab is inline markup in `options.html`), `assets/options/logo.svg` (page uses PNG icons).
- Rewrote §2.6 (module pattern) and §2.7 (dependency graph) from the stale "sequential IIFE content scripts sharing `window.YouSub`" model to the real one: the manifest injects a single `src/content/loader.js`, which dynamic-`import()`s `main.js`; modules are ESM with `window.YouSub` as a compatibility shim; documented `web_accessible_resources`.
- Added the previously-undocumented real modules to the folder map: `loader.js`, `shared/trusted-types.js`, `shared/utils.js`, `shared/libs/browser-polyfill.js`, `background/merge-fixer.js`, `background/rough-translator.js`, and the `src/debug/` diagnostics panel. Corrected the icon list.

**Added**
- `README.md` — light, private-repo readme: tech stack, dev quickstart (`npm test`/`lint`/`format`/`package`, load-unpacked), BYOK privacy note, documentation map, AGPL-3.0.
- `YOUSUB_DESIGN_DECISIONS.md` **Decision 13** — records that the phantom modules were specced but never built (re-adding any would be a *new* feature, not a fix).

**Verify**: `grep` confirms zero remaining `toast.js`/`tab-about`/`logo.svg` references in the SPEC. (LICENSE was already added in Phase 67.)

### Phase 70 — CI Pipeline (ready-to-use GitHub Actions) (2026-06-24)

Adds a CI workflow that mirrors the local quality gates so they also run on GitHub.

**Added**
- `.github/workflows/test.yml` — on push/PR to `main`|`master`: `npm ci` → `npm run lint` → `npm run format:check` → `npm test` (with the Phase 69 coverage-threshold gate) → `npm run package` (Chrome + Firefox build smoke test). Node 22 (matches `.nvmrc`), `HUSKY=0` to skip hook install in CI.

**Notes**
- Decision (developer): the repo is local-only (no GitHub remote, private by design). The workflow is written **dormant** — it activates automatically once the repo is pushed to GitHub. The default branch was **not** renamed (`master` kept); revisit `master → main` if/when a remote is added.
- Every gate command was verified locally before commit: lint 0, format:check 0, `npm test` exit 0 (420/420 + threshold), `npm run package` exit 0 (both ZIPs, VERIFY OK). The YAML is Prettier-clean so it won't fail its own `format:check` step.

### Phase 69 — [EPIC] Coverage Expansion: Honest 23% → 40% (+202 tests) (2026-06-24)

Raises real test coverage with high-value, behavior-meaningful tests. Strategy is **Decision 12** (developer-approved): an honest denominator (`src/**` minus the vendored polyfill) measured a **23%** baseline; "≥70% global" is reframed as a **Milestone-7 exit** target reached across Phases 69/75/76, not a single-phase deliverable. Phase 69 does the honest winnable work now and ratchets the gate at the achieved level.

**Added — 8 new test files, +202 tests (218 → 420 total, all green)**
- `providers.test.js` (50) — `providers.js` **0.35% → 97%** lines. Mocks `global.fetch`; exercises `chat`/`chatStream` for openai/gemini/anthropic styles (+ auto-detect/abort/timeout/signal), `handleResponse` status mapping (401/403/404/429/500, retry-after), SSE `handleStreamResponse`, `fetchQuota`, `testApiKey`.
- `overlay.test.js` (30) — `overlay.js` **6% → 61%**. jsdom DOM assertions for lazy container creation, `renderSubtitles` (single/dual/translated/loading), show/hide, `showStatus`, `applyStyles`/`refreshStyles`, Phase 62 custom-layout load + reset, `destroy`.
- `translator-helpers.test.js` (59) — `translator.js` **11% → 24%** via the (expanded) `_internals` pure helpers: `formatTimestamp`, `normalizeTs`, prompt builders, `getProviderJsonConfig`, `parseJsonResponse` (object/array/markdown/mismatch/garbage), `cleanResponse`, `partitionKeysByProvider`, `splitForGroqPayload`, `groupByPhysicalKey`, `sortGroupsByHealth`, `selectGroupForBatch`.
- `page-detector.test.js` (14) → **100%**; `subtitle-extractor.test.js` (14) → **90%**; `video-binder.test.js` (14) → **88%**; `trusted-types.test.js` (6) → **100%**; `utils.test.js` (15) → **100%**.

**Changed (non-test, behavior-preserving)**
- `jest.config.cjs`: added `collectCoverageFrom: ['src/**/*.js', '!src/shared/libs/**']` (honest denominator) and a `coverageThreshold` global gate set a hair below the achieved numbers (statements/lines 38, branches 34, functions 36) — ratchets, never lowered.
- `src/background/translator.js`: expanded `export const _internals` with 14 already-existing pure helpers so they can be unit-tested. **No logic change** (lint clean, the 55 existing translator tests still pass).
- `tests/mocks/chrome.js`: added `chrome.storage.onChanged` at the storage level (matches the real WebExtensions API that `overlay.js` subscribes to; previously only nested under `storage.local` — a latent footgun surfaced by the overlay tests).

**Notes / follow-ups**
- Global lines **23.27% → 39.91%**; `npm test` now enforces the threshold (exit 0).
- Deferred to their refactor phases: deep `translator.js` orchestration coverage → **Phase 75** (test the extracted modules, not the soon-to-be-rewritten `_translateInternal`/`tryKeyForBatch`); UI glue (`tab-translation` 818 L, `popup`, `options`) + entries → **Phase 76**.
- DEFERRED **D3**: `Providers.chat()` default `timeoutMs` is 15s but its timeout message says "(30s)" — cosmetic; plus two effectively-dead defensive branches. No `src/` fix in this test-only phase.

**Tests**: 218 → **420** (+202); 0 failing; coverage 23% → **40%** global.

### Phase 68 — Test Recovery: All 15 Failing Tests Green (2026-06-24)

Recovers the 3 remaining red suites with **test-only changes** — no production code touched. Suite goes from **202 passing / 15 failing (217)** to **218 passing / 0 failing (218)** (+1 new rotation test). `npm run lint` and `prettier --check` clean on all three rewritten files.

**Fixed — `subtitle-parser.test.js` (6 tests)**
- Replaced the `eval(scriptContent)` loader (threw `Cannot use import statement outside a module` on the ESM file) with a direct `import { SubtitleParser }`. The module is pure (only `DOMParser`, which jsdom provides), so no mocking is needed.
- Updated the "decode HTML entities" assertion to the **actual shipped behavior**: `decodeHtml()` parses the decoded markup as HTML and returns `textContent`, so inline `<b>` formatting tags are **stripped** while entities are decoded (`<b>Encoded &amp; Text</b>` → `Encoded & Text`, not the test's never-validated `<b>…</b>`). See note below.

**Fixed — `sync-engine.test.js` (5 tests)**
- Replaced `eval()` with a direct ESM `import` + `jest.unstable_mockModule('overlay.js', …)` (same pattern as `logger.test.js`). Necessary because `SyncEngine` calls the *imported* `Overlay` binding directly — assigning `window.YouSub.Overlay` no longer intercepts it.
- Updated two stale assertions to the current code: `Overlay.renderSubtitles(...)` now takes a **4th `isTranslated` arg**; and the "hide on gap" test now first enters a subtitle (so `currentIndex` becomes valid) before moving into the gap — a fresh engine sitting in a gap correctly renders nothing.
- Added a `flushMicrotasks()` helper + non-zero `offsetWidth/Height` on the mock video (so the Shorts hidden-video guard doesn't early-return).

**Fixed — `api-manager.test.js` (4 tests)**
- `getValidKeys()` defaults model-rotation **on**, fanning each base key out across its provider's models (e.g. 3 keys → 12 entries). The four failover/circuit/sort tests now set `yousub_model_rotation: false` to isolate the logic they actually assert.
- **Added** one test verifying the rotation-**on** path still expands keys (`isRotationClone` clones present, base keys intact) so that branch keeps coverage.

**Notes / follow-ups**
- The `decodeHtml` tag-stripping is the long-shipped (v0.2.2) behavior; the old test expectation was never validated (eval always threw before reaching it). Recorded as actual behavior here — flag for the developer if literal `<b>`/`<i>` markers in subtitles should instead be preserved (would be a separate feature change, not a Phase 68 fix).
- DEFERRED **D1** (B1 `esc()` escaping test): the eval→import blocker is now cleared, but `esc()` remains an un-exported closure inside the side-effectful `main.js` entry (top-level `TrustedTypes.init()` + `onMessage` listener). Importing that entry into a unit test would wire global listeners and risks destabilizing the now-green suite, so D1 is re-pointed to **Phase 75** (extract `esc()` to `shared/utils.js` alongside the translator refactor, then unit-test it). Not blocking.

**Tests**: 217 → **218** total; 15 failing → **0 failing**; 3 suites recovered (`subtitle-parser`, `sync-engine`, `api-manager`).

### Phase 67d — Pre-Commit Hook (husky + lint-staged) (2026-06-24)

Adds a pre-commit hook so future commits stay lint-clean and formatted. **Completes Phase 67.**

**Added**
- `husky` v9 + `lint-staged` (dev deps); `prepare: "husky"` script; `.husky/pre-commit` runs `npx lint-staged`.
- `lint-staged` config: staged `*.{js,cjs,mjs}` → `eslint --fix` + `prettier --write`; staged `*.{json,css,html}` → `prettier --write`. Markdown is intentionally excluded (consistent with 67c).

**Notes**
- The hook runs **lint-staged only**, not `npm test` (husky's default) — the suite has 15 known pre-existing failures (Phase 68), so a test hook would block every commit. Full-suite gating belongs in CI (Phase 70).
- `core.hooksPath` = `.husky/_` (auto-gitignored). On a fresh clone, `npm install` re-runs `prepare` to reinstate the hook.

### Phase 67c — Repo-Wide Prettier Format (2026-06-24)

One-time mechanical `prettier --write` across all code (js/json/css/html); the hand-crafted `*.md` governance docs + `LICENSE` are excluded (`.prettierignore`) to protect their tables/wording. **52 files reformatted** (commit `50462db`). **No logic change** — gated by `eslint .`=0, `prettier --check`=clean, tests 202/15 unchanged. Added `.git-blame-ignore-revs` (configure via `git config blame.ignoreRevsFile .git-blame-ignore-revs`) so the reformat doesn't pollute `git blame`.

### Phase 67b — Dev-Tooling: Lint Cleanup to Zero Problems (2026-06-24)

Resolves all 66 ESLint problems from the 67a baseline (11 errors + 55 `no-unused-vars` warnings) across 16 files. Executed as 15 parallel per-file agents under strict surgical rules, then gated by `eslint .` (0 problems) + the full test suite (no regression) + manual diff review of every under-tested content/options script. **Behavior-preserving** — net −176 lines, almost all dead code.

**Fixed (errors → 0)**
- `no-useless-catch`: unwrapped the rethrow-only `try/catch` around `handleRequest` (`service-worker.js`).
- `no-useless-escape`: `/[\[\]]/g` → `/[[\]]/g` (`translator.js`, identical inside a char class).
- `no-redeclare`: `moreBtn` → `expandMoreBtn` in the regular-video branch (`main-world-extractor.js`); the Shorts branch's `moreBtn` is a mutually-exclusive path.
- Intentional sanitizer regexes (control / combining / irregular-whitespace chars deliberately matched to strip them) → documented `// eslint-disable-next-line`, regex byte-for-byte unchanged: `translator.js` foreign-script detect/strip (L98-99), `utils.js` `sanitizeKey` (L3, byte-verified identical), `tab-translation.js` `sanitizeKey` (L69).

**Removed (dead code, `no-unused-vars` → 0)**
- `translator.js`: dead `RATE_LIMIT_MAX_RETRIES`/`RATE_LIMIT_BASE_DELAY_MS`, dead `getFirstAvailableKey()`, dead `allFailuresMap` (all audit-confirmed dead).
- `main.js`: the entire non-streaming `requestTranslation()` fallback (~100 lines) — the pipeline only uses the streaming path.
- `main-world-extractor.js`: dead `setSafeHTML()` / `closeTranscriptPanel()`. Both `main-world-*.js`: dropped unused `policy` binding but **kept the `createPolicy()` side-effect** (it registers a Trusted Types policy).
- `tab-appearance.js`: unused `Logger` import + never-called `loadAppearance()` (see DEFERRED D2). `popup.js`: dead `showError()` + unused `loadingDiv`/`loadingText`. `tab-translation.js`: unused `Logger` import + `healthDot`.
- Many unused caught-error bindings `catch (e)` → `catch` (ES2019 optional binding); unused args → `_`-prefixed. Config: `no-empty` allows empty catch; `YouSub` added as a src global; `resize_icons.js` ignored.

**Tests**: 202 passing / 15 pre-existing failures (217) — unchanged. `npm run lint` now exits clean (0 errors, 0 warnings).

### Phase 67a — Dev-Tooling Foundation: Config + Metadata + LICENSE (2026-06-24)

First slice of Phase 67, split (Rule 5) into **67a** config → **67b** lint-triage → **67c** repo-wide Prettier format → **67d** pre-commit hook. Adds lint/format/editor tooling and project metadata with **no code or formatting changes**.

**Added**
- ESLint 9 flat config (`eslint.config.js`) — `@eslint/js` recommended + per-area globals (src → browser/serviceworker/webextensions, scripts → node, tests → node/jest/browser); ignores `node_modules`, `coverage`, `dist`, the bundled polyfill, and `tmp/` junk. `no-unused-vars` set to `warn` for the Milestone 7 triage.
- Prettier config (`.prettierrc`: `singleQuote`, `printWidth:100`, `arrowParens:always`, `endOfLine:auto`) + `.prettierignore`; `.editorconfig`; `.nvmrc` (Node 22).
- `LICENSE` — full official GNU AGPL-3.0 text (34,523 bytes, fetched from gnu.org). Developer chose AGPLv3.
- Dev deps: `eslint`, `@eslint/js`, `globals`, `prettier`. New scripts: `lint`, `lint:fix`, `format`, `format:check`.

**Changed**
- `package.json` metadata: filled `description`, `author` (Masaru), `keywords`, `engines` (`node >=20`); `license` ISC → `AGPL-3.0-only` + `private: true`; **removed** the dangling `main: index.js` (no such file; meaningless for a browser extension).

**Baseline captured (no fixes applied — drives 67b/67c)**
- ESLint: **89 problems (34 errors, 55 warnings)**. Top: `no-unused-vars` (55, warn), `no-undef` (mostly missing-global config — bare `console`/`YouSub` in a file the globs didn't cover → fixable via config in 67b), `no-empty` (14, mostly intentional empty catches), plus a few genuine ones (`no-redeclare`, `no-useless-escape`, `no-irregular-whitespace`).
- Prettier: **63 files** would reformat → isolated commit in 67c (markdown scoping decided at 67c).

**Tests**: unchanged — 202 passing / 15 pre-existing failures (217 total). Tooling does not touch runtime or test logic.

### Phase 66 — Fix Correctness Blockers + Hardening (2026-06-23)

Fixes the verified correctness/hygiene findings from the Milestone 7 audit. A read-only re-verification (which ran the real suite) reframed two of the four: **B4 was a test bug, not a code bug**, and the failing **B3** cache test was caused by the 7-vs-30-day mismatch, not just a stale comment. Behavioral forks (cache TTL, circuit threshold) were resolved by the developer in favor of **keeping the shipped behavior** — see `YOUSUB_DESIGN_DECISIONS.md` Decision 11.

**Fixed**
- **B2 (real blocker)** `sync-engine.js` — the `timeupdate` listener was registered inside the async `chrome.storage.local.get(...).then()` callback. A `stop()` that won the race (e.g. rapid Shorts swipe) left `videoElement` null, so the late callback threw `TypeError` on `addEventListener(null)`. Converted the callback to an arrow function (correct lexical `this`) and added an `if (!videoElement) return` guard.
- **B4 (test bug)** `health.test.js` — `isCircuitOpen()` and the breaker logic are correct (opens at `consecutiveFails >= 10`, `Date.now() < circuitBreakerUntil`). The test wrongly expected the circuit open after **3** failures; corrected it to loop to 10 and renamed it. `health.js` unchanged.
- **B3 (doc + test)** `cache.js` / `cache.test.js` — kept the shipped **30-day** TTL behavior, corrected the stale "7-day" comment, and updated the test fixture (8-day → 31-day) to exercise the real expiry boundary.
- **B1 (hardening)** `main.js` — wrapped `esc()` around `failureReason`, `retryMatch[1]`, and the `limitMatch` captures before they reach the Overlay `innerHTML` (TrustedTypes passthrough). Defense-in-depth; the sinks are internal constants / tightly-constrained regex captures, not attacker-controlled.

**Added**
- `tests/unit/sync-engine-race.test.js` (2 tests) — deterministic start()/stop() race regression for B2 (late-callback-bails-out + happy-path-still-arms), using the working ESM-import pattern (not the `eval()` loader).

**Deferred**
- A dedicated `esc()` escaping test for B1 → Phase 68: `esc()` is an un-exported closure in a content script the Jest harness cannot yet load (the same ESM/`eval()` blocker that reds `sync-engine.test.js`). Tracked in `DEFERRED.md`.

**Tests**: 198 → **202 passing** / 17 → **15 failing** (215 → **217 total**, 14 suites). Recovered the cache-TTL and circuit-breaker tests and added 2 race tests. The remaining 15 failures (suites `subtitle-parser`, `sync-engine` `eval`-loader, `api-manager` mock key-count) are unchanged and scheduled for Phase 68.

### Phase 65 — Commit Phase 64 + Version-Truth Sync (2026-06-23)

Opens **Milestone 7 — Professionalization & Hardening**. Commits the previously-uncommitted Phase 64 work and reconciles the version label, which had drifted across six surfaces (real version is 0.2.2; docs/UI variously claimed 0.2.0 / 0.4.0).

**Added**
- Milestone 7 roadmap (Phases 65-77) in `ROADMAP.md` (v8.0): release-prep → tooling → test recovery → docs → hygiene → refactor → polish, with a post-v0.2.2 maintenance-mode governance note.

**Changed**
- Committed the 0.2.1 → 0.2.2 version bump (`manifest.json`, `package.json`, `src/shared/constants.js`) — previously uncommitted.
- `src/options/options.html` — version badge and About-tab version `0.2.0` → `0.2.2`.
- `MEMORY.md` — logged Phases 62/63/64 + Phase 65, status → v0.2.2, date → 2026-06-23.
- `YOUSUB_PROJECT_SPEC.md` — header status `v0.4.0` → `v0.2.2` (stale label corrected; structural §2.5/2.7 fixes deferred to Phase 71).
- Phase 64 entry below — "pending manual browser verify" resolved (developer-confirmed verified 2026-06-23).

**Tests**: unchanged — 198 passing / 17 pre-existing failures (215 total, 13 suites). The 17 failures are scheduled for Phases 66 (cache TTL, circuit breaker) and 68 (ESM/eval content tests, api-manager mocks).

### Phase 64 — Streaming Timeout Robustness + Completeness Sweep (2026-06-08)

Fixes the `Translation failed: TIMEOUT_BACKGROUND` bug (Chrome + Firefox) where mid-translation every rendered batch vanished. Root cause: a fixed 60s content-side deadline that was never reset by streaming progress, firing while the background was still healthy, after which the failure path destroyed the overlay. See `YOUSUB_DESIGN_DECISIONS.md` Decision 10.

**Added**
- `SyncEngine.getTranslatedCount()` (`sync-engine.js`) — number of lines currently translated; drives the preserve-partials decision.
- `computeForceTimeoutMs(segmentCount)` (`translator.js`) — background job backstop scaled by transcript length (floor 180s, +2.5s/line, ceiling 600s), replacing the fixed 100s cap.
- `soonestCooldownWaitMs(activeKeys, cooldownMap, now, maxWaitMs)` (`translator.js`) — cooldown-aware pacing for the completeness sweep (pure, unit-tested).
- Completeness sweep in `_translateInternal` — after the main pass, failed batches are retried up to `MAX_SWEEP_ROUNDS=3`, cooldown-aware; recovered batches stream via `onBatchComplete`. Still-missing → `success:false` / `failureReason:'INCOMPLETE_AFTER_SWEEP'`.
- Per-batch timeout (`BATCH_TIMEOUT_MS=90000`) via a `batchAbort` AbortController chained to `globalAbort`, in both the main loop and the sweep.
- `tests/unit/sync-engine-partial.test.js` (4 tests), `tests/unit/translator-timeout.test.js` (9 tests).

**Changed**
- `requestTranslationStreaming` (`main.js`) — the fixed 60s guardian is replaced by a **150s idle watchdog** re-armed on `CHUNK` and on a per-batch `PROGRESS` heartbeat (intentionally **not** on `PONG`, which would reduce it to an "is the SW alive" check). On fire it calls `port.disconnect()` (stops the orphaned background burn) then resolves `TIMEOUT_BACKGROUND`. Centralized cleanup via `finish()`; added `PROGRESS` and no-op `PONG` branches.
- `service-worker.js` — the stream port now forwards a `PROGRESS` message from the translator's per-batch `onProgress` callback so the content watchdog can distinguish a stalled background from a slow-but-advancing one (e.g. consecutive failing/rate-limited batches that emit no `CHUNK`).
- `translate()` / `_translateInternal` (`translator.js`) — added an `onProgress` heartbeat fired at every batch boundary (success or failure) in both the main loop and the sweep.
- `retranslateWithVerification` (`translator.js`) — now threads the abort `signal` into its `Providers.chat` call and checks `signal.aborted` per round/chunk, so a batch stuck in untranslated-verification actually honors the per-batch cap / port disconnect (previously it could run unbounded, defeating the 90s cap).
- `processEntries` failure branch (`main.js`) — preserves already-rendered partials (`getTranslatedCount() > 0` → keep subtitles, show soft "Translation incomplete: X/Y" warning); only tears down (`SyncEngine.stop()` + `Overlay.destroy()`) when nothing was translated.
- `_translateInternal` (`translator.js`) — main loop breaks promptly on `globalAbort`; force-cap uses `computeForceTimeoutMs`; stale "55s" comment corrected.
- `translateBatchWithFailover` (`translator.js`) — `'cooldown'` failover status is now tagged `status:429` ("Key on cooldown (rate limited)") in both the group and flat loops, surfacing rate limiting in the UI instead of a cryptic `cooldown` row.
- Rate-limit hint added to the content error toast when failures include a 429.
- **Success semantics (deliberate)**: a run is successful only if `anyBatchSucceeded && !incompleteAfterSweep` (was `anyBatchSucceeded`). Incomplete runs report failure but keep partials on screen.

**Tests**: 185 → 198 passing (+13 new). 17 pre-existing failures unchanged. The rewritten async/port protocol paths in `main.js` and the sweep loop in `translator.js` are **not** unit-tested (browser-glue / integration paths); they were covered by an adversarial multi-agent diff review and confirmed via manual browser verification (2026-06-23). Unit tests cover the extracted pure helpers (`computeForceTimeoutMs`, `soonestCooldownWaitMs`) and `getTranslatedCount`.

**Note**: `manifest.json` / `package.json` / `src/shared/constants.js` already carried an uncommitted `0.2.1 → 0.2.2` version bump (not part of this change); left untouched.

### Smart Batch Distribution — Round-Robin + Model Rotation (2026-05-14)

**Added**
- `getCooldownKey(apiKey, model)` — model-aware cooldown key (`apiKey::model`), isolates per-model rate limits so a 429 on one model no longer blocks other models of the same provider
- `groupByPhysicalKey(activeKeys)` — groups expanded virtual key slots by physical API key for round-robin scheduling
- `sortGroupsByHealth(groups)` — sorts key groups by health score (best-first) once per translation call
- `selectGroupForBatch(keyGroups, batchIndex)` — round-robin batch selector that skips fully-cooled-down groups
- Two-tier failover in `translateBatchWithFailover()`: outer loop rotates across key groups (round-robin), inner loop rotates across models within a group (model rotation on 429)

**Changed**
- `_translateInternal()` — batch loop now builds key groups and uses round-robin group selection instead of always starting from key index 0
- `translateBatchWithFailover()` — standard failover section replaced with group-based iteration; legacy flat iteration preserved for recursive 413-split calls
- Cooldown Map key changed from `apiKey` to `apiKey::model` at 3 call sites (`getFirstAvailableKey`, `tryKeyForBatch` check, `tryKeyForBatch` 429 handler)
- 413 errors now skip the entire key group (same provider = same payload limit for all models)

**Tests**: 185 tests passing (17 pre-existing failures unchanged), build verified for Chrome and Firefox

### Subtitle Overlay Resize, Move & Reset (2026-05-12)

**Added**
- Interactive resize from 4 corners — drag to change overlay width/height, minimum 200x40px enforced
- Move handle at top-center edge — drag to reposition overlay anywhere within video player
- Reset handle at bottom-center edge — click to restore default centered position
- 6 handle DOM elements (`.yousub-handle`) with visual indicators: dots at corners, bars at center edges, appear on hover
- `yousub_overlay_layout` storage key — persists custom position/size as percentages of player dimensions, separate for regular videos and Shorts
- `ResizeObserver` on player element — re-clamps overlay position on fullscreen, theater mode, or window resize
- Boundary clamping: overlay can never leave the video player area
- `isDragging` guard in `Overlay.hide()` — prevents SyncEngine from hiding overlay during user interaction
- `.yousub-custom-position` CSS mode — switches from default centering to absolute positioning with user-defined coordinates
- `.yousub-dragging` CSS class — disables `backdrop-filter` and `box-shadow` during drag for smooth performance

**Changed**
- `overlay.js` — added 250 lines of resize/move/reset logic with Pointer Events API and `setPointerCapture` for reliable drag tracking
- `overlay.css` — added 85 lines for custom position mode, handle styles, and drag performance class
- `Overlay.destroy()` — now cleans up `ResizeObserver`, handle elements, and layout state

**Tests**: Build verified (`npm run package`), 185 tests passing (17 pre-existing failures unchanged), manual browser testing confirmed all interactions working

### Foreign Script Contamination Detection — Issue 1 (2026-05-07)

**Added**
- `detectForeignScriptLines(lines, tgt)` in `translator.js` — detects lines containing non-expected script characters (CJK, Cyrillic, Arabic, Hebrew, Devanagari, Bengali, Thai, Hangul, CJK Compatibility)
- Foreign script re-translation pipeline — contaminated lines are re-translated via existing `retranslateShiftedLines()` before fallback stripping
- `FOREIGN_SCRIPT_DETECT` / `FOREIGN_SCRIPT_STRIP` regex constants — expanded Unicode coverage beyond original inline regex
- `_internals` export in `translator.js` for testing
- `tests/unit/translator-sanitize.test.js` — 30 tests covering detection + sanitization

**Changed**
- `sanitizeForeignScript()` now accepts `segments` parameter — strip-to-empty lines fall back to original source text instead of returning empty string
- `sanitizeForeignScript()` regex expanded to cover Arabic, Hebrew, Devanagari, Bengali, Thai, CJK Compatibility (previously only Cyrillic + CJK + Hangul)

**Tests**: 30 new (translator-sanitize), 141 total across translator-sanitize + merge-fixer + logger suites

### Shorts Extraction Resilience — Phase 51.1 (2026-05-07)

**Added**
- `fetchTracksViaInnertube(videoId)` in `main-world-extractor.js` — YouTube Innertube API fallback for caption track extraction when all 3 metadata sources fail
- Innertube conditional block in `run()` — bridges metadata extraction gap for Shorts and swiped videos

**Fixed**
- "Could not find subtitles" on certain YouTube Shorts — caused by missing transcript button and stale metadata sources failing to provide caption tracks
- Swiped Shorts caption extraction — `ytInitialPlayerResponse` is stale after swiping; Innertube API provides fresh tracks with valid `baseUrl`

### Production Bundling & Log Management — Phase 49 (2026-05-07)

**Added**
- `Logger._bufferEntry()` — in-memory ring buffer (10,000 entries) with debounced flush to `chrome.storage.session` every 5s
- ERROR-level dual-path persistence — errors written to both `storage.session` and `storage.local` (max 200 entries, survives browser close)
- `Logger._readAllLogs()` — fallback chain: session storage → error storage → in-memory buffer
- `devLog()`, `devWarn()` exported from `constants.js` — production-gated console helpers
- `window.YouSub.devLog`, `window.YouSub.devWarn` — global access for MAIN world scripts
- `BUILD_DATE`, `BUILD_HASH` fields in `Constants` — injected during build from git metadata
- `chrome.storage.session` mock in `tests/mocks/chrome.js`
- `tests/unit/logger.test.js` — 15 new tests (buffering, flush, rotation, export, format)
- Pre-build validation in `package.js` — version sync, file existence, IS_PRODUCTION check
- Post-build ZIP verification — manifest validity, platform transforms, IS_PRODUCTION=true
- Stale dist/ artifact cleanup — removes old ZIPs before build
- Asset exclusion patterns — `*.zip`, `*-original.*`, `*.docx` skipped during packaging

**Changed**
- `logger.js` rewritten — replaced disabled `_persist()` with batch+debounce `storage.session` architecture
- `options.js` `exportLogs()` — now delegates to `Logger.export()`, shows entry count
- `package.js` fully rewritten — v2.0 with validation, cleanup, metadata, verification pipeline
- 140 raw `console.log/warn` calls replaced with `devLog`/`devWarn` across 15 source files
- 6 raw console calls in `providers.js` routed through `Logger.trace`/`Logger.warn`
- 1 raw `console.error` in `translator.js` routed through `Logger.error`

**Fixed**
- Export Debug Logs always showed "No logs found" — storage was never written since Phase 52
- Duplicate event listener on export button in `options.js` (bound twice at lines 66-72)
- Production builds leaked 140+ debug messages in DevTools despite `IS_PRODUCTION: true`
- Build ZIP contained junk files (`icon128-original.png`, `icons.zip`, `.docx`) — ZIP size reduced ~25%
- Stale dist/ artifacts accumulated across builds (old version ZIPs never cleaned)

**Tests**: 156 total (139 passed, 17 pre-existing failures), +15 new logger tests, 0 regressions

### Patched Tail Detection — Phase 61a (2026-05-07)

**Fixed**
- `detectTailAnomalies()` broke immediately on first non-anomalous line scanning backward — hallucinated tail content sandwiched between normal lines was never detected, preventing shift detection path from activating
- Overlap check only compared with next line (`outputLines[i+1]`) — lines with high overlap to previous line (`outputLines[i-1]`) were missed

**Changed**
- Added `TAIL_MAX_GAPS = 2` constant — gap counter allows up to 2 consecutive normal lines before breaking backward scan; gap lines are included in tail count when a subsequent anomaly is found
- Overlap detection now checks both neighbors (i-1 and i+1) bidirectionally

**Tests**: 65 → 69 (+4 new: gap bridging, bidirectional overlap, gap limit, multi-gap bridging)

### Offline Cascade Shift Detection — Phase 61b (2026-05-07)

**Added**
- `extractPreservedTokens(text)` — extracts numbers and all-caps acronyms (2+ chars); returns empty for CJK input
- `computeTokenAnchorScore()` — measures token misplacement between output line and its neighbors (score 0-1)
- `computeBoundaryAlignmentScore()` — compares terminal punctuation (.?!) between input/output (0=match, 1=mismatch)
- `computeLengthOutlierScore()` — per-line length ratio deviation from batch median (clamped 0-1)
- `computeMedianRatio()` — computes median word-count ratio across batch
- `detectCascadeShifts()` — main orchestrator combining 3 weighted signals with two-signal minimum guardrail
- `_computeLineCascadeScore()` — shared per-line scoring used by both `detectCascadeShifts` and `detectMerges`
- Constants: `CASCADE_SCORE_THRESHOLD=0.6`, `CASCADE_TOKEN_WEIGHT=0.4`, `CASCADE_BOUNDARY_WEIGHT=0.3`, `CASCADE_LENGTH_WEIGHT=0.3`, `CASCADE_MIN_BATCH_SIZE=5`, `MERGE_RATIO_MEDIUM=1.5`

**Changed**
- `detectMerges()` now has secondary threshold: when ratio is 1.5-2.0, runs cascade signals to confirm small merges that the 2.0 threshold would miss
- `MergeFixer.fix()` runs `detectCascadeShifts()` after tail anomaly check, before merge detection loop; returns `pendingIndices` for re-translation
- `_internals` export expanded with 6 new functions

**Tests**: 69 → 96 (+27 new: extractPreservedTokens, computeTokenAnchorScore, computeBoundaryAlignmentScore, computeLengthOutlierScore, computeMedianRatio, detectCascadeShifts unit + integration)

### 3-Tier RoughTranslator — Phase 61c (2026-05-07)

**Added**
- Tier 1: Chrome Translator API support — feature-detects `self.translation.canTranslate` / `self.ai.translator.capabilities`, creates on-device translator with 3s timeout, caches availability per language pair and translator instances per pair
- Tier 2: Google Translate scraping — extracted existing logic to `_translateWithGoogle()`, unchanged behavior
- Tier 3: returns null when both tiers fail (offline signals / proportional split in merge-fixer)
- `_internals` export for test access to internal state/functions
- New test file `tests/unit/rough-translator.test.js` with 14 tests

**Changed**
- `rough-translator.js` rewritten from 26 to 97 lines with 3-tier fallback chain
- Public API (`translate`, `translateBatch`) signature unchanged — zero caller modifications needed

**Tests**: 14 new tests (Chrome available, Chrome fallback, Google fallback, both fail, batch, caching)

### Enhanced Quota/Rate-Limit Display on API Key Test — Phase 60.1 (2026-04-25)

**Fixed**
- [BUG] `row.querySelector('.quota-detail')` in `tab-translation.js:481` referenced undefined `row` variable (should be `rowDev`), causing quota display to silently crash on every test. Quota info was never visible despite being fetched.
- [BUG] Anthropic rate-limit headers (`anthropic-ratelimit-*`) were never captured — code only checked `x-ratelimit-*` prefix. Anthropic quota info now extracted via provider-specific header mapping.
- [BUG] DeepSeek balance of 0 (user out of credits) was displayed as nothing due to `parseFloat("0") || null` evaluating to `null`. Fixed with explicit `isNaN()` check.

**Added**
- `fetchQuota()` method in `providers.js` — dedicated quota API calls for OpenRouter (`/api/v1/auth/key`) and DeepSeek (`/user/balance`) with 5s timeout, non-blocking (never breaks test flow)
- `quotaEndpoint` field in `providers-registry.js` for OpenRouter and DeepSeek
- `buildQuotaDisplay()` helper in `tab-translation.js` — provider-aware quota formatting with color-coded warnings (`--warning` at <10%, `--error` at <3%)
- Anthropic input/output token breakdown display (separate from aggregate tok/min)
- OpenRouter free tier display (`Used: $X.XX (free tier)`)
- DeepSeek balance display with zero-balance danger styling
- `.quota-detail`, `.quota-warn`, `.quota-danger` CSS classes in `options.css`

**Changed**
- Quota display separator changed from ` | ` to ` · ` for consistency
- Inline styles on `.quota-detail` replaced with CSS class
- `existingQuota.textContent` replaced with `existingQuota.innerHTML` for span-based color coding

### Translation Pipeline Error Visibility & Quota Diagnostics — Phase 60 (2026-04-25)

**Fixed**
- [CRITICAL] `_translateInternal()` always returned `success: true` even when ALL translation batches failed, causing UI to show "Translation complete!" with original (untranslated) text. Now tracks `anyBatchSucceeded` flag and returns `success: false` with `failureReason: 'ALL_BATCHES_FAILED'` when no batch succeeded.
- [CRITICAL] `onBatchComplete` callback fired with original text when batches failed, sending CHUNK messages with untranslated text to SyncEngine. Now gated on `result.success`.
- [HIGH] `SyncEngine.updatePartial()` and `updateSubtitles()` unconditionally marked all entries as "translated" via `translatedIndices.add()`. Now compares `text !== original` before marking.
- [HIGH] Context summary `generateContextSummary()` set `keyCooldowns` on 429 from Groq, poisoning the batch translation phase — all Groq models using the same API key were blocked even though different models might work. Removed cooldown side-effect.
- [MEDIUM] Error messages from provider API responses (quota details, retry timing) were lost in `tryKeyForBatch()` — returned `{ status: '429' }` without `message`. Now propagates `result.message` through entire chain.

**Added**
- Detailed failure overlay: when translation fails, UI shows per-provider breakdown with provider name, model, HTTP status, quota used/limit, and retry timing. Deduped, limited to 5 entries.
- `failures` array propagation through all translation paths: sequential failover, Groq waterfall (`processGroqWaterfall`), non-Groq fallback (`fallbackToNonGroq`), and recursive 413 split. Each entry includes `{ provider, model, status, message }`.
- Rate limit header extraction in `providers.js handleResponse()`: captures `x-ratelimit-remaining-tokens`, `x-ratelimit-remaining-requests`, `x-ratelimit-limit-tokens`, `x-ratelimit-limit-requests` from OpenAI-compatible provider responses on success.
- Quota detail parsing from 429 error bodies: regex extraction of `Limit/Used/Requested` numbers and `retryIn` timing from Groq-style error messages. Stored as `quotaDetail` field.
- Test button quota display in settings: after successful test, shows remaining tokens/requests per minute with percentage. Warning color (#f59e0b) when remaining < 10% of limit.
- Failed batch diagnostic logging: `sendDebugLog` (red) + `saveDebugBatch` for failed batches — previously only successful batches were logged, leaving no trace when translation failed.

**Changed**
- `translateBatchWithFailover()` sequential path: failures array now includes `message` field for 429 and 413 entries.
- `processGroqWaterfall()`: new `failures` array tracks per-key failures in switch cases; returned alongside existing fields.
- `fallbackToNonGroq()`: new `failures` array tracks non-cooldown failures; included in return.
- Groq waterfall return in `translateBatchWithFailover`: merges `groqFailures` + `fallbackFailures`.
- Recursive 413 split return: merges `res1.failures` + `res2.failures`.
- `main.js` ERROR handler: extracts `failures` from response and builds detailed HTML error message.

### Shift-Aware MergeFixer + LLM Re-translation — Phase 59.2 (2026-04-24)

**Added**
- Shift pattern detection in `merge-fixer.js`: `detectTailAnomalies()` scans backward for garbage tail lines (short, repeated 4-grams, inter-line word overlap, exact duplicates). `findShiftCandidates()` uses lower threshold (`SHIFT_RATIO_MIN >= 1.8`) gated by tail anomaly detection to catch borderline merges missed by classic `> 2.0` check.
- `buildRealignment()` — realigns shifted output lines by inserting empty slots at merge positions and truncating garbage tail. Returns `{ lines, pendingIndices }` for downstream re-translation.
- `retranslateShiftedLines()` in `translator.js` — sends pending segments as mini-batch to same LLM provider with `_skipMergeFix: true` to prevent recursion. Falls back to original source text on failure.
- Helper functions: `detectInternalRepetition()` (4-gram repetition), `computeWordOverlap()` (word-set Jaccard).
- Constants: `SHIFT_RATIO_MIN=1.8`, `SHIFT_MAX_SCAN=4`, `TAIL_NGRAM_SIZE=4`, `TAIL_OVERLAP_THRESHOLD=0.5`, `MAX_SHIFT_CANDIDATES=6`, `RE_TRANSLATION_MAX_LINES=12`.
- 19 new unit tests: detectTailAnomalies(4), detectInternalRepetition(2), computeWordOverlap(2), findShiftCandidates(3), buildRealignment(4), fix() shift-aware integration(4).

**Changed**
- `MergeFixer.fix()` return type: `string[]` → `{ lines: string[], pendingIndices: number[] }`. Shift path runs first (tail detection gates), classic path unchanged.
- Both `MergeFixer.fix()` call sites in `translator.js` (JSON mode line 555, text parser line 637) updated to handle new return type and trigger re-translation when `pendingIndices.length > 0`.

**Tests**: 65 total (46 previous + 19 new), all passing.

### Google Translate Verification + Best-Fit Merge Count — Phase 59.1 (2026-04-24)

**Added**
- `verifyAndRefineMerge()` — same-language verification step before merge fixing. Compares Google Translate baseline (VI) vs LLM output (VI) to confirm merge is real (`verifyRatio >= 1.3`). Rejects false alarms where LLM was simply verbose.
- Best-fit algorithm for merge count: accumulates Google translations of successive segments, picks j with `|accumulated/llmLen - 1.0|` closest to zero. Can adjust absorbed count UP or DOWN from initial heuristic detection.
- Overlap-safe scan bound (`nextMergePos`) prevents best-fit from claiming segments belonging to adjacent merges.
- 9 new unit tests: `verifyAndRefineMerge` direct tests (confirm, reject, best-fit correct/up/down, fallback, partial) + `fix()` integration tests (false alarm rejection, pipeline adjustment).
- Constants: `VERIFY_THRESHOLD = 1.3`, `MAX_BEST_FIT_DIFF = 0.35`, `MAX_SCAN_EXTRA = 2`.

**Changed**
- `fix()` inner loop: replaced direct `translateBatch(absorbedTexts)` with `verifyAndRefineMerge()` call. Google translations are now batched for current + candidate segments in one call, reused for both verification and anchor extraction. Zero wasted API calls.

**Tests**: 46 total (37 previous + 9 new), all passing.

### MergeFixer Bug Fixes + Unit Tests — Phase 59 (2026-04-24)

**Fixed**
- [CRITICAL] `detectMerges()` false positive: removed forced `absorbed = 1` when no subsequent lines show merge evidence. Verbose but correct translations (e.g., "Yeah" → 3-word Vietnamese) no longer trigger merge detection and subsequent corruption via proportional split.
- [MEDIUM] Short segment false positives: added `MIN_WORDS_FOR_RATIO_CHECK = 4` guard. Segments with fewer than 4 input words skip ratio-based merge detection entirely.
- [MEDIUM] CJK word counting: `wordCount()` now detects CJK text (Japanese, Chinese, Korean) via Unicode ranges and uses character-based counting (chars / 2) instead of whitespace split. Prevents systematic false positives for CJK target languages.
- [LOW] Partial anchor recovery in `fix()`: when some rough translations succeed and others fail, successful anchors are used for precise splitting while failed segments get proportional fallback within their range only.

**Added**
- `tests/unit/merge-fixer.test.js` — 37 unit tests covering `detectMerges()`, `fix()`, `wordCount()`, `proportionalSplit()`, `extractAnchorWords()`, `findAnchorInText()`, false positive regression tests for all 3 bug fixes.
- `_internals` export in `merge-fixer.js` for direct unit testing of internal functions.

**Tests**: 37 new tests, all passing. No regressions in existing test suites.

### JSON Structured Output + Merge Detection & Auto-Fix — Phase 58 (2026-04-22)

**Added**
- `src/background/rough-translator.js` — Google Translate unofficial endpoint wrapper for free rough translations. `translate()` single text, `translateBatch()` concurrent. 5s timeout, graceful null on failure.
- `src/background/merge-fixer.js` — post-processing module to detect and fix LLM line merges. `detectMerges()` scans word-count ratios (>2.0 merged, <0.5 displaced). `fix()` uses Google Translate anchors to find precise split points. Proportional fallback when anchors fail. Processes merges right-to-left to preserve indices.
- `getProviderJsonConfig()` in translator.js — returns provider-specific JSON mode config. Gemini gets `responseSchema` with `minItems`/`maxItems` for constrained decoding. OpenAI-style gets `response_format: { type: "json_object" }`.
- `buildJsonSystemPrompt()` — simplified prompt requesting JSON `{"lines": [...]}` array. No timestamp format rules. Preserves UNFILTERED & FAITHFUL rule.
- `buildJsonUserPrompt()` — zero-indexed `[0] text` format, no timestamps.
- `parseJsonResponse()` — JSON parser with regex fallback extraction, array length validation, original-text padding for missing elements.
- `supportsJsonMode` flag on all 9 providers in `providers-registry.js` (true: google, openai, groq, deepseek, xai, mistral; false: anthropic, openrouter, ollama).
- `gemini-2.5-flash` model added to Google provider (set as default).

**Changed**
- `tryKeyForBatch()` now operates in dual-mode: JSON-first with text-fallback. Detects provider JSON support, builds appropriate prompts, parses JSON array by index instead of timestamp regex. Streaming disabled for JSON mode.
- `callOpenAIStyle()` in providers.js conditionally adds `response_format` to payload.
- `callGemini()` conditionally adds `responseMimeType` + `responseSchema` to `generationConfig`.
- All `tryKeyForBatch` callers (`processGroqWaterfall`, `fallbackToNonGroq`, `translateBatchWithFailover`) now pass `context/src/tgt` in options for JSON prompt building.
- `splitForGroqPayload()` uses JSON prompt sizes for payload estimation when Groq supports JSON mode.
- `manifest.json` — added `https://translate.googleapis.com/*` to host_permissions.
- `maxTokens` estimate increased for JSON mode: `segments.length * 130` (vs `* 100`), cap `16384`.

**Tests**: Manual — load extension, translate YouTube video, verify `[JSON_MODE]` and `[ANCHOR]`/`[FALLBACK]` logs in Service Worker console. Verify previously-shifted subtitles now align correctly.

### Logger TRACE Level + Smart Groq Payload Distribution — Phase 57 (2026-04-22)

**Added**
- `Logger.trace()` — new log level that always prints via `console.log()` regardless of `IS_PRODUCTION`, replacing the hack of using `Logger.error()` for debug checkpoints. Chrome Extensions panel now shows 0 fake errors during normal translation.
- `buildSystemPrompt()` — extracted system prompt template into reusable function for Groq waterfall and standard failover.
- `tryKeyForBatch()` — extracted per-key translation attempt into standalone function returning structured status (`success`, `413`, `429`, `cooldown`, `parse_fail`, etc.).
- `partitionKeysByProvider()` — splits API key array into `{ groqKeys, nonGroqKeys }` preserving health-score ordering.
- `splitForGroqPayload()` — pre-calculates segment chunk boundaries to stay within Groq's 95KB payload limit using binary search.
- `processGroqWaterfall()` — sticky-until-fail waterfall: distributes chunks across Groq keys, advancing cursor only on failure (429/error), maximizing each key's quota.
- `fallbackToNonGroq()` — sends unprocessed chunks to non-Groq providers unsplit (Google/OpenAI handle much larger payloads).
- Per-provider transcript truncation in `generateContextSummary()` — Groq keys receive truncated transcript fitting within payload limit; non-Groq keys receive full transcript.

**Changed**
- 10 checkpoint `Logger.error()` calls in `translator.js` converted to `Logger.trace()` (normal-flow diagnostics).
- 4 failure-with-fallback `Logger.error()` calls converted to `Logger.warn()` (e.g., no API keys, batch failed, 413 split).
- 2 fetch diagnostic `Logger.error()` calls in `providers.js` converted to `Logger.trace()`.
- `translateBatchWithFailover()` now uses Groq-conditional pre-flight routing instead of provider-agnostic binary split. Non-Groq providers no longer trigger unnecessary 95KB payload splitting.
- `tail()` color map updated: TRACE level shown in cyan (`#06b6d4`).

**Tests**: Manual verification required — load unpacked extension, translate a long video, verify Chrome Extensions panel shows 0 errors on success; verify Groq waterfall distributes chunks across keys in Service Worker console.

### Feature: Popup Language Selector — Phase 56 (2026-04-21)

**Added**
- Language selector dropdown in Popup UI — allows users to change target translation language (15 languages) directly without opening Settings.
- Dropdown populated dynamically from `YOUSUB_PROVIDERS.languages` (excluding `auto`).
- Bidirectional sync with Options page via `storage.onChanged` listener.
- Dark glassmorphism styling with custom SVG dropdown arrow, matching existing Popup theme.

**Changed**
- `updateLanguageUI()` now syncs both the Translate button text and the dropdown selection.

### Code Quality Polish — Phase 55 (2026-04-21)

**Added**
- `src/shared/utils.js` — centralized `sanitizeKey()` function, eliminating 3 duplicate copies across `api-manager.js`, `providers.js`, `health.js`.
- Periodic cleanup for `keyCooldowns` Map in translator (every 60s) to prevent unbounded growth.
- Segment validation before translation — filters out entries missing `text` or `startMs`.

**Changed**
- Overlay `showStatus()` now whitelists CSS class type parameter (`info`, `success`, `warning`, `error`), preventing injection of arbitrary class names.
- `manifest.json` updated with `src/shared/utils.js` in `web_accessible_resources`.

### Request Dedup & Port/Stream Cleanup — Phase 54.2 (2026-04-21)

**Added**
- Request deduplication in translator: concurrent `translate()` calls for the same tab+language return the existing in-flight Promise instead of spawning duplicate API requests.
- Active port tracking in service worker via `activePorts` Map with connection timestamps and tab IDs for debugging.
- `failures` array now populated with provider name, model, HTTP status, and retry-after duration for diagnostic display.

**Fixed**
- `SyncEngine.updatePartial()` now validates `startIndex` type and bounds before merging, and stops at array boundary to prevent out-of-bounds writes.

### Retry Logic & Timeout Hardening — Phase 54.1 (2026-04-21)

**Added**
- Automatic retry with exponential backoff (1s, 3s) for transient API failures (timeouts, 5xx errors). 4xx errors (429, 413) continue to use existing cooldown/split mechanisms without retry.
- Secondary 20s safety timeout on XHR fetcher as fallback if `xhr.timeout` (15s) doesn't fire. Aborts XHR and sends error response.

**Changed**
- `RETRY_ATTEMPTS` restored from 0 to 2 (was disabled in Phase 47 anti-deadlock work).
- `JSON.parse()` calls in subtitle parser now produce specific error messages distinguishing parse failures from fetch failures.

### Null Safety & Callback Guards — Phase 53.2 (2026-04-21)

**Fixed**
- Null dereference crash in `main-world-extractor.js` transcript parser when `host` element disappears between DOM check and assignment (race condition on YouTube SPA navigation).
- Double callback invocation in `video-binder.js` prevented with `callbackFired` flag — guards against simultaneous initial-check and MutationObserver both finding the video element.

### Event Listener & Observer Cleanup — Phase 53.1 (2026-04-21)

**Fixed**
- Memory leak: `chrome.storage.onChanged` listeners now stored and removed in `overlay.js` `destroy()`, preventing accumulation across overlay recreations.
- Duplicate `chrome.runtime.onMessage` listener registration in `main.js` guarded with flag.
- `subtitle-extractor.js` now uses one-shot pattern — message listener removed immediately after callback fires.
- `video-binder.js` MutationObserver callback wrapped in try/catch with automatic cleanup on exception.

### Cache Atomicity & DOM Freshness — Phase 52.2 (2026-04-21)

**Changed**
- `Cache.set()` now writes data and metadata in a single atomic `storage.local.set()` call, preventing race conditions between concurrent translation requests.
- `_evictIfNeeded()` operates on the same metadata snapshot used by `Cache.set()` instead of re-reading from storage.

**Fixed**
- Stale overlay attachment after SPA navigation: `Overlay.show()` now verifies `playerElement` is still connected to DOM and is the active player (Shorts reel check) before rendering. Destroys and recreates overlay if stale.

### Service Worker Lifecycle & Message Safety — Phase 52.1 (2026-04-21)

**Added**
- Keepalive heartbeat (PING/PONG every 25s) for streaming port connections to prevent MV3 Service Worker termination during long translations.
- Per-port AbortController in service worker that cancels in-flight API requests when the content script disconnects.
- External abort signal parameter in `translate()` for port-level cancellation cascade.
- Timeout guard (10s) for cache-check `sendMessage` to prevent silent stalls on extension reload.

**Fixed**
- `chatStream()` now properly wires external abort signals, matching the existing pattern in `chat()`. Previously, abort signals from the translator's global timeout were silently ignored during streaming translations.
- All `port.postMessage()` calls in service worker are now wrapped in try/catch to prevent unhandled exceptions after port disconnect.

### Shorts Stability & Video Binding — Phase 50.7 (2026-04-10)

**Added**
- Active Reel Targeting: Enhanced `video-binder.js` to prioritize `ytd-reel-video-renderer[is-active] video` for precise synchronization on YouTube Shorts.
- Visibility Enforcement: Added an `isVisible` check to ensure the extension only binds to the video element currently in the viewport, ignoring hidden/cached reels.

**Changed**
- Synchronization Safety: Hardened `sync-engine.js` to skip processing when a video becomes invisible (e.g., during swiping), preventing "stuck" or "ghost" subtitles.

**Fixed**
- Global Syntax Error: Resolved a fatal `Missing catch or finally` error in `main-world-extractor.js` that blocked initialization on some layouts.
- Stale Timestamp Tracking: Fixed issue where switching Shorts would leave the previous video's subtitles frozen on screen.

### Security Hardening (Trusted Types) & Crash Recovery — Phase 50.6 (2026-04-10)

**Added**
- Global Exception Boundaries: Wrapped `MainWorldExtractor` and `MainWorldFetcher` in high-level `try-catch` blocks to prevent unhandled errors from crashing the main world context.
- Trusted Types Policy Injection: Created `yousub-extractor-policy` and `yousub-fetcher-policy` to ensure DOM manipulation (HTML/Scripts) complies with YouTube's strict security policies.

**Changed**
- Sanitized DOM Updates: Replaced direct `innerHTML` assignments with a `setSafeHTML` helper function across all main-world scripts.
- Multi-Language Support: Added Vietnamese localization support (`"mô tả"`) to the Shorts description menu crawler.

**Fixed**
- Security policy violations (TrustedHTML) that were preventing script injection on modern YouTube layouts.
- Crash-on-error behavior where a single failure in the extraction pipeline would break the entire extension lifecycle until page reload.

### Local LLM Support (Ollama) — Phase 50.3 (2026-04-10)

**Added**
- Ollama Integration: Support for locally hosted Ollama instances via the OpenAI-compatible v1 chat completions API.
- Dynamic Permission Management: Implemented `optional_host_permissions` for `http://localhost/*` and `http://127.0.0.1/*`, allowing users to grant access only when needed.
- Local Model Synchronization: Added a "Refresh Models" feature that dynamically fetches available Ollama models (Llama, Mistral, etc.) via a background proxy to bypass CORS.
- Connection UI: Added a "Connect Ollama" button in the Translation settings for a seamless one-click setup.

**Changed**
- API Header Logic: Updated `providers.js` to omit the `Authorization` header when no API key is provided, ensuring compatibility with local endpoints.

**Fixed**
- Restricted CORS access issues when calling localhost from extension settings pages.

### Streaming Translation (SSE) & Real-time Delivery — Phase 50.2 (2026-04-10)

**Added**
- Port-based Messaging Architecture: Switched to `chrome.runtime.connect` for translation requests to enable long-lived connections and incremental chunk delivery.
- LLM Streaming Support: Implemented `chatStream` in `providers.js` with specialized SSE parsers for OpenAI (delta), Anthropic (content_block_delta), and Gemini (stream JSON).
- Streaming Mode Toggle: Added a new setting in the Options UI to allow users to choose between standard batch delivery and real-time word-by-word streaming.

**Changed**
- Background Translator Orchestration: Updated `translator.js` to accept callbacks for stream chunks, forwarding raw AI output to the frontend as it arrives.
- Content Script Responsiveness: Modified `main.js` to apply partial translation updates to the `SyncEngine` immediately upon chunk reception, significantly reducing perceived latency.

**Fixed**
- UI lag during long-form video translation by eliminating the need to wait for full batch completion (50+ lines) before rendering initial results.
- Message bus bottlenecks by utilizing dedicated Port communication for heavy data streams.

### YouTube Shorts Support & Security Hardening — Phase 50.1 (2026-04-10)

**Added**
- Specialized YouTube Shorts Support: Implementation of "Active Reel" detection and extraction logic. Targeted `ytd-reel-video-renderer[is-active]` to find the correct player on Shorts pages.
- Shorts-specific UI Adaptation: Added `.yousub-shorts` CSS class and logic in `overlay.js` to automatically adjust width and bottom-offset specifically for the vertical Shorts player.

**Changed**
- TrustedHTML Security Enforcement: Switched from inline `innerHTML` assignments to mandatory `TrustedTypes.toSafeHTML()` usage across `overlay.js` and `main.js` to comply with YouTube's strict security policy.
- MainWorldExtractor Robustness: Updated video ID extraction to handle path-based identifiers (`/shorts/VIDEO_ID`) when the `v` URL parameter is absent.
- Module Import Resilience: Converted `Overlay` and `Main` to use explicit ESM imports for `TrustedTypes`, eliminating race conditions and ensuring policy initialization.

**Fixed**
- "TrustedHTML assignment" crash that blocked the overlay from appearing on modern YouTube layouts.
- Subtitle extraction failure on Shorts caused by incorrect selector targeting and missing video ID handling.
- Overlay overlap with Shorts action buttons and metadata by increasing default bottom offset for vertical views.

### Anti-Deadlock & Stability Overhaul — Phases 47–48 (2026-04-09)

**Added**
- Global Abort Protocol: Integrated `AbortController` in `translator.js` to immediately terminate all pending `fetch` requests when the 55s safety timeout is reached, stopping background zombie tasks.
- Payload Pre-flight Check: Added Byte-size estimation logic to automatically split batches *before* submission if they exceed 95KB, preventing 413 (Payload Too Large) errors on Groq.
- Key Cooldown Mechanism: Implemented a 10s per-key lockout after 429 errors to prevent rapid-fire spamming of rate-limited API keys.
- Sequential Recursive Splitting: Modified recursive splitting to execute sequentially rather than in parallel, eliminating request spikes that caused concurrent 429/413 errors.

**Changed**
- Logger I/O Optimization: Completely disabled storage persistence for logs during active translation. Logs are now strictly console-only to eliminate Service Worker I/O deadlocks.
- Context Capping: Fixed `VIDEO CONTEXT` length at 500 characters within the system prompt to ensure payload stability across all AI models.
- Success Flag Propagation: Standardized the `success` return flag across all translation paths (recursive and failover) to ensure the UI correctly displays Vietnamese results.

**Fixed**
- "Original Text Only" display bug caused by missing success indicators in split batches.
- Persistent 413 errors on Groq even with small line counts by stripping context in deep recursive calls.
- Infinite logging loop/spam after translation failure.


### Pipeline Stability & Performance — Phases 42–46 (2026-04-08)

**Added**
- Request Heartbeat: 60-second timeout for background requests in `main.js` to ensure the loading spinner always hides.
- Robust Routing: Central `try/catch` and `async/await` refactor for `service-worker.js` and `api-manager.js`.
- Adaptive Rate Limit Handling: Exponential backoff (respecting `Retry-After`) for 429 errors.
- Context Summary Safeguard: 10-second timeout for video analysis calls to prevent pipeline hangs.
- Granular Diagnostic Logging: Detailed "check-in" logs in Background Console (Analyzing → Summary Ready → Batching).

**Changed**
- Key Manager Robustness: Replaced nested promises with clean `async/await` to prevent silent crashes in `getValidKeys`.
- I/O Performance: Centralized storage access in `APIManager` (O(1) fetch instead of O(N) per key).
- Circuit Breaker Relaxed: Increased threshold to 10 consecutive failures to reduce premature key lockouts.

**Fixed**
- Infinite "Loading" UI state caused by silent background crashes.
- `Extension context invalidated` hang when extension reloads without page refresh.
- Potential `TypeError` in Key Scoring logic when encountering new API keys.
- Key Hash Mismatches: Shared `sanitizeKey` logic across all background modules.

### Security & Stability — Phases 36–41 (2026-04-08)

**Added**
- Trusted Types compliance for YouTube's CSP restrictions (`src/shared/trusted-types.js`)
- Health Summary Protocol for real-time API status in Popup UI
- Smart extraction pre-check to handle pre-opened transcript panels

**Changed**
- Zero-width character sanitization across all key-handling modules
- API key `.trim()` enforcement at input, storage, and execution layers
- Batch size optimized to 400 lines; context sampling capped at 100 segments
- 1-second throttle between batch requests to prevent rate limiting
- Strict translation verification — returns failure if all batches fail
- Explicit `host_permissions` for all LLM provider domains (Manifest V3)
- `stream: false` added to OpenAI-style payloads for provider compatibility

**Fixed**
- Fatal `wait is not defined` crash in translator pipeline
- "Green Dot / Red Text" UI state desync in Popup
- Popup hanging indefinitely on health check responses
- API registry bug where auto-detection accessed properties on a string

### Subtitle Sync & Pipeline Hardening — Phases 35.1–35.19 (2026-04-06 → 2026-04-08)

**Added**
- Timestamp-based translation tracking (`[HH:MM:SS]`) replacing numeric IDs
- Translation propagation for merged segments (sticky fill)
- Incremental subtitle display — batches render as they arrive
- Cache transparency — UI distinguishes cache hits from live translations
- Detailed API failure notifications with provider/model breakdown
- Strict error enforcement — pipeline halts on config/API errors
- Production logging flag with automatic build-time override (`IS_PRODUCTION`)
- Broadcast cache invalidation across all open YouTube tabs
- Live API health updates with pulse-red animation for failures
- Custom confirmation modal (glassmorphism) replacing native `confirm()`

**Changed**
- ESM migration — 9+ files converted to standard `import/export`
- Manifest simplified to single entry point + `web_accessible_resources`
- Architecture moved from global `window.YouSub` to explicit module imports
- Incremental merge logic replacing all-or-nothing subtitle updates
- Rigid `[#ID]` identifier tagging with alignment recovery on missing IDs
- Global absolute IDs (video-wide `[#501]`) eliminating per-batch numbering resets

## [0.2.1] — 2026-04-06

### Translation Engine Optimization — Phases 32–35 (2026-04-06)

**Added**
- Incremental subtitle display with batch-by-batch streaming
- Gemini safety filter bypass (`BLOCK_NONE` for all harm categories)
- Interactive error toasts with direct "Open Settings" link
- `YOUSUB_OPEN_SETTINGS` message handler for in-page settings access

**Changed**
- `max_tokens` reduced to 20 for API key validation (was 32,768)
- Provider `chat()` accepts optional `maxTokens` parameter
- Translator supports batch-completion callbacks for streaming UI

## [0.2.0] — 2026-04-06

### Popup UI & Cache Management — Phase 31 (2026-04-06)

**Added**
- "Clear Page Cache" button in Popup for current video
- `Cache.removeByVideoId` for per-video cache purge
- Multi-line API health display with online model names

### Subtitle Appearance & Translation Quality — Phases 23–30 (2026-04-05 → 2026-04-06)

**Added**
- Full-transcript context summary (`generateContextSummary`) for translation batches
- Numbered envelope strategy (`N| Original`) for line count preservation
- Smart regex parser for robust extraction from AI responses
- Dynamic control bar offset for subtitle positioning
- Overlay loading spinner during extraction/translation
- Persistent translation toggle in Popup with visual states
- Signature-based cache with video ID verification

**Changed**
- Adaptive batch sizing with context optimization
- Sparse backfill strategy for partial LLM outputs
- `max_tokens` standardized across providers (uncapped for translation, minimal for testing)
- CSS variables for subtitle positioning with smooth transition animations

### Features & Visual Polish — Phases 14–23 (2026-04-03 → 2026-04-04)

**Added**
- Dual subtitle display (original + translated simultaneously)
- Full appearance customization (font size, color, opacity, position)
- Real-time subtitle preview in Settings
- Premium "Slate & Rose" UI with glassmorphism effects
- Automated packaging via `scripts/package.js`
- Cross-browser support (Chrome, Firefox, Edge) with `webextension-polyfill`
- Test suite — 31 unit tests at 94% coverage (Jest + JSDOM)
- Performance optimization — O(1) subtitle lookup, DOM caching, throttled updates
- Translation caching with LRU eviction (100 videos) and 7-day TTL
- Hybrid extraction engine (XHR primary, DOM scraping fallback)
- YouTube Shorts support and live stream detection
- Error handling with toast notifications and API health indicators
- Structured debug logging (JSON Lines) with export functionality

**Changed**
- Overlay upgraded to vertical Flexbox for multi-line support
- Provider health tracking with circuit breaker states and visual badges
- Cleanup logic refined for SPA navigation (zero memory leaks)

### Foundation & Core Infrastructure — Phases 1–13 (2026-04-03)

**Added**
- Manifest V3 Chrome extension foundation
- SPA-aware YouTube page detection and video player binding
- Subtitle track discovery via MAIN world script injection
- Subtitle fetching and parsing (JSON3 + XML formats)
- Translation pipeline with background service worker proxy
- Multi-provider LLM engine (OpenAI, Gemini, Anthropic, Groq, DeepSeek, xAI, Mistral, OpenRouter)
- API key management UI with CRUD, testing, validation, and failover
- Provider & model registry (`src/shared/providers-registry.js`)
- Full Settings page with tabbed navigation (Translation, Appearance, About)
- Popup UI for quick actions and status display
- Centralized JSON logger (`src/shared/logger.js`)
- Design decisions documentation (`YOUSUB_DESIGN_DECISIONS.md`)
