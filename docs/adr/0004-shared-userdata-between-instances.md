# 0004 Startup never wipes files that other Koloft instances share

**Constraint**: several Koloft installs can run at once on one userData folder (two dev
runs from different checkouts, or the installed app next to a release build of a
worktree under test), and a peer may have been running for days.
**Decision**: startup never wipes the shared folders. Each install writes its own
statusline wrapper, named by a hash of its binary path, and deletes a wrapper only when
the binary baked into it is gone from disk. Registration and pick files are deleted only
once they are older than a fixed age. A tab's marker files (`<tab>.answerable`,
`<tab>.conductor`) live as long as the tab, so they are deleted at startup only when the
process whose pid is in the tab id is no longer running: the terminal host the tab lives in
(ADR-0062), or the instance itself where there is none.
**Rejected**: one shared `run.sh` — the last instance to write it wins, and when that
build is deleted every other instance's statusline goes blank. Wiping at startup, or
pruning wrappers by age, deletes files a live peer still uses.
