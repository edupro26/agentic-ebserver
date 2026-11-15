# Analysis notes — what to look at, and what to distrust

Written 2026-08-16 after validating the pipeline on a Pixel 10 Pro (Android 16 / API 36,
Tensor) with the Meross plug cutting mains power. Numbers below are measured, not estimated.

---

## 1. What each run produces

Per run `N`, in `experiment-results/<app>/<device>/<test>/<params…>/`:

| File | Source | Use it for |
|---|---|---|
| `perfetto-N.pb` | ODPM hardware rails | **Primary energy metric** |
| `batterymanager-N.csv` | `/sys/class/power_supply` coulomb counter, 1 Hz | Independent cross-check |
| `batterystats-N.txt` | Android's software model | Per-component attribution |
| `procstats-N.txt` | Process stats | Process lifetime context |
| `meminfo-N.txt` | `dumpsys meminfo` | Memory of the instrumentation process |
| `FAILED-N.txt` | ebserver | **If present, exclude the run** |

`FAILED-N.txt` only appears when the test failed or a dump came back empty. Check for it
before anything else — a failed run still writes a full set of plausible-looking files.

---

## 2. Which number is "the energy"

**Use `power.VSYS_PWR_VBATT_uws` from the Perfetto trace.** It is the total battery rail,
measured by on-device hardware, in cumulative microwatt-seconds.

```sql
-- average power over the trace, in mW
select (max(value)-min(value)) / ((max(ts)-min(ts))/1e9) / 1000.0 as avg_mW
from counter c join counter_track t on c.track_id = t.id
where t.name = 'power.VSYS_PWR_VBATT_uws';
```

Decode with `trace_processor_shell` (Perfetto release `windows-amd64.zip`):
`trace_processor_shell.exe -q query.sql perfetto-1.pb`

Rails worth grouping: `%DISP%` (display), `%VDD_CPU%` (three CPU rails — sum them),
`%VDD_GPU%`, `%wifi.bt%`, `%modem%`/`%radio%`, `%TPU%`.

---

## 3. How the three sources actually compared

Two runs of `YouTubeTest#play_video`, s15/highest, brightness-half, airplane-on:

| Source | Run 1 | Run 2 | vs Perfetto |
|---|---|---|---|
| Perfetto VBATT | 1915 mW | 1970 mW | — |
| batterymanager | 1761 mW | 1887 mW | −8% / −4% |
| batterystats `Discharge` | 1364 mW | 1796 mW | −29% / −9% |
| batterystats component sum | 992 mW | 1203 mW | −48% / −39% |

Perfetto and batterymanager are independent hardware paths and agree within **4–8%**. Most
of the residual is window mismatch (see §5).

Per component (run 2), software model vs hardware rails:

| Component | batterystats | Perfetto | Δ |
|---|---|---|---|
| display | 333 mW | 338 mW | −1% |
| cpu | 356 mW | 346 mW | +3% |
| modem/radio | 28.5 mW | 28.0 mW | +2% |
| gpu | 18.4 mW | 19.2 mW | −4% |
| tpu | 0.47 mW | 0.5 mW | ~exact |
| **wifi** | **124 mW** | **77 mW** | **+61%** |

Android's model is within a few percent on everything except wifi, which it consistently
over-attributes by ~60%. Do not report wifi energy from batterystats.

---

## 4. Things that will mislead you

**`Discharge:` is quantized.** It reported exactly `5.00 mAh` for two runs of different
length (58 s and 44 s) with genuinely different energy (4.68 vs 4.95 mAh). At 15–40 s runs it
carries almost no information. Do not use it as an energy metric.

**Component sums only reach ~50–60% of total.** Not an error: batterystats attributes only
app-visible subsystems, while VBATT includes DDR, LDO rails, infra and always-on sensing.
Use components for *ratios between components*, never as an absolute total.

**`power_mw` was wrong by 1000× before 2026-08-16.** It was computed as
`currentUa * voltageUv / 1e12`, which yields watts under a header saying milliwatts. Fixed to
`/1e9`. **Any `batterymanager-*.csv` collected before this date has power figures 1000× too
small** — the raw `current_ua` and `voltage_uv` columns are fine, so old files can be
recomputed rather than discarded.

**Sign convention:** negative `power_mw` means discharging. Take magnitude before integrating.

**Perfetto produced nothing before 2026-08-16.** The config was pushed to
`/data/local/tmp/`, which the `traced` daemon cannot read (errno 13). Any run before that
date has no `perfetto-*.pb`. Config now goes to `/data/misc/perfetto-configs/`.

---

## 5. Known methodological wrinkle

The three sources do **not** cover the same window:

- `batterymanager` brackets only the test function
- `perfetto` likewise, but starts/stops slightly differently (38.8 s vs 41.2 s observed)
- `batterystats` runs from the previous `--reset` through the dump, so it **includes
  `setupGeneralParameters` and teardown**

That is most of the run-1 discrepancy above (58 s batterystats window vs 41.5 s polling).
When comparing across sources, prefer average power over total energy, and treat any
cross-source delta under ~10% as window artefact rather than signal.

---

## 6. Validity checks before trusting a batch

1. **No `FAILED-N.txt`** anywhere in the tree.
2. **`perfetto-N.pb` is non-trivial** (~45 KB for a 40 s run). Zero or missing means tracing
   failed.
3. **`batterymanager-N.csv` has varying `current_ua`.** If every row is identical the reading
   is synthetic — that is what an emulator produces (constant 900000 µA / 4.5 mW).
4. **Device was actually on battery.** `batterystats-N.txt` should say `status: 3`
   (discharging), not 2/5. ebserver now waits for this (`On battery after Ns` in the log) —
   the Meross cut takes ~20 s to reach the battery service.
5. **Not thermally throttled.** Brightness is capped once `Thermal Status ≥ 1`; requested 255
   silently became 89 at ~39 °C skin temperature. `Util.setBrightness` now fails loudly, but
   older data predates that check. Suspect any brightness-full run taken after a long batch.
6. **Battery saver actually engaged** for `saving-on` cells. Android refuses to enter it while
   charging; `dumpsys power | grep "Times full enabled"` should increment.

---

## 7. Emulator data is not energy data

An AVD reports `Discharge: 0 mAh` always and a constant 4.5 mW from `batterymanager`, and has
no ODPM rails. Use emulator runs to validate orchestration only — never mix into the dataset.

---

## 8. Open items

- `--checkin` as an additional batterystats file. The prose format is **locale-formatted** —
  this device emits `(100,0%)` with a comma decimal separator, which will break a naive
  parser. `--checkin` is stable and ~⅓ the size.
- `full-wake-history` to get named wakelocks (`+wake_lock_in=u0a201:"*launch*"`) instead of a
  bare `+wake_lock` flag. Resets on reboot, so it needs enabling per session.
- Align the batterystats reset with the polling window (see §5).
- `UtilManual#refresh_NorR` / `#refresh_DynR` fail on Android 16 (Settings UI layout changed).
  ebserver never invokes them, so this only matters if you start using that class.
