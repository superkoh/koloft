# #1586 resume timing

`resume-timing.spec.ts` (copied into `test/e2e/` to run, through `npm run test:e2e`, so in the
test VM: 15 CPUs, 24 GB) seeds a 0 MiB and a 20 MiB Claude transcript, then clicks each history
row and measures in the page from the mousedown to the fake claude's `session <id>` line in the
new terminal. Each size 5 times, order alternating, once calm and once with 15 `for(;;){}` node
processes (one per CPU). It also records the longest main-thread stall during each resume
(a 5 ms interval in the main process) and, in the timeline runs, when the fake claude process
started (its call log `ts`).

## Medians (ms)

| build | condition | 0 MiB | 20 MiB | gap |
|---|---|---|---|---|
| main (b6354dc) | calm, load 1.3–2.8 | 255 | 521 | 266 |
| main (b6354dc) | hog, load 4–12.5 | 531 | 818 | 287 |
| main, timeline run | calm | 273 (fake starts at 228) | 521 (fake starts at 482) | 248 |
| fix (perl in the shim) | calm, VM just started, load 13–27 | 275 | 296 | 21 |
| fix (perl in the shim) | hog, load 12–17 | 525 | 548 | 23 |

The longest main-thread stall was 4–15 ms in every run (one 50 ms outlier with the fix under the
hog, on a 0 MiB resume), so the catch-up in `SessionTracker.bind` does not block the main thread:
it already awaits a file read between its 256 KiB chunks. The whole gap sat before the claude
process started: the shim's `advisor_off_on_fable` read the full transcript with `grep -o` twice
(the seeded transcript has no `modelId` record, so the second grep ran too).

## The shim's read alone (this Mac, `grep-vs-perl-bench.mjs` on `make-20mib-transcript.mjs` output, ms, 5 runs)

| way | ms |
|---|---|
| `grep -h -o '"modelId"…' \| tail -n 1` (today, one grep) | 132–145 |
| second grep alone (`"message":{"model":…`) | 138–147 |
| `LC_ALL=C grep -F` first | 94–102 |
| `awk` with `index` | 238–295 |
| `perl -ne 'while (/…/g) …'` (the fix, both patterns in one pass) | 16–27 |
| `cat` | 7–12 |

## Raw rows, main

```
calm small 258 253 254 264 255   big 528 516 542 521 512
hog  small 531 513 543 574 504   big 771 817 838 831 818
```

## Raw rows, fix

```
calm small 259 282 275 273 283   big 276 311 299 296 270
hog  small 526 525 590 463 449   big 558 548 523 454 596
```
