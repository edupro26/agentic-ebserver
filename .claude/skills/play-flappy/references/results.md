# Measured results and open issues

## Validated lists (Samsung S22, SM-S901B, 1080x2340)

The bar is more than 80% of the window spent playing. The lists live in the cache (see [tooling.md](tooling.md)), and these numbers hold for this phone only.

| Rate | List | Result |
|---|---|---|
| 120 Hz | `c20_50_plan.json`, 20 pipes, about 31 s | 8 of 10 runs reach 20 pipes; with restarts 99.2% (30 s, 6 runs) and 95.4% (60 s, 4 runs) playing |
| 60 Hz | `p60c_plan.json`, `FLAPPY_V=-1457`, `pipe_shift_ms=55` | 6 of 20 runs reach 20 pipes (mean about 15); with restarts 98.8% (15 s), 94.9% (30 s), 92.3% and 91.0% (60 s) playing |

Later checks, all through the injector unless noted:
- Session 3, clean injector: 120 Hz 30 s 96.8% (3 runs), 60 Hz 30 s 97.6% (4 runs).
- 2026-11-20, phone over USB, 30 s, 3 runs each: 120 Hz 100 / 100 / 90.8%, 60 Hz 100 / 89.8 / 90.1%. USB tap lateness was at most 3.4 ms, the same as Wi-Fi.
- 2026-11-30, `revalidate.py --ebserver` run by the `game-script-builder` agent over Wi-Fi: 120 Hz s30 93.1 / 100 / 100%, s15 100%, s60 96.6%; 60 Hz s30 100 / 90.2 / 90.5%, s15 100%, s60 91.4%. Worst tap lateness was 1 to 5.2 ms.
- 2026-11-30, a real ebserver campaign of the FLAPPY test (s15, s30 and s60 at 60 and 120 Hz, 5 runs each, 30 runs): no run failed. ebserver does not log the test's own playing share, so that number only comes from `revalidate.py`.

## Known weaknesses

- 60 Hz lists die at repeating places (tau about 5.4, 9.7 and 23.2 s, which are pipes 2 to 3, 5 and 14 to 15), probably at tight transitions. A planner that handles transitions is the next lever; more `ilc.py` iterations will not help. The restart logic absorbs the deaths.
- The test does not force-stop the game at the end of a run, so the game process stays alive after an ebserver campaign. Nobody has decided whether it should.

### Energy cost of the state checks (session 3)

39 kept runs of the real `FlappyTest` at 120 Hz and 15 s, with the check interval varied (never, 2 s, 500 ms, 250 ms) and BatteryManager read at 1 Hz. Mean current was 353 / 385 / 368 / 374, with a run-to-run sd of about 35 (10%). There is no dose response: the slope is 0.35 +- 0.53 per check, about 0.6% +- 0.9% of the mean at the production rate (95% upper bound about 2.3%). A check keeps the phone busy for about 100 ms. The phone's battery signals are coarse (`charge_counter` steps of about 3350 uAh, `energy_counter` unsupported), so this method cannot resolve anything below about 2%.

## Not covered yet

- A real second phone, with another chip, tap latency, refresh behaviour, notch or navigation bar. The per-phone timing defaults (flap latency, `pipe_shift_ms`, START wait) are the S22's; [rebuild.md](rebuild.md) describes the first try on a new phone.
- Other seeds. The built-in pipe gaps are for seed 42 only, so another seed needs `scripts/rebuild/ext.py` or a new course. The seed is still set by hand in the game's UI.
- 30 Hz (dropped for now; the user will come back to it), 60 Hz at 15 s with tap restart, and an automated `build_lists.py` calibration driver.
- The exploration log, with every correction, is `docs/superpowers/notes/2026-11-16-flappy-exploration.md` (git-ignored). Do not trust numbers there that are marked withdrawn.
