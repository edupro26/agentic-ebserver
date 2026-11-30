# The game: screens, physics, injection, display sizes

Everything here was measured black-box on a Samsung S22 (1080x2340, seed 42, `com.wellington.flappybird`).

## Screens and states

| State | How to recognise it | Notes |
|---|---|---|
| Start screen | title text in the band x 40..1040, y 380..540: more than 1500 white pixels (about 2700) | shows `Seed: N`; tapping it sets the seed (the game's own UI), and the seed persists |
| Playing | the same band has about 0 white pixels | |
| Game over | 400..1500 white pixels (about 800); a beige panel, pixel (180, 900) is about rgb(222, 215, 147) | stays until tapped; ignores taps for about 0.5 s |

A tap anywhere flaps, and the START tap at (540, 1200) is also the first flap.

After a death, tap once 0.7 s after the game-over screen shows, wait for the start screen, then tap START 0.5 s later (`restart=tap`, the injector default). `am force-stop` plus `am start` is the fallback and also starts the first episode (START 2.5 s after `am start`).

On a recording, `scripts/lib/states.py video.mp4` prints the state segments (panel, start, play, other), and `revalidate.py` uses them for the playing share. `screenrecord` writes frames only when the screen changes and stops at 180 s, so frame times are not uniform and ffmpeg needs `-fps_mode passthrough`.

## Physics and the planner

The values below are for 1080x2340 and scale with the display (see "Other display sizes"). The code is `scripts/rebuild/plan.py`.

- A flap sets the velocity. V is -1480 px/s at 120 Hz and -1457 at 60 Hz, so it depends on the rate. Gravity G is 5200 px/s^2 and the fall speed is capped at 2670 px/s; early lists failed because the cap was missing.
- The bird is at x = 320 px with radius 56. Pipes scroll at 585 px/s with 881 px between them (1.505 s). At 120 Hz, pipe 0's centre passes the bird 2.132 s after the START flap.
- The bird is 1054 px high at the START flap. Later flaps take effect 13.2 ms earlier than injected (`FLAP_LATENCY`), so a list's injected offsets are the flap time plus 13.2 ms (`cache.offsets_ms`).
- `plan.GAPS` holds the gap (top, bottom) of pipes 0 to 19. `scripts/rebuild/ext.py` learns pipes 20 and beyond into the phone's `course_ext.json` (see [tooling.md](tooling.md)). Pipes 0 to 29 are known for seed 42, about 46 s of course.
- The planner is a DP over flap time and height on a 1/120 s grid, with a margin of 50 px and at least 10 grid steps between flaps (`kmin`).
- Environment variables override the physics: `FLAPPY_V`, `FLAPPY_G`, `FLAPPY_LAT`, the grid step `FLAPPY_DT` (the frame period of the rate), `FLAPPY_KMIN` and `FLAPPY_SIZE` (WxH).
- `uv run plan.py 20 tag 50` plans 20 pipes with margin 50 and writes `tag_plan.json`. With `FLAPPY_V=-1480` and `FLAPPY_DT=1/120` it reproduces the saved 120 Hz list exactly.

## Injection and the sync check

The injector (`injector/`, built into `gameinjector.apk`) runs on the phone, so no ADB traffic crosses the link during a measured window.

- Taps go in with `UiAutomation.injectInputEvent` and land within 1 to 2 ms of the absolute deadline. The game applies a flap on a display frame boundary, though, so at 60 Hz 25 to 40% of taps land one frame away from the rest, at any phase (measured twice). Frame-locked injection cannot fix this.
- The injection call blocks for 55 to 90 ms at 60 Hz, so gaps between taps must be longer than that.
- The sync check takes one screenshot every 2 s (`check_ms` in `game.json`), only in a gap of at least 300 ms between taps. The pipe nearest the screen middle, at `x = 320 + 585 * (2.132 + pipe_shift + 1.505 * i - tau)`, must be green at y = 100 (two of three points). This is how a dead bird or a desync is detected; after a real death the game restarts by tapping.
- `pipe_shift_ms` is 0 at 120 Hz and 55 at 60 Hz, where pipes arrive later than the 120 Hz timeline. Without it the check misfires at 60 Hz.
- If a false alarm leaves a healthy run desynced, it gets no more taps until it ends and the bird dies. That only happens when the check misfires.
- Only one UiAutomation client can run at a time, so nothing else (mobile-mcp, a probe) may drive the phone during a run.
- Three version numbers must agree: `versionName` in `injector/app/build.gradle`, `GamePlayer.VERSION` and `injector.version` in `game.json`. `revalidate.py` and the generated script reinstall the injector when the phone has another version.

## Other display sizes

The code is `scripts/lib/geometry.py`. `for_size(w, h)` gives every pixel value the injector, `states.py` and the planner use. `uv run geometry.py --check` asserts that it equals the original S22 literals at 1080x2340, and `uv run geometry.py 1080x1920` prints another size.

The S22 was measured with `adb shell wm size` (reset afterwards) at 1080x2340, 720x1560 (same aspect) and 1080x1920 (taller phones are narrower), plus `wm density 320`:
- The world scales with the screen height: bird size (0.0445 H), the pipe-0 gap (0.19 H to 0.41 H), pipe speed (0.25 H/s), gravity (2.2 H/s^2) and the text. The bird sits at a fixed fraction of the width (0.296 W). Density changes nothing.
- Pipe 0 spawns about 0.208 H beyond the right edge, so the time from START to pipe 0 passing the bird depends on the aspect ratio: `(W + 0.208 H - 0.296 W) / (0.25 H)`, which gives 2.137 s at 1080x2340, 2.138 s at 720x1560 and 2.432 s at 1080x1920.
- Not measured: the pipe width, the flap velocity directly (assumed to scale with H and calibrated per rate), and the game-over panel's width at other aspects.

Test runs on the S22 under `wm size` (injector, 30 s windows, 3 runs):
- 720x1560 with the S22's lists unchanged: 120 Hz 100 / 100 / 100%, 60 Hz 90.6 / 94.1 / 100%.
- 1080x1920 with lists from the scaled planner and no calibration or correction pass: 120 Hz 98.2 / 89.7 / 90.4%, 60 Hz 100 / 100 / 86.4%.

A same-aspect phone can therefore reuse the lists, and another aspect only needs a replan. These runs emulate other sizes on one phone (same chip, refresh behaviour and tap latency), so they say nothing about other hardware. The scripts that took these measurements were scratch probes and have been deleted; if scaling problems show up on a real second phone, measure again.
