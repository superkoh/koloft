# 0044 Koloft renames a moved remote conversation's tmux session from the Mac

**Constraint**: on a remote machine a Claude tab's tmux session is named `k-<session id>`,
and Koloft reads which sessions are alive, and which one to attach after a restart, from
those names. When Claude Code moves a conversation to a new id (CC§5), no SessionStart
fires for the new id, so the hook script's rename never runs and the name keeps the
phantom start's id. Only Koloft tells a move from a `/fork` copy: it reads the
`continued-in` record at the end of the old transcript. A fork's reports carry the
parent tab's hook settings and a new id, the same shape as a moved conversation's.
**Decision**: when `followMovedConversation` follows a move on a remote tab, Koloft runs
`tmux rename-session` over ssh to `k-<new id>` and writes the new name to
`~/.koloft/tabs/<tab>.tmux`, which the tab's reconnect reads; the tab's tmux name in the
tracker changes only once that rename came back clean, and only if no other rename (a
`/clear`'s, from the hook) changed it meanwhile. Until then the tracker still holds the old
name, so a kill of that name asked for while the rename is on the wire (the tab closed in
that moment) is one command that tries the old name and, finding no session, the new one:
the session has one of the two whenever the rename lands. Sent for the old name alone it
can find no session, which tmux reports like a session already gone, and the conversation
would keep running on the machine with no tab and no error. The kill does not wait for the
rename and pick a name from its result: a rename can take on the machine and still come
back failed (the link drops, the name file cannot be written).
A `/clear` typed in a moved conversation is renamed the same way, from the Mac: its hook runs in a
background process with no `TMUX`, cannot rename, and reports an empty tmux name, which is how
Koloft knows. Any other `/clear`'s rename is the hook's, on the machine, and reaches the tracker only one mirror
pull later, so a tab's kill then tries, last, the name in the tab's `tabs/<tab>.tmux`, never
an empty one (tmux would pick a session itself: another tab's), and prints the name it
ended. Whatever renames on the machine (Claude Code's hook, Antigravity's title script)
writes the new name to that file before it renames the session, so a kill
landing between the two finds the session under the old name or under the file's. Koloft
books the session a kill ended as ended by it, and a launch of a
conversation the machine still lists waits for every kill on the wire there (any one of
them may be ending it under its new name) before choosing between attach and start. A
tab's start deletes the file, so a name left by an earlier run of that tab id never
reaches a kill. Antigravity tabs read the file in a separate ssh call first and
kill under that name, so a launch of the conversation it names waits for the kill; they
pass their tab as well, so the kill reads the file again in case a rename landed after
that read. The kills at Koloft's quit do neither. An Antigravity tab Koloft has seen no
conversation for, so still under its first `m-` name, is killed under that name alone,
with no read of the file and no tab passed: once agy's hook has renamed it to a
conversation's `k-` name, that conversation outlives the quit like any other, and the
file, read, would name it. A Claude Code session with no transcript on the machine is
killed under the tracker's name alone: a `/clear` writes the new id's transcript at once
(CC§2), so a session its rename moved has one and is kept. A first prompt sent in the
moment before agy's hook runs or Claude Code writes its transcript is cut with the
session; that moment is accepted.
A tab taken back after a Koloft restart has two such files: its own, which Koloft's rename
writes, and the one of the tab that started its session, which the agent's hook or title
script writes, since that tab's id is the one baked into the running agent. Either one can be
the stale one, whichever rename came last, and a stale name comes back as another tab's
session when that tab resumes the old conversation. So a reconnect that knows which tab started
its session (from its first attach on) trusts neither: it takes the
first of the two names, then the name the tab was sent with, whose tmux session, under exactly
that name, was started by this tab or by the tab that started its session; when none is, it
falls back to the name it read before, unless tmux says another tab started that session, and
then it attaches to nothing. A tab knows that tab from `~/.koloft/tabs/<tab>.started-by`,
and a tab's start writes its own id there first, before anything else it runs, so a tab that
started its own session does the same check: a session under its name that tmux says another
tab started is not its own, as when that tab resumed the conversation while the link was down,
however this tab's agent ended. Only a tab's first attach after a restart knows no such tab
yet, and it must reach the session the tab before it started. Its kill, last, tries the names in both files in the same order
and skips only a session tmux says another tab started, so a session whose starter tmux cannot
tell is still ended.
A conversation can also move while no Koloft is there (a `/clear` or `/branch` that waited behind
a turn), so the id saved for an open tab may name a conversation nobody runs, while the tab's
agent goes on under another `k-` name. Before a saved tab is opened again, Koloft asks tmux which
session was started by the tab that started this one's agent, and attaches to that one. It asks
tmux, not the name files, for the reason above. The tab is first bound to the conversation it
held, then makes the moves the hook lines tell, as a tab on this Mac does: what is kept under the
old id (work at rest, account, picks, the "Keep running" mark) goes along, and each conversation
left on the way gets a row, also one left by `/clear`, since nobody was there to see it go.
That name can be behind: a `/clear` in a moved conversation while no Koloft is there, or right
before it dies, is renamed by nobody. So Koloft first reads the last line of the log the agent
writes, on the machine, and when that line names another conversation and an empty tmux name, it
renames the session before it opens the tab. Not after: the tab attaches by name, and a rename
landing in between ends it. So the moves Koloft then replays from the log rename nothing, and on
a machine that first wants a password, where the tab opens before Koloft can ask, the name stays
behind: a rename there could make the tab's script miss the running agent and start a second one.
When the machine does not answer, Koloft opens nothing: opening the saved id blind could start a
second agent beside the running one. It asks again once the machine is back, or on a click.
A machine that first wants a password cannot be asked either, but there the tab itself takes the
password, so the tab's script asks tmux the same before it starts anything, and attaches.
When the rename fails (another session has that name, PLATFORM§35), the file goes back to
the name the tab's session still has, so a reconnect still attaches to it and a close does
not end the other session. Claude Code's hook puts back what the file held, as Koloft
learns a Claude tab's real name from that hook's report. Antigravity's title script
asks tmux for the pane's session name instead, as a tab's first rename finds no file to put
back. After the rename it asks once more and logs the answer for Koloft in a line of its own:
the file is no source for that, as it holds the new name while a rename that will fail is
tried, and two runs of the script may overlap. The title line itself is logged first, before
any tmux call, or a slow run could log an old state after a newer one. At the first title
line of a conversation Koloft takes the name to be `k-<id>`, all it gets from a script too
old to log the name, until the name line right after it says otherwise. So a tab with a
conversation can still have its first `m-` name; Koloft's quit leaves it running like any
other.
**Rejected**: renaming in the hook script on any report whose session id differs from the
tmux name (as the Antigravity hook does). A fork's Stop would then rename the parent tab's
tmux session to the fork's id whenever the fork's hook runs with the tab's `TMUX` (not
probed yet); the rename from the Mac, after Koloft has read `continued-in`, does not
depend on that. Also rejected: killing by the tmux session id (`$N`), kept in a file at a
tab's start. An id outlives renames, but ids start again at `$0` when the tmux server
restarts (PLATFORM§35), a tab that attaches to a running session never runs the line that
keeps it, and an id left from an earlier start of the same tab id would be tried before
the right name.
