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
version before; after a download, a version that no process holds open and that Koloft has not
looked at for 7 days is removed. The code is shared by all agents (`OwnCopy`): an agent gives
the command that fetches one version and the program file that is there once it is complete,
since not every agent has an installer that takes a version. The tested version is asked for
each time, never kept.
**Rejected**:
- Updating the person's own install: Homebrew cannot give the tested version, the three ways
  each need their own code, and a killed npm or Homebrew run leaves the person without Codex.
- Running the newer of the two: then the tested version is not what most people run, since
  Homebrew's is newer on most days.
- One folder that the installer updates in place: it removes a release no process runs yet,
  under a tab that is about to start it.
- A folder per version on a machine over SSH too: more to clean up there, and taking turns
  was enough.
- Waiting for the download before the first tab starts: 171 MB on a slow line is minutes.
