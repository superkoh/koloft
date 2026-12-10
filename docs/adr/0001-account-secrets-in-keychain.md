# 0001 Account secrets are sealed by Koloft itself, never written through `security`

**Constraint**: an item `security add-generic-password` writes trusts `/usr/bin/security`,
so any program the same user runs reads it with one `security find-generic-password -w`
and no prompt (PLATFORM§3, PLATFORM§84). Every sign-in Koloft keeps (Claude accounts, an
Antigravity key, git tokens, the Discord bot token) sat in such items, and the bash shim
read them that same way. Each build (installed, dev, beta) also needs its own store, so a
test build never overwrites what the shipped app uses. Upgrading must sign nobody out.
**Decision**: Koloft's main process seals each secret with Electron `safeStorage`, whose
key is one login-Keychain item that trusts Koloft's own signature, and keeps the sealed
bytes as one file per entry under `userData/sealed-secrets` (folder 0700, files 0600). One
file each, because several Koloft runs can share one userData folder (ADR-0004). The key is
named after the app name, so a dev build (`koloft-dev`) has a key of its own. A sealed
secret the Keychain will not open now (its prompt was refused) reads as none, and nothing
is overwritten or deleted. The shim never reads the Keychain: main reads the picked
account's secret and hands it over with the pick answer, in a 0600 file next to it, and
only to a request carrying its tab's pass (ADR-0052). An entry an older Koloft wrote
through `security` is read through `security` (its access list trusts that tool), sealed,
read back and compared, and only then deleted; any step that fails leaves it in place and
working. Each start does this for every known account, so one never read moves too. An
older entry still there wins over a sealed copy, since only an older Koloft writes one (a
downgrade, then an upgrade), so every read looks for one first; a write whose older entry
cannot be removed reports failure for the same reason. All work on one entry runs one step
at a time, so a move never puts an older secret back over a newer write. A
Codex account's login is the file Codex itself writes inside that account's `CODEX_HOME`
(CODEX§15); Koloft never reads it or copies it.
**Rejected**: a native module calling `SecItemAdd` — the item it makes has the same access
list and partition as `safeStorage`'s (measured), but a native `.node` sits outside the
asar where it can be swapped, and it adds a build step; the Data Protection Keychain —
it needs a provisioning profile; sealing the hand-off to the shim — the secret then sits
in the agent's environment, which the same user reads anyway (PLATFORM§74).
**Cost taken**: a build with no team ID (a dev or ad hoc build) is asked for the login
Keychain password once its signature changes; Koloft downgraded to a version from before
this finds no secret and signs every account out; protection is for the secret at rest,
not once it is in a running agent's environment — and a program that reads a tab's pass
there (PLATFORM§74) can still ask Koloft for that tab's next picked sign-in, so it is not a
line against a program already running as the owner. Nor is it while Koloft's own
executable still runs another's code (a debugger flag, `ELECTRON_RUN_AS_NODE`): a program
that can start it so can open the sealed secrets as Koloft until those are locked (#3325).
The names come from the app name
lowercased, so the beta (`Koloft-Beta`) keeps names of its own and never moves the
installed app's.
