"""Flap planner and simulator for the Flappy clone (physics fitted from screen recordings).

usage: [FLAPPY_V=-1480 FLAPPY_DT=...] uv run plan.py NPIPES TAG [MARGIN_PX]
Plans NPIPES pipes of the course, writes TAG_plan.json (flap times in s after the START flap) and prints how it fares in the exact
simulation and with 1, 3 and 8 ms of tap noise. Env: FLAPPY_V, FLAPPY_G, FLAPPY_LAT (physics, per refresh rate), FLAPPY_DT (grid step,
default 1/120 s: the frame period of the rate), FLAPPY_KMIN (fewest grid steps between flaps, default 10), FLAPPY_SIZE (WxH).
"""
import json
import os
import sys

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))      # scripts/
import cache  # noqa: E402
from lib import geometry  # noqa: E402

V, G = -1480.0, 5200.0           # flap velocity, gravity (px/s, px/s^2), fitted on on-device replays
VMAX = 2670.0                    # terminal fall speed (px/s): the game caps the fall, fitted on 60 replays
Y0 = 1054.0                      # bird height at the START flap
FLAP_LATENCY = -0.0132           # later flaps take effect this much earlier than injected, relative to START
BX, R = 320.0, 56.0              # bird centre x, radius
SPEED = 585.0                    # pipe scroll speed
TAU_C0 = 2.132                   # pipe 0 centre passes the bird, seconds after the START flap
SPACING = 881.0                  # pipe spacing in px (to be re-measured)
PIPE_HALF = 138.0                # half width of a pipe cap incl. outline
GROUND = 2018.0
# The constants above are px of the reference 1080x2340 screen. Other displays: the world scales with the screen height, the bird x with the
# width, pipe 0 arrives per geometry.py (the size is the connected phone's, or $FLAPPY_SIZE=WxH). V, G here are the defaults to start from.
_W, _H = geometry.current_size()
_s, _kx = geometry.scales(_W, _H)
_scaled = (_W, _H) != (geometry.REF_W, geometry.REF_H)
if _scaled:
    V, G, VMAX, Y0, R, SPEED, SPACING, PIPE_HALF, GROUND = (x * _s for x in (V, G, VMAX, Y0, R, SPEED, SPACING, PIPE_HALF, GROUND))
    BX *= _kx
    TAU_C0 = geometry.for_size(_W, _H)["pipeFirstS"]
V = float(os.environ.get("FLAPPY_V", V))                       # per refresh rate (see the notes)
G = float(os.environ.get("FLAPPY_G", G))
FLAP_LATENCY = float(os.environ.get("FLAPPY_LAT", FLAP_LATENCY))
CEIL = 60.0 * (_s if _scaled else 1)

# gap (top, bottom) of pipes 0..19 at seed 42: pipe 0 re-measured on the phone, the rest from the old notes (unverified)
GAPS = [(458, 956), (656, 1151), (1204, 1698), (1279, 1773), (506, 1001), (379, 873), (1271, 1773), (1282, 1773),
        (409, 911), (281, 776), (859, 1353), (949, 1443), (532, 1031), (1012, 1503), (364, 858), (1245, 1743),
        (859, 1353), (334, 828), (304, 798), (420, 911)]
if _scaled:
    GAPS = [(int(round(a * _s)), int(round(b * _s))) for a, b in GAPS]

try:                                                              # the learned course is stored per phone, in the cache
    _ext = os.path.join(cache.device_dir(), "course_ext.json")
except (SystemExit, OSError):
    _ext = None
    print("plan.py: no phone and no FLAPPY_DEVICE: pipes beyond the built-in 20 are not loaded", file=sys.stderr)
if _ext and os.path.exists(_ext):
    _d = json.load(open(_ext))
    for _i in sorted(int(k) for k in _d):
        if _i == len(GAPS):
            GAPS.append(tuple(_d[str(_i)]))


def disp(s):
    """Height change s seconds after a flap: parabola until the fall speed reaches VMAX, then constant speed."""
    s = np.asarray(s, dtype=float)
    tc = (VMAX - V) / G
    return np.where(s <= tc, V * s + 0.5 * G * s * s, V * tc + 0.5 * G * tc * tc + VMAX * (s - tc))


def tau_c(i):
    return TAU_C0 + i * SPACING / SPEED


def bounds(npipes, dt, margin, n_steps, gaps=None):
    """Per time step: allowed bird-centre interval [lo, hi] and the gap centre to steer toward."""
    gaps = gaps or GAPS
    tau = np.arange(n_steps) * dt
    lo = np.full(n_steps, CEIL)
    hi = np.full(n_steps, GROUND - R - 20.0)
    cen = np.full(n_steps, 1000.0)
    reach = (PIPE_HALF + R + 8.0) / SPEED
    for i in range(npipes):
        top, bot = gaps[i]
        near = np.abs(tau - tau_c(i)) < reach
        lo[near] = np.maximum(lo[near], top + R + margin)
        hi[near] = np.minimum(hi[near], bot - R - margin)
    for i in reversed(range(npipes)):
        top, bot = gaps[i]
        cen[tau < tau_c(i) + reach] = (top + bot) / 2
    return lo, hi, cen


def plan(npipes, y0=Y0, margin=30.0, dt=1 / 120, ybin=6.0, kmin=4, kmax=130, flap_cost=0.3, gaps=None,
         center_scale=200.0, sens=0.0, bias=None, prefix=None, extra=0.0):
    end = tau_c(npipes - 1) + (PIPE_HALF + R + 8.0) / SPEED + 0.05 + extra
    n_end = int(end / dt)
    n_steps = n_end + kmax + 2
    lo, hi, cen = bounds(npipes, dt, margin, n_steps, gaps)
    if bias is not None:                       # observed height minus model height: shift the windows into model coordinates
        b = bias(np.arange(n_steps) * dt)
        lo, hi, cen = lo - b, hi - b, cen - b
    ymin, ymax = CEIL, GROUND - R - 20.0
    yb = np.arange(ymin, ymax + ybin, ybin)
    nb = len(yb)
    tj = np.arange(1, kmax + 1) * dt
    rise = disp(tj)
    f = np.zeros((n_steps, nb), np.float32)
    ak = np.zeros((n_end + 1, nb), np.int16)
    INF = np.float32(1e9)
    for n in range(n_end, -1, -1):
        Y = yb[:, None] + rise[None, :]
        sl = slice(n + 1, n + kmax + 1)
        ok = np.minimum.accumulate((Y >= lo[sl]) & (Y <= hi[sl]), axis=1)
        pen = np.cumsum(dt * ((Y - cen[sl]) / center_scale) ** 2, axis=1)
        nxt = np.clip(np.rint((Y - ymin) / ybin).astype(int), 0, nb - 1)
        fn = f[n + 1 + np.arange(kmax)[None, :], nxt]            # f at step n+k (k=1..kmax)
        vb = np.minimum(V + G * tj, VMAX) / abs(V)                               # velocity just before the next flap
        tot = np.where(ok, pen + flap_cost + sens * vb[None, :] ** 2 + fn, INF)
        tot[:, :kmin - 1] = INF
        k = np.argmin(tot, axis=1)
        best = tot[np.arange(nb), k]
        valid_state = (yb >= lo[n]) & (yb <= hi[n])
        f[n] = np.where(valid_state, best, INF)
        ak[n] = k + 1
    # forward pass with exact physics from the nominal start height
    flaps, n, y = [0.0], 0, y0
    if prefix:                                  # keep the validated flaps, continue from the state after the last of them
        flaps = list(prefix)
        for a, b2 in zip(flaps, flaps[1:]):
            y += float(disp(b2 - a))
        n = int(round(flaps[-1] / dt))
    while n < n_end:
        b = int(np.clip(round((y - ymin) / ybin), 0, nb - 1))
        if f[n, b] >= 1e8:
            near = [c for c in (b - 1, b + 1, b - 2, b + 2) if 0 <= c < nb and f[n, c] < 1e8]
            if not near:
                return None
            b = min(near, key=lambda c: abs(yb[c] - y))
        k = int(ak[n, b])
        t = k * dt
        y = y + float(disp(t))
        n += k
        if n < n_end:
            flaps.append(n * dt)
    return flaps


def simulate(flaps, y0, npipes, gaps=None, h=0.001):
    """Replay flap times (seconds after START) with exact physics; returns pipes passed or None if all passed."""
    gaps = gaps or GAPS
    flaps = sorted(flaps)
    t, j = 0.0, 1
    tf, yf = 0.0, y0                         # last flap time and height; between flaps y is an exact parabola
    end = tau_c(npipes - 1) + 0.6
    while t < end:
        t += h
        while j < len(flaps) and flaps[j] <= t:
            s = flaps[j] - tf
            yf, tf = yf + float(disp(s)), flaps[j]
            j += 1
        s = t - tf
        y = yf + float(disp(s))
        if y + R > GROUND or y < 0:
            return int(max(0, (t - TAU_C0 + 0.3) // (SPACING / SPEED) + 1)) if t > TAU_C0 else 0
        for i in range(npipes):
            cx = BX + SPEED * (tau_c(i) - t)           # pipe centre x at time t
            dx = abs(cx - BX)
            if dx > PIPE_HALF + R:
                continue
            top, bot = gaps[i]
            if y - R < top or y + R > bot:
                return i
    return npipes


def monte_carlo(flaps, npipes, sigma, trials=300, y0_range=(1027.0, 1082.0), seed=1):
    rng = np.random.default_rng(seed)
    ok = 0
    passed = []
    for _ in range(trials):
        noisy = [flaps[0]] + [t + rng.normal(0, sigma) for t in flaps[1:]]
        p = simulate(noisy, rng.uniform(*y0_range), npipes)
        passed.append(p)
        ok += p >= npipes
    return ok / trials, float(np.mean(passed))


if __name__ == "__main__":
    n, tag = int(sys.argv[1]), sys.argv[2]
    margin = float(sys.argv[3]) if len(sys.argv) > 3 else 40.0
    kmin = int(os.environ.get("FLAPPY_KMIN", 10))
    dt = float(os.environ.get("FLAPPY_DT", 1 / 120))     # grid step: the display frame period of the refresh rate
    fl = plan(n, margin=margin, dt=dt, center_scale=60, sens=0.1, flap_cost=0.1, kmin=kmin)
    if not fl:
        sys.exit("no plan")
    json.dump(fl, open(f"{tag}_plan.json", "w"))
    print(n, "pipes:", len(fl), "flaps; exact sim:", simulate(fl, Y0, n), "; MC at 1 ms / 3 ms / 8 ms:",
          [round(monte_carlo(fl, n, sg, trials=100, y0_range=(Y0 - 8, Y0 + 8))[0], 2) for sg in (0.001, 0.003, 0.008)])
