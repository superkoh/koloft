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
keeps the program it started on. A machine reached over SSH gets the version the tab on the
Mac runs (ADR-0039). Tabs opened there before and after a new tested version share the one
Codex folder on that machine, so one tab at a time installs its version and starts its
server. On the Mac each version lies in a folder of its own, since two Kolofts with other
tested versions can share one userData (ADR-0004) and a tab may still be starting on the
version before; a version that no process holds open and that no running Koloft has used for 1 day is
removed. Each running Koloft marks the copy it points to every hour and at each tab start. The code is shared by all agents (`OwnCopy`): an agent gives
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
updates off.
**Rejected**:
- Updating the person's own install: Homebrew cannot give the tested version, the three ways
  each need their own code, and a killed npm or Homebrew run leaves the person without Codex.
- Running the newer of the two: then the tested version is not what most people run, since
  Homebrew's is newer on most days.
- One folder that the installer updates in place: it removes a release no process runs yet,
  under a tab that is about to start it.
- A folder per version on a machine over SSH too: more to clean up there, and taking turns
  was enough.
- Taking a changed text of `claude doctor` for "all is well": then a tab could open on a
  question that skips the person's whole settings file. When it cannot be read, a newer one of
  theirs runs.
- Waiting for the download before the first tab starts: 171 MB on a slow line is minutes.
