"""Start height after a relaunch against the START wait (fixed after am start, or after the start screen was seen).

usage (run from the output folder): python relaunch_run.py HZ TAG WAITS_MS CYCLES
WAITS_MS: comma list; negative = fixed that many ms after "am start", positive = ms after the start screen was seen.
The bird height just before each START flap is read from the video; one line per cycle and mean +- sd per wait.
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
n_taps = len(waits.split(",")) * cycles
try:
    device.adb("shell", "settings", "put", "system", "peak_refresh_rate", f"{hz}.0")
    device.adb("shell", "settings", "put", "system", "min_refresh_rate", f"{hz}.0")
    time.sleep(1.0)
    rec = video.start_recording("/sdcard/rl.mp4", min(180, 8 + n_taps * 7), bitrate=8000000)
    time.sleep(1.5)
    device.adb("logcat", "-c")
    out = device.adb(*device.injector_cmd("relaunch_probe", waits_ms=waits, cycles=cycles))
    time.sleep(1.0)
    device.adb("shell", "pkill", "-INT", "screenrecord")
    rec.wait()
    log = device.adb("logcat", "-d", "-s", "TapProbe")
finally:
    device.adb("shell", "settings", "delete", "system", "peak_refresh_rate")
    device.adb("shell", "settings", "delete", "system", "min_refresh_rate")
    device.adb("shell", "am", "force-stop", device.PKG)
open(f"{device.OUT}/{tag}.log", "w").write(log)
path = f"{device.OUT}/{tag}.mp4"
time.sleep(1.0)
video.pull("/sdcard/rl.mp4", path)
if "FAIL" in log:
    print("probe failed:", re.findall(r"relaunch_probe FAIL.*", log))
taps = re.findall(r"relaunch_probe tap cycle=(\d+) w=(-?\d+) start_screen_seen_after_launch_ms=(-?\d+) tap_after_launch_ms=(\d+)", log)
t, y, ev = video.start_flaps(video.analyze(path), hz, height_between=(900, 1200))
print(f"{hz} Hz: taps logged {len(taps)} (expected {n_taps}), START flaps seen in the video {len(ev)}")
heights = {}
for k, i in enumerate(ev):
    if k >= len(taps):
        break
    w = int(taps[k][1])
    heights.setdefault(w, []).append((float(y[i - 1]), int(taps[k][2]), int(taps[k][3])))
for w in sorted(heights):
    v = np.array([h[0] for h in heights[w]])
    seen = [h[1] for h in heights[w]]
    after = [h[2] for h in heights[w]]
    print(f"  w={w:6d} ms: height {v.mean():7.1f} +- {v.std():4.1f}  min {v.min():.0f} max {v.max():.0f}  (n={len(v)})  heights {np.round(v).astype(int).tolist()}  "
          f"start screen seen after launch {seen}  START after launch {after}")
