# 0039 A remote Codex tab runs its app-server on the machine, its screen on the Mac, and its login stays on the Mac

**Constraint**: Koloft reads every Codex tab through the frames its relay carries
(CODEX§1), so the relay must sit between the TUI and the app-server. A remote session
must outlive an ssh drop or a sleeping Mac, as a remote Claude tab does in tmux. Codex
keeps a login inside the app-server process (CODEX§16), and each Koloft launch may pick
a different account (CODEX§15, ADR-0030). A refresh token that sits on a machine can be
read by anyone with that machine's account, and Codex rotates it on use. The `koloft`
command on the machine tells Koloft its tab only through `KOLOFT_TAB_ID` in its
environment.
**Decision**: each remote Codex tab starts its own `codex app-server --listen
unix://…` on the machine (setsid, nohup), with that tab's `KOLOFT_TAB_ID`, its worktree's
port offset and its config, in one shared `~/.koloft/codex-home` that holds no
`auth.json`, so every thread on that machine sits in one place whatever account ran it.
That home's `sessions/`, `archived_sessions/`, `generated_images/` and `thread-writer-locks/` are links to those of
the machine's `~/.codex`, as each account home's session folders are on the Mac (CODEX§15), so a
session started there with plain `codex` is in Koloft's list and the other way round, and Codex
itself refuses to open one thread from both. Every start of a server there first joins what is still
apart: it gives each file a second name (a hard link) in `~/.codex`, and only once all have one puts
the link in place, so a server that is writing goes on writing the same file, and a join that broke
off goes on at the next start. A file both sides have in two versions stays twice: the newer one is
listed, the older one is kept beside it with `.older` in its name. It tries every file in a folder of
its own first: when one cannot get its second name (another disk, no right to write), nothing shows
in `~/.codex` and the list stays as it was, or a session the person deletes there would come back at
each start. The shared folders are made private to the account (0700), as Koloft's home is, because
`~/.codex` often is not. What a session there said is read by a server on a throwaway home without
the shared locks: reading never keeps the person from opening it, and also shows turns plain `codex`
took. That server also tells which model the session last ran on there, as Koloft's own home only
knows what ran through it. A
`CODEX_HOME` the person set elsewhere is not looked at, as with their `config.toml`.
The TUI runs on the Mac with `--remote` on Koloft's relay; the relay reaches the server
through `ssh … codex app-server proxy`, speaks WebSocket over that line, and after a drop
opens a new line and resumes the thread. After the TUI's `initialized` the relay signs
the server in with `chatgptAuthTokens` read from the picked account's home on the Mac,
holds the TUI's frames until `account/login/completed`, and answers every token refresh
request itself. Closing the tab ends the server; when ssh is down then, the server is
left, and its row reads running with no tab until Force Close, or a resume of that
session, ends it, since no other server can resume a thread one still runs. Quitting Koloft
to keep the work running, an update and a crash leave every server; stopping them all at
quit, and a logout, end them, those whose tab is not back yet too. A tab comes back long after
Koloft opened, and a machine may not answer, so Koloft keeps a list in userData of the servers it
left on each machine and stops by that list, never by its open tabs alone; a server whose stop was
not confirmed is stopped the next time the machine answers, before any session there joins a
server. The script that starts a server may still run on the machine when the stop arrives, so the
stop first leaves a file there and the script looks for it before and after the server starts.
A quit that asked nothing leaves a server whose tab is not back: nobody was told that its
turn may still work. Each server has a keeper beside it on the machine: a client
of its own that follows every thread the server holds, so a background command outlives
the tab's client, and that writes those threads' ids next to the server. While no Koloft
client is there and every thread rests with no command running, the keeper ends the server
after the same 30 minutes a terminal rests on the Mac (ADR-0062). Resuming a thread that a
kept server still holds joins that server; the server's `KOLOFT_TAB_ID` and pass are the old
tab's, so Koloft reads them from the server's environment as it joins and lets the old tab's
id and pass speak for the new tab. The first launch or side question on a machine in each app run ends the
servers with no live keeper, the side app-server too.
When the server dies under an open tab, nothing on the line says so (CODEX§34), so the
relay pings it every 10 s; once a new line finds no server, Koloft starts one with the
tab's own script there. A start that brings no server the relay can join is not tried again,
and neither is a fourth one within the 30 minutes a keeper waits: only a server
that crashes dies that often, while one its keeper ended as the Mac slept may be started
night after night. The tab then says "Codex on the machine is no longer running". With no
turn running, the TUI keeps its connection and the relay resumes the thread and sends a
prompt the dead server never got again, because a TUI that is cut off never sends that
prompt itself. With a turn running, the relay cuts the TUI off, because only its own
reconnect takes the lost turn off its screen.
A message Koloft sent is sent again only when the line was whole until the server died. When
the line broke first, the turn may have run to its end on the machine before the keeper ended
the server, and the message would run twice.
**Rejected**:
- The joining tab writing its id and pass to a file beside the server for the `koloft` command
  to read: an agent of another tab on the machine reads that file and acts
  as this tab (ADR-0052). The server's environment holds that pass from its start anyway.
- The TUI in tmux on the machine, like Claude: Koloft would need a relay and node on
  the machine to see the frames, and a second copy of everything CodexObservation does.
- One shared app-server per machine: one process holds one login and one environment,
  so two tabs on two accounts, or the `koloft` command telling its tab, would clash.
- `--stdio` over each ssh line: the server and its running turn die with the line.
- Keeping the Mac's TUI in the terminal host (ADR-0062) to rejoin the same tab: the
  host cannot tell from the Mac whether the machine's turn rests, so it would either hang
  the screen up while the turn works or hold a screen whose server is gone.
- Copying `auth.json` to the machine, or `codex login` there: a refresh token on the
  machine, and a sign-in per machine per account.
- Copying the sessions into `~/.codex` instead of a hard link, which would also work across
  disks: a server that has a session open goes on writing the old copy, and those lines are lost.
- A second app-server on `~/.codex` for the list alone: opening such a session in a tab still
  needs it in Koloft's home.
