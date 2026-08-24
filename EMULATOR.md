# Running ebserver on an emulator

Use the emulator to validate **orchestration** (queue, parameters, charging, file layout).
Do **not** use it for energy numbers — see [Limits](#limits).

## 1. SDK

Needs `cmdline-tools` + an API 34 image; only `platforms/` ships by default.
`sdkmanager` lives inside cmdline-tools, so unzip that first (Android Studio's SDK Manager
works too): [commandlinetools](https://developer.android.com/studio#command-tools) →
`$ANDROID_HOME/cmdline-tools/latest/`.

```bash
sdkmanager "system-images;android-34;google_apis;x86_64"
avdmanager create avd -n ebserver_pixel6_api34 \
  -k "system-images;android-34;google_apis;x86_64" -d pixel_6
emulator -avd ebserver_pixel6_api34 &
adb devices          # emulator-5554  device
```

Google **APIs**, not Google Play. Unplug USB devices — emulator targets win over USB.

## 2. JDK 17

Gradle 8.7 / AGP 8.3.0 reject JDK 24. Point `JAVA_HOME` at a 17 or 21 JDK:

```bash
export JAVA_HOME=/path/to/jdk-17
export ANDROID_HOME=$HOME/AppData/Local/Android/Sdk   # AGP needs this if local.properties is absent
```

## 3. Config

`src/configUI/config.json` — class and method names are **case-sensitive** and must match
the Java source exactly. Keep `airplane` off; the toggle can drop adb.

```json
"tests": [
    { "class_name": "Util", "short_form": "PASS",
      "functions": [{ "name": "setupGeneralParameters" }] }
]
```

Social-app tests need Play Store installs and logins, so they won't run here.
`ChangeTextBehaviorTest` is broken regardless of platform: it launches `MainActivity`
but asserts on `show_text_view`, which lives in `ShowTextActivity`.

Optional per test: `"measure_package": "com.google.android.youtube"` to aim `meminfo` at a
third-party app instead of the instrumentation process.

## 4. Run

```bash
cd ebserver && npm install
rm -f experiments_queue.json      # a stale queue is reused silently
node src/ebserver.js -ui -i --no-meross
```

Exit **0** = all runs valid. Exit **1** = at least one run was invalid; each is listed in the
summary and marked with a `FAILED-<run>.txt` beside its output. Exclude those from analysis.

## 5. Verify

Charging is faked via `dumpsys battery unplug`. The marker, not file size, is the check:

```bash
adb -s emulator-5554 shell dumpsys battery | grep "UPDATES STOPPED"
```

Present mid-run = unplugged correctly. Absent after the run = cleanup restored charging.
Ctrl+C restores it too.

Expected output per run: `batterystats-N.txt`, `meminfo-N.txt`, `procstats-N.txt`,
`batterymanager-N.csv`.

## Limits

The AVD produces no usable energy data:

- `Discharge: 0 mAh` always — the emulated battery never drains, plugged or not.
- `batterymanager-N.csv` reads a constant 900000 µA / 5000000 µV (4.5 mW). It looks like
  real data and is not.
- Perfetto power rails are unsupported (no Tensor SoC); it degrades silently.

Empty `batterystats` is **not** a valid failure signal — it is ~60 KB either way.
