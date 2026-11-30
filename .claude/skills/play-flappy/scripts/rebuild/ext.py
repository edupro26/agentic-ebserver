"""Extend the validated tap list pipe by pipe: play the current plan with a hover tail, read the next gap from the video, replan.

usage: uv run ext.py [PIPES_TO_REACH]      (default 42, about 63 s of course; needs ext_plan.json, the plan so far, in the current folder)
Learned gaps are saved to this phone's course_ext.json in the cache.
"""
import io
import json
import os
import subprocess
import sys
import time

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))      # scripts/
import cache  # noqa: E402
from lib import device  # noqa: E402
import plan as P  # noqa: E402
import video  # noqa: E402

TARGET = int(sys.argv[1]) if len(sys.argv) > 1 else 42      # pipes known when we stop (42 pipes ~ 63 s)
MARGIN = 50.0


def run_trial(flaps, name):
    offs = cache.offsets_ms(flaps, P.FLAP_LATENCY)
    for attempt in range(4):
        video.launch_game()
        png = subprocess.run(["adb", "-s", device.DEV, "exec-out", "screencap", "-p"], capture_output=True).stdout
        if np.asarray(Image.open(io.BytesIO(png)).convert("L")).mean() > 40:
            break
        print("black screen after launch, relaunching", flush=True)
        time.sleep(2)
    rec = video.start_recording("/sdcard/fb.mp4", int(flaps[-1] + 6))
    time.sleep(1.5)
    device.adb("logcat", "-c")
    out = device.adb(*device.injector_cmd("replay_taps", offsets_ms=offs))
    rec.wait()
    time.sleep(0.3)
    path = f"{device.OUT}/{name}.mp4"
    video.pull("/sdcard/fb.mp4", path)
    rows = video.analyze(path)
    json.dump({"rows": rows, "flaps": flaps}, open(f"{device.OUT}/{name}.json", "w"))
    return rows, "OK (1 test)" in out


def read_course(rows, ts, over):
    seen = {}
    for r in rows:
        if r["t"] < ts or r["t"] > over - 0.05:
            continue
        tau = r["t"] - ts
        for xl, xr, top, bot in video.merged(r["pipes"]):
            if top is None or xl < 4 or xr > 1076 or xr - xl < 200:
                continue
            i = int(round(((xl + xr) / 2 - (P.BX + P.SPEED * (P.tau_c(0) - tau))) / P.SPACING))
            seen.setdefault(i, []).append((top, bot))
    return {i: (int(round(2 * np.median([a for a, _ in v]) + 14)), int(round(2 * np.median([b for _, b in v]) - 14)))
            for i, v in seen.items() if len(v) >= 15}


def build(prev_plan, n):
    cut = P.tau_c(max(n - 5, 0))
    pre = [f for f in prev_plan if f <= cut]
    extra = P.tau_c(n) - 0.35 - (P.tau_c(n - 1) + (P.PIPE_HALF + P.R + 8.0) / P.SPEED + 0.05)
    return P.plan(n, margin=MARGIN, center_scale=60, sens=0.1, flap_cost=0.1, kmin=10, prefix=pre, extra=extra)


fails = 0
it = 0
while len(P.GAPS) < TARGET and fails < 5:
    n = len(P.GAPS)
    prev = json.load(open("ext_plan.json"))
    fl = build(prev, n)
    if not fl:
        print(f"n={n}: no plan", flush=True)
        break
    name = f"x{n}_{it}"
    it += 1
    rows, ok = run_trial(fl, name)
    try:
        ts, yf, rms = video.start_fit(rows)
    except StopIteration:
        print(f"n={n}: START not seen in the video (ok={ok})", flush=True)
        fails += 1
        continue
    over = video.death_tau(rows, ts)
    if over is None:
        print(f"n={n}: no game over seen", flush=True)
        fails += 1
        continue
    passed = video.pipes_passed(over, n)
    course = read_course(rows, ts, over + ts)
    new = {i: g for i, g in course.items() if i >= n}
    print(f"n={n} plan {len(fl)} flaps: death tau={over:.2f} passed {passed}/{n} new gaps {new}", flush=True)
    if passed < n:
        fails += 1
        continue
    fails = 0
    json.dump(fl, open("ext_plan.json", "w"))
    json.dump(fl, open(f"ext_plan_{n}.json", "w"))
    added = 0
    while len(P.GAPS) in new:
        P.GAPS.append(new[len(P.GAPS)])
        added += 1
    ext = {str(i): list(P.GAPS[i]) for i in range(20, len(P.GAPS))}
    assert P._ext, "no phone: cannot store the course"
    json.dump(ext, open(P._ext, "w"))
    if not added:
        fails += 1
        print("passed but learned no new pipe", flush=True)
print("done: pipes known", len(P.GAPS), "fails", fails, flush=True)
