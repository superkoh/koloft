# 0066 Koloft runs its own copy of an agent's tested version

**Constraint**: Koloft depends on what each agent release does, and an agent changes many
times a week. The owner wants every Mac to run the newest version Koloft was tested with.
A person installs Codex with Homebrew, npm or its own installer. Homebrew offers one
version only, most days newer than the tested one; npm and Homebrew leave no Codex at all
when they are killed half-way, and swap the files a running Codex still uses (CODEX§22).
**Decision**: Koloft keeps the tested version in a folder of its own in userData and every
new local tab runs it, also when the person's own Codex is newer, so what a tab does does
not depend on what else is on that Mac. The one exception is a Codex of the person's that is
exactly the tested version: nothing is downloaded then. A newer Codex of theirs also stays in
use while their settings hold a value the tested version stops at. The person's own install is never
touched, and `codex` in a terminal stays theirs. The first tab starts on what is there while
the download runs behind it; only a Codex below the minimum makes a session wait. A tab
keeps the program it started on. A machine reached over SSH gets the same version, in
Koloft's own folder there, and the person's own install there is left alone as here. Codex has
one folder on a machine for all versions: its tab there needs the program only while its
server starts (ADR-0039), so one tab at a time installs its version and starts its server.
Any other agent has a folder per version there too, as here, because its tab runs in that
program for as long as it is open. Claude Code starts its background sessions from the path it
was started from, so with one folder a session would go on in another version, or in the
person's own (CC§45). The start itself decides on the machine what runs, by the rules of the
Mac, and tells in the tab whenever that is not the wanted version. Antigravity covers the
whole tab with its own screen, so there Koloft shows a notice that names the machine. A
download there goes on when the line drops, and no failure of it stops a session that could
start without it. The machine checks what it can: the maker's checksum (for Antigravity the
one GitHub gives for the file, AGY§44), and on a Mac also the signature. The Linux programs
carry none, so there the checksum guards against a broken download, not against the maker's
download host (CC§45, AGY§44). On the Mac each version lies in a folder of its own, since two
Kolofts with other tested versions can share one userData (ADR-0004) and a tab may still be
starting on the version before; a version that no process holds open and that no running Koloft
has used for 1 day is removed. Each running Koloft marks the copy it points to every hour and at
each tab start. The code is shared by all agents (`OwnCopy`): an agent gives
the command that fetches one version and the program file that is there once it is complete,
since not every agent has an installer that takes a version. The wanted version is asked for
each time, never kept: a list Koloft reads can change it (ADR-0067). A copy runs only when it
carries its maker's own signature, looked at each time Koloft looks for the agent and not
once after the download, so a copy half-way through or changed later never counts. Only the
program Koloft starts is checked, not the ones it brings along: an agent may ship one of those
unsigned one day, and then nobody would get a new version.
The copies of Claude Code and of Antigravity are used only while the list names a version of
that agent for this Koloft (ADR-0067): the version built in only says what Koloft was tested
with. So the first
downloads start when the first version is listed, not with an app update, and an empty list
puts everybody back on their own. Claude Code's settings differ per project, so what the copy cannot
read is looked at in the folder of each new tab, not once for the Mac. The look runs with no
network, no new process and no writes, since the folder may be one nobody has trusted yet
(CC§44). The copy never updates itself, but plugins still do, unless the person turned
updates off. On a machine they may have done so in their shell profile, which a command over
SSH does not read. So Koloft asks the login shell there for the update switches by name, hands
each agent's own to its tab, also when the person's own program runs, and takes nothing else of that
shell's environment: the rest is the person's, may hold secrets, and would change what every
agent there sees.
A switch changed while Koloft is open counts in the next tab. On the Mac the tab itself asks the
copy whether updates are on, since its own shell has just read the profile and Koloft's reading of
it may be old. A tab over SSH reads no profile, and asking for one takes as long as that profile
does. So each start looks at the dates of the usual shell files, on a trip it makes anyway, and
waits for the login shell only when one changed, and once for each change, as a shell that hangs
would hold every tab. Otherwise it uses the last answer while the shell
is asked behind it, so a switch in another file that the profile loads can be one tab late.
The tmux server there gives each tab the environment of the ssh command that started it, which may
be days old. So a switch the login shell does not name is unset in the tab. One thing stops that:
the tab's own ssh command has the switch while the last answer knew of none. Then that answer is
the older one, and the switch may also come from sshd and not from a shell file. The PATH
from the same answer is still kept 30 minutes, since it is every agent's.
**Rejected**:
- Updating the person's own install: Homebrew cannot give the tested version, the three ways
  each need their own code, and a killed npm or Homebrew run leaves the person without Codex.
- Running the newer of the two: then the tested version is not what most people run, since
  Homebrew's is newer on most days.
- One folder that the installer updates in place: it removes a release no process runs yet,
  under a tab that is about to start it.
- A folder per version on a machine over SSH for Codex too: more to clean up there, and taking
  turns was enough.
- The Mac downloads the program and pushes it to the machine: 350 MB over the person's own line
  for each machine, when the machine can fetch it itself.
- Taking a changed text of `claude doctor` for "all is well": then a tab could open on a
  question that skips the person's whole settings file. When it cannot be read, a newer one of
  theirs runs.
- Asking the login shell of a machine for each tab and waiting: always right, but a profile that
  takes 4 s would make every tab 4 s later, and one that hangs 30 s.
- Waiting for the download before the first tab starts: 171 MB on a slow line is minutes.
