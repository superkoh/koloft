# 0056 A merge into `main` needs a `local-verify` stamp, made on this machine

**Constraint**: on busy days 34 to 80+ pull requests merge (601 on 19 days from
2026-11-16), and `gh pr merge --admin` skips every check, "branch is up to date with
`main`" included, so a PR green on an old `main` merged and could break the new one.
Waiting for each branch's CI took ten minutes or more a PR, and 20 of 35 CI failures
from 2026-11-18 were not real problems (no macOS runner, timing). A ruleset check with
an empty bypass list stops even `--admin`, and a commit status anyone with push
access writes counts for it (PLATFORM§32).
**Decision**: one merger on the owner's Mac takes the PRs handed to it as a batch,
merges them onto the latest `main`, runs the CI checks and every unit test (and the
e2e specs the rules pick) once on the result, then, one PR at a time, merges the latest
`main` into the PR, stamps that commit with a `local-verify` status (only on success)
and merges it. Each stamp is written to a ledger on this Mac, outside the repo's files
(in the clone's shared git folder, so every worktree writes the same one), and checked
at night, since nothing stops a hand-written stamp. The e2e specs a PR's session ran are recorded
in a PR comment bound to the head commit, and count only while that head stands, or
moved on by clean merges of `main` alone.
An agent's own `gh pr merge` meets a hook first (ADR-0053) that names what is missing and
the command to hand the PR in; when GitHub does not answer it in five seconds it lets
the command through, since the ruleset still stops it. CI runs only on pushes to
`main`, after the merge, as the one run on a clean machine and the oldest Node the app
supports; the run going is never cancelled, and the merger and the hook report a red one
without stopping the merge.
**Rejected**:
- Keeping the wait for branch CI and `--admin`: slow, and it skips "up to date".
- Each PR verified on its own: at about ten minutes each, 40 a day is seven hours, and
  `main` moves before the merge.
- GitHub's merge queue: by GitHub's docs only repositories owned by an organization
  have it, and this one is a user's (inferred from the docs, not checked).
- A self-hosted runner that writes the stamp: a runner to keep alive, a fresh install
  per run, GitHub's docs advise against one on a public repo, and it still runs on
  this Mac (from the docs, not checked).
- A hook without the ruleset: an untrusted Codex hook never runs, and a merge from the
  web page or the butler never meets a hook.
- CI writing the stamp: back to waiting for CI, and CI cannot run the e2e specs the
  agent picked.
- Pushing the whole verified batch straight onto `main` as a merge commit: fastest,
  but every branch's small commits stay in `main`'s history for good; as one squashed
  commit a PR: GitHub then shows the PR open, not merged.
- Turning off "up to date with `main`" in the ruleset: a PR stamped on an old `main`
  merges again, the very gap this closes.
- CI on every branch as well: it fights for macOS runners (12 of the 35 failures had
  none), and a red that does not gate a merge soon goes unread. No CI at all: nothing
  would run on a clean machine or the oldest Node.
- A hook that blocks when it cannot ask GitHub: a broken network would stop every merge
  that GitHub itself would let through.
- Stamping a failure too: a false failure would cover a success on the same commit,
  and a failing status shows as failed CI in Koloft.
- Skipping a lone PR's verification on the push hook's checks: they run on the files
  on disk, uncommitted ones too, leave no record, and run no unit test, the bulk of the
  verification (162 of 172 s on a lone PR).
- Stopping the merger when `main`'s CI is red: GitHub marks a run that never got a
  macOS runner as failed, blocking batches already verified on this Mac; the merger
  reports the red run and still merges, stopping only when `main` fails `local-verify`
  itself.

**The merger** (`--merge`):
- One merger per Mac, held by a lock that names its process, so a dead merger frees it
  and the next one first verifies `main` and closes the unfinished batch in the ledger,
  never reusing what the dead one stitched.
- It stitches in a worktree of its own beside the git folder (not in any session's, and
  not under `.git`, PLATFORM§82), and runs the newest script from a copy of `scripts/`
  per `main` commit: a waiting command reading the batch checkout would load unmerged
  code from the PRs stitched there.
- An e2e list handed in with `--merge N --e2e …` waits in a file on the merger's Mac and
  runs in the batch: posting it as the PR's record would claim a pass that has not
  happened. So a list handed in on another Mac never reaches the merger.
- A `--no-e2e` reason whose head moved on stops counting, as a spec list does: the
  reason was given for code that has since changed.
- A batch of one PR, not split from a batch that failed, is not verified again when its e2e record also says the CI checks
  and every unit test passed on its head, and that head holds the very files of `main`
  with the PR merged in: the batch would run the same checks on the same files. Files
  alone do not settle it, as the checks ran on the session's node_modules, so `--e2e`
  claims them only when node_modules matches the checkout's package-lock.json, as the
  merger's own install would; and a PR that changes the scripts that write the record
  is verified, as those scripts are the PR's own, not the copy of `main`'s the merger
  trusts. The stamp says it went by the PR record, its ledger entry
  names the record, and the nightly audit lists each such merge, as a record is a
  comment anyone signed in as the owner can write. `--e2e` runs the
  checks and unit tests beside its specs, so the record adds no wait (an e2e run of
  seven minutes took 1–2% longer beside them, and passed); `--no-e2e` does
  not run them, as there it would only move the wait from the hand-in to the record,
  and double it whenever `main` moved meanwhile (most hand-ins: 32 of 45 merges on the
  first day of the ledger).
- A release holds the same lock, for at most a set time, from its version bump to its
  push, since it pushes straight to `main` and a merge meanwhile would leave its stamped
  commit behind.
