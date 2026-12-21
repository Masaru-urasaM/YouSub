# YouSub — Active TODO

> **Updated**: 2026-12-21 · **Status**: **`v0.3.1` Shipped**; **`v0.3.2` submitted for store review (2026-12-21)** (**977/977** tests green across **62** suites, E2E 4/4 on the Android emulator, a real Galaxy S24 FE and desktop, ESLint `0`, Prettier clean, Chrome & Firefox `v0.3.2` ZIPs `78` files `[VERIFY OK]`)
> **Canonical Docs**: [`CLAUDE.md`](CLAUDE.md) · [`ROADMAP.md`](ROADMAP.md) · [`ROADMAP_DONE.md`](ROADMAP_DONE.md) · [`YOUSUB_PROJECT_SPEC.md`](YOUSUB_PROJECT_SPEC.md) · [`YOUSUB_DESIGN_DECISIONS.md`](YOUSUB_DESIGN_DECISIONS.md)

---

## Active Engineering Tasks

### Hotfix v0.3.2 — Firefox for Android (`m.youtube.com`)

Developer bug report, 2026-12-18 (translated from the developer's TODO note):

- **Bug 1**: On the phone (Firefox), YouSub does not translate although the API key test is OK. Every video shows the error, with or without a transcript.
- **Bug 2**: The error notification is unusable on mobile: Retry and close do not work, so the only way out is to turn Translate off and on.

- [x] **H1** — Transcript extraction on `m.youtube.com`: `WEB` client for transcript calls, the DOM fallback never clicks YouSub UI and is skipped on `m.*`, extractor diagnostics in JSONL + telemetry. DONE 2026-12-18 (Decision 32).
- [x] **H2** — Stage pill: remove the non-interactive "Retry" chip; the ERROR pill auto-hides. DONE 2026-12-18.
- [x] **H3** — Error toasts: Retry + ✕ on the no-subtitles and translation-failure toasts; ✕ also clears the pill. DONE 2026-12-18.
- [x] **H4** — Subtitles follow the `<video>` element that `m.youtube.com` swaps in on the first play (Decision 34, option A). DONE 2026-12-18.
- [x] **H5** — Firefox for Android emulator E2E harness (RDP) + live Groq test tier with JSONL logs (Decision 35; `npm run e2e:android -- --serial <serial>`, `npm run e2e:desktop`; logs in `logs/e2e-latest.json`). DONE 2026-12-18.
- [x] **H6** — Bump to `0.3.2`; release docs (AMO release-notes draft in `scripts/amo-metadata.json`). DONE 2026-12-18.
- [x] **H7** — D11: clear the translator force timeout when a run settles (no false `TRANSLATOR_FORCE_TIMEOUT` after a finished run). DONE 2026-12-21.
- [x] **H8** — Phone check on a Galaxy S24 FE; unit tests for the last untested hotfix paths; the E2E render check no longer passes on a line drawn over an ad. DONE 2026-12-21.
- [x] **H9** — D12 (b): a run stopped between batches is reported as `ABORTED` and never cached; cached entries with missing lines are dropped on read (Decision 37). DONE 2026-12-21.
- [x] **H10** — D18: a key rejected with HTTP 401 is skipped for the rest of the run (403: that model only); streaming errors carry the HTTP status (Decision 38). DONE 2026-12-21.
- [x] **H11** — D19: every auto-start step is logged; measured on the emulator: auto-start ran every time, the failures were the harness missing the 2.5 s COMPLETE pill (harness fixed, Decision 39; no product change). Confirmed on the phone (5/5). DONE 2026-12-21.

#### Next — developer

- [x] Decide on D11, D17 and D16: D11 fixed in `0.3.2` (H7); D16 kept as an exception (Decision 36); D17 dropped (reset by hand). DONE 2026-12-21.
- [x] Review the `v0.3.2` release notes in `scripts/amo-metadata.json`. Approved as drafted, 2026-12-21.
- [x] Review the release notes again after H9–H11: kept unchanged (developer decision). DONE 2026-12-21.
- [x] Phone check on the final build: 8/8 on the Galaxy S24 FE in Firefox Beta 163, `autostart-from-cache` 5/5 (`20261221-040345-android`). DONE 2026-12-21.
- [x] Check on the phone: E2E 4/4 on a Galaxy S24 FE in Firefox Beta 163 (`20261221-015537-android`); the last run was 3/4 because the harness missed the COMPLETE pill (D19). DONE 2026-12-21.
- [x] Merge `hotfix/v0.3.2-mobile-transcript` into `master`, push, publish: `master` `1604d2d` pushed (GitHub CI green); Firefox AMO Version ID `6897260` (unreviewed) and Chrome Web Store `PENDING_REVIEW`. DONE 2026-12-21.

---

## Optional Manual / Post-Release Tasks

- [ ] **Store Listing Visual Media Refresh (Optional)**: Re-capture `assets/store/01–05-*.png` screenshots to showcase the Milestone 10 Studio Neutral UI whenever refreshing store listing graphics.

---

## Deferred (Trigger-Gated)

- `D10` and `D12–D15` (found during the `v0.3.2` investigation and the phone check) are active in [`DEFERRED.md`](DEFERRED.md); `D1–D9`, `D11`, `D12 (b)`, `D16`, `D18` and `D19` are resolved and archived there; `D17` was dropped.
