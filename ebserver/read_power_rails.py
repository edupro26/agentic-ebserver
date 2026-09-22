"""Reads ODPM power-rail data out of the Perfetto traces the campaign captured.

Every run writes a perfetto-<n>.pb alongside its batterystats dump. Those traces carry
the Pixel's on-device power monitor (ODPM): hardware energy meters inside the two PMICs,
one per regulated supply line ("rail"), each exposing a cumulative counter in
microwatt-seconds. Unlike batterystats - which is a *model*, coefficients times
time-in-state - these are measured. On a sampled Instagram run the model accounted for
roughly half of what VSYS_PWR_VBATT actually reported (864 mW modelled vs 1693 mW
measured), so any claim about the display, the decoder or the torch belongs here rather
than in the batterystats columns.

Rails of interest on this device:
    VSYS_PWR_VBATT        whole-device draw from the battery
    VSYS_PWR_DISP_G1/G2   display (two power domains - sum them)
    VSYS_PWR_CAM_G1/G2    camera subsystem, which is where the torch LED sits
    S2S_VDD_GPU           GPU
    VSYS_PWR_WLAN_BT      wifi + bluetooth
    VSYS_PWR_MODEM        cellular modem

The traces are parsed directly from the protobuf wire format rather than through the
perfetto python package, which needs a separate trace_processor binary. Only two message
shapes matter, so a generic walk is enough:
    RailDescriptor { index=1, rail_name=2, subsys_name=3 }
    EnergyData     { index=1, timestamp_ms=2, energy=3 }

Usage:
    python read_power_rails.py <trace.pb>              one trace, all rails
    python read_power_rails.py <cell-dir> --rail DISP  median across a cell's runs
"""
import glob
import os
import statistics
import sys


def _varint(b, i):
    result = shift = 0
    while i < len(b):
        c = b[i]
        i += 1
        result |= (c & 0x7F) << shift
        if not c & 0x80:
            return result, i
        shift += 7
        if shift > 70:
            raise ValueError("varint too long")
    raise ValueError("truncated varint")


def _fields(buf):
    """Decode one protobuf message into (field_no, wire_type, value) triples."""
    out, i = [], 0
    while i < len(buf):
        key, i = _varint(buf, i)
        field, wire = key >> 3, key & 7
        if field == 0:
            raise ValueError("field number 0")
        if wire == 0:
            value, i = _varint(buf, i)
        elif wire == 1:
            value, i = buf[i:i + 8], i + 8
            if len(value) < 8:
                raise ValueError("truncated")
        elif wire == 2:
            length, i = _varint(buf, i)
            value, i = buf[i:i + length], i + length
            if len(value) < length:
                raise ValueError("truncated")
        elif wire == 5:
            value, i = buf[i:i + 4], i + 4
            if len(value) < 4:
                raise ValueError("truncated")
        else:
            raise ValueError("wire type %d" % wire)
        out.append((field, wire, value))
    return out


def rail_power_mw(trace_path):
    """Mean power per rail over the trace window, in mW.

    The meters are cumulative, so the figure is (last - first) energy over
    (last - first) time. Microwatt-seconds per millisecond is already milliwatts.
    """
    raw = open(trace_path, "rb").read()
    names, samples = {}, {}

    def walk(fields, depth=0):
        if depth > 8:
            return
        for _, wire, value in fields:
            if wire != 2:
                continue
            try:
                sub = _fields(value)
            except ValueError:
                continue  # a plain bytes/string field, not a nested message
            by_field = {f[0]: f for f in sub}
            # RailDescriptor: varint index plus a printable name
            if (1 in by_field and by_field[1][1] == 0
                    and 2 in by_field and by_field[2][1] == 2):
                try:
                    name = by_field[2][2].decode("utf-8")
                except UnicodeDecodeError:
                    name = ""
                if name and all(32 <= ord(c) < 127 for c in name):
                    names.setdefault(by_field[1][2], name)
            # EnergyData: exactly three varints (index, timestamp, energy)
            if (1 in by_field and by_field[1][1] == 0
                    and 2 in by_field and by_field[2][1] == 0
                    and 3 in by_field and by_field[3][1] == 0
                    and len(by_field) <= 4):
                samples.setdefault(by_field[1][2], []).append(
                    (by_field[2][2], by_field[3][2]))
            walk(sub, depth + 1)

    walk(_fields(raw))

    out = {}
    for index, points in samples.items():
        if len(points) < 2:
            continue
        points.sort()
        span_ms = points[-1][0] - points[0][0]
        energy_uws = points[-1][1] - points[0][1]
        if span_ms <= 0 or energy_uws < 0:
            continue
        name = names.get(index, "idx%d" % index)
        out[name] = out.get(name, 0.0) + energy_uws / span_ms
    return out


def cell_rail_mw(cell_dir, prefix, limit=None):
    """Median power across a cell's runs for every rail whose name starts with prefix.

    Rails sharing a prefix are summed within each run before the median is taken, so
    DISP_G1 + DISP_G2 is treated as one display figure rather than two.
    """
    values = []
    traces = sorted(glob.glob(os.path.join(cell_dir, "perfetto-*.pb")))
    for path in traces[:limit] if limit else traces:
        try:
            rails = rail_power_mw(path)
        except (ValueError, OSError):
            continue
        total = sum(v for k, v in rails.items() if k.startswith(prefix))
        if total > 0:
            values.append(total)
    return statistics.median(values) if values else None


def main(argv):
    if not argv:
        print(__doc__.strip().split("Usage:")[-1].strip())
        return 1
    target = argv[0]
    prefix = None
    if "--rail" in argv:
        prefix = argv[argv.index("--rail") + 1]

    if os.path.isdir(target):
        if not prefix:
            print("a directory needs --rail, e.g. --rail VSYS_PWR_DISP")
            return 1
        value = cell_rail_mw(target, prefix)
        n = len(glob.glob(os.path.join(target, "perfetto-*.pb")))
        print("%s  %s: %s mW (median of %d runs)"
              % (os.path.basename(target.rstrip(os.sep)), prefix,
                 "%.1f" % value if value else "no data", n))
        return 0

    rails = rail_power_mw(target)
    rows = sorted(rails.items(), key=lambda kv: -kv[1])
    if prefix:
        rows = [r for r in rows if r[0].startswith(prefix)]
    print("%-28s %10s" % ("RAIL", "mean mW"))
    print("-" * 40)
    for name, mw in rows:
        print("%-28s %10.1f" % (name, mw))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
