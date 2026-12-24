# A `/fork` copy gets its own row (#14)

In Claude Code, typing `/fork` makes a copy of the conversation that keeps running **in the
background**, on a service Claude Code runs itself. The window stays on the original. Koloft
does not show that copy: it has no row, no mark when it asks something, and no button to stop
it. This page says how it would show.

Nothing here is built. The pictures are in `mockups/14/index.html`.

## What the owner sees

```
  ws-a
  ▌ Fix the login form                 ← the session `/fork` was typed in
    ▌ ⑂ try it with a cookie       ●   ← the copy, one step in, asking for a yes
      main · in the background
      Bash: npm test
```

| Case | Today | After |
| --- | --- | --- |
| `/fork try it with a cookie` in a Claude tab | a line in the terminal, nothing in the sidebar | within a few seconds a row under that session, with the title Claude gave the copy |
| The copy works | nothing | the row's bar breathes like any working row; its second line reads `main · in the background` |
| The copy asks for a yes | nothing: it waits until someone happens to look | the row turns amber with what it asks, the red dot, the bell counts it |
| The copy finished its turn | nothing | the row rests, with the hollow ring until it is opened |
| Click the row | no row. Picking the copy in Restore session opens a tab that ends at once with an error line from Claude (see "A bug today") | a tab opens on the copy, live, where it is |
| Close that tab | – | only the tab closes; the copy goes on and its row stays |
| Right-click ▸ Stop | – | Claude ends the copy (its tab too, when one is open); the row becomes an ordinary resting row that a click resumes |
| Quit Koloft, open it again | – | the copy went on (it is not Koloft's process); its row is back |
| The window it came from is closed | – | the copy goes on, its row stays |

No new screen, setting, icon or colour. The row is today's row, nested the way a session
started by another one already is. The new words are `in the background` (where a row says
`exited (code 1)` today), `Waits for its first message` (a bare `/fork`), and the menu lines
`Open` and `Stop`. With a tab open on the copy, the menu has `Close` in place of `Open`.

## The one question

**Which background sessions get a row?**

1. **Copies made with `/fork` from a session Koloft lists (recommended).** What shows up is
   what the owner made from a row they can see. Each has a clear place: under that row.
   Cost: a background session made another way (`claude --bg` in a terminal, `/background`)
   still shows only in Claude's own list.
2. **Every Claude background session in the workspace's folder.** Nothing is missed. Cost:
   rows the owner did not make from Koloft turn up unasked; most have no parent to sit
   under; and Claude keeps empty spare sessions of its own that must be told apart by
   guesswork.
3. **Leave it as it is.** Cost: a copy that asks for a yes waits with nobody told.

## Each kind of tab

| Kind | After | Why |
| --- | --- | --- |
| Claude Code, this computer | as above | – |
| Claude Code, over SSH | the same; the row's state arrives with the machine's next report, so up to 20 s later when no tab there is busy | the copy runs on that machine; Koloft reads it in the report it already asks for |
| Codex, this computer and over SSH | no change | `/fork` moves the tab itself to the copy (`thread/fork` in the same server, Codex ledger §2). Nothing is left running in the background; a thread left while still at work already keeps its row (Codex ledger §21) |
| Antigravity, this computer and over SSH | no change | `/fork` moves the tab to the new id in the same process (Antigravity ledger §9). The conversation it left losing its row is #1380 |

## How it knows

Claude Code writes both facts to files; no screen reading, no model call. Measured on 2.1.358
(Claude ledger §5 and §11):

| What Koloft needs | Where it is |
| --- | --- |
| A copy runs, and its title | `~/.claude/sessions/<pid>.json`: `kind: "bg"`, `jobId`, `name` |
| Which session it came from | `~/.claude/jobs/<jobId>/state.json`: `forkParentSessionId` |
| Working, resting or asking | `status` in the first file: `busy`, `idle`, `waiting` |
| What it asks | `needs` in the second: `approve Bash: npm test` |
| It is gone | its line in the first folder is gone, or its process is |

- This computer: read beside the look at running processes Koloft already takes every 2.5 s
  (`LIVENESS_SWEEP_MS`).
- Another machine: one more piece in the report each machine already sends
  (`heartbeatPieces`), so no extra connection. No report means "not known": the row stays as
  it last was, never "stopped".

Two things are left out of the list on purpose: a conversation the owner moved to the
background with ← (it is the same row, #3128) and Claude's empty spares. Neither has
`forkParentSessionId`, so one rule covers both.

## Opening one

`claude --resume <id>` is refused while the copy runs once any of the options Koloft passes
is on the line. `claude attach <jobId>` works, here and inside tmux. So for a live copy the tab
runs `attach` in place of `--resume`; for a stopped one it resumes as today.

An attached screen reports nothing to the new tab: the copy's reports still carry the name of
the tab it was made in. So the tab is tied to the copy when it opens, as a remote tab that
joins a running session already is (`attachTo` in `backend.ts`), and its state keeps coming
from the two files above.

Ctrl+C twice in that tab lands on Claude's own list of background sessions, not on a shell.
The copy goes on. That is Claude's doing and stays.

## What a copy's row does not have

- **Account.** A background session may run on another sign-in than the tab it came from
  (Claude ledger §5), and nothing says which. No account is shown.
- **Keep running.** The copy already outlives Koloft, but not a restart of the computer.
  Offered again once it is an ordinary session.
- **Answering from Discord.** The owner is told that it asks; the answer is given in its tab.
- **Memory shown on the row**, while it has no tab.

## If `/fork` is refused

Claude Code sometimes refuses `/fork` to a tab signed in by a token, on a machine whose saved
login belongs to another organization (Claude ledger §5). Then no copy exists and no row comes.
Koloft cannot change that.

## Code

About 330 lines in `src`, no new setting, nothing to carry over: rows appear for copies that
already run when the new version starts.

| Where | What |
| --- | --- |
| `src/agents/claude/main/claudeSessionRegistry.ts` | list the live copies with parent, state and ask; the same from a machine's report |
| `src/agents/claude/main/backgroundCopies.ts` (new) | keep that list, say when it changed |
| `src/agents/claude/main/claudeSessionStore.ts` | a listed copy counts as kept, so it stays as a resting row afterwards |
| `src/agents/claude/main/backend.ts`, `claudeLaunch.ts` | `attach` for a live copy, tie the tab, Stop |
| `src/shared/types.ts` | on a row: its parent, and `background: { status, asks }` |
| `src/plugins/sessions/main/attention.ts`, `workspaces.ts` | the dot and bell for a row with no tab (today only for Codex threads); a parent given by the row itself |
| `src/renderer/src/components/WorkspaceSidebar.tsx`, `sessionRows.ts` | the bar, the second line, the menu |

The field on the row names no agent, so another agent with background sessions can fill it.

## A bug today

Since the change that stopped refusing a live copy, picking one in **Restore session** starts
`claude --settings … --resume <id>`. Claude answers "That session is running in the background
… Run `claude attach …`" and exits, so the tab ends at once. Opening by `attach` fixes it with
any answer to the question above.

## Inferred, not checked

- That the changed-files list of an attached tab fills as usual (it reads the conversation's
  file, which the copy writes).
- That the row keeps the same title after Stop (then it comes from the conversation's file).
- That a restart of the computer ends every copy.
- The files were read on Linux on 2.1.358; on a Mac the same `kind: "bg"` entry and `jobs`
  folder were seen on 2.1.341, not `needs` or `forkParentSessionId`.
