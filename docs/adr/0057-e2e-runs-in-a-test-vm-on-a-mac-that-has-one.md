# 0057 On a Mac with a test VM, e2e launches the app inside it, and a run that skips the entry is refused

**Constraint**: on macOS 27.2 every launch of the test app leaves about 3 ports in
WindowServer that come back only when the user logs out. A full suite launches about
2,300 apps, so a Mac that runs it every night reaches WindowServer's port limit within
weeks, and macOS then kills WindowServer, which ends the whole desktop session
(PLATFORM§85). In a macOS VM the ports leak in the VM's own WindowServer, and a VM
that shuts down starts from zero.
**Decision**: `npm run test:e2e` goes through `scripts/e2e.mjs`. On an Apple-silicon Mac
with `tart` on PATH it runs each spec file in one long-lived VM, `koloft-e2e`, cloned
from the real-window layer's base image the first time and shut down by itself after
10 minutes with no run. Three kinds of file stay on this Mac, chosen by what the file
imports or reads, never by name: a file that uses the Docker lab (a VM cannot run Docker,
and a container cannot reach the VM back), a file that compares screen pixels (its
baselines were taken on this Mac's screen; the VM draws different pixels), and, when the
run was given real accounts (`KOLOFT_SMOKE_*`), a file that reads them (they are this
Mac's logins and Keychain). Both halves run at once and their JSON reports are merged.
Before each run the checkout is copied into the VM's own disk at the same path, without
`.git`, and the VM half's output is copied back after it.
A Playwright run on such a Mac that did not come from the entry stops in
its global setup. When no VM slot is free (macOS allows two macOS VMs at a time) the
entry fails with tart's own message instead of running here.
**Rejected**: a gate that only warns the owner to log out once the port count is high:
it leaves a weekly logout on every Mac that runs the suite. Docker inside the VM: the VM
cannot run another VM. Borrowing this Mac's Docker from the VM: one more port forward per
lab file for 5 files. Re-taking the screen baselines in the VM: they would then show what
the VM draws, not what a user sees. Falling back to this Mac when both VM slots are taken:
it would quietly bring back the leak the VM is there to stop. Running the checkout straight
from a folder shared into the VM: after a build replaces `out/`, the VM keeps finding the
old files gone, so every app it starts stays blank; switching its name cache off makes the
suite almost twice as slow, and remounting the share breaks a run that uses it at the time
(PLATFORM§85).
