# 0062 Terminals run on in their host while no Koloft is there, and the next Koloft takes them back

**Constraint**: an update, a restart or a crash must not cut a session, its background
tasks or a Workbench shell on this Mac. A program in a terminal lives as long as the
process that opened it (PLATFORM§41), so the terminal host (ADR-0061) has to outlive
Koloft, be found by the next one, and hand it what lets a tab go on: its screen, its
pass (ADR-0052) and the address of its browser control (ADR-0008). Whoever gets those can
type into the owner's agents, so a program that only looks like Koloft must get nothing.
**Decision**: once its Koloft is gone, a host keeps the terminals that asked for it
(`outlivesKoloft`) and hangs up the rest. It listens on `<userData>/terminal-hosts/<its
pid>.sock`, in a 0700 folder, and speaks TLS with a shared key only (PLATFORM§95): both
ends prove they hold the key before either says a word, so neither a false Koloft nor a
false host learns anything. The key is random, one per install, and is kept where Koloft keeps
account secrets, sealed by the login Keychain, never in a plain file. It is never taken from
the old plain Keychain entries the other secrets are moved out of (ADR-0001), which any program of
the owner's can write, and it carries a mark no moved secret may have, so no program
can plant a key of its own. What Koloft knew of a tab
is a note in the host's memory, gone with the tab. A holder file says which Koloft has a host, but only the host's own answer counts, and a
host names its own pid over the proved link, since any program of the owner's can write or
rename those files. Closing the link means "keep them"; only
SIGTERM to the host means "end them all", so a crash can never be read as an order to stop.
When the owner picks "Stop all & quit", an older host that is not taken back yet gets that SIGTERM
too; a quit that asked nothing leaves it, since its sessions were in no question.

What an older host and a newer Koloft say to each other is fixed for good, since that is
the pair every update makes: a field or a message may be added, none may change its
meaning or go, and each side skips what it does not know. Koloft never checks a running
host against the files of its own bundle; that check is for a host it is about to start
(ADR-0060). A host that does not answer within ten seconds is killed and its sessions are
resumed as after a restart, once their old processes are gone.
When the key cannot be read, a host that still runs is left alone, and the key is not replaced:
its work goes on, and the next launch may read the key again. A tab whose launch line was not typed
yet is not taken back, since only the Koloft that is gone knew the line.

While terminals are being taken back, the window is sent no list of sessions. A list that lacks
some of them can reach the window after the reply that names every tab, and the window reads a
session missing from the list as one that ended.

With no Koloft there, a session whose agent finished its turn and left nothing running,
and a shell that runs nothing, are stopped after 30 minutes of rest. One that waits for
an approval or an answer, or has a command running, stays. The host leaves a file named after a
tab it stopped this way, so that a scheduled run that had finished is not told to carry on. As
long as anything is kept and "Keep Mac awake" is on, the host holds off idle sleep. How an agent's log
says "at rest" comes from the agent's own folder as two patterns, so the host names no agent.
An agent whose rest only its own protocol can tell hands the host a listening instead: an
address, a header, what to say once and what to ask at each look, and which answer to each
question means rest. The host holds that connection while the tab lives, so the agent's
server keeps what it would drop once no client follows it, and the tab rests only while
every answer says so.

Codex on this Mac runs its app-server apart from Koloft, on `127.0.0.1` behind a token that
lives only in Koloft's memory and in the host's note of the tab, never in an argument or a
file. The shell that starts its screen ends that server ten seconds after the screen ends,
whoever ended it, so a tab the host stops or hangs up leaves no server behind.

Folders and files in `/tmp` and userData that belong to a tab carry the pid of its host,
not of the Koloft that made them: that is the process whose end makes them left over
(ADR-0004).
**Rejected**: one host for good, handed from version to version — it would run old code
for months; each Koloft starts its own host for new tabs, and an older host ends with its
last terminal. Checking the peer's code signature instead of a key: a socket gives a pid, which
may be another program by the time it is looked up, and a build with no developer
signature has none. A key in a 0600 file: every program of the owner's can read it.
Version numbers in the handshake: with only additions there is nothing to compare.
Keeping the local `ssh` of a tab on another machine: its agent runs in that machine's tmux and
goes on anyway, and a kept `ssh` would hold a connection nobody looks at, through sleep and
a change of network, to save the reconnect that reopening does today. Codex's app-server on
a Unix socket: on that transport Codex lets any client in, token or not (CODEX§47).
A guided connector setup: what it was setting up is known to its Koloft only, so its tab ends
with Koloft. Git credentials while no Koloft is there: the host would have to hold secrets.
**Cost taken**: macOS lists Koloft under "Allow in the Background", shows one notification of
its own the first time, and ends the host when the owner turns that switch off (PLATFORM§96).
macOS does not let Koloft read the switch, so quitting asks the same question either way; a
host told to end within seconds of Koloft leaving writes that down, and the next Koloft says
so and offers the settings page. The update that brings this in still ends every session once,
and the one that brings in Codex on this Mac ends every Codex session once more.
