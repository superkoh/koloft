# 0061 Terminals live in a host process of their own, not in Koloft's main process

**Constraint**: a program in a terminal dies with the process that opened the terminal
(PLATFORM§41), so while Koloft itself opens them, nothing can keep a session, its
background tasks or a Workbench shell running across an update or a crash. The owner
wants that (every kind of local tab, and shells).
**Decision**: Koloft starts one terminal host (`src/main/terminals/hostProgram.ts`), run
by the shipped Node (ADR-0059), and asks it over a socket pair to open every terminal on
this Mac. The host only opens, reads, writes, resizes and hangs up; what a terminal's
text means stays in Koloft. Today the host still ends with Koloft: when the socket
closes, for a quit or a crash, it hangs up every terminal, kills what ignores that after
the grace, and exits; at a quit Koloft waits for it, since a session reopened while its
old agent still lives is refused. The host sits at Koloft's own priority (ADR-0042):
every key and every line of output goes through it. When
Koloft is too busy to read, the host keeps each terminal's output in a line of its own
and sends from them in turns: one line for all would make a key typed in one tab wait for
another tab's flood, and pausing the terminal instead loses the last words of a program
that exits while paused (PLATFORM§29). A line is still paused at 1 MB, to bound memory, so
a program that exits right there while Koloft is stuck can lose about its last 1 KB. It is one file built on its own,
because the shipped Node cannot read inside `app.asar`, and it stays out of
`app.asar.unpacked`: node-pty turns the first `app.asar` in its own path into
`app.asar.unpacked`, so from there it looks for `spawn-helper` in a folder that is not
there (PLATFORM§29).
**Rejected**: a tmux on this Mac — a second terminal emulator between the agent and the
screen, which today's local tabs do not have. Electron's `utilityProcess` — it ends with
the main process (PLATFORM§70), so it could never outlive Koloft. A socket file any
program could connect to — not needed until a second Koloft has to find the host.
