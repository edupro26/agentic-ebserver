---
description: Run ebserver
---

Run ebserver from `ebserver/ebserver/`. Only `src/configUI/config.json` may be edited.

## Before starting

1. Run `adb devices`. If no device is connected, stop and tell the user.
2. If `experiments_queue.json` exists, ebserver loads it instead of regenerating it. Delete it when `config.json` is newer.
3. If `experiment-results/` exists at the repo root, ask the user whether to delete it. Without a delete, cells that already have all their runs are skipped.

## Command

```sh
cd ebserver/ebserver && node src/ebserver.js -ui --no-meross
```

Run it in the background with output going to a log file. Check that the log shows "EXPERIMENT RUNNING..." before saying it started. Add `-i` to rebuild and install the apps, which is slow.

## After

Report how many runs were collected and whether any `FAILED-N.txt` files exist.
