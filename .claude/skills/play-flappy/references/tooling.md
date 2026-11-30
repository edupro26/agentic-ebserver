# Scripts, stored data and the ebserver test

## The scripts

Every Python file of the skill is under `scripts/`. Run them with `uv run`; the commands below assume `S=../../.claude/skills/play-flappy/scripts` from `output/play-flappy/`.

| File | What it does |
|---|---|
| `cache.py` | With no argument, prints the status of what is generated for this phone (exit 3 when it has no profile). `build` builds the injector APK and `save HZ PLAN.json --v V ...` saves a validated list. The other scripts also import it for `load_config()`, `offsets_ms()`, `ensure_apk()` and `ensure_injector_installed()`. |
| `generate.py` | `script` writes the standalone `play_flappy.py` and the APK into `output/play-flappy/script/`. `java DIR [Class]` writes the ebserver Java test and `config [Class]` prints its `config.json` entry. All three read the same `load_config()`, so they play the same offsets. |
| `revalidate.py` | `HZ WINDOW_S TRIALS [TAG] [--ebserver] [--keep]` replays the list (or ebserver's own test) on the phone, records the screen and prints the playing share per trial. It exits 0 when every trial is above 80%. |
| `play_flappy_template.py` | The template that `generate.py script` fills in. It has its own device pick and its own adb helper on purpose, because the generated script runs without the skill. |
| `lib/device.py` | The phone: which one (`pick_serial`), `adb`, the display size, the output folder, and the `am instrument` commands for the injector and for ebserver's test. `DEV`, `W`, `H`, `START_XY` and `OUT` resolve on first use, so importing the module needs no phone. |
| `lib/geometry.py` | Every pixel value as a function of the display size (see [game.md](game.md)). |
| `lib/states.py` | The game state per frame of a recording (panel, start, play, other) and the playing share. |
| `rebuild/` | Tools for building lists on a new phone (see [rebuild.md](rebuild.md)): `plan.py` (planner), `video.py` (recording and frame analysis), `replay.py`, `ilc.py`, `ext.py`, `fallfit.py`, `relaunch_run.py`, and `tap_restart_run.py`. |

The commands in `scripts/` import `lib/` with `from lib import device`. The `rebuild/` tools add `scripts/` to the path and import `cache`, `lib/` and each other (`video` and `replay` use `plan`).

### Environment variables
- Phone: `ANDROID_SERIAL` or `DEV` picks the device. No script runs `adb connect`.
- Folders: `FLAPPY_OUT` is the output folder (default `<repo>/output/play-flappy`) and `FLAPPY_CACHE` the cache (default `<repo>/.cache/play-flappy`). `FLAPPY_DEVICE` (`<model>-<WxH>`) lets you read the cache or plan without a phone, and `FLAPPY_SIZE` (WxH) sets the planner's display size.
- Planner and calibration tools: `FLAPPY_V`, `FLAPPY_G`, `FLAPPY_LAT`, `FLAPPY_DT`, `FLAPPY_KMIN`, `FLAPPY_ILC_GAIN`, `DISMISS_MS`.
- Injector build: `JAVA_HOME` (JDK 17 to 21), `ANDROID_HOME` or `ANDROID_SDK_ROOT`.

## Where things are kept

Git tracks nothing phone-specific. The tracked `game.json` holds the game's package and activity, the injector's package and version, and the check interval.

### `.cache/play-flappy/` (git-ignored; `$FLAPPY_CACHE` moves it)
```
gameinjector.apk              built from injector/ on demand (`cache.py build`), not phone specific
<model>-<WxH>/                one folder per phone, e.g. SM-S901B-1080x2340
  profile.json                see below
  lists/<name>.json           tap lists: flap times in seconds after the START flap
  course_ext.json             pipe gaps learned beyond the built-in 20: {"20": [top, bottom], ...}
  validation.jsonl            one line per revalidate run: date, hz, window_s, mode, serial, shares
```
`profile.json` has `device`, `size` [W, H], `seed`, `tap` {x, y}, `flap_latency_s` (default -0.0132), `start_wait_ms` (default 2500), and `rates`, which holds `{list, v, pipe_shift_ms, note}` per Hz. `cache.py save` creates and updates it, and `cache.py` with no argument prints a summary.

### `output/play-flappy/` (git-ignored; `$FLAPPY_OUT` moves it)
This folder holds everything a run produces, plus the generated Python script:
- `script/play_flappy.py` and `script/gameinjector.apk`, written by `generate.py script`. The generated Python script always goes here.
- Run files of `revalidate.py` and the rebuild tools. A passing `revalidate` trial leaves only its line in `validation.jsonl`; a failing one (or `--keep`) keeps `<tag>_<k>.mp4` and `.log`.

### Generated Java (git-ignored, untracked)
`generate.py java` writes `FlappyTest.java` and `GamePlayer.java` to `ebserver/UserEnergy/app/src/androidTest/java/pt/ulisboa/ciencias/userenergy/`. They embed this phone's lists, so regenerate them instead of editing by hand.

## The ebserver energy test

The `java` action turns this phone's lists into a test that ebserver can run. The `ebserver-test-builder` agent ([.claude/agents/ebserver-test-builder.md](../../../agents/ebserver-test-builder.md)) generates, builds and installs it and holds the rules, and the `test-verifier-agent` measures it. The shared procedure is the game energy test workflow in the repo's [CLAUDE.md](../../../../CLAUDE.md).

- `generate.py java DIR` writes `FlappyTest.java` (extends `BaseWriteTest`, one `@Test` named `play_game`) and `GamePlayer.java` (the injector's play loop with only the package line changed) into the androidTest package folder. Both embed the phone's lists and the display size they were made for, and the test fails at start if the display differs.
- `generate.py config` prints the `config.json` entry: class `FlappyTest`, short form `FLAPPY`, `measure_package` set to the game, `skip_general: refresh`, a `duration` parameter (`quart_min`, `half_min` and `minute` for s15, s30 and s60) and its own `refresh` parameter with exactly the rates this phone has a list for. Paste it into `ebserver/ebserver/src/configUI/config.json`, the only file in `ebserver/` you may edit besides new tests.
- ebserver runs `am instrument -w -e debug false -e duration s30 -e class pt.ulisboa.ciencias.userenergy.FlappyTest#play_game ...`, measures the whole call, and marks the run failed when `FAILURES!!!` appears in the output. The test reads `duration` (default S30) and the refresh rate (`settings get system peak_refresh_rate`, where null means 120), picks the list of the closest rate and never sets the rate itself.
- Build in `ebserver/UserEnergy` with `ANDROID_HOME=~/Library/Android/sdk JAVA_HOME=<JDK 21> sh ./gradlew --offline assembleDebugAndroidTest` (JDK 25 does not work), then `adb install -r -t` the androidTest APK.
- `revalidate.py HZ WINDOW_S TRIALS --ebserver` (window 15, 30 or 60) runs the installed test the way ebserver does and prints its `FlappyTest duration_ms=... setting_hz=... display_hz=... list_hz=...` line. Results are in [results.md](results.md).
