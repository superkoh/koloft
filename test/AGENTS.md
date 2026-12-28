# test/ — what a new test has to know

Only what the spec, helper or fake you are about to use does not show. Those files are the
reference for the rest: read them first, above all `p1.ts`, `env.ts` and `app.ts` in
`e2e/helpers/`, and `e2e/fixtures/fake-claude.js` for each line you can type into the fake
Claude and each file and env input that steers it (`fake-codex.js`, `fake-agy.js`,
`fake-ssh.js` likewise).

## Commands

- `npm run test:unit` — Vitest, no app. `npm run test:unit:changed` — only what the branch
  changed against `main`.
- `npm run test:e2e -- <spec:line…>` — Playwright drives the built app: `npm run build`
  first, or it tests the old one. On an Apple-silicon Mac with `tart` it runs in the test VM
  `koloft-e2e`, except the files that need this Mac (ADR-0057).
- `node scripts/real-window-mac.mjs tart` — the real-window layer, in a throwaway VM;
  `here` only on a Mac nobody is using.

## Unit tests (test/unit/)

- A component test starts with `// @vitest-environment jsdom` and calls `cleanup` in
  `afterEach`.
- `fs.watch` with a callback is a polling stand-in in every unit file, so a unit test about
  what macOS itself reports proves nothing: test the real watcher in e2e.
- What a module reads as it loads (`HOME`, `TZ`, the `KOLOFT_*_MS` timings) is set before you
  import it dynamically. There is no `$HOME` sandbox.
- The renderer store and other module state outlive a reset: give each case its own tab ids.
- Run the real script Koloft writes, never a copy of its logic. A fake binary is an `sh`
  script with the real name, first on PATH: it passes what it does not fake to the real
  binary, and hangs with `exec sleep`, as a bare `sleep` outlives it.

## E2E tests (test/e2e/)

Launching and ending

- `setupE2EEnv` pins ws-a and ws-b and opens the Workbench. A case about what a new user
  gets removes that block while the app is down (`unseedWorkbenchDefaultWhileAppDown` in
  `workbench-layout.spec.ts`): a seeded `false` would also pass on a build that ships it open.
- Main reads its env, arguments and saved files once, at launch. A case that needs its own
  asks only for `env` and calls `launchApp` or `launchSettled` itself. Four are read on each
  use, so a spec may rewrite them later: the files behind `KOLOFT_FILE_DIALOG_FILE`,
  `KOLOFT_UPDATE_FIXTURE`, `KOLOFT_TEST_MACHINE_FILE` and `KOLOFT_TEST_PRESENCE_FILE`.
- In the VM the cases of one file run at the same time. Cases that share an app or need
  their order go in a describe with `test.describe.configure({ mode: 'default' })`.
- `app.close()` stops every session. A case about sessions that run on ends the app by ⌘Q's
  question, a SIGKILL or an update's restart.

Sessions

- A session is ready once it has a run state (`st-working`, `st-waiting`) or
  `waitPanelAttached`; a row without `.cold` may still be pending. A case about
  the moment before a session binds needs an app restart, not a SIGKILL and a resume.
- Start worktree sessions of one repo one at a time: two `git worktree add`s race.
- The transcript lands a moment after the bind: wait for the turn to end before you close an
  app whose next launch reads it.
- Kill a session only with `killSession(pid, env)`: pids are reused, and another worker's
  session could die.
- A session's terminal is a login shell, so the real tools in `/usr/bin` beat the fakes on
  PATH. Before you type a command that a fake must catch, put the fakes first in that shell
  (`withOpenPath`), or go through the agent.
- Open that terminal with `openSessionTerminal`; no `echo` probe to see if it is ready. Read
  terminal text from `window.__koloftTerms`, never the DOM. Lines wrap at 80 columns.
- A remote row's state comes one pull late: use `/busy`, not a short turn.

Keys, focus and the hidden window

- Playwright cannot press a menu key, and nothing tells you: use `sendShortcut` or
  `clickAppMenuItem`, after `waitBooted` or `launchSettled`. Keys inside a dialog are plain
  `page.keyboard`. A case about the key itself belongs in the real-window layer.
- The window never has OS focus, so read `document.activeElement`, not
  `document.hasFocus()`. The owner counts as away, so each finished turn leaves a ring: a
  case about an owner who is watching calls `ownerWatchesTheWindow(app, env)`.
- No notification or badge is shown: read `osOutlets(app)`. Stub the clipboard and native
  dialogs, and never click "Download & Restart".
- A second session in one workspace raises the worktree hint, which eats the next click:
  dismiss it first.

Waiting

- Before you check that nothing happened, wait for something that did, or for a named settle
  constant; never a bare number. A toast is gone after 4 seconds, so prove there was none
  with `expectNoToastAtAnyMomentOfAWindow`, and check for one before any slower wait.
- After a click on a row, the old session stays on screen for two frames: `switchToRow`
  before you type, and poll the Workbench.

Selectors

- No `data-testid`: use `WORKBENCH`, `BROWSER`, `EDIT` and `notesIsland(page)`. Inactive tabs
  and terminals stay mounted, and the `files` tab is always there, so count with
  `openTabs()` and read with `artifactBody()` or `panelTerm()`.
- While a tip shows, its element's `title` reads `''`: read the title before you hover.

Screen compare: after a change meant to show, `npm run build`, then `npm run test:e2e --
test/e2e/*-screens.spec.ts --update-snapshots` (this glob stays bare), and look at the
changed files.

## Hand tests

A hand test is a case no suite answers. Give each step to the first of these that can do it:

1. The sandbox, `npm run handtest` (its usage text says how): a real Claude in a real app;
   `--remote` for a remote tab, `--discord` for the real Discord with the test bot.
2. A fake server: `e2e/helpers/fakeDiscord.ts`, the GitHub fixture, the fake `gh`.
3. The real `claude`, `codex` or `gh` in a temp HOME; in Docker if it signs in or out, as a
   temp HOME does not hide the login Keychain.
4. The Docker SSH lab, for a remote machine.
5. The real-window layer, for what only macOS draws or delivers: menu keys, the Dock,
   banners, an input method. `osOutlets` records nothing there.
6. The owner, only for a captcha, their own phone or Discord, a first sign-in, taste, or
   something that takes days. Then check their step yourself in a log or a file.

## Numbers in specs

C2 sessions list · C8 New Worktree Session dialog · C9 Restore session dialog · C10 workspace
picker · V0 the icon, type and colour ladder (`styleVars.test.ts`, `spec.spec.ts`). A T-* or
BB-* id is that case's contract: report a wrong case, don't rewrite it.
