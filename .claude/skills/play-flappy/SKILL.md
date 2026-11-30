---
name: play-flappy
description: Use when the Flappy Bird clone (com.wellington.flappybird, seed 42) has to be played for a fixed time on an Android phone for an energy measurement, to make a standalone adb script or the Java energy test for it, or to re-check that the saved tap lists still work.
argument-hint: "[script | java | revalidate | rebuild]"
---

# Play Flappy for a fixed time

The game does not pause and a tool call takes seconds, so nothing here plays live. A timed tap list per refresh rate (120 and 60 Hz) is replayed by an on-device injector (`gameinjector.apk`, started once with `am instrument`, with no ADB traffic during a run). Every 2 s it screenshots the game to see whether the bird died, and after a real death it restarts the game by tapping. The bar is that the game is played more than 80% of the window. ebserver chooses the window (15, 30 or 60 s) and the refresh rate.

## Rules (from the user)
- Never unlock the phone. If the screen is off or locked, ask. Never run `adb connect` yourself.
- Any phone works, over USB or Wi-Fi (Wi-Fi preferred). The scripts use `ANDROID_SERIAL` (or `DEV`, or `--serial`), else the only device, else the only Wi-Fi one. If none is usable, ask. Say which device ran.
- Never modify the game or read its source (black-box). The seed is set in the game's own UI.
- Never kill the bird on purpose and never restart while it is alive. After a real death, restart by tapping.
- Every Python file is under `scripts/`, and the generated Python script is always written inside `output/` (`output/play-flappy/script/`), never anywhere else.
- Only 120 and 60 Hz are supported. Do not commit unless asked.
- The lists and coordinates are validated on the Samsung S22 (1080x2340) only. On another phone, say the result is unvalidated.

## Setup
Python runs with `uv run` (root `pyproject.toml`; `uv sync`), and `adb`, `ffmpeg` and `ffprobe` must be on the PATH. Run from `output/play-flappy/` (create it with `mkdir -p`; it is git-ignored and `$FLAPPY_OUT` changes it) and set `S=../../.claude/skills/play-flappy/scripts`. Only one UiAutomation client can run at a time, so do not drive the phone with another tool (mobile-mcp) during a run.

Start every action with `uv run $S/cache.py`. It names the phone and says whether its lists exist. If the profile is missing, there are no lists for this phone yet. Tell the user that building them takes hours of phone time, and start `rebuild` only with their agreement. Nothing phone-specific is tracked in git.

## What to do
Calling this skill runs the game energy test workflow in the repo's [CLAUDE.md](../../../CLAUDE.md). Follow it as the orchestrator: check the phone, then spawn `explorer-agent`, `game-player-agent`, `ebserver-test-builder` and `test-verifier-agent` one after another as the cache state requires, and read each one's handoff file before the next. The argument picks the entry point below. The workflow asks you only for a locked or missing phone, a result under the bar after its retry, the start of a long `rebuild` (asked once), or a step that would break a rule. The rules above apply to every agent.

- script: `uv run $S/generate.py script` writes `output/play-flappy/script/play_flappy.py` and `gameinjector.apk`. The `ebserver-test-builder` agent writes them every time it generates the Java test, so a normal run leaves them in `output/`. Run the script on the phone only if the user agrees: `python3 script/play_flappy.py --duration 30 [--hz 60 --set-refresh] [--serial ID]`. It needs only `adb`, installs the injector if it is missing, and prints episodes, deaths, restarts and tap lateness.
- java: the `ebserver-test-builder` agent ([.claude/agents/ebserver-test-builder.md](../../agents/ebserver-test-builder.md)) runs `uv run $S/generate.py java <androidTest dir>` and `uv run $S/generate.py config`, then builds and installs the test, and the `test-verifier-agent` measures it. The details are in [references/tooling.md](references/tooling.md).
- revalidate: check `adb devices` and that the screen is on and unlocked, then run `uv run $S/revalidate.py 120 30 3` and `uv run $S/revalidate.py 60 30 3` (HZ WINDOW_S TRIALS). Add `--ebserver` to run the installed `FlappyTest` the way ebserver does (window 15, 30 or 60). Each trial is screen-recorded and its playing share measured, the refresh settings are restored, and the run goes into `validation.jsonl`. Report per run the share, deaths, restarts, tap lateness, the device, and what you did not re-measure. The workflow's `test-verifier-agent` runs the full matrix with `--ebserver`: each rate at 30 s three times, plus one 15 s and one 60 s run, 10 runs and about 10 minutes.
- rebuild (new phone, seed or rate, or lists that stopped working): follow [references/rebuild.md](references/rebuild.md).

## Files
- [game.json](game.json): the game's package and activity, the injector id and the check interval.
- [injector/](injector/): source of the on-device injector APK.
- [scripts/](scripts/): all the Python. `cache.py`, `generate.py`, `revalidate.py` and `play_flappy_template.py` are the commands, `lib/` holds the shared helpers, and `rebuild/` holds the list-building tools.

## References
- [references/game.md](references/game.md): screens and states, physics and the planner, tap injection, other display sizes.
- [references/tooling.md](references/tooling.md): scripts and environment variables, cache and output layout, the ebserver Java test.
- [references/rebuild.md](references/rebuild.md): building tap lists, and the fast path for a new phone.
- [references/results.md](references/results.md): S22 results, known weaknesses, what is not covered.

## Pitfalls
- A killed run can leave an instrumentation run still tapping. Wait, or `am force-stop` the game package, before the next run.
- 60 Hz lists die at repeating places (tight pipe transitions), and the restart logic absorbs it. Judge a list on 20 or more trials, because tap landing noise is real at 60 Hz.
- On macOS, `sed -i` needs `-i ''`. Use bash for loops, since zsh does not split unquoted variables.
