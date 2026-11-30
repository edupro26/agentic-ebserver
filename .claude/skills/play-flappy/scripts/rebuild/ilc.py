"""Observed-versus-model height offset from a set of on-device replays, and a corrected replan.

usage: [FLAPPY_V=... FLAPPY_ILC_GAIN=1.0] uv run ilc.py TAGS PLAN.json NPIPES OUT [MARGIN_PX]
TAGS: one replay tag or several separated by commas (runs of the same list are pooled; at least 2 trials in all).
Prints the offset, writes OUT_bias.json and plans again with the offset applied into OUT_plan.json.
"""
import glob
import json
import os
import sys

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))      # scripts/
from lib import device  # noqa: E402
import plan as P  # noqa: E402
import video  # noqa: E402


def model_path(flaps, tau):
    fl = np.array(flaps)
    idx = np.searchsorted(fl, tau, side="right") - 1
    y = np.empty(len(fl))
    y[0] = P.Y0
    for i in range(1, len(fl)):
        d = fl[i] - fl[i - 1]
        y[i] = y[i - 1] + float(P.disp(d))
    s = tau - fl[idx]
    return y[idx] + P.disp(s)


def offset(tag, plan_file, smooth=0.15, tmax=None):
    """e(tau) = mean observed centroid height of the surviving trials minus the model height, smoothed."""
    flaps = json.load(open(plan_file))
    files = []
    for t in tag.split(","):                       # several tags (runs of the same list) are pooled
        files += sorted(glob.glob(f"{device.run_path(t)}_[0-9].json") + glob.glob(f"{device.run_path(t)}_[0-9][0-9].json"))
    tau = np.arange(0.0, tmax or (flaps[-1] + 0.3), 0.01)
    obs = []
    for f in files:
        rows = json.load(open(f))["rows"]
        ts, yf, rms = video.start_fit(rows)
        over = video.death_tau(rows, ts)
        over = 1e9 if over is None else over
        b = np.array([(r["t"] - ts, r["bird"][0] * 2.0) for r in rows if r["bird"] and 0 <= r["t"] - ts < over - 0.08])
        if len(b) < 10:
            continue
        y = np.full(len(tau), np.nan)
        m = tau <= b[-1, 0]
        y[m] = np.interp(tau[m], b[:, 0], b[:, 1])
        obs.append(y)
    A = np.array(obs)
    cnt = (~np.isnan(A)).sum(0)
    mean = np.nanmean(np.where(cnt[None, :] >= 2, A, np.nan), axis=0)
    e = mean - model_path(flaps, tau)
    # fill gaps by holding the last valid value, then smooth
    valid = ~np.isnan(e)
    if not valid.all():
        last = np.nonzero(valid)[0][-1]
        e[last + 1:] = e[last]
        e[np.isnan(e)] = 0.0
    k = int(smooth / 0.01)
    ker = np.ones(2 * k + 1) / (2 * k + 1)
    es = np.convolve(np.pad(e, k, mode="edge"), ker, mode="valid")
    return tau, es, len(obs)


def make_bias(tau, e):
    return lambda t: np.interp(t, tau, e)


if __name__ == "__main__":
    tag, plan_file, n, out = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4]
    margin = float(sys.argv[5]) if len(sys.argv) > 5 else 40.0
    tau, e, cnt = offset(tag, plan_file)
    e = e * float(os.environ.get("FLAPPY_ILC_GAIN", 1.0))      # damping of the correction
    print(f"offset from {cnt} trials: min {e.min():.0f} max {e.max():.0f} px;  at pipe centres:",
          {i: round(float(np.interp(P.tau_c(i), tau, e))) for i in range(0, n, 2)})
    json.dump({"tau": tau.tolist(), "e": e.tolist()}, open(f"{out}_bias.json", "w"))
    fl = P.plan(n, margin=margin, dt=float(os.environ.get("FLAPPY_DT", 1 / 120)), center_scale=60, sens=0.1, flap_cost=0.1,
                kmin=int(os.environ.get("FLAPPY_KMIN", 10)), bias=make_bias(tau, e))
    if not fl:
        sys.exit("no plan")
    json.dump(fl, open(f"{out}_plan.json", "w"))
    print(n, "pipes:", len(fl), "flaps planned with the offset applied")
