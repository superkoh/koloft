# 0040 A finished diff gets two fresh `/code-review high` runs, merged

**Constraint**: one `/code-review` run finds only some of a diff's bugs, and a fresh run
on the same diff finds a different few (CC§20). A review has to end in minutes and is
paid for on every PR.
**Decision**: two `high` runs at once on Opus 5.6, each a fresh process, their reports
merged by the session. The test is 8 past Koloft PRs that hold 12 later-fixed bugs between
them. Two `high` runs were picked with Opus 5.5 on Claude Code 2.1.329: 3.3 of the 12
caught for $4.91 a PR, where the three `medium` runs used before caught 1 for $4.41. With
Opus 5.6 on 2.1.356 they caught 6 of the 12 for $5.21 a PR, the slowest run 7.0 minutes.
That does not show 5.6 is the better reviewer: from 2.1.352 a review looks at the diff a
second time, 2 of the 6 came only from that look, and Opus 5.5 was not measured on that
recipe. 5.6 was taken because it costs the same per token and its first look alone did
about as well (4 of the 12). Each run is given 25 minutes, as a `high` run on an older
recipe once took 20.1 (CC§20). The sample is small (two runs a PR on 5.6, three on 5.5),
and a new recipe or a new model is a reason to measure again.
**Rejected** (the model):
- The alias `opus`: it moves to each new Opus by itself, so the model would change with no
  measurement behind it.

**Rejected** (the runs, measured with Opus 5.5 on 2.1.329):
- Three `medium` runs, the step before: from 2.1.328 they caught no more than one did.
- One `high` run: 2.3 caught for $2.46; the second run adds about one more bug.
- Three `high` runs: 4 caught against two runs' 3.3, for half again the cost of two.
- One `xhigh` run: 4 caught for about the cost of three `high` runs, but it took a
  median 21 and up to 29 minutes, past the 25 each run is given, and it missed bugs
  `high` caught.
- `low` and `max` (measured on the recipe up to 2.1.327): `low` caught none of the known
  bugs and stops part way on a big diff; `max` is slow, costly and runs into usage limits.
- A custom review skill (several readers, each reading its part of the diff to the
  end): most of its findings were real, but it caught none of the known bugs.
