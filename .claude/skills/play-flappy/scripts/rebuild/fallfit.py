"""Residual of the parabola model against time since a flap, over the long segments of replay runs.

usage (run from the output folder): python fallfit.py HZ V G TAG [TAG...]
Uses <output folder>/<tag>_<k>.json (rows from video.analyze). Flap events are detected from the video (sharp upward jump).
"""
import glob
import json
import os
import sys

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))      # scripts/
from lib import device  # noqa: E402

hz = int(sys.argv[1])
V, G = float(sys.argv[2]), float(sys.argv[3])
thr = 740.0 / hz
bins = {}
segs = []
for tag in sys.argv[4:]:
    for f in sorted(glob.glob(f"{device.run_path(tag)}_*.json")):
        if f.endswith("_results.json"):
            continue
        rows = json.load(open(f))["rows"]
        b = [r for r in rows if r["bird"]]
        pts = np.array([r["t"] for r in b])
        y = np.array([r["bird"][0] * 2.0 for r in b])
        panel = np.array([r["panel"] for r in b])
        end = next((i for i in range(len(b)) if panel[i] > 20000), len(b))
        ev = []
        for i in range(2, min(len(y), end)):
            d1, d0 = y[i] - y[i - 1], y[i - 1] - y[i - 2]
            if d1 < -thr and d0 - d1 > thr and (not ev or pts[i] - pts[ev[-1]] > 0.05):
                ev.append(i)
        for a, i0 in enumerate(ev):
            i1 = ev[a + 1] - 1 if a + 1 < len(ev) else end - 3
            if i1 - i0 < 6 or i0 < 1:
                continue
            m = np.arange(1, i1 - i0 + 2)
            t = pts[i0 - 1 + m] - pts[i0 - 1]
            d = y[i0 - 1 + m] - y[i0 - 1]
            pred = V * t + 0.5 * G * t ** 2
            for tt, rr, dd in zip(t, d - pred, d):
                bins.setdefault(int(tt * 10), []).append(rr)
            segs.append((t, d))
print(f"{hz} Hz, V={V} G={G}: {len(segs)} segments")
print("time since flap (s)   n    mean residual (obs - model, px)   sd")
for k in sorted(bins):
    v = np.array(bins[k])
    if len(v) >= 5:
        print(f"{k / 10:4.1f}-{(k + 1) / 10:4.1f}   {len(v):5d}   {v.mean():8.1f}   {v.std():6.1f}")
# refit V, G on all segments (parabola), then V, G, cap separately for long ones
A = np.vstack([np.c_[t, 0.5 * t ** 2] for t, d in segs])
Y = np.concatenate([d for t, d in segs])
sol = np.linalg.lstsq(A, Y, rcond=None)[0]
print(f"refit on all segments: V={sol[0]:.0f} G={sol[1]:.0f} rms {np.sqrt(np.mean((A @ sol - Y) ** 2)):.1f}")
