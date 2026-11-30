# Building lists and moving to a new phone

## Rebuilding the lists

You need this when `cache.py` says the phone has no lists, when `revalidate` fails, or when the setup changes (new seed, rate or phone). It takes hours of phone time, so start only with the user's agreement. The rules in `SKILL.md` apply.

Run everything from `output/play-flappy/` with `S=../../.claude/skills/play-flappy/scripts` and `R=$S/rebuild`.

1. Explore the screens, the seed dialog and the tap coordinates (see [game.md](game.md)). This is the only step done by hand or with a phone-driving tool such as mobile-mcp. Do it before any instrumentation run, because only one UiAutomation client can run at a time, and set the seed through the game's UI.
2. Build the injector with `uv run $S/cache.py build`. It builds `gameinjector.apk` from `injector/` into the cache (JDK 17 to 21 and the Android SDK; it needs network the first time, and deleting the cached APK forces a rebuild). After a change to the injector, bump `versionName` in `injector/app/build.gradle`, `GamePlayer.VERSION` and `injector.version` in `game.json` together.
3. Learn the course with `uv run $R/ext.py N`. It plays the current plan with a hover tail, reads the next pipe gap from the video, replans, and extends the phone's `course_ext.json`. Pipes 0 to 29 are known for seed 42.
4. Calibrate each rate. Pin the rate (`settings put system peak_refresh_rate HZ.0`, and the same for `min_`), then measure the flap velocity `V` (`fallfit.py HZ V G TAG...` on replay runs), the start height against the START wait (`relaunch_run.py HZ TAG WAITS_MS CYCLES` and `tap_restart_run.py`), the flap latency (`FLAPPY_LAT`) and `pipe_shift_ms`, the value that stops the sync check misfiring.
5. Plan with `FLAPPY_V=<V> uv run $R/plan.py 20 tag 50`, which writes `tag_plan.json` (pipes, tag, margin).
6. Replay with `FLAPPY_V=<V> uv run $R/replay.py HZ tag_plan.json 20 20 tag`. Use 20 trials: with 10, the same list gave 5 of 10 and then 1 of 10. `uv run $R/replay.py --summary tag 20` summarises, and the tool restores the refresh settings when it finishes.
7. Correct once with `FLAPPY_V=<V> uv run $R/ilc.py tag tag_plan.json 20 newtag 50`. Small samples do not support more iterations. If the list keeps dying at the same pipes, change how the planner handles transitions.
8. Save with `uv run $S/cache.py save HZ tag_plan.json --v <V> --pipe-shift-ms <MS> [--seed N --tap X Y --flap-latency S --start-wait-ms MS]`. It stores the list and the rate's settings, and the first call creates the profile. Then run `uv run $S/generate.py script`, run the generated script once, and hand over to the workflow's `ebserver-test-builder` stage for the Java test.
9. Validate with `uv run $S/revalidate.py HZ WINDOW_S TRIALS` at 15, 30 and 60 s on each rate. Every run must be above 80%. It reads the cache, so save first (step 8).

The tools write their files to the output folder. `plan.py` and `ilc.py` write `tag_plan.json` and `out_plan.json` into the current folder.

## A new phone

Pixel values, the planner's constants and the pipe timing come from the display size (`scripts/lib/geometry.py`, see [game.md](game.md)), so try the S22's numbers scaled before calibrating anything.

1. Connect the phone over USB or Wi-Fi and wake and unlock it yourself. `uv run $S/cache.py` should report no profile.
2. For each rate, run `plan.py`. It scales itself to the connected phone, or you can set `FLAPPY_SIZE=WxH`. Set `FLAPPY_V` to the S22's `v` times the height ratio (H / 2340) and scale the margin the same way.
3. Save the list with `cache.py save`, using the S22's `pipe_shift_ms`, then run `revalidate.py`.
4. A phone with the same aspect ratio can reuse the S22's list as it is. Only when a run falls under 80% do you need the calibration in steps 4 to 7 above.

Tap latency, refresh behaviour, notch or navigation bar, and chip speed are untested on other hardware. A new profile starts with the S22's defaults (flap latency -13.2 ms, START wait 2500 ms), so always say that a result on another phone is unvalidated.
