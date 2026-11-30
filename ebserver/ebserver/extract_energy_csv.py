"""Builds master_energy_data.csv (the input script.ipynb expects) from the raw
batterystats dumps under experiment-results/.

Config columns come from the queue's instrumentation arguments rather than from parsing
directory names, because the path scheme collapses distinct keys - duration_ms,
scroll_interval_ms and like_interval_ms all become a segment called "ms-<n>".

Read-only with respect to experiment-results, so it is safe to run while ebserver works.
"""
import csv, json, os, re, sys
from collections import defaultdict
from statistics import median

REPO = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(REPO, "..", "..", "experiment-results"))
QUEUE = os.path.join(REPO, "experiments_queue.json")
OUT = os.path.join(REPO, "master_energy_data.csv")

# Global "Estimated power use" rows -> notebook column names.
GLOBAL_MAP = {
    "cpu": "g_cpu", "screen": "g_screen", "wifi": "g_wifi",
    "mobile_radio": "g_mobile", "audio": "g_audio", "flashlight": "g_flash",
    "gps": "g_gnss", "sensors": "g_sens", "video": "g_video", "GPU": "g_gpu",
}
GLOBAL_COLS = sorted(set(GLOBAL_MAP.values()))

RE_ARG = re.compile(r"-e (\S+) (\S+)")
RE_GLOBAL = re.compile(r"^    ([A-Za-z_]+): ([0-9.eE+-]+)")   # exactly 4 spaces = Global block
RE_UID = re.compile(r"^  UID (\S+): ([0-9.eE+-]+)", re.M)  # re.M: matched against the whole file
RE_PROC = re.compile(r'proc=(u0a\d+|\d+):"([^"]+)"')
RE_VOLT = re.compile(r"volt=(\d+)")
RE_RUNTIME = re.compile(r"Total run time: (?:(\d+)d )?(?:(\d+)h )?(?:(\d+)m )?(?:(\d+)s )?(?:(\d+)ms)?")

# uid -> package, read from `pm list packages -U`, keyed by the device folder name that
# buildOutputDir creates (ro.product.model with spaces turned into dashes).
#
# Inferring this per-file from the dump's own `proc=` lines fails often: batterystats is reset
# after every run, so an app that was already warm emits no process event inside the window and
# its uid cannot be resolved from that file at all. That left t_total at 0 for 1995 of Keep's
# 2160 runs and 1214 of Signal's, even though the per-UID power lines were present.
#
# Android uids are assigned per device in install order, so the SAME uid means different apps on
# different phones - u0a346 is Instagram on the Pixel but WhatsApp on the Redmi, and u0a347/u0a348
# swap Signal and Telegram. A single flat map applied across devices therefore does not merely
# miss attributions, it files each app's energy under another app's name, silently. Hence the
# per-device keying; regenerate a map after a factory reset or an OS update that reinstalls apps.
UID_PACKAGES_BY_DEVICE = {
    # Pixel 10 Pro, 2026-09-21
    "Pixel-10-Pro": {
        "u0a201": "com.google.android.youtube",
        "u0a346": "com.instagram.android",
        "u0a266": "com.whatsapp",
        "u0a345": "com.zhiliaoapp.musically",
        "u0a347": "org.thoughtcrime.securesms",
        "u0a348": "org.telegram.messenger",
        "u0a314": "com.google.android.keep",
        "u0a343": "pt.ulisboa.ciencias.userenergy",
        "u0a344": "pt.ulisboa.ciencias.userenergy.test",
    },
    # Xiaomi Redmi Note 15 (spinel), Android 15, 2026-10-31
    "2510DRA23E": {
        "u0a220": "com.google.android.youtube",
        "u0a312": "com.instagram.android",
        "u0a346": "com.whatsapp",
        "u0a324": "com.zhiliaoapp.musically",
        "u0a348": "org.thoughtcrime.securesms",
        "u0a347": "org.telegram.messenger",
        "u0a349": "com.google.android.keep",
        "u0a351": "pt.ulisboa.ciencias.userenergy",
        "u0a350": "pt.ulisboa.ciencias.userenergy.test",
    },
}

# Devices already reported as unmapped, so the warning is printed once rather than per run.
_WARNED_DEVICES = set()

HARNESS = ("pt.ulisboa.ciencias.userenergy", "pt.ulisboa.ciencias.userenergy.test")
TARGETS = {
    "YT": "com.google.android.youtube", "IG": "com.instagram.android",
    "WA": "com.whatsapp", "WPP": "com.whatsapp",
    "TT": "com.zhiliaoapp.musically", "FL": None, "LIGHT": None,
    # Added 2026-09-21: these three were missing, so t_total came out 0 for all 6480 of
    # their runs even though the per-UID figures were present in every dump
    # (e.g. Signal "UID u0a347: 6.59" alongside proc=u0a347:"org.thoughtcrime.securesms").
    "SIG": "org.thoughtcrime.securesms",
    "TG": "org.telegram.messenger",
    "KEEP": "com.google.android.keep",
}


def runtime_ms(text):
    m = RE_RUNTIME.search(text)
    if not m:
        return 0
    d, h, mi, s, ms = (int(x) if x else 0 for x in m.groups())
    return ((d * 24 + h) * 3600 + mi * 60 + s) * 1000 + ms


def parse_file(path, short, device):
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            text = fh.read()
    except OSError:
        return None
    if "Estimated power use" not in text:
        return None  # partially written, or a dump that failed

    row = {c: 0.0 for c in GLOBAL_COLS}

    # Global block only: the nested "(on battery, screen on)" copy is indented deeper.
    section = text.split("Estimated power use", 1)[1]
    section = section.split("(on battery", 1)[0]
    for line in section.splitlines():
        m = RE_GLOBAL.match(line)
        if m and m.group(1) in GLOBAL_MAP:
            row[GLOBAL_MAP[m.group(1)]] = float(m.group(2))

    # uid -> package, learned from this file's own history lines
    # Sub-processes appear as "com.instagram.android:fbns"; the base package is what the
    # target/harness lists hold, so strip the suffix before recording the mapping.
    uid_pkg = {}
    for uid, pkg in RE_PROC.findall(text):
        base = pkg.split(":", 1)[0]
        if uid not in uid_pkg or uid_pkg[uid].startswith(base + ":"):
            uid_pkg[uid] = base

    # The device map is authoritative; file-derived entries only fill in uids it lacks.
    # An unmapped device falls back to whatever the dump itself revealed, which is incomplete
    # rather than wrong - but say so loudly, because silent under-attribution looks like a
    # genuine "this app used no energy" result.
    device_map = UID_PACKAGES_BY_DEVICE.get(device)
    if device_map is None:
        if device not in _WARNED_DEVICES:
            _WARNED_DEVICES.add(device)
            sys.stderr.write(
                "WARNING: no uid->package map for device %r; attribution will rely on each "
                "dump's own proc= lines and will be incomplete. Add one to "
                "UID_PACKAGES_BY_DEVICE from `adb shell pm list packages -U`.\n" % device
            )
    else:
        uid_pkg.update(device_map)

    uid_mah = {u: float(v) for u, v in RE_UID.findall(text)}
    target_pkg = TARGETS.get(short)
    t_total = r_total = 0.0
    for uid, mah in uid_mah.items():
        pkg = uid_pkg.get(uid, "")
        if pkg in HARNESS:
            r_total += mah
        elif target_pkg and pkg == target_pkg:
            t_total += mah

    volts = [int(v) for v in RE_VOLT.findall(text)[:50]]
    row["t_total"] = t_total
    row["r_total"] = r_total
    row["volt_mv"] = int(sum(volts) / len(volts)) if volts else 0
    row["duration_ms"] = runtime_ms(text)
    return row


def main():
    queue = json.load(open(QUEUE, encoding="utf-8"))
    devices = [d for d in os.listdir(os.path.join(ROOT, "JAVA"))] if os.path.isdir(os.path.join(ROOT, "JAVA")) else []

    rows, config_keys = [], set()
    missing_cells = 0
    for exp in queue:
        short = exp["meta"]["shortForm"]
        cfg = {}
        for src in ("generalArgsString", "specificArgsString"):
            for k, v in RE_ARG.findall(exp["params"].get(src) or ""):
                cfg["Config_" + k.capitalize()] = v
        config_keys.update(cfg)

        rel = os.path.join(*exp["output"]["fileName"].split("_"))
        found_any = False
        for dev in devices:
            d = os.path.join(ROOT, "JAVA", dev, rel)
            if not os.path.isdir(d):
                continue
            rr = exp["execution"]["runRange"]
            for n in range(rr["start"], rr["end"] + 1):
                p = os.path.join(d, "batterystats-%d.txt" % n)
                if not os.path.isfile(p):
                    continue
                parsed = parse_file(p, short, dev)
                if parsed is None:
                    continue
                parsed.update(cfg)
                parsed["App"] = short
                parsed["Run"] = n
                # The first run of a cell reads ~18% higher than runs 2-15 in these
                # batterystats figures, consistently across all eight apps. The ODPM power
                # rails put it at +0.1%, i.e. the hardware draws the same - so the excess is
                # an artefact of what the window covers, not extra energy: ebserver resets
                # batterystats before run 1, so that window also contains the cell setup
                # (force-stop, parameter changes, cold app launch) which runs 2-15 never pay.
                # Flagged rather than dropped: excluding it halves the within-cell CV
                # (6.58% -> 3.11%) and moves cell means by -1.2%, but barely touches medians
                # (-0.12%), so whether it matters depends entirely on the statistic used.
                # Nothing is discarded here; the analysis decides.
                parsed["is_first_run"] = (n == rr["start"])
                parsed["Device"] = dev
                parsed["Cell"] = exp["output"]["fileName"]
                rows.append(parsed)
                found_any = True
        if not found_any:
            missing_cells += 1

    # g_total_computed mirrors the notebook's own formula, so outliers are flagged on the
    # same quantity the analysis uses.
    for r in rows:
        r["g_total_computed"] = sum(r.get(c, 0.0) for c in
                                    ("g_cpu", "g_screen", "g_wifi", "g_mobile",
                                     "g_audio", "g_flash", "g_gnss", "g_sens"))

    # Robust per-cell outlier flag (MAD); cells with <4 runs are never flagged.
    #
    # Keyed by (Device, Cell), not Cell alone. The same cell exists on every phone, and
    # different hardware draws different amounts for identical work - so pooling them puts
    # two populations under one median and flags the cheaper device's normal runs as
    # outliers. Observed directly: adding the first 73 Redmi runs changed 10 Pixel outlier
    # flags, and the Redmi corpus will eventually be as large as the Pixel's.
    groups = defaultdict(list)
    for r in rows:
        groups[(r["Device"], r["Cell"])].append(r)
    for cell, rs in groups.items():
        vals = [r["g_total_computed"] for r in rs]
        if len(vals) < 4:
            for r in rs:
                r["is_outlier"] = False
            continue
        med = median(vals)
        mad = median([abs(v - med) for v in vals]) or 1e-9
        for r in rs:
            z = 0.6745 * (r["g_total_computed"] - med) / mad
            r["is_outlier"] = abs(z) > 3.5

    # Mark rows that must not enter the analysis at all (distinct from is_outlier, which
    # flags merely unusual-but-real runs).
    #
    #  * negative energy - Android's own power model occasionally emits a negative estimate
    #    (seen as "wifi: -300.05169700" in the raw dump, with negative per-UID lines too).
    #    Impossible as a measurement, so the whole row is void.
    #  * runaway window - batterystats measures from the previous --reset to the dump, so a
    #    charge pause landing inside that window inflates BOTH energy and duration (one
    #    Signal run covered 5.1h and read 36x the normal mAh).
    NUM = [c for c in GLOBAL_COLS] + ["g_total_computed", "t_total", "r_total"]
    # Group by every config field that determines how long a run takes. Grouping on App +
    # Message alone pooled Instagram's and TikTok's 15s/30s/60s runs together, so a perfectly
    # normal 60s run sat at ~2x a median of ~39s and got flagged: 160 false positives against
    # 19 real ones.
    # Device leads the key for the same reason as the outlier grouping: a run's expected
    # length is hardware-dependent (the Redmi is ~10% slower per run than the Pixel), so a
    # pooled median would judge one phone's normal runs against the other's pace.
    LEN_KEYS = ("Config_Duration", "Config_Duration_ms", "Config_Message")
    def length_group(r):
        return (r["Device"], r["App"]) + tuple(r.get(k, "") for k in LEN_KEYS)

    by_group = defaultdict(list)
    for r in rows:
        by_group[length_group(r)].append(r["duration_ms"])
    med = {k: (median(v) if v else 0) for k, v in by_group.items()}
    for r in rows:
        reasons = []
        if any(float(r.get(c, 0) or 0) < 0 for c in NUM):
            reasons.append("negative energy from the platform power model")
        m = med.get(length_group(r), 0)
        if m and r["duration_ms"] > 2 * m:
            reasons.append("measurement window %.0fx the group median (charge pause inside it)"
                           % (r["duration_ms"] / m))
        r["invalid"] = bool(reasons)
        r["invalid_reason"] = "; ".join(reasons)

    cols = (["App", "Device", "Cell", "Run", "is_first_run"] + sorted(config_keys) + GLOBAL_COLS +
            ["g_total_computed", "t_total", "r_total", "volt_mv", "duration_ms", "is_outlier", "invalid", "invalid_reason"])
    with open(OUT, "w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=cols, extrasaction="ignore")
        w.writeheader()
        for r in rows:
            w.writerow(r)

    print("rows written      : %d" % len(rows))
    print("cells with no data: %d of %d" % (missing_cells, len(queue)))
    print("outliers flagged  : %d" % sum(1 for r in rows if r["is_outlier"]))
    print("INVALID rows      : %d" % sum(1 for r in rows if r["invalid"]))
    print("output            : %s" % OUT)


if __name__ == "__main__":
    main()
