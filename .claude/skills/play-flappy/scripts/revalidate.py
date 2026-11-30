"""Replay the saved tap list for one refresh rate on the phone and measure how much of the window the game is played.

usage (from output/play-flappy/): uv run revalidate.py HZ WINDOW_S TRIALS [TAG] [--ebserver] [--keep]
Default runs the injector directly with the list and settings from this phone's cache profile. --ebserver runs the installed
FlappyTest the way ebserver does (WINDOW_S 15, 30 or 60) and prints the test's own `duration_ms/setting_hz/display_hz/list_hz` line.
Sets peak and min refresh rate to HZ for the run and restores them at the end. Each trial is screen-recorded; the share is the
time in the 'play' state (states.py) divided by the window. Exit 0 when every trial is above 80% and the run did not fail.
Files go to <repo>/output/play-flappy/ (git-ignored). A trial's recording and log are kept only when it is not above the bar or the
instrument failed (to see what happened), or with --keep; the summary line of every run is appended to the phone's cache folder
(validation.jsonl) either way. The recording on the phone is deleted after it is pulled.
"""
import argparse
import json
import os
import re
import subprocess
import sys
import time

import numpy as np

import cache
from lib import device, states

BAR = 80.0                      # the game must be played for more than this share of the window


def play_once(a, cfg, prof):
    """Run the injector (or ebserver's FlappyTest) for one window and return its `am instrument` output."""
    if a.ebserver:
        return device.adb(*device.ebserver_cmd(a.window))
    return device.adb(*device.injector_cmd(
        "play_window", window_ms=int(a.window * 1000), check_ms=cfg["check_ms"], start_wait_ms=cfg["start_wait_ms"],
        offsets_ms=prof["offsets_ms"], restart="tap", tap_wait_ms=500, dismiss_ms=700, pipe_shift_ms=prof["pipe_shift_ms"],
        **cfg["geometry_args"], x=cfg["game"]["x"], y=cfg["game"]["y"]))


def trial(a, cfg, prof, tag, k):
    """One recorded window. Prints one line and returns (share, ok), or None when the video shows no play."""
    rec = subprocess.Popen(["adb", "-s", device.DEV, "shell", "screenrecord", "--size", f"{device.W}x{device.H}", "--bit-rate", "6000000",
                            "--time-limit", str(int(a.window + 10)), "/sdcard/rv.mp4"],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1.5)
    device.adb("logcat", "-c")
    out = play_once(a, cfg, prof)
    rec.wait()
    time.sleep(0.3)
    log = device.adb("logcat", "-d", "-s", "TapProbe", "FlappyTest")
    name = f"{tag}_{k}"
    open(f"{device.OUT}/{name}.log", "w").write(log)
    path = f"{device.OUT}/{name}.mp4"
    subprocess.run(["adb", "-s", device.DEV, "pull", "/sdcard/rv.mp4", path], capture_output=True)
    device.adb("shell", "rm", "-f", "/sdcard/rv.mp4")

    deaths = len(re.findall(r"end dead=true", log))
    restarts = len(re.findall(r"tap_restart to_start_ms=", log)) + len(re.findall(r"tap_restart FAILED", log))
    late = [int(x) / 1000 for x in re.findall(r"tap=\d+ late_us=(-?\d+)", log)]
    ok = "OK (1 test)" in out
    measured = states.playing_share(path, a.window)
    if measured is None:
        print(f"trial {k}: no playing frames found in the video", flush=True)
        return None
    share = measured[0]
    if ok and share > BAR and not a.keep:                       # nothing to look at: drop the recording and the log
        for ext in ("mp4", "log"):
            os.remove(f"{device.OUT}/{name}.{ext}")
    print(f"trial {k}: playing {share:5.1f}%; deaths {deaths}, tap restarts {restarts}, "
          f"worst tap lateness {max(late) if late else 0:.1f} ms{'' if ok else '  INSTRUMENT FAILED: ' + out[-200:]}", flush=True)
    info = re.search(r"FlappyTest duration_ms=.*", log)
    if info and k == 0:
        print("  " + info.group(0).strip(), flush=True)
    return share, ok


def set_refresh(hz):
    """Pin peak and min refresh rate to hz; hz=None puts the phone back to its defaults."""
    for key in ("peak_refresh_rate", "min_refresh_rate"):
        if hz is None:
            device.adb("shell", "settings", "delete", "system", key)
        else:
            device.adb("shell", "settings", "put", "system", key, f"{hz}.0")


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("hz", type=int)
    ap.add_argument("window", type=float)
    ap.add_argument("trials", type=int)
    ap.add_argument("tag", nargs="?")
    ap.add_argument("--ebserver", action="store_true")
    ap.add_argument("--keep", action="store_true", help="keep every trial's recording and log")
    a = ap.parse_args()
    tag = a.tag or f"rv{a.hz}{'e' if a.ebserver else ''}"

    cfg = cache.load_config()
    prof = cfg["rates"].get(str(a.hz))
    if prof is None:
        sys.exit(f"no profile for {a.hz} Hz in this phone's cache profile (have {', '.join(cfg['rates'])})")
    if a.ebserver and int(a.window) not in (15, 30, 60):
        sys.exit("--ebserver needs WINDOW_S 15, 30 or 60")
    print(f"{a.hz} Hz on {device.DEV}, {'FlappyTest as ebserver runs it' if a.ebserver else 'injector, list ' + prof['list']}, "
          f"window {a.window:.0f} s, {a.trials} trials", flush=True)

    shares = []
    failed = False
    if not a.ebserver:
        cache.ensure_injector_installed(cfg["injector"]["version"])
    try:
        set_refresh(a.hz)
        time.sleep(1.0)
        for k in range(a.trials):
            result = trial(a, cfg, prof, tag, k)
            if result is None:
                failed = True
                continue
            shares.append(result[0])
            failed |= not result[1]
    finally:
        set_refresh(None)
        device.adb("shell", "am", "force-stop", device.PKG)
        print("refresh settings restored:", device.adb("shell", "settings", "get", "system", "peak_refresh_rate").strip(),
              device.adb("shell", "settings", "get", "system", "min_refresh_rate").strip(), flush=True)

    if shares:
        s = np.array(shares)
        bad = int(np.sum(s <= BAR))
        print(f"SUMMARY {tag}: {len(s)} runs, playing mean {s.mean():.1f}%, min {s.min():.1f}%, max {s.max():.1f}%; "
              f"{'all above' if not bad else str(bad) + ' not above'} the {BAR:.0f}% bar", flush=True)
        failed |= bool(bad)
        with open(os.path.join(cache.device_dir(), "validation.jsonl"), "a") as fh:
            fh.write(json.dumps({"date": time.strftime("%Y-%m-%d %H:%M"), "hz": a.hz, "window_s": a.window,
                                 "mode": "ebserver" if a.ebserver else "injector", "serial": device.serial(),
                                 "shares": [round(x, 1) for x in shares]}) + "\n")
    sys.exit(1 if failed or not shares else 0)


if __name__ == "__main__":
    main()
