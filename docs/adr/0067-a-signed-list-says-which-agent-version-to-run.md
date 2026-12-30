# 0067 A signed list says which agent version Koloft runs

**Constraint**: an agent gets a new version on most days, and many are good for the Koloft
people already have. A version built into Koloft reaches people only with the next release,
and only when they click Update. Taking back a bad version must take about an hour. Whoever
can write to the place Koloft reads from must not be able to start a program of their own.
**Decision**: one small file on the branch `agent-versions` of this repo, read at start and
every hour. Line 1 is an Ed25519 signature (base64) of every byte after it; the rest is JSON:
`made`, one array per agent of `{ version, koloft }`, and `bad`. Koloft runs the newest of the
version built in and the listed ones whose `koloft` is not newer than itself, leaving out
those in `bad`. The list only names versions: where a program comes from is built into each
agent's own code, and its maker's signature is checked (ADR-0066). So a stolen key can start
only a real version of the maker, never one below the minimum. A list made before the one
Koloft has is not taken, so an old signed list cannot be put back, and neither is one made in
the future, which would lock out every later one. A file that is not in this form is refused
whole, so a mistake in `bad` never passes as an empty `bad`; keys Koloft does not know are
ignored, so an agent can add facts of its own later. The last list is saved with its signature
and checked again when read. Only a build that is not packaged takes another address or key
(`KOLOFT_AGENT_VERSIONS_URL`, `KOLOFT_AGENT_VERSIONS_KEY`).
A changed list is acted on at once only for an agent that is turned on and that the person
has sessions of in Koloft, so nobody downloads an agent they do not use. When only a
version in `bad` is there, a new tab waits for a good one, up to the same 5 minutes as for
one below the minimum, and then opens on what is there. When `bad` leaves no good version
at all, nothing is downloaded. A download that failed is tried again only by a new tab or
for another version, never by the hourly read, so a version that cannot be had does not
cost the person its size every hour. On a machine over SSH a failed download is likewise tried
again only by a new tab, 10 minutes later at the earliest, or a day later when the program came
whole but cannot run there. For Codex there, where the wanted version may not be in the npm
registry it uses yet, a session runs the Codex already there when that is not below the minimum
(CODEX§22). So the new one is installed beside it and takes its place only once it runs: npm can
break the old one and still report success. A wrong checksum starts nothing.
The script that publishes the list lives outside this repo. It reads `TESTED_CODEX_VERSION`,
`MIN_CODEX_VERSION`, `TESTED_CLAUDE_VERSION`, `MIN_CLAUDE_VERSION`, `TESTED_AGY_VERSION`,
`MIN_AGY_VERSION` and the public key from the source of each release, so their names, their files and the key as one unbroken text must stay.
**Rejected**:
- A file on `main`: each version would need a pull request, and merging stops while a release
  is made.
- A file on a GitHub release: the app's own updater reads that list, and a mistake there could
  stop app updates.
- The signature in a second file: GitHub keeps each file for some minutes, so the two can be
  read out of step.
- An address in the list for Codex: whoever signs could then point at any program.
