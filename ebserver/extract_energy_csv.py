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
ROOT = os.path.abspath(os.path.join(REPO, "..", "experiment-results"))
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

HARNESS = ("pt.ulisboa.ciencias.userenergy", "pt.ulisboa.ciencias.userenergy.test")
TARGETS = {
    "YT": "com.google.android.youtube", "IG": "com.instagram.android",
    "WA": "com.whatsapp", "WPP": "com.whatsapp",
    "TT": "com.zhiliaoapp.musically", "FL": None, "LIGHT": None,
}


def runtime_ms(text):
    m = RE_RUNTIME.search(text)
    if not m:
        return 0
    d, h, mi, s, ms = (int(x) if x else 0 for x in m.groups())
    return ((d * 24 + h) * 3600 + mi * 60 + s) * 1000 + ms


def parse_file(path, short):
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
                parsed = parse_file(p, short)
                if parsed is None:
                    continue
                parsed.update(cfg)
                parsed["App"] = short
                parsed["Run"] = n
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
    groups = defaultdict(list)
    for r in rows:
        groups[r["Cell"]].append(r)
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

    cols = (["App", "Device", "Cell", "Run"] + sorted(config_keys) + GLOBAL_COLS +
            ["g_total_computed", "t_total", "r_total", "volt_mv", "duration_ms", "is_outlier"])
    with open(OUT, "w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=cols, extrasaction="ignore")
        w.writeheader()
        for r in rows:
            w.writerow(r)

    print("rows written      : %d" % len(rows))
    print("cells with no data: %d of %d" % (missing_cells, len(queue)))
    print("outliers flagged  : %d" % sum(1 for r in rows if r["is_outlier"]))
    print("output            : %s" % OUT)


if __name__ == "__main__":
    main()
