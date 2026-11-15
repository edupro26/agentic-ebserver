# Re-run backlog

Cells that must be collected again. Machine-readable copy: `ebserver/rerun_queue.json`
(504 experiment objects, same schema as `experiments_queue.json` — drop it in as the queue
when you are ready to run it).

Last updated: 2026-08-25

## Summary

| App | cells | runs | why |
|---|---|---|---|
| YT  | 216 | 3240 | brightness-zero |
| WPP | 144 | 2160 | full re-run (broken WhatsApp UI) — includes its 48 brightness-zero |
| IG  |  72 | 1080 | brightness-zero |
| TT  |  72 | 1080 | brightness-zero (excluded from the current run, never attempted) |
| **Total** | **504** | **7560** | |

## Cause 1 — brightness-zero (408 cells, all apps)

`Util.setBrightness` writes `0` for `Bright.ZERO` but asserts the readback equals
`Math.max(0, 1)` = **1**. The platform's clamp from 0 to 1 is asynchronous, so when the value
settles at `0` all six retry attempts fail and the cell is skipped with `FAILED-setup.txt`.

**Fix before re-running**, otherwise these fail again identically:

```java
if (actual == wanted || (brightness.value == 0 && actual <= 1)) return;
```

## Cause 2 — WhatsApp, all 144 cells

WhatsApp auto-updated on 2026-08-21 (v2.26.32.83). A post-update dialog sat in front of the
chat list, so `WhatsAppTest` could not find a chat row and aborted after ~14 s. Every run from
04:14 to 10:18 on 2026-08-25 failed — 1109 runs, correctly marked `FAILED-<n>.txt`.

It started working at 10:18 once the dialog was dismissed, but only 12 runs were captured, so
the whole app is being re-run rather than patched together.

**Before re-running:** open WhatsApp by hand and clear any dialog, and check what sits at the
top of the chat list — the test messages go there. ~2160 messages will be sent.

## Not in this backlog

- **FlashlightTest** — never queued (the live queue was generated before it was added to
  config). Run separately, as already done.
- The 45 WhatsApp cells never reached: they are part of the 144 above.

## Prerequisite for any re-run

`UIModule.js` has **no resume logic** — it runs the whole queue from index 0 and overwrites
whatever is on disk. Add a skip for cells that already hold `batterystats-15.txt` (or a
`FAILED` marker you want to keep) before starting, or the re-run will trample good data.
