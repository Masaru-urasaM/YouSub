# YouSub — Active TODO

> **Updated**: 2026-12-18 · **Status**: **`v0.3.1` Shipped**, hotfix `v0.3.2` in progress (**897/897** tests green across **60** suites, ESLint `0`, Prettier clean, Chrome & Firefox `v0.3.1` ZIPs `78` files `[VERIFY OK]`)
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
- [ ] **H4** — Subtitles are not rendered when translation starts before the first play: `m.youtube.com` replaces the `<video>` element on first play and `SyncEngine` stays bound to the removed one. **Needs a developer decision.**
- [ ] **H5** — Firefox for Android emulator E2E harness (RDP) + live Groq test tier with JSONL logs.
- [ ] **H6** — Bump to `0.3.2`; release docs.

---

## Optional Manual / Post-Release Tasks

- [ ] **Store Listing Visual Media Refresh (Optional)**: Re-capture `assets/store/01–05-*.png` screenshots to showcase the Milestone 10 Studio Neutral UI whenever refreshing store listing graphics.

---

## Deferred (Trigger-Gated)

- _None._ All deferred items (`D1–D9`, including `D8` on-device `LanguageDetector`) are resolved and archived in [`DEFERRED.md`](DEFERRED.md).
