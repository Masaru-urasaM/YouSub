# YouSub — Active TODO

> **Updated**: 2026-12-24 · **Status**: **`v0.3.3` live on Firefox Add-ons, in review on the Chrome Web Store (`v0.3.2` live there)** (**1062/1062** tests across **67 suites**, ESLint `0`, Prettier clean, Chrome & Firefox `v0.3.3` ZIPs (`81` files, `0.81 MB`) `[VERIFY OK]`, E2E 4/4 on headless desktop Firefox and on the Firefox for Android emulator)
> **Canonical Docs**: [`CLAUDE.md`](CLAUDE.md) · [`ROADMAP.md`](ROADMAP.md) · [`ROADMAP_DONE.md`](ROADMAP_DONE.md) · [`YOUSUB_PROJECT_SPEC.md`](YOUSUB_PROJECT_SPEC.md) · [`YOUSUB_DESIGN_DECISIONS.md`](YOUSUB_DESIGN_DECISIONS.md)

---

## Active Engineering Tasks

- [x] **Gemini timing hotfix (Decision 45)**: code, tests and review done on 2026-12-24 (1085 tests); part of `v0.3.4`.
- [x] **Live check of the `MM:SS` request**: done on 2026-12-24; all 62 lines of the stored answer use `MM:SS.s`.
- [x] **`v0.3.4`, time on screen (Decision 46)**: code, tests, review and ZIPs done on 2026-12-24 (1103 tests).
- [ ] **`v0.3.4`, check in Chrome (developer)**: reload the unpacked extension, watch `watch?v=g2m0Ko-coMc` around 1:23-1:29 and 5:37-5:52, and say whether lines stay long enough or start too late.
- [ ] **`v0.3.4`, release**: commit, push and store submission, when the developer asks for it.

`v0.3.3` was submitted to both stores on 2026-12-23 and is live on Firefox Add-ons.

Finished work, including `v0.3.3`, is archived in [`ROADMAP_DONE.md`](ROADMAP_DONE.md).

---

## Optional Manual / Post-Release Tasks

- [ ] **Chrome Web Store review (`v0.3.3`)**: confirm that the store publishes `0.3.3`, then change the status lines to "live on both stores".
- [ ] **Phone update (`v0.3.3`)**: confirm that the main Firefox on the Galaxy S24 FE has updated to `0.3.3`, then translate one video.
- [ ] **Store Listing Visual Media Refresh (Optional)**: Re-capture `assets/store/01–05-*.png` screenshots to showcase the Milestone 10 Studio Neutral UI whenever refreshing store listing graphics.

---

## Deferred (Trigger-Gated)

- `D13–D15`, `D20` (CI actions on Node.js 20) and `D25` are active in [`DEFERRED.md`](DEFERRED.md); `D1–D12`, `D16`, `D18`, `D19` and `D21–D24` are resolved and archived there; `D17` was dropped.
