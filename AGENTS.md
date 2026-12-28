# AGENTS.md

Koloft is an Electron app that runs and manages Claude Code, Codex and Antigravity (the
`claude`, `codex` and `agy` command-line tools, via node-pty). Judge every trade-off
against its one core idea: the user picks a **workspace** and starts or resumes **agent
sessions** in it. Koloft lists those sessions straight from each tool's own storage,
hangs one helper panel, the Workbench (changed files, files, web pages, a shell), off each
session tab, and one plain-text note off each workspace. A tab is not a session: `/clear`,
a resume or a restart swaps the session inside, while the tab, its Workbench and its web
pages stay.

The code and its tests say how each feature behaves; `README.md` is the product page, not
context. Read `test/AGENTS.md` before you change anything under `test/`. Start any "what
next" from `docs/roadmap.md`, and record a changed decision there. `CLAUDE.md` is a
symlink: edit `AGENTS.md`, and keep it under 24,000 bytes, as Antigravity cuts off the rest.

## Talking to the owner

- Every reply, progress notes too, is in the language of the owner's last message. Commits,
  PRs, issues and repo files are in English.
- Use plain, everyday words that a five-year-old could follow, in replies and in files. Say
  who does what and what they see before you name any part of the program, and draw a small
  picture (mermaid or ASCII) when several parts work together. The first time a technical
  word, short form, code name or number comes up, say what it means, or leave it out.
- A guess is not a fact. Before you state how something works, or that you can or cannot do
  it, run the command that shows it. What you did not try, you call "inferred, not checked",
  an outside document's word too. Never ask the owner what a command can answer.
- Ask through your question tool, one decision or one hand-test case at a time: your pick
  first, and what each choice costs, your pick's cost too. For a hand test the steps go in
  the question and the possible outcomes are the options; keep a tally.
- A plan, design or audit the owner decides on, longer than a screen, is first checked
  against the code by a separate agent, and you fix what it finds. The reply says it was
  checked, or that nobody did.
- A plan that changes a screen comes with a local HTML mockup built from the app's CSS.
- A reply that ends a piece of work ends with what the owner must do next, or "nothing".

## Building

- Build the smallest thing that does all of what was asked: no option, guard, fallback or
  helper for a case that has not been seen, and no part of the request put off.
- Reuse the existing components, layouts and CSS classes; never a parallel version.
- A feature covers every kind of session tab: each agent in `SESSION_BACKENDS`, local and
  over SSH. Say what each kind does: the same, a named difference, or left out and why.
- Code outside `src/agents/<id>/` never names an agent; it asks the registry
  (`src/core/agent/registry.ts`), where every agent answers every method and flag: none
  optional (ADR-0054). A line that must name one goes in `scripts/agent-words-allowed.json`,
  whole, with its reason; change or drop the entry when the line changes.
- An icon comes from `src/renderer/src/icons`. Never draw a new one as SVG code or copy it
  from a library: make a 6 × 4 sheet of white glyphs on black with an image generation tool,
  `sheet-1.png` as its style reference, each glyph near-square and filling its cell (a thin
  symbol sits in a circle), name the cells in `sheets.json`, run
  `node scripts/trace-icons.mjs`, export it from `index.tsx`, and look at it at its real
  size. With no such tool, say the icon is still to be made. Brand marks come from
  `react-icons/bs`; one it lacks is that brand's own mark through `GenIcon`, never its
  parent company's.
- **Comments**: none in code but tool directives and markers (`// ADR-0007`, `// CC§9`).
  What the code cannot say goes to the first that fits: a name (a bare number's reason is
  the name of its constant); a test title; a dated, measured fact about an outside system in
  its ledger, `docs/*-contract.md`; an ADR in `docs/adr/`, only for a choice a newcomer
  would plausibly undo and no test would catch.
- An ADR carries no dates and takes the number after the highest one, never a gap. Work left
  for later is a GitHub issue, never a TODO or a line in a file. When a feature ships, its
  design document goes.

## Testing

- A test pins a behaviour, not a diff. If an existing test would go red, change that one;
  write a new one only if none would. None for a rename, a refactor or a cosmetic value.
- Whoever writes the code never writes its tests: start a helper agent for every new or
  changed test, and give it what the owner asked for, not your list of cases. (If you wrote
  none of the code under test, write the test yourself.) If its test disagrees with the
  code, you fix the code or send the test back with the reason.
- While coding, run only the fast checks, and all of them before you commit: `npm run`
  `format`, `typecheck`, `check:comments`, `check:plugin-imports`, `check:agent-words`,
  `check:agent-imports`, `check:agent-removal`, `test:unit:changed`.
- Never run a whole suite (`npm test`, a bare `test:e2e`) unless asked. Pick e2e cases as
  `spec:line` with `node scripts/e2e-cases.mjs`, `--uses <name>` for each name or text you
  changed, plus one main case per kind of tab touched, and say why those. They run once, in
  step 4 below; to debug a case, `npm run build`, then `npm run test:e2e -- <spec:line>`.

## Shipping

Do these in order, without asking:

1. Commit, `git fetch origin`, merge `origin/main` if it moved.
2. Run `node scripts/code-review.mjs` in the background (up to 15 minutes). Look for
   clean-ups in the diff meanwhile, but change no file until both reviews are in; then fix
   what is real and commit. At most two rounds.
3. Push and open the PR. The title is `type(scope): what changed` in the user's words:
   `feat`, `fix`, `perf` for what a user meets, else `refactor`, `docs`, `test`, `chore`,
   `build`, `ci`.
4. Record the e2e run on the PR: `node scripts/local-verify.mjs --e2e <spec:line…>`, or
   `--no-e2e "<reason>"` when no flow fits. A later commit, other than a clean merge of
   `main`, voids it.
5. File an issue for each leftover.

The PR body opens with these six lines:

- **What it does** — one sentence, in the user's words.
- **What a user sees change** — a table, today against after; or "no user-visible change".
- **Runtime code** — +N/−M lines under `src/`.
- **How to see it in the shipped app** — what to click, with a screenshot of a changed
  screen; or "no way from the app".
- **Confidence to ship as-is** — high / medium / low, and the one fact that sets it. Below
  high, do what makes it high first.
- **Hand-test before merging** — no; or yes, the one step only a person can do, and why.

Then a table of what ran (suite, result, why that one), what did not run and why, and
**Out of scope**: each cut and each unchecked claim. The reply that hands the PR over
repeats the six lines and what ran.

- Ask the owner before you merge, release, push to `main`, delete on GitHub or change a
  ruleset. When the task itself is an audit or a review, change nothing until the owner says
  so.
- Merge only with `node scripts/local-verify.mjs --merge <n>`, never `gh pr merge`, and
  never write a `local-verify` status by hand. If it says `main`'s CI is red, tell the
  owner.
- A yes to merge is a yes to clean up, once `--merge` prints `merged` for that PR: remove
  the local branch, your helpers' worktrees and any dev build you started, and close each
  helper session whose own PR merged (`koloft session close <name>`). GitHub deletes its own
  branch.
- Your own worktree goes last. Claude Code: ExitWorktree, `remove` with
  `discard_changes: true`. Codex and Antigravity: never remove the folder you run in; end
  with "the worktree is still here, say close and I close it", and when they do,
  `koloft session close` is your last step. Never hand the owner the command.

## This machine

- Work that needs its own branch, or that the owner wants to watch, is a session:
  `koloft session new -w <name> -- "<task>"` (`koloft` exists only in sessions Koloft
  started). Split other work into a handful of helpers, by slices.
- Never run git on another checkout of this repo. Quote a glob meant for the program
  (`--include='*.ts'`): zsh refuses a bare one.
- A new clone needs `npm ci`, `npm run rebuild`, `node node_modules/electron/install.js` and
  `node scripts/fetch-vendor.cjs`, and `npm run rebuild` again after each later install.
  Skipping one fails silently: the first launch hangs, or the packed app e2e drives breaks.
- A new worktree uses the parent checkout's packages, without a word, until it has its own.
  They install in the background when a session starts in it; if you made it or entered it
  later, run `node scripts/worktree-deps.mjs --here`. That returns at once while an install
  is running: wait until `worktree-deps.lock` in the worktree's git folder is gone. With no
  `node_modules` then, the install failed: read `worktree-deps.log` beside it, run it again.
- One dev build at a time: end the older one first, its Electron process too, by process
  number and never by name. The installed Koloft can stay open.
- Browsers stay headless: a window would take the owner's keyboard.
- After a change to the hook lines in `.codex/config.toml`, run
  `npx vitest run test/unit/devRules.test.ts` and tell the owner to run
  `node scripts/trust-codex-hooks.mjs` once it merges, or Codex skips them silently.
