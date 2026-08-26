# Roadmap: Expanding Use Cases, Variables, and App Coverage

This tracks what's implemented today (Android `UserEnergy` + iOS `UserEnergyIOS`) and what to
explore next. Items are checkboxes so this can be maintained as a living TODO list.

## Current coverage (baseline)

| App | Android | iOS | Notes |
|---|---|---|---|
| YouTube | ✅ | ✅ | Specific video, resolution select, seek-to-2/3 |
| Instagram | ✅ | ✅ | Scroll + like (real like-button, not blind tap) |
| TikTok | ✅ | ✅ | Scroll, pause/resume |
| WhatsApp | ✅ | ✅ | Sends to self-chat |
| Signal | ✅ | ✅ | Sends to "Note to Self" |
| Telegram | ✅ | ⚠️ iPad-only | Sends to "Saved Messages"; verified working on iPad only — see known gaps |
| Google Keep / Notes | ✅ (Keep) | ✅ (Apple Notes, substituted) | Keep unavailable on this device's App Store region |
| Flashlight | ✅ | ✅ | iOS needed in-app torch control + explicit camera permission request |

---

## 1. New use cases for apps already covered

Deepen the existing app tests beyond "open it and do the minimum":

- [ ] **YouTube**: Shorts (vertical short-form) playback
- [ ] **YouTube**: Picture-in-Picture / background audio-only playback (screen off)
- [ ] **YouTube**: Downloaded/offline playback (no network radio use)
- [ ] **Instagram**: Reels-focused browsing (distinct from main feed)
- [ ] **Instagram**: Story viewing/posting
- [ ] **Instagram**: DM/messaging flow
- [ ] **TikTok**: Posting/uploading a video (camera + encode + upload)
- [ ] **TikTok**: Live stream viewing
- [ ] **WhatsApp / Signal / Telegram**: voice message record + send
- [ ] **WhatsApp / Signal / Telegram**: image/attachment send
- [ ] **WhatsApp / Signal / Telegram**: voice/video call (own device to own second device, or a controlled call scenario)
- [ ] **WhatsApp / Signal / Telegram**: group chat vs 1:1 chat energy comparison

## 2. Net-new app categories (not covered yet)

Organized by category, with an Android and iOS candidate app for each. These represent
distinct energy profiles (GPS, camera+ISP, GPU, background sync, etc.) not exercised by
anything currently in the suite.

- [ ] **Navigation / Maps** (GPS-heavy, screen-on turn-by-turn) — Google Maps (Android/iOS) or Waze / Apple Maps (iOS)
- [ ] **Native Camera** (photo + video capture, flash, ISP) — stock Camera app on both platforms
- [ ] **Video calling** (camera + mic + network encode simultaneously — typically one of the highest-draw scenarios) — Google Meet / Zoom (both), FaceTime (iOS-only)
- [ ] **Music / audio streaming, screen-off background playback** — Spotify (both), Apple Music (iOS)
- [ ] **Web browsing** (heavy page + embedded video/scroll) — Chrome (Android), Safari (iOS)
- [ ] **Gaming — casual/2D** (e.g. Candy Crush-tier) vs **3D/graphics-intensive** (e.g. a real-time 3D title) — two separate profiles, not one
- [ ] **Productivity / email** — Gmail or Outlook (both)
- [ ] **Cloud photo/file sync** (sustained background upload/download) — Google Photos / Google Drive (Android), iCloud Photos (iOS)
- [ ] **E-commerce browsing/checkout** — Amazon (both)
- [ ] **Health/Fitness with GPS tracking** (e.g. an outdoor run) — Strava (both), Google Fit (Android), Apple Health (iOS)
- [ ] **AI assistant / voice query** — ChatGPT app (both), Siri (iOS), Google Assistant/Gemini (Android)
- [ ] **Banking app** (generic, no real account specifics) — for a "security-conscious, low-animation" UI energy profile contrast

## 3. Variables / parameters to look at

The current `CONFIGURATION_GUIDE.md` covers: brightness, theme (light/dark), airplane mode,
battery saver, refresh rate. Consider adding:

- [ ] **Network type**: Wi-Fi vs. cellular (4G/5G), and Wi-Fi-only vs. cellular-only
- [ ] **Signal strength / weak-signal conditions** (radio has to work harder — hard to control precisely, but worth at least a "known weak spot" test location)
- [ ] **Bluetooth on/off** (e.g. connected earbuds changing the audio route)
- [ ] **Location Services / GPS on vs. off**
- [ ] **Background App Refresh on/off** (iOS) / background data restrictions (Android)
- [ ] **Low Power Mode / Battery Saver** toggle during active use (not just idle)
- [ ] **Auto-brightness vs. fixed brightness**
- [ ] **VPN on/off**
- [ ] **Push notifications enabled/disabled** during the test window
- [ ] **Volume level** (audio/haptic feedback intensity)
- [ ] **Screen orientation** (portrait vs. landscape) for apps not already forcing one
- [ ] **Cold start vs. warm start** (app already resident in memory vs. freshly launched)
- [ ] **In-app video/stream quality settings** beyond YouTube (e.g. Instagram/TikTok data-saver mode)
- [ ] **Device thermal state at test start** (confound to record, not necessarily control)
- [ ] **OS version** (worth noting if experiments span multiple OS versions)

## 4. Known gaps / parity notes

- [ ] **iOS Telegram: Settings-tab tap is iPad-only, will likely break on iPhone.** Telegram's
      tab bar (Contacts/Calls/Chats/Settings) exposes no accessibility labels or identifiers on
      this build, so `TelegramUITest.swift` reaches Settings by tapping a hardcoded normalized
      coordinate (`dx: 0.237, dy: 0.950`). That fraction is anchored to the width of iPad's
      split-view sidebar (320pt of an 820pt-wide app frame) — iPhone has no sidebar and lays the
      tab bar across the full screen width, so the same fraction will land on the wrong spot.
      **Must be re-verified and recalibrated live on iPhone before trusting Telegram there.**
      The rest of that file (targeting "Saved Messages" by label, and picking the composer via
      `.isHittable`) is device-agnostic and should be fine as-is.
- [ ] **iOS TikTok: the 60s/12-scroll experiment (`autoscroll_interval_ms=5000`) fails
      reproducibly (6/6 attempts on the iPad).** Confirmed via an isolated instrumented run: the
      first `swipeUp()` succeeds (screenshot captured normally), but the very next app query
      ("Find the Application 'com.zhiliaoapp.musically'") hangs and never recovers, timing out
      after ~135s every time. Live observation (checked the device screen mid-hang) shows it is
      **not** an ad/interstitial covering the screen as originally guessed — the *same* video
      frame is just frozen in place, unresponsive to further input. This points at TikTok's own
      UI/accessibility server briefly hanging (likely a buffering/decode hiccup under sustained
      load) rather than new content blocking automation. Shorter durations (15s/30s, fewer
      scrolls) don't hit this, presumably from less exposure. No fix attempted. Accepted as a
      known gap; all other 22 of 23 experiments in this session's iPad campaign have valid data.
- [x] **iOS energy measurement is now far more fine-grained than the public battery API.**
      `UIDevice.batteryLevel` only reports in 5% steps on this hardware (an OS-level privacy
      mitigation on modern iOS, not something pollable around) - most 15-140s runs showed a flat
      0% delta regardless of condition. `iosCommands.js`'s `checkPowerTraceSupport` /
      `startPowerTrace` / `stopAndPullPowerTrace` (the same generic hook shape Android's Perfetto
      trace uses - see `UIModule.js`) now drive `xcrun xctrace record --template "Power Profiler"`
      instead, reading the device's real power-management telemetry. Confirmed live: real,
      continuously-varying `%/hour` drain-rate samples at ~1Hz with full floating-point precision,
      written to `powertrace-<run>.csv` alongside the existing battery CSV. Two hard requirements,
      both confirmed live rather than assumed:
      - **The device must be genuinely unplugged.** `battery_state: full`/`charging` masks the
        signal to a flat ~0.0%/hr (external power reads as no net drain); `unplugged` shows the
        real rate. Already required for valid measurement anyway, so no new constraint in practice.
      - xctrace and XCUITest's automation session can't both be *established* at the same instant
        (attaching a recording first makes a subsequent XCUITest launch fail with "Timed out while
        enabling automation mode"), but once an XCUITest run is already in progress, attaching a
        recording to its target app alongside it works fine - verified by running a full Instagram
        scroll/like test to completion with a concurrent recording attached throughout. So
        `startPowerTrace` is called right after `startUITest` kicks off (not before, unlike
        Android's Perfetto trace) and internally retries the attach every second (the target app
        doesn't exist yet the instant it's called) until the app appears or a ~3 minute safety cap
        is hit.
      - [ ] **Known gap**: `GoogleKeepTest`'s mapped process (`MobileNotes`, confirmed via
        `devicectl device info processes` - its executable name differs from both its bundle id
        and its "Notes" display name) is intermittently unreachable by xctrace even when devicectl
        shows it running. Left mapped anyway since it works most of the time; `stopAndPullPowerTrace`
        degrades gracefully (logs a message, no CSV) rather than failing the run when it doesn't.
      - [ ] **Known limitation**: sampling isn't gapless while XCUITest is actively driving the
        screen (setup/navigation contends with the recorder for the device) - a real multi-second
        gap can appear during a test's setup phase. Confirmed reliably gapless once a test settles
        into its passive "just play/scroll" measurement phase, which is what most cross-condition
        comparisons will care about anyway.
      - [ ] Not yet extended to apps needing continuous interaction *throughout* the whole
        measurement window beyond the Instagram feasibility check (TikTok's scroll/pause loop)
        with a device confirmed genuinely unplugged for a full real run - the mechanism is verified
        sound (Instagram ran clean end-to-end while plugged in via a non-charging cable), but not
        yet re-verified against TikTok's specific hang bug above or under true on-battery power.
- [ ] `HIGH` / `MEDIUM` / `LOW` resolution tiers in iOS YouTube test are still untested best-effort (only `HIGHEST` was calibrated against live device feedback)
- [ ] Decide whether Google Keep should be retried later (region/App Store availability) or if Notes stays the permanent substitute
- [ ] Consider whether new use cases need their own `config.json` entries/short-forms, following the existing pattern in `CONFIGURATION_GUIDE.md`
