# 0059 Scripts Koloft runs outside its own process use a Node shipped in the app

**Constraint**: the packaged app turns off Electron's `RunAsNode` fuse, so its own binary
can no longer be run as plain Node with `ELECTRON_RUN_AS_NODE=1` (PLATFORM§92). Three
things Koloft hands to other programs were run that way: the Claude Code status line
wrapper, Antigravity's status line wrapper and the `playwright-cli` command agents call.
**Decision**: the app ships Node's own darwin-arm64 binary, the same major version as
Electron's Node, pinned with its checksum in `scripts/vendor-release.json` and fetched with
gh, git and GCM into `vendor/`, then copied to `Contents/Resources/node`. Every script
Koloft writes for another program runs that Node, and so does Koloft's terminal host
(ADR-0061). It makes the zipped app 36 MB bigger
(168 → 204 MB; 401 → 513 MB installed). It is not stripped: stripping breaks Node's own
signature, and the build signs it again anyway. It runs as its own program, not as
Koloft: in the identity probes (round 3) a script it ran was asked before it could read a
Koloft keychain item. Any program can run it, so it is signed with only the two JIT
entitlements V8 needs (`build/entitlements.node.plist`), not the app's camera,
microphone and library-validation ones; the one native module it loads, node-pty in the
terminal host, is signed by the same team, which library validation allows. A build signed
without a developer (`-c.mac.identity=-`) has no team, so there Node gets the app's
entitlements, or it could not load node-pty.
**Rejected**: `utilityProcess.fork` — its Chromium sandbox cannot be turned off, it killed
ccstatusline's custom commands (`SIGTRAP`) and `playwright-cli`'s background daemon
(measured in a VM, round 3 of the identity probes). Running the status line in Koloft's
main process — ccstatusline's commands that read a real stdin pipe all time out, so the
status line would have to be rewritten, and `playwright-cli` starts its daemon with
`process.execPath` in ten places. Downloading Node the first time it is needed — the
first status line or browser command on a Mac with no network fails.
