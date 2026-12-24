# A `/fork` copy gets its own row (#14)

In Claude Code, typing `/fork` makes a copy of the conversation that keeps running **in the
background**, on a service Claude Code runs itself. The window stays on the original. Koloft
does not show that copy: it has no row, no mark when it asks something, and no button to stop
it. This page says how it would show.

Nothing here is built. The pictures are in `mockups/14/index.html`. An independent reader checked
this page against the code; what it found is folded in.

## What the owner sees

```
  ws-a
  ▌ Fix the login form                 ← the session `/fork` was typed in
    ▌ ⑂ try it with a cookie       ●   ← the copy, one step in, asking for a yes
      main · in the background
      Bash: npm test
```

| Case                                        | Today                                                                                                                         | After                                                                                                                                                             |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/fork try it with a cookie` in a Claude tab | a line in the terminal, nothing in the sidebar                                                                                | within a few seconds a row under that session, with the title Claude gave the copy                                                                                |
| The copy works                              | nothing                                                                                                                       | the row's bar breathes like any working row; its second line reads `main · in the background`                                                                     |
| The copy asks for a yes, or a question      | nothing: it waits until someone happens to look                                                                               | the row turns amber with what it asks, the red dot, the bell counts it                                                                                            |
| The copy finished its turn                  | nothing                                                                                                                       | the row rests, with the hollow ring until it is opened                                                                                                            |
| Click the row                               | no row. Picking the copy in Restore session opens a tab that ends at once with an error line from Claude (#4004)               | a tab opens on the copy, live, where it is                                                                                                                        |
| Close that tab                              | –                                                                                                                             | only the tab closes; the copy goes on and its row stays                                                                                                           |
| Right-click ▸ Stop                          | –                                                                                                                             | Claude ends the copy, and the screen of a tab open on it; the row becomes an ordinary resting row that a click resumes                                            |
| Close the first session "for good"          | its worktree is deleted under a copy still working in it                                                                      | refused with a line that names the copy, as for any session still open in that worktree                                                                           |
| Quit Koloft, open it again                  | the copy went on, unseen                                                                                                      | the copy went on (it is not Koloft's process); its row is back                                                                                                    |

No new screen, setting, icon or colour. The row is today's row, nested the way a session
started by another one already is. The new words:

- `in the background`, where a row says `exited (code 1)` today
- `Waits for its first message`, for a bare `/fork`
- the menu lines `Open` and `Stop`. The menu of a copy is `Open` (`Close` when a tab is open on
  it), `Reveal in Finder`, `Copy session ID`, `Stop`. `Remove from list` comes back once it is
  stopped.

The copy sits under the session it was made from. After a `/clear` in that tab the old session is
no longer listed, so the copy then stands on its own in the workspace.

## The one question

**Which background sessions get a row?**

1. **Copies made with `/fork` (recommended).** What shows up is what the owner made from a row
   they can see, and it has a clear place: under that row. Cost: a background session made
   another way (`claude --bg` in a terminal, `/background`) still shows only in Claude's own list.
2. **Every Claude background session in the workspace's folder.** Nothing is missed. Cost: rows
   the owner did not make from Koloft turn up unasked and with no session to sit under, and
   Claude's own empty spare sessions turn up with them.
3. **Leave it as it is.** Nothing to build but the fix for #4004. Cost: a copy that asks for a yes
   waits with nobody told.

## Each kind of tab

| Kind                                    | After                                                                                                                                             | Why                                                                                                                                                                                                                |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Claude Code, this computer              | as above                                                                                                                                          | –                                                                                                                                                                                                                  |
| Claude Code, over SSH                   | the same, a little later: about 5 s while a tab is open on that machine, up to 20 s when none is                                                  | the copy runs on that machine, and Koloft asks each machine at those intervals (`src/main/remote/sync.ts`)                                                                                                         |
| Codex, this computer and over SSH       | no change                                                                                                                                         | `/fork` moves the tab itself to the copy (`thread/fork` in the same server, Codex ledger §2). Nothing is left running in the background; a thread left while still at work already keeps its row                    |
| Antigravity, this computer and over SSH | no change                                                                                                                                         | `/fork` moves the tab to the new id in the same process (Antigravity ledger §9). The conversation it left losing its row is #1380                                                                                   |

## How it knows

Claude Code writes it all to files; no screen reading, no model call. Measured on 2.1.358, on a
Mac and on Linux, one run each:

| What Koloft needs           | Where it is                                                                                                                   |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| A copy runs, and its title  | `~/.claude/sessions/<pid>.json`: `kind: "bg"`, `jobId`, `name`                                                                |
| Which session it came from  | `~/.claude/jobs/<jobId>/state.json`: `forkParentSessionId`                                                                    |
| Working, resting or asking  | `status` in the first file: `busy`, `idle`, `waiting`                                                                         |
| What it asks                | `needs` in the second: `approve Bash: npm test`, `answer: Which colour? (Red · Blue)`, `send a prompt to start`                |
| It is gone                  | its file in the first folder is gone, or its process is. The second file stays behind, so it never counts as "running"        |

- **This computer:** a look of its own every 2.5 s. The look Koloft already takes at running
  processes stops when no local Claude tab is open, and that is exactly when a copy may be left
  alone. A process is checked against its start time once, when its file first appears.
- **Another machine:** one more piece in the regular report (`heartbeatPieces`), so no extra
  connection; the piece prints those two files for live copies only. No report means "not known":
  the row stays as it last was, never "stopped".

A conversation the owner moved to the background with ← (it is the same row, #3128), one moved
with `/background`, and Claude's empty spares have no `forkParentSessionId`. One rule leaves
them all out.

## Opening one

`claude --resume <id>` is refused while the copy runs once any of the options Koloft passes is on
the line. `claude attach <jobId>` works, here and inside tmux. So for a live copy the tab runs
`attach` in place of `--resume`; for a stopped one it resumes as today.

An attached screen sends Koloft no report of its own. So the tab is tied to the copy when it
opens, as a remote tab that joins a running session is today (`attachTo` in `backend.ts`; new for
a tab on this computer), and its state keeps coming from the two files above.

Ctrl+C twice in that tab lands on Claude's own list of background sessions, not on a shell. The
copy goes on. That is Claude's doing and stays.

## A copy speaks in another tab's name

The copy runs with the hooks of the tab it was made in. Two things follow today, seen or not, and
both have to be settled for a row to be right:

- **Its hooks act for that tab.** A reminder Koloft leaves for the first session can be taken by
  the copy when the copy stops, and a copy's question can be handed on as the first session's.
  Fix: the hook script compares its own session id with the tab's, and for any other session it
  only leaves the reminder and the question alone. Claude then asks on the copy's own screen, and
  the row says so.
- **Its `koloft` commands act for the tab that first started Claude's background service**, which
  may be a third one (measured: a copy made in tab B carried tab A's `KOLOFT_TAB_ID`). That is
  #4006 and is not solved here.

## What a copy's row does not have

- **Account.** A background session may run on another sign-in than the tab it came from (Claude
  ledger §5), and nothing says which. No account is shown.
- **Keep running.** The copy already outlives Koloft, but not a restart of the computer. Offered
  again once it is an ordinary session.
- **Answering from Discord, to-dos, and the "you stopped, ask the owner" reminder.** The owner is
  told that it asks; the answer is given in its tab.
- **Memory shown on the row**, while it has no tab.

`koloft session list` shows a copy with its state. A message to it needs a tab open on it.

## If `/fork` is refused

Claude Code sometimes refuses `/fork` to a tab signed in by a token, on a machine whose saved
login belongs to another organization (Claude ledger §5). Then no copy exists and no row comes.
Koloft cannot change that.

## Code

About 550 lines in `src`, no new setting. Nothing to carry over: rows appear for copies that
already run when the new version starts.

| Where                                                                                | What                                                                                                                                                          |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/agents/claude/main/backgroundCopies.ts` (new)                                   | read the two files here and from a machine's report, keep the list, say when it changed                                                                       |
| `src/agents/claude/main/machineTmp.ts` or beside it                                  | the piece for a machine's report                                                                                                                              |
| `src/agents/claude/main/claudeSessionStore.ts`                                       | a listed copy counts as kept, so it stays as a resting row afterwards                                                                                         |
| `src/agents/claude/main/backend.ts`, `claudeLaunch.ts`                               | `attach` for a live copy, tie the tab, Stop                                                                                                                   |
| `src/agents/claude/main/claudeHooks.ts`                                              | the hook leaves alone what is meant for the tab's own session                                                                                                 |
| `src/core/agent/sessionBackends.ts`, the Codex and Antigravity backends              | one new method, "stop this session that runs with no tab"; the two others answer that they have none (an optional method is not allowed)                      |
| `src/shared/types.ts`                                                                | on a row: its parent, and `background: { status, asks }`. Not `running`, which would make it read as a lost tab and offer Force Close                         |
| `src/main/index.ts`, `src/preload/index.ts`                                          | the Stop call; closing a session "for good" counts a live copy in its worktree                                                                                |
| `src/plugins/sessions/main/attention.ts`, `workspaces.ts`, `placedRows.ts`           | dot, ring and bell for a row with no tab (today only for Codex threads); a parent given by the row itself; its state in `koloft session list`                 |
| `src/renderer/src/components/WorkspaceSidebar.tsx`, `src/renderer/src/sessionRows.ts`, `palette.ts` | the bar, the two lines, the menu; the same state in ⌘P                                                                                         |

The field on the row names no agent, so another agent with background sessions can fill it.

## Not checked

- That the changed-files list of an attached tab fills as usual (it reads the conversation's
  file, which the copy writes).
- That the row keeps the same title after Stop (then it comes from the conversation's file).
- That a restart of the computer ends every copy.
- What `needs` says for a plan that waits for a yes.
- Scheduled jobs, the question asked on quit, and removing a workspace were not read for a row
  that works with no tab.
