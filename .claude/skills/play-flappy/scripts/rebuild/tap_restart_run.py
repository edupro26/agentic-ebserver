"""Tap-restart probe: bird height at START after an in-game reset, against the wait after the start screen is back.

usage (run from the output folder): python tap_restart_run.py HZ TAG WAITS_MS CYCLES
Relaunches the game once, waits 2.5 s, then the probe taps START, lets the bird die, polls for the start screen, waits w ms and
taps START again, for each w in WAITS_MS (CYCLES times each). The bird height just before each START flap is read from the
video (first START is after a relaunch + 2.5 s wait, the reference start height).
"""
import os
import re
import sys
import time

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))      # scripts/
from lib import device  # noqa: E402
import video  # noqa: E402

hz = int(sys.argv[1])
tag = sys.argv[2]
waits = sys.argv[3]
cycles = int(sys.argv[4])
n_taps = len(waits.split(",")) * cycles + 1
try:
    if hz != 120:
        device.adb("shell", "settings", "put", "system", "peak_refresh_rate", f"{hz}.0")
        device.adb("shell", "settings", "put", "system", "min_refresh_rate", f"{hz}.0")
        time.sleep(1.0)
    video.launch_game()
    rec = video.start_recording("/sdcard/tr.mp4", 6 + n_taps * 5, bitrate=8000000)
    time.sleep(1.5)
    device.adb("logcat", "-c")
    out = device.adb(*device.injector_cmd("tap_restart_probe", waits_ms=waits, cycles=cycles, dismiss_ms=os.environ.get("DISMISS_MS", "300")))
    time.sleep(2.5)
    device.adb("shell", "am", "force-stop", "com.android.shell")      # no-op safety; recording ends by its time limit
    rec.wait()
    log = device.adb("logcat", "-d", "-s", "TapProbe")
finally:
    device.adb("shell", "settings", "delete", "system", "peak_refresh_rate")
    device.adb("shell", "settings", "delete", "system", "min_refresh_rate")
    device.adb("shell", "am", "force-stop", device.PKG)
open(f"{device.OUT}/{tag}.log", "w").write(log)
path = f"{device.OUT}/{tag}.mp4"
video.pull("/sdcard/tr.mp4", path)
if "FAIL" in log:
    print("probe failed:", re.findall(r"restart_probe FAIL.*", log))
taps = re.findall(r"restart_probe tap cycle=(-?\d+) w=(\d+)", log)
t, y, ev = video.start_flaps(video.analyze(path), hz)
print(f"{hz} Hz: taps logged {len(taps)} (expected {n_taps}), START flaps seen in the video {len(ev)}")
print("cycle  w_ms  height before START (px)   (first = after a relaunch + 2.5 s wait)")
heights = {}
for k, i in enumerate(ev):
    w = int(taps[k][1]) if k < len(taps) else -1
    h = float(y[i - 1])                                      # height just before the flap: the frame before the sharp step
    heights.setdefault(w, []).append(h)
    print(f"{k:4d}  {w:5d}  {h:7.0f}")
print("per wait: mean +- sd of the height")
for w in sorted(heights):
    v = np.array(heights[w])
    print(f"  w={w:5d} ms: {v.mean():7.1f} +- {v.std():4.1f}  (n={len(v)})")
