"""Per-frame game state from a screen recording: panel (game over), start screen, playing, other (relaunch, launcher).

Replaces the near-white panel detector in fb.analyze, which only fired during the fade-in of the game-over panel.
Frames are decoded 270 px wide (270x585 at 1080x2340); every region below is a fraction of that reference decode, so other display
sizes work (the objects scale with the screen height, see geometry.py). usage: python states.py video.mp4
"""
import subprocess
import sys

import numpy as np

REF_DW, REF_DH = 270, 585


def decode_size(path):
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", path],
                       capture_output=True, text=True).stdout.strip().split(",")
    return REF_DW, int(round(REF_DW * int(r[1]) / int(r[0])))


def frame_times(path):
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v", "-show_entries", "frame=pts_time",
                        "-of", "csv=p=0", path], capture_output=True, text=True)
    return [float(x) for x in r.stdout.split()]


def _beige(f, x, y):
    p = f[y - 2:y + 3, x - 2:x + 3].reshape(-1, 3).mean(axis=0)
    return p[0] > 200 and p[1] > 215 and 150 < p[2] < 215


def classify_frame(f):
    """f: HxWx3 uint8 decoded 270 px wide. Returns 'panel', 'start', 'play' or 'other'."""
    h, w = f.shape[:2]
    fx = lambda v: int(round(v / REF_DW * w))
    fy = lambda v: int(round(v / REF_DH * h))
    area = (h / REF_DH) ** 2                       # text and bird area follow the screen height
    if _beige(f, fx(45), fy(225)) and _beige(f, fx(135), fy(215)) and _beige(f, fx(225), fy(250)):
        return "panel"
    r, g, b = f[..., 0].astype(int), f[..., 1].astype(int), f[..., 2].astype(int)
    rows, cols = slice(fy(95), fy(135)), slice(fx(10), fx(260))
    t = (r[rows, cols] > 235) & (g[rows, cols] > 235) & (b[rows, cols] > 235)
    if t.sum() > 150 * area:
        return "start"
    bird = (r > 200) & (g > 160) & (b < 150) & (r - b > 90)
    if bird[:fy(500), fx(30):fx(160)].sum() > 60 * area:
        return "play"
    return "other"


def classify(path):
    ts = frame_times(path)
    W, H = decode_size(path)
    p = subprocess.Popen(["ffmpeg", "-v", "error", "-i", path, "-fps_mode", "passthrough", "-vf", f"scale={W}:{H}",
                          "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], stdout=subprocess.PIPE)
    out = []
    i = 0
    while True:
        buf = p.stdout.read(W * H * 3)
        if len(buf) < W * H * 3 or i >= len(ts):
            break
        out.append((ts[i], classify_frame(np.frombuffer(buf, np.uint8).reshape(H, W, 3))))
        i += 1
    return out


def segments(states):
    """Runs of one state: (state, t_start, t_end)."""
    seg = []
    for (t, s), nxt in zip(states, states[1:] + [(states[-1][0], None)]):
        if seg and seg[-1][0] == s:
            seg[-1][2] = nxt[0]
        else:
            seg.append([s, t, nxt[0]])
    return seg


def playing_share(path, window):
    """Share of the window spent playing, with the window starting at the first START tap of the run.

    That is the first play segment of at least 1 s preceded by a start screen of at least 1.5 s (the wait after the relaunch);
    a play segment at the very beginning of the video is the leftover of the previous run and is skipped.
    Returns (share %, game-over panels in the window, play runs longer than 0.3 s in the window, video length after the start) or None.
    """
    st = classify(path)
    seg = segments(st)
    first = None
    for i in range(1, len(seg)):
        if seg[i][0] != "play" or seg[i][2] - seg[i][1] < 1.0:      # blips of the relaunch do not count
            continue
        j = i - 1
        while j > 0 and seg[j][2] - seg[j][1] < 0.3:                 # look past tiny segments
            j -= 1
        if seg[j][0] == "start" and seg[j][2] - seg[j][1] >= 1.5:
            first = seg[i][1]
            break
    if first is None:
        return None
    end = first + window
    play = 0.0
    for (t, s_), (t2, _) in zip(st, st[1:]):
        if first <= t < end and s_ == "play":
            play += min(t2, end) - t
    panels = sum(1 for s_, a, b in seg if s_ == "panel" and first <= a < end)
    runs = sum(1 for s_, a, b in seg if s_ == "play" and first <= a < end and b - a > 0.3)
    return 100 * play / window, panels, runs, seg[-1][2] - first


if __name__ == "__main__":
    st = classify(sys.argv[1])
    for s, a, b in segments(st):
        print(f"{s:6s} {a:7.2f} - {b:7.2f}  ({b - a:5.2f} s)")
