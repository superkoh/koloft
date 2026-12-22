# 0060 The terminal host's files are checked against digests in Info.plist at start

**Constraint**: Electron's asar check covers only `app.asar`. The terminal host
(ADR-0061) and the node-pty it loads run on the shipped Node, which cannot read inside
`app.asar`, so they sit outside it, in `Contents/Resources/terminal-host`. macOS does not
stop a changed script there, and the host opens every terminal and is given every tab's
environment, sign-ins included.
**Decision**: the build writes the SHA-256 of every file under `terminal-host` into
`Info.plist` under `KoloftTerminalHostDigests`. The packaged app starts at `out/main/boot.js`,
which compares them before it loads `index.js` (which starts the host) and quits with a
message when one differs, the digests are missing, or the folder holds a file with no
digest (Node takes an added `node_modules/node-pty.js` before the `node-pty` folder). Signing changes a Mach-O file's
bytes, so the custom signing step signs `pty.node` and `spawn-helper` first, writes the
digests again, and then lets the usual signing sign the rest and leave them alone; an
unsigned build writes them after packing. Of node-pty only what the host loads is
shipped. ccstatusline and playwright-cli stay in `app.asar.unpacked` unchecked: a changed
copy gets nothing its author could not get by running it themselves.
**Cost taken**: the check reads each file once and the host opens it again a moment
later — or much later, when a host that died is started again — so a program running as
the owner that can write inside Koloft.app and swaps a file in that gap still gets its
code run in the host; a swap the check sees shows the owner the "cannot start" box.
**Rejected**: writing the digests into a file inside `app.asar` — the archive is built,
and its header digest written to `Info.plist`, before any hook runs, so the file would
have to be patched in place and both digests recomputed. `Info.plist` is what Electron's
own asar check trusts, and the code signature seals it, so it guards the digests just as
well.
