# YouSub E2E harness (Firefox for Android and desktop Firefox)

End-to-end checks that drive a real Firefox over the Remote Debugging Protocol (RDP) against the packaged Firefox build, the live YouTube site and a live translation provider (the developer's own Groq keys by default). Added in hotfix `v0.3.2` (H5) after the mobile transcript and error-toast bugs, which unit tests with mocked responses could not catch.

- Third test tier (see `CLAUDE.md` Rule 6): run it at milestones and after any change to extraction, the overlay, toasts or the mobile UI.
- It is **not** part of `npm run verify`, the husky hooks or Jest. Its pure helpers are unit-tested in `tests/unit/e2e-harness.test.js`.
- Node built-ins only, plus `adm-zip` (already a devDependency) to unpack the build.

## Scenarios

| Id | What it proves |
| --- | --- |
| `translate-and-render` | Translate is started **before the first play** (Android: real taps on the FAB and the drawer button). The pipeline completes, then play. The `Extractor` log shows `transcriptClient: WEB`, `get_panel` 200 and `strategy: innertube` (H1). A translated line renders. On `m.youtube.com` the placeholder `<video>` is swapped on the first play and `SyncEngine` follows it (H4). On desktop, nothing is adopted without a swap. |
| `autostart-from-cache` | Translation is already on and a cached translation exists. The pipeline auto-starts on page load (before play on Android), then play renders subtitles and `SyncEngine` follows the swap (H4). Skipped when no cache exists, so run it after `translate-and-render`. The auto-start steps of the page load (`AutoStart` / `VideoBinder` log entries) are logged under the `D19` tag; if the pipeline has not finished after 25 s they are read at once, before the idle event page stops. |
| `no-subtitles-retry-dismiss` | A video without subtitles gives the `no-subtitles` toast with Retry and ✕. The translation progress reports the failed extraction and auto-hides while the toast stays (H2). Retry re-runs the extraction, and ✕ removes the toast and the progress (H3). The source mode stays Auto: YouSub never clicks its own chips (H1). |
| `invalid-key-retry-dismiss` | An invalid key gives a sticky `translation-failed` toast with Retry and ✕; this run's session log shows one rejection, no further provider errors and no sweep rounds (D18); still shown after 25 s, while the progress auto-hides. After the key is fixed, Retry translates. A second failure is closed with ✕, which removes the toast and the progress without touching playback (H2, H3). |

Every tap is preceded by an `elementFromPoint` hit test, recorded as an assertion. An element that is visible but covered, or not hit-testable, fails the run (this is how bug 2, "Retry/close not tappable on mobile", would be caught).

## Run

```bash
npm run package                     # the harness tests dist/yousub-v<version>-firefox.zip
npm run e2e:android -- --serial emulator-5556 --avd yousub_fx_api35
npm run e2e:desktop                 # headless desktop Firefox, temporary profile
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--platform android\|desktop` | required | Set by the npm scripts. |
| `--serial <id>` | required (Android) | adb serial, or `YOUSUB_E2E_SERIAL`. There is no "first device" default. |
| `--avd <name>` | none | Refuse to run unless the emulator runs this AVD. Use it on machines with several emulators. |
| `--package <id>` | `org.mozilla.firefox` | Firefox package (for example `org.mozilla.fenix` for Nightly). |
| `--port <n>` | `6100` / `6200` | Local RDP port (adb forward on Android, debugger server on desktop). |
| `--build <zip\|dir>` | `dist/yousub-v<manifest version>-firefox.zip` | Build to install as a temporary add-on. |
| `--scenario a,b` | all | Run some scenarios only (`--list` prints them). |
| `--repeat <id>=<n>` | off | Run one selected scenario n times (1-50) in the same browser session, for intermittent failures; later runs are labelled `<id>-r2`, `<id>-r3`, ... |
| `--provider groq\|anthropic` | `groq` | `anthropic` uses `API_CLAUDE_1` with `claude-haiku-5-5` (paid). |
| `--captioned <id>` / `--captionless <id>` | `v_qHWgmsPrw` / `jX6kn9_U8qk` | Live videos used by the scenarios. Change them if YouTube changes them. |
| `--firefox <path>` | auto | Desktop Firefox binary (or `FIREFOX_BIN`). |
| `--keep-keys` | off | Android: leave the test keys in YouSub storage after the run. |

Exit code: `0` passed, `1` an assertion failed, `2` setup error. The last stdout line is `E2E_SUMMARY {...}`.

## Logs (read these first when a run fails)

| Path | Content |
| --- | --- |
| `logs/e2e-latest.json` | Summary: status, environment (Firefox version, device, AVD, build, stale-build flag), totals, and per scenario the failures with `expected` / `actual` / the last observed page state. |
| `logs/e2e-latest.jsonl` | Every event of the latest run, one JSON object per line: `{"ts","level","tag","msg", ...}`, the same shape as the extension's own JSONL logs. Find failures with `"level":"ERROR"`. |
| `logs/e2e/<runId>/` | `events.jsonl`, `summary.json`, `<scenario>-yousub-logs.jsonl` (the extension's `storage.session` log for that scenario), and Android screenshots (`*.png`). |

Only the newest 10 run folders are kept. `logs/` is gitignored.

## One-time setup: Android emulator

1. Install the SDK parts: `sdkmanager "platform-tools" "emulator" "system-images;android-35;google_apis;x86_64"`.
2. Create the AVD: `avdmanager create avd -n yousub_fx_api35 -k "system-images;android-35;google_apis;x86_64" -d pixel_7`.
3. Boot it on a fixed port so the serial stays `emulator-5556`: `emulator -avd yousub_fx_api35 -port 5556 -no-snapshot -gpu host` (add `-no-window -no-audio` to run it without a window).
4. Install Firefox for Android. Download the x86_64 APK yourself from Mozilla's release archive, `https://archive.mozilla.org/pub/fenix/releases/<version>/android/fenix-<version>-android-x86_64/fenix-<version>.multi.android-x86_64.apk`. Check it against `SHA256SUMS` in the same release folder, then run `adb -s emulator-5556 install -r <apk>`. The harness never downloads anything.
5. Keep YouTube links in Firefox: `adb -s emulator-5556 shell pm disable-user --user 0 com.google.android.youtube` (and `com.google.android.apps.youtube.music`).
6. Open Firefox once **by hand** and finish its first-run screens, which include accepting Firefox's Terms of Use (turn data collection off under "Manage settings" if you prefer). The harness never taps that screen for you, and stops with an error while it is shown.
7. Allow remote debugging:
   - In Firefox, open Settings and turn on "Remote debugging via USB".
   - Push the test prefs so the many short RDP connections do not each raise a prompt:
     - `adb -s emulator-5556 push tests/e2e/geckoview-config.yaml /data/local/tmp/org.mozilla.firefox-geckoview-config.yaml`
     - `adb -s emulator-5556 shell am set-debug-app --persistent org.mozilla.firefox`
   - Restart Firefox (`adb -s emulator-5556 shell am force-stop org.mozilla.firefox`, then open it again).
8. Put `API_GROQ_1` / `API_GROQ_2` in `.env` at the repository root (`API_CLAUDE_1` only for `--provider anthropic`).

A real phone over USB works the same way, with these differences:

- **Use a Firefox that does not have YouSub installed**, for example Firefox Beta (`--package org.mozilla.firefox_beta`) or Nightly (`--package org.mozilla.fenix`) from Google Play. The temporary add-on has the same ID as the YouSub installed from addons.mozilla.org, so it would read and overwrite that copy's settings and remove its API keys. The harness stops with a setup error when it finds a YouSub that is not a temporary add-on, and then leaves that add-on's storage alone. It cannot see an AMO copy hidden behind a temporary one, so never load YouSub temporarily (about:debugging, web-ext) into the Firefox that has the AMO version either: use Beta or Nightly for every temporary install.
- In step 7 use that package name: `/data/local/tmp/<package>-geckoview-config.yaml` and `am set-debug-app --persistent <package>`.
- Use the phone's serial from `adb devices`, skip steps 1–5, and enable USB debugging in Android's developer options. Leave the YouTube app installed, but in that Firefox set Settings → "Open links in apps" to "Never" so YouTube pages stay in the browser. Keep the phone unlocked with the screen on during the run: taps cannot pass a lock screen.
- `set-debug-app` is a developer setting on that phone; undo it with `adb shell am clear-debug-app`.
- Samsung phones: turn **Auto Blocker** off (Settings → Security and privacy) while you test, because it blocks USB debugging, and turn **Stay awake** on in the developer options so the screen does not lock mid-run. With Secure Folder, `adb shell pm list packages` also prints "Shell does not have permission to access user 150"; that line is harmless.
- After testing: `adb -s <serial> shell rm -rf /data/local/tmp/yousub-e2e-build /data/local/tmp/<package>-geckoview-config.yaml`, `adb -s <serial> shell am clear-debug-app`, then turn off that Firefox's "Remote debugging via USB" and turn Auto Blocker back on. The temporary add-on goes away when that Firefox restarts.
- Checked on 2026-12-21 with a Galaxy S24 FE (SCG30, Android 16) and Firefox Beta 163.0b6 (`--package org.mozilla.firefox_beta`).
- Native prompts over the page (Firefox's notification invitation and Translations sheet, Android's notification permission, the default-browser question) take the taps aimed at the page and cannot be seen by the page hit test. The harness declines them with the answer that changes nothing ("Not now", "Don't allow", "Cancel") and logs each one under the `Native` tag; a failed scenario logs which known prompts were on screen.

## Safety rules built into the harness

- **Devices**: every adb call carries `-s <serial>`, and `--avd` refuses any other emulator. The harness never runs `adb kill-server` or `forward --remove-all`, and removes only its own forward at the end.
- **Keys**:
  - Only `API_GROQ_1`, `API_GROQ_2` and `API_CLAUDE_1` are read from `.env`, by name; lines without a name are ignored.
  - Key values and anything shaped like a provider key (`gsk_`, `sk-ant-`, `AIza`, `sk-`) are redacted in every log line and summary.
  - On Android the keys are removed from YouSub storage after the run (`--keep-keys` keeps them).
  - The invalid-key scenario uses a fixed fake key.
- **Desktop**:
  - The profile is created fresh under `tmp/e2e/` and deleted after the run.
  - Only processes whose command line contains that profile folder are stopped; your own Firefox is never touched.
  - The profile sets the usual automation prefs (the same kind web-ext and Selenium use): remote debugging without a prompt, telemetry and studies off, autoplay allowed, and the first-run pages and the Terms of Use notice suppressed (`termsofuse.bypassNotification`). Running it accepts Firefox's Terms of Use for that throwaway profile.
- **Content**: subtitle text is never logged by the harness, only character counts; in the saved extension session logs the `[BATCH_RESULT] ... sample=` text is replaced by its length. Screenshots (which show the page) stay in `logs/`, which git ignores.

## Known limits

- The run depends on live YouTube and the live provider: a video can lose or gain captions, and an ad can play before the video. The render check asserts that no subtitle line is drawn over an ad it sees long enough (`D10`), waits up to 120 s for the ad to end, and then checks a line while the main video plays.
- The MV3 event page stops after about 30 s idle. Each scenario therefore starts by reloading the add-on, which starts the event page and empties the session log. Mid-scenario reads wait until the content script wakes the event page again.
- The translation progress (called pill in the harness) hides itself 2.5 s after it appears, and a cached translation completes about 0.6 s after the page starts, so a poll can miss it (this was D19). A pipeline end therefore also counts when a COMPLETE or ERROR telemetry snapshot (`yousub_pipeline_<videoId>`) newer than the one read before the run appears; `autostart-from-cache` then checks in the session log that this page load found the cache and started the pipeline, and that the snapshot was written after this page load began (Decision 39). The `D19` log entry `Pipeline end seen` says whether the page or the snapshot ended the wait.
- The first Firefox start after an emulator boots can hang on a blank page with no debugger socket. When the harness started that Firefox itself and its socket is missing after 20 s, it stops and restarts it once (emulators only; on a phone a missing socket means the setting is off).
- Desktop runs do not take screenshots.
