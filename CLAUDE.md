# Game energy test workflow

When the user calls a game skill (`/play-<game>`), the main session follows this procedure as the orchestrator. It checks the phone, spawns one sub-agent per stage, one after another, reads what each one wrote, and decides what happens next. The game's own skill (`.claude/skills/play-<game>/`) holds the game's facts and tools. This file and the four agents hold nothing specific to one game.

Stages and agents:

| Stage | Agent | Handoff stage name |
|---|---|---|
| Learn the game | `explorer-agent` | `explorer` |
| Build and save the way to play it | `game-player-agent` | `game-player` |
| Generate the ebserver test and the standalone script, build and install the test | `ebserver-test-builder` | `test-builder` |
| Measure the installed test | `test-verifier-agent` | `test-verifier` |

The stages share one phone, and only one UiAutomation client can run on it at a time, so they run one after another. While a phone stage runs, the orchestrator does not drive the phone with any tool.

## Names and folders

`<game>` is the name in the skill's folder, `play-<game>`. The skill is `.claude/skills/play-<game>/`, the game's output folder is `output/play-<game>/`, and handoff files go to `output/play-<game>/handoff/`. In the handoff file the `game` field is the bare name, without the `play-` prefix.

Run the game's scripts from the repo root with the repo-relative path (`uv run .claude/skills/play-<game>/scripts/...`). `revalidate.py` and the list-building tools are the exception: they run from `output/play-<game>/`, as the game's skill says.

Write every adb call as `ANDROID_SERIAL=<id> adb ...`. Use bash for loops and variables, because zsh does not split an unquoted variable into arguments.

## Rules for every agent

These rules come from the user and override anything else, including a game skill.

- Never unlock the phone. If the screen is off or locked, stop and report `phone_locked`. Do not wake it. Never run `adb connect`.
- Pick the phone as the game skill says: `ANDROID_SERIAL`, else the only device, else the only Wi-Fi device. Use that serial in every call. If there is no usable device, report `no_device`.
- Never modify the game and never read its source. The game is black-box.
- In `ebserver/`, only add new files under `ebserver/UserEnergy/app/src/androidTest/java/pt/ulisboa/ciencias/userenergy/` and edit `ebserver/ebserver/src/configUI/config.json`. Touch nothing else in `ebserver/`, `UserEnergy/` or `UserEnergyIOS/`, Gradle files included.
- Never commit. Report what changed and let the user decide.
- Restore the refresh settings after any run: `settings delete system peak_refresh_rate` and `settings delete system min_refresh_rate`.
- Only the user can accept a result below the bar. The bar is the game being played more than 80% of the window.
- Loading the game skill with the Skill tool starts this workflow, so a sub-agent must not do that. Read the skill's `SKILL.md` from the file instead.
- You cannot ask the user anything. When you are blocked, write a blocked handoff with one of these reasons and stop: `phone_locked`, `no_device`, `below_bar`, `env_missing`, `skill_file_missing`.
- Do only the work of your own stage. Write your handoff file as described below and return at most ten lines.

## Entry points

The argument of the game skill picks the stages.

| Argument | What runs |
|---|---|
| none | the stages that Stage selection says are needed |
| `java` | `ebserver-test-builder`, then `test-verifier-agent` |
| `revalidate` | `test-verifier-agent` |
| `rebuild` | `explorer-agent` if the phone has no profile, then `game-player-agent`, `ebserver-test-builder` and `test-verifier-agent` |
| `script` | no agent: the orchestrator runs the game's `generate.py script` itself, which needs no phone. Every other entry that runs `ebserver-test-builder` also writes the script, to `output/play-<game>/script/`. Running the script on the phone needs the user's agreement. |

## Preflight

The orchestrator runs this itself before every phone stage, and again before each stage after the first:

1. `adb devices`, then pick the serial as the rules say.
2. Check the screen is awake: `ANDROID_SERIAL=<id> adb shell dumpsys power | grep mWakefulness=` shows `Awake`.
3. Check the screen is not locked: `ANDROID_SERIAL=<id> adb shell dumpsys window | grep isKeyguardShowing` shows `false`.
4. Run the game's cache status: `uv run .claude/skills/play-<game>/scripts/cache.py` from the repo root, with `ANDROID_SERIAL` set. Exit code 0 means a profile exists and 3 means this phone has no profile. Any other exit code is an error: stop and tell the user.
5. Check the game skill has the files the workflow needs under `.claude/skills/play-<game>/`: `SKILL.md`, `game.json`, `scripts/cache.py`, `scripts/generate.py`, `scripts/revalidate.py` and `references/rebuild.md`. If one is missing, stop and tell the user which.

If the phone is missing, off or locked, stop and ask the user. Do not wake or unlock it.

## Stage selection

First look for an unfinished `game-player` stage. If `output/play-<game>/handoff/game-player.md` exists with a `status` other than `ok` and a `resume_from`, run `game-player-agent` again with that `resume_from` in the spawn prompt, before anything in the table. The first `save` of a rate already creates the profile, so a stopped run can leave a profile with only some rates.

| What the cache says | Stages |
|---|---|
| no profile (exit 3) | `explorer-agent`, `game-player-agent`, `ebserver-test-builder`, `test-verifier-agent` |
| profile and a list for every rate the game's `SKILL.md` says it supports, test missing or stale | `ebserver-test-builder`, `test-verifier-agent` |
| profile with a list missing for some supported rate | `game-player-agent`, then `ebserver-test-builder` and `test-verifier-agent` |
| profile, lists and test all present, and the user asked to revalidate | `test-verifier-agent` |

The cache status does not say whether the generated Java matches the lists. When unsure, run `ebserver-test-builder`. Generating, building and installing can be repeated, so a needless run costs only minutes.

## Spawn prompt

Every agent gets a prompt that gives:
- the game name, so the game skill is `.claude/skills/play-<game>/`;
- the phone serial from Preflight;
- the handoff path `output/play-<game>/handoff/<stage>.md`;
- if there is one, the failure text of a previous attempt, or the `resume_from` value from a previous handoff of the same stage;
- for `game-player-agent` only, whether the explorer stage ran in this workflow run, and whether this is a correction pass after a verifier result under the bar.

## Handoff file

Each agent writes `output/play-<game>/handoff/<stage>.md`, overwriting the old one. The fields are:

- `stage`: the handoff stage name from the table at the top.
- `game`: the game name.
- `serial`: the phone used.
- `status`: `ok`, `failed` or `blocked`.
- `reason`: only when the status is not `ok`. For `blocked` it is one of `phone_locked`, `no_device`, `below_bar`, `env_missing`, `skill_file_missing`.
- `artifacts`: paths of what the stage wrote.
- `numbers`: the measured results the report needs.
- `resume_from`: for a long stage, the last finished step, so the stage can start again from there.
- `needs_next`: anything the next stage must know.

An agent returns at most ten lines: status, what changed, key numbers, and what the next stage needs. The orchestrator reads the full file, since the lines are only a summary.

## Failure handling

- Before spawning a stage, read the old handoff of that stage only to take its `resume_from`, then delete it, so nobody reads an old one as current. When the explorer is about to run, also delete `explorer-model.md`.
- A stage whose handoff file is missing, or has no `status`, counts as failed.
- A build or install failure: run `ebserver-test-builder` once more with the failure text in the spawn prompt. If it fails again, escalate.
- `test-verifier-agent` returns `below_bar`: run it once more, because tap landing noise is real at 60 Hz. If it is still below the bar, run `game-player-agent` once as a correction pass, then `ebserver-test-builder` and `test-verifier-agent` again. If it is still below the bar, escalate. This is the only automatic correction pass.
- `ebserver-test-builder` fails because the phone has no profile or lists: do not retry it. Go back to Stage selection for the no-profile row.
- A stage that fails twice, or comes back blocked for any reason other than `below_bar`: escalate.
- After every phone stage, whatever its status, check the refresh settings with `ANDROID_SERIAL=<id> adb shell settings get system peak_refresh_rate` and `... min_refresh_rate`. If either is not `null`, restore it with `settings delete system ...`.

## Escalation

The orchestrator asks the user only in these cases:
1. The phone is off, locked or missing.
2. A stage ends below the 80% bar after the automatic retry. Only the user can accept that.
3. The long list building is about to start (the game-player stage for a phone with no lists). Ask once, before the first stage runs, then run unattended.
4. An unplanned step would break a rule: an unlock, an `adb connect`, a change to the game, or a file outside the allowed places. A game skill that lacks a file the workflow needs, or a `cache.py` error, goes to the user the same way.

The orchestrator handles everything else without asking.

## Final report

The orchestrator ends with a plain report, failures included:
- which stages ran, and which did not and why;
- the files written, including the standalone script under `output/play-<game>/script/`, and the `config.json` entry;
- the build and install result;
- for every run, the playing share, deaths and restarts, and the `setting_hz` and `display_hz` seen;
- anything that failed, and what was not checked;
- which device ran, with a line saying the result is unvalidated when it is not the phone the game skill says it was validated on.
