"""Replay a saved plan on the phone with the on-device injector, record each trial, and count the pipes passed.

usage (run from output/play-flappy/; FLAPPY_V, FLAPPY_G, FLAPPY_LAT and the like are read from the environment):
  FLAPPY_V=-1457 uv run replay.py HZ PLAN.json NPIPES TRIALS TAG    pin the refresh rate to HZ, run TRIALS trials, restore the rate
  uv run replay.py --summary TAG NPIPES                             summarise the trials already recorded under TAG
Each trial writes TAG_k.mp4 (recording), TAG_k.log (injector log) and TAG_k.json (frame rows, see video.py) to the output folder.
"""
import glob
import json
import os
import re
import sys
import time

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))      # scripts/
import cache  # noqa: E402
from lib import device  # noqa: E402
import plan as P  # noqa: E402
import video  # noqa: E402


def replay(plan_file, n, trials, tag):
    flaps = json.load(open(plan_file))
    offs = cache.offsets_ms(flaps, P.FLAP_LATENCY)
    results = []
    for k in range(trials):
        video.launch_game()
        rec = video.start_recording("/sdcard/fb.mp4", int(flaps[-1] + 6))
        time.sleep(1.5)
        device.adb("logcat", "-c")
        out = device.adb(*device.injector_cmd("replay_taps", offsets_ms=offs))
        rec.wait()
        time.sleep(0.3)
        log = device.adb("logcat", "-d", "-s", "TapProbe")
        late = [int(x) / 1000 for x in re.findall(r"late_us=(-?\d+)", log)]
        name = f"{tag}_{k}"
        open(f"{device.OUT}/{name}.log", "w").write(log)
        path = f"{device.OUT}/{name}.mp4"
        video.pull("/sdcard/fb.mp4", path)
        rows = video.analyze(path)
        json.dump({"rows": rows, "flaps": flaps}, open(f"{device.OUT}/{name}.json", "w"))
        ts, yf, rms = video.start_fit(rows)
        over = video.death_tau(rows, ts)
        passed = video.pipes_passed(over, n)
        results.append(passed)
        print(f"trial {k}: death τ={'-' if over is None else round(over, 2)}  pipes passed {passed}/{n}"
              f"  taps logged {len(late)}/{len(flaps)} max late {max(late) if late else float('nan'):.1f} ms", flush=True)
        if "OK (1 test)" not in out:
            print("instrument output:", out[-300:], flush=True)
    print("success (all pipes):", sum(1 for p in results if p >= n), "/", trials, " mean passed %.1f" % np.mean(results))


def summary(tag, n):
    res = []
    base = device.run_path(tag)
    files = glob.glob(f"{base}_[0-9].json") + glob.glob(f"{base}_[0-9][0-9].json")
    for f in sorted(files, key=lambda s: int(re.findall(r"_(\d+)\.json", s)[0])):
        k = int(re.findall(r"_(\d+)\.json", f)[0])
        rows = json.load(open(f))["rows"]
        ts, yf, rms = video.start_fit(rows)
        over = video.death_tau(rows, ts)
        passed = video.pipes_passed(over, n)
        try:
            late = [int(x) / 1000 for x in re.findall(r"late_us=(-?\d+)", open(f"{base}_{k}.log").read())]
        except FileNotFoundError:
            late = []
        res.append(passed)
        print(f"trial {k}: death τ={over and round(over, 2)} passed {passed}/{n}  taps logged {len(late)}  max late {max(late) if late else float('nan'):.1f} ms")
    print(f"{tag}: success {sum(1 for p in res if p >= n)}/{len(res)} mean passed {np.mean(res):.1f}")


def main():
    if sys.argv[1] == "--summary":
        summary(sys.argv[2], int(sys.argv[3]))
        return
    hz, plan_file, n, trials, tag = int(sys.argv[1]), sys.argv[2], int(sys.argv[3]), int(sys.argv[4]), sys.argv[5]
    try:
        for key in ("peak_refresh_rate", "min_refresh_rate"):
            device.adb("shell", "settings", "put", "system", key, f"{hz}.0")
        time.sleep(1.0)
        replay(plan_file, n, trials, tag)
    finally:
        for key in ("peak_refresh_rate", "min_refresh_rate"):
            device.adb("shell", "settings", "delete", "system", key)
        device.adb("shell", "am", "force-stop", device.PKG)
        print("restored:", device.adb("shell", "settings", "get", "system", "peak_refresh_rate").strip(),
              device.adb("shell", "settings", "get", "system", "min_refresh_rate").strip())


if __name__ == "__main__":
    main()
