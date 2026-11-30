"""Everything the skill generates, kept outside git in <repo>/.cache/play-flappy/ (or $FLAPPY_CACHE):
  gameinjector.apk           the injector, built from ../injector on demand (not phone specific)
  <phone>/profile.json       per phone: tap point, flap latency, START wait, seed, and per refresh rate its list, v and pipe_shift_ms
  <phone>/lists/*.json       the tap lists
  <phone>/course_ext.json    pipe gaps learned beyond the built-in ones
  <phone>/validation.jsonl   one line per revalidate run
<phone> is "<model>-<WxH>" of the connected phone, or $FLAPPY_DEVICE (then no phone is needed to read the cache).

usage (uv run cache.py ...):
  (nothing)                  what exists for this phone; exit 3 when it has no profile yet
  build [--out FILE]         build the injector APK from source (JDK 17 to 21, the Android SDK, network the first time)
  save HZ PLAN.json --v V [--pipe-shift-ms MS] [--note TEXT] [--seed N] [--tap X Y] [--flap-latency S] [--start-wait-ms MS]
                             save a validated tap list for this phone; the first call creates its profile
Other scripts use: load_config() (the game settings joined with this phone's profile and lists), offsets_ms(), ensure_apk(),
ensure_injector_installed(version).
"""
import argparse
import glob
import json
import os
import re
import shutil
import subprocess
import sys

from lib import device, geometry

GAME_JSON = os.path.join(device.SKILL, "game.json")             # tracked: package, activity, injector id, check interval


# ---- where things are -----------------------------------------------------------------------------------------------------

def root():
    return os.environ.get("FLAPPY_CACHE") or os.path.join(device.REPO, ".cache", "play-flappy")


def device_key():
    if os.environ.get("FLAPPY_DEVICE"):
        return os.environ["FLAPPY_DEVICE"]
    model = device.adb("shell", "getprop", "ro.product.model").strip()
    if not model:
        sys.exit("setup: could not read the phone's model over adb")
    w, h = device.effective_size()
    return re.sub(r"[^A-Za-z0-9._-]+", "_", f"{model}-{w}x{h}")


def device_dir(create=False):
    d = os.path.join(root(), device_key())
    if create:
        os.makedirs(os.path.join(d, "lists"), exist_ok=True)
    return d


def apk_path():
    return os.path.join(root(), "gameinjector.apk")


# ---- the injector APK -----------------------------------------------------------------------------------------------------

INJECTOR_SRC = os.path.join(device.SKILL, "injector")


def _java_major(home):
    r = subprocess.run([os.path.join(home, "bin", "java"), "-version"], capture_output=True, text=True)
    m = re.search(r'version "(\d+)', r.stderr + r.stdout)
    return int(m.group(1)) if m else 0


def _find_jdk():
    """A JDK 17 to 21 (JDK 25 does not work with this Gradle): $JAVA_HOME, then java_home -v 21, then the usual folders."""
    cands = [os.environ.get("JAVA_HOME", "")]
    r = subprocess.run(["/usr/libexec/java_home", "-v", "21"], capture_output=True, text=True) if os.path.exists("/usr/libexec/java_home") else None
    cands += [r.stdout.strip()] if r and r.returncode == 0 else []
    cands += glob.glob(os.path.expanduser("~/Library/Java/JavaVirtualMachines/*/Contents/Home")) + glob.glob("/usr/lib/jvm/*")
    for c in cands:
        if c and os.path.exists(os.path.join(c, "bin", "java")) and 17 <= _java_major(c) <= 21:
            return c
    sys.exit("setup: no JDK 17 to 21 found (JAVA_HOME is not one). Install JDK 21 and set JAVA_HOME.")


def _find_sdk():
    for c in (os.environ.get("ANDROID_HOME"), os.environ.get("ANDROID_SDK_ROOT"), os.path.expanduser("~/Library/Android/sdk"), os.path.expanduser("~/Android/Sdk")):
        if c and os.path.isdir(c):
            return c
    sys.exit("setup: Android SDK not found. Set ANDROID_HOME.")


def build_apk(out):
    """Build the injector with Gradle (offline first, then online) and copy the APK to `out`."""
    env = dict(os.environ, JAVA_HOME=_find_jdk(), ANDROID_HOME=_find_sdk())
    for extra in (["--offline"], []):
        print("building the injector" + (" (offline)" if extra else " (online)"), flush=True)
        r = subprocess.run(["sh", "gradlew", *extra, "assembleDebug", "-q"], cwd=INJECTOR_SRC, env=env, capture_output=True, text=True)
        apk = os.path.join(INJECTOR_SRC, "app", "build", "outputs", "apk", "debug", "app-debug.apk")
        if r.returncode == 0 and os.path.exists(apk):
            os.makedirs(os.path.dirname(out), exist_ok=True)
            shutil.copy(apk, out)
            print("wrote", out, flush=True)
            return out
    sys.exit("setup: injector build failed:\n" + (r.stderr or r.stdout)[-800:])


def ensure_apk():
    """The injector APK in the cache, built from source first if it is not there."""
    if not os.path.exists(apk_path()):
        build_apk(apk_path())
    return apk_path()


def ensure_injector_installed(version):
    """Install the cached APK on the phone when it has no injector or another version."""
    have = re.search(r"versionName=(\S+)", device.adb("shell", "dumpsys", "package", device.INJ_PKG))
    if have and have.group(1) == version:
        return
    print(f"installing the injector (phone has {have.group(1) if have else 'none'}, need {version})", flush=True)
    r = subprocess.run(["adb", "-s", device.serial(), "install", "-r", "-t", ensure_apk()], capture_output=True, text=True)
    if "Success" not in r.stdout:
        sys.exit("setup: injector install failed: " + (r.stderr or r.stdout).strip()[-300:])


# ---- the profile and the lists --------------------------------------------------------------------------------------------

def offsets_ms(flaps, flap_latency_s):
    """Injected tap times in ms from the START tap: later flaps are injected flap_latency_s (negative) later than they act."""
    return ",".join(str(int(round((f - (flap_latency_s if i else 0.0)) * 1000))) for i, f in enumerate(flaps))


def load_config(dd=None):
    """game.json joined with this phone's profile.json and tap lists, plus the derived values every output needs:
    `size`, `geometry` and `geometry_args` for the display, and for each rate `offsets_ms`, `n_flaps` and `last_flap_s`.
    Every output (standalone script, Java test, revalidate) is built from this, so they all play the same offsets."""
    dd = dd or device_dir()
    pp = os.path.join(dd, "profile.json")
    if not os.path.exists(pp):
        sys.exit(f"no lists for this phone: {pp} is missing. Build them first (references/rebuild.md, then `cache.py save`).")
    cfg = json.load(open(GAME_JSON))
    dev = json.load(open(pp))
    size = tuple(dev["size"]) if dev.get("size") else (geometry.parse_size(os.path.basename(dd)) or (geometry.REF_W, geometry.REF_H))
    cfg["size"] = size
    cfg["geometry"] = geometry.for_size(*size)
    cfg["geometry_args"] = {k: v for k, v in geometry.instrumentation_args(cfg["geometry"]).items() if k not in ("x", "y")}
    tap = dev.get("tap") or {"x": cfg["geometry"]["x"], "y": cfg["geometry"]["y"]}
    cfg["game"].update(x=tap["x"], y=tap["y"])
    for k in ("flap_latency_s", "start_wait_ms", "rates", "seed"):
        cfg[k] = dev[k]
    for hz, prof in cfg["rates"].items():
        lp = os.path.join(dd, "lists", prof["list"])
        if not os.path.exists(lp):
            sys.exit(f"the profile names {prof['list']} for {hz} Hz but {lp} is missing")
        flaps = json.load(open(lp))
        prof["offsets_ms"] = offsets_ms(flaps, cfg["flap_latency_s"])
        prof["n_flaps"] = len(flaps)
        prof["last_flap_s"] = flaps[-1]
    return cfg


def save_list(hz, plan, v, pipe_shift_ms=0, note="", seed=None, tap=None, flap_latency=None, start_wait_ms=None):
    """Copy PLAN.json into <phone>/lists/ and write (or update) the rate's entry in <phone>/profile.json. The profile is created on
    the first call; seed, tap, flap_latency and start_wait_ms only matter then (or when given again)."""
    dd = device_dir(create=True)
    pp = os.path.join(dd, "profile.json")
    size = geometry.parse_size(os.path.basename(dd)) or geometry.current_size()
    g = geometry.for_size(*size)
    prof = json.load(open(pp)) if os.path.exists(pp) else {"device": os.path.basename(dd), "size": list(size), "seed": 42,
                                                             "tap": {"x": g["x"], "y": g["y"]}, "flap_latency_s": -0.0132,
                                                             "start_wait_ms": 2500, "rates": {}}
    if seed is not None:
        prof["seed"] = seed
    if tap:
        prof["tap"] = {"x": tap[0], "y": tap[1]}
    if flap_latency is not None:
        prof["flap_latency_s"] = flap_latency
    if start_wait_ms is not None:
        prof["start_wait_ms"] = start_wait_ms
    name = os.path.basename(plan)
    shutil.copy(plan, os.path.join(dd, "lists", name))
    prof["rates"][str(hz)] = {"list": name, "v": v, "pipe_shift_ms": pipe_shift_ms, "note": note}
    prof["rates"] = dict(sorted(prof["rates"].items(), key=lambda kv: int(kv[0])))
    json.dump(prof, open(pp, "w"), indent=2)
    print(f"saved {name} for {hz} Hz in {dd} (rates now: {', '.join(prof['rates'])})")


# ---- command line ---------------------------------------------------------------------------------------------------------

def status():
    d = device_dir()
    print("cache root :", root())
    print("device     :", os.path.basename(d))
    print("injector   :", "built" if os.path.exists(apk_path()) else "missing (`cache.py build` builds it)")
    p = os.path.join(d, "profile.json")
    if not os.path.exists(p):
        print("profile    : missing - no lists for this phone yet (see references/rebuild.md)")
        sys.exit(3)
    prof = json.load(open(p))
    print("profile    : seed", prof.get("seed"), "| rates:", ", ".join(f"{hz} Hz ({v['list']})" for hz, v in prof["rates"].items()))
    missing = [v["list"] for v in prof["rates"].values() if not os.path.exists(os.path.join(d, "lists", v["list"]))]
    print("lists      :", "all present" if not missing else "MISSING " + ", ".join(missing))


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = ap.add_subparsers(dest="cmd")
    b = sub.add_parser("build", help="build the injector APK")
    b.add_argument("--out", default=None)
    s = sub.add_parser("save", help="save a validated tap list for this phone")
    s.add_argument("hz", type=int)
    s.add_argument("plan")
    s.add_argument("--v", type=float, required=True, help="flap velocity the list was planned with (px/s)")
    s.add_argument("--pipe-shift-ms", type=float, default=0)
    s.add_argument("--note", default="")
    s.add_argument("--seed", type=int)
    s.add_argument("--tap", nargs=2, type=int, metavar=("X", "Y"))
    s.add_argument("--flap-latency", type=float)
    s.add_argument("--start-wait-ms", type=int)
    a = ap.parse_args()
    if a.cmd == "build":
        build_apk(a.out or apk_path())
    elif a.cmd == "save":
        save_list(a.hz, a.plan, a.v, a.pipe_shift_ms, a.note, a.seed, a.tap, a.flap_latency, a.start_wait_ms)
    else:
        status()


if __name__ == "__main__":
    main()
