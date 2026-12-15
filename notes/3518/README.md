# Issue 3518 probe: does a fresh session's first turn land on disk before Koloft binds?

Claude Code 2.1.347, model haiku, launched the way Koloft launches a session with a task:
`claude --settings <tab hook settings> --session-id <new id> --model haiku -- "<task>"`
in a pty, with Koloft's real hook script and the same hook settings Koloft writes for a tab
(a scratch hook folder and a made-up tab id, so the running app never saw it). The task was
"Reply with the single word: ok". A 1 ms poll recorded when the SessionStart line reached the
tab's `.status.jsonl` and when each transcript line reached disk.

## Short answer

```
0 ms      SessionStart hook writes its line      <- Koloft binds after it has read this
+15-80    the prompt line's own timestamp
+190-310  the prompt line reaches disk           <- bind later than this: the first turn is never announced
+870-7600 the Stop hook writes its line
+860-7700 the first reply line reaches disk (in 21 of 22 runs 53-104 ms after the Stop line)
```

- Koloft binds the tab when it reads that SessionStart line. Whether the first turn counts as
  old history depends only on how long that read takes.
- The prompt line never reached disk before the hook line: 0 of 22 runs, on the Mac and in a
  Linux container, idle or with the CPU fully loaded.
- If Koloft reads the hook line more than about 190 ms late, the prompt line is already on
  disk, stamped before the bind, and is ended silently as history. Its Stop then finds no open
  turn, and the reply that lands after the Stop opens a turn no Stop ever ends, so nothing of
  the first turn is announced and the row stays waiting (`turn-ended-probe.test.ts`, run
  against the tracker in the order measured here: bind, prompt, Stop, reply 80 ms later).
  With nothing on disk at bind the same run announces the prompt and the reply.
- How late Koloft is: its own `main-stalls.log` on a working Mac, kept for 32 days, records
  105 main-thread stalls of 200 ms or more, 24 of 1 s or more and 16 of 2 s or more (3 gaps
  over 60 s, the Mac asleep, left out). A stall only matters when it falls in the first
  fraction of a second after a launch, so this is rare (inferred, not counted), but it can
  happen in real use. Two other ways to read the hook line late were not probed: `fs.watch`
  missing the change (then the 1 s poll finds it) and a drain skipped because the tab is not
  registered yet. Koloft's own hook-to-bind time inside a running app was not measured (it
  logs no bind time).

## Mac (local tab)

| run | CPU load | SessionStart hook seen (ms after launch) | prompt line on disk | its timestamp | reply line on disk | prompt line lands after hook (ms) | reply lands after hook (ms) | dropped as history once Koloft binds later than |
|---|---|---|---|---|---|---|---|---|
| 0 | idle | 342.8 | 560.4 | 365.8 | 1446.2 | 217.6 | 1103.4 | 250 ms |
| 1 | idle | 362.9 | 549.6 | 383.8 | 1438.1 | 186.7 | 1075.2 | 250 ms |
| 2 | idle | 451.9 | 640.9 | 473.7 | 7284.3 | 189.0 | 6832.4 | 250 ms |
| 3 | idle | 363.3 | 576.5 | 392.3 | 1704.8 | 213.3 | 1341.5 | 250 ms |
| 4 | idle | 358.0 | 554.3 | 384.7 | 1496.4 | 196.2 | 1138.4 | 250 ms |
| 5 | idle | 353.4 | 556.3 | 379.9 | 7723.9 | 202.9 | 7370.5 | 250 ms |
| 0 | 45 busy procs on 30 cores | 438.7 | 735.4 | 516.1 | 1697.4 | 296.7 | 1258.7 | 500 ms |
| 1 | 45 busy procs on 30 cores | 501.3 | 729.1 | 533.3 | 1805.7 | 227.9 | 1304.4 | 250 ms |
| 2 | 45 busy procs on 30 cores | 426.2 | 674.1 | 468.1 | 1561.2 | 247.9 | 1135.0 | 250 ms |
| 3 | 45 busy procs on 30 cores | 380.2 | 640.4 | 420.1 | 1519.3 | 260.2 | 1139.1 | 500 ms |
| 4 | 45 busy procs on 30 cores | 393.3 | 644.9 | 452.4 | 1724.4 | 251.6 | 1331.1 | 500 ms |
| 5 | 45 busy procs on 30 cores | 469.2 | 690.5 | 496.3 | 1586.2 | 221.4 | 1117.0 | 250 ms |

The last column is checked at 0, 10, 50, 100, 250, 500, 1000 and 2000 ms of extra delay.

## Linux container (the remote machine's side)

Linux arm64 build of the same version, in the e2e lab's sshd image, same script
(`run-in-docker.py`).

| run | CPU load | SessionStart hook seen | prompt line on disk | its timestamp | reply line on disk | prompt line lands after hook (ms) | reply lands after hook (ms) | dropped as history once Koloft binds later than |
|---|---|---|---|---|---|---|---|---|
| 0 | idle | 745.3 | 1054.5 | 860.4 | 1906.4 | 309.1 | 1161.1 | 500 ms |
| 1 | idle | 316.0 | 524.8 | 378.9 | 1558.9 | 208.9 | 1242.9 | 250 ms |
| 2 | idle | 313.8 | 510.4 | 374.4 | 5087.3 | 196.6 | 4773.5 | 250 ms |
| 3 | idle | 301.5 | 500.1 | 355.8 | 1165.3 | 198.5 | 863.8 | 250 ms |
| 4 | idle | 405.1 | 605.4 | 471.6 | 1516.4 | 200.3 | 1111.3 | 250 ms |
| 0 | 20 busy procs | 589.3 | 828.7 | 657.8 | 1626.5 | 239.4 | 1037.2 | 250 ms |
| 1 | 20 busy procs | 334.4 | 531.9 | 406.4 | 7540.7 | 197.5 | 7206.3 | 250 ms |
| 2 | 20 busy procs | 342.8 | 533.2 | 397.9 | 1480.5 | 190.3 | 1137.7 | 250 ms |
| 3 | 20 busy procs | 345.6 | 538.3 | 406.5 | 1495.9 | 192.7 | 1150.3 | 250 ms |
| 4 | 20 busy procs | 292.4 | 490.5 | 358.6 | 7993.1 | 198.2 | 7700.7 | 250 ms |

Claude orders things the same way there. A remote tab reads the hook line through the
mirror, polled every 2 s, so it is nearly always later than these windows. A fresh remote
session already never counts its lines as history (#3382), so the result changes nothing for
remote tabs either way.

## Files

- `first-turn-race.py`: the probe. `--keychain-account` signs in with an account Koloft keeps
  in the Keychain (read into the child's env, never printed); `--stress N` runs N `yes`
  processes for the run.
- `run-in-docker.py`: the same probe in a container, with a Linux build of the CLI.
- `summarize.py`: the tables above, and `--stalls=<main-stalls.log>` counts Koloft's stalls.
- `turn-ended-probe.test.ts`: copy it into `test/unit/` and run it with vitest. Nothing on
  disk at bind: `turn-ended` carries the prompt and the reply. The prompt on disk at bind, or
  the prompt and the reply: no `turn-ended` at all, the row reads waiting.
- `results/`: one JSON line per run.
