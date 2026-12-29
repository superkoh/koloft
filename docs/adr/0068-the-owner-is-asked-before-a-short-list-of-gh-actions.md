# 0068 The owner is asked before a short list of gh actions, to stop a slip and nothing more

**Constraint**: a session could delete a repository or change a secret and Koloft never
asked. The owner wants a stop in front of the few things that are hard to take back, and
no other change: sessions run hundreds of writing `gh` commands a week, nearly all of them
plain `gh`, not `koloft gh`.
**Decision**: the list is `ghAskOf`, and both ways of running gh ask it. It holds: deleting
a repository, making one public or private, changing a secret, a variable or a key,
deleting an issue, a release or a project board. Publishing a release, merging, closing and
deleting a branch are not on it, by the owner's choice.
- For plain `gh`, the wrapper on `PATH` takes a rough look in shell first, so an everyday
  command never waits for Koloft. Only a hit asks Koloft (`koloft gh-ask`), which decides.
- When Koloft cannot be asked, a hit does not run. A `gh api` call the list cannot read
  (its body in a file or on standard input) runs without a question.
- `gh-ask` is a command of the sessions plugin, not of GitHub: with the GitHub switch off,
  or with "Let agents use Koloft" off, it must still answer "go on", because the owner wants
  the asking to stop with either switch, and no answer would block the command for good.
- `koloft gh secret set` and `variable set` with a typed or piped value are refused and
  point to plain `gh`, so that no secret passes through Koloft on its way to gh.
- The butler is asked too; ADR-0029 otherwise stands.
**Rejected**:
- Asking before every write: over a hundred dialogs a day, which teaches the owner to
  press Allow without reading.
- Asking only in `koloft gh`: sessions hardly use it.
- Closing the ways around it (a login shell that finds another gh first, gh's full path, a
  program of the session's own): the owner chose a guard against a slip, not a wall.
- Showing GitHub's own refusal in the dialog for plain `gh`: the wrapper would have to catch
  gh's output, and its colours and progress bars would change.
- Naming to gh, after Allow, the repository the dialog showed, instead of only reading the
  folder's remotes again: with no repository named, `gh repo delete` ignores `--yes` and
  `gh secret` refuses a folder with several remotes. A name would switch both stops off.
