"""The phone: which one, adb calls, display size, and the `am instrument` commands for the injector and for ebserver's test.

Importing this module needs no phone. `DEV` (the adb serial), `W` and `H` (screenrecord size), `START_XY` (the START tap) and
`OUT` (where runs write their files) are worked out on first use, so `from device import DEV, OUT` works too.
"""
import os
import re
import subprocess
import sys

from lib import geometry

SCRIPTS = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))   # .claude/skills/play-flappy/scripts
SKILL = os.path.dirname(SCRIPTS)                                       # .claude/skills/play-flappy
REPO = os.path.abspath(os.path.join(SKILL, "..", "..", ".."))

PKG = "com.wellington.flappybird"
INJ_PKG = "pt.ulisboa.ciencias.gameinjector"                   # the on-device injector (source: ../injector)


# ---- which phone ----------------------------------------------------------------------------------------------------------

def pick_serial():
    """$DEV or $ANDROID_SERIAL if set; else the only connected device; else, when several are connected, the only network (Wi-Fi)
    one. Never runs `adb connect`: with no usable device it stops and says so."""
    rows = [l.split() for l in subprocess.run(["adb", "devices"], capture_output=True, text=True).stdout.splitlines()[1:] if l.strip()]
    devs = [r[0] for r in rows if len(r) > 1 and r[1] == "device"]
    wanted = os.environ.get("DEV") or os.environ.get("ANDROID_SERIAL")
    if wanted:
        if wanted not in devs:
            sys.exit(f"setup: device {wanted} is not connected (adb devices: {devs or 'none'}). Do not unlock or connect it from here; ask the user.")
        return wanted
    if len(devs) == 1:
        return devs[0]
    net = [d for d in devs if ":" in d or "_adb-tls-connect" in d]
    if len(net) == 1:
        return net[0]
    sys.exit(f"setup: expected one usable device, found {devs or 'none'}. Set ANDROID_SERIAL to choose one, or ask the user to connect the phone.")


def serial():
    """The chosen device, resolved on first use."""
    if "DEV" not in globals():
        globals()["DEV"] = pick_serial()
    return globals()["DEV"]


def adb(*args):
    """Run `adb -s <device> <args>` and return its stdout."""
    return subprocess.run(["adb", "-s", serial(), *args], capture_output=True, text=True).stdout


# ---- display --------------------------------------------------------------------------------------------------------------

def effective_size():
    """(width, height) the display is rendering at now: the `wm size` override if there is one, else the physical size."""
    found = {k: (int(w), int(h)) for k, w, h in re.findall(r"(Physical|Override) size: (\d+)x(\d+)", adb("shell", "wm", "size"))}
    size = found.get("Override") or found.get("Physical")
    if not size:
        sys.exit("setup: could not read the display size over adb")
    return size


def rec_size():
    """screenrecord --size: half the display, even numbers."""
    w, h = effective_size()
    return (w // 4 * 2, h // 4 * 2)


def start_xy():
    g = geometry.for_size(*effective_size())
    return (g["x"], g["y"])


def out_dir():
    """Where a run's files go: <repo>/output/play-flappy (git-ignored) or $FLAPPY_OUT; created."""
    out = os.environ.get("FLAPPY_OUT", os.path.join(REPO, "output", "play-flappy"))
    os.makedirs(out, exist_ok=True)
    return out


def run_path(tag):
    """Where a run's files start: a bare tag lives in the output folder, a tag with a folder is used as given."""
    return tag if "/" in tag else f"{out_dir()}/{tag}"


def __getattr__(name):
    if name == "DEV":
        return serial()
    if name in ("W", "H"):
        return rec_size()[0 if name == "W" else 1]
    if name == "START_XY":
        return start_xy()
    if name == "OUT":
        return out_dir()
    raise AttributeError(name)


# ---- `am instrument` commands (the argv after `adb -s DEV`) ---------------------------------------------------------------

def injector_cmd(method, **args):
    """One injector method (GameInjectorTest#method); args are instrumentation arguments. package, x and y default to the Flappy values."""
    x, y = start_xy()
    args = {"package": PKG, "x": x, "y": y, **args}
    cmd = ["shell", "am", "instrument", "-w", "-e", "class", f"{INJ_PKG}.GameInjectorTest#{method}"]
    for k, v in args.items():
        cmd += ["-e", k, str(v)]
    return cmd + [INJ_PKG + "/androidx.test.runner.AndroidJUnitRunner"]


def ebserver_cmd(duration_s, class_name="FlappyTest", method="play_game", **extra):
    """The test exactly as ebserver's startUITest runs it for a duration (15, 30 or 60 s). `extra` are debug overrides ebserver
    never passes, e.g. check_ms."""
    pkg = "pt.ulisboa.ciencias.userenergy"
    more = [x for k, v in extra.items() for x in ("-e", k, str(v))]
    return ["shell", "am", "instrument", "-w", "-e", "debug", "false", "-e", "duration", f"s{int(duration_s)}", *more,
            "-e", "class", f"{pkg}.{class_name}#{method}", f"{pkg}.test/androidx.test.runner.AndroidJUnitRunner"]
