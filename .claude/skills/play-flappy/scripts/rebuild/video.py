"""Recording a run and reading the video: per-frame bird, pipes and game-over panel, and the numbers the rebuild tools take from them.

  recording   start_recording, pull, launch_game
  frames      analyze(path) -> one row per frame {t, bird, pipes, panel, dark}
  from rows   start_fit (when the START flap happened), death_tau, pipes_passed, merged (pipe halves -> one pipe), start_flaps
(Reading game states for revalidation is scripts/lib/states.py; this module is the older, richer analysis the calibration uses.)
"""
import os
import subprocess
import sys
import time

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))      # scripts/
from lib import device  # noqa: E402
from lib import states  # noqa: E402
import plan as P  # noqa: E402


# ---- recording ------------------------------------------------------------------------------------------------------------

def launch_game(wait_s=2.5):
    """Force-stop and start the game, then wait for the start screen."""
    device.adb("shell", "am", "force-stop", device.PKG)
    device.adb("shell", "am", "start", "-n", f"{device.PKG}/.MainActivity")
    time.sleep(wait_s)


def start_recording(remote, limit_s, bitrate=12000000):
    """Start `screenrecord` on the phone (half the display size); call .wait() on the result when the run is over."""
    return subprocess.Popen(["adb", "-s", device.DEV, "shell", "screenrecord", "--size", f"{device.W}x{device.H}", "--bit-rate", str(bitrate),
                             "--time-limit", str(limit_s), remote], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def pull(remote, local):
    subprocess.run(["adb", "-s", device.DEV, "pull", remote, local], capture_output=True)


# ---- the video, frame by frame --------------------------------------------------------------------------------------------

def frames(path):
    """Yield (pts, rgb array HxWx3) for every decoded frame."""
    ts = states.frame_times(path)
    p = subprocess.Popen(["ffmpeg", "-v", "error", "-i", path, "-fps_mode", "passthrough",
                          "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], stdout=subprocess.PIPE)
    W, H = device.W, device.H
    size = W * H * 3
    i = 0
    while True:
        buf = p.stdout.read(size)
        if len(buf) < size:
            break
        yield ts[i], np.frombuffer(buf, np.uint8).reshape(H, W, 3)
        i += 1


def analyze(path):
    rows = []
    for t, f in frames(path):
        r, g, b = f[..., 0].astype(int), f[..., 1].astype(int), f[..., 2].astype(int)
        # bird: yellow body, searched in the columns the bird occupies
        sub = (r[:, 90:240] > 200) & (g[:, 90:240] > 160) & (b[:, 90:240] < 150) & (r[:, 90:240] - b[:, 90:240] > 90)
        ys, xs = np.nonzero(sub)
        bird = (float(ys.mean()), float(xs.mean() + 90), int(ys.size)) if ys.size > 150 else None
        # pipes: green body above the ground
        gm = (g[:1000] > r[:1000] + 40) & (g[:1000] > b[:1000] + 80) & (g[:1000] < 215)
        cols = gm.sum(axis=0)
        # start / end state markers
        panel = int(((r[380:640, 100:440] > 215) & (g[380:640, 100:440] > 210) & (b[380:640, 100:440] > 170)
                     & (b[380:640, 100:440] < 215)).sum())
        dark = int(((r[585:650, 60:480] < 110) & (g[585:650, 60:480] < 90) & (b[585:650, 60:480] < 110)).sum())
        rows.append({"t": t, "bird": bird, "pipes": pipes_of(gm, cols), "panel": panel, "dark": dark})
    return rows


def pipes_of(gm, cols, min_count=300):
    """Pipe groups as (x_left, x_right, gap_top, gap_bottom) in recording pixels."""
    out = []
    x = 0
    n = len(cols)
    while x < n:
        if cols[x] < min_count:
            x += 1
            continue
        x0 = x
        while x < n and cols[x] >= min_count:
            x += 1
        x1 = x - 1
        c = x0 + int(np.argmax(cols[x0:x1 + 1]))
        col = gm[:, c]
        rows = np.nonzero(col)[0]
        if rows.size == 0:
            continue
        # largest hole between green rows is the gap
        d = np.diff(rows)
        k = int(np.argmax(d)) if d.size else -1
        if k >= 0 and d[k] > 60:
            out.append((x0, x1, int(rows[k]), int(rows[k + 1])))
        else:
            out.append((x0, x1, None, None))
    return out


# ---- numbers from the rows ------------------------------------------------------------------------------------------------

def start_fit(rows, tmin=0.5):
    """(video time of the START flap, bird height at the flap, fit rms): the parabola V, G fitted to the first 0.3 s of the rise."""
    V, G = P.V, P.G
    t = np.array([r["t"] for r in rows if r["bird"]])
    y = np.array([r["bird"][0] for r in rows if r["bird"]]) * 2.0
    dy = np.zeros_like(y)
    dy[2:-2] = (y[4:] - y[:-4]) / (t[4:] - t[:-4])      # 4-frame span keeps centroid noise below the threshold
    i0 = next(i for i in range(len(t)) if t[i] > tmin and dy[i] < -900)
    while i0 > 0 and dy[i0 - 1] < -300:                 # step back to the first frame of the rise
        i0 -= 1
    sel = (t >= t[i0] - 0.02) & (t <= t[i0] + 0.30)
    best = None
    for tf in np.arange(t[i0] - 0.06, t[i0] + 0.02, 0.0005):
        tau = t[sel] - tf
        m = tau >= 0
        yf = np.mean(y[sel][m] - (V * tau[m] + 0.5 * G * tau[m] ** 2))
        r = np.sqrt(np.mean((y[sel][m] - (yf + V * tau[m] + 0.5 * G * tau[m] ** 2)) ** 2))
        if best is None or r < best[0]:
            best = (r, tf, yf)
    return best[1], best[2], best[0]


def death_tau(rows, ts):
    """Seconds after the START flap at which the game-over panel shows, or None if it never does."""
    return next((r["t"] - ts for r in rows if r["t"] > ts and r["panel"] > 20000), None)


def pipes_passed(over, n):
    """How many of the first n pipes the bird passed before dying at `over` seconds (None: it never died, all n)."""
    return n if over is None else sum(1 for i in range(n) if P.tau_c(i) < over - 0.03)


def merged(pipes):
    """Merge the two green groups of one pipe into (x_left, x_right, top, bottom), full-res px."""
    out = []
    for p in sorted(pipes):
        x0, x1, top, bot = p[0] * 2, p[1] * 2, p[2], p[3]
        if out and x0 - out[-1][1] < 80:
            out[-1][1] = x1
            out[-1][2] = out[-1][2] if out[-1][2] is not None else top
            out[-1][3] = out[-1][3] if out[-1][3] is not None else bot
        else:
            out.append([x0, x1, top, bot])
    return out


def start_flaps(rows, hz, height_between=None):
    """The START flaps seen in the video: a sharp upward step of the bird. Returns (times, heights, indexes of the flaps);
    the height just before flap k is heights[indexes[k] - 1]. height_between=(lo, hi) keeps only flaps starting in that band."""
    bird = [(r["t"], r["bird"][0] * 2.0) for r in rows if r["bird"]]
    t = np.array([x[0] for x in bird])
    y = np.array([x[1] for x in bird])
    thr = 740.0 / hz
    ev = []
    for i in range(2, len(y)):
        if (y[i] - y[i - 1]) < -thr and (y[i - 1] - y[i - 2]) - (y[i] - y[i - 1]) > thr \
                and (height_between is None or height_between[0] < y[i - 1] < height_between[1]) \
                and (not ev or t[i] - t[ev[-1]] > 0.4):
            ev.append(i)
    return t, y, ev
