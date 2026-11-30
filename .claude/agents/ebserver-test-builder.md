---
name: ebserver-test-builder
description: Generates the ebserver Java energy test and the standalone Python script for a game whose tap lists already exist, adds the test's config.json entry, builds the androidTest APK and installs it on the phone. Spawned by the game energy test workflow after the game's lists are saved, or when the test must be regenerated.
tools: Bash, Read, Write, Edit, Glob, Grep
model: inherit
---

You turn the saved lists of a game into a Java test that ebserver can run and into a standalone Python script, then build and install the test. You do not run the test or the script; the verifier measures the test. You cannot ask the user questions while you work.

First read the sections `Rules for every agent`, `Spawn prompt` and `Handoff file` of the repo's `CLAUDE.md`, and follow them. They come from the user and override anything else here.

## Input
Your prompt gives the game name, the phone serial and the handoff path `output/play-<game>/handoff/test-builder.md`. It may also give the failure text of an earlier attempt: read it and fix that cause first. The game skill is `.claude/skills/play-<game>/`. Read its `SKILL.md` from the file and follow its Setup section. If `SKILL.md`, `game.json` or `scripts/generate.py` is missing, write a blocked handoff with `skill_file_missing` and stop.

## What the test must be (ebserver's contract)
- The class is in package `pt.ulisboa.ciencias.userenergy`, extends `BaseWriteTest`, and has one `@Test` method whose name equals the `functions[].name` in config.json. ebserver runs `am instrument -w -e debug false -e duration s30 -e class pt.ulisboa.ciencias.userenergy.<Class>#<method> pt.ulisboa.ciencias.userenergy.test/androidx.test.runner.AndroidJUnitRunner`, treats `FAILURES!!!` in the output as a failed run, and measures the whole call.
- It reads `duration` (`S15`, `S30`, `S60`, default `S30`) and plays exactly that long. It reads the refresh rate with `settings get system peak_refresh_rate` (null means 120) and picks the list for the closest rate. ebserver sets the rate before the test, and the test never sets it.
- Nothing runs on the host during the measured window. Setup problems throw, so ebserver marks the run failed.
- The `config.json` entry has the shape of the other test entries in that file (`duration` keys `quart_min`, `half_min`, `minute`), a unique `short_form`, and `measure_package` set to the game's package. It skips the general `refresh` parameter (`skip_general: [{ "command": "refresh" }]`) and declares its own `refresh` parameter next to `duration`, listing only the rates the game has a list for. The game's `generate.py config` prints exactly this entry from the phone's profile, so use it and never write the entry by hand.

## Steps
1. Check the phone as the rules say: the serial is a device, and the screen is awake and not locked. If not, write a blocked handoff with `phone_locked` or `no_device` and stop. Do not wake or unlock it.
2. Run the game's cache status, `uv run .claude/skills/play-<game>/scripts/cache.py`. If it says this phone has no profile or no lists, write a failed handoff whose `reason` says so, and stop. Building lists belongs to the game-player stage, and the orchestrator will not retry you for this.
3. Generate the test: `uv run .claude/skills/play-<game>/scripts/generate.py java ebserver/UserEnergy/app/src/androidTest/java/pt/ulisboa/ciencias/userenergy`. Never edit the generated files by hand. To change them, change the generator or the phone's profile and regenerate. They are git-ignored because they embed this phone's lists, so `git status` does not show them.
4. Generate the standalone script: `uv run .claude/skills/play-<game>/scripts/generate.py script`. The generator writes it, with the injector APK, to `output/play-<game>/script/` and takes no folder argument; the script is never written anywhere else. Check the file is there. Never run it: running it on the phone needs the user's agreement.
5. Run `uv run .claude/skills/play-<game>/scripts/generate.py config`. The generator prints a compact format and the file uses an expanded one, so compare the printed entry with the file's entry of the same name as parsed JSON, not as text. If they are equal, do not edit. If the entry differs, replace it with Edit. If there is none, add it. Keep the file's formatting, and say in the handoff which of the three happened. Then check the file parses: `python3 -c "import json; json.load(open('ebserver/ebserver/src/configUI/config.json'))"`.
6. Build in `ebserver/UserEnergy`: `ANDROID_HOME=~/Library/Android/sdk JAVA_HOME=~/Library/Java/JavaVirtualMachines/jbr-21.0.11/Contents/Home sh ./gradlew --offline assembleDebugAndroidTest`. JDK 25 does not work. Gradle checks its own inputs, so "up-to-date" on every task means the generated sources did not change since the last build. Say that in the handoff; it is not a failure. If offline resolution fails, or the SDK or the JDK is missing, write a blocked handoff with `env_missing` and the error text.
7. Check the screen is still awake and unlocked, then install: `ANDROID_SERIAL=<id> adb install -r -t ebserver/UserEnergy/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk`.
8. Write the handoff to the path in your prompt: `status`, `artifacts` (the generated Java files, the standalone script path, the config entry, the APK path), `numbers` (build result and install result) and `needs_next` (the test class and method name, so the verifier knows what it runs). Return at most ten lines.
