# #1573: wheel report counters, and merging wheel reports per frame

**Short answer:** merging wheel reports that land in the same frame changes nothing for a mouse wheel or a slow trackpad
scroll. On the fastest trackpad flick it cuts the pictures Claude Code draws by about 26–33%, but Claude Code still
sends about the same bytes and scrolls the same distance, and every wheel step then reaches Claude Code later: 16–22 ms
in the middle, 30 ms at worst, measured in the app.

```
wheel event ──► xterm makes one SGR report ──► IPC to main ──► pty ──► claude reads, redraws
                (counter 1: renderer)          (counter 2: main)        (counter 3: the program / claude)
```

## 1. The counters

The old numbers (every SGR and IPC count was 0) came from a throwaway bench outside the repo. It replaced
`window.api.terminal.write` in the page, but that object comes from `contextBridge` and is frozen, so the replacement
silently did nothing and the counters never ran. No counter ever lived in Koloft's code, so there is nothing in `src/`
to fix.

The new bench, `test/e2e/wheel-merge-bench.spec.ts` (this branch only), counts at three places:

1. the renderer: a second `term.onData` listener counts every SGR wheel report xterm makes;
2. main: a second `ipcMain.on('terminal:write')` listener counts messages and the reports inside them;
3. the pty: a small fullscreen program (SGR mouse mode on, one redraw per read) logs every read and every report.

Checked against a known count: 30 mouse-wheel notches (20 down, 10 up) gave 30 reports at all three places, in the
same order and direction, every run. xterm 6 (6.1.0-beta.302) sends exactly one report per wheel event that moves at
least one line, however far the event moves (`MouseService.ts` checks only that the line count is not 0). Two more
rules there: a wheel event with Shift held sends no report, and an event under 50 px counts 0.3 of its size, which is
why 60 events of −24 px gave only 25–26 reports.

## 2. Merging in the app (hidden window, test VM, 5 runs each)

The experiment (this branch only, behind `KOLOFT_MERGE_WHEEL_REPORTS=1`): the renderer holds wheel-only reports for one
frame (16 ms) and sends them as one IPC message; input that goes through xterm's `onData` sends the held reports first.
Input written to the pty another way (paste, Shift+Enter, the ⌘ line edits, a file dropped from Files) does not, and
could land before held wheel reports: shipping this would need those paths to flush too. The bench sends only wheel
input, so its numbers are not affected.

Delay columns: the range of each run's p50 and p95 over the 5 runs, and the worst single report of all 5 runs. The
16 ms hold plus timers running late in the page make it more than 16 ms.

| gesture | merging | wheel events | reports: xterm / IPC / received | IPC messages | program reads | order kept | net lines | delay xterm → program ms: p50 / p95 / worst |
|---|---|---|---|---|---|---|---|---|
| mouse wheel, 20 down + 10 up, 40 ms apart | off | 30 | 30 / 30 / 30 | 30 | 30 | yes | 10 | 0 / 1 / 1 |
| mouse wheel, 20 down + 10 up, 40 ms apart | on | 30 | 30 / 30 / 30 | 30 | 30 | yes | 10 | 20–22 / 25–28 / 30 |
| trackpad 120 Hz, 60 × −24 px, 8 ms apart | off | 60 | 25–26 / same / same | 25–26 | 25–26 | yes | −25…−26 | 0 / 1 / 1 |
| trackpad 120 Hz, 60 × −24 px, 8 ms apart | on | 60 | 25–26 / same / same | 25–26 | 25–26 | yes | −25…−26 | 19–20 / 23–24 / 26 |
| fast flick, 60 × −60 px, 8 ms apart | off | 60 | 60 / 60 / 60 | 60 | 60 | yes | −60 | 0 / 1 / 1 |
| fast flick, 60 × −60 px, 8 ms apart | on | 60 | 60 / 60 / 60 | 30 | 30 | yes | −60 | 16–17 / 22–24 / 25 |
| burst, 40 × −24 px, 2 ms apart | off | 40 | 17 / 17 / 17 | 17 | 17 | yes | −17 | 0 / 1 / 1 |
| burst, 40 × −24 px, 2 ms apart | on | 40 | 17 / 17 / 17 | 9–11 | 9–11 | yes | −17 | 16–17 / 20–22 / 22 |

Raw rows: `app-bench-results.json`. The page's timers ran at about 11 ms in the hidden window, so "8 ms apart" was
really about 11 ms.

Run it: `npm run build`, then `npm run test:e2e -- test/e2e/wheel-merge-bench.spec.ts --reporter=line`; each row is
printed as a `WHEEL-BENCH {…}` line.

## 3. What real Claude Code does with merged reports

The open question was whether Claude Code redraws once per read or once per report. `claude-wheel-probe.py` runs the
real binary in a pty (temp HOME, fake API key, seeded 300-turn transcript, `"tui": "fullscreen"`, the env Koloft
launches it with: `CLAUDE_CODE_FORCE_SYNC_OUTPUT=1`, `CLAUDE_CODE_DECSTBM=1`; no model call, 0 tokens). It replays the
same report timings three ways and counts the frames Claude Code draws (`ESC[?2026h`), reads the screen with pyte, and
checks how far the view moved:

- **today**: one report per write, as it comes;
- **trailing**: what the branch does: hold the first report for 16 ms, send everything that came in that time together;
- **leading**: send the first report at once and open a 16 ms window; reports inside it wait for its end, and if any
  were sent then, the next 16 ms window opens straight away. So in a steady stream only the first report goes at once
  (60 reports 11 ms apart became 42 writes).

Claude Code 2.1.353, 120 × 45, 3 runs each, up and down. The delay column is worked out from the send plan, not
measured (the app's measured delay is in section 2): with trailing at 11 ms spacing, half the reports wait 16 ms and
half 5 ms.

| gesture | way of sending | writes | frames Claude Code drew (up / down) | bytes Claude Code sent | top line reached going up | added delay per report, ms |
|---|---|---|---|---|---|---|
| fast flick: 60 reports 11 ms apart | today | 60 | 73–81 / 79–87 | 64–68 KB | turn 284–286 | 0 |
| | trailing | 30 | 56–57 / 54–56 | 64–68 KB | turn 286 | 5 or 16 |
| | leading | 42 | 65–70 / 62–74 | 63–67 KB | turn 286 | 0–16 |
| trackpad burst: 16 reports 14 ms apart | today | 16 | 15 / 14–15 | 9.5–10.5 KB | turn 297 line 14 | 0 |
| | trailing | 8 | 14 / 12 | 7.6 KB up, 9.5 KB down | turn 297 line 14 | 2 or 16 |
| | leading | 15 | 15–16 / 15 | 10.0–10.2 KB | turn 297 line 14 | 0–16 |
| slow trackpad: 25 reports 26 ms apart | today, trailing, leading | 25 | 34–37 (all three) | 17.8–19.1 KB | turn 295 line 8 | 0, 16, 0 |
| mouse notches: 20 reports 40 ms apart | today, trailing, leading | 20 | 19–22 (all three) | 4.8–5.7 KB | turn 298 | 0, 16, 0 |

Raw rows: `claude-probe-results.json`. Run it: `python3 claude-wheel-probe.py <claude binary> <out.json> 3` (needs
`pyte`).

A first pass of the same probe used hand-picked writes instead of the send plans (raw rows in
`claude-probe-first-pass.json`, 3 runs; that case is no longer in the script): 20 reports in one write gave 4 frames up
and 2 down, and moved the view to turn 296 line 15, while 20 reports 40 ms apart reached only turn 298 line 11.

What this shows:

- Claude Code does not redraw once per report or once per read: 20 reports in a single write gave 2–4 frames, and a
  fast flick sent one report at a time gave more frames than reports.
- Claude Code scrolls further per report when reports come close together (first pass above). Merging two reports
  per write did not change the distance in any run.
- Merging cuts frames only where reports come faster than one per 16 ms (on the fast flick 26% up, 33% down; at 14 ms
  spacing 1–3 frames; at 26 and 40 ms none). The bytes Claude Code sends, which is what the terminal has to parse,
  stay about the same on the fast flick; on the short burst going up they dropped from about 10.3 KB to 7.6 KB.

## 4. What no bench here can answer

Whether fewer, bigger steps feel smoother or jumpier, and whether 16–30 ms more delay on each step is felt, needs a person
scrolling on a real display. The test window is hidden and never reaches the GPU compositor, the bench's wheel events
are synthetic (no real trackpad momentum curve), and the frame counts above say how much is drawn, not how it looks.
