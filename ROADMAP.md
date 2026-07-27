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
| Telegram | ✅ | ⏭️ blocked | Not installed on the iPhone; revisit later |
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

- [ ] Telegram: revisit once installed
- [ ] `HIGH` / `MEDIUM` / `LOW` resolution tiers in iOS YouTube test are still untested best-effort (only `HIGHEST` was calibrated against live device feedback)
- [ ] Decide whether Google Keep should be retried later (region/App Store availability) or if Notes stays the permanent substitute
- [ ] Consider whether new use cases need their own `config.json` entries/short-forms, following the existing pattern in `CONFIGURATION_GUIDE.md`
