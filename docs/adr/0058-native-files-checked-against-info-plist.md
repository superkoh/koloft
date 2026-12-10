# 0058 node-pty's native files are checked against digests in Info.plist before they load

**Constraint**: Electron's asar check covers only `app.asar`. node-pty's `pty.node` and
`spawn-helper` must sit outside it, in `app.asar.unpacked`, and the app keeps
`disable-library-validation`, so a changed `pty.node` loads into Koloft's own process
with no complaint from macOS (identity probes, round 3: a swapped file read a keychain
item as Koloft with no prompt). Removing `disable-library-validation` needs a Developer ID
build to measure and is not done here.
**Decision**: the build writes the SHA-256 of both files into `Info.plist` under
`KoloftNativeDigests`. The packaged app starts at `out/main/boot.js`, which compares them
before it loads `index.js` (whose first lines load node-pty) and quits with a message
when one differs or the digests are missing. Signing changes a Mach-O file's bytes, so
the custom signing step signs these two files first, writes their digests again, and
then lets the usual signing sign the rest and leave the two alone; an unsigned build
writes them after packing. Everything else node-pty ships (its scripts, sources and
prebuilt binaries) is packed inside `app.asar` or left out.
**Rejected**: writing the digests into a file inside `app.asar` — the archive is built,
and its header digest written to `Info.plist`, before any hook runs, so the file would
have to be patched in place and both digests recomputed. `Info.plist` is what Electron's
own asar check trusts, and the code signature seals it, so it guards the digests just as
well.
