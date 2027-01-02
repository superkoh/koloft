# Claude Code contract ledger

Measured facts about Claude Code (CC below) that Koloft depends on and that **reading
Koloft's own code cannot reveal**. Every entry carries its observation date, CC version,
and how it was established; any entry can drift when CC upgrades — the canary run
(below) watches for structural drift, and a disproven entry is corrected in place,
never kept for history. This file records only observations of the
external system; Koloft's own mechanism rationale lives in ADRs (`docs/adr/`) and behavioral
claims live in tests (doctrine: the document-retirement rule in AGENTS.md). An entry
with no date, version or method is marked "inferred, not checked".

**Canary run** — the opt-in e2e specs against a real `claude`, run after each CC
release on a copy of the new binary downloaded to a scratch folder (never the installed
one, and never `claude update`): `agent-tools-real-smoke.spec.ts`,
`cron-real-smoke.spec.ts`, `conductor-ssh-lab.spec.ts` and `remote-ssh-lab.spec.ts`,
`--workers=1`, with `KOLOFT_SMOKE_CLAUDE` / `KOLOFT_SMOKE_CLAUDE_LINUX` pointing at that
copy (the other `KOLOFT_SMOKE_*` variables are read at the top of each spec). It is not
a gate. `test/e2e/helpers/env.ts` pins `KOLOFT_CLAUDE_CMD: 'claude'` after spreading
`process.env` and builds PATH itself, so an exported env var never reaches the app —
override `launchEnv` in code instead (pattern: restart-session.spec.ts). Viable because
specs assert structure, never model prose. A case that fails is re-run on the oldest
version Koloft supports (`MIN_CLAUDE_VERSION`) before it is called the new release's.

## §1 Hook event vocabulary (SessionStart / SessionEnd)

- **SessionEnd is NOT a "deliberate exit" signal — SIGHUP fires it too.** Controlled
  experiment (E6): `kill -HUP` on a real session (the same signal ⌘W / host quit
  delivers) still fires SessionEnd, with reason=`other`. So the *presence* of a
  SessionEnd can never be the eviction criterion — only a reason whitelist can.
- **Observed reason mappings** (all measured on a real claude):
  - `/exit`, Ctrl+D, worktree-session exit (either Keep/Remove choice) →
    `prompt_input_exit` (3/3 repeats, E1/E2/E8); Ctrl+C twice at an idle prompt too,
    and both `/exit` and that Ctrl+C exit with code 0 (2026-10-06, CC 2.1.291, a pty;
    SIGHUP gave 129). A hook still running can make an `/exit` fire no SessionEnd at
    all (§14).
  - `logout` → `logout`
  - SIGHUP → `other` (E6); a finishing `claude -p` run → `other`
  - `/clear` → `clear` (process stays alive; a new-id SessionStart with
    source=`clear` follows on the same tab)
  - in-TUI `/resume` switch → `other` (process stays alive; new-id SessionStart with
    source=`resume` follows, E3)
- **Full enums** (read from CC 2.1.238 source, 2026-08-22): SessionEnd reason =
  `clear / resume / logout / prompt_input_exit / other`; SessionStart source =
  `startup / resume / clear / compact / fork`. A `compact` SessionStart can fire
  **mid-turn**, while the model is still working. The bullets above are observed
  mappings; the enums are the value space.
- **auto-compact restarts in place with the SAME session id** (E1 could not produce an
  id change).
- **A manual `/compact` fires PreCompact, then SessionStart `compact`, and no
  UserPromptSubmit or Stop** (2026-10-04/05, CC 2.1.289 and 2.1.290, interactive pty,
  hooks logging their payloads). PreCompact carries `trigger: "manual"` and
  `custom_instructions` (the text after `/compact`, or null) about 0.03 s after Enter;
  SessionStart `compact` comes when the summary is done, 4–15 s later, same session id.
  Typed while a turn runs, it waits for the turn: Stop, then PreCompact. The plain
  `user` record `"/compact"` (no `origin`) is on disk at once; the `<command-name>` and
  `<local-command-stdout>Compacted …</local-command-stdout>` records only land when it
  ends, though they carry the Enter-time timestamp. Esc during it cancels it (no
  SessionStart) and puts `/compact ` back in the input box. So the session is busy from
  PreCompact to SessionStart `compact`, and no other hook says so.
  **No SessionEnd fires around it**, measured 2026-10-24 on CC 2.1.310 (interactive pty,
  model haiku, every hook event logging its payload; two runs, the same both times):
  SessionStart `startup`, UserPromptSubmit, Stop, PreCompact `manual`, SubagentStop (the
  summary writer, `agent_type: ""`), SessionStart `compact`, PostCompact `manual`, all one
  session id; the only SessionEnd was `prompt_input_exit` at the `/exit` typed afterwards.
- **An automatic compaction fires the same two hooks, with `trigger: "auto"`, inside the
  turn it interrupts** (2026-10-09, CC 2.1.295, interactive pty,
  `CLAUDE_CODE_AUTO_COMPACT_WINDOW=50000`, model haiku, hooks logging their payloads; two
  runs). Mid-turn: UserPromptSubmit, tool calls, PreCompact, SessionStart `compact`,
  PostCompact, more tool calls, Stop. At the start of a prompt: UserPromptSubmit, then
  PreCompact, SessionStart `compact`, PostCompact, the reply, Stop. Every hook carries the
  turn's `prompt_id`, and the turn's own Stop ends it.
- **A subagent that compacts fires the same three hooks under the main session's id,
  and from 2.1.323 they say which agent it was.** 2026-11-13, CC 2.1.323 beside 2.1.322
  (darwin-arm64, `claude -p` with a stand-in Messages API that reported 990,000 input
  tokens on the subagent's request, `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE=5`, a background
  general-purpose subagent; one run each): on both, PreCompact, SessionStart `compact`
  and PostCompact fired with the **main** session's `session_id` and `transcript_path`;
  only 2.1.323 adds `agent_id` and `agent_type: "general-purpose"` to all three (the
  changelog: "Fixed `PreCompact`, `PostCompact` and post-compaction `SessionStart` hooks
  not receiving `agent_id` and `agent_type` when a subagent compacts"). So up to 2.1.322
  a subagent's compaction cannot be told from the main session's by the hook payload.
- **Claude also compacts while idle, with no prompt and no Stop around it.** Seen in two
  real sessions (2026-10-08/09, CC 2.1.29x, Koloft's hook log and the transcript): Stop,
  the `idle_prompt` Notification, then about 55 minutes later PreCompact and SessionStart
  `compact`; the transcript gets `compact_boundary` (`trigger: "auto"`), the summary
  record below, and a `system`/`informational` record "Compacted while idle, before the
  prompt cache expired". **Its PreCompact payload carries `trigger: "auto"`**, measured
  2026-10-20 on CC 2.1.305: a real interactive session in Koloft's hand-test sandbox,
  context past `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS=100000`, left alone after one turn;
  53 minutes later Koloft's hook logged the PreCompact with that trigger, then the
  compact SessionStart, with nothing else between them. When it fires is read from the binaries, not probed (2.1.293,
  2.1.296 and 2.1.299 carry the same code; `strings`, 2026-10-14, correcting a 2.1.295
  reading that took the floor for the default): a server-side flag
  (`tengu_sunny_locket`; with none the mode is `off`), a conversation of at least
  **200 000** context tokens by default — `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS` sets
  another minimum, never below 100 000 — armed only while the last request's prompt
  cache TTL is `1h`, fired at a fraction of that hour counted from the last activity
  (0.5–0.95, default 0.9, so about 54 minutes), skipped when the timer wakes more than
  60 s late or the person typed within the last 60 s, and `"idleCompaction": false` in a
  settings file turns it off (`true` turns nothing on). The 2.1.299 changelog announces
  it with these numbers and says the setting needs 2.1.290 or later. The same two
  binaries from 2.1.296 on also hold a second idle path behind `CLAUDE_CODE_SLEEP_COMPACT`
  (default 150 000 tokens, floor 60 000) — a pointer only. The same key, flag and
  numbers in 2.1.302 (`strings`, 2026-10-17); since 2.1.302 the `informational` record
  reads `Compacted while idle, before the prompt cache expired · turn off with
  "idleCompaction": false in settings.json` (the tail is new, joined with a no-break
  space), and `/config` gets an `Idle compaction` row (read, not run). Koloft shows that
  record's text as a notice without matching on it (`commandOutputOf`), so only the
  words a user sees change. **Since 2.1.314 the server flag is gone**: neither binary
  (darwin-arm64, linux-arm64) holds `tengu_sunny_locket`, the mode is `on` in the code
  and the fraction is the constant 0.9; the token floor, the `1h` cache TTL, the 60 s
  skips and `"idleCompaction": false` read the same, and the path stays off for `bg` and
  `daemon` sessions (`strings`, 2026-10-30, not run). Its changelog says it now also runs
  for subscribers with telemetry off. So every interactive session past the floor on a
  one-hour cache can compact while idle (inferred from those strings, not watched in a
  session on 2.1.314). On 2.1.332, darwin-arm64 and linux-arm64 (`strings` beside
  2.1.331, 2026-11-25, not run), the floor, the `1h` TTL, the 0.9 fraction, the 60 s
  skips, `"idleCompaction": false` and `CLAUDE_CODE_SLEEP_COMPACT` read the same. Both
  builds also skip it near the rate limit (when that skip first came is not read); only
  that skip changed: 2.1.331 skipped whenever the rate-limit status was not `allowed`,
  2.1.332 no longer skips for `allowed_warning` when no threshold was passed and
  utilization is under 0.7 (its changelog: "Fixed idle compaction being skipped for
  subscribers still well under their weekly limit"). So more subscribers' idle tabs
  compact. Koloft takes any `auto` compaction after a finished turn as an idle one
  (`sessionTracker.ts`: no attention change, no Discord notice), whatever made it fire,
  so more of them change nothing it shows.
- **Every compaction ends by writing a summary record**, at about the moment SessionStart
  `compact` fires (2026-10-09, CC 2.1.295, manual and automatic): `type: "user"`, string
  content "This session is being continued from a previous conversation that ran out of
  context. …", `isCompactSummary: true`, `isVisibleInTranscriptOnly: true`, no `origin`,
  no `isMeta`. It is not something anyone typed. Koloft reads hooks at once but the
  transcript on a 500 ms poll, so the summary is usually read after the compaction has
  ended: two dev-build runs of `/compact` with the real binary, read before this rule,
  both showed the row go back to working about 0.5 s after it went back to waiting.
- **On exit CC prints a resume hint, and since 2.1.299 it names the session by its id,
  never by its `--name`**: `Resume this session with:` / `claude --resume <id>`, named or
  not; after a keep-the-worktree exit `claude --worktree "<worktree>" --resume <id>`
  (the worktree name quoted, the id bare); when that line does not fit the terminal,
  `claude -w "<worktree>" -r <id>`; when neither fits, three rows above it (`This
  session ran in a worktree` / `In its folder, run the command below to resume in it` /
  `To find that folder, try git worktree list`) and then the bare `claude --resume
  <id>`. Through 2.1.296 it quoted the name instead: `claude --resume "<name>"` once the
  session had a `--name`, and `claude --worktree <name> --resume "<name>"` after a
  keep-the-worktree exit (measured 2026-09-03 on 2.1.259 and again 2026-10-14 on
  2.1.296, §4). **A session that never took a message prints no hint at all** (both
  versions). Measured 2026-10-14 on 2.1.296 and 2.1.299, python pty 120, 60 and 50
  columns, scratch `HOME`, no login (one `hello` typed first), named and unnamed, plain
  folder and a `-w` keep exit; the lines come dim right after the screen reset, since the
  default (not fullscreen) mode uses no alternate screen. Koloft reads this hint only to
  see past it to a worktree removal's first line (§4).
  **Since 2.1.317 the command line can repeat launch flags ahead of `--resume`**:
  `claude --model haiku --effort high --dangerously-skip-permissions --resume <id>`,
  `claude --settings ../koloft/tab.json --model opus --resume <id>`. `--session-id`,
  `--name`, `-w`/`--worktree` and `--resume` are never repeated; every other flag is,
  with its value as written and unquoted. When one value does not match
  `^[\w./:+][\w./:@=+-]*$` (a space, a quote) no flag is repeated (the pattern read
  from `strings`; the space case run), so the `--settings` path under
  `~/Library/Application Support/` that Koloft's shim passes on the Mac keeps the bare
  `claude --resume <id>`; a tab on another machine passes
  `--settings "$HOME/.koloft/tabs/<tab>.json"`, which has no space. When the repeated
  flags hold a `/` or a `.`, they are printed only when the whole line fits the
  terminal's width; without one they are printed at any width (at 60 columns the
  terminal wraps the line, the bytes stay one line). A Koloft launch always passes a
  `--settings` path with a `/`, so its hint line is never wider than its terminal. An empty
  `CLAUDE_CODE_RELAUNCH_RESUME_HINT_FLAGS` in the env stands in for the flags and
  gives the bare form. Measured 2026-11-03 on 2.1.316 and 2.1.317 darwin-arm64: python
  pty at 60, 120 and 400 columns, scratch `HOME`, a fake API key, one `hello` and then
  `/exit` out of a `-w` session, 15 runs on 2.1.317, the raw bytes saved; 2.1.316
  printed the bare form with the same flags. That the linux-arm64 build repeats the
  same flags is read from its `strings` (the same skip list, value pattern and env
  name), not run: inferred, not checked. 2.1.318, darwin-arm64 and linux-arm64, holds
  the same skip list, value pattern and env name (`strings`, 2026-11-04, not run), and
  so does 2.1.319 (`strings`, 2026-11-07, not run: the whole module the same once short
  names are evened out).
- **A resumed session's SessionStart hook reports the LAUNCH directory as cwd, not the
  worktree** — the re-enter happens after the hook (E8). Seen again 2026-10-09 on CC
  2.1.295, real sessions on the dev Mac that Koloft resumed from the repo root after a
  restart: one's SessionStart record (`source: resume`) named the root while it worked in
  its worktree; another, a `-w` session whose transcript sat in the root's slug, went on
  writing records whose `cwd` and `worktree-state` named the worktree, with no
  `relocated` record and no transcript move until it left, so only those records said
  it was back in the worktree.
- **A running SessionStart hook is visible and can be cut short** (changelog, read
  2026-09-18, not measured): 2.1.268 — `--continue`/`--resume` show the conversation at
  once instead of waiting for SessionStart hooks; 2.1.271 — the spinner names the
  running hook with elapsed time, and Esc cancels a prompt waiting on one. So a hook
  that does slow work before its report may never report.
- **A hard exit fires no SessionEnd.** A clean exit (`/exit`, Ctrl+D, Ctrl+C twice at an
  idle prompt, `logout`, SIGHUP above, SIGTERM below, and a SIGINT sent mid-turn) fires
  it; a crash or `kill -9` fires none, so only a liveness check notices. Ctrl+C typed in
  the pty mid-turn only stops the running turn, as Esc does (§2); a SIGINT sent to the
  process mid-turn fired SessionEnd `other` and exited (2026-12-03, 2.1.335, 1 run). A
  SIGINT sent to an idle claude was not probed yet. **SIGTERM counts as a clean exit**: it fires
  SessionEnd reason=`other`, then claude exits with code 143 (2026-09-29, CC 2.1.284:
  an idle interactive `claude` in a pty with SessionStart/SessionEnd hooks that log
  their payloads, sent `kill -TERM`). **claude waits for its
  own SessionEnd hook to finish before it exits**, so when the session pty dies the
  hook's report file is already whole. (That claude waits for the hook, and that the
  file is whole, are both inferred, not checked.)
- **`/exit` while a background shell command still runs draws a dialog, not an exit.**
  Titled "Background work is running", it lists what will stop ("The following will
  stop when you exit: shell · sleep 300") and offers `1. Exit and stop tasks` (preselected),
  `2. Move to background and exit`, `3. Stay`, "Enter to confirm · Esc to cancel". Left
  alone for 40 s nothing happened: no SessionEnd, the process and the `sleep` alive. Enter
  then fired SessionEnd `prompt_input_exit`, killed the `sleep` and exited with code 0
  about 1.1 s later. The same on 2.1.299 and 2.1.300 (2026-10-15, python pty, scratch
  `HOME`, haiku, `--dangerously-skip-permissions`, a `run_in_background` Bash `sleep`
  from the model, one run each). Koloft itself never types `/exit`; a person or an agent
  that does, with a background command running, leaves the session on this dialog.
- **Every hook payload carries `session_id`**, run-state events (UserPromptSubmit,
  Stop, Notification) included, not only SessionStart/SessionEnd. (Inferred, not
  checked.)
- **A hook's env has the running claude's version only inside `AI_AGENT`, which ends
  in `_harness` there and in `_agent` in the Bash tool's shell.** Inside a Bash tool call `CLAUDE_CODE_EXECPATH` is the binary
  (on a native install inside `…/versions/<version>`, so its basename is the version)
  and `AI_AGENT=claude-code_X-Y-Z_agent`. Seen 2026-09-24 on CC 2.1.281 with `env`
  inside a Bash tool call: `CLAUDE_CODE_EXECPATH=/Users/…/.local/share/claude/versions/2.1.281`,
  `AI_AGENT=claude-code_2-1-281_agent`. A hook gets no `CLAUDE_CODE_EXECPATH` and
  `AI_AGENT=claude-code_X-Y-Z_harness`: measured 2026-10-28 on 2.1.311 and 2.1.312 with
  a command hook that logs its env, in an interactive pty run (6 runs); the binary sets
  `_harness` for its own process and `_agent` only for children it starts as the agent.
- **A brand-new claude prints its login and onboarding links before its SessionStart
  hook fires**, so a user can click a link before the session is bound. (Inferred, not
  checked.)
- **Since 2.1.312 at most 24 hooks of `type` `prompt` or `agent` run at a time per
  session, sub-agents included, plus at most 12 that have waited past their event's
  timeout; a `timeout` under 1 s counts as 1 s** (the changelog line; `strings`,
  2026-10-28, darwin-arm64 and linux-arm64, not run: the constants 24 and 12 beside the
  same type filter, the labels `model hooks` and `overdue model hooks`, and
  `Math.max(timeout, 1) * 1000`). From 2.1.302 to 2.1.311 the limit was 12 hooks of one
  event (`strings`, 2026-10-17, not run: a limit constant of 12 and a filter on those two
  types, absent from 2.1.301). Every hook Koloft writes is `type: "command"` with a
  `timeout` of 3600 s or none (`src/plugins/sessions/main/hooks.ts`, local and SSH tabs alike), so none
  of them queues or is raised to 1 s. The hook event list is the same 33
  names on 2.1.301 and 2.1.302 (`strings`, 2026-10-17), on 2.1.303 (`strings`,
  2026-10-19: the same array, the same limit constant and type filter) and on 2.1.304
  (`strings`, 2026-10-20: the same again), and on 2.1.306, darwin-arm64 and linux-arm64
  (`strings`, 2026-10-21: the same array, constant and filter, and the skill-hook
  constants below), and on 2.1.308, darwin-arm64 and linux-arm64 (`strings`,
  2026-10-22: the same again), and on 2.1.309, darwin-arm64 and linux-arm64 (`strings`,
  2026-10-23: the same array, the limit `12` beside the `prompt`/`agent` type filter,
  and the skill-hook constants `1024` and `16384`), and on 2.1.310, darwin-arm64 and
  linux-arm64 (`strings`, 2026-10-25: the same again), and on 2.1.311, darwin-arm64 and
  linux-arm64 (`strings`, 2026-10-27: the same 33 names in the same order), and on
  2.1.312, darwin-arm64 and linux-arm64 (`strings`, 2026-10-28: the same 33 names in the
  same order), and on 2.1.314, darwin-arm64 and linux-arm64 (`strings`, 2026-10-30: the
  same 33 names in the same order), and on 2.1.316, darwin-arm64 and linux-arm64
  (`strings`, 2026-10-31: the same 33 names in the same order, the same SessionEnd
  reasons and SessionStart sources), and on 2.1.317, darwin-arm64 and linux-arm64
  (`strings`, 2026-11-03: the same 33 names in the same order, the same SessionEnd
  reasons `clear`, `resume`, `logout`, `prompt_input_exit`, `other` and SessionStart
  sources `startup`, `resume`, `clear`, `compact`, `fork`), and on 2.1.318, darwin-arm64
  and linux-arm64 (`strings`, 2026-11-04: the same 33 names in the same order, the same
  reasons and sources), and on 2.1.319, darwin-arm64 and linux-arm64 (`strings`,
  2026-11-07: the same again), and on 2.1.325, darwin-arm64 and linux-arm64 (`strings`,
  2026-11-14, beside 2.1.323: the same 33 names, reasons and sources), and on 2.1.327,
  darwin-arm64 (`strings` byte-identical to 2.1.325's list, 2026-11-18; live, `/clear` in
  a pty fired SessionEnd `reason: "clear"` with keys `cwd, hook_event_name, prompt_id,
  reason, session_id, transcript_path`, then SessionStart `source: "clear"` with a new
  id, and `/exit` gave `prompt_input_exit`, the same on both builds), and on 2.1.330,
  darwin-arm64 (`strings` beside 2.1.329, 2026-11-21: the same 33 names; no
  `CLAUDE_CODE_*` or `ANTHROPIC_*` name gone; new are `CLAUDE_CODE_FULL_SIGN_IN_LINK`
  (§7) and 10 others none of which `src/` spells; one slash command, `/access`, new and
  none gone; the one new flag, `--start-dir <owner>/<repo>=<folder>`, is parsed only
  beside the self-hosted runner's own flags such as `--confine-repo-settings`, not by a
  session's argv scanner), and on 2.1.331, darwin-arm64 (`strings` beside 2.1.330,
  2026-11-24: the same 33 names in the same order; 13 new `CLAUDE_CODE_*` names, among
  them `DISABLE_RESPONSE_COMPRESSION` and `LAZY_WORKTREE`, none of which `src/` spells,
  and none gone; no `ANTHROPIC_*` change; the same 106 slash commands; `--help` and its
  subcommands differ only in `auth logout [options]`, whose one option is `-h`).
- **Since 2.1.304 the hooks a skill declares in its `SKILL.md` front matter register
  only while the skills of one source stay within 1,024 hooks and 16,384 matcher
  characters per session**; past that, none of that skill's hooks register and its
  `allowed-tools` are not granted (the changelog line; `strings`, 2026-10-20, not run:
  two new constants 1024 and 16384 on the skill-hook path). Hooks from a settings file
  are not counted; Koloft's hooks all come from `--settings` and its `SKILL.md` declares
  none.
- **2.1.332 adds a 34th hook event, `PreSkillShellCommand`**, last in the list after the
  same 33 names, in the same order, that the hook-list bullet above counts. Its
  changelog says a settings file naming it opens a dialog at start on 2.1.331 and older
  (not probed). No Koloft settings file names it. The same build, darwin-arm64 and
  linux-arm64 (`strings` beside 2.1.331, 2026-11-25), has the same SessionEnd reasons
  and SessionStart sources, no `ANTHROPIC_*` name new or gone, and the same slash
  command names. `CLAUDE_CODE_` names new: `DISABLE_POWERSHELL_LIBRARY_LOAD_GUARD`,
  `HOST_SHORT_SCRATCHPAD`, `INDEXED_SALAMANDER`, `RELAUNCH_SEAT_LAUNCH`, `SPEND_PROJECT`
  and `USER_DELEGATED_SESSION_ROUTINE_SERVER_CHECK_PROVIDERS`; gone:
  `MCP_SERVE_MEMORY_WALKS_DEADLINE_MS`; `src/` spells none of them. `--help` and every
  subcommand's `--help` (darwin-arm64 only) are byte-identical to 2.1.331's.
- **A session's SessionStart hook has exited before its first UserPromptSubmit hook
  starts, even when the prompt was given or typed earlier.** So a hook that appends both
  to one file writes the start first. Measured 2026-10-22 on CC 2.1.308 linux-arm64 in a
  Docker container with no network (a fake key from `apiKeyHelper`, so the prompt hook
  fires and the request then fails), four busy loops beside it, a SessionStart hook that
  sleeps 1 s and hooks that log their entry and exit: 40 runs each of `claude -p`, an
  interactive `claude -- <prompt>`, an interactive `claude` with the prompt typed and
  Enter pressed 0.5 s after spawn (before the hook ended), and `--resume <id>` typed the
  same way, plus 20 of `/clear` followed 0.1 s later by a typed prompt. No prompt hook
  ever began before the start hook's exit; in the 100 runs that counted it (the second
  20 of each kind and the `/clear` ones), it fired in 99 (one `--resume` run sent no
  prompt). After `/clear`, SessionEnd `clear` had also
  exited before SessionStart `clear` began. Not probed: the in-TUI `/resume` switch, and
  `compact` (it can fire mid-turn, with no prompt after it).
- **2.1.333 has the same hook events, end reasons and start sources as 2.1.332.**
  2026-12-01, `strings` of the darwin-arm64 and linux-arm64 builds beside 2.1.332's, and
  `--help` run on darwin-arm64: the same 34 hook event names in the same order
  (`PreSkillShellCommand`, new in 2.1.332 by `strings` beside 2.1.331 on 2026-11-25,
  still last), the same SessionEnd reasons
  and SessionStart sources, no slash command new or gone (`/radio` and `/stickers` now
  belong to a built-in plugin), no `CLAUDE_CODE_*` or `ANTHROPIC_*` name gone and 17
  `CLAUDE_CODE_*` names new, none of them spelled in `src/`. 49 of the 52 `--help` pages
  (the root command and every subcommand two levels down) are byte-identical; the other
  three changed only wording, so `--help` names no new flag; the binary adds two hidden
  ones, `--launch-model-request` and `--instruction-dirs`, used by background and runner
  launches (`strings`). `--version` still prints `2.1.333 (Claude Code)`.
- **2.1.334 has the same hook events, end reasons and start sources as 2.1.333.**
  2026-12-02, `strings` of the darwin-arm64 and linux-arm64 builds beside 2.1.333's, and
  `--help` run on darwin-arm64: the same 34 hook event names in the same order, the same
  SessionEnd reasons and SessionStart sources, no slash command new or gone, no
  `CLAUDE_CODE_*` or `ANTHROPIC_*` name gone and 8 `CLAUDE_CODE_*` names new, none of them
  spelled in `src/`. 51 of the 52 `--help` pages are byte-identical; the one new flag is
  `claude gateway --check <checks...>`, and the list of root flags that take a value is
  the same. With Koloft's launch shape (`--settings` holding the hooks, two
  `--plugin-dir`s that carry only skills, `--append-system-prompt-file`), a fresh start,
  a second fresh start in the same `HOME` and a `--resume` each fired the `--settings`
  SessionStart hook exactly once, on 2.1.333 and on 2.1.334, and both plugins' skills
  reached the first request every time (python pty, scratch `HOME`, a stand-in Messages
  API). That run does not show whether the late-plugin path the 2.1.334 changelog names
  ran.
- **2.1.335 adds a 35th hook event, `Interrupt`, and an older build that meets it in
  `--settings` stops at a blocking dialog.** `strings` of the darwin-arm64 and
  linux-arm64 builds beside 2.1.334's (2026-12-03): the 34 names of 2.1.334 (the 33
  counted above, then `PreSkillShellCommand`, last, which `strings` first showed in
  2.1.332) in the same order with `Interrupt` after `StopFailure`; the same SessionEnd
  reasons `clear`, `resume`, `logout`, `prompt_input_exit`, `other`; no `ANTHROPIC_*` name new or gone;
  `CLAUDE_CODE_` names new `EVAL_MOCKED_TOOLS`, `LAUNCH_FOLDER_PLUGINS_TRUSTED` and
  `REMOTE_TOOLS_MCP_ONLY`, gone `PROJECT_DOC_LOOK_TIMEOUT_MS`, none spelled in `src/`.
  Of 90 `--help` pages (the root and every subcommand two levels down, darwin-arm64), 89
  are byte-identical; `claude mcp add` gains `--web`.
  - Run the same day on darwin-arm64 (a python pty with `pyte`, a scratch `HOME`, a
    stand-in Messages API, Koloft's hooks in `--settings` plus an `Interrupt` entry):
    it fired once per stopped turn, about 0.1 s after the key, with the usual keys
    (`session_id`, `transcript_path`, `cwd`, `prompt_id`, `permission_mode`, `effort`)
    and `source`, `reason`, `via`. Esc or a typed Ctrl+C, while text streamed, during a
    Bash call or before any text came back: `"source":"user","reason":"stop",
    "via":"terminal"`. A PermissionRequest hook answering `deny` with `interrupt: true`:
    `"source":"system","reason":"permission_denied"`. Esc in a permission dialog:
    `"source":"user","reason":"permission_denied","via":"terminal"`. Not fired: a
    SIGINT or SIGTERM to the process, `/clear` typed mid-turn (queued until the turn
    ended), a PreToolUse deny. A PreToolUse `continue: false` ended the turn with
    neither `Stop` nor `Interrupt` (1 run). Read, not run: `source` can also be
    `session` (another session's Claude), `reason` also `rewind` or `other`; its output
    is ignored; it is behind the remote flag `tengu_jolly_tulip`, on by default.
  - 2.1.293 and 2.1.334 with an `Interrupt` key in `--settings` open "Settings Warning"
    (`hooks.Interrupt: Unknown hook event "Interrupt" was ignored`, with `1. Continue`,
    `2. Fix with Claude`, `3. Exit and fix manually`) at the start of an interactive
    session, and SessionStart does not fire until it is answered (1 run on 2.1.293, about
    15 on 2.1.334; without the key, none). Under `-p`, 2.1.334 prints the warning on
    stderr and exits 0; 2.1.293 prints nothing. A user or project `settings.json` naming
    it was not tried. So each launch asks the `claude` it is about to start for its
    `--version` and hands it settings that name `Interrupt` only from 2.1.335 on
    (`has_the_interrupt_hook` in `claudeHooks.ts`, run by the shim and by a remote tab's
    run script); a version it cannot read counts as older.
  - Run inside Koloft on 2026-12-26, CC 2.1.358, darwin-arm64 and linux-arm64 (the Docker
    SSH lab), a stand-in Messages API, throwaway homes: one `Interrupt` per stopped turn
    on both, `"source":"user","reason":"stop","via":"terminal"`, its `prompt_id` the
    stopped turn's, also for a turn that a waiting line opened. Not fired: Esc in an idle
    session, a background subagent stopped with `TaskStop` or ended by itself, an Esc
    during a Bash call that moved the command to the background instead of stopping the
    turn (that turn ended with a `Stop`). A foreground subagent's Interrupt was not seen,
    so whether one ever carries `agent_id` is not known. With 2.1.334 the same launches
    opened no "Settings Warning", local and remote.
  - An Esc while a typed line waits: `Interrupt` can reach the hook log about 0.3 s before
    the waiting line's record is in the transcript (local; up to 2.6 s after the Esc in a
    remote tab, whose transcript is pulled), and the line's own turn fires no
    UserPromptSubmit (§2). So Koloft waits 1 s before it takes the hook as the end, 5 s
    when a line came during the turn.
- **2.1.336 keeps 2.1.335's 35 hook events.** `strings` of the darwin-arm64 and
  linux-arm64 builds beside 2.1.335's (2026-12-04): the same 35 names in the same order,
  the same SessionEnd reasons `clear`, `resume`, `logout`, `prompt_input_exit`, `other`
  and SessionStart sources `startup`, `resume`, `clear`, `compact`, `fork`; no
  `CLAUDE_CODE_*` or `ANTHROPIC_*` name gone; 16 `CLAUDE_CODE_` names new (among them
  `RETRY_WATCHDOG_MAX_SUBAGENT_MODEL_LIMIT_WAIT_MS`, `RELAUNCH_FOLDERS_LEFT_OUT`,
  `OWNER_TYPING_WAKE_AT`) and `BASH_DEFAULT_BACKGROUND_TIMEOUT_MS`, none spelled in
  `src/`. All 90 `--help` pages (the root and every subcommand two levels down,
  darwin-arm64) are byte-identical to 2.1.335's. Under `claude -p --output-format
  stream-json --verbose` against a stand-in API the init record names the same 44
  `slash_commands`, 4 `terminal_slash_commands`, 22 tools, 5 agents and 16 skills on both.
- **2.1.337 keeps 2.1.336's 35 hook events.** `strings` of the darwin-arm64 build beside
  2.1.336's (2026-12-05): the same 35 names in the same order on both — `PreToolUse,
  PostToolUse, PostToolUseFailure, PostToolBatch, Notification, UserPromptSubmit,
  UserPromptExpansion, SessionStart, SessionEnd, Stop, StopFailure, Interrupt,
  SubagentStart, SubagentStop, PreCompact, PostCompact, PreModelSwitch, PostModelSwitch,
  PermissionRequest, PermissionDenied, Setup, TeammateIdle, TaskCreated, TaskCompleted,
  Elicitation, ElicitationResult, ConfigChange, WorktreeCreate, WorktreeRemove,
  InstructionsLoaded, CwdChanged, FileChanged, DirectoryAdded, MessageDisplay,
  PreSkillShellCommand` — and the same SessionEnd reasons and SessionStart sources; no
  `ANTHROPIC_*` name new or gone; 13 new `CLAUDE_CODE_*` names and
  `CLAUDE_PROJECT_RUNTIME_GLOBS` and `CLAUDE_RUNNER_REPORT_READY_IDLE`, none in `src/`; of
  them `CLAUDE_CODE_STARTER_SAVES_NOTHING` is in §9, and
  `CLAUDE_CODE_DISABLE_UNCHECKED_ACTIONS_ERROR` turns off the new exit 1 of a `-p` run
  auto mode could not check an action of (the changelog); `CLAUDE_CODE_ARTIFACT_PREVIEW`,
  `…_PREVIEW_EMULATOR` and `…_ARTIFACT_ROOM` gone, none of them used by Koloft.
- **2.1.339 takes the 35 known hook events and fires the sources and reasons below as
  2.1.337 does; new names were not listed.** 2026-12-08, CC 2.1.337 and 2.1.339 linux-arm64 in the e2e SSH lab
  image, a stand-in API, one run per line. `-p` with `--settings` listing the 35 names
  above was taken with nothing on stderr on both; one made-up name more got `Unknown hook
  event … was ignored` on both (the "Valid events:" list it prints is cut at
  `InstructionsLo` on both builds, so a 36th name cannot be ruled out this way). A logging
  hook saw `startup` … `other` for a `-p` start, `resume` … `other` for `-p --resume`,
  `clear` / `clear` (a new id) for `/clear` in a TUI `--resume`, and `prompt_input_exit`
  for `/exit`, the same on both; the sources `compact` and `fork` and the reasons
  `resume` and `logout` were not probed. Every env name Koloft passes is in both binaries'
  bytes. macOS `strings` fails on the 2.1.339 binary ("malformed object"), which is
  compiled ahead of time; `grep -a` reads its strings, but they run together in one table,
  so a full list of names added and gone was not made.
  Rechecked 2026-12-09 on CC 2.1.340 beside 2.1.339, darwin-arm64 (a stand-in API, a
  python pty with `pyte` for the TUI, one run per line): the same 35 events. The `/hooks`
  menu, opened at "All events", says "35 events · 0 with hooks" on both builds, and the 31
  names read off its scrolled pages (`PreToolUse` … `CwdChanged`) come in the same order
  on both. A `-p` run with a hook on each of the 35 names printed nothing on stderr on
  both; one made-up name more got `Unknown hook event … was ignored` on both (its "Valid
  events:" list is cut short at `CwdChange` here). A logging hook saw `startup` … `other`
  for `-p`, `resume` … `other` for `-p --resume`, `clear` / `clear` for `/clear` in the
  TUI, and `prompt_input_exit` for `/exit`, Ctrl+C twice and Ctrl+D twice at an empty
  input box (each exited 0); the same on both. Not probed: the sources `compact` and
  `fork`, the reasons `resume` and `logout`, linux-arm64. Every env name Koloft passes
  (`CLAUDE_CODE_DISABLE_ADVISOR_TOOL`, `CLAUDE_CODE_OAUTH_TOKEN`,
  `CLAUDE_CODE_SUBAGENT_MODEL(_FORCE)`, `CLAUDE_CODE_DISABLE_1M_CONTEXT`,
  `CLAUDE_CODE_FORCE_SYNC_OUTPUT`, `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS`,
  `CLAUDE_CODE_TMPDIR`, `CLAUDE_CONFIG_DIR`, the `ANTHROPIC_*` model and auth names) is
  in both binaries (`grep -a`); only `CLAUDE_CODE_DECSTBM` is in neither — §12 already
  says 2.1.327 dropped it, and Koloft still sets it.
- **2.1.345 adds `model` and `context_window` to the tool, permission and Stop hooks;
  the order of events is the same.** 2026-12-11, CC 2.1.345 beside 2.1.341, darwin-arm64,
  the TUI in a python pty with `pyte`, a throwaway `HOME`, a stand-in Messages API, a
  logging hook on 16 events next to Koloft's own `hookSettings()` and hook script (the
  `record-only` kind), one run per line. On 2.1.345 `PreToolUse`, `PermissionRequest`,
  `PostToolUse` and `Stop` carry `"model": "claude-opus-5-5"` (a plain
  string) and `"context_window": {"context_window_size": 1000000}`; 2.1.341 sends neither
  there. `SessionStart` with `source: "startup"` carries `model` on both builds, and
  `SessionStart` `clear`, `UserPromptSubmit` and `SessionEnd` carry neither on both. The
  order was the same on both: `startup`, `UserPromptSubmit`, `Stop`, `SessionEnd`
  `prompt_input_exit` for one turn and `/exit`; `SessionEnd` `clear` then `SessionStart`
  `clear` (a new id) for `/clear`; `PreToolUse`, `PermissionRequest`, then `PostToolUse`
  after `1` on a Bash box, and nothing after an Esc on it. The status log Koloft's hook
  script wrote (`tab1.status.jsonl`, the Bash-box run and the `/clear` run, every value
  reduced to its type) had the same lines with the same fields on both builds, except
  that an `ask` line holds the whole hook input, so on 2.1.345 it also holds `model` and
  `context_window`, which `claudeAsks.ts` does not read. Not run: linux-arm64. The same
  changelog's fixes for an
  `async` hook that exits 2 and for `$CLAUDE_PROJECT_DIR` after `/cd` were not run: every
  hook `hookSettings()` writes is a plain command hook with no `async`, and none names
  `$CLAUDE_PROJECT_DIR` (read from the code).
- **2.1.346 fires the same hooks in the same order, with the same keys, as 2.1.345.**
  2026-12-12, CC 2.1.346 beside 2.1.345, darwin-arm64, the TUI in a python pty with
  `pyte`, a throwaway `HOME`, a stand-in Messages API, `--permission-mode default`, a
  logging hook on 16 events in a `--settings` file, one run each (the 2.1.345 run done
  twice). One session: two turns, a Bash box answered `1`, a Bash box closed with Esc, a
  `!` command stopped with Esc, `/clear`, one more turn, `/exit`. Both builds logged the
  same 19 events in the same order (`SessionStart` `startup`, `UserPromptSubmit` and
  `Stop` per turn, `PreToolUse`, `PermissionRequest`, `PostToolUse` after `1`, only
  `Stop` after the Esc on the box, `SessionEnd` `clear` then `SessionStart` `clear`,
  `SessionEnd` `prompt_input_exit`), and each event's input had the same keys on both.
  Koloft's own `hookSettings()` and hook script were not run this time. Not run:
  linux-arm64.
- **2.1.347 fires the same hooks in the same order, with the same keys, as 2.1.346, and
  shows a `SessionStart` hook's `systemMessage` after `/clear`.** 2026-12-15, CC 2.1.347
  beside 2.1.346, darwin-arm64, the TUI in a python pty with `pyte`, a throwaway `HOME`
  with `"tui": "default"`, a stand-in Messages API, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`,
  `--permission-mode default`, a logging hook on 16 events in a `--settings` file, one run
  each. One session: two turns, a `touch` Bash box answered `1`, a second box closed with
  Esc, `!sleep 8` stopped with Esc, one more turn, `/clear`, one more turn, `/exit`. Both
  builds logged the same 20 events in the same order, and each event's input had the same
  keys on both. On both, the Esc on the second box was followed by no `Stop` (OSC 7501 went
  `idle`; the next hook was the next prompt's `UserPromptSubmit`), unlike the 2.1.346 bullet
  above; one run, timing not varied. A `SessionStart` hook printing `systemMessage` and
  `additionalContext`: the context reached the next request after `startup` and after
  `/clear` on both builds; the message showed on screen after `startup` on both and after
  `/clear` only on 2.1.347. Koloft's start hook prints only a conductor's
  `additionalContext` (`claudeHooks.ts`, read from the code, not run). Not run: linux-arm64.
- **2.1.348 fires the same hooks in the same order as 2.1.347; only `UserPromptSubmit`
  gains `attachments`.** 2026-12-16, CC 2.1.348 beside 2.1.347, darwin-arm64, the TUI in a
  python pty with `pyte`, a throwaway `HOME`, a stand-in Messages API, `--permission-mode
  default`, a logging hook on 18 events, one run each. One session: two turns, a Bash box
  answered `1`, a second box closed with Esc, `!sleep 8` stopped with Esc, a pasted PNG
  path, `/rename`, two turns, `/clear`, one turn, `/exit`. Both builds logged the same 26
  events in the same order with the same keys, except that the picture turn's
  `UserPromptSubmit` on 2.1.348 also carries `attachments`, after `prompt` (§17). After
  `/rename`, `UserPromptSubmit` and the `clear` `SessionStart` carry `session_title` on
  both. A `!` command fires a `Stop` on both. Not run: linux-arm64.
- **2.1.351 fires the same hooks in the same order as 2.1.348.** 2026-12-17, CC 2.1.351
  beside 2.1.348, darwin-arm64, the session of the bullet above with Koloft's launch env
  (`CLAUDE_CODE_FORCE_SYNC_OUTPUT=1`, no `TERM_PROGRAM`), one run each: 22 events, the same
  in the same order with the same keys on both builds, the picture turn's
  `UserPromptSubmit` carrying `attachments` on both. The run above logged 26; both builds
  logged 22 under this probe, so the gap lies between the two probes, not the builds, and
  which events make it up was not looked at. This probe's `!sleep 8` stopped with Esc
  fired no `Stop` on either build. Not run: linux-arm64.
- **2.1.352 fires the same hooks in the same order as 2.1.351 in this session; a line
  typed behind a `/clear` typed mid-turn differs (§13).** 2026-12-18, CC 2.1.352
  beside 2.1.351, darwin-arm64, the TUI in a python pty with `pyte`, a throwaway `HOME`, a
  stand-in Messages API, Koloft's launch env (`CLAUDE_CODE_FORCE_SYNC_OUTPUT=1`, no
  `TERM_PROGRAM`, no telemetry switch), `--permission-mode default`, a logging hook on 18
  events in a `--settings` file, one run each. The session of the 2.1.348 bullet (two
  turns, a `touch` box answered `1`, a second box closed with Esc, `!sleep 8` stopped with
  Esc, a pasted PNG path, `/rename`, two turns, `/clear`, one turn, `/exit`): 25 events on
  both, the same in the same order with the same keys, `attachments` on the picture turn's
  `UserPromptSubmit` and `session_title` after `/rename` on both. This round's probe was
  rebuilt, so its 25 is not comparable with the 22 above; only the two builds under one
  probe are. Neither Esc fired a `Stop` on either build. A `/compact` (the §2 bullet of
  this date) fired `PreCompact`, `SubagentStop`, `SessionStart` `compact`, `PostCompact`
  on both. Not run: linux-arm64.
- **2.1.353 fires the same hooks in the same order as 2.1.352, with the same keys, and
  Koloft's own hook script writes the same lines.** 2026-12-19, CC 2.1.353 beside 2.1.352,
  darwin-arm64, the TUI in a python pty with `pyte`, a throwaway `HOME`, a stand-in
  Messages API, an `apiKeyHelper` key, Koloft's launch env, `--permission-mode default`,
  one `--settings` file made by Koloft's own `hookSettings()` and `HOOK_SCRIPT` (bundled
  from `claudeHooks.ts`) with a logging hook added on 21 events; no `.answerable` file, so
  Koloft's `PermissionRequest` hook only records (`asked`). Two runs each (one with
  `TERM_PROGRAM=iTerm.app`). One session: a turn, a `touch` Bash box answered `1` after
  10 s, 76 s idle, a 3 s turn, `/clear`, a turn, `/exit`. Both builds logged the same 18
  events in the same order, each with the same keys in the same order (`SessionStart`
  `startup`, `UserPromptSubmit` and `Stop` per turn, `PreToolUse`, `PermissionRequest`,
  `Notification` `permission_prompt`, `PostToolUse`, `PostToolBatch`, `Notification`
  `idle_prompt`, `SessionEnd` `clear`, `SessionStart` `clear`, `SessionEnd`
  `prompt_input_exit`), and Koloft's status log and `<tab>.json` were the same line for
  line apart from ids and paths. The changelog's `SubagentStop` fix (a subagent that
  reports through `SubagentHandback`) and `FileChanged` fix were not run: Koloft
  registers neither hook. Not run: linux-arm64.
- **2.1.355 fires the same hooks in the same order as 2.1.353, with the same keys and
  `message` texts, and Koloft's hook script writes the same lines.** 2026-12-22, CC
  2.1.355 beside 2.1.353, darwin-arm64, the setup of the bullet above with `--model opus`
  and a logging hook on 22 events, two runs each: a turn with a `touch` Bash box answered
  `1`, 76 s idle, a turn, a 3 s turn, `/clear`, a turn, `/exit`. Both logged the same 23
  events; the status log (16 lines), `<tab>.json` and `<tab>.said` were the same apart from
  ids, paths and the model's name. `opus` asked for `claude-opus-5-5` on 2.1.353 and
  `claude-opus-5-6` on 2.1.355, both with `context_window_size` 1000000 and effort
  `medium`. linux-arm64 2.1.355 in the e2e SSH image (a shorter session, five runs) gave
  the same hooks and Koloft lines for a turn, a Bash box, `/clear` and `/exit`.
- **With a config folder that cannot be written, 2.1.353 skipped `SessionStart`; 2.1.355
  runs it.** 2026-12-22, darwin-arm64, the same setup, `~/.claude` made mode 555 before the
  start, one run each: 2.1.353 printed "SessionStart:startup hook failed" with an `EACCES`
  on a `mkdir` under `~/.claude`, and Koloft's script got no `start`; 2.1.355
  fired it and the script wrote `start`. The other hooks fired on both, the session worked,
  no question waited, and neither wrote a registry file or a transcript.
- 2.1.354 was not run in any 2026-12-22 bullet of this file that compares 2.1.353 with
  2.1.355, so a change named there may have come with either.
- **2.1.357 does what 2.1.355 does in every case Koloft leans on.** 2026-12-23, CC 2.1.357
  beside 2.1.355, darwin-arm64, the TUI in a python pty at 120×40, Koloft's own hook script
  plus a logging hook on 22 events, `--model opus`, a stand-in Messages API, one run per case
  unless said. The same: the session of this section's 2.1.355 bullet (23 events, 16 status
  lines, 122 records, the registry keys); a sub-agent in front, in the background and
  failing; failed, refused and `schema_enforcement_failed` turns (§34); a Stop block (§21);
  worktree exits (§4); `/rewind`, `/compact`, `/clear` and the model and effort after a
  resume (§3); `--bg`, `logs`, `stop`, `respawn` and `rm` (§5, two runs); the permission,
  question, plan and trust boxes, 7501 frames and terminal modes (§12, §14, §39); a `Read`
  rule and an @-mention (§33); Koloft's one-shot (§9); the requests of a TUI start, of `-p`
  with each sign-in and model alias, and of `/code-review high` (§7, §20, §31); the 58
  `--help` pages, byte for byte. No `CLAUDE_CODE_*`, `ANTHROPIC_*` or `*_MODEL` name came or
  went. linux-arm64 (Docker `--network none`, user `node`, `node:22-bookworm`): a turn, a Bash
  box, `/clear` and `/exit` gave the same hooks, 7501 frames, terminal modes, registry keys
  and records. Fullscreen scrolling in a hidden Koloft window drew 0 torn frames with
  Koloft's launch as it is. One thing is not settled: for a line queued during a turn,
  2.1.357 wrote its `api-request-blob` and `api-request` before its `user` record in 3 of 41
  tries, 2.1.355 in 0 of 41; no Koloft code reads the blob. The one new name is the flag
  `tengu_russet_teasel`; what it gates cannot be read from the binary. 2.1.356 was not run,
  so a change may have come with either.
- **2.1.358 does what 2.1.357 does in every case Koloft leans on.** 2026-12-24, CC 2.1.358
  beside 2.1.357, the setup and the cases of the bullet above, on darwin-arm64 and (its
  shorter session) on linux-arm64: the same hooks, status lines, 7501 frames, transcript
  records, registry keys, boxes, requests and `--help` pages. What differed between two runs
  (an extra `ai-title` record; whether the feature flags had landed when a session was
  resumed) differed between two runs of 2.1.357 too. A line queued during a turn had its
  `user` record first in 18 of 18 tries on each build. No `CLAUDE_CODE_*` or
  `ANTHROPIC_*` name, model name or command-line flag came or went; the one new name is the
  feature flag `tengu_rusty_kestrel`, and what it gates cannot be read from the binary. The
  changelog has one line, on how auto mode judges an `rm` in Git Bash on Windows. Fullscreen
  scrolling in a hidden Koloft window drew 0 torn frames with Koloft's launch as it is, and
  34 with the launch fix undone.

Evidence: live experiments E1–E8, 2026-08-10, claude 2.1.227; enums read from CC 2.1.238 source on 2026-08-22. Koloft dependents: the `EVICTING_END_REASONS` whitelist
in `src/agents/claude/main/backend.ts` (marked `CC§1`); `sessionTracker.bindSession` (it takes
the hook's `cwd` — the launch-directory entry above) and `followWorktreeState` (which
then moves the root to the worktree the last `worktree-state` names); the start line in
the status log (`HOOK_SCRIPT` in `src/plugins/sessions/main/hooks.ts`), which `ClaudeBackend` applies in
order with the turns and holds back until the tab's shim registration;
`test/e2e/fixtures/fake-claude.js`
mimics this section (SessionEnd `other` on SIGTERM too, like the real one).

## §2 Transcript on disk

- **Lazy write: the jsonl is only created at the first user message**, while
  SessionStart fires with the jsonl path already filled in — a non-empty path ≠ an
  existing file (a 77s gap was measured between bind and first write). **Exception:
  `/clear` writes the new id's jsonl immediately**, so the "after /clear, before the
  first prompt" window does not actually exist. (Verified live 2026-08-24; CC version
  not recorded.)
- **A `-w` session's transcript sits in the WORKTREE's slug while the session is alive,
  and a clean `/exit` moves it to the root checkout's slug**, leaving the worktree slug
  directory empty (§4). A session that was killed never moves. (Measured 2026-09-03,
  2.1.259.) So the slug alone does not say whether a session is bound to a worktree:
  of 535 transcripts (2026-08-10, CC 2.1.220–227), 116 carry a worktree-state record —
  90 in the repo-root slug, 26 in the worktree's own slug. Two independent axes: the
  slug the transcript lives in decides the resume starting directory; the presence of
  worktree-state decides whether the re-enter applies. That the 90-vs-26 split is
  exited runs versus killed ones is inferred, not checked.
- **worktree-state record shape**:
  `{"type":"worktree-state","worktreeSession":{originalCwd, preEnterOriginalCwd, worktreePath, worktreeName, worktreeBranch, originalBranch, originalHeadCommit, sessionId}}`.
  Position census: 86/116 on line 4, 23 on lines 2–3, deepest at line 236; 2/535 sit
  beyond the 256KB head-scan window (treated as unbound — accepted fallback).
  **`worktreeSession.sessionId` differs from the file's own id in 14/116 samples**
  (the binding is inherited from a predecessor session). The record also carries a
  top-level `sessionId` (seen 2026-09-24, CC 2.1.281, one transcript).
- **CC keeps re-writing `worktree-state` through the run, so the LAST one sits near the
  end of the file** and says where the session is now; the first one only says where
  it started. Census 2026-09-23, CC ≤2.1.281, 313 transcripts carrying one: the last
  record sat at most 49KB from the end (p90 27KB).
  241 ended on `worktreeSession: null` (left the worktree), all in the root checkout's
  slug; 70 ended bound, all in a worktree's slug; 2 ended bound in the root slug.
  Measured by reading every `~/.claude/projects/*/*.jsonl` on the dev Mac.
  **The re-write does not come every turn, so no fixed tail size is enough.** Measured
  2026-10-15 (python pty, scratch `HOME`, haiku, a throwaway one-commit repo, one run per
  binary): a session that entered a worktree with `EnterWorktree` and left it with
  `ExitWorktree` in its first turn, then took two more turns (a Bash `echo` and a plain
  reply), ended with its last `relocated` + `worktree-state: null` pair 25 KB from the
  end on 2.1.300 (the two turns added 13 KB and 7 KB, no new pair) and 6 KB from the end
  on 2.1.299 (its Bash turn wrote a fresh pair, the plain turn added 6 KB; what triggers
  a re-write is not probed). In a `-w` session on 2.1.300 the pair was re-written twice
  inside the first turn (before and after the API call) and not at all in the second.
  Since 2.1.300 a tool result is on disk twice (the `api-request` records, below), so a
  few turns after a move can push the last pair past any fixed window; Koloft's rescan
  in `claudeSessionStore.ts` reads the tail in doubling chunks until one holds a
  `worktree-state` or `relocated` line.
- **Auto-memory lives beside the transcripts, in `~/.claude/projects/<slug>/memory/`**
  (`MEMORY.md` plus one `.md` per memory), and CC writes it with the ordinary
  Write/Edit tools, so memory files land in the transcript's file writes like any
  other. A sweep on 2026-10-01 (CC up to 2.1.287) of the 398 transcripts touched in the
  last 30 days found 927 Write/Edit calls on files under such a `memory/` folder.
- **A plan-mode plan is a file in `~/.claude/plans/<slug>.md`, written with the ordinary
  Write tool**, after which CC calls `ExitPlanMode` with input `{plan, planFilePath}`;
  `plan` is the file's text. So a plan file lands in the transcript's file writes like
  any other. Seen in a real plan turn (CC 2.1.286, transcript re-read 2026-10-09); the
  2.1.288 binary's strings agree and also hold a `plansDirectory` setting and a
  `<slug>.workshop.md` name, neither seen in use.

- **Message-line field vocabulary**: jsonl message lines carry
  `cwd / gitBranch / timestamp / sessionId / version`; a `summary` record is NOT
  guaranteed to exist. **`gitBranch` can lag** — a worktree session was measured
  recording `main` — so the field does not say which checkout the file belongs to.
  (V1, CC 2.1.225.) A sweep on 2026-09-24 of all 210 transcripts then on disk (CC up to
  2.1.281) found 0 with a `summary` record and 78 with an `ai-title`.
- **A session a claude ran under another session has `"nestedSession":true` on each of its
  conversation records, and `/resume` hides it while both the first and the last of those
  records carry the mark.** Measured 2026-12-25 on CC 2.1.358, darwin-arm64 and
  linux-arm64 (Docker, `--network none`), the same on both: scratch `HOME` and
  `CLAUDE_CONFIG_DIR`, a stand-in Messages API, a python pty, `--debug-file`.
  - A claude started with `CLAUDECODE`, `CLAUDE_CODE_CHILD_SESSION`,
    `CLAUDE_CODE_SESSION_ID`, `CLAUDE_CODE_ENTRYPOINT` and `CLAUDE_PID` set wrote
    `"userType":"external","entrypoint":"cli","nestedSession":true,"cwd":…` on every
    `user`, `assistant`, `attachment` and `system` record, from the first one on. The
    records with no `userType` (`mode`, `last-prompt`, `cost-state`, `api-request` …)
    carry no mark. A claude started with none of those names wrote the field nowhere. The
    mark does not name the session that started it.
  - `/resume` in the same folder left it out; the debug log says `filtered from /resume:
    started by another session`.
  - Resumed by a claude with none of those names, one turn: the new records have no mark
    and `/resume` lists the session. The other way round, a plain session resumed for one
    turn with those names set gets marked records at its end and stays listed.
  - Transcripts written by hand (darwin-arm64 only), three turns each, marked or not, some with a last record
    of 200 KB: marked-marked-marked and marked-plain-marked were hidden,
    marked-marked-plain and plain-marked-marked were listed. The same fields with
    `nestedSession` put before `userType` were all listed, so CC matches the text in the
    order it writes it.
  - Not run: `/resume` across several folders.
- **2.1.319 knows one more record type, `resume-head-vouch`**
  (`{"type":"resume-head-vouch","sessionId":…,"sum":…}`), appended when a resume loads
  the transcript through a new side file `<slug>/<id>/resume-head.jsonl`. That load runs
  only with `CLAUDE_CODE_TRANSCRIPT_TAIL_LOAD` set, which Koloft never sets; the loader
  skips the record. Were it set, a vouch landing after a `continued-in` (§5) would hide
  it from `continuedInOf` in `src/main/hookRouting.ts`, which reads only the last line.
  (`strings`, darwin-arm64 and linux-arm64, 2026-11-07, not run: inferred, not
  checked.) `custom-title` is still written as
  `{"type":"custom-title","customTitle":…,"sessionId":…}`: `/rename probe-title-xyz`
  typed in a pty on 2.1.318 and 2.1.319 wrote the same record on both (2026-11-07). On a
  failed save 2.1.319 adds "The new name may not last: the session transcript could not
  be updated" (`strings`, not triggered).
- **The slug is built from the PHYSICAL directory, with every symlink resolved.**
  Started through a symlinked path, CC files the transcript under the real path's slug
  and records the real path as `cwd`; the typed path's slug is never created. Measured
  2026-09-10 on CC 2.1.267: a real folder `/private/tmp/slugprobe/real` with a symlink
  `link` beside it, `sh -c 'cd …/link && claude -p "say hi" --session-id …'` (the shell
  kept the logical path — `pwd` said `link`, `pwd -P` said `real`); the only new
  directory was `~/.claude/projects/-private-tmp-slugprobe-real`, and every `cwd` in the
  jsonl read `/private/tmp/slugprobe/real`. So anything that guesses a slug from a path
  a person typed has to resolve it first (Koloft dependent: a remote workspace's mirror,
  `src/main/remote/` — the heartbeat asks the machine for `pwd -P`).
- **Over-long cwds get a truncated slug plus a 6-char suffix** (measured
  `…-sequential-bak-ezjn6r`) — `encodeCwd` direct concatenation can miss; matching
  needs a prefix match plus a read-back of the jsonl's first `cwd`. (2026-08-08.)
  Rechecked 2026-12-08: CC 2.1.337 and 2.1.339 linux-arm64 (the e2e SSH lab image, one `-p`
  run each) both wrote a 210-char cwd's transcript under its first 200 slug chars plus
  `-1r7vc7`. The 2.1.339 changelog's "conversations not being saved on encrypted Linux home
  folders when the project path is long" was not probed: no encrypted home was at hand.
  Rechecked 2026-12-09: CC 2.1.339 and 2.1.340 darwin-arm64, one `-p` run each in a
  210-character cwd, both wrote the transcript folder as the first 200 slug characters
  plus a `-` and 6 characters (207 in all).
- **Per-session scratchpad on disk**:
  `<resolved /tmp>/claude-<uid>/<slug>/<sessionId>/scratchpad` (lazily created —
  usually absent at bind time). **The slug is not always the jsonl's**: `scratchpad/`
  sits under the slug of the folder the claude process was started in, while the
  transcript and `tasks/` sit under the slug of the folder the session is in now. So a
  `claude -w` started in the main checkout, or a session that entered a worktree with
  the EnterWorktree tool, keeps `scratchpad/` under `<main checkout slug>` and `tasks/`
  under `<worktree slug>`; a claude started inside the worktree keeps both under
  `<worktree slug>`. Measured 2026-09-29 on CC 2.1.284: an interactive `claude` started
  in a worktree folder named `/private/tmp/claude-501/<worktree slug>/<id>/scratchpad`
  as its scratchpad when asked; on disk, a `-w` session and an EnterWorktree session
  (CC 2.1.283–2.1.284) had `scratchpad/` under the main checkout and `tasks/` under the
  worktree, and a `-w` session with 96 `worktree-state` records (so, inferred, resumed
  many times from inside the worktree) had both under the worktree. (`claude -p` names
  no scratchpad at all.) Older versions not checked. `tasks/` holds full subagent
  transcripts (single files reach MBs).
  **On CC 2.1.295 an EnterWorktree session keeps `tasks/` under `<main checkout slug>`
  too**, while a `-w` session still keeps it under `<worktree slug>`. Measured
  2026-10-08: a session started in the main checkout that called EnterWorktree, then ran
  two `run_in_background` Bash calls 2 s and 66 min later, had both
  `<id>.output` files (and its subagents' `.output` links) under
  `/private/tmp/claude-501/<main checkout slug>/<id>/tasks/`, with `lsof` showing the
  live shell's fd 1 there, and no `<worktree slug>/<id>` folder at all; a `claude -w`
  session started from the main checkout, with its scratchpad under the main checkout,
  was told by its own Bash tool that a background command wrote to
  `<worktree slug>/<id>/tasks/<task>.output`. So which slug holds `tasks/` cannot be read
  from the transcript's folder or the launch folder; only the `<sessionId>/tasks/` end of
  the path is fixed.
  The per-user folder is `realpath(<base>/claude-<uid>)` (mode 0700). `<base>` differs by
  OS. macOS build: `$CLAUDE_CODE_TMPDIR`, else a fixed `/tmp` — `$TMPDIR` is ignored
  (CC 2.1.286 and 2.1.287 macOS binaries:
  `function NS(){let e=a.CLAUDE_CODE_TMPDIR;if(e)return e;return"/tmp"}`; a session
  started with `TMPDIR=/var/folders/…` still used `/private/tmp/claude-501`). Linux build:
  `$CLAUDE_CODE_TMPDIR`, else Node's `os.tmpdir()`, which follows `$TMPDIR` (2026-10-01,
  CC 2.1.287 linux-arm64 in an `ubuntu:24.04` container, uid 1234, not logged in:
  `function Lb(){let e=a.CLAUDE_CODE_TMPDIR;if(e)return e;return g()}` with `g` =
  `tmpdir`; an interactive session made `/tmp/claude-1234`, with `TMPDIR=/var/tmp/x` it
  made `/var/tmp/x/claude-1234` and nothing under `/tmp`, with `CLAUDE_CODE_TMPDIR` set it
  used that). Under it sits `<slug>/<session id>/scratchpad`, `<slug>` being the
  transcript's project folder name (seen the same day in the same build, turns run against
  a stand-in Messages API through `ANTHROPIC_BASE_URL` + `apiKeyHelper`: default,
  `TMPDIR` set, a symlinked `TMPDIR` (resolved), `CLAUDE_CODE_TMPDIR` set, and a cwd with
  a space and a dot all wrote there). The path reaches the model in the first user
  message's system reminder (`Scratchpad directory: …`), not in `system`. The scratchpad
  exists only while the `tengu_scratch` feature flag is on (2.1.287: `Fw()` =
  `tengu_scratch || isArtifactToolEligible()`); with it off, claude names and makes none,
  which is why an idle, logged-out session showed only the empty per-user folder. The
  remote heartbeat asks the machine for this base and its uid (Koloft dependent:
  `src/agents/claude/main/machineTmp.ts`); through the docker ssh lab a real Linux claude's
  scratchpad, with and without `TMPDIR` from pam_env, was the folder Koloft's Browse
  listed. Koloft does not follow `CLAUDE_CODE_TMPDIR` on this Mac.
- **A live session can move to another checkout, and the transcript moves with it.** The
  `EnterWorktree` / `ExitWorktree` tools relocate a session mid-conversation; on disk that
  is ONE `rename` of the jsonl into the destination directory's slug — **the inode is
  preserved** (measured: 89888511 → 89888511; a file rebuilt under the same name gets a
  new one), and **no hook fires at all**, so the SessionStart path that is Koloft's only
  other source of a transcript path never runs. Census: 191/965 transcripts carry a
  `relocated` record, 652 records in all — 267 naming a worktree, 385 naming a root
  checkout. The session's own directory is no guide: one real session hopped between a
  workspace and three vendored clones 11 times with a plain `cd`, and its transcript
  never moved.
- **`relocated` record shape**: `{"type":"relocated","sessionId":…,"relocatedCwd":"<dir>"}`
  — the field is `relocatedCwd`, there is no `cwd`, no timestamp, and the record is
  usually written two or three times per move. It is the only reliable statement of where
  a move landed, and the records come in pairs with a `worktree-state` (payload `null` on
  the way out).
- **Occasionally a stub is left behind at the old path** instead of nothing: 1/965, same
  session id, 2,831,347 bytes / 994 lines at the new path versus 1,363 bytes / 7 lines
  (an `ai-title` and a `worktree-state`) at the old one. A reader that keeps watching the
  old path does not freeze in that shape — it re-reads a shorter file and zeroes the
  session's spend.
- **With one id in two buckets, `--resume <id>` reads the copy in the bucket of the
  folder it starts in, whichever is larger or newer; from any other folder it finds
  neither.** Measured 2026-12-18 on CC 2.1.352, `claude -p` with a stand-in Messages API
  and a scratch `CLAUDE_CONFIG_DIR`, one run per case: folder A's copy held three turns
  (173 KB, an hour old), folder B's one turn (147 KB, newest). Resumed in A, the model was
  sent A's three turns and the reply went into A's file; resumed in B, B's one turn, into
  B's file; resumed in a third folder C, it printed `No conversation found with session
  ID: <id>` and exited 1. The control, the same build with B's copy deleted, resumed from
  C with A's turns. A resume never makes a second copy: one started in A and resumed from
  B appended to A's file, same inode, and B's bucket was never made. So which copy is
  "the" session is decided by where the resume starts: Koloft starts it from the copy its
  session list picked (the newest by mtime; the row's `cwd`, or that copy's bucket folder
  for a worktree session), and reads that same copy for the session's turns. Census the same day: 0 ids in two buckets among 4,723 transcripts in
  1,805 buckets on one Mac.
- **A subagent cannot enter a worktree** (2 probe runs): asking it to create one is
  refused — "EnterWorktree from a session with a pinned working directory requires
  `path`" — and entering an existing one by path failed too; the parent transcripts
  carried 0 `worktree-state`, 0 `relocated` and 0 sidechain records. So a session move is
  always the main loop's own doing. **This is the entry most likely to drift.**
- **Tool file paths are all but always absolute**: 17 relative out of 18,035 (0.094%),
  every one a `Read`, all in a single repository. A relative one means a file under the
  directory CC stood in on that line, so it has to be resolved as it is read, once.
- **A message typed while claude is busy writes no `user` record.** Measured 2026-10-02,
  CC 2.1.288, interactive session in a scratch `HOME`: a line typed during a running
  `Bash` call left a `queue-operation` record `{operation:"enqueue", content:<text>}`,
  then `{operation:"remove", reason:"absorbed_mid_turn"}`, then an `attachment` record
  `{type:"queued_command", prompt:<text>, commandMode:"prompt", origin:{kind:"human"},
  humanTurn:true}`; the reply came later in the same turn, before one Stop. A line typed
  while idle is a plain `user` record with `origin: {kind:"human"}`. Other `user` records
  carry `origin.kind` `task-notification` (`isMeta` false) or `channel`, and older ones no
  `origin` at all. A sweep of 80 recent transcripts on this Mac (CC 2.1.285–2.1.288,
  2026-10-03): `queued_command` attachments were 9 `prompt`/`human`, 2 `prompt`/`peer`
  (§13), 3 `prompt`/`channel`, 89 `task-notification`; `user` records 261 `human`, 193
  `task-notification`, 7 `channel` and 4 `peer`; every assistant record held at most one
  `text` block, and no `(message.id, text)` pair repeated.
- **Not every non-meta `user` record with no `origin` was typed by a person.** A sweep of
  the 487 main transcripts on this Mac (2026-10-09) found, among those, one opening with
  `<system-reminder>` and three with `<teammate-message teammate_id=…>` (all CC 2.1.111);
  no `<task-notification>` text came without its `origin`.
- **CC deletes transcripts itself**: `claude project purge [path]` — "Delete all Claude
  Code state for a project (transcripts, tasks, file history, config entry)"
  (`claude project --help`, 2.1.281, 2026-09-24).
- **Concurrent sessions do not revert each other's `~/.claude.json` writes from 2.1.259
  on** (changelog: "workspace trust no longer resets"; read 2026-09-18, not measured).
  Before that, a workspace's trust answer (the key is in §9) could be reset.
- **Since 2.1.300 the transcript also records every API request: three new record
  types, and a bigger file.** Measured 2026-10-15, one `claude -p` run of the same
  two-request prompt (a Bash `echo`, then a reply; haiku, scratch `HOME`) on each
  binary: 2.1.299 wrote 25 records, 99,337 bytes; 2.1.300 wrote 33 records, 154,524
  bytes. The extra records: one `api-request-shape` (`{type, shapeHash, shape}`, 39 KB
  here, 83–85 KB in an interactive session — the tool definitions; written once per
  distinct shape), one `api-request-blob` per message sent (`{type, hash, message}` — a
  copy of that user or assistant message, so a tool result is on disk twice), and one
  `api-request` per request (`{type, id, querySource, shapeHash, params, base, keep,
  tail, cacheControl, requestDigest}`, about 1.5 KB). The `assistant` record gained a
  `requestRef`. The `prompt_snapshot` attachment (`systemPrompt`, `tools`, …; 56 KB in
  `-p`, 115–127 KB interactive) is older — 2.1.299 writes it too. Both it and
  `api-request-shape` hold every tool's definition as `{"name":"<Tool>",…}`, so from a
  session's first turn its transcript matches `"name":"AskUserQuestion"` before any call
  (2026-10-20, linux-arm64 2.1.303 and 2.1.304 in the Docker SSH lab, sonnet: a grep of
  the transcript for that string, sampled every 0.3 s, matched after the first turn and
  before the prompt asking for the tool was typed; the call's PermissionRequest came
  ~10 s later). None of the three
  carries `cwd`; the shape and `api-request` records carry `sessionId`, `timestamp` and
  `version`, the blob only `sessionId`. Every Koloft reader that parses records picks
  them by `type` (`extractJsonlMeta`, `extractJsonlTail`, `lastTurnsOfLines`, the usage
  reader, `transcriptSearch`), so they read the same values as before; only the byte
  counts grew (the `worktree-state` tail bullet above). The same three records, with the
  same keys and no `cwd`, on 2.1.301 (2026-10-16, one `-p` run of the same prompt, sonnet,
  the real `HOME` with a scratch `CLAUDE_CONFIG_DIR`: 31 records, 145,974 bytes, one
  36.6 KB `api-request-shape`; that run also wrote `cost-state` and `atis-latch` records,
  which both binaries name — not new, and no Koloft reader picks them). On 2.1.302
  (2026-10-17, seven `-p` runs, haiku, a scratch `CLAUDE_CONFIG_DIR`, `--output-format
  json` or `stream-json`): each transcript held 2 `api-request`, 1 `api-request-shape`,
  3 `api-request-blob`, 1 `cost-state` and 3 `atis-latch` records, 31–32 records and
  150–164 KB in all; 2.1.301 run the same way wrote the same census.

Unless a bullet below says more, it is inferred, not checked.

- **The transcript is append-only.** Once the head of a file has been read to its end
  (or to the scan cap), later writes never change what that head says; a file that
  shrinks was rewritten by someone else. **The one CC path that shrinks a transcript
  is off unless asked for, and never runs in an interactive session**: read from the
  2.1.296 binary (`strings`, 2026-10-11), `CLAUDE_CODE_TRANSCRIPT_LOCAL_GC` is read
  from the environment only (a settings file's copy is dropped with a warning), is off
  when unset, and turns the compaction on only for a `-p` run that is not remote and
  has no SDK url (a cloud worker path falls back to a server flag, also off). When on,
  a file over 5 MiB that gained 20 MiB since the last pass is rewritten into
  `<file>.compact.tmp.<hex>` and renamed over the original, so its inode changes and
  it gets shorter. The same gate in 2.1.299 (`strings`, 2026-10-14); the binary's own
  changelog adds that since 2.1.296 a file is left alone when the rewrite would free
  under 10 % of it, and a managed-policy settings tier may be allowed to set the
  variable (a set naming it next to `policySettings`; not resolved).
- **`ai-title` records repeat.** CC writes the session's `ai-title` again every few
  turns with the same value, so the first one is enough (one 2.1.281 transcript,
  2026-09-24: 56 `ai-title` records).
- **The `ai-title` record reads the same on 2.1.345; only the request that names it
  changed.** 2026-12-11, CC 2.1.345 beside 2.1.341, darwin-arm64, the TUI in a python
  pty, a throwaway `HOME`, a stand-in Messages API, two prompts, one run each. On both the
  title is asked of `claude-haiku-5-5` with no tools and `output_config.format` a JSON
  schema `{"title": string}`; the stand-in's `{"title":"Login page crash"}` became four
  `{"type":"ai-title","aiTitle":"Login page crash","sessionId":…}` records, and the
  session's `~/.claude/sessions/<pid>.json` took the same `name` with `nameSource:
  "auto"`. 2.1.345's instructions add "Name the goal, not the step of the moment (running
  tests, lint, a pull request, merge conflicts)." and say "a new title", and its message
  opens with a `<tools-used-before-summary>` tag ahead of `<session>`. In a session of two
  turns with a Bash box (refused with Esc, then allowed), every record type and every
  key of each (and of its `message`) were the same on both builds; only the first
  `atis-latch` record came later, after the prompt's `attachment` records rather than
  before `api-request-route`.
- **Since 2.1.346 the message sent after an Esc on a running `!` command goes alone;
  2.1.345 put a `<local-command-caveat>` in front of it.** 2026-12-12, CC 2.1.346 beside
  2.1.345, darwin-arm64, the setup of the §1 bullet for 2.1.346, one run per case per
  build. After a turn, `!sleep 8`, Esc 2 s later, Ctrl+U and Backspace to clear the box,
  then `after the esc`: on both builds the Esc stopped the command, put `! sleep 8` back
  in the box in shell mode, and the stopped command never reached the model. On 2.1.345
  the next request's last user message held two text blocks, `<local-command-caveat>The
  command below was run directly in Claude Code, not sent to you as a request, and its
  output goes straight to the user. …` and then `after the esc`, and the transcript held
  an `isMeta` `user` record with that caveat before the `after the esc` record; on 2.1.346
  the request held `after the esc` alone and the transcript had no caveat record. This is
  likely the changelog's "Claude often ignoring your next message after you press Esc on
  … a `!` command". A `!echo hi` with no Esc, then a message, wrote the same records on
  both builds (`<bash-input>`, `<bash-stdout>`, the message; no caveat record). In the
  long session of the §1 bullet every record type and every key of each (and of its
  `message`) were the same on both builds; the only difference was that caveat record
  (13 `user` records on 2.1.345, 12 on 2.1.346). Koloft's `sessionTracker.ts` skips
  `isMeta` records and text that starts with `<bash-input`, `<bash-stdout`,
  `<bash-stderr` or `<local-command`, so a row reads both builds alike (read from the
  code, not run in Koloft). Not run: linux-arm64, and an Esc on `/compact`.
- **The same record types and keys on 2.1.347, but an API error record of a 403 adds
  `apiError: "request_forbidden"`.** 2026-12-15, beside 2.1.346, darwin-arm64, the session
  of the §1 bullet for 2.1.347 and the §34 runs for 2.1.347, one run each: every record
  type, its keys and its `message` keys were the same on both builds, except the
  `isApiErrorMessage` record, which on 2.1.347 carries `apiError: "request_forbidden"` for
  each 403 run (a JSON or an HTML body, API key or `CLAUDE_CODE_OAUTH_TOKEN`) and no
  `apiError` for a 401; `error` stays `authentication_failed`. Koloft reads
  `isApiErrorMessage` and the text, not `apiError` (`grep`).
- **The same record types, keys and counts on 2.1.348.** 2026-12-16, beside 2.1.347,
  darwin-arm64, the session of the §1 bullet for 2.1.348, one run each. On both, `/rename`
  wrote `custom-title`, `agent-name`, then the old `ai-title` once more, and `/clear`
  carried `custom-title` and `agent-name` into the new session; Koloft takes `customTitle`
  over `aiTitle` (`sessionAggregate.ts`). Only one title request came per session, so the
  2.1.348 changelog's "rename … reverting to the old name" was not reproduced. A pasted
  picture is copied on 2.1.348 to `<slug>/<session id>/tool-results/image-<sha256>.png`
  (§17); 2.1.347 writes no such copy.
- **2.1.351 adds a `call-started` record, and in a session whose first turn calls a tool
  it sits before the first `user` record.** 2026-12-17, beside 2.1.348, darwin-arm64, the
  sessions of the §1 bullet for 2.1.351 and of the §3 and §8 bullets of that date, one run
  each. The other record types and keys are the same on both builds. 2.1.351 writes one
  `{"type":"call-started","sessionId","timestamp","toolUseId","name","input","promptUuid",
  "lastRowUuid"}` line when a tool call starts to run (none for a refused call), with no
  `uuid`, `message`, `cwd` or `origin`. When the first turn calls a tool, that line is the
  file's fourth (after `mode`, `permission-mode`, `api-request-route`) and the first with
  a `timestamp`, about 0.1 s later than the prompt's; when the first turn calls none, it
  comes in turn order (line 38 of 87). So `extractJsonlMeta` (`sessionAggregate.ts`) takes
  that tool's start as the session's time, 0.1 s off, and reads the first prompt only if
  it still falls inside `JSONL_SCAN_CAP` (256 KB, `claudeSessionStore.ts`) after that
  line's `input` (325–374 bytes for the Bash calls seen; a first-turn `Write` of a file
  near 256 KB was not tried). Readers that pick records by `type` skip it.
- **2.1.352 adds a `declined-call` record for a refused call and writes less at a resume;
  a compaction writes the same records as on 2.1.351.** 2026-12-18, beside 2.1.351,
  darwin-arm64, the TUI in a python pty, a throwaway `HOME`, a stand-in Messages API, one
  run each of three sessions: the one of the §1 bullet for 2.1.352; one in bypass mode
  (turns of parallel Bash `echo` calls, `/compact`, two more turns, `/compact`, a Bash
  `sleep 4; touch c.txt` stopped with Esc, `/exit`, then `--resume <id>` and one turn);
  and one with two `ToolSearch` calls (`select:` of five, then two, deferred tools) and
  three `/compact`.
  - A box refused with Esc: 2.1.352 writes one `{"type":"declined-call","sessionId",
    "call":{"id","name","fromHost","madeElsewhere","at","input","message","markers"}}`
    line between the `assistant` record holding the `tool_use` and the `user` record
    holding the refusal, with no `uuid`, top-level `timestamp`, `message` or `cwd`;
    2.1.351 writes none. Every other record type, key and count in that session was the
    same on both builds. The refusal came in the session's third turn; one in the first
    turn was not run.
  - Each `/compact` wrote the same 16 lines in the same order on both builds
    (`compact_boundary`, four `user` records, five attachments among them), each within
    2 bytes of the other build's. `compactMetadata` held the same keys on both, and its
    `preCompactDiscoveredTools` the tools loaded so far (five, then seven, then seven). So
    the changelog's "every compaction saved another list of all tool calls" did not show
    in sessions this short (8 Bash calls, up to 3 compactions); which record it meant was
    not found. Auto-compaction was not run.
  - The first turn after `--resume`: 2.1.351 wrote 19 lines (75 KB), among them a
    `skill_listing` attachment, a 61 KB `prompt_snapshot` attachment (the system prompt and
    the whole tool list) and an `api-request-blob`; 2.1.352 wrote 11 lines (8 KB) and none
    of those three. Both reached the prompt box 0.21 s after spawn.
  - A turn of three parallel Bash calls: 2.1.351 also wrote a group of `last-prompt`,
    `mode`, `permission-mode`, `atis-latch` and `api-request-route` between the `tool_use`
    and `tool_result` records (42 lines against 37).
  - Koloft picks records by `type` and reads none of `declined-call`, `prompt_snapshot`,
    `last-prompt`, `mode` or `compactMetadata` (`grep`), so a row reads both builds
    alike (read from the code, not run in Koloft). Not run: linux-arm64.
- **2.1.353 writes the same records as 2.1.352.** 2026-12-19, darwin-arm64, the session
  of the §1 bullet for 2.1.353 (three turns, the second with a Bash box answered `1`,
  `/clear`, one more turn), two runs each: two files, 103 records, in the same order in each file on both
  builds, each record type with the same keys (among them `call-started`, `api-request`,
  `prompt_snapshot`, `stop_hook_summary`, `turn_duration`). The changelog's change to
  `--resume` of a session used in the desktop app was not run (no such session here).
  Not run: linux-arm64.
- **2.1.355 writes the same records as 2.1.353.** 2026-12-22, darwin-arm64, the session of
  the §1 bullet for 2.1.355, two runs each: two files, 122 records, the same types in the
  same order with the same keys. `/compact` and `/clear` after a resume wrote the same
  records too (one run each).
- **A line or a peer message sent during a turn is recorded the same on 2.1.353 and
  2.1.355; only Up after a queued slash command changed.** 2026-12-22, darwin-arm64, the
  TUI in a python pty, bypass mode, a stand-in Messages API, one run per case per build.
  Sent while text streamed, a typed line and a message over the socket each ran as a turn of
  their own; sent during a Bash call, each joined the turn as a `queued_command` attachment.
  The hooks and records were the same on both. With `/clear` queued, then a message queued,
  then Up and Enter: 2.1.353 put both lines in the box and ran them as one `/clear <the
  message>`, so the message was never sent (no `UserPromptSubmit`; a `custom-title` record
  took its words); 2.1.355 takes back only the message, `/clear` stays queued, and the
  message runs in the new conversation. Koloft presses Up only when `koloft session keys`
  is told to.
- **`/rewind` past a resume keeps the permission mode on 2.1.355; 2.1.353 fell back to
  `default`.** 2026-12-22, darwin-arm64, one run each: two turns in `default`, `/exit`,
  `--resume` with `--permission-mode acceptEdits`, a turn, `/rewind` to a prompt from before
  the resume. 2.1.353 then showed "manual mode on" and sent `permission_mode: "default"` in
  every later hook, through `/compact` and `/clear`; 2.1.355 stayed in `acceptEdits`. The
  rewind fires no hook on either build. Koloft does not read `permission_mode` (`grep`).
- **When the transcript cannot be saved, both builds go on with no question; 2.1.355 warns
  in more cases.** 2026-12-22, darwin-arm64, the TUI, a turn and a Bash box, one run per
  case per build. `~/.claude/projects` at mode 555: "⚠ Transcript writes are failing
  (permission denied — EACCES)" on both. `projects` a broken link or a plain file: 2.1.353
  said nothing; 2.1.355 says "⚠ Can't save this conversation · check for a file or broken
  link blocking any part of ~/.claude/projects/<slug>" after the first turn. Every hook
  fired as usual, naming a `transcript_path` that never exists.
- **Streaming repeats the usage record.** The same assistant usage object is written
  several times — 3 times in real transcripts, with the same `message.id` and
  `requestId`. Some records carry neither id and each must count; records with model
  `<synthetic>` carry no real spend.
- **Up to 2.1.306, in a sub-agent transcript the repeats are not the same: they grow.**
  Swept 2026-10-16 on this Mac, every `*.jsonl` under `~/.claude/projects` (3825 files, CC
  2.1.111–2.1.301, field names and numbers only): in main transcripts all 52,548
  `message.id` + `requestId` keys repeat the same usage object; in the
  `<session>/subagents/**` transcripts 32,181 of 44,412 keys have lines with different
  usage, the later ones holding the larger `output_tokens` (a streamed-so-far count),
  in every CC version present. Summing the largest value per key gives 71.3 M output
  tokens across both kinds; summing the first line gives 37.8 M. On 2.1.306 the first
  line of a repeated sub-agent key holds a placeholder `output_tokens` (6–7) and
  `stop_reason: null`; the later line holds the real count and `end_turn`; the other
  usage fields do not change. **From 2.1.307 on the sub-agent repeats are the same, as
  in the main transcript**: the first line already holds the final usage and
  `stop_reason` (the 2.1.307 changelog's "placeholder token usage and an empty stop
  reason" fix; 2.1.308 holds sub-agent assistant lines back from the file until the
  stream ends, `flushHeld` in its strings, read, not run). Measured 2026-10-22, three `claude -p` runs
  per build on 2.1.306 and 2.1.308 (haiku, scratch `HOME` and `CLAUDE_CONFIG_DIR`, one
  Agent call whose sub-agent did a Read and wrote ~300 words): 2.1.306 had 3 growing and
  0 equal repeated sub-agent keys, 2.1.308 0 growing and 3 equal; no key shrank on
  either; the record, `message` and `usage` key sets are the same on both. Taking the
  largest value per key gives the last line's sum on both builds, and older transcripts
  on disk still grow, so that is the rule that counts both. Only short thinking + text
  replies were measured; a long multi-block reply is not probed.
- **A sub-agent transcript names its parent.** Every usage line of
  `<slug>/<sessionId>/subagents/**/*.jsonl` carries the parent's `sessionId` (5042 of
  5042 lines, 2026-10-16), and every main transcript's lines carry its file name's id
  (10867 of 10867).
- **Some CC versions mix subagent turns (`isSidechain: true`) into the main jsonl**,
  their usage records and Esc interrupts included; their spend is the session's, their
  context window and model are not. Which versions was not recorded.
- **An Esc interrupt is a plain user record** whose only text is exactly
  `[Request interrupted by user]`, or `[Request interrupted by user for tool use]` when a
  tool was running, with no `isMeta` (26 of 210 transcripts carry one, sweep
  2026-09-24, CC up to 2.1.281); **no Stop hook fires for an interrupted turn**. Esc
  stops only the main loop; background tasks keep running. Still so on 2.1.335 and
  2.1.334 (2026-12-03, a python pty, a stand-in Messages API, Esc while text streamed
  and during a Bash call, 2 runs each per build; Ctrl+C typed in the pty the same): the
  record is `type: "user"` with content `[{"type":"text","text":…}]`, `rowSource:
  "harness"` and `interruptedMessageId`; a Bash call stopped this way first gets a
  `tool_result` with `is_error: true`. An Esc before any text came back writes no
  interrupt record and no assistant record, only the prompt (4 runs per build). Since
  2.1.335 an `Interrupt` hook also fires (§1).
- **The interrupt record carries a `promptId`: the stopped turn's, the same id its
  UserPromptSubmit hook got as `prompt_id` — except on 2.1.293 when a typed line waits
  in the queue, where it is the waiting line's new id. A line typed while a turn runs
  fires its UserPromptSubmit at once with the running turn's id; when it later runs as a
  turn of its own, that turn has a new id and no UserPromptSubmit of its own (its later
  hooks, `Stop` and `Interrupt`, and the hook of a line typed during it, carry the new
  id).** 2026-12-21, CC 2.1.293 (the minimum) and 2.1.353,
  darwin-arm64, the TUI in a python pty, a throwaway `HOME`, a stand-in Messages API, a
  hook logging the input of UserPromptSubmit, Stop, PreToolUse, PostToolUse,
  PermissionRequest and, on 2.1.353 only, Interrupt; one run per case per build (two for
  the first case). 2.1.353 linux-arm64 in Docker with no network, driven through tmux,
  gave the same ids in the first and the fourth case (one run each).
  - Esc during a Bash call, while text streamed, or on a permission dialog, then a new
    prompt typed about 0.5 s later: the interrupt record, and the `tool_result` before
    it, carried turn A's `promptId`; the new prompt's hook and its record carried a new
    id. On 2.1.353 the `Interrupt` hook carried A's id too.
  - A line typed during a Bash call (`perl -e 'sleep 30'`): its UserPromptSubmit fired
    at once with the running turn's `prompt_id`. On 2.1.353 the command moved to the
    background ("Command was moved to the background…", unlike the `perl` command on
    2.1.351 in §8), the line joined the turn as a `queued_command` attachment, and an
    Esc 1 s later wrote the interrupt record with that same id and stopped the moved
    command too (a `<task-notification>` with `<status>killed</status>`, "stopped by the
    user"). On 2.1.293 the line
    waited in the queue; the Esc wrote the `tool_result` and the interrupt record with a
    **new** id, then, 8 ms later, the line's own record with that same new id, and the
    line ran as a turn of its own with no UserPromptSubmit of its own; its `Stop` carried
    the new id. A prompt typed during that turn fired its hook with that new id.
  - A turn opened by a `<task-notification>` (a background `sleep 3` ending after the
    turn's `Stop`): its UserPromptSubmit, its record (`origin.kind:
    "task-notification"`) and, after an Esc in it, the interrupt record all carried one
    new id, on both builds.
  - A line typed while text streamed, with no tool call: on both builds its hook fired at
    once with the running turn's id, and the line waited in the queue. After turn A's
    `Stop` it ran as a turn of its own under a new `promptId` that no hook carried; an
    Esc in it wrote the interrupt record with that new id (and the `Interrupt` hook on
    2.1.353 too). An Esc in turn A while the line still waited: 2.1.353 wrote A's id on
    the interrupt record, 2.1.293 the waiting line's new id; on both builds the line's
    record came right after and the line ran as its own turn. Which build between the
    two changed this was not probed.
  - Two lines typed during `!sleep 6`: their hooks fired only when the `!` command ended,
    each with its own id. On 2.1.353 they ran as one turn (§13) whose `Stop`, interrupt
    record and `Interrupt` hook carried the second line's id; on 2.1.293 they ran as two
    turns, each ending under its own line's id.
  - `/exit`, run by the TUI itself, wrote records with a new `promptId` and fired no
    UserPromptSubmit.
  - 2.1.293 and 2.1.334, darwin-arm64 (2026-12-28, a python pty, a throwaway `HOME`, a
    stand-in Messages API, one run per case per build): Esc on an AskUserQuestion dialog
    that had been open for 9 s. UserPromptSubmit, PermissionRequest, the Notification 6 s
    later and the interrupt record all carried one id; a message sent through the
    messaging socket 0.2 s after the Esc got a new one. So did a message sent 0.06 s after
    an Esc while text streamed.

  - 2.1.358, darwin-arm64 and linux-arm64 (2026-12-26, inside Koloft, a stand-in Messages
    API): an Esc during a Bash call while a typed line waited wrote the `tool_result` and
    the interrupt record with the waiting line's new id, as 2.1.293 does, while the
    `Interrupt` hook carried the stopped turn's id (one run each). While text streamed,
    both carried the stopped turn's id.
  - Same build and day, Esc before any text while something typed waited: with a prompt,
    `/context` or `/compact` waiting the interrupt record was written after all (it is not
    with nothing waiting). The two built-in commands then ran, with no UserPromptSubmit
    and no Stop, and their records carried a new id of their own, so a new `promptId`
    alone does not show that a turn began. With `/compact` waiting the interrupt record
    itself carried the command's id in 3 of 12 runs on linux-arm64 and in none of 12 on
    darwin-arm64, else the stopped turn's.
  - How that `/compact` ends (same build and day, both systems, a stand-in model that held
    the summary back for some seconds): done, a SessionStart with `source` `compact`.
    Refused, only a `system` `local_command` record, "Not enough messages to compact."
    Cancelled with a second Esc, nothing: no `Interrupt`, no record. In 2 of the 12 runs on
    linux-arm64 the PreCompact hook's line came before the `Interrupt` hook's in Koloft's
    hook log. So Koloft lets such a compaction hold the row for 180 s at most: of 491
    compactions in one Mac's transcripts (25 days up to that day) 53 took over 60 s, the
    longest 109 s.
  - Koloft can read a prompt's own record before that prompt's UserPromptSubmit line in its
    hook log (same build, 2026-12-27, a busy Mac; seen as a row that stayed "working" 5 s
    after the Esc in 3 of 3 turns on darwin-arm64 with no other hook on the prompt). In 130
    of 140 turns on both systems the record's `timestamp` was not older than the whole
    second the hook wrote as `at`; in the other 10 the hook wrote the next second. So a
    record that new is the prompt the hook tells of, not a line typed during the turn.

  Koloft dependents: the Esc guard (`interruptTurn` in
  `src/agents/claude/main/sessionTracker.ts`) compares the interrupt record's time with
  the turn's time on this Mac (issues #3342 and #3748). From 2.1.335 on the `Interrupt`
  hook's log line carries `prompt_id`, and a turn is matched by that id instead. The prompt
  and notification lines carry it too: when the transcript shows that turn before the last
  interrupt record, and no turn after it, Koloft ends it as the `Interrupt` hook does, so a
  version without that hook does not stay "working" (`endTheTurnIfItsEscWasReadBefore`). A
  remote machine runs the same hook script (`claudeMachinePackage.ts` ships `HOOK_SCRIPT`),
  and its hook log and transcript are copied to the Mac by rsync (`src/main/remote/sync.ts`),
  so a field the script adds would reach a remote tab the same way (read from the code, not
  run in a remote tab).
- **A pasted image appears in the text as the TUI placeholder** `[Image #1]`,
  `[Image #2]` or a bare `[Image]`, also inside `<command-args>` (from a user bug
  report: `/goal <pasted image>`). **A paste that is only an image path still becomes
  `[Image #1]`; up to 2.1.310 a paste that ended with an image path did too and lost
  the path.** On 2.1.310, `look at <png>` became the text block `[Image #1]look at` plus
  an `image` block and `imagePasteIds: [1]`, with a separate `isMeta` user record
  `[Image: source: <png>]`; `! ls <png>` became `[Image #1]! ls` and never reached shell
  mode. A path in the middle (`look at <png> please`) stayed as typed on both builds.
  From 2.1.311 the path stays: `! ls <png>` is recorded as `<bash-input>`. Measured
  2026-10-27, CC 2.1.310 and 2.1.311, interactive haiku in a python pty read with
  `pyte`, one single-line bracketed paste each, Enter 2 s later, a real 8×8 PNG
  outside the cwd. Text Koloft pastes in for the owner (`bracketedPaste` in
  `src/core/typeKeys.ts`) that ends with an image path therefore reaches the model as
  typed on 2.1.311, and as an attached image on 2.1.310 (inferred from this probe, not
  run through Koloft).
- **2.1.311 adds a `tools-used` record** `{type: "tools-used", tools, sessionId}` with no
  `uuid`, `timestamp` or `cwd`, written once before the first assistant line; 2.1.310's
  binary names only `tools-used-before-summary`. Measured 2026-10-27, `claude -p --model
  haiku --output-format stream-json --verbose` with three Bash calls in a row (41
  records on 2.1.310, 42 on 2.1.311) and three in parallel plus one (3 runs per build).
  On both builds every record's `parentUuid` named a record earlier in the file, and
  parallel tool results each hang off their own `tool_use` record in the order they
  finished, so only the last is on the leaf's chain. The changelog's "saving transcript
  messages out of order or keeping messages that were taken back" case (an interrupt, a
  denied call) was not run. No reader in `src/` names `tools-used`; each picks records
  by `type`. 2.1.312 writes it too (2026-10-28, interactive pty runs: one per launch
  that ran a tool), and so does 2.1.314 (2026-10-30, `claude -p` runs: one after each
  tool call, `tools` growing, e.g. `["ToolSearch"]` then `["ToolSearch","Monitor"]`).
- **A Bash tool call that writes files leaves no file record**; the file-history
  snapshot stays empty for it and the command text is the only trace.
- **The `relocated` record is written before the transcript rename as often as after
  it**, and a resumed session replays its old `relocated` records.
- **Moves come in bursts**: 4 moves in 34 seconds were seen, two of them about 100 ms
  apart (enter A, enter B, leave, enter A again); only the last move of a burst matters.
- **Claude 4.0-generation transcripts record the dated model id** in `message.model`
  (`claude-opus-4-20250514`, `claude-sonnet-4-20250514`).
- **The Stop hook can fire a moment before the turn's assistant record is flushed** to
  the jsonl (seen live on 2.1.263), so a reader that trusts Stop has to poll for it.
  **2.1.331 writes it first.** 2026-11-24, CC 2.1.293, 2.1.330 and 2.1.331, the
  interactive TUI in a python pty, a scratch `HOME`, a stand-in Messages API, Stop and
  SubagentStop hooks from `--settings` that read the transcript the moment they ran, six
  typed turns per session (text-only and Bash-then-text in turn): the turn's final
  assistant record was missing at the start of the Stop hook in 6 of 6 turns on 2.1.293
  and 11 of 12 on 2.1.330, and landed 14–65 ms later while the hook still ran (the first
  turn of a session sometimes had none of its records yet); on 2.1.331 it was there in
  12 of 12. A subagent's own file held its final reply when SubagentStop ran in 30 of 67
  on 2.1.330 and 69 of 69 on 2.1.331 (background subagents). The changelog: "Fixed Stop
  hooks that read the transcript missing the last reply in Claude Desktop; SubagentStop
  hooks now wait for it too". The minimum and 2.1.330 both flush late, so the poll stays;
  that every version between them does too is **inferred, not checked**.
  **With the real model, 2.1.352 still writes it after the Stop.** 2026-12-18, CC 2.1.352,
  macOS, the real model through a dev build of Koloft (`npm run handtest`), one session
  told to start `sleep 12` in the background and, on each task notification, run one Bash
  command and then say one sentence; Koloft logged, when it handled each Stop, the
  transcript's size, how far it had read and the turn's text so far: in 9 of 9 turns
  (1 typed, 8 opened by a `<task-notification>`) the whole file was read and the final
  text record was not in it, and it landed 120–500 ms later. A turn opened by a task
  notification (a `user` record with `origin.kind: "task-notification"`, after which
  CC's UserPromptSubmit hook fires with the notification as `prompt`) has no line of its
  own before that final text when the reply starts with tool calls, so its Stop finds no
  turn to wait on. The same version against a stand-in Messages API (a python pty, a
  scratch `HOME`, a Stop hook sampling the file from the moment it ran, with thinking
  blocks and PreToolUse/PostToolUse hooks) had the record there at the hook's start in
  22 of 22 turns, so the stand-in does not reach this late write. 2.1.352 sends a
  PostToolUse hook's `additionalContext` to the model as a message of role `system`.
- **Every `user` and `assistant` record has a `timestamp`, and the Stop hook runs after the
  last one's, by the same machine's clock.** 2026-12-23, CC 2.1.357, macOS, `claude -p`, a
  scratch `HOME`, a stand-in Messages API, a Stop hook writing its own clock, 8 turns
  (text and a Bash call, then text): all 40 `user` and `assistant` records had one, and
  the hook's clock read 0.05-0.18 s past the turn's last. `date +%s`, whole seconds, read
  up to 0.75 s before it. One interactive session with the real model on the same version:
  54 `user` and 69 `assistant` records, all with one. So whether a late-copied line is
  from before a Stop can be told from the two times, whatever order the files arrive in:
  an answer stamped under 1 s after the Stop's whole second may still be its turn's. A
  prompt so stamped is taken as the next turn's, since a line typed while text streamed
  starts its own turn after the Stop with no hook of its own (above).
  Its record is stamped when it starts, not when Enter was pressed: typed 4 s before the
  Stop, it read 12-13 ms after the Stop's own clock (same day, the TUI in a python pty,
  the stand-in API holding a reply for 6 s, 2 runs on 2.1.357 and 1 on 2.1.351; 2.1.293
  not run).
  Koloft dependents: `at` on the status log's lines (`HOOK_SCRIPT` in
  `src/agents/claude/main/claudeHooks.ts`) and `answeredBeforeItsLastStop` in
  `src/agents/claude/main/sessionTracker.ts`.
- **A `/clear` or `/branch` typed during a turn runs 0.15-0.7 s after its Stop, so the
  tab can be in the next conversation before the turn's last text has been read.**
  2026-12-29, CC 2.1.358, the interactive TUI in Koloft on macOS, a scratch `HOME`, a
  stand-in Messages API holding the reply for some seconds: the typed command waited for
  the turn to end in 36 of 36 turns, and the SessionStart hook (`clear` or `fork`, a new
  id) wrote its line 151-699 ms after the Stop hook wrote its own. Koloft, which then
  dropped the old transcript, had not read the reply by that moment in 4 of the 20 turns
  of a tab it only watched, and in 10 of 10 on a Linux machine over SSH, whose transcript
  it copies. Whether the text was still unwritten or only unread was not told apart. The
  old file keeps the whole turn, so the reply is read there after the move.
  Koloft dependents: `endTheTurnsItLeaves` in `src/agents/claude/main/sessionTracker.ts`.
- **A reply that ends in an `AskUserQuestion` can stay off the jsonl until the question
  closes.** The screen shows the reply and the question, but the message's `assistant`
  records (its `thinking`, its `text` and the `AskUserQuestion` call) are not in the file;
  they land, with the timestamps of when they were made, only once the question is
  answered or turned down with Esc. Other times the same records land within seconds,
  while the question is still open. 2026-12-12, CC 2.1.346 and 2.1.293 (the minimum),
  Linux, the real model (Sonnet 5.5) on the Docker SSH lab machine, Koloft's own session
  prompt (which ends each turn with a question, §37), the e2e case E-SSH-10 (one
  pasted message asking for a one-word reply), `wc -l` and `ls -li` of the jsonl every
  4 s from Enter on: held back in 5 of 11 runs on 2.1.346 and 2 of 5 on 2.1.293. In the
  4 held runs that were sampled (2 per build) the file did not grow for 90 s after the
  records' own timestamps, its inode did not change, and the records landed within 3 s
  of Esc, followed by the `[Request interrupted by user for tool use]` record. In the
  runs that passed they landed within 4 s of Enter, before the question was answered.
  What decides between the two was not found.

  Koloft dependents: the real-model e2e cases read a reply only from a turn that ended,
  declining its closing question first (`declineEachQuestionThatEndsATurn` and
  `claudeLastRepliesOfEndedTurnsIn` in `test/e2e/helpers/workbench.ts`). `koloft session
  read` misses it while it is held: 2026-12-13, CC 2.1.346, the same lab and model, a
  prompt asking for one word and then an `AskUserQuestion` about it, a second (local)
  session running `koloft session read <id> --last 2` 5, 35 and 75 s after the question
  showed, each read bracketed by a look at the machine's jsonl: held in 6 of 6 runs (the
  file did not grow from the first read to the last), and every held read had the owner's
  line and no `assistant:` line; after Esc the same read showed the reply. The screen had
  it all along: with `readSession` (`src/plugins/sessions/main/sessionVerbs.ts`) adding
  the screen of an asking session, 3 more runs were all held, and each of their 9 reads
  showed the reply as a `● <word>` line above the question.
- **A Stop always ends a turn with lines of its own: no Stop comes twice, or after its
  turn has already ended.** Each Stop that runs a hook writes a `stop_hook_summary`
  record after its turn's records. Sweep of every main transcript on a dev Mac
  (2026-11-12; 940 with a Stop hook, 2026-04-21 to 2026-11-12, CC 2.1.111 to 2.1.322):
  9199 `stop_hook_summary` records, 50 of them right after a Stop hook's own
  `hook_blocking_error` (the turn goes on, §21; left out); for each of the 9149 others,
  the records since the previous one were read with the tracker's turn reader
  (`lastTurnsOfLines`), and every one held a line that opens or joins a turn (0 of 9149
  without; 0 on each of 31 builds). That each Stop firing leaves a record was checked
  only against Koloft's own hook log of 11 sessions: hook Stops never outnumbered
  records, and in 6 of the 9 sessions whose log began at their start the counts matched
  (a blocked Stop counts as a record but reaches no log). A real turn is not short: from its first prompt
  record to its Stop took at least 729 ms (8042 turns, 8 under 1 s, 411 under 2 s).
- **A typed `/koloft <args>` runs Koloft's plugin skill `koloft:koloft` as a model turn,
  whose only typed record is a `<command-message>` one** (2026-10-20, CC 2.1.304, the butler's claude
  in Koloft, e2e temp HOME, `/koloft session list` sent from the fake Discord, so typed,
  Esc, Enter; 3 runs). The screen showed `❯ /koloft:koloft session list`. The turn's
  records: a `user` record (`origin.kind` `human`) whose string content is
  `<command-message>koloft:koloft</command-message>\n<command-name>/koloft:koloft</command-name>\n<command-args>session list</command-args>`,
  the skill body as an `isMeta` user record whose content is an array, the hooks'
  attachments, a Bash `tool_use`, its result, the reply text, `stop_hook_summary`. No
  `<local-command-stdout>` is written. UserPromptSubmit fired for it, as for a custom
  command (§17): Koloft saw the session go to working, and the hook's
  `hook_additional_context` attachment is in the turn.
- **A command that runs the model writes its record starting `<command-message>`; a
  built-in one starts `<command-name>`.** Every such record in this Mac's own
  transcripts for the koloft repo (2026-10-20, CC 2.1.29x–2.1.304): the skills
  `claude-api`, `deep-research` and `koloft:koloft` began `<command-message>…`, each
  followed by its body as an `isMeta` record and a model turn; `/goal`, `/model`,
  `/effort`, `/advisor` and `/compact` began `<command-name>…`.
- **What a slash command leaves in the jsonl** (2026-10-04/05, CC 2.1.289 and 2.1.290,
  every record of the runs read):
  - Its output is the text inside `<local-command-stdout>…</local-command-stdout>`, in
    a `system`/`local_command` record (`/context`, `/model`, a closed picker) or in a
    `user` record's string content (`/compact`, `/model haiku`, `/mcp`); it keeps
    the screen's colour codes. After `/compact` it also holds one line per hook that
    ran, `PreCompact [<the hook's command>] completed successfully` (seen with Koloft's
    own hook on the Linux build over SSH, CC 2.1.289). A `<command-name>` record names the command, and a
    `user` `isMeta` record holds `<local-command-caveat>`.
  - `/context` also adds a `user` `isMeta` record whose content is the same report as
    clean markdown ("## Context Usage …"). Still so on 2.1.331 and 2.1.332 (2026-11-25,
    darwin-arm64, a python pty with `pyte` against a stand-in Messages API, a scratch
    `HOME`, one turn then `/context`, Esc and Enter 300 ms apart, 1 run per build with
    `"tui": "fullscreen"`, with no `tui` setting and with `"tui": "default"`): the
    `<command-name>` record, the stdout record and the `isMeta` markdown each time, the
    markdown byte for byte the same on both builds and in every layout. Only the stdout
    record changed: 2.1.332's legend reads "Estimated tokens by category" with no
    "tokens" on each row (2.1.331: "Estimated usage by category", "System prompt: 100
    tokens (<0.1%)"), and in fullscreen its skills part is the one line `13 skills`
    (2.1.331: `Skills · /skills` / `└ 13 skills · 2.1k tokens`), 16 lines against 18;
    with `"tui": "default"` both builds list every skill. Koloft's answer to a typed
    `/context` is built from the `isMeta` markdown, so it did not change.
  - An unknown command writes one `system`/`informational` record, `level: "warning"`,
    content "Unknown command: /x. Did you mean /y?", and nothing else.
  - `/compact` first writes a plain `user` record whose content is `"/compact"` with no
    `origin` (a typed prompt has `origin: {kind: "human"}`), then the summary and its
    output records at the end (§1). The same on 2.1.333 (2026-12-01, darwin-arm64, a
    python pty with `pyte`, a stand-in Messages API, one turn then `/compact`, 1 run per
    build beside 2.1.332): the same `compact_boundary`, the `isCompactSummary` record
    starting "This session is being continued…", and the `<local-command-stdout>` record
    `Compacted (ctrl+o to see full summary)` with one line per hook; the hooks fired
    PreCompact, SessionStart `compact`, PostCompact on both. The 2.1.333 changelog line
    about where `/compact`'s output reaches a mod (its "door") changes what a mod is
    handed, not what the file holds. The same on 2.1.334 (2026-12-02, the same setup,
    1 run per build beside 2.1.333, every record type and every key compared, the
    `api-request` records' too): the same records and hook order; the one new key is
    `turnPromptId` on the typed prompt's `user` record. Draft text the stand-in put in
    front of `<summary>` stayed in front of the summary on both builds, so the changelog's
    draft-notes fix was not reached.
  - A `~/.claude/commands/<n>.md` command writes a `<command-message>` user record and
    its body as a `user` `isMeta` record, then a normal turn.
  - `/clear` writes its `<command-name>` record and an empty stdout into the new id's
    file.
  - Rechecked 2026-12-01 on CC 2.1.334 (the macOS binary run straight from its versions
    folder in a python pty read through `pyte`, a throwaway `HOME` and
    `CLAUDE_CONFIG_DIR`, `apiKeyHelper` with a made-up key, a stand-in Messages API on
    localhost; `/context` typed, Esc, Enter): its report landed in the session's jsonl
    as a `system`/`local_command` record whose content is
    `<local-command-stdout>` holding the colour-coded "Context usage" text, after a
    `local_command` record holding its `<command-name>`. So a slash command's output can
    still be read from the transcript, not only from the screen.
- **A tool the person turns down still has its `tool_use`.** The `assistant` record with
  the `tool_use` is written before the permission dialog shows, so it is in the file
  whether or not the tool runs. When the person says No, its `tool_result` has
  `is_error: true` and a `content` that begins "The user doesn't want to proceed with
  this tool use.", and the record's `toolUseResult` is the string "User rejected tool
  use". A command that ran and failed has `is_error: true` too, with its own output. So
  "the tool ran" is a `tool_result` that is not that rejection. Checked 2026-10-28: the
  sentence is in the CC 2.1.312 binary (`grep -a`), and a real transcript from
  2026-10-20 holds such a rejected `tool_result`.
  - **Since 2.1.345 a call skipped after a question did not run either.** 2026-12-11, CC
    2.1.345 darwin-arm64, the TUI in a python pty, a throwaway `HOME`, a stand-in Messages
    API whose reply held an `AskUserQuestion` and then a Bash `touch`, the question answered
    with `2` (3 runs; once with the `PermissionRequest` hook answering it): the file was not
    made, and the transcript has the Bash call's result in a `user` record of its own, as a
    `content` array holding one `tool_result` with `is_error: true` and a string `content`,
    `[Tool call skipped: the turn paused before this call ran. Nothing refused it and it had
    no effects; re-run it if still needed.]`; the record's `toolUseResult` is that same
    string, with `toolDenialKind: "cancelled"`, `toolLeftForMove: true` and
    `interruptedBySendNow: true` beside it (§14). The 2.1.345 binaries for darwin-arm64 and
    linux-arm64 both hold that sentence, and the darwin one (`rg -a`) three more starting
    `[Tool call skipped: the turn` (ended to deliver the message that follows; was stopped
    by the check whose denial is on another call in this batch; was ended by the system),
    each saying the call did not run; those three were read from the binary, not probed.
    So "the tool ran" is also a `tool_result` that does not begin `[Tool call skipped:`.
  - **Since 2.1.352 a call stopped with Esc after it started says so after the refusal
    text.** 2026-12-18, darwin-arm64, beside 2.1.351, the bypass-mode session of the §2
    bullet for 2.1.352, one run each: a Bash `sleep 4; touch c.txt` stopped with Esc 1.8 s
    in (the file was not made) left on both builds an `is_error` `tool_result` starting
    "The user doesn't want to proceed with this tool use.", with `toolUseResult` "User
    rejected tool use", `toolDenialKind: "user-rejected"` and `toolCallEnded:
    "stopped_during_run"`; on 2.1.352 the text goes on "Correction to the text above: this
    call was stopped while running, not refused before it ran. It may have run in part or
    in full, and its changes may have been written. …". A box refused before the call ran
    carries `toolDenialBeforeRun: true` instead, on both. So a Bash result whose record has
    `toolCallEnded: "stopped_during_run"` is a call that ran, whatever its text says. A
    Write or Edit stopped mid-run was not probed.
- **A `-p` turn killed as its reply ends is lost the same way on 2.1.323 and 2.1.325.**
  2026-11-14, CC 2.1.323 and 2.1.325 linux-arm64 in Docker with no network, a stand-in
  Messages API: `claude -p --resume <id>` sent `SIGKILL` as the reply ended lost that
  turn's user and assistant rows on both builds alike, and a later `--resume` worked on
  both, with the same record types in the same order (later kills came after `-p` had
  already exited). The 2.1.325 changelog's "Fixed recent turns sometimes going missing
  from a resumed session after Claude Code stopped without a clean exit" was not
  reproduced; the interactive TUI under `kill -9` was not probed.
- **An interactive reply killed half way is not saved, on 2.1.339 and 2.1.340 alike.**
  2026-12-09, CC 2.1.339 and 2.1.340 darwin-arm64, a python pty with `pyte`, a stand-in
  Messages API streaming its last text reply one word every 0.3 s, `--permission-mode
  acceptEdits --session-id <id>`; `SIGKILL` once the screen showed `word11` (12 words
  drawn), two cases per build: a plain reply, and a reply after one
  `Bash echo hi` that had run. On both builds the transcript after the kill held the user
  prompt, and for the tool case the `tool_use` and its `tool_result`, but none of the
  streamed words. `claude -p --resume <id> -- next` then sent the model `user go`,
  (`tool_use`, `tool_result`), a synthetic assistant `"No response requested."`, then
  `user next`, and wrote those to the transcript; an interactive `--resume` showed the
  prompt, the `Bash(echo hi)` call and its output, then the new turn. The same records in
  the same order on both builds. The 2.1.340 changelog's "Fixed messages sometimes
  missing from a resumed conversation after Claude Code was killed in the middle of a
  response" was not reproduced on 2.1.339 (one run per case); only SIGKILL was tried.
- **A turn's end is on disk as a main-thread `system` record with `subtype:
  "turn_duration"`** (and `durationMs`), written right after the turn's last record;
  the file has no Stop. 2026-12-09, CC 2.1.340 darwin-arm64, a python pty, a throwaway
  `HOME`, a stand-in Messages API, 1 run: a turn whose text and background `Bash` call
  were followed by an empty answer (CC added an `isMeta` "no visible output" nudge, got
  nothing again and ended), then the `<task-notification>` turn that started on its own
  two seconds later, then a turn whose 5 s `Bash` call had `/compact` typed while it
  ran: each got one `turn_duration` after its last record (the shortest 8 ms), and the
  mid-turn `/compact` wrote only a `queue-operation` record until that turn's
  `turn_duration`, then its
  `compact_boundary`, summary and `<command-name>` records. A census of 400 of this
  Mac's transcripts (CC 2.1.296–2.1.340) agrees: the next turn-bearing record after a
  `turn_duration` was a prompt in every case (a `<task-notification>` 1343 times, an
  `isMeta` prompt 621 — a message from another session, an idle notice, a wake-up —
  a typed prompt 401, a compaction summary 39), and 1 was the synthetic `"No response
  requested."` reply of a resume. None sat before a Stop hook's `isMeta` "Stop hook
  feedback" (22 cases: that Stop writes only a `stop_hook_summary`, and the turn goes
  on, §21), and none before the 18 compactions that came right after a tool call or its
  result, mid-turn. 2 task notifications
  of 1365 (2.1.304, 2.1.322) followed a turn with no `turn_duration` before them; §34:
  2.1.337 writes none after an API error. An `isApiErrorMessage` record is no turn's end
  either: `API Error: Connection lost mid-response.` is one, and on this Mac the same
  turn went on after it with a `tool_result` and more calls.

Evidence: full census of 535 on-disk transcripts, 2026-08-10 (CC 2.1.220–227), plus
controlled experiment E2; lazy write verified live 2026-08-24. The five mid-conversation
move entries: full sweep of all 965 on-disk transcripts plus live probes, 2026-09-10, CC
2.1.267. Koloft dependents: `sessionAggregate.extractJsonlMeta`; the
`sessions:transcriptExists` probe (the ⇧⌘R transcript gate,
`restart-transcript-gate.spec.ts`); `sessionTracker.followRelocation` and the
`session-follows-worktree.spec.ts` flow; `lastTurnsOfLines` (the turns read back from a
session that is not running) and the tracker's catch-up at bind end a turn from before
the bind at its `turn_duration`, and `claudeTurnPieces` drops the
synthetic `"No response requested."` reply of a resume.

## §3 Native resume behavior

- **Resume by explicit id is a global lookup, across projects**: `claude --resume <id>`
  from an unrelated directory successfully continues a session living elsewhere, same
  id, no fork (E3). Rechecked 2026-10-08, CC 2.1.294, `claude -p` through Koloft's shim:
  a session started in folder A, resumed with `--resume <id>` from folder B, kept its id
  and said back a word only folder A's turn held. Rechecked 2026-10-28 on CC 2.1.311 and
  2.1.312 (interactive pty, haiku, 3 runs each: start, resume, resume again, one prompt
  each): the id stayed the same, all three replies were in the transcript on the
  leaf's `parentUuid` chain, and the first `user` record after a resume hung off the
  last turn's `system/turn_duration`; the same 16 record types on both builds. The
  2.1.312 changelog's "first reply after resuming … could be missing" case did not
  happen on 2.1.311 in those runs.
- **A resume can ask "Resume this conversation?", but not in a tab Koloft starts.** The
  2.1.304 changelog's new warning is in the 2.1.303 binary too, with the same text
  (`strings`, 2026-10-20): `This conversation has been inactive for <t> and is <N> tokens
  long. Resuming it will use about <P>% of your 5-hour usage limit.`, options `Resume`
  (focused) and `Start a new conversation` (which runs `/clear`; focused instead under the
  server flag `tengu_stateful_mitten`). It is read on `--resume`/`--continue` with no
  first prompt and on `/resume`, when the prompt cache is cold or the model changed, and
  needs both the server config `tengu_amber_tally` and a known rate-limit tier; 2.1.304
  adds a skip while the account is already past its limit. A Max account got
  `tengu_amber_tally` on 2026-10-20 with `minPercent` 5 and five-hour credits for
  `default_claude_max_5x` and `default_claude_max_20x` only. With `CLAUDE_CODE_OAUTH_TOKEN`
  in the env the tier comes only from `CLAUDE_CODE_RATE_LIMIT_TIER` and the server's tier
  is skipped, so with Koloft's shim (which exports the token and no tier) the tier is null
  and the dialog cannot show: measured 2026-10-20 on 2.1.304, a 3-hour-old 150k-token
  session resumed interactively with `--resume <id>` showed none. The dialog was never
  seen live, even with the tier variable set, so its screen, what Enter does and whether
  `-p` skips it are read, not run.
- **On 2.1.355 a resume of a session another live claude still has open prints a notice and
  goes on; it asks nothing.** 2026-12-22, darwin-arm64, beside 2.1.353, two TUIs in python
  ptys under one scratch `HOME`, a stand-in Messages API, 5 cases with one run per case per
  build (default `tui` and `"fullscreen"`, with and without the server's flags, a first
  prompt after `--`, and the first claude killed with SIGKILL before the resume).
  2.1.355 draws, under the old turns, `∷ This conversation is also open in another terminal
  ("<title>", <folder>), and the two can't see each other's work`; 2.1.353 draws nothing.
  OSC 7501 stayed `idle`, the hooks were the same (`SessionStart` `resume`), a typed line
  and a first prompt after `--` were both answered at once, and nothing about it is in the
  transcript. After the SIGKILL no notice came. The desktop app's side was not run.
- **A conversation started on one token resumes on another with no question; only a start
  on the saved login records an owner.** 2026-12-08, CC 2.1.337 and 2.1.339 linux-arm64,
  the e2e SSH lab image, `--network none`, user `node`, a stand-in API on TLS 443 reached
  as `api.anthropic.com` (`--add-host` and a scratch CA) answering as organization A or B,
  made-up tokens; one run per case. Started on `CLAUDE_CODE_OAUTH_TOKEN` A and resumed on
  token B (tmux, a bare pty, `-p --resume`), started on the saved login (org A) and
  resumed on token B or `ANTHROPIC_API_KEY` B, or with the saved login moved to an org-B
  account between runs: each resume answered on the new credential with no question. Only
  a start on the saved login writes `{"type":"session-owner","accountUuid",
  "organizationUuid"}` into the transcript; a token start writes none. The "This session
  belongs to another account" question (exit, change login, continue in a copy, continue
  and don't ask again; the 2.1.339 changelog's new prompt) is in 2.1.337's code too, behind
  the server flag `tengu_serene_hammock` (off by default) and off when
  `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG` is set. On 2.1.339, with that flag and
  `tengu_snuggly_meadow`, `tengu_mellow_petal` and `tengu_steady_anchor` all served as on
  (2 runs), it still never drew. Its code has a branch for a credential that is not the
  saved login, so whether a token tab is spared once the server turns it on is inferred,
  not checked. Not probed: macOS, a run with `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1`.
  Koloft dependents: the shim's per-launch account (§7); setting the switch for its tabs
  is issue #3159.
- **The 2.1.347 changelog's prompt before a conversation goes on under another account is
  not new code.** 2026-12-15, `strings` on the darwin-arm64 builds: "This session belongs
  to another account…", `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG` and `tengu_serene_hammock`
  are in 2.1.346 and 2.1.347 alike, one each; the changelog says it is rolling out to
  VS Code and background sessions. Not probed.
- **A stopped background command stayed stopped after `--continue` on 2.1.347 and
  2.1.348.** 2026-12-16, darwin-arm64, the TUI with bypass permissions in a python pty, a
  throwaway `HOME`, a stand-in Messages API whose model ran `sleep 734x` with
  `run_in_background` and then `TaskStop` on it, `/exit`, then `--continue`, one run each:
  `ps` showed the command gone after the stop and after the resume, and the resumed
  session's `Stop` carried `background_tasks: []`. So the case the 2.1.348 changelog fixes
  ("restarting a background command … that you had stopped") was not reproduced; a stop
  from `/tasks` and a killed app were not tried.
- **A resume after a kill mid-tool-call writes the same records on 2.1.348 and 2.1.351.**
  2026-12-17, darwin-arm64, the TUI in a python pty, a throwaway `HOME`, a stand-in
  Messages API whose model ran Bash `perl -e "select(undef,undef,undef,31)"; echo … >
  done-31.txt` (a leading `sleep` is refused on 2.1.348, §8), `kill -9` 3 s and 0.3 s
  after `PreToolUse` in bypass mode and while its permission box was open in default
  mode, then `--resume <id>` and `--continue` and one typed line, one run each. On both
  builds the resume wrote a `user` record holding an `is_error` `tool_result` "[Tool call
  interrupted: the session ended before this call's result was recorded, so its outcome
  is unknown. Check whether it took effect before relying on it or running it again.]",
  with no `isMeta` and no `origin`, then an `assistant` record from `<synthetic>`, "No
  response requested."; the next request was word for word the same, and the hooks were
  `SessionStart`, `UserPromptSubmit`, `Stop`, `SessionEnd`. So the case the 2.1.349
  changelog fixes ("a resumed session sometimes running a command or edit again … Claude
  is now told that it may have run already") was not reproduced these ways; what reaches
  the "may have run in part or in full" texts in 2.1.351's `strings` was not found. Koloft takes
  neither record for a person's turn: the `tool_result` has no text block for
  `extractJsonlMeta`, and the `<synthetic>` reply is not a turn.
- **An interactive `--resume` after two compactions reads the same on 2.1.351 and
  2.1.352.** 2026-12-18, darwin-arm64, the bypass-mode session of the §2 bullet for
  2.1.352, `--resume <id>` then one turn, one run each: `SessionStart` `resume` with the
  same keys, the prompt box up in 0.21 s and the turn answered on both; only the records
  written differ (§2). The changelog's fixes for headless, SDK and cloud sessions losing
  their conversation on resume, and for a `claude --bg --resume <id>` copy restarted
  before its first turn, were not run: Koloft resumes only an interactive tab
  (`--resume` in `claudeArgs.ts`) and never passes `--bg` (`grep`).
- **`--resume <id> -w <name>` compose**: CC creates (or enters) the named worktree and
  resumes there with full history (E4); an existing name is entered and used as-is.
- **Resume with a binding, worktree present** → CC re-enters it; **worktree missing** →
  resumes in the current directory without isolation and clears the binding; **belongs
  to another repo** → refused; poisoned → refused. **There is no auto-rebuild path**
  (CC 2.1.227 binary evidence).
- **Resume with a binding whose worktree folder is there but is no git worktree** → CC says
  so in a few lines on the screen and works on in the folder it was started in, with no
  isolation: the main checkout when started there. With no `.git` in the folder it prints
  "Did not re-enter your worktree … git resolves its working tree to <repo> … This
  session's worktree binding has been cleared"; with a `.git` file whose target is gone,
  "Could not verify your worktree … The worktree binding is kept and a later --resume will
  retry it". Started inside the folder: with no `.git` it moves up to
  `.claude/worktrees`; with the dead `.git` file it asks whether to trust the folder.
  (Measured on 2.1.354, macOS, 2026-12-21, a scratch `HOME` and repo, a stand-in Messages
  API, one run each.)
- **A worktree a `WorktreeCreate` hook made is recorded with `"hookBased":true` and no
  `worktreeBranch` or `originalHeadCommit`** in its `worktree-state` line, so Koloft reads
  no binding from it (`readWorktreeState`). In a folder that is no git repo the session
  runs in it. In a git repo, a hook folder with no `.git` of its own is refused at `-w`
  ("Refusing to use … as an isolation worktree") and no session starts. (Measured on
  2.1.354, macOS, 2026-12-21, one run each.)
- **Re-entering never loses work** (CC 2.1.285, 2026-09-30; through 2.1.333 one case
  does: a worktree whose base commit only its own branch holds, next bullet; the
  conditions below were read before that case was found). The one `reset --hard` on
  this path (the binary's "fast-resume reset", logged as `reset resumed worktree … its
  previous work was fully upstream`) runs only when ALL hold: the checkout is still on
  `worktree-<name>`, `status` is empty, no commit is missing from upstream, and
  `origin/<default>` exists and differs from HEAD. It then moves the worktree to
  `origin/<default>`, not to the recorded baseline, so what it drops is already upstream.
  Live runs in a throwaway repo, each session killed with SIGHUP the way a Koloft quit
  ends it, then resumed:
  - on another branch with one commit and uncommitted edits, `--resume` from inside the
    worktree and from the repo root: branch, commit and edits all kept;
  - a same-named NEW worktree with a tracked edit and a new file, `--resume` from both
    places: kept (that repo had no `origin`, so the reset path could not run);
  - with an `origin`, `-w <name>` into a clean CC-made worktree on its own branch whose
    work was all upstream: reset fired and fast-forwarded it; the same after switching
    to another branch: not reset; back on `worktree-<name>` with one unpushed commit:
    not reset.
  A plain `--resume` (no `-w`) reaching the reset was never seen live: in these runs it
  fired only on the `-w` entry. The older E8 run agrees: a dirty same-branch worktree
  re-enters silently and its files survive.
- **Through 2.1.333 the fast-resume reset can drop a worktree's base commit when only the
  worktree's branch holds it; 2.1.334 keeps it.** 2026-12-02, python pty, scratch `HOME` and repos, a stand-in
  Messages API, one run per build, with Koloft's resume line `--resume <id> -w <name>`.
  A repo with no `origin` whose local `main` held an unpushed commit L; `-w wl` started
  `worktree-wl` at L, and the session ended with nothing committed in the worktree. Then
  an `origin` whose `main` lacks L was added and fetched, and local `main` was reset to
  it, so only `worktree-wl` held L. On the resume, 2.1.333 moved `worktree-wl` to
  `origin/main` (reflog `reset: moving to …`) and `git fsck` listed L as dangling;
  2.1.334 kept L (its changelog: "Fixed resuming an unchanged worktree dropping an
  unpushed commit that only its branch still had"). So "Re-entering never loses work"
  above does not hold through 2.1.333 when the worktree has no commit made in it and its
  base commit is on neither `origin` nor local `main`. On both builds, 12 other runs kept
  a commit made inside the worktree after it was created (session ended by SIGHUP or a
  Keep `/exit`, `origin/main` moved ahead, the branch pushed or not, its remote branch
  deleted or not), and a worktree with no commit made in it and a base already upstream
  was reset to `origin/main`, as the reset path above says. Koloft resumes a worktree tab
  with this line (`claudeArgs.ts`) and accepts Claude Code from its minimum, 2.1.293
  (`claudeMinimum.ts`); issue #2798 asks whether to raise it.
- **A same-named old-vs-new worktree cannot be told apart from disk**: the branch name
  is derived from the worktree name (`worktree-<name>`), so a reused name reuses the
  branch, and the disk carries no ownership trace.

- **`-w <name>` creation semantics** (CC 2.1.226, temp-repo runs 2026-08-08):
  creates `<repo>/.claude/worktrees/<name>` on branch `worktree-<name>` and
  `git worktree lock`s it immediately; CC locks every worktree it runs in
  (`git worktree remove` needs an unlock first — the user's/CC's business). Same
  name again = silent reuse, exit 0. **Reuse recognizes ONLY the
  `.claude/worktrees/` namespace**: handing `-w` the name of a worktree living at
  any other path mis-creates a same-named NEW worktree — so "open an existing
  worktree" must cd into its checkout and run bare `claude`, never `-w`. A bare
  `-w` with no name invents a random three-word name.
- **A `-w` name may hold letters, digits, dots, underscores and dashes** (claude 2.1.340
  and 2.1.346 for macOS, read 2026-12-11 from each binary with `rg -a`: the refusal "each "/"-separated segment
  must be non-empty and contain only letters, digits, dots, underscores, and dashes").
- **`-w` copies the files `.worktreeinclude` names into a NEW worktree; nothing else
  does.** The file sits at the repo root and holds `.gitignore`-style patterns (blank
  lines and `#` lines skipped); a file is copied only when it matches a pattern AND git
  ignores it (`git ls-files --others --ignored --exclude-standard`). A symbolic link is
  skipped ("Skipping symlink in .worktreeinclude"). Read 2026-10-08 from the claude
  2.1.294 binary (`strings`, the function that reads `.worktreeinclude`). That an
  existing worktree entered with `-w` is reused as-is, so a worktree rebuilt by someone
  else's `git worktree add` gets no copy, comes from the #5 probe on 2.1.287 (binary
  strings + docs). The Linux build copies too, so a `-w` Koloft runs on another machine
  needs no copy from Koloft: 2026-10-27, claude 2.1.311 linux-arm64 in a Docker
  container with no network and no login, `claude -p -w viap hi` in a repo whose
  `.worktreeinclude` lists the ignored `.env` made `.claude/worktrees/viap` with that
  `.env` in it, then printed "Not logged in". The interactive `claude -w viatui`, with
  onboarding marked done, the folder trusted and a dummy `ANTHROPIC_API_KEY`, did the
  same: `.claude/worktrees/viatui/.env` was there while its screen still asked "Do you
  want to use this API key?". Without those three it made no worktree in 20 s (its
  screen was not read).
- **A `WorktreeCreate` hook is not a setup step: it REPLACES `git worktree add`.** It is
  meant for other version-control systems; the hook must make the folder and print its
  path, and with the hook set the `.worktreeinclude` copy does not run. Setup work in a
  new worktree belongs in a `SessionStart` hook. Probed for #5 on claude 2.1.287 (binary
  strings + docs). The 2.1.294 strings agree that the hook makes the worktree
  ("configure WorktreeCreate and WorktreeRemove hooks in settings.json for another
  version-control system"; "Provides the absolute path to the created worktree
  directory"); that the copy is then off was not re-read there. Since 2.1.301 the quit
  prompt of such a worktree says "A WorktreeCreate hook made this worktree, so Claude
  Code can't tell whether it has unpushed commits" and asks before removing it (the
  changelog's fix; `strings`, 2026-10-16, not run — Koloft's `-w` worktrees are made by
  CC itself, so the §4 exit facts above are the ones that apply). 2.1.302 adds, for the
  changelog's "worktree isolation refusing to create or resume worktrees under git 2.56
  or later when a stray `.git` file points at a directory that doesn't exist": the error
  `gitfile does not point to a valid repository` is now read as "not a repository", and
  its git calls carry `-c init.defaultRefFormat=files` with `GIT_DEFAULT_REF_FORMAT=files`
  (`strings`, 2026-10-17; pointers, not run).
- **A `-w` session's Bash tool has an isolation guard that refuses a command it cannot
  prove stays inside the worktree**, awk programs included: it already refused
  `system(`, a `| "cmd"`, `| getline`, `@load`/`@include` and `/inet/`; 2.1.299 also
  refuses a `|` after `print`/`printf` or before `getline` anywhere in the program, a
  regex or string included ("runs … inside a construct too complex to verify, so what it
  runs cannot be shown not to be git"), behind `tengu_rustling_lighthouse`, on by
  default (read from the 2.1.296 and 2.1.299 binaries, `strings`, 2026-10-14; not run).
- **The same guard refuses git aimed at the main checkout, but lets `koloft` through; a
  typed `!` command was reported refused too.** In a `-w` session the Bash tool's
  `git -C <main checkout> log -1` came back with `This session is isolated in the worktree
  <worktree>, but this command redirects git to the shared checkout via -C. Refusing to
  run it — a worktree-isolated session's git operations must target its own worktree.
  Run the equivalent from <worktree> without the redirect.`, and the command did not run;
  `koloft session list` from the same tool ran and answered. The message is in the
  binary's strings. Measured 2026-10-25 on CC 2.1.310, macOS, a real Koloft worktree
  session. Not measured, from a person's report on 2026-10-22 (local, the version not
  written down; 2.1.308 or 2.1.309 by the install dates, inferred): a merge into the main
  checkout asked of such a session (`git -C <main> merge …`), and the same command typed
  by the person with `!` in front, were refused the same way ("This session is isolated
  in the worktree …"), and a new session started in the main checkout merged it at once.
  Other forms (`cd <main> && git …`, `--git-dir=`) were not tried; on a remote (SSH)
  machine, inferred, not checked. So Koloft's agent guide sends a worktree session whose
  merge is refused to a new session in the main checkout (`koloft session new` without
  `-w`).
- **CC's Bash tool runs its commands with the env `claude` was started with**, so a
  variable set on the launch reaches the model's shell in a `-w` worktree session:
  `KOLOFT_PORT_OFFSET` set in the pty env on this Mac, and exported by the remote tab
  script right before `exec claude` inside tmux on a Linux machine over ssh. In both, the
  model ran `echo "$KOLOFT_PORT_OFFSET"`, the tool result held the worktree name's
  offset, and the model replied with it. Measured 2026-10-08 with claude 2.1.294 (macOS,
  and Linux in the Docker ssh lab, Debian bookworm's tmux), real model turns; established
  by `agent-tools-real-smoke.spec.ts` › "a real Claude Code in a worktree session echoes,
  with its Bash tool, the port offset of that worktree’s name" and
  `remote-ssh-lab.spec.ts` › "E-SSH-11: a REAL claude on the machine, in a worktree
  session made there through ssh and tmux, echoes with its Bash tool the port offset of
  that worktree’s name (opt-in, spends real money)". Both passed again on 2.1.296
  (2026-10-11), 2.1.299 (2026-10-14), 2.1.300 (2026-10-15), 2.1.301 (2026-10-16),
  2.1.302 (2026-10-17), 2.1.303 (2026-10-19) and 2.1.304 (2026-10-20), as did E-SSH-15
  (`koloft help` and `koloft note append` from the Bash tool on the machine) and
  E-SSH-C2 (a conductor's typed message answered, its question answered by `koloft
  session answer`). E-SSH-11 and E-SSH-15 passed again on 2.1.306 (2026-10-21) and on
  2.1.308 (2026-10-22).
- **That env's PATH is what the Bash tool and the hooks get, not the one the user's
  `~/.zshrc` builds.** Measured 2026-11-15 on CC 2.1.325 (linux-arm64) in Docker (Debian
  bookworm, zsh 5.9), a user whose login shell is zsh and whose `~/.zshrc` puts
  `~/rc-only/bin` first on PATH, claude started directly with `SHELL=/bin/zsh` and the
  PATH a remote tab's script builds (PLATFORM§33), the model a fake Messages API answering
  one Bash call `command -v rconly-tool`; 1 run `-p`, 1 interactive. Both times the tool
  was not found, the command saw exactly the PATH claude got, and a `SessionStart` hook's
  `command -v` did not find it either. The shell snapshot
  (`~/.claude/shell-snapshots/snapshot-zsh-*.sh`) holds `export PATH=<the PATH claude
  got>`, so what `.zshrc` adds is put back before each call. With the user's `zsh -lic`
  PATH appended to claude's own, the Bash call and the hook both found it.
- **CC's background retention sweep leaves hand-made worktrees under
  `.claude/worktrees/` alone from 2.1.246 on** (changelog, read 2026-09-18, not
  measured). Before that it could remove them.
- **`-w <name>` re-enters a `.claude/worktrees/<name>` that someone else made on another
  branch, but writes down the wrong branch, and a clean `/exit` removes the folder.**
  Koloft-style setup: `git worktree add .claude/worktrees/pr-329 fix/pr-branch`, then
  `claude -w pr-329` from the repo root. The session started in that folder (the
  SessionStart hook's `cwd`), the checkout stayed on `fix/pr-branch`, no
  `worktree-pr-329` branch was made, and the tree was locked. But `~/.claude.json`'s
  `activeWorktreeSession` and the transcript's `worktree-state` both say
  `"worktreeBranch":"worktree-pr-329"` (with `"resumedExisting":true`). A first message
  after `--` still arrived as the first turn. `/exit` with no changes printed "Worktree
  removed (no changes)": the folder and its registration were gone, `fix/pr-branch` was
  kept. On 2.1.304 the folder still goes without a question, and the line reads
  `Worktree removed. Branch fix/pr-branch is kept.` (2026-10-20, the same recipe on
  2.1.303 and 2.1.304 side by side). So a worktree on a branch of its own name (a pull request's branch) is opened by
  starting bare `claude` inside it, never with `-w`, as for any existing worktree.
  Measured 2026-10-09, claude 2.1.295 (the real binary, not the shim), a throwaway
  one-commit repo with no `origin`, a scratch `HOME` whose `~/.claude.json` trusted the
  repo, no login (the worktree step runs before any model call), driven in a python pty
  with a `--settings` SessionStart hook, then `git worktree list` and `git branch`.
- **A new `-w` worktree starts from `origin/<default>`, else from local HEAD.** When
  `refs/remotes/origin/<default>` exists CC uses it, first fetching when `FETCH_HEAD` is
  more than 24 hours old (a 5 s timeout); otherwise it fetches `origin <default>`, and if
  that fails it logs `[worktree] fetch of origin/<b> failed — basing worktree on local
  HEAD` and uses HEAD. 2.1.306 (the 2.1.305 changelog's bare-repository fix) also finds
  the git dir of a bare repository, resolves the base as the exact ref
  `refs/remotes/origin/<default>` and hands `git worktree add` a `<sha>^{commit}` rather
  than a ref name; for a normal checkout the start point is the same as on 2.1.304. Read
  from the strings of 2.1.304 and 2.1.306, 2026-10-21, not run. Run 2026-12-02 on 2.1.333
  and 2.1.334 (python pty, scratch repos, the session ended by SIGHUP): with no `origin`
  and HEAD on a branch other than `main`, the worktree started at that HEAD; with an
  `origin/main` ahead of local `main`, it started at `origin/main`. The same on both.
- **A worktree name whose folder is gone but whose branch is left is not refused once git
  has forgotten the folder: `-w` makes the folder again and resets the branch to the
  start point, so the branch's own commits drop off it.** With `.claude/worktrees/<n>`
  deleted, `git worktree prune` run and `worktree-<n>` kept, `claude -w <n>` started the
  session in a new `.claude/worktrees/<n>` (the SessionStart hook's `cwd`), locked it, and
  left `worktree-<n>` at the start point: local HEAD in a repo with no `origin`, and
  `origin/main` (a commit local HEAD did not have) in a repo whose `origin` was ahead.
  When the branch held a commit of its own, its reflog then read
  `branch: Reset to <sha>^{commit}` and the commit was reachable from no branch
  (`git fsck --lost-found` listed it as dangling); nothing on the screen said so. When the
  branch had no commit of its own, the result looked the same as a fresh `-w <n>`.
  **While git still lists the deleted folder (no prune), `-w <n>` refuses and exits 1**,
  printing `Error creating worktree: branch "worktree-<n>" for worktree "<n>" is already
  checked out elsewhere in this repository. Pass a different --worktree name.`; the branch
  and its commit stay. Measured 2026-10-26, claude 2.1.310 (the real binary, not the
  shim), a throwaway one-commit repo (with and without a bare `origin`), a scratch `HOME`
  whose `~/.claude.json` trusted the repo, no login, driven in a python pty with a
  `--settings` SessionStart hook, then `git worktree list`, `git branch -v`, `git reflog`
  and `git fsck`.
- **A dialog open when claude is killed does not come back on `--resume`.** Measured
  2026-11-09, CC 2.1.321 (the native binary), a python pty with `pyte`, scratch `HOME`
  and `CLAUDE_CONFIG_DIR`, a local fake Messages API, logging hooks on every event; an
  `AskUserQuestion` (Red / Green) killed 3 s after it drew with SIGHUP (2 runs) or
  SIGKILL (1), and an `ExitPlanMode` plan with SIGHUP (1), then `claude --resume <id>`
  in a new pty, 20 s with no key, then a typed line. SIGHUP exits 129 after a
  `SessionEnd` (`reason: "other"`) and appends only two `cost-state` records; SIGKILL
  appends nothing. Either way the transcript's last message stays the `tool_use` with
  no result. On resume no dialog draws, no `PermissionRequest` or `PreToolUse` fires,
  OSC 7501 says only `idle`, and no request goes to the model; the screen shows `User
  declined to answer questions` (`User rejected Claude's plan:` for the plan, which
  stays in plan mode on a bare `--resume`). Only with the next prompt does CC write, and send, a
  `tool_result` with `is_error: true` and `[Tool call interrupted: the session ended
  before this call's result was recorded, so its outcome is unknown. …]`, then an
  assistant `"No response requested."` (`model: "<synthetic>"`), then the prompt. So
  after a restart the question can be answered only by a message, and a plan only by
  asking claude to ask again. **Koloft's own resume does not keep plan mode**: 2026-11-10,
  CC 2.1.322, the hand-test sandbox, a real local Claude tab (Haiku 5.5) with "Skip
  permission prompts" on, a plan dialog open when Koloft quit; Koloft resumed it with
  `--dangerously-skip-permissions --resume <id>`, the transcript's mode went from `plan`
  to `bypassPermissions`, and asked to show the plan again claude called `ExitPlanMode`
  twice, each refused "You are not in plan mode. To enter plan mode, call the
  EnterPlanMode tool first…", then asked for approval with an `AskUserQuestion`. 1 run.
- **A question open when claude is killed may not be in the transcript at all.** Seen
  2026-12-08, CC 2.1.339, one real local session in an installed Koloft (not a controlled
  probe): a turn started by a background task's `<task-notification>` showed an
  `AskUserQuestion`, and Koloft quit six minutes later. The transcript holds no assistant
  record of that turn; after the turn's `api-request` come only a `data-flow-records`
  record with `{"tool_name": "AskUserQuestion", "tool_use_id": …, "no_message": true}`
  and bookkeeping records. On `--resume` CC wrote the synthetic `"No response
  requested."`, and asked what it had asked, claude answered that it had asked nothing.
  The same in a turn a typed prompt started: 2026-12-08, CC 2.1.340 (Sonnet 5.5), the
  hand-test sandbox, a real local tab asked to call `AskUserQuestion`, Koloft restarted
  30 s after the dialog drew; the transcript again holds `"no_message": true` and no
  assistant record of the turn, the resumed screen shows the prompt and nothing after
  it, and CC wrote the synthetic `"No response requested."`. 1 run. This replaces the
  2.1.321 reading above, where the `tool_use` stayed the transcript's last message.

Evidence: experiments E3/E4/E8, 2026-08-10, plus `strings` analysis of the claude
2.1.227 binary. Koloft dependents: the resume decision tree in `src/main/resumePlan.ts`
(behind `sessions:resumePlan`); `claudeArgv` in `src/agents/claude/main/claudeArgs.ts`, which composes
`--resume`/`-w`; `copyWorktreeIncludes` in `src/main/sessionWorktrees.ts`, which copies
the same files into a worktree Koloft makes or rebuilds itself; `worktreeNameTaken` in
`src/core/worktree.ts`, which counts a left `worktree-<n>` branch as a taken name, so a
scheduled run, `koloft session new -w` and a name Koloft picked at launch
(`SessionBackends.create`) never hand `-w` such a name; `freeWorktreeName` in
`src/main/resumePlan.ts`, which skips such a name for the renamed resume.

**A resumed conversation keeps the model it last ran on.** 2026-11-11, CC 2.1.322,
`claude -p --output-format json` through Koloft's shim, where a fresh `-p` with no
`--model` ran `claude-fable-5-2` (why is not known: re-run on 2026-12-16 with no
`model` in any settings, 2.1.322 started on `claude-sonnet-5-5`, §31, which says only
how it starts now),
`modelUsage` read after each run: started `--model sonnet`; `--resume <id>` with no `--model` ran Sonnet again;
`--resume <id> --model haiku` ran Haiku, in the same session id; the next bare
`--resume <id>` ran Haiku again. So a model given on a resume takes effect and stays,
and leaving `--model` out never goes back to the model a fresh launch takes. `--effort` on a
resume is dropped by the next bare one (the effort entry below). The TUI's `--resume` was not run. Koloft dependent: the butler
(`src/plugins/butler/main/butler.ts`) remembers the model and thinking it last carried, and
starts a new conversation when it is set back to the tool's own.

**What a bare resume runs is the exact version that wrote the last reply; an alias given
on the resume moves it to that family's newest.** 2026-12-21, CC 2.1.354 darwin-arm64, a
throwaway `CLAUDE_CONFIG_DIR` with `"model": "opus"` in `settings.json`, an `apiKeyHelper`
key, a stand-in Messages API that logged each request's model, one run per case:
- A fresh `-p` asked for `claude-opus-5-6`. A session started `--model claude-opus-5-5`
  asked for `claude-opus-5-5` again on a bare `--resume <id>`, with `-p` and in the TUI
  alike. `--resume <id> --model opus` asked for `claude-opus-5-6`, no question shown in the
  TUI, and the next bare resume stayed on it.
- The same with `-p` for `claude-sonnet-5` and `sonnet` (`claude-sonnet-5-6`),
  `claude-fable-5-1` and `fable` (`claude-fable-5-2`), `claude-haiku-4-5-20251001` and
  `haiku` (`claude-haiku-5-5`). One started `gw-model-x` resumed on `gw-model-x`.
- `"model": "opusplan"` in `settings.json` still rules a bare resume: a session whose first
  turn ran under `--permission-mode plan` on `claude-opus-5-6` ran its next turn, out of
  plan mode, on `claude-sonnet-5-6`. With `--model opus` that turn stayed on Opus.
- `--effort low` on the start was gone on a bare resume (`medium`, the default), and with
  `--model opus` too.
- `[1m]` on the start (`opus[1m]`, `claude-opus-5-5[1m]`) left no trace in the transcript's
  model names, and no request carried a `context-1m` beta, before or after a resume. The
  `-p --output-format json` `modelUsage` gave `contextWindow` 1000000 for each run with
  `opus`, `sonnet` or `haiku`, `[1m]` written or not, on a resume with the bare alias too.
- A Fable session whose turn was refused (`stop_reason: "refusal"`) finished that turn on
  `claude-opus-4-8`; the reply's `message.model` says so, with no new `modelId`
  attachment, and the next bare resume ran `claude-opus-4-8`. So the last reply names the
  model a resume takes, not the last `modelId`; a turn run on a skill's own model is the
  one exception, next bullet.
- **A turn a typed skill or command ran on its own `model` no longer decides a resume on
  2.1.355; on 2.1.353 it did.** 2026-12-22, darwin-arm64, the TUI in a python pty, a
  scratch `HOME` with `"model": "opus"`, a stand-in Messages API, a project skill `hk` with
  `model: haiku`, 15 cases with one run per case per build:
  - One turn on Opus, `/hk`, `/exit`, then a bare `--resume <id>`: 2.1.353 asked for
    `claude-haiku-5-5`, 2.1.355 for `claude-opus-5-6`. The same with `-p --resume`, with
    `--continue`, after a SIGKILL, with a `.claude/commands/hk.md`, with `/hk` twice or
    with a Bash call in its turn. The session's own model came back also when it was not
    the settings' one: started `--model sonnet` or `--model claude-opus-5-5` (that exact
    version), or moved by a typed `/model sonnet` before or after `/hk`, or with `/hk` as
    the only turn.
  - `--resume <id> --model haiku` on 2.1.355 ran Haiku, and the next bare resume stayed on
    Haiku: a model given on the resume makes the skill's model the session's.
  - The skill's model lasts until the next turn, and these `user` records do not start one:
    the skill's own text (`isMeta`, no `turnOrigin`) and the summary of a compaction
    (`isCompactSummary: true`, no `isMeta`, `turnOrigin` or not). A compaction in the middle
    of the skill's turn left the rest of it on Haiku (2.1.355, one run). A message from
    another session (`turnOrigin: "peer"`) or a wake-up (`"scheduled"`) starts a turn though
    it is `isMeta`: counted 2026-12-22 in 400 real transcripts of 2.1.289 to 2.1.355, all
    2844 and 14 of them carry that key, and no skill's text, Stop hook's feedback or
    command's caveat does.
  - `/effort` typed while the skill's turn ran was written only after that turn's end, as
    `system` `local_command` records and not `user` ones (one run per build).
  - The transcript is the same on both builds. The skill's turn is: the `user` record
    `<command-name>/hk</command-name>`, a meta `user` record with the skill's text, an
    `attachment` `{"type": "command_permissions", "allowedTools": [], "model":
    "claude-haiku-5-5"}`, then `assistant` records with `message.model`
    `claude-haiku-5-5`. With no reply before it, an `attachment` `{"type": "model",
    "identity": {"modelId": …}}` naming the session's own model stands just before the
    `command_permissions` one. A tool call inside the skill's turn can add a `modelId`
    attachment naming the skill's model, so the last `modelId` is not the session's model.
  - Leaving out the replies and `modelId`s that name the turn's `command_permissions`
    `model`, the last one left was the model 2.1.355 asked for in 13 of the 14 cases
    checked; in the other one a `/model` line came after the skill, with no reply yet.
  - Run by the model through the `Skill` tool, the same skill writes the same
    `command_permissions` attachment but the turn stays on Opus, on both builds.

Koloft dependent: a resume with no model named passes the alias of the family of the last
reply outside a turn whose `command_permissions` names a model (or of the `modelId` told
just before that attachment, when it is newer), unless the user's settings say `opusplan`
or name one version (`src/agents/claude/main/resumeModel.ts`).

**A session's own thinking level lives only in the running process: a bare resume takes the
user's setting for that exact model, else the default.** 2026-12-21, CC 2.1.354
darwin-arm64, the same stand-in setup, the TUI in a python pty and `-p`, one run per case,
levels read from each request's `output_config.effort`:
- With `--effort low` on the start, a bare resume ran `medium`. With `"modelSettings":
  {"claude-opus-5-6": {"effortLevel": "xhigh"}}` in `settings.json` it ran `xhigh`. A
  top-level `"effortLevel": "high"` changed nothing (`medium`). That setting is per exact
  model id: one for `claude-opus-5-5` ruled a bare resume on 5.5, and `--model opus` (5.6)
  ran `medium`. `--effort` on the resume won over all of these.
- `/effort high`, and Enter in the `/effort` or `/model` picker, write that `modelSettings`
  entry, so a bare resume keeps them until any session changes the entry; `s` in a picker
  and `/effort max` (always) are "this session only" and a bare resume drops them.
- The transcript gets a `user` record with what the command printed, in
  `<local-command-stdout>`, before any next reply: `Set effort level to high (saved as your
  default for new sessions): …`, `Set effort level to max (this session only): …`, `Effort
  level set to auto` (which also ends a `--effort` given on the start), ``Set model to
  `Sonnet 5.6` and saved as your default for new sessions``, ``Set model to `Haiku 5.5` for
  this session only with `medium` effort`` (the picker with its effort moved), ``Set model to
  `Opus 5.6 (default)` …``, ``Set model to `Opus in plan mode, else Sonnet` …``,
  `Ultracode on (this session only): … Effort stays medium.`
- A level given with `--effort` or `/effort` stays through a typed `/model sonnet`, over
  Sonnet's own `modelSettings` too, and through `/clear`.
- `s` on Haiku in the `/model` picker before any message was sent: the transcript exists
  with that record alone, `--resume` takes it, and ran Opus at `medium`, the default.
- Each `assistant` record has `effort` and `perTurnEffort`, both the level that reply ran
  at. A command or skill whose front matter names an `effort` puts its own there for its
  turn, and the next turn is back: so the last reply's `effort` is not the session's level.
- A level the model does not take is left out, with no error: `--model
  claude-haiku-4-5-20251001 --effort xhigh` sent no `output_config.effort`, exit 0.
- A fresh `-p` after an update, 2.1.355 beside 2.1.353 (2026-12-22, a made-up
  `ANTHROPIC_API_KEY`, 2 runs per case per build): `"model": "opus"` with `xhigh` saved for
  `claude-opus-5-5` ran 5.5 at `xhigh` on 2.1.353 and `claude-opus-5-6` at `medium` on
  2.1.355; `"model": "claude-opus-5-5"` with the same entry stayed on 5.5 at `xhigh` on both.
  `sonnet` and `claude-sonnet-5-5` the same way. `--effort high` won on both. The
  auto-compact window, and picks saved to an account on the server, were not probed.
- **Shift+Up / Shift+Down, and Ctrl+X then `=` / `-`, move the level for this session and
  write nothing down.** 2026-12-22, CC 2.1.353 and 2.1.355 darwin-arm64, Koloft's tab env,
  one run per case per build: `ESC[1;2A` (what xterm.js sends for Shift+Up) moved `medium`
  to `high` and then `xhigh`, where it stops ("shift+↑ stops below max · /effort max to set
  it"); `ESC[1;2B` moved down to `low`; the next request carried the new level. The
  transcript gets no `<local-command-stdout>` line and no other record, `settings.json` no
  `modelSettings`, and a bare resume was back at `medium`. The level lives through
  `/clear`. The keys did nothing before the server's feature flags were in `.claude.json`
  or with `DISABLE_TELEMETRY=1`; with the flags there they worked on both builds, though
  the changelog names them for 2.1.354.
- **The status line's JSON has the session's own level and model at once, a skill's turn
  left out.** Same day, both builds, a `statusLine` command that logged its stdin: it ran
  again right after each of those keys with the new `effort.level`, and in a turn of a
  skill with `effort: low` or `model: haiku` it kept the session's `effort.level` and
  `model.id`. The `Stop` hook's `effort.level` and the `assistant` record's `effort` take
  the skill's level in its turn; that turn has a `command_permissions` attachment, which
  names no level.
- **While `model.id` stays the same, `effort.level` there moves only when the person moves
  it.** 2026-12-22, CC 2.1.356 darwin-arm64, the same setup, one run per case:
  - Each of the keys ran the command 0.35 to 0.4 s later with the new level. `/effort high`
    and `/effort auto` did too, 0.33 to 0.35 s after the time on their transcript record;
    after `auto` it shows the default, so that run looks like a key press. A second
    `/effort auto`, which changed nothing, ran it not at all.
  - `/effort medium` typed while a turn ran was not in the transcript at all, not after the
    turn's end, the next prompt or `/exit` either (two plain turns and one skill's turn);
    the status line had the level within a second. Haiku 5.5 has an `effort.level` too.
  - Another writer putting a `modelSettings` level for the running model in
    `settings.json`, twice, changed neither `effort.level` nor the level of the next
    request, with or without a key pressed before.
  - `/model` ran it within 0.1 s of its record, with the new `model.id`. `xhigh` set with
    the keys on Opus stayed `xhigh` on Sonnet.
  - After `/clear` it came with the new `session_id` and the same level. `/effort
    ultracode` left the level at `medium` and ran nothing.
  - The JSON was one line ending in a newline, stdin was closed at once, and the command
    had the variables of Claude Code's own environment (`TMUX`, `TMUX_PANE` and one of
    Koloft's were read back).
- The `/effort` and `/model` lines above read the same on 2.1.355 as on 2.1.353
  (2026-12-22, one run each: `/effort high`, `max` and `auto`, `/model sonnet` and `haiku`,
  `s` and Enter in the `/model` picker, `s` in the `/effort` one).

Koloft dependents: Koloft keeps the level each session was launched with, follows the lines
above (`src/agents/claude/main/claudeOwnPick.ts`) and the level its own status line is given
(`report_a_changed_level` in `src/main/statusline.ts`), and passes the last one on a resume.

**Up to 2.1.329 a transcript whose last assistant record has no `timestamp` cannot be
resumed by id; 2.1.330 opens it.** 2026-11-21, a scratch `HOME`, a fake Messages API, a
python pty: a transcript cut after its last assistant record, that record's `timestamp`
deleted, then `claude --resume <id>` and one prompt. 2.1.329 printed `No conversation
found with session ID: <id>` and exited (the same file with the field kept opened);
2.1.330 showed the old turns and answered, in the same file, its first record unchanged,
no file renamed or added, SessionStart `"source":"resume"`. On 2.1.330 that SessionStart
lacks `seconds_since_last_response` and `context_tokens`, which the resume of the same
file with the field kept carries on both builds.

**Since 2.1.341 a resumed `-p` Write is no longer refused when only a file's time
changed.** 2026-12-10, darwin-arm64, beside 2.1.340, a scratch `HOME`, a stand-in Messages
API: a first `-p` turn reads `f.txt`, the file is touched between turns, then `-p --resume`
changes it. With only its time changed, an Edit went through on both (2.1.340 adds "(note:
the file had been modified on disk since you last read it …)", 2.1.341 "(file state is
current in your context …)", 3 of 3 each) and a Write was refused on 2.1.340 (`File has
been modified since read, either by the user or by a linter. Read it again before
attempting to write it.`) but went through on 2.1.341 (2 of 2 each). With its content
changed both builds act alike (Edit goes through with the note, Write is refused). The
changelog's "resumed sessions sometimes missing earlier messages in `claude -p`" did not
show on 2.1.340: a `-p --resume` after one and after three turns carried every earlier
message on both. A reply killed half way is still not saved, and the next `-p --resume`
still adds `No response requested.`, on both (§2). The TUI's `--resume` was not run.

## §4 Worktree session exit

- **`/exit` from an UNCHANGED worktree removes it silently — no Keep/Remove page**: dir
  and branch gone, transcript moved to the root slug (with messages) or never written
  (none). Measured 2026-09-08 on 2.1.265, Linux, over Koloft's remote path; that macOS
  behaves the same on 2.1.265 and later is inferred, not checked.
- **`/exit` from a DIRTY worktree asks.** The screen is titled "Exiting worktree
  session", its second line reads `You have N uncommitted files. These will be lost if
  you remove the worktree.`, and the options are `1. Keep worktree — Stays at <path>`
  and `2. Remove worktree — All changes and commits will be lost.` **Keep is option 1
  and pre-selected**, so a run nobody answers keeps its worktree. Choosing Remove
  deletes the directory, the git registration and the branch `worktree-<name>` — dirty
  files included. (Measured 2026-09-03 on 2.1.259.) A `--tmux` session adds "Keep
  worktree and tmux session" / "Keep worktree, end tmux session" (binary strings, CC
  2.1.263, 2026-09-06).
- **Since 2.1.304 a clean `/exit` also asks when commits would be lost off the
  worktree's own branch.** With one commit on `worktree-<n>` and then `git switch -c
  other main`, 2.1.304 asks (`You have 1 commit on worktree-x that branch other doesn't
  have. Branch worktree-x will be deleted if you remove the worktree. The worktree is now
  on branch other, which is kept either way.`; Remove: `Commits only on worktree-x will be
  lost.`); after `git checkout --detach main` it asks with `You have 1 commit on
  worktree-x or at the detached HEAD. It may be lost if you remove the worktree.` 2.1.303
  removed both silently with "Worktree removed (no changes)" and the commit went with the
  branch. Keep is still option 1 and pre-selected; Enter prints `Keeping worktree…` and
  exits 0. A clean tree on another branch with nothing at stake is still removed without
  a question, now with `Worktree removed. Branch <b> is kept.` (the branch it was on
  stays, `worktree-<n>` goes); a detached one prints "Worktree removed (no changes)" as
  before. After a chosen Remove the lines are `Worktree removed. 1 commit on worktree-x
  was discarded.`, `Worktree removed. 1 commit was discarded.` or `Worktree removed.`.
  One more success line exists in both builds: `Worktree and branch worktree-<n>
  removed.`, printed when the session's `worktree-state` has no `originalHeadCommit`;
  it was produced only by deleting that field from a transcript by hand and resuming
  with a bare `--resume <id>` (`-w` always reads HEAD again), so whether a real
  transcript lacks it is inferred, not checked. Measured 2026-10-20 on 2.1.303 and
  2.1.304 side by side: a throwaway one-commit repo with no `origin`, a scratch `HOME`,
  no login, a python pty, then `git worktree list` and `git branch`.
- **Exit means exit — there is no "respawn in place"**: whichever choice is taken, the
  process simply exits with reason=`prompt_input_exit` (E2/E8; re-verified 2026-09-03 on
  2.1.259 for Keep, Remove and dirty-Remove).
- **A clean exit UNLOCKS the worktree.** CC locks every worktree it runs in (§3), but
  after a Keep or a Remove the lock is gone (also when 2.1.330 keeps it for another
  session, below), so a later `git worktree remove` needs no `unlock`
  first. A worktree whose session was killed instead stays locked.
- **The transcript SURVIVES either choice — it is moved to the ROOT checkout's slug**
  (the `relocateSessionTranscript` rename of §5): full content, the `custom-title`
  record intact, while the worktree's own slug directory is left behind **empty**. A
  killed (never exited) session's transcript stays in the worktree slug.
- SIGHUP is the opposite of an exit: worktree directory kept (still locked), branch
  kept, transcript left in the worktree slug, SessionEnd reason=`other`, exit code 129
  (2026-09-03, 2.1.259 — confirms §1).
- **After a session LEAVES a worktree, read where it landed from the `relocated` record
  (§2), not from later `cwd` fields.** 195/195 on-disk sessions whose last
  `worktree-state` was `null` (2026-09-10, CC 2.1.267) had not one record with a `cwd`
  past that emptying `worktree-state`. A re-scan on 2026-09-26 (324 transcripts, 66 with a
  `null` `worktree-state`) found none that entered a worktree again, but 4 of them, on CC
  2.1.281–2.1.283, do carry records with a `cwd` (the root checkout) after the `null` —
  all four are sessions that left through the ExitWorktree tool and kept talking, so
  "no directory ever again" no longer holds. A session that leaves
  and then enters a worktree again mid-conversation (§2) is outside both sets.

- **Removing happens before the exit, in the open, and can take seconds.** After a Remove
  (or a silent clean removal) CC leaves its screen, writes `ESC ] 0 ; BEL` (an empty
  window title), then the line `Removing worktree…` (U+2026), deletes the folder, deletes
  the branch `worktree-<name>`, prints one result line, runs the SessionEnd hooks and
  only then exits. The line follows the title at once only while the session has no
  message; once it has one, the two dim lines `Resume this session with:` and `claude
  --resume <id>` (§1) come between them, and nothing else does: 119 bytes with a session
  id and their colour codes, on both builds. Since 2.1.317 the second line may carry
  the launch flags ahead of `--resume` (§1), and the hint grows with them: 162 and 178
  bytes for the two examples in §1, 302–320 bytes for a `--settings`, `--plugin-dir` or
  `--append-system-prompt-file` path plus `--model` at 400 columns; the title, the
  `Removing worktree…` line and the result line are unchanged (2026-11-03, the §1
  runs). The TUI's own
  `⏳ Removing worktree…` is drawn before the empty title. (Measured 2026-10-20 on CC
  2.1.303 and 2.1.304: a `-w` session with one turn, in fullscreen and with
  `CLAUDE_CODE_NO_FLICKER=0`, a python pty, the raw bytes saved.) Success lines start with `Worktree removed`
  (`Worktree removed (no changes)`, `Worktree removed.`, `Worktree removed. Uncommitted
  changes were discarded.`); the others name the trouble (`Could not finish removing the
  worktree at …`, `Removing the worktree at … did not finish within …`, `Stopped waiting
  for the removal of the worktree at …`, `Worktree could not be removed — kept at …`,
  and since 2.1.330 `Worktree kept at “…”: another Claude Code session (process N) is
  running in it…`, below).
  CC waits at most 10 minutes. Time grows with the files in the folder: 27k files (a
  Koloft worktree with `node_modules`) took 3.5 s from `/exit` to exit, 2.6 s of it the
  delete, under the owner's own settings (fullscreen, Koloft's hooks and plugin);
  250k files took 9.5 s. The same title-then-line bytes came in normal and fullscreen
  mode. Through tmux the title code reaches the tab only with tmux's `set-titles on` and
  `set-titles-string '#{pane_title}'` (PLATFORM§35); tmux then sends the mode switches
  `ESC[?12l ESC[?25h ESC[?2004l` between the empty title and `Removing worktree…` (and
  before the resume hint when there is one). Measured 2026-10-29 on CC 2.1.312
  linux-arm64 in the e2e SSH lab image (tmux 3.3a), `claude -w` with 60,000 ignored files,
  `/exit` with and without a message: the title came 10–12 ms before the line, the folder
  was gone at +0.39–0.70 s, and the SessionEnd hook ran only after that (+0.49–0.83 s), so
  a mirrored SessionEnd record cannot mark the start of the removal. A `WorktreeRemove`
  hook in `--settings` was not called for a worktree CC made itself.
- **The folder goes first, the branch 60–140 ms later, and the process exits last.**
  Measured 2026-10-11 on CC 2.1.293 and 2.1.296 (two runs each; a `-w` session in a
  throwaway one-commit repo driven in a python pty, no login, `/exit` with no turn and
  3,000 ignored files in the worktree, polled every 50 ms from the Enter): the folder
  was gone at 0.52–0.58 s, `worktree-<name>` at 0.63–0.66 s, the process at
  0.78–1.14 s (exit 0, "Worktree removed (no changes)"), same order and timing on both.
  So a check that reads the branch the moment the folder is gone can still see it; the
  real-binary e2e case polls the branch until it goes.
- **A SIGHUP during the delete cuts it off half way.** CC stops waiting and exits; the
  folder keeps what was not deleted yet (213,696 of 250,000 files), the worktree stays
  in `git worktree list` and its branch stays. `git worktree remove --force --force`
  and `git branch -D worktree-<name>` finish the job.
- Measured 2026-10-09 on CC 2.1.295 (strings and code of the binary, a pty-driven `-w`
  session in a throwaway repo, `--debug-file` timings, the raw pty bytes); the tmux row
  in the e2e SSH lab image. Rechecked 2026-10-21 on CC 2.1.306 beside 2.1.304 (python
  pty 120×40, a scratch `HOME`, Koloft's hook shape in `--settings`, `--model haiku`;
  four `-w` sessions with one turn and an untracked file, `/exit` then `2`, and four
  clean ones with no turn): the bytes from the empty title to the result line are the
  same on both builds apart from the session id — with no message nothing comes between
  the title and `Removing worktree…`, with one the two dim resume-hint lines of §1 do
  (119 bytes) — and the same in default and fullscreen mode; the worktree and its branch
  were gone afterwards. The key `2` alone picks Remove, with no Enter.
- Rechecked 2026-10-23 on CC 2.1.309 beside 2.1.308 (`strings`, darwin-arm64 and
  linux-arm64, not run): the code that removes a worktree at exit is the same once
  minified names are evened out, and every exit line above is unchanged. 2.1.309
  changes the creating side: CC's git children get `LC_ALL=C` and `LANGUAGE=C` unless a
  call asks for the user's locale, so a git error inside one of the failure lines is
  now English; and `-w` creation and reuse run with `GIT_NO_LAZY_FETCH=1` after a
  partial clone's missing objects are fetched ahead (inferred from the code). Koloft
  matches only the start and `Worktree removed` lines, so neither change reaches it.
- Rechecked 2026-11-13 on CC 2.1.323 beside 2.1.322 (darwin-arm64, python pty with
  `pyte`, 120 columns, scratch `HOME` and `CLAUDE_CONFIG_DIR`, a stand-in Messages API
  and an `apiKeyHelper` key, a one-commit throwaway repo; one run each): a `-w` session
  with one turn, then `/exit`, wrote the same bytes on both — the empty title, the two dim
  lines `Resume this session with:` / `claude --resume <id>` (119 bytes), `Removing
  worktree…`, `Worktree removed (no changes)`. On 2.1.323 alone: with `--settings <path
  without spaces> --model haiku` at 400 columns the second line was `claude --settings
  <path> --model haiku --resume <id>` (272 bytes), and a session outside a worktree still
  printed `claude --resume <id>`. **2.1.323 adds `CLAUDE_CODE_RESUME_HINT_COMMAND`**
  ("which a program that starts Claude Code can set to have the exit hint name its own
  resume command"): set to `koloft`, the same `-w` exit printed `koloft --resume <id>` —
  no launch flags and no worktree flag — so the second line no longer starts with
  `claude`; set to a value with a space (`koloft resume`), it was ignored and the line
  stayed `claude --resume <id>` (the binary checks the value against `^\w[\w-]*$`, read
  with `strings`). Whether the variable reaches CC on a remote machine was not probed.
- Rechecked 2026-11-14 on CC 2.1.325 beside 2.1.323 (same setup, one run each): a `-w`
  session with one turn, then `/exit`, wrote the same bytes on both — the empty title,
  the two dim resume-hint lines (119 bytes), `Removing worktree…`, `Worktree removed (no
  changes)`; the spinner line above them reads `Cleaning up worktree (no pending
  changes)…` on both.
- Rechecked 2026-11-18 on CC 2.1.327 beside 2.1.325 (the same setup, one run each, the
  bytes replayed through `WorktreeRemovalWatch`): a clean exit and a dirty one answered
  Remove wrote the same bytes on both (`Worktree removed (no changes)` /
  `Worktree removed. Uncommitted changes were discarded.`), and the watch saw the removal
  start. A dirty exit answered Keep prints nothing after the resume hint on 2.1.325;
  2.1.327 adds `Worktree kept. Your work is saved at <path> on branch worktree-<n>`, and
  the watch rightly saw no removal. The dialog now counts an untracked folder as `You
  have 1 new folder of uncommitted files.` (2.1.325: `1 uncommitted file`). The same
  day a 2.1.327 `-w` session still ran every `--settings` hook (SessionStart,
  UserPromptSubmit, Stop, SessionEnd) and offered a `--plugin-dir` skill to the model,
  drew no notice of skipped plugin settings (a plugin with hooks, MCP servers or settings
  of its own was not tried), and made its worktree through the first `git` on `PATH` (a
  logging wrapper), in a repo with no remote.
- On 2.1.328 (2026-11-19, `strings` beside 2.1.327, not run) the texts Koloft's `src/`
  matches in claude's output — `Resume this session with:`, `Removing worktree`, `Worktree removed`,
  `<local-command-stdout>`, the two "Request interrupted" lines — appear as often as
  on 2.1.327, and the resume hint is printed by the same code.
- On 2.1.329 (2026-11-20, `strings` beside 2.1.328, not run) those texts are all still
  there; of 211 string literals taken from the 8 lines after each `CC§` marker in `src/`,
  plus every `CLAUDE_*` / `ANTHROPIC_*` name `src/` spells, the 73 found in 2.1.328 are
  all found in 2.1.329 and none is new.
- **Since 2.1.330 `Removing worktree…` no longer means the folder goes: CC keeps a
  worktree another live Claude Code process works in.** Measured 2026-11-21 on 2.1.330
  beside 2.1.329 (a python pty, a scratch `HOME`, a fake Messages API, a throwaway repo,
  `claude -w wtp`, one turn, then `/exit`; one run per case). Alone in its worktree,
  2.1.330 prints what 2.1.329 does, byte for byte: the Keep/Remove page, `ESC ] 0 ;
  BEL`, the 119-byte resume hint, `Removing worktree…`, then `Worktree removed.
  Uncommitted changes were discarded.` (dirty, `2`) or `Worktree removed (no changes)`.
  With a second plain `claude` running in that folder (one turn done), the exit page is
  the same and does not name the other session, and the same title, hint and `Removing
  worktree…` come, but the result line is ``Worktree kept at “<path>”: another Claude Code
  session (process <pid>) is running in it, though it may be idle. Once that session has
  ended, if the worktree is still there, you can remove it with `git worktree remove` and
  that path. `--force` also deletes its uncommitted files.`` (curly quotes, the inner
  backticks printed as they are, one line with no hard wrap at 120 columns; dirty with
  `2` and clean alike). The folder, its uncommitted file and the branch stay, the lock is
  gone, the process exits 0 about 0.23 s after the `2` with SessionEnd
  `prompt_input_exit`, and the transcript is still moved to the root checkout's slug with
  `relocated` and `worktree-state: null`. 2.1.329 removed the same worktree under the live
  second session (`Worktree removed. Uncommitted changes were discarded.`). The
  `ExitWorktree` tool with `action: "remove", discard_changes: true` and a second session
  live is refused on 2.1.330 with a `tool_use_error` starting `Another Claude Code
  session (process <pid>) is running in this worktree, though it may be idle, so this
  tool will not remove “<path>”, even with discard_changes.`, and no `relocated` or
  `null` `worktree-state` is written; 2.1.329 removed it. The 2.1.330 changelog: "Fixed
  `ExitWorktree` and the worktree exit dialog deleting a worktree that another running
  Claude Code session was working in". Not probed: Keep on 2.1.330, a second session
  started with `-w` or `-p`, a remote (Linux, tmux) tab. Koloft dependent:
  `src/agents/claude/main/claudeWorktreeExit.ts` and `claudeWorktreeExitWatch.ts` read the kept
  line as a removal that did not happen (the row comes back, the line shows in the "did not
  remove" toast), and the removal they finish after Koloft quits keeps the worktree while
  any other process works in it. A `claude -w <name>` process's own working folder is the
  worktree (2.1.358, macOS 27.2.1, `lsof -a -d cwd -p <pid>`, 2026-12-24).
- **2.1.333 writes the same exit bytes, also with its new title plugin turned off.**
  2026-12-01, darwin-arm64, beside 2.1.332 (a python pty with `pyte`, a scratch `HOME`
  and `CLAUDE_CONFIG_DIR`, a stand-in Messages API, `claude -w wtp`, one turn, then
  `/exit` on a clean worktree; 3 runs per build, plus runs with Koloft's own launch flags
  and with `enabledPlugins` turning off the built-in `cc-plugin-title-mark` and
  `cc-plugin-terminal-progress` that 2.1.333 adds): every run wrote `ESC ] 0 ; BEL`, the
  resume hint (119 bytes with Koloft's flags), `Removing worktree…` and `Worktree removed
  (no changes)`; replayed through `WorktreeRemovalWatch`, each run read as a removal
  start with no failure, and the worktree was gone afterwards.
- **2.1.334 writes the same exit bytes as 2.1.333.** 2026-12-02, darwin-arm64, the same
  pty setup, `/exit` on a clean worktree, one run per build: the same bytes on both (the
  empty title, the resume hint, `Removing worktree…`, `Worktree removed (no
  changes)`). With one commit on the worktree's own branch, `/exit` on both builds asks
  `You have 1 commit on worktree-wu. The branch will be deleted if you remove the
  worktree.`, with Keep selected first. `strings` of both builds, darwin-arm64 and
  linux-arm64: the resume hint is built the same way, except one new branch for
  `--ax-screen-reader` with `CLAUDE_AX_SCREEN_READER_FROM_EDITOR`, whose hint still
  starts with `claude` and holds `--resume` (read, not run).
- **Since 2.1.336 a slow `git status` at exit asks instead of waiting.** Measured
  2026-12-04 on 2.1.336 beside 2.1.335 (darwin-arm64, python pty with `pyte`, 120
  columns, scratch `HOME` and `CLAUDE_CONFIG_DIR`, a stand-in Messages API, a one-commit
  throwaway repo, `claude -w wtp`, one turn, then `/exit`; one run per case). A clean
  exit, a dirty one answered `2`, and a clean one with 30,000 ignored files wrote the same
  bytes on both from the empty title on (`ESC ] 0 ; BEL`, the 119-byte resume hint,
  `Removing worktree…`, then `Worktree removed (no changes)` or `Worktree removed.
  Uncommitted changes were discarded.`), folder first, branch next, process last (30,000
  files: 1.63 / 1.64 / 1.69 s on 2.1.336, 1.64 / 1.65 / 1.71 s on 2.1.335). With a `git`
  first on `PATH` that slept 20 s on every `status` once `/exit` was typed, on a clean
  worktree, 2.1.335 showed nothing for 20.9 s and then removed it silently (`Worktree
  removed (no changes)`); 2.1.336 drew the exit page after 15.8 s, its second line `You
  have an unknown number of uncommitted files, perhaps none (git took too long to list
  them). These will be lost if you remove the worktree.`, Keep still option 1 and
  pre-selected, and after `2` printed `Worktree removed. Any uncommitted changes were
  discarded.` So a clean worktree whose git is slow now waits on the page for a key.
  Which limit sets the ~16 s was not read (5,000 ms and 15,000 ms constants sit beside
  the exit check; inferred, not checked). Linux not run; the exit texts appear as often
  in the linux-arm64 `strings` as in darwin-arm64's. The new result line still starts
  with `Worktree removed`, the text the removal watch matches. The page comes before the
  title is cleared and before `Removing worktree…`, where the watch starts, so Koloft
  meets it as it meets a dirty worktree's page: it waits in the tab for the owner's key.
- Rechecked 2026-12-05 on CC 2.1.337 beside 2.1.336 (darwin-arm64, python pty with
  `pyte`, a scratch `HOME` and `CLAUDE_CONFIG_DIR`, a stand-in Messages API and an
  `apiKeyHelper` key, a one-commit throwaway repo, `claude -w wtp`; one run per case,
  the raw bytes replayed through `WorktreeRemovalWatch` whole and in 1-, 7- and
  64-character pieces): a clean exit with one turn, a clean exit with none, and a dirty
  one answered `2` wrote the same bytes on both builds — `ESC ] 0 ; BEL`, the 119-byte
  resume hint (none without a turn), `Removing worktree…`, then `Worktree removed (no
  changes)` / `Worktree removed. Uncommitted changes were discarded.` — and the watch saw
  the removal start and no failure each time. At 1000 columns with `--settings`,
  `--model`, `--dangerously-skip-permissions` and `--add-dir` the hint's second line
  carried all four ahead of `--resume` (445 bytes) on both builds, still two lines. A
  dirty one answered `1` on 2.1.337 printed the hint `claude --worktree "wtp" --resume
  <id>` and `Worktree kept. Your work is saved at … on branch worktree-wtp`, and the watch
  saw no removal. The 2.1.337 changelog's "∷ mark" on warnings, errors and notices is
  drawn only inside the conversation view (`strings`: the glyph is a `"∷"` constant
  used by the TUI's notice components); the exit lines are printed by the same code as
  2.1.336, with no mark, also in the linux-arm64 build (`strings`, not run).
- Rechecked 2026-12-08 on CC 2.1.339 beside 2.1.337 (linux-arm64 in the e2e SSH lab image,
  tmux with Koloft's tmux.conf, the output caught with `pipe-pane` and compared byte for
  byte, not replayed through `WorktreeRemovalWatch`; a stand-in API, a one-commit repo,
  `claude -w wtp`, one turn, `/exit`; one run per case): a clean exit, a dirty one
  answered `2` and a dirty one answered `1` wrote the same bytes on both builds but for
  the session id — `ESC ] 0 ; BEL`, `Resume this session with:` / `claude --resume <id>`,
  `Removing worktree…`, then `Worktree removed (no changes)` / `Worktree removed.
  Uncommitted changes were discarded.`, or `claude --worktree "wtp" --resume <id>` and
  `Worktree kept. Your work is saved at … on branch worktree-wtp`; `git worktree list`
  and the branches matched each case. darwin-arm64 was not run. The 2.1.339 changelog's
  "worktrees being removed although work had just been saved in them, a workflow was
  running in them, or the session was launched in them" was not probed.
  Rechecked 2026-12-09 on CC 2.1.340 beside 2.1.339, darwin-arm64 (a python pty with
  `pyte`, a stand-in API, a one-commit repo, `--permission-mode acceptEdits -w wtp`, one
  turn, `/exit`; the bytes from leaving the alternate screen to the end compared byte for
  byte with the run folder and session id masked; one run per case): a clean exit, a
  dirty one (one untracked file the turn made) answered `2`, and a dirty one answered `1`
  wrote the same bytes on both builds — `ESC ] 7501 ; state=clear`, `ESC ] 0 ; BEL`, the
  same resume and removal lines as above. The question read "Exiting worktree session /
  You have 1 uncommitted file. … / 1. Keep worktree / 2. Remove worktree" on both. `git
  worktree list` and the branches matched each case. The 2.1.340 changelog's "Fixed
  Claude Code hanging when git doesn't respond, such as when you quit, resume a session
  or use a worktree" was not probed (git always answered).
  Rechecked 2026-12-10 on CC 2.1.341 beside 2.1.340, the same way: the question, `git
  worktree list`, the branches, `SessionEnd` `prompt_input_exit` and the text after
  leaving the alternate screen (`ESC]0;BEL`, the resume line, `Removing worktree…`,
  the result line) matched in all three cases; only the footer is lower case on 2.1.341
  (`enter to confirm · esc to cancel`). The resets around it changed: 2.1.340 wrote them
  twice (two `state=clear`; the 2026-12-09 lines above did not count them) and wrote one
  more `ESC[?25h` after the result line; 2.1.341 writes them once, adds `ESC[0m`, and
  turns the mouse modes off before `ESC[?1049l` (374 → 224 bytes after it on a clean
  exit). On both builds every reset before the result line comes before the title clear
  `ESC]0;BEL`; from there to `Removing worktree…` the bytes are the same on both builds, which matters
  because `WorktreeRemovalWatch` lets only mode switches and the resume line sit between
  those two marks. Each build's bytes replayed through `WorktreeRemovalWatch`, whole
  and in 1-, 7- and 64-character pieces, saw the removal on the clean exit and the dirty
  one answered `2`, and none on the one answered `1`, on both builds. Linux not run.
  Rechecked 2026-12-22 on CC 2.1.355 beside 2.1.353, the same way, one run per case: a
  clean exit, an exit before any turn, a dirty one answered `2`, one answered `1`, and one
  left with Esc then `/exit` again and `2`. The question, the bytes from the title clear on,
  `git worktree list`, the branches and `SessionEnd` matched, and `WorktreeRemovalWatch`,
  fed each run's bytes whole and in 1-, 7- and 64-character pieces, saw the removal in the
  four cases that removed and none on `1`. Linux not run.

Evidence: experiments E2/E8, 2026-08-10, claude 2.1.227; four live worktree exits on
2026-09-03, claude 2.1.259 (`-w n5/n6/n7/n8/n9` in a throwaway repo, driven in a pty,
checked with `git worktree list`, `git branch` and `ls ~/.claude/projects/<slug>`); the
unchanged-tree removal on 2026-09-08, claude 2.1.265.
Koloft dependents: the §1 whitelist eviction path; `fake-claude.js`'s dirty-tree exit
prompt and removal emulation; `removesItsWorktreeAsItExits` in `src/agents/claude/agent.ts`,
which makes `src/main/worktreeExitFollow.ts` hide a tab, on this Mac or on a machine, the
moment its CC starts removing; `src/agents/claude/main/claudeWorktreeExit.ts`, which sees that
moment, and `src/agents/claude/main/claudeWorktreeExitWatch.ts`, which on this Mac finishes
the removal if Koloft quits first.

## §5 fork and background sessions (claude daemon)

- **`/fork` = "Copy this conversation into a new background session and keep working
  here"** (official description, CC 2.1.238): a brand-new session id plus a full
  transcript copy (3.0 MB measured); the title inherits the parent's plus a `⑂`
  suffix. **Hosted by CC's resident process (claude daemon), it does NOT die with the
  window** (measured alive nearly two days, waiting for an answer).
- **The copy inherits the parent tab's hook settings**, so every report it sends claims
  the identity written in those hooks' commands (Koloft writes the parent tab's id there);
  its environment, `KOLOFT_TAB_ID` too, may be another tab's (2.1.358, below). Its SessionStart carries `source=fork` (2026-08-20; again
  on the `/background` move below, and 3 of 3 `/fork` runs on 2.1.311); **its self-stop fires SessionEnd reason=`prompt_input_exit`**
  (the job_stop_self path, read from CC source) — the same reason a person's `/exit`
  gives.

- **State & enumeration**: `~/.claude/jobs/<short-id>/state.json` + `timeline.jsonl`
  (carrying `forkParentSessionId`, `needs`, `state`, tokens). **state.json's `state`
  is a frozen snapshot — file content ≠ process liveness, and a non-growing transcript
  ≠ an exited session**. The only reliable liveness sources are
  `claude agents --json` (official scripting interface; supports `--cwd` filtering and
  `--all` — `claude agents --help`, 2.1.281, 2026-09-24) plus `ps -p <pid>`. ⚠️
  Measured: `claude agents --json` stdout is polluted by statusline output ahead of the
  JSON — parse from the first `[`. On 2026-09-24 (CC 2.1.281) `~/.claude/jobs/` did not
  exist on the dev Mac; where 2.1.281 keeps this state is not measured. On 2.1.311 a
  `/fork` makes `~/.claude/jobs/<jobId>/` again, and `timeline.jsonl` only appears after
  the copy's first turn (next block but one).
- **One-step attach exists: `claude attach <id>`** (added in 2.1.251 per the changelog,
  alongside `logs / stop / respawn / rm` in `claude --help`). Measured on this Mac,
  2026-09-18, CC 2.1.276, and unchanged on 2.1.281 (2026-09-24) — `claude attach --help`
  prints: `Usage: claude attach <id> /
  Open the background session in this terminal. ← returns to agent view, Ctrl+Z drops
  back to your shell. The session keeps running either way.` The changelog also says a
  direct `--resume` of a running background session is refused with a message naming
  `claude attach <id>` (the version it names is not recorded here; never measured); on
  2.1.311 it is not refused but turned into an attach (next block). `claude --resume <id> --fork-session` still makes ANOTHER copy, it is not a
  takeover.
- **What a `/fork` copy looks like from outside** (2026-10-27, CC 2.1.311, 3 runs:
  a throwaway `HOME`, a local fake Messages API behind `ANTHROPIC_BASE_URL` and a
  fake key from `apiKeyHelper`, the interactive TUI driven in a python pty, a logging
  hook on SessionStart / UserPromptSubmit / Stop / SessionEnd in user settings):
  - Typing `/fork` after one finished turn prints `session waiting for a prompt ·
    <first 8 hex of the new id>`; the window keeps the original session.
  - The copy gets its own registry file at once: `kind: "bg"`, plus a `jobId` (those
    same 8 hex), its own `pid`, `procStart` and `messagingSocketPath`; `name` starts as
    the first prompt's text. The window's entry stays `kind: "interactive"`.
  - `~/.claude/jobs/<jobId>/` appears with `state.json`, `parent-transcript.jsonl` and
    `tmp/` (`timeline.jsonl` only after the copy's first turn); its transcript is a
    normal `~/.claude/projects/<cwd slug>/<new id>.jsonl`.
  - Its SessionStart carries `source: "fork"` with the new id and the extra keys
    `seconds_since_last_response`, `context_tokens`, `prompt_cache_likely_expired`,
    `estimated_cache_write_usd` (3 of 3 runs).
  - `claude agents --json` (no TTY, exit 0, ~1 s) lists **both** the window's session
    and the copy. Keys: `pid, cwd, kind, startedAt, sessionId, name, status`, and on
    the copy also `id` (= `jobId`) and `state`. `kind` is `"interactive"` for the
    window and `"background"` for the copy; the copy's `state` read `blocked` while it
    waited for its first prompt and `working` after a turn had finished, with `status:
    "idle"` both times — so `state` did not follow the finished turn, and `status` is
    the busy / idle reading. `--cwd <dir>` and `--all` gave the same two rows here (nothing
    had finished). No statusline was configured, so no text came before the `[`.
  - `claude attach <jobId>` in a second pty shows the copy's conversation full screen;
    a prompt typed there runs in the copy (its hooks fire under the copy's id, its
    registry `name` follows). No new registry file appears for the attach. Closing that
    pty (SIGHUP) leaves the copy running and listed.
  - **`claude --resume <copy's full id>` while the copy runs becomes the attach**: the
    process's command line reads `claude attach <jobId>` within 12 s, no second
    registry entry appears, and a prompt typed there runs in the copy. That is with no
    option on the command line; with Koloft's it is refused (2.1.358, below).
  - The copy is hosted by a transient daemon (`daemon.log`: `origin=transient`, `bg
    claimed-spare <jobId> (slash)`), whose control socket is
    `/tmp/cc-daemon-<uid>/<hash>/control.sock`, one per `HOME`. `claude daemon stop
    --any` ended it and the copy (`bg settled <jobId> (killed)`).
- **A background session runs on the credential of the process that started the
  background service, not its own; 2.1.323 refuses only some of those.** 2026-11-13,
  CC 2.1.322 and 2.1.323 linux-arm64 in a Docker container with no network, a stand-in
  Messages API behind `ANTHROPIC_BASE_URL` that logged each request's `Authorization`
  and `x-api-key`, one scratch `HOME`: session A ran `claude --bg <prompt>` with
  credential A (which started the service), then session B ran `claude --bg <prompt>`
  with credential B, for each of `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY` (pre-approved
  in `customApiKeyResponses`) and `CLAUDE_CODE_OAUTH_TOKEN`. On 2.1.322, B's requests
  carried A's credential in all three cases. On 2.1.323 the same, as long as
  `ANTHROPIC_BASE_URL` is not Anthropic's own; with the internal
  `_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL=1` standing in for Anthropic's address, B's
  `--bg` exited 1 with `Couldn't start a background session: the background service
  doesn't have this session's API key, token or workload identity. Add it to the env
  section of your settings. Or, unless the service was set up with claude daemon install,
  run claude daemon stop --any, which stops background sessions, and try again from this
  terminal.` for the auth token and the API key, and still used A's for the OAuth token
  (the changelog: "… from its shell (not a setup token) … now stops and says so";
  `strings`: the check skips `env-oauth` and runs only for Anthropic's own address and
  while the server flag `tengu_steady_anchor` is on). 2.1.323's `jobs/<id>/state.json`
  gains `providerEnv: {CLAUDE_BG_SESSION_CREDENTIAL: "env-token" | "env-key" |
  "env-oauth"}`. Only `--bg` was run; that `/fork`, `/background` and the Left-arrow move
  go the same way is **inferred, not checked**, as is the refusal against Anthropic's
  real address.
  2026-11-14, CC 2.1.325 linux-arm64, the same probe with 2.1.323 rerun beside it as the
  control (it gave the rows above again), each case in a fresh `HOME`, with and without
  the first-party switch: the same credential outcome in all six cases — A's credential
  for B with a non-Anthropic `ANTHROPIC_BASE_URL`; with the switch a refusal (exit 1)
  for the auth token and the API key, A's OAuth token still used. Only the refusal text
  changed, to `Couldn't start a background session: the background service doesn't have
  this session's API key, token or workload identity, so run it in this terminal. Or,
  unless the service was set up with claude daemon install, run claude daemon stop
  --any, which stops every project's background sessions, and try again from here; other
  background sessions may then use this key, token or identity instead of their own
  sign-in`. `providerEnv` values are unchanged. `strings` add the credential kinds
  `env-setup` (taken only when `CLAUDE_CODE_OAUTH_TOKEN` comes with an explicit
  `ANTHROPIC_PROFILE`; not run) and `env-login`, and the notices "CLAUDE_CODE_OAUTH_TOKEN
  wouldn't reach a background session…" and "Can't move this session to the cloud: it
  runs on an API key, a token or a Console or ant profile…". `/fork`, `/background`, the
  Left-arrow move and the exit dialog's second Enter (the 2.1.325 changelog: "Fixed a
  second Enter in the exit dialog stopping background work after the move to the
  background was refused") were not probed.
- **On 2.1.337 an env OAuth token is refused at ←, `/background` and `/fork` when the
  saved login's organization differs from the one answering the session's requests; when
  let through, the background session runs on the saved login.** 2026-12-05, CC 2.1.337
  and 2.1.336 linux-arm64, the e2e SSH lab image (Docker, `--network none`, user `node`),
  a scratch `HOME` with a made-up `~/.claude/.credentials.json` (`claudeAiOauth` with a
  `refreshToken`) and `~/.claude.json` `oauthAccount.organizationUuid` = A,
  `CLAUDE_CODE_OAUTH_TOKEN` = a made-up token, `ANTHROPIC_BASE_URL` at a stand-in Messages
  API that answers with `anthropic-organization-id` = B,
  `_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL=1`, `tengu_steady_anchor` at its default; one
  turn in tmux, then the key or command. 2.1.337: ← printed `Cannot open agents —
  CLAUDE_CODE_OAUTH_TOKEN wouldn't reach a background session, which would use another
  sign-in, such as your saved login. Keep working in this terminal, or start Claude Code
  without that variable.`; `/background` and `/fork` printed `Couldn't start a background
  session: ` and the same notice (3 runs). With organization A on both sides, and with no
  saved login, it moved. 2.1.336 with A ≠ B moved on ← and on `/background` (2 runs). In
  every run that moved with a saved login (2.1.336 across organizations, 2.1.337 within
  one), the background process's requests carried the saved login's token, not the env
  token. `strings`: the new arm compares `oauthAccount.organizationUuid` with the
  `anthropic-organization-id` of the last response (kept only for Anthropic's address), so
  nothing is refused before the first reply; it then asks the daemon `check-credential` —
  held lets it through, not held refuses, no answer refuses only off macOS when the stored
  login has a `refreshToken` (`shellOAuthTokenShadowsStoredLogin`, always false on macOS).
  That a Mac tab is refused only when a running daemon answers "not held" is read from
  `strings`, not run; the refusal against Anthropic's real address is inferred, not
  checked. Koloft injects `CLAUDE_CODE_OAUTH_TOKEN` for a subscription account on this Mac
  and on a remote machine (§7), so by the rule above a tab on a Linux machine whose saved
  login (with a `refreshToken`) is of another organization than the tab's account is
  refused, as in the lab, and a Mac tab only when a running daemon answers "not held"
  (inferred, not checked); Koloft itself never sends `/background`.
- **A fork's transcript repeats the parent's usage lines word for word** (2026-10-24,
  CC 2.1.310, `claude -p --resume <id> --fork-session` on a two-request session): the
  new file starts with every parent line, same `uuid`, `timestamp`, `message.id`,
  `requestId` and `usage`, only `sessionId` rewritten to the new id; then its own lines.
  Its `total_cost_usd` (0.022033) is the parent's (0.0201139) plus its own one request,
  so the copied history counts toward CC's own figure too; a plain `--resume` of the
  parent reports its history in `total_cost_usd` the same way (`cost-state` line). Even
  `promptId` is rewritten, so only the copy's `message.id` + `requestId` tie it to the
  original in the other file. Which file is the parent: on `-p --fork-session` and the
  TUI `/fork` (2026-10-24, CC 2.1.310, typed in a pty in a throwaway home; it starts
  `claude daemon run`, writes the copy to a new transcript and the window keeps the
  original), the fork's first line with a top-level `timestamp` is a `queue-operation`
  at fork time, later than the parent's first. A `/background` move does not do that:
  a `sessionKind: "bg"` transcript on the dev Mac (CC 2.1.283) opens with the copied
  lines at their original times, so both files start at the same moment. On this
  Mac's 4,914 transcripts (2026-10-24, ids hashed, no content read), 230 of 147,698
  calls sit in two files: that bg move and sub-agent files sharing calls. Rechecked
  with a parent, its fork and the parent resumed after: the three runs' own requests
  cost $0.031692, and Koloft's Usage rows add up to that.
- **Interactive sessions have NO re-entry guard**: resuming an already-running normal
  session is not blocked — the same session can be written by two processes at once
  (measured loss, 2026-08-20). The "already running … split-brain" refusal belongs to
  claude remote-control, not to resume. This is about a session open in a window; a
  running background copy is attached instead on 2.1.311 (above). Resuming a session
  that is open in another window was not measured again on 2.1.311.
- **On a cwd change CC relocates the transcript wholesale**:
  `relocateSessionTranscript` → `fs.rename` (with `{replace:true}` in newer storage);
  the old file keeps a `relocated` record (§2). On 2.1.238 **an existing target was
  silently overwritten** (~1700 records lost, 2026-08-20); the 2.1.251 changelog says
  fixed ("session transcripts being silently overwritten when a directory change
  relocated a session onto an existing same-ID transcript"; not measured).

- **`/background` ("Send this session to the background and free the terminal") moves
  the conversation out of the window** (measured 2026-09-26, CC 2.1.283, one
  interactive haiku session in a pty with a logging hook on every event):
  - The window's claude fires SessionEnd `reason=prompt_input_exit` and exits.
  - A process claude daemon started in advance (`claude bg-spare --bg-spare
    <…/spare/<id>.claim.sock>`, living under a `bg-pty-host`) takes the job. It fires
    SessionStart `source=fork` under a new `session_id`, with the window's hook
    settings.
  - The daemon keeps one such spare ready, and starts another when one is used.
- **A conversation can also move to a new id while the window's claude stays up**
  (seen once, live, 2026-09-26, CC 2.1.283, in a Koloft worktree tab, around the
  moment `/goal` was set; the trigger is not probed yet):
  - The old transcript's last record is `{"type":"continued-in",
    "continuedInSessionId":<new>}`.
  - The conversation goes on in a daemon-hosted process: `--session-id <new>
    --fork-session --resume <old transcript> --settings <the tab's file>`, registered in
    `~/.claude/sessions/` with `kind: "bg"`.
  - The window's claude stays alive and `interactive`, still registered under the old
    id.
  - The tab's hooks got a SessionStart `source=startup` carrying a third
    `session_id`, which never wrote a transcript, at the same second. Every later
    Stop / UserPromptSubmit carried the new id.
- **← on an empty prompt moves the conversation into the background service while the
  window's claude stays up as the agents view, and the conversation's tool shells are
  children of the service's process, not of the window's claude.** 2026-12-07, CC
  2.1.339 darwin-arm64, a Koloft tab on the dev Mac, 1 run: one finished turn, then a
  single Left key. The screen became the agents view ("Your session moved to the
  background · enter to open"); the tab's own claude kept running. The tab's hooks got a
  SessionStart `source=startup` with an id that wrote no transcript, and nothing for
  the moved conversation until its next prompt. The conversation ran as `…/versions/2.1.339
  --session-id <new> --fork-session --resume <old transcript> --settings <the tab's
  file>` under a `claude --bg-pty-host …` whose parent is not the tab, listed by
  `claude agents --json` as `kind: "background"`. A prompt sent to it (SendMessage) came
  to the tab's hooks under `<new>`; it started `perl -e 'sleep 900'` with
  `run_in_background`, whose `zsh -c … eval` shell was a direct child of that process
  with fd 1 on `<scratch>/<new>/tasks/<id>.output`, and the Stop listed it
  (`bgl` `<id>:shell`). Enter in the agents view (bringing it back) was not driven, so
  where its shells sit after that is inferred, not checked.
- **After `/background` the background process reads the `--settings` file by its path
  once the window's claude has already exited; with the file gone it never starts.**
  2026-11-25, CC 2.1.332 linux-arm64 in the e2e SSH lab image (Docker, `--network none`,
  user `kuser`), claude in a plain tmux pane with `--settings <tabs>/T.json
  --append-system-prompt-file <tabs>/T.prompt.md`, `ANTHROPIC_API_KEY` (pre-approved) and
  `ANTHROPIC_BASE_URL` at a local stand-in Messages API, a logging hook on every event;
  one prompt, then `/background`. The window's claude fired SessionEnd and exited; the
  daemon gave the job to a spare (`bg claimed-spare … (slash)`), whose SessionStart came
  about 0.2 s after that SessionEnd; its command line held `--settings <tabs>/T.json` and
  no `--append-system-prompt-file`. With the file left in place the background session
  started, 3 of 3 runs. With `rm -f` of both files run right after the window's claude
  exited, it crashed, 3 of 3: `bg settled <id> (crashed): exit 1 before init — Error:
  Settings file not found: <tabs>/T.json` in `~/.claude/daemon.log`. Not measured:
  which account kinds Anthropic's own address lets into the background (above: an OAuth
  token is let in, an API key or auth token may be refused).
- **A stopped background job is started again from the same `--settings` path, and a
  running one need not name that path in any process.** 2026-12-02 UTC, CC 2.1.333
  linux-arm64, same lab image (`--network none`, user `node`), stand-in Messages API and
  pre-approved made-up `ANTHROPIC_API_KEY` as above, `claude --settings <tabs>/T.json` in a
  tmux pane, one prompt then `/background`; 4 runs, each in a fresh container.
  3 of the 4 runs went on to stop and attach the job, as follows.
  `claude stop <id>` logs `bg settled <id> (killed)`; `claude attach <id>` then logs
  `bg claimed-spare <id> (fleet)` and runs the job again from `T.json`. With `T.json`
  removed between the two it crashed, 2 of 2: `bg settled <id> (crashed): exit 1 before
  init — Error: Settings file not found: <tabs>/T.json`, and `claude agents` showed
  `"state": "failed"`; with it kept the job came back `"state": "working"`, 1 of 1. When
  the daemon gave the job to a ready spare (`bg claimed-spare <id> (slash)`, 3 of 4), no
  process named `T.json` — not in any command line, open file or environment; when it
  spawned one (`bg spawned <id> (slash)`, 1 of 4) the command line held `--settings
  <tabs>/T.json`. `~/.claude/jobs/<id>/state.json` held the path in both runs grepped.
  `claude respawn <id>` was refused here ("Not restarted: this session runs through an
  LLM gateway…"), so whether it reads the path is not measured.
- **A running claude reads its `--settings` file and its `--append-system-prompt-file`
  once, at start.** Same day, binary and lab: changing both files' content, or deleting
  both, after the first turn changed nothing — every hook kept its first command
  (UserPromptSubmit, Stop, the SessionEnd and SessionStart of `/clear`, PreCompact and the
  compact SessionStart of `/compact`, the SessionEnd of `kill-session`), and every request
  after it, the compaction's summary requests too, held the first prompt file's word; the
  screen showed no error. One run each way. Only hooks and the prompt text were looked
  at: whether `env`, `permissions`, the status line and subagents also take the first
  read is not measured.
- **Fork subagents (`subagent_type: "fork"`) in a `-p` run: off on 2.1.301, gated since
  2.1.302.** `strings`, 2026-10-17, not run: 2.1.301 returns `"disabled"` for every
  non-interactive run; 2.1.302 does so only when `CLAUDE_CODE_FORK_SUBAGENT` is not set
  to true and the server flag `tengu_federated_ullman` is on (default off) — the
  changelog's "fork subagents … on by default in `claude -p`". Koloft's `-p` calls pass
  `--tools ''`, so no Agent tool exists there to fork.
- **A `/fork` copy looks the same from outside on 2.1.341.** 2026-12-10, darwin-arm64,
  beside 2.1.340, a scratch `HOME`, a stand-in Messages API, a python pty, one run each:
  `session waiting for a prompt · <8 characters>`, `kind: "bg"` in its registry file,
  SessionStart `source=fork`, the same `claude agents --json` fields, and
  `jobs/<id>/` holding `parent-transcript.jsonl`, `state.json` and `tmp`, beside a
  `jobs/pins.json` on both builds. `claude daemon stop --any` ended the copy with no
  SessionEnd on both. The changelog's "background sessions sometimes repeating their first
  prompt or a tool call after a restart" was not probed (no daemon restart was made).
- **Since 2.1.352 ← refuses to move a session whose transcript cannot be written;
  2.1.351 moved it and lost it.** 2026-12-18, darwin-arm64, beside 2.1.351, a throwaway
  `HOME`, a stand-in Messages API, the TUI in a python pty, `--permission-mode default`, a
  logging hook on 18 events, one run per case per build. With `~/.claude/projects` made
  read-only before the start, one turn, then ←: 2.1.351 drew the agents view ("Your
  session moved to the background", the conversation listed under Needs input), wrote no
  transcript anywhere, and the tab's hooks got a `SessionEnd` `reason: "other"` under an
  id that had no `SessionStart`, then a spare's `SessionStart` `startup` carrying
  `agent_type`; 2.1.352 stayed in the conversation, printed "∷ Can't move to the
  background. This session isn't fully saved to disk. Run /export to keep a copy." above
  the footer line "⚠ Transcript writes are failing (permission denied — EACCES)", and
  fired no hook. `/background` after one turn in the same setup: 2.1.351 printed
  "backgrounded · <id>" with the `claude attach`/`logs`/`stop` lines and exited, the copy
  ending at once (`SessionEnd` `reason: "other"`, no transcript, no daemon left); 2.1.352
  printed the same refusal under the command and stayed. The exit dialog was not reached:
  Ctrl+C twice at idle after one turn just exited on 2.1.352. With the folder writable both builds did the same: ← after one turn gave
  `SessionStart` `fork` under a new id whose transcript held the copied turn, and a
  spare's `startup` with `agent_type`; ← before any turn moved an empty session;
  `/background` before any turn printed "Nothing to background yet. Send a message first."
  and stayed. `CLAUDE_CODE_CHILD_SESSION=1` did not stop transcript writes in this setup.
  `claude daemon stop --any` ended the background sessions after each run. A Koloft tab
  writes its transcript into the person's own config folder, so only a tab whose folder
  cannot be written meets the new refusal (inferred, not checked); Koloft never sends ←
  or `/background` itself.
- **2.1.355's `claude logs`, `stop`, `respawn` and `rm` take a full session id; 2.1.353
  took only the 8-character id.** 2026-12-22, darwin-arm64, a throwaway `HOME`, a stand-in
  Messages API, `claude --bg <prompt>`, one run each: with the full id 2.1.353 answered "No
  session matching '<id>'" and exit 1 to all four; 2.1.355 did each one with exit 0. The
  short id worked for `logs` and `stop` on both, and `claude agents --json --all` gave the
  same fields. `claude attach` was not run. Koloft calls none of them (`grep`).
- **Of the subcommands `claude --help` lists, only `attach` and `agents` without `--json` open
  a full-screen interface; `auto-mode critique` calls the model.** 2026-12-30, CC 2.1.358
  linux-arm64, the e2e SSH lab image (Docker, `--network none`, user `node`), a throwaway
  `HOME` with an `apiKeyHelper` key, a stand-in Messages API at `api.anthropic.com` inside the
  container, a python pty, 4 to 20 s each, one run each unless said. `claude` alone sent `?2004h`
  and OSC 7501, `attach` and `agents` those two and `?1049h`. Not probed: `auth`, `doctor`,
  `install`, `mcp` and `setup-token`.
  - None of the three marks and no `/v1/messages` call: `accept-program` (exit 0, "Nothing to
    accept."), `auto-mode` alone, `auto-mode config` and `defaults`, `auto-mode reset` (asks
    `[y/N]`), `gateway` (exit 1 without a usable `--config`; a running gateway was not probed),
    `logs`, `stop`, `kill`, `rm`, `purge <path>`, `plugins`, `plugins list`, `upgrade` (no
    network) and `import` ("not yet available in this build"). `logs`, `stop`, `kill`, `rm` and
    `respawn` with no id print their usage and exit 1.
  - `purge` with no path, with `-i`, `-y` or `--dry-run` too, asks which project in a short list
    drawn in place: `?2004h` and OSC 7501, no `?1049h`, no model call.
  - `auto-mode critique` called the model once, on `ANTHROPIC_API_KEY` or
    `CLAUDE_CODE_OAUTH_TOKEN` when one was set, on the helper's key when not.
  - `ultrareview` with an API key: "It needs a claude.ai sign-in", exit 1. With a made-up
    `CLAUDE_CODE_OAUTH_TOKEN` and no key it got past that and stopped at "Couldn't load feature
    settings". A review that runs was not probed. The binary also holds "This sign-in lacks the
    access it needs. Unset CLAUDE_CODE_OAUTH_TOKEN if it's set" (`grep`), and such a token
    has `user:inference` only (§7).
  - `plugins details <name>` of a plugin with one skill made two calls under `/v1/messages`, on
    the key in use as `critique` does; with no sign-in it made none and printed the same
    numbers. `plugins init`, `validate`, `enable`, `disable`, `update`, `prune` and
    `marketplace list` made none.
  - `respawn <id>` and `respawn --all` print "restarted <id>" and exit 0 with no model call, 5
    runs; a turn cut off by it was not sent again in the next 6 s. Afterwards a prompt typed in
    the job ran on the key of the running background service, not on the key `respawn` was
    given; with no service running, `respawn` started one, and the prompt ran on `respawn`'s key.
  - The service keeps the environment of whoever started it, `KOLOFT_UTIL` too. `respawn` and
    `agents`, each run with `KOLOFT_UTIL=1 KOLOFT_TAB_ID=workbench` and no service running,
    started one that held both, and so did the processes of a job then started by a `claude
    --bg` with only `KOLOFT_TAB_ID=tab-2` (`/proc/<pid>/environ`, one run each). `logs` and
    `stop` started none.
  - `--dangerously-skip-permissions` before `logs`, `stop`, `rm`, `respawn`, `ultrareview` or
    `auto-mode critique` changed nothing.
  - 2.1.293 and 2.1.352, the same way without a job: the same, except that 2.1.293 has no
    `accept-program` (new in 2.1.337, §31), takes the word as a prompt and opens a session.
- **`claude --resume <id>` of a running background session becomes the attach only without
  options; with the options Koloft passes it is refused.** 2026-12-24, CC 2.1.358
  linux-arm64, the e2e SSH lab image (Docker, `--network none`, user `node`), tmux 3.3a, a
  stand-in Messages API, an `apiKeyHelper` key; a `/fork` copy waiting for its first
  prompt, one run each:
  - No option, or only `--name <text>`: the process turns into `claude attach <jobId>`, as
    on 2.1.311 above. With `--settings <file>`, `--plugin-dir <dir>`,
    `--append-system-prompt-file <file>`, `--permission-mode default` or `--model opus
    --effort high`, each alone, it printed `That session is running in the background
    (<jobId>). Run `claude attach <jobId>` to open it, or `claude stop <jobId>` first to
    resume it here. Add --fork-session to branch off a copy instead.` and exited 1. With
    `--dangerously-skip-permissions`, alone or beside the others, it asked its Bypass
    Permissions question first and refused the same way after "Yes, I accept"; while that
    question was open a second registry entry (`kind: "interactive"`) held the id. In no
    case did two processes run the conversation. So a Koloft tab, which always passes
    `--settings` to a resume, opens a running copy with `claude attach <jobId>`.
  - `claude attach <jobId>` and `claude --settings <file> attach <jobId>` both joined it, and
    a prompt typed there ran in the copy (UserPromptSubmit and Stop under the copy's id).
    Ctrl+C twice, or `/exit`, in the attached view led to the agents view, not out of the
    process; killing its tmux session left the copy running. After `claude stop <jobId>`
    the registry entry was gone and a plain `--resume` ran it as an ordinary
    `interactive` session.
- **What says what a background session is doing, on 2.1.358.** Same day, binary and lab,
  `--permission-mode default`, a logging hook, one run each:
  - `/fork <prompt>` whose first tool call needed a yes: registry `status: "waiting"`,
    `waitingFor: "permission prompt"`, `name: "⑂ <prompt>"`; `jobs/<jobId>/state.json`
    `tempo: "blocked"`, `needs: "approve Bash: <command>"`, `forkParentSessionId` the
    window's id. A bare `/fork` read `status: "idle"` and `needs: "send a prompt to
    start"`. The copy's hooks fired in the window's settings: SessionStart `fork`,
    UserPromptSubmit, PermissionRequest, Notification. Killing the window's tmux session
    left the copy waiting on its question.
  - `/background` and ← each made a `kind: "bg"` entry too, but their `state.json` has no
    `forkParentSessionId`. After ← the old transcript ended with `continued-in` naming the
    new id, and the agents view the window shows held a second `bg` entry of its own
    (SessionStart `startup`, its id as its `name`); the last record after `/background` was
    `cost-state`, naming no successor.
  - `claude agents --json` took 50 ms with no TTY and left out no running session.
- **The same files on a Mac, and whose environment a copy gets.** 2026-12-24, CC 2.1.358
  darwin-arm64, a throwaway `HOME`, a stand-in Messages API, an `apiKeyHelper` key, python
  ptys, one run: window A started with `KOLOFT_TAB_ID=tab-A` made the first copy (a bare
  `/fork`), then window B with `KOLOFT_TAB_ID=tab-B` made three more.
  - `forkParentSessionId` named the right window in all four. A bare `/fork` read as on Linux,
    its `name` the window's first prompt. While its model call was held 5 s a copy read
    `status: "busy"`, `tempo: "active"`; after its turn `idle` and `idle`; with an
    AskUserQuestion open `status: "waiting"`, `waitingFor: "input needed"`, `needs: "answer:
    Which colour? (Red · Blue)"`; before a Bash call `needs: "approve Bash: <command>"`.
  - The hooks of all four, B's three too, ran with `KOLOFT_TAB_ID=tab-A`, and so did the Bash
    command of the one asked to print its environment: a copy's environment is that of the
    window whose `/fork` started the background service, not of the window it was made in.
    The hooks here were in `~/.claude/settings.json`; that B's copies run the hooks of B's own
    `--settings` file was not looked at with two windows.
  - `claude stop <jobId>` with a `claude attach <jobId>` open in another pty ended both: the
    attached process printed "Session <jobId> has exited." and was gone within 4 s;
    `state.json` stayed, with `state: "stopped"`, and the registry file went.
- **`CLAUDE_JOB_DIR` tells a copy's hooks from the window's; what else a copy does.**
  2026-12-28, CC 2.1.358 linux-arm64, the e2e SSH lab image (Docker, `--network none`), a
  stand-in Messages API, an `apiKeyHelper` key, one run each:
  - A copy's hooks, SessionStart `fork` first, ran with
    `CLAUDE_JOB_DIR=~/.claude/jobs/<jobId>`, and `state.json` there held
    `forkParentSessionId` already. The hooks of the window, of a `/branch` and of a stopped
    copy resumed with `--resume` had no such variable. With Koloft's own hook script on both,
    a copy that ran a prompt and asked for a yes changed no file of the window's tab, and the
    window's next question was handed out as before.
  - A copy's Bash command had `CLAUDE_JOB_DIR` too and its own id in `CLAUDE_CODE_SESSION_ID`,
    but the window's own variables (`KOLOFT_TAB_ID`) unchanged; the window's Bash command had
    no `CLAUDE_JOB_DIR`. Seen again with macOS Claude Code in a Koloft tab, and over SSH.
  - `/clear` in an attached copy kept the `jobId` and `forkParentSessionId`, gave the registry
    entry a new `sessionId` and fired SessionEnd, then SessionStart `clear`, through the
    window's hook command.
  - A plan waiting for a yes: registry `status: "waiting"`, `needs: "approve plan"`.
  - The copy's title and its tool calls are in its own transcript, so both are there after a
    stop. The title is `<the window's title> ⑂ <prompt>`, `⑂ <prompt>` when the window has
    none, and `<the window's title> ⑂` after a bare `/fork`. A window named with `--name`
    counts as titled, and the copy does not get the flag. A bare `/fork` had a transcript
    within 4 s.
  - `claude attach <jobId>` of a stopped copy started it again ("Waking session…"). `claude
    stop <jobId>` a second time exited 0. Neither needed a sign-in.
  - `/branch` stays in the window's process: SessionEnd `resume` for the old id, SessionStart
    `fork` with the new id and a `session_title` ending in "(Branch)"; the registry entry stays
    `interactive` with the new `sessionId`.
  - Seen again the same day with the real API, in Koloft tabs on macOS (darwin-arm64) and over
    SSH: the hooks of `/branch` had no `CLAUDE_JOB_DIR` (5 and 4 runs), the SessionStart `fork` of a
    `/fork` copy had it, with `forkParentSessionId` in `state.json` (1 run on each). The
    SessionStart `fork` that `/background` brings had `CLAUDE_JOB_DIR` too, but no
    `forkParentSessionId`; on the Mac its `KOLOFT_TAB_ID` was another tab's (1 run on each).
    So `CLAUDE_JOB_DIR` alone tells `/branch` from both.
  - The new transcript was there, with the copied history, when the SessionStart of `/branch`
    ran. The copied records carry `forkedFrom: {sessionId, messageUuid}`, and a `custom-title`
    record holds the "(Branch)" title. The old transcript stays as it was.
  - `/branch` typed in an attached copy keeps the `jobId`, gives the registry entry the new
    `sessionId` and fires the same two hooks, with `CLAUDE_JOB_DIR` (1 run on each).
  - A copy runs the window's status line command too, with the same words, before anybody
    attached to it as well, with `CLAUDE_JOB_DIR` set and its own `session_id` on stdin.
  - Every prompt moved the copy's `promptedAt` in the registry, and every change of its status
    moved `statusUpdatedAt`; a second reading of the same idle copy had both unchanged.
  - In a window with `--permission-mode bypassPermissions` the flag is in the copy's
    `respawnFlags`, and the copy skips the checks too, but only where the person's own Claude
    Code settings say yes. With `skipDangerousModePermissionPrompt: true` in the window's
    `--settings` file alone, the copy asked, under "Bypass permissions was requested at launch
    and ignored · if that was you, ~/.claude/settings.json needs …". The mode it really runs
    in is `permissionMode` on the prompts in its transcript.
  - `claude attach` from another folder joined a copy whose own folder was deleted, and it
    answered the next prompt.
  - Not looked at: that a restart of the computer ends every copy.
- **`/fork` is refused in a window started with `--append-system-prompt-file`.** Same day,
  binary and image, one run per flag, `--settings <file>` on all: that flag alone brought
  "Can't fork: this session was started with launch flags (safe or bare mode, a custom system
  prompt, a tool allowlist, or restricted settings) that the copy wouldn't inherit …" and no
  copy. `--append-system-prompt <text>`, `--plugin-dir <dir>`, `permissions.allow` in the
  settings file and `--dangerously-skip-permissions`, each alone, forked. The copy is started
  with the inline text again (`respawnFlags` in its `state.json`); of two
  `--append-system-prompt` only the last was there. So Koloft passes its own prompt and the
  owner's text as one inline text. Not measured: since which version it refuses.
- **After ← two more processes run the tab's hooks: the moved conversation (`fork`) and a
  spare (`startup`); the new transcript holds no conversation until the next prompt.**
  2026-12-28, CC 2.1.358: linux-arm64 in the e2e SSH lab image (Docker, `--network none`, a
  stand-in Messages API), and again in Koloft with a signed-in account, a tab on a Mac and
  one over SSH; one or two runs each.
  - Both processes have `CLAUDE_JOB_DIR` and no tmux variable; the window's own hooks have
    no `CLAUDE_JOB_DIR`. The two starts come in either order. The moved conversation's
    `state.json` holds `movedFromSessionId: <old id>`. The spare's start carries
    `agent_type: "claude"`, its registry entry `spare: true`, its job folder no `state.json`.
  - The spare writes no transcript until it gets a task. A new task typed in the agents
    view runs in it, under its id, and the next spare fires another `startup`.
  - The new transcript held only `ai-title` and `agent-name` records, or was not there at all
    when the title came from `--name`. The next prompt, or `/effort low`, wrote the whole
    copied conversation into it. In 70 s back in the conversation with nothing typed, no hook
    fired.
  - `--resume <old id>` brought the whole conversation back, the background process running or
    stopped. `--resume <new id>` before a prompt was refused while that process ran ("That
    session is running in the background…") and said "No conversation found with session ID"
    after `claude stop`.
  - When the window's claude ends, `last-prompt`, `api-request-route` and `cost-state`
    records follow `continued-in`, so it is not always the old file's last record. A second ←
    from the resumed old id appends a second `continued-in`.
  - In nine sessions of one or two turns the first `ai-title` record began 161,633 to 274,823
    bytes into the transcript, in five of them too late for the 256 KB head scan; a 70 KB
    `api-request-shape` and a 99 KB attachment came before it. It is written again near the
    end.
- **A task typed in the list ← opens is a background session of its own, and its job file names
  the settings file of the window it was typed in.** 2026-12-28, CC 2.1.358 linux-arm64 in the e2e
  SSH lab image (Docker, `--network none`), a stand-in Messages API, an `apiKeyHelper` key; two or
  three windows in one folder, each with a `--settings` file of its own.
  - 18 of 18 tasks typed in a window with a `--settings` file had that file after `--settings`
    in the `respawnFlags` of `jobs/<jobId>/state.json`: also in a burst that went from window to
    window, after another window had closed, after Esc and `/clear`, and in a list opened before
    the first turn. Their hooks were that file's. Their environment was not the window's: every
    background process had the `KOLOFT_TAB_ID` of the window that started the service. No field
    holds the id of the conversation. The window's own registry entry names the job its
    conversation moved to, in `parkedJobId`.
  - In `state.json`, `originCwd` was on every task, and on nothing else until a moved conversation
    enters a worktree (below). `template` names what the task runs: `"claude"`; the agent's name for
    one that begins with `@helperx` or `helperx`; `"exec"`, with empty `respawnFlags`, for a `!`
    command (2026-12-31, 1 run each on 2.1.293 and 2.1.358). It was `"bg"`, with no `originCwd`, on a
    conversation moved with ← or `/background`, on a `/fork` copy and on `claude --bg <prompt>`.
    A moved conversation had neither after it entered a worktree. All but the last hold
    `interactiveLineage: true`. `movedFromSessionId` was not there when the list was opened
    before any turn, nor after the first prompt or a `/clear` in the moved conversation, so its
    absence proves nothing. 2.1.293 writes the same `originCwd`, `template`, `interactiveLineage`
    and `respawnFlags`, and no `movedFromSessionId` (1 run).
  - `claude --bg` in a plain terminal had empty `respawnFlags`; a task typed in a plain
    `claude agents` had only `--agent claude`. A window that ran `claude attach <jobId>` opens the
    list with ← too; its tasks had no `--settings`, but with `claude --settings <file> attach
    <jobId>` they had that file (1 run each).
  - A task takes over the waiting spare. Its `state.json`, with `originCwd`, is there 9 to 28 ms
    before the registry entry loses `spare: true` and goes from `idle` to `busy` (5 of 5 tasks,
    read every 4 ms). The entry's `name` is the `jobId` until the first answer, also while the task
    asks for a yes; `intent` in `state.json` holds the words typed from the start.
    `createdAt` there is the moment Enter was pressed, not when the spare began: 2 to 8 ms after
    it, 3 of 3 tasks each on 2.1.358 and 2.1.293.
  - The file is there when the task's first hook (UserPromptSubmit) runs. The task's states read
    as those of a copy: `status` `busy`, then `idle`; `waiting` with `needs` `approve Bash:
    <command>` or `answer: <question>`. Its `name` is 8 characters of its id until its first
    answer. After `claude stop <jobId>` the registry entry is gone and `state.json` stays, with
    `state: "stopped"`.
  - `claude attach <jobId>` joined a task that waited for a yes, and the key typed there answered
    it. `/clear` there kept the job. `claude stop <jobId>` exited 0 and ended both.
  - In a git repository Claude Code tells a task to call EnterWorktree before it changes a file.
    The registry `cwd` is then the worktree; `cwd` and `originCwd` in `state.json` stay.
- **← and then `/clear`: the hooks tell neither the move nor the tmux name, and a command started
  before ← stays with the window's claude.** 2026-12-30, CC 2.1.358, a stand-in Messages API, a
  throwaway Koloft: darwin-arm64 on a Mac and linux-arm64 over SSH in Docker. One command with
  `run_in_background`, ←, Enter, one turn, `/clear`.
  - The tab's hook log held no start line for the moved conversation. The start line of `/clear` named a third id. Only `continued-in`, the last record of
    the first transcript while the window's claude ran, joined the first id to the second.
  - Over SSH the hook lines of the moved conversation and of its `/clear` had an empty tmux name, as
    a background process has no `TMUX`: the hook cannot rename the tmux session.
  - The Stop hook of the moved conversation went on listing the command. The command's shell stayed a
    child of the window's claude (4 of 4 on the Mac). Ending that claude left the command running with
    no parent (2 of 2).
  - `state.json` of the moved conversation, over SSH: `template: "bg"`, the tab's settings file in
    `respawnFlags`, no `forkParentSessionId`; after `/clear` `resumeSessionId` held the new id and
    `sessionId` the one before (1 of 1). A conversation that had entered a worktree **before** ← also
    had `originCwd`, with `template: "bg"` (1 of 1), so `originCwd` alone does not tell a typed task.
    2026-12-31, 2.1.293 and 2.1.358 linux-arm64 in Docker (`--network none`): the same (5 of 5), and it
    stayed so after `/clear`. `template` tells them apart (a task for an agent itself named
    `bg` was not tried).
  - With no turn after ←, the command stopped in `/tasks` and then `/clear`, the moved conversation
    had no transcript, and no record of the stop was found on disk (1 run on the Mac).
- **What waking a stopped background session needs, seen in Koloft on a Mac.** 2026-12-29, CC
  2.1.358 darwin-arm64, a throwaway `HOME`, a signed-in test account, tabs that skip permission
  checks; one `/fork` copy, one task typed in the list, one conversation moved with ←.
  - With the file after `--settings` in `respawnFlags` gone, the copy (`claude attach <jobId>`) and
    the task (Enter in the list) both ended: `bg settled <jobId> (crashed): exit 1 before init …
    Settings file not found: <file>`; the list said "That session exited · enter to resume it".
    With the file there all three woke, ran a Bash command, and their hooks wrote their files.
  - `respawnFlags` names one of the tab's two settings files, and the `--plugin-dir` folders.
  - Without `skipDangerousModePermissionPrompt` in `~/.claude/settings.json` waking the copy was
    refused: "--bg with bypassPermissions requires accepting the disclaimer first".
  - A moved conversation stopped before a prompt was typed in it does not wake: "This session has no
    saved transcript". One open in a tab does not either: "this session is running in another
    terminal".
  - `claude rm <jobId>` removed `jobs/<jobId>/`.
  - `state.json` is replaced in one step: `state.json.tmp.<8 characters>` came and went beside it and
    each write gave it a new file number. 36,222 reads in 48 s, over the start of a `/fork` copy,
    found none cut off (2 writes seen).
- **Which of a closed tab's settings files its stopped background sessions need on a machine over
  SSH, and where Claude Code keeps the jobs.** 2026-12-31, CC 2.1.358 linux-arm64 in the e2e SSH lab
  (Docker, Debian 12, tmux 3.3a), a real Koloft, a throwaway home, a signed-in test account.
  - Three closed tabs, one with a `/fork` copy, one moved with `/background` and one with neither,
    their files set to 8 days old, then one new tab: Koloft before the fix left all six settings
    files, two per tab, 6.5 KB together per tab. With the fix, on the same files with no `.sh`, the
    two that a `state.json` named stayed and four went.
  - From the file that stayed, the `/fork` copy and a task typed in the list, both stopped and
    their tabs gone, opened with Enter in the list of a later tab and ran a Bash command.
  - One folder in `jobs/` had no `state.json`, beside four that had one (seen once, while a spare
    waited; that it was the spare's is inferred, not checked).
  - With `CLAUDE_CONFIG_DIR` exported in `~/.bashrc`, Claude Code in a tab kept its sessions in that
    folder. A tab gets the value the running `tmux -L koloft` server started with, not that of the
    ssh command: with the export removed and the server still up, a new tab still used the folder.
    So each tab notes the folder it uses, in `~/.koloft/claude-config-folders`.

Evidence: on-machine diagnosis 2026-08-22 (CC 2.1.238) and CC source reading; the
background-move and background-job bullets and the `/fork` copy probe (2026-10-27, CC 2.1.311) as dated
above. Koloft dependents: the fork gate and session_id
extraction in `src/plugins/sessions/main/hooks.ts`'s injected script (marked `CC§5`);
`src/agents/claude/main/backgroundCopies.ts`, which lists the copies and says which settings
files the jobs still name and which tab a moved conversation came from, `backend.ts` beside it,
which follows `continued-in` to find the last task list after a restart, `backgroundJobs.ts`
beside it, which stops one, and `claudeHooks.ts`, whose script keeps a copy's hooks off the
window's tab and drops the `fork` and `startup` starts of a background process;
`claudeSessionStore.ts` beside them, which lists neither a transcript with no conversation nor
one that goes on in another; `src/main/remote/launch.ts`, which removes the log a dead tab left
of a moved conversation; `src/main/hookRouting.ts`, where
a tab follows `/branch` and `continued-in`, or leaves a start that never wrote a transcript; `src/agents/claude/main/claudeLaunch.ts`, where a tab on
another machine removes its owner text once read and leaves its settings file there;
`removeUnusedPromptFiles` in `src/main/agentPlugin.ts`, which keeps a prompt file for a
day after its last use; `tabFilesItsLaterProcessesRead` in
`src/agents/claude/agent.ts` and `src/agents/claude/shared/settingsFilesOfStoppedJobs.ts`, with
which the week-old sweep run when a tab is sent (`src/main/remote/launch.ts`) keeps the settings
files a job still names.

## §6 Settings precedence & the statusLine protocol

- **`--settings <file>` sits at the CLI-args tier and out-ranks user / project / local
  settings, merging per key** — source order `userSettings < projectSettings <
  localSettings < flagSettings` (verified in the installed 2.1.224 binary, confirmed by
  the CLI reference, 2026-08-07). The one tier above it: **managed (enterprise)
  settings out-rank `--settings`**.
- **Hooks from `--settings` are ADDED to the user's own hooks for the same event**, not
  swapped in: "merging per key" above does not say that hook arrays are joined. The
  user's own hooks (for example a Stop hook that writes `<id>.title`) keep running next
  to the `--settings` ones. Checked 2026-12-19 on CC 2.1.352 and 2.1.353 (darwin-arm64,
  the TUI, a stand-in API, one run each, the control row of the `disableAllHooks` table
  below): a `UserPromptSubmit` and a `Stop` hook in `~/.claude/settings.json` fired, and so
  did Koloft's hooks for the same events from the `--settings` file.
- **The `statusLine.command` string is shell-interpreted by CC** (paths need quoting),
  and **CC ≥2.1.153 exports `COLUMNS` before running it**. CC pipes its status JSON to
  the command's stdin and **treats stdout-pipe EOF as "render done"** — any orphaned
  process holding the pipe's write end delays the visible render for its full lifetime
  (measured: 10.06 s → 0.83 s cold / 0.18 s warm once no orphan held the pipe).
- **Since 2.1.326 the statusLine command runs again after a terminal resize, with the new
  `COLUMNS`.** 2026-11-18, a Mac pty resized 120 → 90 → 140: 2.1.325 ran the command once
  (`COLUMNS=120`) and not after either resize; 2.1.327 ran it again each time, with
  `COLUMNS=90`, then `140`. One run each; 2.1.326 was not run, and that it starts there
  is read from its release notes ("Fixed a custom status line keeping its old width …
  after a terminal resize").
- **The statusLine command runs in the session's folder, and in `$HOME` once that folder
  is gone.** 2026-11-22, CC 2.1.330 on macOS arm64 and on Linux arm64 (the npm
  `claude-code-linux-arm64` build in the e2e sshd image, Docker `--network none`), a
  python pty, a fake Messages API, a scratch `HOME`, a status script logging `pwd -P` and
  its stdin: the startup run sat in the session folder; after the folder was removed and
  a prompt sent, CC still ran the script, now in `$HOME`, and the JSON's `cwd` and
  `workspace.current_dir` / `project_dir` still named the removed folder. One run each.
- statusLine (like hooks) only runs after the workspace trust dialog is accepted, and
  `disableAllHooks: true` turns off both statusLine and hooks.
  - **That includes the hooks and the statusLine in a `--settings` file, and since
    2.1.353 a project's `.claude/settings.json` can no longer turn them back on.**
    2026-12-19, CC 2.1.353 beside 2.1.352, darwin-arm64, the TUI in a python pty, a
    throwaway `HOME`, a stand-in Messages API, a trusted project folder, a `--settings`
    file made by Koloft's own `hookSettings()` with a logging hook beside it and a
    `statusLine` command that logs each run, a `UserPromptSubmit` and a `Stop` hook in the
    user settings; one session per row (start, one turn, `/exit`), one run each, two for
    the third row. In every row the session lived: the reply showed and the stand-in got
    two requests.

    | `disableAllHooks` set in | 2.1.352 | 2.1.353 |
    | --- | --- | --- |
    | nowhere | all hooks fire, statusLine runs | the same |
    | user settings `true` | no hook, no statusLine | the same |
    | user `true`, project `.claude/settings.json` `false` | all hooks fire, statusLine runs | no hook, no statusLine |
    | user `true`, `.claude/settings.local.json` `false` | all hooks fire, statusLine runs | the same |
    | user `true`, the `--settings` file `false` | all hooks fire, statusLine runs | the same |
    | project `.claude/settings.json` `true` only | no hook, no statusLine | the same |

    "All hooks" is Koloft's (its status log got `start`, `prompt`, `stop`), the logging
    hook and the user's two. The changelog: "Changed `disableAllHooks`, … in user settings
    to win over a project's `.claude/settings.json`, but not over `settings.local.json`".
    `disableSkillShellExecution` and `skipWebFetchPreflight` were not run.
  - **A `false` in the `--settings` file wins over a `true` in the user, project and local
    settings, and loses only to managed settings.** 2026-12-26, CC 2.1.358, linux-arm64
    (the e2e sshd image, Docker `--network none`), the TUI in tmux, a throwaway `HOME`, a
    stand-in Messages API, a trusted project folder, a logging hook in each of the four
    files and a logging `statusLine` in the `--settings` file; one session per row (start,
    one turn), one run each. In every row the reply showed.

    | `disableAllHooks: true` in | no value in `--settings` | `false` in `--settings` |
    | --- | --- | --- |
    | nowhere | all hooks fire, statusLine runs | not run |
    | user settings | no hook, no statusLine | all hooks fire, statusLine runs |
    | project `.claude/settings.json` | no hook, no statusLine | all hooks fire, statusLine runs |
    | `.claude/settings.local.json` | no hook, no statusLine | all hooks fire, statusLine runs |
    | all three | not run | all hooks fire, statusLine runs |
    | managed (`/etc/claude-code/managed-settings.json`) | no hook, no statusLine | no hook, no statusLine |

    "All hooks" is those of all four files, so the person's own hooks and the repo's come
    back on too. `hookSettings` writes the `false`, as a tab binds through its hooks alone:
    the same day, with the user's `true` and the settings and hook script Koloft writes, a
    tab's status log got `start`, `prompt` and `stop` and its `<tab>.json` named the
    session, for the settings of this Mac and of a machine alike; without the `false` both
    stayed empty. One run each.
- CC also supports `subagentStatusLine` (the key is in the 2.1.281 binary, `strings`,
  2026-09-24).
- **An `env` entry in `--settings` beats the same entry in `~/.claude/settings.json`, and
  an empty string turns agent teams off.** 2026-10-11, CC 2.1.296, two interactive
  sessions in a pty, model haiku, with the user settings holding
  `"env": {"CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS": "true"}`; each was asked to call the
  Agent tool once with a `name`. Without a `--settings` file the Agent ack read
  `status: "teammate_spawned"`; with `--settings '{"env":
  {"CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS": ""}}'` it read `status: "async_launched"`,
  `isAsync: true` — an ordinary background subagent. The binary's teams gate is a
  plain truthiness test (`if(!a.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS&&!t())return!1`, read
  with `strings`; the same test in 2.1.309, minified names aside, 2026-10-23), so `"0"`
  would leave teams on; only `""` was run.
- **A company's managed settings turn agent teams back on over that empty string, and a
  teammate in a pane of its own then runs the tab's hooks under its own session id.**
  2026-12-29, CC 2.1.358 and 2.1.293, linux-arm64 in Docker with no network, a throwaway
  `HOME`, a stand-in Messages API whose model called the Agent tool with a `name`, the
  settings and hook script Koloft writes for a tab, logging hooks beside them, one run per
  case and version unless it says more. Managed settings were
  `/etc/claude-code/managed-settings.json` with
  `"env": {"CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS": "1"}`.
  - The same `env` in the user's own settings: `async_launched`, an ordinary subagent
    (2.1.358 only). In managed settings: `teammate_spawned`. `claude --agent-teams` is
    refused ("unknown option", 2.1.358).
  - With no `teammateMode` set (2.1.358) the teammate runs inside the same `claude`. Its
    `PermissionRequest` has the session's own `session_id`, an `agent_id`
    (`amate1-<16 hex>`) and the teammate's name as `agent_type`; one `permission_prompt`
    Notification follows about 6 s later, also with the session's id and with no `agent_id`.
  - With `teammateMode` `tmux`, inside tmux or not, or `auto` inside tmux, the teammate is a
    second `claude` started with `--agent-id`, `--parent-session-id` and the same
    `--settings` file (`auto` and outside tmux: 2.1.358 only). It fires `SessionStart`
    `source=startup` with a new `session_id`, `PreToolUse`, `PostToolUse`, `Stop` and
    `TeammateIdle`, but no `PermissionRequest` in either `claude`. The box is drawn in the
    first one ("from the mate1 agent"), which fires two Notifications with its own id:
    `{"message":"mate1 needs permission for Bash","notification_type":
    "worker_permission_prompt"}` about 1 s after the call and `permission_prompt` 6 s later
    (2.1.358). On 2.1.293 the pane's `claude` ran in auto mode and asked nothing.
  - So that `startup` moved the Koloft tab to the teammate's conversation, and both
    Notifications were then dropped as another session's.
  - `"teammateMode": "in-process"` in the `--settings` file beats `tmux` in the user's
    `settings.json` and in `~/.claude.json`, on both versions, and every hook then has the
    session's own id. `hookSettings` writes it. The 2.1.358 binary says the key is ignored
    in managed settings (read, not run).
  - A teammate that asks while the session's own turn goes on (2.1.358 and 2.1.293, inside the
    same `claude`): `PermissionRequest`, the Notification 6 s later, then the session's
    `Stop` with the box still open, listing the teammate as `t…:teammate`, an id that is not
    its `agent_id`. No other Notification came in the 9 s watched. Where no box is reported on
    7501, `heard` in `claudeAsks.ts` ends the ask at that `Stop`, as no listed id is its own.
  - Not run: macOS, a `claude` in iTerm2 panes, and a Koloft tab in the real app.
- **The status JSON carries `effort: { level }`** (the session's thinking effort:
  low / medium / high / xhigh / max; Ultracode reports as xhigh). Read from the
  status-object builder in the installed 2.1.263 binary via `strings`, 2026-09-06.
- **The status JSON also carries `rate_limits` and `prompt_cache`** (read from the
  statusLine JSON doc block in the 2.1.276 binary with `strings`, 2026-09-18):
  `rate_limits: { five_hour | seven_day | spend_limit: { used_percentage, resets_at } }`
  and `prompt_cache: { warm, caching_observed, ttl: '5m' | '1h', expires_at, requests,
  misses, expected_rebuilds, hit_ratio, cache_write_tokens, miss_recache_tokens,
  last_miss_at, last_miss_cause: { causes: [] } }`.
  - **Seen live on 2.1.306 (2026-10-21) and 2.1.336 (2026-12-04)**: an interactive
    haiku session on a subscription account through Koloft's shim, a scratch
    `CLAUDE_CONFIG_DIR`, a `statusLine` command appending its stdin to a file, two
    one-line turns. Before the first reply `prompt_cache` is `null` (and so is
    `rate_limits`, until the account's limits are read); after it, `{warm: true,
    caching_observed: true, ttl: "1h", expires_at: <unix seconds, an hour after the
    reply>, requests, misses, expected_rebuilds, hit_ratio, cache_write_tokens,
    miss_recache_tokens, last_miss_at, last_miss_cause: null, miss_causes: {},
    recache_tokens_if_cold}`, in that key order on both versions, so `expires_at` comes
    before any nested object (the status line's cache segment finds `expires_at` only
    there). The TTL on that account was **1h**, not 5m. 2.1.336's `rate_limits` held
    only `seven_day`.
  - **An idle session runs the statusLine command again once, right as the cache
    expires, and not before.** 2026-12-04, CC 2.1.336, the same probe with one turn,
    then 65 minutes idle, the command stamping `date +%s`: runs at the reply (+0 s,
    `expires_at` = reply + 3599 s), then none until `expires_at` + 1 s, when
    `prompt_cache` came with `warm: false` and the same `expires_at`. The binary takes
    the earliest of `rate_limits.*.resets_at` and, while `warm`, `prompt_cache.expires_at`
    for that run (read with `strings`). A timed re-run is the `statusLine.refreshInterval`
    setting ("Re-run the status line command every N seconds in addition to event-driven
    updates"); Koloft does not set it.
- **The status JSON is built the same way in 2.1.323 as in 2.1.322**, apart from
  minified names (`cost`, `context_window`, `exceeds_200k_tokens`, `effort`,
  `rate_limits`, `worktree` and the rest), and the `subagentStatusLine` key is still in
  the settings schema, described as "Deprecated: no longer has any effect" (the
  changelog: "Removed the `subagentStatusLine` setting"). (`strings`, 2026-11-13.)
  2.1.325's builder is the same as 2.1.323's apart from the version stamp (`strings`,
  darwin-arm64, 2026-11-14; not run).
- **Since 2.1.336 `context_window.used_percentage` and `remaining_percentage` count
  against the auto-compact window, not `context_window_size`.** Measured 2026-12-04 on
  2.1.336 beside 2.1.335 (darwin-arm64, python pty, scratch `HOME`, a stand-in Messages
  API whose replies reported `input_tokens: 100000`, `--model haiku` = `claude-haiku-5-5`,
  one turn, one run each): both sent `context_window_size: 1000000` and
  `total_input_tokens: 100000`; 2.1.335 sent `used_percentage: 10`,
  `remaining_percentage: 90`, 2.1.336 `25` and `75`, as `/context` showed on both
  (`100k/400k tokens (25%)`, `Auto-compact window: auto (400k tokens)`). The changelog:
  "for the full window, use `total_input_tokens / context_window_size`". The
  `context-percentage` widget of ccstatusline 2.2.34, which Koloft's built-in status line
  runs, prints `used_percentage` as given, so it rendered the two as `10.0%` and
  `25.0%`: on 2.1.336 the status line says how near the next auto-compaction is, as
  `/context` does (issue #2932). Other models and Linux not run.
- **Since 2.1.341 a top-level `"defaultMode": "default"` in user settings starts the
  session in manual mode.** 2026-12-10, darwin-arm64, beside 2.1.340, a scratch `HOME`, a
  stand-in Messages API, a TUI turn that runs `mv`, 2 runs each: with nothing set both
  builds start in auto mode; with `"defaultMode": "default"` at the top of
  `~/.claude/settings.json`, 2.1.340 still started in auto mode ("Auto mode can't check…")
  and 2.1.341 in manual mode (the `1. Yes … 4. No` box, `PermissionRequest` fired); under
  `permissions.defaultMode` both builds start in manual mode. Koloft writes neither key,
  and a tab launched with the `default` permission passes no permission flag
  (`claudeArgs.ts` adds one only for `acceptEdits` and `bypass`), so on 2.1.341 such a
  tab follows a top-level key the person set (read from the code, not run in a tab).
  Managed settings and `-p` were not run.

Evidence: binary reading, the CLI reference and two local experiments, 2026-08-07, CC
2.1.224; render latency measured in live testing (date and CC version not recorded).
Koloft dependents: `src/main/statusline.ts` (its wrapper script is marked `CC§6`; the
ccstatusline side is platform ledger §36), `writeTabHookSettings` in
`src/plugins/sessions/main/hooks.ts`, `test/e2e/statusline.spec.ts`.

## §7 Anthropic API: usage headers, auth env, model fallback

- **Probe contract**: a `max_tokens: 1` POST to `/v1/messages` returns
  `anthropic-ratelimit-unified-*` response headers carrying the server's exact
  per-bucket usage: `anthropic-ratelimit-unified-<bucket>-utilization`, `-status` and
  `-reset` for the buckets `5h`, `7d` and `7d_oi` (fable), plus a bucket-less
  `anthropic-ratelimit-unified-overage-status` — all from the same header group, no
  extra request. **The Claude Code system prompt is REQUIRED for an OAuth token to be
  accepted at all**; its text is `You are Claude Code, Anthropic's official CLI for
  Claude.` (present in the 2.1.281 binary, `strings`, 2026-09-24). Only per-bucket
  status is trustworthy: the top-level
  unified-status follows the 7d_oi bucket under a fable probe and would misreport a
  fable-full account as fully unavailable.
- **Header edge behavior** (real curl runs, 2026-08-17): non-2xx responses
  carry NO unified headers ⇒ parse headers before looking at the status code;
  zero-utilization buckets still return status headers (the group is atomic — no
  "utilization present, status missing"); **utilization can exceed 1** (overage);
  no header field reveals plan/quota size — only percentages, so any cross-account
  aggregation can only weight accounts equally. Other headers seen live:
  `overage-disabled-reason`, `representative-claim`, and
  `fallback-percentage` (logged 2026-08-17, seen again 2026-10-31 — the CC 2.1.263
  binary knows only `anthropic-ratelimit-unified-fallback`). The same binary also names header families this ledger has never seen
  live (`grace-*`, `slow-*`, `overage-period-*`, `upgrade-paths`; strings read
  2026-09-06) — recorded here as a pointer, not as a contract. The 2.1.276 binary also
  reads plan usage from `/api/oauth/usage` (fields seen in `strings`, 2026-09-18:
  `five_hour`, `seven_day`, `seven_day_opus`, `seven_day_sonnet`, `seven_day_oauth_apps`,
  `seven_day_overage_included`, each with `utilization` and `resets_at`); the live
  response shape is unmeasured — a pointer only.
- **A verified Ultra account answers with no `5h` bucket at all.** Anthropic renamed Max
  20x to Ultra on 2026-10-30 and dropped the 5-hour limit for verified Ultra accounts
  (an unverified one keeps a temporary 5-hour limit until verified; Max, ex-5x, keeps
  it; support article "What is the Ultra plan?"). Measured 2026-10-31 with the probe
  request above on four of the owner's subscription accounts (`claude-sonnet-5` on all
  four, `claude-fable-5` on the Ultra one; only `anthropic-ratelimit-*` headers
  printed): three answered the usual `5h` + `7d` trio; the Ultra one answered no
  `5h-utilization`, `5h-status` or `5h-reset` at all, its `7d` trio as usual, the
  `7d_oi` trio on the fable probe, and `representative-claim: seven_day`. A missing 5h
  bucket is therefore a reading, not a failed probe.
- **fable capability detection**: only fable-model probes return the 7d_oi bucket;
  an account without fable answers a fable probe with 400, 403 or 404, while 408 and a
  headerless 429 are passing failures that say nothing about fable (inferred, not
  checked). A claude-fable-5 probe takes 4.0–5.1 s
  (n=8, three accounts; network floor 80–180 ms — the model itself is the cost);
  a probe consumes ~23 input tokens.
- **A key in the environment beats an OAuth token there.** Measured 2026-11-29 on
  2.1.332 (linux-arm64, npm, Docker, scratch `HOME`, made-up values, `claude -p ok
  --max-turns 1` against a local stand-in for `ANTHROPIC_BASE_URL`): with
  `CLAUDE_CODE_OAUTH_TOKEN` and `ANTHROPIC_API_KEY` both set, every request carried
  `x-api-key: <ANTHROPIC_API_KEY>` and no OAuth bearer; with `CLAUDE_CODE_OAUTH_TOKEN`
  and `ANTHROPIC_AUTH_TOKEN`, `Authorization: Bearer <ANTHROPIC_AUTH_TOKEN>`; with
  `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN`, both headers.
- **Auth env vocabulary**: `CLAUDE_CODE_OAUTH_TOKEN` (subscription OAuth),
  `ANTHROPIC_API_KEY` (x-api-key; API keys have no windowed quota buckets), and
  custom Anthropic-compatible endpoints via `ANTHROPIC_BASE_URL` +
  `ANTHROPIC_AUTH_TOKEN` — where all six model slots (`ANTHROPIC_MODEL`,
  `ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU,FABLE}_MODEL`, `CLAUDE_CODE_SUBAGENT_MODEL`)
  must be pinned to the endpoint's model, or the CLI requests `claude-*` models the
  endpoint cannot serve. The roster grows when CC adds a model tier (FABLE, on CC
  2.1.267, 2026-09-10) or changes a slot's rank: per the changelog (read 2026-09-18, not
  measured), 2.1.251 made `CLAUDE_CODE_SUBAGENT_MODEL` a default that an agent's own
  `model:` beats, and 2.1.257 added `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1` — a flag, not
  a model slot — that makes it a hard pin again. The same changelog says 2.1.236 added
  `ANTHROPIC_DEFAULT_MODEL`; what it out-ranks is unmeasured.
  `CLAUDE_CODE_SUBAGENT_MODEL_FORCE`, `ANTHROPIC_DEFAULT_MODEL` and
  `ANTHROPIC_DEFAULT_FABLE_MODEL` are all in the 2.1.281 binary (`strings`, 2026-09-24).
  **2.1.296 added `CLAUDE_CODE_WORKFLOW_SUBAGENT_MODEL`, and the six slots still
  cover a Workflow agent**: read from the 2.1.296 binary (`strings`, 2026-10-11), a
  workflow agent's model falls back explicit `model` → that variable →
  `CLAUDE_CODE_SUBAGENT_MODEL` → the main loop's model, and with
  `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` set the script's own `model` is dropped
  ("Workflow agent model … ignored") and the new variable counts only when the
  managed-policy tier set it, so one a person exports is ignored. The same binary also
  names `ANTHROPIC_SMALL_FAST_MODEL`, `CLAUDE_CODE_AUTO_MODE_MODEL` and
  `CLAUDE_CODE_BG_CLASSIFIER_MODEL` — pointers only; the diff of `*_MODEL` names
  between 2.1.293 and 2.1.296 is the one workflow variable, and between 2.1.296 and
  2.1.299 it is empty (`strings`, 2026-10-14; no `ANTHROPIC_*` name changed either),
  as between 2.1.299 and 2.1.300 (`strings`, 2026-10-15; every `CLAUDE_CODE_*` and
  `ANTHROPIC_*` name Koloft's shim sets is still in the 2.1.300 binary) and between
  2.1.300 and 2.1.301 (`strings`, 2026-10-16: the same 15 `*_MODEL` and 74 `ANTHROPIC_*`
  names, every name `src/` uses still there), and between 2.1.301 and 2.1.302
  (`strings -n 6`, 2026-10-17: the `*_MODEL` and `ANTHROPIC_*` sets are identical on both
  binaries — 14 and 76 with `grep -o -E '[A-Z0-9_]+_MODEL\b'` and `'ANTHROPIC_[A-Z0-9_]+'`,
  the earlier 15/74 came from another pattern — and the `CLAUDE_CODE_*` set gains
  `ALLOW_OTHER_MODELS` (pairs with a hidden `--allow-other-models`),
  `DESKTOP_SKILLS_PLUGIN_DIR` and `MCP_SERVE_WORKSPACE_ROOT`, loses none), and between
  2.1.302 and 2.1.303 (`strings -n 6`, 2026-10-19: the `CLAUDE_CODE_*`, `ANTHROPIC_*`,
  `*_MODEL` and `tengu_*` sets are identical — 778, 76, 14 and 3131 names, none added
  or removed), and between 2.1.303 and 2.1.304 (`strings -n 6`, 2026-10-20: `ANTHROPIC_*`
  and `*_MODEL` identical at 76 and 14; `CLAUDE_CODE_*` gains 11 and loses none, among
  them `WARN_DISK_FREE_GIB`, `WARN_MEMORY_FREE_GIB` and `SKIP_PLUGIN_LOCAL_MCP_SERVERS`,
  none of which `src/` sets; `tengu_*` gains 35 and loses 5), and between 2.1.304 and
  2.1.306 (`strings -n 6`, 2026-10-21: `ANTHROPIC_*` and `*_MODEL` identical at 76 and
  14; `CLAUDE_CODE_*` gains 7 — among them `RETRY_WATCHDOG_USAGE_LIMIT_RECHECK_MS` (§9)
  and `ENTRYPOINT_ON_REQUESTS` — and loses `SETTLE_TOUCHED_FILES`; `tengu_*` gains 28
  and loses 4; all 15 `CLAUDE_CODE_*`/`ANTHROPIC_*` names `src/` uses are still there),
  and between 2.1.306 and 2.1.308 (`strings -n 6`, 2026-10-22, darwin-arm64 and
  linux-arm64: `ANTHROPIC_*` and `*_MODEL` identical at 76 and 14; `CLAUDE_CODE_*` gains 7
  and loses `ADOPT_UNDERIVABLE_PARKED_PERMISSION`, a `-p` stream-json switch Koloft never
  sets; `tengu_*` gains 35 and loses 4; all 15 names `src/` uses are still there). Among
  the 7, `IGNORE_PERSISTED_TRUST` is set by CC's self-hosted runner at `--trust-workspace
  false`; Koloft does not set it, so the folder trust Koloft writes before each launch
  still counts. The new `launcher-host-login` path (a process an organization's launcher
  started borrows the desktop app's login) acts only with
  `CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST` and `CLAUDE_CODE_HOST_AUTH_ENV_VAR` set, which
  Koloft does not set, so the shim's `CLAUDE_CODE_OAUTH_TOKEN` takes the same path as
  before. Both read, not run. Between 2.1.309 and 2.1.310 (`strings -n 6`, 2026-10-25,
  darwin-arm64 and linux-arm64): `ANTHROPIC_*` and `*_MODEL` identical at 77 and 14;
  `CLAUDE_CODE_*` gains 4 (`ARTIFACT_ASK_FIRST`, `DESKTOP_CONNECTOR_NAMES`,
  `RETRY_WATCHDOG_SCOPE`, `TOOL_CONTAINER_PLUGINS_NAMED`), none of which `src/` sets, and
  loses none; `tengu_*` gains 22 and loses 2 (one is `tengu_amber_sentinel`, §8); all 15
  names `src/` uses are still there. Between 2.1.310 and 2.1.311 (`strings -n 6`,
  2026-10-27, darwin-arm64 and linux-arm64): `ANTHROPIC_*` and `*_MODEL` identical at 77
  and 14; `CLAUDE_CODE_*` gains 18 (among them `DISABLE_QUIET_BACKGROUND_WAIT`, §8,
  `EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS`, which only stops the dangerous-`rm` prompt
  under skipped permissions, and `EMIT_USER_PROMPT_SUBMIT_HOOK_EVENTS`, which only adds
  SDK stream events), none of which `src/` sets, and loses `TOOL_CONTAINER_PLUGINS_NAMED`
  again; `tengu_*` gains 66 and loses 5, none named in this ledger; all 49 names `src/`
  uses or passes (env names and the shim's value-taking flags) are still there.
  Between 2.1.311 and 2.1.312 (`strings -n 6`, 2026-10-28, darwin-arm64 and
  linux-arm64): `ANTHROPIC_*` and `*_MODEL` identical at 77 and 14; `CLAUDE_CODE_*`
  gains 2 (`HOST_GUARDS_ARTIFACTS_MCP`, `REMOTE_TOOLS_HOST_IDLE_RELEASE_MINUTES`) and
  loses `MCP_HANDED_LISTINGS`, none of which `src/` sets; `tengu_*` gains 25 and loses 5,
  none named in this ledger; all 49 names `src/` uses or passes are still there.
  Between 2.1.312 and 2.1.314 (`strings -n 6`, 2026-10-30, darwin-arm64 and
  linux-arm64): `ANTHROPIC_*` and `*_MODEL` identical at 77 and 14, the 54 dated beta
  names identical; `CLAUDE_CODE_*` gains 9 (among them `UPFRONT_TOOLS`,
  `STREAM_EVENT_HOLD_MS`, `MEMORY_CONTEXT_NO_WAIT`) and loses none, none of which `src/`
  sets; `tengu_*` gains 45 and loses 12, the one named in this ledger being
  `tengu_sunny_locket` (§1, idle compaction); all 49 names `src/` uses or passes are
  still there.
  Between 2.1.314 and 2.1.316 (`strings -n 6`, 2026-10-31, darwin-arm64, and
  linux-arm64 2.1.316 against darwin-arm64 2.1.316): `ANTHROPIC_*` and `*_MODEL`
  identical at 71 and 14 (counted by a whole-word match, so not comparable with the 77
  above), the 87 lowercase `anthropic-*` header names and the 54 dated beta names
  identical; `CLAUDE_CODE_*` gains 12 (among them `SUBAGENT_EFFORT`,
  `DISABLE_ULTRATHINK`, `SESSION_BEGAN_AS_COPY`) and loses none, none of which `src/`
  sets (Koloft drops every inherited `CLAUDE_CODE_*` before a launch, §9); `tengu_*`
  gains 38 and loses 3, none of the 11 named in this ledger among them; the linux-arm64
  build names the same, apart from a few names `strings` glued to the next byte; the 14
  `CLAUDE_CODE_*`, `ANTHROPIC_*`, `DISABLE_*` and `CLAUDE_CONFIG_DIR` names `src/`
  spells out are in both builds.
  Between 2.1.316 and 2.1.317 (`strings -n 6`, 2026-11-03, darwin-arm64, and
  linux-arm64 2.1.317 against darwin-arm64 2.1.317): `ANTHROPIC_*` and `*_MODEL`
  identical at 71 and 14; the lowercase `anthropic-*` header names identical at 88
  (counted by `\banthropic-[a-z0-9-]+\b`, so not comparable with the 87 above); dated
  beta names 54 → 56 (`claude-code-side-query-2026-09-29`,
  `program-use-case-ids-2026-09-17`); `CLAUDE_CODE_*` gains 16 (among them
  `DISABLE_NESTED_SESSION_ID`, `RELAUNCH_RESUME_HINT_FLAGS`,
  `DISABLE_SUBAGENT_HANDBACK`, `PERSONAL_HOOKS_OFF`) and loses 1 (`LAZY_ENV_GETTERS`),
  none of which `src/` sets; `tengu_*` gains 77 and loses 5, none of the names this
  ledger mentions among them; the linux-arm64 build names the same, apart from a few
  names `strings` glued to the next byte; the 14 names `src/` spells out (8
  `ANTHROPIC_*`, 6 `CLAUDE_CODE_*`; it spells no `DISABLE_*` and no
  `CLAUDE_CONFIG_DIR`) are in both builds.
  Between 2.1.317 and 2.1.318 (`strings -n 6`, 2026-11-04, darwin-arm64 and
  linux-arm64): `ANTHROPIC_*` and `*_MODEL` identical at 71 and 14, `anthropic-*`
  header names identical at 88; dated beta names 56 → 57
  (`tool-provenance-2026-10-26`); `CLAUDE_CODE_*` gains 16 (among them
  `CONFIG_LOCK_WAIT_MS`, `RESUME_CACHE_WARM`, `TELEPORT_MOVE`) and loses 1
  (`ENABLE_CONFIG_MISSING_READ_GUARD`), none of which `src/` sets; `tengu_*` gains 84
  and loses 10, none of the names this ledger mentions among them; the same 14 names
  `src/` spells out are in both builds.
  Between 2.1.318 and 2.1.319 (`strings -n 6`, 2026-11-07, darwin-arm64 and
  linux-arm64): `ANTHROPIC_*` and `*_MODEL` identical at 71 and 14; `anthropic-*`
  header names 88 → 90 (`anthropic-ratelimit-unified-overage-daily-cap-paused`,
  `anthropic-use-case-id`); dated beta names 57 → 58 (`request-tags-2026-08-21`);
  `CLAUDE_CODE_*` gains 14 (among them `DISABLE_FEATURE_FLAGS`, `TRANSCRIPT_TAIL_LOAD`,
  `DROP_UNAVAILABLE_DEFERRED_TOOL`) and loses none, none of which `src/` sets;
  `DISABLE_MCP_TASKS`, `DISABLE_MCP_TASK_BACKGROUND` and `LOOP_KEEPALIVE`, which the
  2.1.319 changelog calls new, are already in 2.1.318's strings; `tengu_*` gains 88
  and loses 31, among them `tengu_mossy_anchor` (§14); the same 14 names `src/` spells
  out are in both builds. 2.1.319 also adds a server-sent model mix (`modelMix`,
  `tengu_zesty_horizon`, absent from 2.1.318) that sets `CLAUDE_CODE_SUBAGENT_MODEL` and
  `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` itself; it steps aside when either name is already
  in the env, so the pins the shim passes for a custom endpoint with a model set stay
  (`strings`, not run: inferred, not checked). A custom-endpoint account with no model
  gets no pins from the shim (`src/agents/claude/main/claudeShim.ts`), so there the mix could pick a
  subagent model the endpoint does not serve; whether the server sends the mix to such
  an endpoint is not probed yet.
  `CLAUDE_CODE_DISABLE_NESTED_SESSION_ID` (2.1.317 changelog: a `claude -p` run inside
  a cloud or self-hosted runner session uses that session's id again) is read only when
  `CLAUDE_CODE_CHILD_SESSION` and `CLAUDE_CODE_REMOTE_SESSION_ID` are set (`strings`
  only, inferred, not checked). Koloft sets neither; a terminal tab drops every
  inherited `CLAUDE_CODE_*` (§9), but Assist's one-shot passes on Koloft's own env with
  only the auth names removed (`pickedAccountEnv` in `src/agents/claude/main/claudeAccounts.ts`), so it would
  carry them only if Koloft itself were started inside such a runner session.
  2.1.302 is the
  first build that reads `CLAUDE_CODE_AUTO_MODE_MODEL` (2.1.301 only names it in the env
  allow-list), with a server-configured classifier model taking priority over it; Koloft
  sets neither. The 2.1.301 changelog's "the `fable` (and
  `best`) alias … now retries once on the previous Fable model" is not found in the
  strings; what both binaries carry is the catalog entry `claude-fable-5-1` with
  `fallback_3p: "claude-fable-5"` (pointer, not run).
- **Since 2.1.304 a custom `ANTHROPIC_BASE_URL` no longer turns tool search off up
  front.** 2.1.303 skipped it for any host that is not Anthropic's ("is not a
  first-party Anthropic host. Set ENABLE_TOOL_SEARCH=true …"); 2.1.304 sends it, and when
  the endpoint answers 400 or 422 it resends the request without it and keeps tool search
  off for that model for 24 hours (`toolSearchRefusedAt` in the global config;
  "`ENABLE_TOOL_SEARCH=false` skips the refused request"). A gateway's `context_management:
  Extra inputs are not permitted` is also resent without that field (new in 2.1.304).
  Read from the strings of both builds, 2026-10-20, not run. **Since 2.1.305 the 24-hour
  memory is gone and the off switch lasts one conversation** (`toolSearchRefusedAt` is
  absent from 2.1.306): a 400 or 422 to a request that declared deferred tools — not a
  `billing_error`, and not taken by another recovery — is sent again once without
  them (`[ToolSearch] HTTP <status> … sending the request again without deferred tools.`),
  with a system reminder that `<ToolSearch>` is no longer available and the deferred
  tools are now declared in full; when that answer comes, tool search stays off for the
  rest of the conversation (`[ToolSearch] the endpoint answered the request sent without
  tool search, so this conversation goes on without it`). On Anthropic's own host only an
  error naming `defer_loading` or the tool-search beta header does this; behind a custom
  base URL any such 400/422 does. Read from the 2.1.306 strings, 2026-10-21, and the
  same three log lines in the 2.1.308 strings, 2026-10-22, not run:
  Koloft has no custom endpoint to test against. Koloft sets `ANTHROPIC_BASE_URL` for a
  custom-endpoint account and no `ENABLE_TOOL_SEARCH`, so a gateway that refuses tool
  search sees one refused request per conversation, and the session goes on; whether
  `/clear` or `/compact` starts that count again is inferred, not checked, and a gateway
  that accepts the field and then misbehaves is not probed.
  `CLAUDE_CONFIG_DIR` does NOT isolate credentials on macOS (official docs —
  credentials always go through the system Keychain). `claude setup-token` is the
  official login flow for a long-lived, inference-only token (scope below): it prints the authorization URL and, on success, the token on
  its output. **CC's Bash-tool children do NOT see `CLAUDE_CODE_OAUTH_TOKEN`**:
  measured 2026-10-31 on CC 2.1.316 in a session the shim had launched with an
  account's token, a Bash tool call read `typeof process.env.CLAUDE_CODE_OAUTH_TOKEN` as
  `'undefined'` (twice) while the shim's `ANT_ACCOUNT`, exported in the
  same step, was there; the 2.1.316 binary's child-env builder lists
  `CLAUDE_CODE_OAUTH_TOKEN` first in the names it strips (`strings`). So a nested
  `claude` goes back through the shim and picks an account of its own. Still so on
  2.1.325 and 2.1.327 (2026-11-18, `-p` with the token set and a Bash `env` call against a
  stand-in API); 2.1.327 also drops `CLAUDE_CODE_OAUTH_SCOPES` from the child (2.1.325
  passed it on), which Koloft does not set, and adds `CLAUDE_CODE_CHILD_NOTES_DIR`.
- **Since 2.1.310 a gateway that refuses the effort beta or `role: "system"` turns
  gets the request again without them, and Koloft's hook text still arrives.**
  Measured 2026-10-25 on CC 2.1.309 and 2.1.310: `claude -p` with one Bash tool call
  against a fake Anthropic API (`ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN=fake`, every
  model slot pinned to `gw-model`, throwaway `HOME` and `CLAUDE_CONFIG_DIR`, `--settings`
  hooks for SessionStart, UserPromptSubmit and PostToolUse each giving
  `additionalContext`), the server logging every request and answering 400 by rule.
  - Accepted, both builds send `anthropic-beta` `effort-2025-11-24` with
    `output_config: {"effort": …}` (with or without `--effort`) and put all three hooks'
    text in `{role: "system"}` entries inside `messages` (beta
    `mid-conversation-tool-changes-2026-07-01`), not in the top-level `system`. Pinned to
    `claude-sonnet-4-5`, 2.1.310 sent neither, and the hook text went into user messages
    as `<system-reminder>` blocks.
  - A 400 in Anthropic's own wording ``Unexpected value(s) `effort-2025-11-24` for the
    `anthropic-beta` header…``: 2.1.309 failed (`API Error: 400 …`); 2.1.310 sent it again
    without the beta value and `output_config` and went on (`[effort] the server refused
    effort for model gw-model … this Claude Code process will not send either to this
    model again.`). The switch lives in memory: a second process (`-p --resume`) met the
    400 once more and recovered the same way.
  - A 400 refusing `role: "system"` (pydantic `messages.1.role: Input should be 'user'
    or 'assistant'`, or serde ``unknown variant `system` ``): 2.1.309 failed; 2.1.310 sent
    it again with no system entries and without that beta, and went on.
    `Unexpected role "system". …` was already recovered by 2.1.309. On the resend the
    SessionStart and UserPromptSubmit text sat in the user message as `<system-reminder>`
    blocks and the PostToolUse text at the end of the `tool_result`. The entries stayed off
    for the rest of the conversation and after a `-p --resume`; a new session sent them
    again (the log says "until /clear or /compact").
  - Other wordings (`Unsupported beta: effort-2025-11-24`, a bare `Bad Request`, `system
    role is not supported in messages…`) failed on both builds.
  Not run: the interactive TUI; which real gateways answer which wording.
- **Since 2.1.334 an unknown 400 or 422 to a request that sends earlier thinking back is
  resent once as it was, then once with no earlier thinking.** 2026-12-02, darwin-arm64,
  2.1.333 beside 2.1.334, `claude -p --resume` after a first reply that held a thinking
  block, a stand-in Messages API (fake key, scratch `HOME`) that refused, with a bare
  400 `Bad Request` or 422 `Unprocessable Entity`, every request whose history held a
  thinking block; one run per case:
  - 2.1.333 sent 6 requests and exited 1; 2.1.334 sent 3 (as it was, the same again,
    then without the earlier thinking), got its answer and exited 0. The same with
    `_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL=1`.
  - `CLAUDE_CODE_DISABLE_REPLAYED_THINKING_PROBE=1` brings back 2.1.333's 6 requests and
    exit 1.
  - When every request is refused, 2.1.334 sends 8 and its stdout adds `If other
    sessions work and this one keeps failing, start a new session.` after the
    `API Error` line; nothing in `src/` reads that output.
  Koloft's one-shot (`CLAUDE_ONE_SHOT`) has no earlier thinking: on an unknown 400 or 422
  both builds send 3 requests (as it was, the same again, then without the thinking
  `display` field) and exit 1 with `API Error: 400 Bad Request`. It sends
  `thinking: {"type":"adaptive","display":"omitted"}` for haiku, sonnet and opus at every
  `--effort` and with none, on both builds, and never `{"type":"disabled"}`, so the
  resend for thinking turned off cannot reach it (named in the 2.1.334 changelog; its
  code, which matches `thinking.type.disabled is not supported for this model`, read
  with `strings`, not run). Which helpers decide that a base URL is custom was not
  read; the interactive TUI was not run.
- **Since 2.1.323 a model name CC does not know gets a 1M context window, not 200k.**
  2026-11-13, CC 2.1.322 and 2.1.323 darwin-arm64, the interactive TUI in a python pty
  (140×50), scratch `HOME` and `CLAUDE_CONFIG_DIR`, a stand-in Messages API behind
  `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, every model slot and
  `CLAUDE_CODE_SUBAGENT_MODEL` pinned to one name, `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1`,
  one turn, then `/context`, a statusLine command logging its stdin; one run each:

  | Build, model | statusLine `context_window_size` | `/context` | Start-up line |
  |---|---|---|---|
  | 2.1.322, `glm-4.6` | 200000 | `2.1k/200k tokens`, autocompact buffer 33k (16.5%), "Auto-compact window: 200k tokens (default for an unrecognized model)" | `⚠ Model "glm-4.6" isn't recognized · context assumed to be 200k tokens` |
  | 2.1.323, `glm-4.6` | 1000000 | `2.2k/1m tokens`, buffer 33k (3.3%), "Auto-compact window: 1m tokens (default for an unrecognized model)" | `… context assumed to be 1m tokens` |
  | 2.1.323, `glm-4.6`, `CLAUDE_CODE_DISABLE_1M_CONTEXT=1` | 200000 | as 2.1.322 | `… assumed to be 200k tokens` |
  | 2.1.322 and 2.1.323, `claude-sonnet-4-5` | 200000 | `…/200k tokens`, no "unrecognized" line | none |

  So on 2.1.323 such a session compacts on its own only near 967k tokens. The changelog:
  "Changed the context window assumed for a model ID that Claude Code doesn't recognize
  from 200K to 1M … sessions on other vendors' models with a smaller window: once full,
  they can fail every turn until `/clear`, so set `CLAUDE_CODE_DISABLE_1M_CONTEXT=1`
  before they fill". That a real endpoint with a smaller window then fails every turn is
  the changelog's, **inferred, not checked** (the stand-in API refuses nothing). Not run:
  linux-arm64, `-p`.
  **Which names 2.1.323 knows, and what `CLAUDE_CODE_DISABLE_1M_CONTEXT=1` does to
  them.** Same day and setup on 2.1.323, every slot pinned to the one name:

  | Pinned name | Start-up warning | Window | With `CLAUDE_CODE_DISABLE_1M_CONTEXT=1` |
  |---|---|---|---|
  | `glm-4.6`, `deepseek-chat`, `kimi-k2-0905-preview`, `qwen3-coder-plus`, `openai/gpt-5` | isn't recognized · 1m | 1000000 | `glm-4.6`: 200000 |
  | `opus`, `sonnet`, `haiku` (the alias itself in every slot) | isn't recognized · 1m | 1000000 | not run |
  | `claude-foo-9`, `claude-sonnet-9-9` | isn't recognized · 1m | 1000000 | `claude-foo-9`: 200000 |
  | `claude-sonnet-4-5`, `Claude-Sonnet-4-5`, `claude-sonnet-4.5`, `anthropic/claude-sonnet-4.5`, `anthropic/claude-sonnet-4`, `us.anthropic.claude-sonnet-4-5-20250929-v1:0`, `claude-3-5-sonnet-20241022`, `claude-opus-4-1` | none | 200000 | 200000 (those tried) |
  | `claude-opus-5-5`, `claude-fable-5-2` | none | 1000000 | 200000 |
  | `claude-sonnet-4-5[1m]`, `opus[1m]`, `glm-4.6[1m]` | none | 1000000 | 200000 |

  So the variable also cuts a known 1M model, and a name ending in `[1m]`, to 200k; every
  name 2.1.323 knew holds `claude`, but not every name holding `claude` is known. On
  2.1.322 `glm-4.6` with the variable gave 200000, the same as without it.
  **2.1.325 lets `CLAUDE_CODE_MAX_CONTEXT_TOKENS` set the window of an unknown `claude-`
  name.** 2026-11-14, 2.1.325 beside 2.1.323, darwin-arm64, every slot pinned to one
  name, `ANTHROPIC_AUTH_TOKEN`, a stand-in API, `claude -p -- /context` (one run each —
  not the TUI and statusLine reading above): with `CLAUDE_CODE_MAX_CONTEXT_TOKENS=128000`,
  `claude-foo-9` and `claude-sonnet-latest` got `/ 128k` on 2.1.325 and `/ 1m` on 2.1.323,
  and lost the line `/context` prints for an unknown name (`Claude Code doesn't
  recognize the model "<name>", so it assumes a context window of 1m tokens. …`, worded
  differently from the TUI's start-up warning above); with it and `CLAUDE_CODE_DISABLE_1M_CONTEXT=1`
  together `claude-foo-9` got 128k (2.1.323: 200k). `glm-4.6` took 128k on both; known
  names (`claude-sonnet-4-5` and `anthropic/claude-sonnet-4.5` at 200k, `claude-opus-5-5`
  at 1m) ignored it on both. Without the variable, `glm-4.6`, `claude-foo-9` (1m, 200k
  with `CLAUDE_CODE_DISABLE_1M_CONTEXT=1`), `claude-sonnet-latest` (1m), `claude-opus-5-5`,
  `claude-sonnet-4-5[1m]` and `opus` came out on 2.1.325 as on 2.1.323. Not run:
  linux-arm64, the TUI.
- **CC's safety classifier can silently swap the model**: a blocked fable request is
  re-run on Opus and the session pinned there, so the model a session was launched
  with is not always the model it runs; the status JSON names the model in use.
  (2026-08-20, CC version not recorded.)
- **CC's fable consent prompt guards only the interactive first use**: `-p`, the Agent
  SDK, and already-consented users see no prompt, and a direct API call never meets
  it. (2026-08-20, CC version not recorded.)
- **What `claude setup-token` prints.** Before it prints, it runs `open <auth url>`
  from PATH and waits for the browser round trip (verified against 2.1.266). The token
  is about 108 characters, and its format is not documented; the stable parts are the
  `sk-ant-` prefix, a short kind segment (2–12 letters and digits), then a body of 24
  or more characters from `[A-Za-z0-9_-]`. **The output is hard-wrapped at the terminal
  width**, so at 80 columns the token is split across lines, and a capture stores a
  cut-off token that fails only later, when checked (seen in the guided-login flow).
  Apart from the 2.1.266 check: inferred, not checked. The 2.1.307 changelog's "the
  success page now appears as soon as sign-in completes" moved only the account-profile
  fetch after the browser's success redirect; the `setup-token` command, the code that
  prints the token ("Long-lived authentication token created successfully", "Store this
  token securely") and the browser step (`BROWSER`, else `open`, with the URL) are the
  same on 2.1.306 and 2.1.308 once minified names are evened out (`strings`, 2026-10-22,
  not run: no login was made). **The printed sign-in link is wrapped in an OSC 8
  hyperlink**: `ESC ] 8 ; <params> ; <url> BEL <url> ESC ] 8 ; ; BEL`, `<params>` being
  `id=<6 characters>` on 2.1.330 and 2.1.331 (2026-11-24), even with
  `TERM_PROGRAM=Apple_Terminal`, so a URL match that does not stop at the first control
  character takes the target, the visible text and the closing code as one link. From
  2.1.330 the printed link is short by default, `https://claude.ai/oauth/authorize?<44
  characters>` (one scope letter and the 43-character code challenge), which the browser
  follows with a 307 to the full link; `CLAUDE_CODE_FULL_SIGN_IN_LINK=1` prints the full
  link again. The URL claude hands the browser itself (`BROWSER`, else `open`) is the full
  link on both versions. (2026-11-21, 2.1.329 and 2.1.330 linux-arm64 in Docker, output
  captured with `script`, not signed in.) The same on 2.1.331: the printed short link, the
  full link handed to `BROWSER` and the lines before them match 2.1.330's (2026-11-24,
  2.1.330 and 2.1.331 linux-arm64 in Docker, `script`, not signed in; the 2.1.331
  changelog's shorter link is the Console one of `/login` and `auth login --console`).
  On 2.1.345 beside 2.1.341 (2026-12-11, linux-arm64 in Docker `--network none`
  as user `node`, a python pty 800 columns wide, `BROWSER` a script that logs its
  argument, not signed in; one run each): the logo, "This will guide you through
  long-lived (1-year) auth token setup…", "Browser didn't open? Use the URL below to sign
  in (c to copy)", the short `https://claude.ai/oauth/authorize?<44 characters>` link
  inside `ESC]8;id=<7 characters>;<url>BEL … ESC]8;;BEL`, then "Paste code here if
  prompted" and `>`. The link handed to `BROWSER` is
  `https://claude.com/cai/oauth/authorize?code=true&client_id=…&scope=user%3Ainference&…`
  on both builds. Two things changed since 2.1.331, in a build between that was not
  probed: the OSC 8 `id=` is 7 characters (6 before), and the `BROWSER` link's host is
  `claude.com/cai`. Koloft's `AUTH_URL_RE` matches any host and stops at the first control
  character, so neither reaches it. The part that prints the token was not run (no sign-in was made); its
  text ("Long-lived authentication token created", "Store this token securely. You won't
  be able to see it again.") is the same in both binaries (`rg -a`, not run).
- **Since 2.1.345 `claude login` and `claude logout` refuse at once; on 2.1.341 they
  started a session with the word as its first prompt.** 2026-12-11, linux-arm64 in
  Docker `--network none` and darwin-arm64 with a stand-in Messages API, a python pty,
  `CLAUDE_CODE_OAUTH_TOKEN` set as Koloft's shim sets it, one run each. 2.1.345, with or
  without `--dangerously-skip-permissions` ahead of the word: `✘ unknown command "login"`,
  `└ Did you mean claude auth login?`, `Run claude --help to list commands, or claude -p
  "login" to send as a prompt.`, exit 1 (the same for `logout`, pointing at `claude auth
  logout`). 2.1.341 opened the TUI and sent `login` to the model as a normal turn (the
  stand-in answered it); in Docker with no network it drew nothing in 10 s. Neither word
  is listed in `--help` on either build; `claude auth --help` lists `login`, `logout` and
  `status` on both. Koloft never runs either word; the shim passes them on like any other
  first word not in its no-account list, with the picked account's token (read from
  `claudeShim.ts`, not run through the shim).
- **A `-p --resume` behind `ANTHROPIC_BASE_URL` kept its model on 2.1.341 and 2.1.345
  alike.** 2026-12-11, darwin-arm64, `ANTHROPIC_AUTH_TOKEN`, a stand-in Messages API that
  answered with a different `model` (`gw-backend-model-v2`) from the one asked for, one
  `claude -p` and two `-p --resume <id>`, one run each: with every slot pinned to
  `gw-model-x` as the shim pins a custom endpoint with a model, all three requests asked
  for `gw-model-x` on both builds (each run also printed `[claude-code:unrecognized_model]
  {"model":"gw-model-x","query_source":"sdk"}` on stderr, on both); with no model pinned,
  all three asked for `claude-opus-5-5` on both. So the case the 2.1.345 changelog fixes
  ("resumed conversations behind an `ANTHROPIC_BASE_URL` gateway switching to another
  model ID") was not reproduced this way; an interactive resume was not tried.
- **2.1.346 adds `cc_entrypoint` to `metadata.user_id`, and an API refusal is no longer
  called "Failed to authenticate".** 2026-12-12, CC 2.1.346 beside 2.1.345, darwin-arm64,
  a throwaway `HOME` with an `apiKeyHelper` key, a stand-in Messages API on `127.0.0.1`
  as `ANTHROPIC_BASE_URL` (Anthropic's own server was not tried), one run per case per
  build. The `user_id` JSON string in each request's `metadata` held `device_id`,
  `account_uuid` and `session_id` on 2.1.345; 2.1.346 added `"cc_entrypoint":"sdk-cli"`
  under `claude -p` and `"cc_entrypoint":"cli"` in the TUI. The set of request header
  names was the same on both builds, in `-p` and in the TUI. With the stand-in answering
  every request `403` `permission_error` "Access denied: requests from your IP address
  are blocked." and `CLAUDE_CODE_MAX_RETRIES=0`, `claude -p hello` printed `Failed to
  authenticate. API Error: 403 Access denied: …` on 2.1.345 and `API Error: 403 Access
  denied: …` on 2.1.346, exit 1 on both, the same with `CLAUDE_CODE_OAUTH_TOKEN` set;
  neither said "/login". In the TUI, with no retry limit, both showed the same `403 … ·
  retrying in …s · attempt 4/10` line ten seconds in. Koloft matches none of these words
  in `src/` (`grep`). The changelog's macOS "Not logged in at startup when the keychain
  is slow" was not run; Koloft's shim hands the picked account's secret over in an env
  var (`CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN`, by the
  account's kind), so the keychain is inferred to be out of that path (not checked).
- **Since 2.1.347 a 403 whose body is not an API error no longer says "/login" or "Failed
  to authenticate".** 2026-12-15, beside 2.1.346, darwin-arm64, a stand-in API on
  `127.0.0.1` (Anthropic's own server not tried), `CLAUDE_CODE_MAX_RETRIES=0`, one run per
  case per build. An HTML `403 Forbidden` page: `claude -p hello` printed `Failed to
  authenticate. API Error: 403 Forbidden` on 2.1.346 and `API Error: 403 Forbidden` on
  2.1.347, exit 1, with an `apiKeyHelper` key and with `CLAUDE_CODE_OAUTH_TOKEN` alike. A
  JSON `permission_error` 403 ("Access denied: …", "Your organization does not allow this
  request.") printed `API Error: 403 …` on both. A 401 printed `Not logged in · Please run
  /login` (token) or `Invalid API key · Fix external API key` (key) on both. Koloft matches
  none of these words in `src/` (`grep`).
- **2.1.352's model requests under `/v1/messages/` did not show against a stand-in; the
  case it names was not reached.** 2026-12-18, darwin-arm64, beside 2.1.351, a stand-in
  Messages API as `ANTHROPIC_BASE_URL`, `claude -p hello --output-format json`, one run per
  case per build: a made-up `CLAUDE_CODE_OAUTH_TOKEN` alone, with `NODE_EXTRA_CA_CERTS` or
  `SSL_CERT_FILE` naming a CA bundle, or with `HTTPS_PROXY` (and `NO_PROXY` for the
  stand-in); `ANTHROPIC_AUTH_TOKEN` with `NODE_EXTRA_CA_CERTS`; `ANTHROPIC_API_KEY` with
  `NODE_EXTRA_CA_CERTS`; and on 2.1.352 the token with the CA bundle over two turns (a Bash
  call between). Every model request on both builds was `POST /v1/messages?beta=true`, beside
  a `HEAD /api/hello` (none under the proxy). A made-up token shows CC no Pro, Max or Ultra
  plan, so the changelog's case was not met. Both binaries carry
  `/v1/messages/threads/{id}/messages`, `/v1/messages/evaluate_safeguards`, `custom_ca`,
  `latched_off` and the flag names `tengu_umber_sluice` (served `true` to the probe that
  day) and `tengu_precious_ember` (`rg -a`); what reads them was not found. Koloft's usage
  probe is its own `fetch` to `${base}/v1/messages` (`postMessages` in
  `claudeAccountProbe.ts`), so it does not move with the claude build (read from the code).
  A custom-endpoint account runs on `ANTHROPIC_AUTH_TOKEN`, not a subscription, so the new
  paths are inferred not to reach its gateway; a subscription account on a machine with a
  custom CA would send them to Anthropic itself (inferred, not checked). The changelog's
  fixes for a sign-out during a login renewal, Claude Desktop overwriting the account in
  `~/.claude.json` and subscriptions shown as "Claude API" were not run: Koloft hands each
  launch its account's secret in an env var and reads no `oauthAccount` or plan from
  `~/.claude.json` (`grep`).
- **Since 2.1.353 a key saved by `/login` no longer goes out as `x-api-key` beside
  `ANTHROPIC_AUTH_TOKEN`.** 2026-12-19, darwin-arm64, beside 2.1.352, a stand-in Messages
  API on `127.0.0.1` as `ANTHROPIC_BASE_URL`, a throwaway `HOME` and `CLAUDE_CONFIG_DIR`,
  made-up values, `claude -p hello`, one run per row per build:

  | what is set besides `ANTHROPIC_AUTH_TOKEN` and the base URL | 2.1.352 sends | 2.1.353 sends |
  | --- | --- | --- |
  | nothing (how the shim starts a custom-endpoint account) | `Authorization: Bearer <token>` only | the same |
  | a `primaryApiKey` in `.claude.json`, approved in `customApiKeyResponses` (not approved: 2.1.352 only, the same) | the bearer and `x-api-key: <saved key>` | the bearer only |
  | an `apiKeyHelper` | the bearer and `x-api-key: <helper key>` | the same |
  | `ANTHROPIC_API_KEY` | the bearer and `x-api-key: <that key>` | the same |
  | `ANTHROPIC_CUSTOM_HEADERS="x-api-key: <token>"`, in the env or in the user settings' `env` | the bearer and `x-api-key: <token>` | the same |

  The TUI in a python pty, one typed line: with no saved key and no model pinned (one run
  each) the bearer alone on both; with the saved key and every model slot pinned to
  `gw-model-x` as the shim pins a custom endpoint with a model (two runs each) the same
  split as `-p`, on all three requests of the turn. Against a stand-in that
  answers 401 to any request without `x-api-key` (`CLAUDE_CODE_MAX_RETRIES=0`): with no
  saved key both builds printed `Not logged in · Please run /login` and exited 1; with the
  saved key 2.1.352 answered (exit 0) and 2.1.353 printed that 401 line and exited 1; with
  the custom header both answered. Both builds still show the start-up warning "Both
  ANTHROPIC_AUTH_TOKEN and /login managed key set · auth may not work as expected" when a
  key is saved, though 2.1.353 no longer sends it. The `-p` request bodies differ only in
  `cc_version` and the wording of the `update-config` and `claude-api` skill lines (masked
  for ids and paths); 2.1.353's TUI start-up line drops "with high effort" after the model
  name, while `output_config.effort` is still `high` (one run; nothing in `src/` reads that
  line, `grep`). The changelog: "Changed `x-api-key` on
  requests with `ANTHROPIC_AUTH_TOKEN` and a custom `ANTHROPIC_BASE_URL`: only
  `ANTHROPIC_API_KEY`, `apiKeyHelper` or a custom header sets it; set one if your proxy
  answers 401". What reaches Koloft, read from the code: Koloft sets no `CLAUDE_CONFIG_DIR`,
  so a tab reads the user's own saved login, and the shim unsets only
  `CLAUDE_AUTH_ENV_VARS`. So up to 2.1.352, on a machine where someone once signed in with
  a Console key, a custom-endpoint tab would have sent that Anthropic key to the gateway as
  `x-api-key`, and from 2.1.353 it sends the bearer alone (the next bullet has the Keychain
  and linux-arm64). Koloft's
  own check for a custom account (`postMessages` in `claudeAccountProbe.ts`) sends the
  bearer alone, as 2.1.353 does, so a gateway that reads only `x-api-key` answers the check
  and the session alike with 401. Two such checks in a row mark the account `expired`
  (`recordProbeOutcome` in `src/main/accounts.ts`), and the picker takes only `ok`
  accounts (`usableAccounts` in `src/shared/accountUsage.ts`), so such an account stops
  being picked; up to 2.1.352 it stopped the same way even where a session carrying an
  accepted saved key would have worked (read from the code, not run). Nothing in `src/` sets
  `ANTHROPIC_CUSTOM_HEADERS` or `apiKeyHelper` (`grep`); a user can set either in the user
  settings, and an exported `ANTHROPIC_CUSTOM_HEADERS` is not among the names a tab drops
  (`envOfItsSessionThatMisleadsWhatStartsInside` in `src/agents/claude/agent.ts`), so it
  would reach a local tab (inferred, not checked).
- **Up to 2.1.352 the key goes out from the macOS Keychain and on Linux too, and `claude auth
  logout` followed by a new start ends it.** 2026-12-25, made-up key and token, throwaway
  `HOME`s, the stand-in API of the bullet above. darwin-arm64: `security` on `PATH` was a
  stand-in holding the key as service `Claude Code`, and `sandbox-exec` barred the real one;
  one run each on 2.1.293 and 2.1.352. linux-arm64: the e2e SSH lab image, `primaryApiKey` in
  `.claude.json`; 2.1.293, 2.1.352 and 2.1.358.
  - 2.1.293 and 2.1.352 sent the bearer and `x-api-key: <saved key>` on both systems; 2.1.358
    sent the bearer only.
  - `claude auth logout` exits 0 and takes the key away: on macOS it runs `security
    delete-generic-password` for `Claude Code` and for `Claude Code-credentials`, the person's
    own claude.ai sign-in; on Linux `primaryApiKey` leaves the file. It does so as well with a
    gateway's two variables, `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY` in its
    environment (Linux). The next `claude` sent the bearer only.
  - A session already open went on sending the key after a logout run beside it, and did not put
    the key back when it ended (Linux, the TUI, 2.1.293 and 2.1.352). So the session has to be
    restarted.
- **The env names between 2.1.352 and 2.1.353.** 2026-12-19, darwin-arm64 and linux-arm64.
  In these builds the names sit glued together in the string tables, so a pattern over
  `strings -n 6` output takes the next name along; each `[A-Z0-9_]+` run was split before
  every `CLAUDE_CODE_` and `ANTHROPIC_`, and each piece looked up as bytes in the other
  binary (not comparable with the counts above). `ANTHROPIC_*` (85 pieces) and `*_MODEL`
  (13) are the same; `CLAUDE_CODE_*` gains 10 and loses none on both platforms:
  `BRIDGE_SERVED_DIR`, `DISABLE_CURRENT_DATE`, `DISABLE_ENVIRONMENT_INFO`,
  `ENABLE_DEPRECATED_ADVISOR`, `HAD_REPO_FILTER`, `HOST_DROPS_OLD_LIMITS`,
  `HOST_ROUTES_TO_PROVIDER`, `IN_CLAUDES_TERMINAL`, `MCP_START_AFTER_RESUME_LOAD`,
  `WEB_SEARCH_SKIP_SUMMARY`; beside them `CLAUDE_RUNNER_API_BASE_URL` and
  `SELF_HOSTED_RUNNER_HIDE_TOKEN_FROM_SANDBOX` are new. `src/` sets none of them.
  `ENABLE_DEPRECATED_ADVISOR` sits beside the texts "Claude no longer consults your advisor
  model. The advisor is turned off." and "To keep using the advisor for now, … set
  CLAUDE_CODE_ENABLE_DEPRECATED_ADVISOR to 1" (`rg -a`; the 2.1.353 changelog does not
  mention it, and what turns it on was not read). Koloft turns the advisor off itself with
  `CLAUDE_CODE_DISABLE_ADVISOR_TOOL` (§29); the `-p` requests above carried the same tools
  and betas on both builds. Of the 19
  `CLAUDE_CODE_*`, `ANTHROPIC_*` and `CLAUDE_CONFIG_DIR` names `src/` spells out, 18 are in
  both builds (`rg -a`); `CLAUDE_CODE_DECSTBM` is in neither (§12: gone since 2.1.327).
- **The env names between 2.1.353 and 2.1.355.** 2026-12-22, darwin-arm64, the way of the
  bullet above (new names also looked up in the linux-arm64 build). `ANTHROPIC_*` and
  `*_MODEL` are the same; `CLAUDE_CODE_*` gains 8 and loses none:
  `ASK_AGAIN_WHEN_NOT_CONNECTED`, `HOST_OPENED_FOLDER`, `REMOTE_TOOLS_CHAT_TOOLS`,
  `SESSION_NAMED_BY_PERSON`, `SHELL_NEEDS_VERDICT`, `STARTER_RETRY_SAVINGS`,
  `TIMED_MODEL_HASHES`, `USE_GATEWAY_AUTH`. `src/` sets none of them. The same 18 of its 19
  names are in 2.1.355 on both platforms, `CLAUDE_CODE_DECSTBM` in none.
- **A custom endpoint with no model pinned is now asked for `claude-opus-5-6`; when it
  answers 404, CC falls back to 5.5 by itself.** 2026-12-22, darwin-arm64, 2.1.355 beside
  2.1.353, a throwaway `HOME`, `ANTHROPIC_AUTH_TOKEN` and `ANTHROPIC_BASE_URL` at a stand-in
  that can answer `404 not_found_error` for chosen models, `claude -p hello`, 2 runs per
  row per build, every run with `Authorization: Bearer` alone:

  | model given | the endpoint lacks | 2.1.353 asks for | 2.1.355 asks for |
  | --- | --- | --- | --- |
  | none, or `--model opus` | nothing | `claude-opus-5-5` | `claude-opus-5-6` |
  | none, or `--model opus` | the 5.6 models | `claude-opus-5-5` | `claude-opus-5-6`, then `claude-opus-5-5`, answered |
  | `--model sonnet` | the 5.6 models | `claude-sonnet-5-5` | `claude-sonnet-5-6`, then `claude-sonnet-5-5`, answered |
  | `--model opus` | 5.6 and 5.5 | `claude-opus-5-5`, then `claude-opus-5` at high, answered | both, then `claude-opus-5` at high, answered |
  | `--model claude-opus-5-6` | the 5.6 models | that id twice, exit 1 | the same |
  | every slot pinned as the shim does | – | the pinned model | the same |

  So an alias falls back on both builds, a full id never. In the TUI (one run per case per
  build, no model, and `--model opus --effort high`) 2.1.355 drew "Switched to Opus 5.5
  because Opus 5.6 is not available", asked nothing and answered at the same effort. A
  refused id answered with a status other than 404 was not probed. With every slot pinned
  the requests differ only in the system prompt's list of newest models.
- **The account check's two models are still served, with the same headers.** 2026-12-22,
  the probe request above, one call each on one subscription account: `claude-fable-5` and
  `claude-sonnet-5` both answered 200, with the `7d` trio, `overage-status`, and on the
  Fable one the `7d_oi` trio; no `5h` bucket, as on the Ultra account above. New beside them:
  `anthropic-ratelimit-unified-usage-scopes`, a JSON text with the use of a Fable-like scope
  under `claimed` on the Fable call and under `others` on the Sonnet one. Its number and
  reset equal `7d_oi`'s, so a Sonnet call may now show the Fable use too (one pair of calls;
  that the scope is Fable's is inferred, not checked). Koloft does not read it.
- **Saved limit resets need a full-scope login; the token Koloft holds cannot read or use
  them.** Read 2026-10-13 from the 2.1.296 binary (`strings`): a hidden `/limit-reset`
  command reads resets from `GET /api/oauth/usage?cedar_ember=1&skip_spend=1` (blocks
  `cedar_ember` with `grants[]`, `resets_left`, `clears[]`, and `juniper_tide`) and spends
  one with `POST /api/organizations/{organizationUuid}/reset_rate_limits` (`{program,
  grant_id, request_id}`); both are skipped unless the token's scopes include
  `user:profile`, and a `CLAUDE_CODE_OAUTH_TOKEN` gets `user:inference` only. Measured
  the same day with one Koloft account's `setup-token` token: `GET /api/oauth/profile`
  answered 403 `oauth_scope_insufficient` (needs `user:profile` or `user:office`), so the
  organization id the claim's path needs is out of reach; the usage read answered 429
  twice and showed nothing. So a session Koloft starts — Assist's too — cannot use
  `/limit-reset` (inferred from the gate, not run). Where the narrow scope comes from,
  read from the 2.1.303 binary (`strings`, 2026-10-19): the authorize URL asks for
  `scope=user:inference` alone when the flow runs `inferenceOnly`, which the login
  command sets for `setup-token`; the full `/login` asks for `org:create_api_key
  user:profile user:inference user:sessions:claude_code user:mcp_servers
  user:file_upload`, plus `user:plugins` when the OAuth config's
  `PLUGINS_SCOPE_REGISTERED` is set. Whether any flag, variable or server setting widens
  the `setup-token` list: not probed.
- **The 5h window's reset time moves forward between probes** — the window is rolling.
  (Inferred, not checked.)
- **Remote Control refuses the long-lived token Koloft injects.** Measured 2026-10-01,
  CC 2.1.286, in a session the shim had launched with an account's
  `CLAUDE_CODE_OAUTH_TOKEN`: `/remote-control` answered "Remote Control requires a
  full-scope login token. Long-lived tokens (from claude setup-token or
  CLAUDE_CODE_OAUTH_TOKEN) are limited to inference-only…". So Claude's own phone remote
  does not work for a Koloft session. 2.1.339's changelog "Changed Remote Control to ask in
  the terminal before it turns on by default" drew no question at startup: 2026-12-08, CC
  2.1.339 linux-arm64, the e2e SSH lab image, tmux, a stand-in API, one fresh start on an
  env token and one on a saved login with only `user:inference user:profile` scopes; the
  only startup notice was "Auto mode is now Claude Code's default permission mode". A login
  with Remote Control rights was not tried. 2.1.340's "Fixed a message you type at startup
  being taken as your answer to the question about Remote Control" could not be probed: a
  session on an API key draws no Remote Control question (2026-12-09, CC 2.1.339 and
  2.1.340 darwin-arm64, the only startup notice was the same auto-mode line). A line typed
  the moment the logo drew and sent with CR 0.5 s later went as the first prompt on both
  builds (`UserPromptSubmit` got it, the model answered); Koloft itself hands a first task
  as a launch argument after `--` on this Mac, and types it on another machine (§18). A real login with Remote Control rights:
  not probed.
- **Model prices** (USD per million tokens, input/output, and context window): Fable 5.2
  $8/$40, 1M (cache read $0.20) — the default `fable` since CC 2.1.321 (changelog: "Added
  Claude Fable 5.2 (`claude-fable-5-2`), now the default Fable model — 1M context, $8/$40
  per Mtok with $0.20/Mtok cache reads"; the 2.1.322 binary names its tier
  `tier_8_40_cache_read_0_20` and `latest_per_family` `fable: "claude-fable-5-2"`,
  `strings`, 2026-11-10; its fast-mode price object, shared with `claude-mythos-5-2`, is
  $16/$80 with cache writes $20 (5m) and $32 (1h) and reads $0.40 — twice each standard
  figure, so the standard writes are the usual 1.25× and 2× input, $10 and $16); Fable 5.1
  $10/$50, 1M (cache read $0.25); Fable/Mythos 5 $10/$50, 1M; Opus 5.5 $4/$20, 1M
  (cache read $0.20); Opus 5 $5/$25, 1M; Opus 4.6–4.8 $5/$25, 1M;
  Opus 4.5 $5/$25, 200k; Opus 4/4.1 $15/$75, 200k; Sonnet 5 $2/$10, 1M (standard rates
  since CC 2.1.243); Sonnet 4.6 $3/$15, 1M; Sonnet 4/4.5 $3/$15, 200k; Haiku 4.5 $1/$5,
  200k. A 5-minute cache write costs 1.25× input and a one-hour cache write 2× input
  (2026-10-24, CC 2.1.310, two `claude -p --output-format json` runs on a Koloft
  account, three requests: every cache write was `ephemeral_1h_input_tokens`, none 5m;
  CC's own `total_cost_usd` matched 2× input on them to the cent, and the transcript's
  `message.usage.cache_creation` carries the same split). A cache read costs 0.10×
  input, as ccusage applies it — except the rows whose cache read is their own
  figure: Fable 5.2 $0.20 (above), Fable 5.1 $0.25, Opus 5.5 $0.20, Sonnet 5.5 $0.10 (Anthropic's pricing page,
  fetched 2026-10-11, which also gives Haiku 5.5 $0.01, the plain 0.10×). Sources (2026-07): the Anthropic model catalog (through the
  local claude-api skill reference) for current families, Anthropic's public pricing
  page for older Opus/Sonnet, and the Sonnet 5 change noted against CC 2.1.243. The Opus
  5 and Opus 5.5 rows: the same skill's catalog (cached 2026-06-24), read 2026-09-24.
  Transcripts on the dev Mac (sweep 2026-09-24) record `message.model` values
  `claude-opus-5` and `claude-opus-5-5`, bare, with no date suffix. **Sonnet 5.5
  (`claude-sonnet-5-5`) $2/$10, 1M, cache read $0.10** — CC 2.1.296 changed its own
  `/cost` and status-line figure from $0.20 to $0.10 (changelog, read 2026-10-11), and
  Anthropic's pricing page said $0.10 the same day; the claude-api skill's catalog
  (cached 2026-10-06) still says $0.20.
  **Haiku 5.5 (`claude-haiku-5-5`) $0.10/$0.50, 1M**, the default `haiku` alias since
  CC 2.1.293 (so the §9 one-shot title runs on it); prompts over 100K tokens cost
  $0.50/$2.50 (changelog and the skill's catalog), a tier Koloft does not apply — it
  prices every token at the short-prompt rate (Codex's long-context tier, CODEX§13, is
  applied per request; this one is not). Both bare ids were in transcripts on the dev Mac on 2026-10-11
  (17 and 5 records).
  **Opus 5.6 (`claude-opus-5-6`) $4/$20, 1M, cache read $0.20, and Sonnet 5.6
  (`claude-sonnet-5-6`) $2/$10, 1M, cache read $0.10** — the default `opus` and `sonnet`
  on most plans since CC 2.1.354. Input, output and window: the 2.1.354 changelog ("Added
  Claude Opus 5.6 (`claude-opus-5-6`) … 1M context, $4/$20 per Mtok"; "Added Claude Sonnet
  5.6 (`claude-sonnet-5-6`) … 1M context, $2/$10 per Mtok"). Anthropic's pricing page gives
  the same input and output, the cache reads (0.05× input on both, as on the 5.5 models),
  the usual 1.25× and 2× cache writes ($5 and $8; $2.50 and $4) and no long-prompt tier;
  the claude-api skill's catalog (cached 2026-12-10) agrees on the cache reads. All read
  2026-12-22. The bare Opus id was in transcripts on the dev Mac that day; the Sonnet one
  was not yet.

Evidence: probe edge shapes curl-verified 2026-08-17; latency measured 2026-08-19–20;
classifier fallback seen 2026-08-20. Koloft dependents:
`src/agents/claude/main/claudeAccountProbe.ts` (marked `CC§7`; its parse rules are this section),
`src/agents/claude/main/claudeAccountPicker.ts`, `src/shared/accountUsage.ts`, the shim's inject section
in `src/agents/claude/main/claudeShim.ts` and `accountEnv` in `src/agents/claude/main/claudeAccountEnv.ts` (the remote
launch pins the same six slots and the same FORCE flag); pinned by `usageProbe.parse/score`, `accountPicker`,
`accountUsage` unit suites and `test/e2e/multi-account.spec.ts`.

## §8 The Stop hook's task list, and what "running" means to CC

- **`Stop` / `SubagentStop` payloads carry `background_tasks`** — every registered
  task with `status ∈ {running, pending}` whose `isBackgrounded` is not `false`
  (the filter, read from the 2.1.261 binary) — and `session_crons`. Each entry is
  `{id, type, status, description}` plus `command` (shells), `agent_type`
  (subagents), `server`/`tool` (MCP), `name` (workflows). **`type` is a friendly
  label**: `shell`, `subagent`, `teammate`, `monitor` (MCP / live-update watchers,
  and since 2.1.329 a Monitor's script — see below),
  `workflow`, `MCP task`, `cloud session`, `dream`, `auto-mode scan`. Nothing in the
  payload says whether a task is idle or ambient — the SDK stream's `ambient` flag
  ("hosts should exclude them from activity indicators") is not forwarded to hooks.
  The `background_tasks` builder in 2.1.325 is the same as 2.1.323's once short names
  are evened out (`strings`, 2026-11-14, darwin-arm64 and linux-arm64); the 2.1.325
  changelog's "Fixed sessions showing as waiting for input when a finished pull request
  only needed your own review or merge" was not found in this payload (not located in
  `strings`; not probed with a real pull request).
- **A `/loop` wakeup shows up in `session_crons`.** Measured 2026-09-23 on CC 2.1.281,
  in a tmux run with a Stop hook that saved its input. `/loop <prompt>` ended its turn
  with `"session_crons":[{"id":"8044b6e3","schedule":"4 15 * * *","recurring":false,
  "prompt":"/loop …"}]` and `"background_tasks":[]`, in compact JSON. So a session
  whose last turn-end carried a non-empty `session_crons` will wake itself up, even
  though it looks idle. 209 sessions on the dev Mac had called `ScheduleWakeup`.
  Read from the 2.1.328 binary (`strings`, darwin-arm64, 2026-11-19): the hook schema
  describes `session_crons` as "Session-scoped cron tasks (CronCreate, ScheduleWakeup,
  /loop) that will wake this session later. Empty array when none are scheduled", each
  entry built as `{id, schedule: <cron expression>, recurring (false for a one-shot
  wakeup whose cron encodes its single fire time), prompt}`, the prompt capped at 1000
  characters with a `… [+N chars]` marker. No duration or next-fire time is in it. A
  recurring `CronCreate` was run live on 2.1.346 (the `/clear` entry below).
- **A subagent's own background shell is in its `SubagentStop` list, not in the main
  session's `Stop` list.** Measured 2026-10-08 on CC 2.1.294 (`claude -p`, temp HOME,
  both hooks saving their input): a subagent that started `sleep 120` with
  `run_in_background: true` and returned fired `SubagentStop` with
  `background_tasks: [{"type":"shell","status":"running","command":"sleep 120",…}]`, and
  the main `Stop` right after carried `[]`. The main transcript's `<task-notification>`
  for such a subagent says `<status>completed</status>` with the note "This agent
  stopped with background work of its own still running … the result below may be
  interim" (seen in a real interactive run the same day). Whether interactive mode's
  `Stop` lists it is inferred from that run, not probed.
- **The Bash tool refuses a long leading `sleep`.** Read from the 2.1.294 binary
  (`strings`): when a command's first part matches `^sleep\s+<n>\s*$` and `<n>` is at
  least a threshold (a minified constant, not read), the call is refused with "standalone
  sleep <n>" or "sleep <n> followed by: …", and the model is told to use Monitor or
  `run_in_background`. Seen the same day: a subagent told to run `sleep 300` in the
  foreground was refused, and one left free to choose ran it in the background instead.
  `perl -e "sleep 300"` does not match the check. Up to 2.1.309 this refusal, the
  Monitor tool and plugin monitors sat behind the server flag `tengu_amber_sentinel`
  (default off, so off wherever the flag never arrives — inferred, not checked);
  2.1.310 dropped that flag from all of them, the changelog's "Monitor … when telemetry
  or nonessential traffic is disabled; long foreground sleeps are now blocked there
  too". The regex `^sleep\s+(\d+(?:\.\d*)?)\s*$` and the "Blocked: …" text are the
  same (`strings`, 2026-10-25, not run).
  Since 2.1.349 the refusal is gone. 2026-12-17, `-p` with an API key (first party), a
  stand-in Messages API, one run each: 2.1.348 refused `sleep 200 && echo hi > f.txt`
  (`Blocked: sleep 200 followed by: echo hi. …`) before any hook fired; 2.1.351 ran it and
  moved it to the background at its timeout (§28).
- **An idle teammate is still `running`**. CC's own activity checks use
  `status === 'running' && !isIdle`; hooks never see `isIdle`. On disk the idle edge
  is a user record in the lead's transcript — `Another Claude session sent a
  message: <teammate-message teammate_id="…"> {"type":"idle_notification","from":"…"}`
  (the only message type seen, 127 of 127) — and teammates write their own
  transcripts under `<sid>/subagents/agent-<agentId>.jsonl` with a sibling
  `.meta.json` (`taskKind: 'in_process_teammate'`). ⚠️ A teammate's task id in the
  payload (`t…`) is NOT its agent id; a background Agent's task id (`a…`) IS the
  `agent-<id>.jsonl` name. `~/.claude/teams/<team>/config.json` has no status field.
- **What works in the background goes on while a question of the same turn is open, and only
  the transcripts tell.** Measured 2026-12-28 on CC 2.1.358, darwin-arm64: the TUI in a
  Python pty, scratch `HOME` and `CLAUDE_CONFIG_DIR`, bypass mode, a fake Messages API, hooks
  on 14 events saving their input, nobody answering the question for 22–70 s; 1 run per case.
  The background call and `AskUserQuestion` came in one reply, or the question in the next.
  - An Agent (`run_in_background: true`) took all its steps, each a model request and a Bash
    call, under the open question. The main transcript got its ack at once, then nothing about
    it until its end: a `queue-operation` `enqueue` with the `<task-notification>`, the
    question still open. No `Stop` came, so no `background_tasks` list but the one in the
    helper's own `SubagentStop`. Between two Bash calls `claude` had no child process for it.
  - A Workflow's agent and a teammate (`CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`) went on the
    same way. The Workflow's ack holds `taskId` (`w…`) and `runId`, no `agentId`. The teammate
    got no notification at its end, only `SubagentStop` and `TeammateIdle`.
  - A Monitor's script stayed a tool shell of `claude` to its end; each event and the end were
    `enqueue` lines.
  - **The last line of a helper's own transcript says whether it goes on.** While it works: a
    `user` line (its prompt, a tool result), or an `assistant` line with `stop_reason:
    "tool_use"`, the text before a call included. Finished, all three kinds: `assistant`,
    `stop_reason: "end_turn"`, about 70 ms before the notification's own time. Ended by an API
    error (400): `assistant`, `stop_reason: "stop_sequence"`, `isApiErrorMessage: true`, and a
    `failed` notification. Stopped with `TaskStop` before the question: a `user` line
    `[Request interrupted by user]`, and a `killed` one. A helper whose model never answered
    (52 s watched) wrote nothing after its last tool result, and no hook came.
  - Not run: a cloud agent, a Monitor on a web socket, an MCP task, the Linux build.
  Koloft dependents: `theHelperGoesOnAfter` and `aHelperWorks` in
  `src/agents/claude/main/sessionTracker.ts`, which keep such a session from going to sleep.
- **A Monitor's script is reported as `type: 'shell'` up to 2.1.328 and as
  `type: 'monitor'` since 2.1.329** (it is a `local_bash` with `kind: 'monitor'`;
  up to 2.1.328 the label map flattened that). Up to 2.1.328 its transcript ack —
  `toolUseResult: {taskId, timeoutMs, persistent}` — or a `Monitor event` notice is the
  only way to tell it from a background command. Since 2.1.329 the entry says so
  itself, under the same `b…` task id the ack's `taskId` carries; MCP and live-update
  watchers, also `type: 'monitor'`, have ids starting `m` or `s` (the id split is from
  the probe report, not rechecked here). A background Bash stays `type: 'shell'` on
  both. Measured 2026-11-20, CC 2.1.328 and 2.1.329: the interactive TUI driven
  through a pty against a fake Messages API, scratch `HOME`, the Stop hook's stdin
  saved as is: the same Monitor call came back as `{"id":"bu8j8sul4","type":"shell",
  "status":"running","description":"probe watcher","command":"perl -e 'sleep 400';
  echo done"}` on 2.1.328 and `{"id":"b8qhp2tne","type":"monitor",…}` on 2.1.329.
  The 2.1.329 changelog: "Changed Stop and SubagentStop hooks to list a Monitor's
  script as monitor, not shell, in background_tasks". Not probed on 2.1.329: a
  plugin's `monitors.json` monitor. A Monitor is still listed as `type: "monitor"` on
  2.1.330 (2026-11-21, the same probe beside 2.1.329):
  `{"id":"bfvrobm6z","type":"monitor","status":"running",…}` with
  the same fields, the ack's `taskId` the same `b…` id, and a background Bash beside it
  still `type: "shell"`. Not probed on 2.1.330: the Stop of a turn a Monitor event woke,
  and a plugin's monitor.
  **A Monitor the model arms always has a deadline since 2.1.271**: at most 30 minutes
  (10 in a single-prompt `-p` run), then CC tells the model to re-arm it — the
  changelog says this replaced the no-timeout persistent option. The 2.1.276 binary
  still carries `Timeout deadline in milliseconds (0 when persistent)` and describes a
  plugin's `monitors.json` monitors as persistent (`strings`, 2026-09-18), so the ack
  shape survives and `timeoutMs: 0, persistent: true` can still show up for a plugin's
  monitor, never for a model-armed one (changelog claim plus binary strings; no live
  run measured). Measured on-machine before the change (2.1.261): one session reported
  `background_tasks` of length 1 at all 50 of its turn-ends (five persistent Monitors),
  another 12–24 (43 idle teammates + two `python3 -m http.server`).
- **Every Bash tool call — foreground or background — is a `zsh -c source
  …/shell-snapshots/… && eval …` child of claude whose stdout (fd 1) is
  `<scratch>/tasks/<id>.output`** (`lsof` shows the shell and every descendant
  holding it; the file outlives the task, the descriptor does not). So "is
  background shell `<id>` alive" has an exact OS answer, and a tool shell holding an
  output file the Stop list does not name is a FOREGROUND call in flight. One
  `bun listen.ts` was found 11.5 h into its run holding no listening socket.
- **A background subagent's FOREGROUND Bash call is a tool shell of the MAIN claude, in
  the main session's `tasks/` folder, under an id of its own.** Measured 2026-11-08 on
  CC 2.1.319, interactive, in a Koloft tab, 1 run: a background Agent ran
  `perl -e 'sleep 150'` in the foreground. While it ran, `ps` showed its
  `zsh -c source …/shell-snapshots/… && eval …` shell as a direct child of the main
  `claude`, and `lsof` put fd 1 of the shell and of `perl` on
  `<scratch>/<main session id>/tasks/b<…>.output`: a shell-style `b…` id, not the
  agent's `a…` id, which no Stop list names. The subagent's transcript never wrote that
  id, during the call or in its tool result after. So the process table cannot
  tie such a call to the agent that made it; it only shows that some foreground call
  is in flight. Other foreground tools and other builds are not probed yet.
- **On Linux the same tool shell shows in `/proc`, with no `lsof`.** Measured 2026-11-08 on
  CC 2.1.319 (linux-arm64), interactive in tmux inside the e2e SSH lab image (Debian
  bookworm slim, no `lsof` installed), as a normal user, the model a fake Messages API
  answering one Bash call; 1 run. A FOREGROUND `perl -e 'sleep 40'` ran as
  `/bin/bash -c source ~/.claude/shell-snapshots/… && … eval …`, a direct child of
  `claude`, and `readlink /proc/<pid>/fd/1` of that shell and of `perl` both gave
  `/tmp/claude-<uid>/<cwd slug>/<session id>/tasks/b<…>.output`.
  `find /proc/[0-9]*/fd/1 -maxdepth 0 -lname '*/tasks/*.output' -printf '%l\n'` listed
  exactly those two in 2 ms with about 20 processes in the container, and took 6–24 ms
  over three runs with 1015 processes; Koloft's whole machine heartbeat with it took
  10–22 ms. A process left holding such a file that is not a tool shell (a stray
  `perl … > …/tasks/b….output &`) differs from the tool shell by its command line,
  which lacks `shell-snapshots`, and by not being a child of `claude`. A bare `sleep 40` was refused by CC itself ("Blocked: standalone sleep 40"),
  so a probe needs another long command.
- **On a macOS machine reached over SSH, `ps` and `lsof` find the same tool shell.**
  Measured 2026-11-12 on CC 2.1.322 (darwin-arm64) in a throwaway tart VM of macOS 27.0
  (26A428), signed in over SSH as its only user, the model a fake Messages API answering
  one Bash call with a FOREGROUND `perl -e 'sleep 150'`; 1 run with `claude -p` and 1
  interactive (`ssh -tt`). Each time the call ran as `/bin/zsh -c source
  <config dir>/shell-snapshots/… && … eval …`, a direct child of `claude`, and from a
  plain non-interactive `sh` over SSH, `ps -axww -o pid= -o command=` showed that whole
  command line and `lsof -a -p <pid> -d 1 -Fn` gave
  `/private/tmp/claude-501/<cwd slug>/<session id>/tasks/b<…>.output` for the shell and
  its `perl`. The `perl` child's `ps` line lacks `shell-snapshots`, as on Linux. Koloft's
  whole machine heartbeat took 39–62 ms with that scan against 21–26 ms without it, with
  about 490–540 processes in the VM; on the dev Mac (about 750 processes) 55–63 ms
  against 23–31 ms: `ps -axww` about 25 ms, `lsof` on one pid about 15 ms.
- **A command that sends its own output to a file moves the tool shell's fd 1 off
  `tasks/<id>.output`; the shell keeps the output file only on a saved descriptor of 10 or
  more.** Measured 2026-12-07 on CC 2.1.339, macOS 27.2, in a Koloft tab: a background Bash
  `for i in 1 2; do sleep 120; done > <scratch>/loop.log 2>&1` ran as the usual
  `/bin/zsh -c source …/shell-snapshots/… && … eval '…'` child of claude, with no subshell in
  between; `lsof -a -p <shell> -Ffn` put fds 1 and 2 on `loop.log` and fds 12 and 14 on
  `<scratch>/<session id>/tasks/<id>.output`. A loop, a `{ …; }` group or any other compound
  command redirected as a whole is run by the shell itself, which redirects its own fds
  for the time it runs. Bare shells, not run by CC, with fd 1 on a `tasks/*.output`: zsh 5.9
  `{ sleep 20; } > log 2>&1` kept it on fds 11 and 13, macOS `/bin/bash` 3.2 a redirected
  `for` loop on fds 10 and 11, and Debian bookworm's bash 5.2 (the lab image's shell, in
  Docker) on fds 10 and 11, seen in `/proc/<pid>/fd`. A subshell such a loop forks keeps
  the same command line and the saved fds; a file the loop reads from (`done < f`) sits on
  fd 0; a shell that already holds fds 10–29 saves on 30 and 31. In that container with
  about 1050 processes (50 of them holding 200 fds each), `find /proc/[0-9]*/fd
  -maxdepth 1` keeping fd 1 and fds of 10 or more by name took 20–38 ms (three runs),
  against 15–16 ms for fd 1 and fds 10–19 named one by one (a glob ten times as long, that
  a host with thousands of processes can push past the argument limit), 4–5 ms for fd 1
  alone, and 6–7 ms for `grep -ls` over every `/proc/*/cmdline` first and then only those
  shells' fds (not kept: one process stuck in the kernel can hold a `cmdline` read).
- **A command that starts with `exec` keeps its place but not the tool shell's command
  line.** Measured 2026-12-25 on CC 2.1.358, macOS 27.2, in Koloft tabs, with `run_in_background`:
  `exec sh jobs.sh` showed in `ps` as `sh …/jobs.sh`, and `exec perl -e 'sleep 400'` as `perl -e
  sleep 400`, with no `shell-snapshots` and no `eval`. Each was still a direct child of `claude`,
  led its own process group (pgid = pid) and had fds 1 and 2 on `<session id>/tasks/<id>.output`.
  `exec perl … > log 2>&1` was such a child too, but no descriptor of it named the task (fd 0
  `/dev/null`, fds 1 and 2 the log) and no `CLAUDE*`, task or tool variable showed in
  `ps -Eww`, so nothing ties that process to its task id. Every child of the ~20 `claude`
  processes there, sampled every 30 ms for 60 s: tool shells, hooks, the status line and CC's
  own `git` helper each led a group of their own; `caffeinate` sat in `claude`'s. So a group of
  its own does not tell a command from a hook; the output file it holds does.
- **On Linux `exec … > log 2>&1` hides a command the same way, and CC's transcript says at once
  that it ended.** Measured 2026-12-26 on CC 2.1.358, linux-arm64 (the e2e lab image, user
  `node`, no network), the TUI in a python pty, scratch `HOME`, a fake Messages API, hooks on
  Stop, SubagentStop and UserPromptSubmit, `/proc` read every 0.2 s, 1 run per case. The program
  was a child of `claude`, led its own group, had fds 1 and 2 on the log and no descriptor on
  `tasks/`; its environment names the session (`CLAUDE_CODE_SESSION_ID`), never the task.
  `perl …; exec perl … > log 2>&1` held the output file until its `exec`, then the same pid held
  it no more. The Stop hook listed every such command as `running`. Within 0.15 s of the end the
  MAIN transcript had a `queue-operation` `enqueue` with the task's `<task-notification>`: for a
  plain command and an `exec`'d one, ended by itself, with exit 3 or by `kill -TERM -<pgid>`
  (`failed`), at an idle prompt, 0.3 s after the Stop, in the middle of a turn (the `attachment`
  came with the next tool result), while a question was open, after an Esc, and for a helper's
  command. An `x` in `/tasks` gave the same line with `killed`, and no turn and no Stop after
  it. Only `TaskStop` wrote no notification: its result record, with `toolUseResult.task_id`, is
  all there is, in the helper's own transcript when a helper called it. After `/clear` a plain
  and an `exec`'d command both ran on: the first Stop with the new session id listed them under
  their old task id, the plain one kept the output file it had opened before, and the end notice
  went to the new transcript.
  Census the same day over 30 days of transcripts on the dev Mac: of 6,690 background commands
  of main sessions 6,302 had a terminal notification, 379 only a `TaskStop` result, and in the
  other 9 the transcript stopped within 10 minutes of the start; of 1,104 of helpers 989 had
  theirs in the main transcript, 113 were stopped by the helper, 2 still ran.
  Koloft believes the Stop list on this until the transcript says otherwise: a build that ended
  a command without a word would keep its row on running until the next Stop.
- **`claude` itself opens its tasks' output files, but only to read; a command writes its
  own.** Measured 2026-12-25 on CC 2.1.358, macOS 27.2: `lsof -Ffan` on every `claude` and its
  children, every 0.2 s for 35 s. Each of 314 sightings of a `tasks/*.output` in a `claude` was
  a descriptor of 10 or more with access `r`; every tool shell and `exec`'d command had fds 1
  and 2 with access `w`. On Linux the access shows as the mode of the `/proc/<pid>/fd` link
  (`l-wx------`), which `find -perm -200` reads (Debian bookworm, the lab image).
  Koloft tells a running command from `claude`, and from a program left behind by an ended tool
  shell, by this: a `claude` that kept those files open for writing would hide its commands.
- **Age does not tell a server from long work.** Census 2026-09-23 over every
  transcript on the dev Mac: of 2244 background shells with a start and an end, 88 ran
  ≥30 min. About 28 were servers (`npm run dev`, `next start`, `port-forward`); at
  least 25 were work (`until ! pgrep vitest…` waits, `npx playwright test`, gate
  scripts). CPU does tell them apart: over 60 s an idle `python3 -m http.server` used
  0.01 s of CPU per minute, while a test run uses tens of seconds per minute. A busy
  emulator (qemu) also used 24.5 s per minute, so it reads as work too.
- **A test run is not always busy on CPU, but it keeps printing.** Measured 2026-10-25,
  CC 2.1.310, macOS 27.0: a background `npx playwright test` of four Koloft e2e specs
  (65 tests, 7.4 min, Electron relaunched per test and listening on 127.0.0.1 through
  `--remote-debugging-port=0`) was sampled every 5 s. Over three 2-minute windows its
  tree used 23.7, 4.3 and 2.7 s of CPU per minute, counting programs that had exited
  (PLATFORM§3); summing only the live ones gave −0.7, 0.9 and 1.1. A second run gave
  27.3, 4.5 and 2.2 (live only: −1.7, 0.7, 0.7), and its output file grew in all three
  windows, by appending: the whole run's lines were still in it at the end.
- **A test run can sit fully quiet for longer than a window, but once it has listened it
  is seen starting programs sample after sample; an idle server starts none, and a
  reloading one starts one per edit.** Measured 2026-12-03, CC 2.1.336,
  macOS 27.2: a background `npx playwright test test/e2e/cron.spec.ts --reporter=line >
  <file> 2>&1; tail -40 <file>` (67 tests, 16.5 min, Electron relaunched per test) sampled
  every 5 s with Koloft's own `inspectTaskProcs` over 940 of its 985 s. Its `tasks/*.output`
  stayed 0 bytes the whole run (the output went to `<file>`), and one 2-minute window used
  0.3 s of CPU per minute with no new program and no growth in any file: one test waiting
  about 145 s for the app to go idle. Every other window used 3.6–15.9 s per minute, and in at
  least 132 samples a program appeared under the shell after it had first listened; the longest
  gap between two such samples was 150 s. The third such sample came 15 s in, and from a
  minute in to the end every 5 minutes held at least 15 of them, through the wait too.
  Some of its samples had nothing listening. Four idle servers (`npm run dev` of vite and
  `vite build && vite preview`, sampled from a few seconds after launch, already
  listening; `python3 -m http.server` and vite, sampled once up) over three 2-minute
  windows each: no program started after the shell first listened, 0–40 ms of CPU per
  minute. A background `node --watch server.js` (listening) whose file was edited twice
  15 s apart showed each restart in one 5 s sample only: a new child and one printed line,
  10 ms of CPU, then nothing new for the 4 minutes after. In the 14 days of transcripts
  on the dev Mac, 741 background test runs: 293 sent their output to a file, 33 through a
  pipe (`| tail`), and both leave `tasks/*.output` empty until the end.
- **A background subagent's own background shell stays in the MAIN session's Stop list
  after the subagent ends — in interactive mode.** Measured 2026-10-08 on CC 2.1.295,
  interactive TUI driven through a pty, with Stop/SubagentStop hooks that saved their input:
  the subagent ran `perl -e "sleep 100"` with `run_in_background` and returned at once. Its
  SubagentStop listed the shell (`{"id":"b3u7bx7sz","type":"shell","status":"running",…}`);
  the main session's next Stop listed the same id, and the shell was a `zsh -c … eval` child
  of the main claude with fd 1 on `<scratch>/tasks/b3u7bx7sz.output` — the same shape as a
  main-thread background shell. When it ended, the subagent woke (another SubagentStop), then
  the main session took one more turn whose Stop listed `[]`. The same on 2.1.310 and
  2.1.311 (2026-10-27, the same rig with python `pty.fork`, haiku,
  `--dangerously-skip-permissions`, scratch `CLAUDE_CONFIG_DIR`, hooks on Stop,
  SubagentStop, UserPromptSubmit and Notification; 1 run per build): three main Stops for
  one typed prompt, each wake-up turn also firing `UserPromptSubmit` with a `prompt` that
  starts with `<task-notification>`, and every main Stop followed about 1.5 s later by a
  SubagentStop with `agent_type: ""` and no transcript on disk. No periodic SubagentStop
  came on either build, here (100 s) or during a subagent's 70 s Bash call, so the
  2.1.311 changelog's "`SubagentStop` hooks running about twice a minute for each running
  subagent" was not reproduced; what triggered it is not probed yet. In the terminal a
  main-thread subagent always runs in the background, so a foreground one cannot be
  measured there. A `claude -p` run on 2.1.294 (issue #382) listed `[]` at the main Stop
  instead; whether the difference is the mode or the version is not probed yet.
- **A subagent's transcript grows after a main Stop that names only its shell, not the
  subagent.** Measured 2026-11-15 on CC 2.1.325, interactive, the same kind of rig (python
  `pty.fork`, haiku, `--dangerously-skip-permissions`, scratch `CLAUDE_CONFIG_DIR`, hooks
  saving Stop, SubagentStop and UserPromptSubmit), 1 run of 150 s: a background Agent ran
  three foreground `perl -e "sleep 6"` calls, then started `perl -e "sleep 25"` with
  `run_in_background` and returned. While it ran, the main Stop listed
  `subagent:<a…>:running`. After it returned, the next main Stop listed only
  `shell:<b…>:running`. When that shell ended, 22.7 s later, `agent-<a…>.jsonl` grew
  (the subagent woke); 1.7 s later its SubagentStop fired and, 0.04 s after that, the
  main session started a turn from the `<task-notification>`, whose Stop listed `[]`.
  Nothing grew after that Stop.
- **The same on 2.1.341, and the main session can stop that shell itself with `TaskStop`.**
  Measured 2026-12-10 on CC 2.1.341 (darwin-arm64), interactive TUI in a python pty, scratch
  `HOME` and `CLAUDE_CONFIG_DIR`, a fake Messages API (`apiKeyHelper`, no account) scripting
  both threads, hooks saving Stop, SubagentStop, UserPromptSubmit and PostToolUse; 1 run. A
  background Agent started `perl -e 'sleep 900'` with `run_in_background` and returned. Its
  SubagentStop listed `subagent:<a…>:running` and `shell:<b…>:running`; the main Stops that
  followed listed `subagent:<a…>:running`, then only `shell:<b…>:running`. Then the main
  thread called `TaskStop {task_id: "<b…>"}` (the tool is deferred: it is not in the request's
  `tools`, yet a direct call ran). Its PostToolUse `tool_response` was `{"message":
  "Successfully stopped task: <b…> (perl -e 'sleep 900')", "task_id": "<b…>", "task_type":
  "local_bash", "command": "perl -e 'sleep 900'"}`, and `perl` was gone. The helper woke
  (one more SubagentStop, the main Stop listing it running), then the main session took a
  turn from its `<task-notification>`, whose Stop listed `[]`. A real model asked to check
  such commands (§40) found `TaskStop` through `ToolSearch` and stopped a helper's shell the
  same way.
- **A background command killed from outside CC ends as failed, exit 144, and wakes its
  thread for one turn; the shell's process group must go, not the shell alone.** Measured
  2026-12-10 on CC 2.1.345, darwin-arm64 (interactive TUI in a python pty) and linux-arm64
  (the e2e Docker ssh lab image, user `node`, no network), scratch `HOME` and
  `CLAUDE_CONFIG_DIR`, a fake Messages API, hooks saving Stop, SubagentStop,
  UserPromptSubmit, PostToolUse and PostToolUseFailure; 1 run per case. The tool shell of a
  `run_in_background` Bash (`zsh -c` on the Mac, `/bin/bash -c` on Linux, its command line
  naming `shell-snapshots`, a child of `claude`) leads its own process group and holds
  `<session id>/tasks/<task id>.output` open as stdout. `kill -TERM` of that shell's pid
  alone left its `perl -e 'sleep 900'` child alive, adopted by init, though CC still called
  the task failed; `kill -TERM -<pgid>` took both within 2 s. A main-session command: 35–50
  ms later a UserPromptSubmit `<task-notification>` with `<status>failed</status>` and
  `Background command "<description>" failed with exit code 144`, inside a system-reminder
  "[SYSTEM NOTIFICATION - NOT USER INPUT]", then one turn whose Stop listed `[]`. A helper's
  (a background Agent's) command: the helper got that notice after ~50 ms, its SubagentStop
  listed only `subagent:<a…>:running`, then the main session got the helper's
  `<status>completed</status>` notification and took one turn, Stop `[]`. A helper's tool
  shell is a child of `claude` too and writes `<main session id>/tasks/<task id>.output`, the
  main session's folder, with the task id the main Stop lists. The script Koloft runs
  (`STOP_TOOL_SHELL`, taken from the source as built) given that pid, the main session id
  and the task id answered 0 and gave the same, main and helper, Mac and Linux (1 run each).
  Not probed: whether a real model starts the command again after reading "exit code 144".
- **CC's own "check-in" on a quiet background command is not on in a normal session.** The
  2.1.341 binary holds the text "This is a check-in, not a completion. The command may be
  working quietly, or it may be hung …" with `task_local_shell_quiet_checkin` and the flag
  name `tengu_silent_heron` (`strings`, 2026-12-10; the code around them was not read); the
  changelog names such check-ins only for `/goal` (`CLAUDE_CODE_GOAL_CHECKIN_MINUTES`, 30
  minutes). Not one of the transcripts on the dev Mac holds that text (`rg`, 2026-12-10), so
  nothing tells a session that a background command of its own has sat quiet for hours.
- **In auto mode one subagent report costs the main session two turns, and every later
  wake of a background agent one more.** Measured 2026-10-27 on CC 2.1.310 and 2.1.311,
  the rig above with `--permission-mode auto`, 1 run per build per case. Only auto-mode
  subagents are told to report through `SubagentHandback` (6 of 6 auto transcripts, 0 of
  4 bypass ones); the report reaches the main session as a user record `Another Claude
  session sent a message: <agent-message from="<agentId>"> [Subagent hand-back] …` and
  starts a turn, then the `<task-notification>` for the same agent starts a second one (4
  main Stops for a subagent that started a 100 s background shell and returned, against 3
  in bypass mode). A subagent that armed a Monitor ticking every 20 s was woken by each
  tick; answering without calling `SubagentHandback` again, it got `[handback-send-enforce]`
  up to three times (SubagentStops with `stop_hook_active: true`), then the main session
  was told it "ended without a final report" — one main turn per tick, 6 main Stops in
  all, on both builds. So the 2.1.311 changelog's "background agents in auto mode that
  wait on their own shells starting a new main conversation turn on every wake" did not
  change this shape; the exact case it fixed is not probed yet (a subagent blocked in a
  foreground `until ! pgrep …` loop was never woken on either build). Koloft never passes
  `--permission-mode auto`, but a tab launched with no permission flag starts in auto
  mode wherever it is Claude Code's default (§14, 2026-11-05; a scratch config folder on
  2.1.318 and 2.1.319 did the same, 2026-11-07), and a person can switch a tab into it;
  each such turn ends with a Stop like any other.
- **`Notification` payloads carry no task list** (124 "Claude is waiting for your
  input" nudges, none with `background_tasks`), and `-p` mode exits with a background
  shell still running, firing one Stop. 2.1.311 changed the keep-alive wait around
  `session_keepalive_background_wait` (`strings`, 2026-10-27, not run): when every
  background task is a `local_bash` and no command or wake-up is queued, it now waits
  quietly for a message instead of waking every 100 ms, unless
  `CLAUDE_CODE_DISABLE_QUIET_BACKGROUND_WAIT` is set; the "Waiting for background work
  to finish… Ctrl+C" text is in both builds, so whether `-p` still exits here is not
  probed yet.
- **A permission Notification's `message` contains "permission"** — "Claude needs your
  permission to use Bash" (undated note), "Claude needs your permission" (2.1.281,
  below). That some carry "approval" instead is inferred, not checked.
- **A Notification is NOT always one of those two: its input carries a
  `notification_type`, and a hook's `matcher` filters on it.** The 2.1.281 binary
  lists the types `permission_prompt, idle_prompt, auth_success, elicitation_dialog,
  agent_needs_input, agent_completed, elicitation_url_dialog,
  worker_permission_prompt, push_notification, computer_use_enter, computer_use_exit,
  quota_auto_resume_fired, …` — most are not a turn end. Measured 2026-09-23 on CC
  2.1.281 in a tmux run with `--settings`: a permission prompt fired
  `{"message":"Claude needs your permission","notification_type":"permission_prompt"}`,
  the 60 s nudge fired `{"message":"Claude is waiting for your
  input","notification_type":"idle_prompt"}`; both reached a hook with
  `"matcher":"permission_prompt|idle_prompt"`, and neither reached one with
  `"matcher":"auth_success"`. That `worker_permission_prompt` and `elicitation_url_dialog`
  also mean the run waits on the person is read from their names only; their payloads
  are not measured. On 2.1.336 and 2.1.337 (`strings`, 2026-12-05, darwin-arm64) the
  list is the same 17 types: the twelve above, then `quota_auto_resume_stale,
  quota_auto_resume_disabled, model_refusal_fallback, auth_storage_failure,
  plugin_notification`. 2.1.337 only holds back `idle_prompt` while a background
  subagent waits on a Monitor or a not serve/watch command it started after the idle
  mark (read, not run; the changelog: "Fixed the 'Claude is waiting for your input'
  notification firing while a background subagent waits on its own command or monitor").
  On 2.1.351 beside 2.1.348 (`strings`, 2026-12-17) each name Koloft's matcher lists is
  in both builds (`permission_prompt` 12/12, the other four 1/1), and a set diff of every
  name ending `_prompt` or `_dialog` removes none and adds none that reads as a new type
  (`large_prompt`, `auto_large_prompt`, `web_fetch_provenance_no_prompt`,
  `tengu_web_fetch_provenance_prompt`).
  `agent_needs_input` was seen once, from auto mode's billing notice on 2.1.340 and
  2.1.341 (§12, 2026-12-10); Koloft's matcher does not list it (issue #3269).
  On 2.1.353 beside 2.1.352 (2026-12-19, the session of the §1 bullet for 2.1.353, two
  runs each, an `apiKeyHelper` key, so not a claude.ai account) the two Notifications read
  the same: `{"message":"Claude needs your permission","notification_type":
  "permission_prompt"}` and `{"message":"Claude is waiting for your input",
  "notification_type":"idle_prompt"}`, keys `session_id, transcript_path, cwd, prompt_id,
  hook_event_name, message, notification_type`, no `title`. With Koloft's launch env (no
  `TERM_PROGRAM`) neither build wrote an OSC 9, 777 or 99 or a bare BEL; with
  `TERM_PROGRAM=iTerm.app` both wrote OSC 9 with the same two texts (terminals that get
  OSC 777 or 99 were not run). The changelog's desktop notifications that show "the
  session's name and the start of Claude's reply" on most claude.ai accounts (setting key `showNotificationPreviews`, `strings`) were not
  reached; whether they also change the hook's `message` is not probed yet. Koloft reads
  "permission" or "approval" in `message` as an approval (`sessionEventFromHook`,
  `sessionTracker.ts`) and handles no OSC 9 or 777 (its terminal registers only OSC 52),
  so a reply's words inside `message` could move that pick (inferred, not checked).
- **An MCP server's form (`elicitation/create`) sends an `Elicitation` hook, then one
  `elicitation_dialog` Notification, and no Stop while it stays open.** Measured
  2026-10-24 on CC 2.1.310: interactive claude in a python pty, haiku,
  `--dangerously-skip-permissions`, scratch `CLAUDE_CONFIG_DIR`, `--strict-mcp-config`
  with one stdio MCP server whose tool, when called, sent `elicitation/create`
  (`message: "Which colour do you prefer?"`, an enum field `colour` of Red / Green), and
  logging hooks on `Notification` (the matcher Koloft uses), `Stop`, `UserPromptSubmit`,
  `PermissionRequest`, `Elicitation`, `ElicitationResult` and `PostToolUse`; 1 run. The
  `Elicitation` hook fired 2.6 s after the prompt with `{mcp_server_name: "probe",
  message, mode: "form", requested_schema}`; 6 s later came
  `{"message":"Claude Code needs your input","notification_type":"elicitation_dialog"}`
  (no `PermissionRequest`); the form ("MCP server “probe” requests your input", Accept /
  Decline, "Esc to cancel") stayed open about 530 s, until the run was killed, and no
  other hook fired. `2`, then CR, did not answer it: CR moved the cursor to Accept with
  the field still "not set"; which keys fill and send it is not probed yet. The 2.1.310
  binary writes the same text for `elicitation_url_dialog` (`strings`). So with no
  "permission" in its message Koloft reads it as the `input` turn, which shows as
  `approval`.
- **Since 2.1.349 an MCP server that asks for sign-in during a tool call opens a question
  box that reaches Koloft as an `AskUserQuestion`; the browser sign-in after it fires no
  hook.** 2026-12-17, darwin-arm64, the TUI in a python pty with `pyte`, a throwaway
  `HOME` and `CLAUDE_CONFIG_DIR`, a stand-in Messages API whose model called the one tool
  of a local HTTP MCP server (`--strict-mcp-config --mcp-config`), the server answering
  `tools/call` with 401 and `WWW-Authenticate: Bearer resource_metadata=…`, or with 403
  `insufficient_scope` and no saved token, `BROWSER` set to a script that only logs; one
  run per case. 2.1.348 showed no box: `PostToolUseFailure` "MCP server "authsrv" needs
  you to sign in again (run /mcp to re-authenticate)", `Stop`, and `idle_prompt` 60 s
  later. 2.1.351 showed "Ask · MCP … needs you to sign in to use this tool. Sign in now?"
  (`1. Not now`, `2. Sign in with browser`, `3. Type something else`), fired
  `PermissionRequest` with `tool_name: "AskUserQuestion"`, the question in
  `tool_input.questions[0]` and `tool_input.metadata.source: "mcp_step_up_reauth"`, then
  about 6 s later a `permission_prompt` Notification ("Claude needs your permission"),
  and said `blocked:kind=question` on 7501; the box stayed open 88 s with no `Stop`. Both
  reach Koloft's matcher. `Not now` gave `PostToolUseFailure` and `Stop`; Esc gave
  "Interrupted" and no `Stop` in the next 15 s. After `Sign in with browser`, 2.1.351
  called `BROWSER` with the sign-in address, showed "Opening your browser to sign in to
  MCP server …", said `working` on 7501 and fired no hook for the 76 s watched (one run,
  its callback answered wrongly). A 403 with a static `Authorization` header failed at once
  on both builds with no box. The "needs additional permissions … Re-authenticate now?" box for a
  signed-in server was not reached. A `PermissionRequest` hook answering it the way
  Koloft's `ask` hook does (`allow`, the `tool_input` with `answers`, `hookAnswer` in
  `claudeAsks.ts`) closed it with no key on 2.1.351, one run each: `Not now` gave
  `PostToolUseFailure` 0.05 s later, then `Stop`, 7501 `done`, and no
  `permission_prompt`; `Sign in with browser` started the sign-in (`/register`, then
  `BROWSER` with the address) and then fired no hook for the 75 s watched, 7501 `working`,
  the tool neither failed nor retried; Esc then showed "Interrupted" and no `Stop` in 15 s.
- **With permission checks skipped that sign-in box never opens; once the browser sign-in is
  done the tool is retried and the turn goes on.** 2026-12-23, CC 2.1.357 beside 2.1.355,
  darwin-arm64, the setup of the bullet above (the 401 server), the same on both builds.
  With `--dangerously-skip-permissions`, two runs each: no box and no `PermissionRequest`,
  but `PostToolUseFailure` "MCP server "authsrv" needs you to sign in again (run /mcp to
  re-authenticate)", then `Stop`, 7501 `done`. With `--permission-mode default` and an allow
  rule for the server, three runs each: the box, its `PermissionRequest` and
  `permission_prompt` as above. `Not now` (one run): `PostToolUseFailure`, `Stop`. `Sign in
  with browser` left undone (one run): no hook for the 71 s watched, 7501 `working`. The
  same with the sign-in finished (one run, the callback answered 200): the server
  got `/token` and a second `tools/call`, then `PostToolUse`, `Stop` and 7501 `done`.
- **What the transcript of a turn with that sign-in box holds: only the tool's own result
  says the sign-in is over.** 2026-12-25, CC 2.1.358 linux-arm64 in Docker
  (`--network none`), a stand-in Messages API and the 401 server, one run per case. The
  assistant line with the `mcp__…` `tool_use` lands about 0.12 s after the box's
  `PermissionRequest`, so a new assistant line does not mean the box was answered. The
  question names the server as the settings do (`MCP server "authsrv" needs you to sign
  in to use this tool. Sign in now?`).
  - `Not now`: `PostToolUseFailure` and the `tool_result` line (`is_error`) 0.12 s after
    the key, then `Stop`.
  - `Sign in with browser`, left undone: 7501 `working`, no hook and no line for the 14 s
    watched.
  - The sign-in finished: `PostToolUse` and the `tool_result` line right after the
    callback, then `Stop`.
  - Esc at the box, or while the browser sign-in is open: 7501 `idle`, a `tool_result`
    line with `toolCallEnded: "stopped_during_run"` together with `[Request interrupted by
    user for tool use]`, no `Stop`.

**How a background task shows up in the transcript.** Checked "against real
transcripts and the CLI's own result schemas" on claude 2.1.222; the forked-skill
shapes on real transcripts, 2.1.227 and 2.1.220. Bullets with no source named are
inferred, not checked.

- **The spawn ack** is a tool_result user record whose `toolUseResult` tells the kind:
  - `status: 'async_launched'` — an Agent with `run_in_background`, and every Workflow
    run (`taskType: 'local_workflow'`). The Agent form looks like
    `{isAsync: true, status: 'async_launched', agentId}` with the text
    "Spawned successfully.", and the turn can end with Stop while it runs.
  - `status: 'teammate_spawned'` — a named or team Agent.
  - `status: 'remote_launched'` — a cloud agent (`isolation: 'remote'`,
    `taskType: 'remote_agent'`). It runs on CC's side: nothing under the session's
    `subagents/` folder ever grows, so the ack is the only local sign it runs.
  - `backgroundTaskId` — a background shell. A shell the model was waiting on also
    carries `timedOutAfterMs` (moved to the background at its tool timeout; the text
    reads "Command timed out and was moved to the background (ID: …)") or
    `backgroundedByUser` (Ctrl+B) or `backgroundedToDeliverMessage` (Ctrl+X Ctrl+S "send
    now" on a queued message; 2026-11-07, 2.1.318 and 2.1.319: PostToolUse fired at once
    with `stdout: ""`, `backgroundTaskId` and this key, and the Stop that followed listed
    the shell as `running`).
  - `{taskId, timeoutMs}` — a Monitor.
  - `{status: 'forked', background: true, agentId}` — a skill forked into a background
    agent (2.1.227). Its agent writes a transcript at once, and the main loop writes ONE
    wrap-up line before its Stop. A fork whose result is already final OMITS
    `background` entirely (2.1.220), rather than setting it false.
- **A Monitor a plugin starts has no spawn ack; only its events name it.** Seen
  2026-10-20 in a real CC 2.1.304 transcript (a plugin's monitor, started with the
  session): no `{taskId, timeoutMs}` record anywhere, yet the task ran for hours and was
  still running at a turn end. Each event arrives as a `<task-notification>` with
  `<task-id>` and `<summary>Monitor event: "<description>"</summary>`, no `<tool-use-id>`
  and no `<status>`; that plugin's first event came right at session start. A
  model-armed Monitor's events and its 30-minute expiry notice carry the same summary.
- **A Workflow's agents write transcripts** under `<sid>/subagents/workflows/<runId>/`,
  one level deeper than a plain subagent.
- **The finish report is a `<task-notification>`** naming both a `<tool-use-id>` and a
  `<task-id>`. It is written three ways: a `queue-operation` record (`operation:
  'enqueue'`, content = the notification) when the task reports, removed when
  delivered; then an `attachment` record (`type: 'queued_command'`,
  `commandMode: 'task-notification'`); or a user record with `origin.kind:
  'task-notification'`, `isMeta` unset, whose text opens with `<task-notification>`. That
  user record is still written by 2.1.295–2.1.296 (sweep of the 487 main transcripts on
  this Mac, 2026-10-09: 1,047 such records, every one carrying that `origin`). A probe
  the same day (2.1.296, scratch `HOME`, `/goal` asking for a `run_in_background` Bash
  and an end of turn) wrote it for a task that finished while CC sat idle, right after
  the `queue-operation` pair; that session, opened by `/goal`, got no `ai-title`.
  A task finishing mid-turn gets the `enqueue` at once and the `attachment` with the next tool
  result (2.1.358, the `exec` bullets above). Terminal `<status>` values are
  `completed`, `failed`, `killed`, `stopped`, `cancelled`, `canceled`; `stopped` comes
  for a task killed from the UI, by a Monitor timeout, or by agent teardown. A Monitor
  also sends progress notifications, which carry only its `<task-id>` (the bullet above;
  rechecked below on 2.1.322).
  The terminal notification wakes the model, so a wrap-up turn with its own Stop
  follows. Every ack kind gets one — except a teammate.
  **2.1.322 cuts a long command in the middle of the summary** (the 2.1.321 changelog
  names that release; 2.1.320 and 2.1.321 were not run). For a background shell whose
  command is over 1,000 characters, 2.1.322 keeps the first 500 and the last 300
  characters of the raw `<summary>` text (counted before `>` is escaped as `&gt;`) and
  puts `\n\n... [N characters truncated] ...\n\n` between them; 2.1.319 wrote the
  whole command. The marker holds no `<`, and `<task-id>`, `<tool-use-id>` and
  `<status>` are unchanged. The Stop hook's `background_tasks[].command` and
  `.description` were already cut near 1,000 characters with `… [+N chars]` on both
  builds. Rechecked the same day on both builds, unchanged: the notification opens with
  `<task-notification>` and carries `<task-id>`, `<tool-use-id>` and
  `<status>completed</status>`; a Monitor event is `<summary>Monitor event: "<description>"</summary>`
  with no `<status>` or `<tool-use-id>`, and its end is `<status>completed</status>` with
  `Monitor "<description>" stream ended`; a task that finishes while CC sits idle is
  written as the `queue-operation` enqueue, then a user record with `origin.kind:
  'task-notification'` and no `isMeta`, and the UserPromptSubmit `prompt` opens with
  `<task-notification>`; Stop's `background_tasks` entries hold `id`, `type`, `status`,
  `description` and `command`, a Monitor as `type: "shell"` (`"monitor"` since 2.1.329,
  above). (2026-11-10, CC 2.1.319 and
  2.1.322 darwin-arm64, interactive TUI in a Python pty, scratch `HOME` and
  `CLAUDE_CONFIG_DIR`, one 1,224-character background command, one short one and one
  Monitor; the 1,000 threshold is the 2.1.321 changelog's, only 1,224 was run. Not
  probed: the `attachment` path, which neither run wrote, and `TaskStop`'s result.)
- **A background agent that ended runs again under the same id when it gets a message.**
  Measured 2026-12-29, CC 2.1.358 (linux-arm64, npm package) in Docker, `claude -p` with
  `stream-json` input kept open, a stand-in Messages API, 1 run: an `Agent` call with
  `run_in_background` was acked `async_launched` with its `agentId`; its end came as a
  `<task-notification>` with that id as `<task-id>` and `<status>completed`. A `SendMessage`
  `{to: <agentId>}` answered `{"success":true,"message":"Resuming agent …","resumedAgentId":
  <agentId>,…}`, with no `status` and no `agentId`, and the next Stop's `background_tasks` listed
  `{"id":<agentId>,"type":"subagent","status":"running","description":<the first call's>}`. Its
  second end came as a second `completed` notification for the same `<task-id>`.
- **A teammate never gets a `<task-notification>`** (measured: 149 `teammate_spawned`
  acks across 41 recent transcripts, zero named by one). It reports through an
  `Another Claude session sent a message: <teammate-message …>` record, which carries
  no tool-use-id.
- **`/clear` keeps a background agent's running command since 2.1.319, and everything
  that agent reports after it carries the NEW session id.** Measured 2026-11-07 (python
  pty, haiku, bypass mode, hooks on every event, 1 run per build): a background Agent
  running `perl -e "sleep 40"`, then `/clear`. On 2.1.318 the command was killed at
  once — a PostToolUseFailure (`"Exit code 137"`, new session id) landed 0.14 s after
  `SessionEnd reason=clear` and before the `clear` SessionStart — and ~4 s later came
  SubagentStop, a `<task-notification>` UserPromptSubmit and a Stop, all with the new
  id. On 2.1.319 the command finished (PostToolUse 37 s after `/clear`, `agent_id` set,
  new session id), then the same SubagentStop → wake turn → Stop. In the 2.1.319 run a
  second agent id with no transcript and no `agent_type` ran the same command 27 s after
  `/clear`; seen once, not explained. On 2.1.319 every such report came after the
  `clear` SessionStart, so `ownsHookReport` in `src/main/hookRouting.ts` takes it, as
  the tab is already bound to the new id. 2.1.318's early PostToolUseFailure came while
  the tab was still bound to the old id, so Koloft dropped that one `shell-after`
  report.
- **`/clear` carries the session's crons and wakeups into the new conversation, and
  they fire there, under the NEW session id.** Measured 2026-12-14 on CC 2.1.346 and
  2.1.293 (the oldest Koloft supports), darwin-arm64: interactive TUI in a Python pty,
  scratch `HOME` and `CLAUDE_CONFIG_DIR`, `apiKeyHelper` with a fake key, a local fake
  Messages API that answered the first prompt with one scheduling tool call and the
  scheduled prompt with one `Bash` call, hooks on every event saving their input. Then
  `/clear`, and a wait. Four runs: `ScheduleWakeup` (`delaySeconds: 60`) on each build,
  a one-shot `CronCreate` and a recurring `CronCreate` (`*/1 * * * *`) on 2.1.346. In
  each, the `Stop` before `/clear` listed the job in `session_crons`, and after
  `SessionEnd reason=clear` and the `clear` SessionStart the job still fired:
  `UserPromptSubmit` with the scheduled prompt, then `PreToolUse`, `PostToolUse` and
  `Stop`, every one with the new id and none with the old. The recurring one fired
  again a minute later, still with the new id, and the new id's `Stop` listed it under
  its old cron id. The turn ran in the conversation on screen, right under `/clear` (2.1.346 shows
  `∷ Claude resuming /loop wakeup (…)` for a wakeup), the model got the `/clear`
  record and the scheduled prompt as its messages, and the new id's transcript opens
  with an `attachment` of type `session_cron_carry` holding the job (the string is
  also in the darwin-arm64 2.1.293 and 2.1.340 binaries and the linux-arm64 2.1.346
  one). So after `/clear` no scheduled turn runs for the conversation the tab left, and
  a hook a carried job fires hands the tab's note to the conversation on screen. The
  scheduled prompt reaches `UserPromptSubmit` as a plain `prompt`, with no field that
  tells it from typed text (CC§27). Not probed: `/new`, an in-TUI `/resume` switch, a
  durable cron, and a live run of the Linux build (remote tabs), inferred, not checked,
  to behave the same from the string alone. A `/fork` or background copy (§5) is a
  different case this does not cover.
- **Everything Claude left in the background lives on over `/clear` and over a `/resume`
  typed in the TUI, and its end is written into the conversation on screen.** Measured
  2026-12-27 on CC 2.1.358, the TUI in Koloft tabs with the real API, darwin-arm64 and the
  linux-arm64 lab image. The tasks: a background Bash, one with `exec … > file 2>&1`, a
  background Agent in a foreground Bash call, a Monitor. After `/clear`: 5 or more
  runs of a command on each machine, 3 of an Agent and a Monitor on the Mac, 1 of each on
  Linux. After `/resume <id>`: 4 runs of a command, 2 of an Agent and a Monitor on the Mac;
  2, 1 and 1 on Linux. Each went on under its old task id, the next `Stop` listed it with
  the new session id, and at its end the transcript of the conversation on screen got the
  `queue-operation` `enqueue` with its `<task-notification>`, before any typed prompt; a
  turn started from it. An `x` in `/tasks` after a `/clear` wrote the same line with no turn
  after it (1 run).
  - A task stopped a moment before the move is told only in the OLD transcript: `x` in
    `/tasks` 0.25 s before `/clear` wrote `enqueue` there, then `remove` with the same text at
    the `/clear`, and nothing in the new one.
  - A `/clear` typed during a turn waits in the queue and runs about 0.1 s after the turn's
    last line, so the `Stop` that lists the tasks and the `clear` SessionStart come within the
    same second.
  - Going back works too: `/clear`, then `/resume` of the conversation that started the
    command, Agent or Monitor (5 runs, one on Linux): it goes on under the same id, nothing is
    written about it while it runs, and its end goes into that conversation. When the command
    had ended in another conversation, CC writes a `stopped` notification for it on the
    `/resume` ("didn't finish before the …") and starts a turn from it.
  - The `tasks/` folder stays the one of the session the process started with: a command that
    an Agent started after a `/clear` still wrote to `<first session id>/tasks/<id>.output`
    (`lsof`, 1 run), while the Agent's transcript went on in the new session's `subagents/`.
  - `/branch` is a third such move: the command, the Agent and the Monitor went on, and their
    end was written into the new conversation, which started a turn from it (2026-12-28, same
    build, real API; one run each of the three on the Mac, of a command and an Agent on
    Linux). The conversation it left never hears of the end: opened again with `--resume`, it
    got a `stopped` notification ("didn't finish before the previous session ended") as a
    `user` record with `queueTranscriptOnly: true`, and no turn started from it (3 on the Mac,
    1 on Linux).
  - That note says nothing about the work itself. Opened with `--resume` in a second Claude
    after a `/branch` or a `/clear`, while the command still ran in the first, the left
    conversation got the note at once and the command ran on to its end (1 run of each on the
    Mac and on Linux). The same note, again with no turn, came for a command whose Claude was
    ended with SIGKILL (1 on the Mac, 1 on Linux). It is a `queue-operation` `enqueue` without
    the field, a `dequeue`, then the `user` record with `queueTranscriptOnly: true`, a
    `promptId` of its own and no `UserPromptSubmit` (2026-12-28, same build, real API).
  - Not run: teammates (the Agent tool took a `name` but spawned a plain subagent).
- **On 2.1.351 a line typed while a command with a long `sleep` runs moves the command to
  the background; other commands still make the line wait.** 2026-12-17, darwin-arm64,
  the TUI in a python pty, bypass mode, a throwaway `HOME`, a stand-in Messages API whose
  model ran Bash `sleep 40; echo done` with no `run_in_background`, `next line` typed
  about 5 s after `PreToolUse`, one run each. 2.1.348 refused the command before any tool
  hook (the refusal above). 2.1.351: `PreToolUse`, then on the typed line at once a
  `UserPromptSubmit` with the running turn's `prompt_id`, then about 1 s later
  `PostToolUse` with `tool_response` `{stdout: "", …, backgroundTaskId,
  backgroundOutputPath, backgroundedToDeliverMessage: true, backgroundedForAgentReport:
  true}` and the result "Command was moved to the background (ID: …) so that a message
  that arrived while it was running can reach you; it was not interrupted…". The line
  became a `queued_command` attachment (`origin.kind: "human"`) in the same turn, whose one
  `Stop` listed the command `running` (`shell`); at 40 s a `<task-notification>` turn
  (`origin.kind: "task-notification"`) ended with `background_tasks: []`. A `perl` 40 s
  command was not moved on either build: the line waited and `PostToolUse` came at about
  41 s. 2.1.353 moved a `perl -e 'sleep 30'` command as well (2026-12-21, §2, one run);
  which build between the two changed this was not probed. So the files such a command writes after the move are not counted as the
  session's (`shell_wrote`, §28), and a message Koloft types into a busy tab would move
  it too (inferred, not checked).
- **Ctrl+C at an idle prompt leaves a background shell running on 2.1.348 and 2.1.351.**
  2026-12-17, the setup above, a background Bash `sleep 121` (`run_in_background`), one
  Ctrl+C at the idle prompt after `Stop` ("ctrl+c again to exit"), then a typed line, one
  run each: the process lived on and both `Stop`s listed it `running` on both builds. The
  2.1.349 changelog's fix is about background agents, which were not tried. Koloft never
  writes Ctrl+C itself: `NAMED_KEYS` (`typeKeys.ts`) has none, and `CTRL_C` in
  `ptyManager.ts` only reacts to the owner's own key.
- **A `ScheduleWakeup` reads the same in the hooks on 2.1.351 and 2.1.352; only the
  screen line changed.** 2026-12-18, darwin-arm64, the TUI in a python pty, bypass mode, a
  throwaway `HOME`, a stand-in Messages API whose model called `ScheduleWakeup`
  (`delaySeconds: 60`, `prompt: "check the build again"`), a logging hook on 18 events,
  185 s of waiting, one run each. On both builds the `Stop` listed `session_crons:
  [{"id","schedule":"<minute> <hour> * * *","recurring":false,"prompt":"check the build
  again","loop":true,"next_fire_at"}]`, the job fired at that minute as a
  `UserPromptSubmit` whose `prompt` was the scheduled text, its `user` record `isMeta:
  true`, `promptSource: "system"`, `turnOrigin: "scheduled"`, and the next `Stop` had
  `session_crons: []`. The screen said "∷ Claude resuming /loop wakeup (…)" on 2.1.351 and
  "∷ Claude resumed as scheduled (…)" on 2.1.352 (the changelog's "wake-ups … running as a
  `/loop` that nobody started"); 2.1.352's tool result also adds `endsTurnWhenAlone:
  false`. Koloft reads `session_crons` (above) and neither the screen line nor
  `endsTurnWhenAlone` (`grep`). Not run: linux-arm64.
  The hooks, the `user` record and the screen line were the same on 2.1.355 as on 2.1.353
  (2026-12-22, the same way, one run each); only the tool result's text grew.
- **A session open in two windows fires its cron job once on 2.1.355, twice on 2.1.353;
  the other window's `Stop` still lists it.** 2026-12-22, darwin-arm64, the TUI, a
  `CronCreate` `*/1 * * * *`, then `--resume <the same id>` in a second pty while the first
  stayed open, 3 firings, one run each. 2.1.353 ran the prompt in both windows each time;
  2.1.355 ran it once, in the window last typed in. On both, every window's `Stop` kept the
  job in `session_crons`, so on 2.1.355 a window can list a wakeup it will not run. The
  second window of 2.1.355 shows "This conversation is also open in another terminal …", a
  notice and not a question. Koloft reads the registry before a resume (§11), so this needs
  the person to open the session again outside Koloft.
- **`/goal` fires a `Stop` per try, on 2.1.353 and 2.1.355 alike.** 2026-12-22, darwin-arm64,
  the TUI, a stand-in for the judge, one run each for a goal met and one for a goal that ran
  out by its own limit (a second goal-met run on 2.1.355). One `UserPromptSubmit`, then a
  `Stop` after each try with the same `prompt_id`, `stop_hook_active` `false` first and
  `true` after, also when the goal goes on, so Koloft's script writes `stop` for each. The
  transcript holds `goal_status` attachments and an `isMeta` "Stop hook feedback:\n[<goal>]:
  <reason>". New on 2.1.355: the judge also returns `parts`, `failing` and `unfinished`, and
  a goal ended by its own limit writes `unfinished: true` and shows "⚠ Goal ended by its own
  stop rule" where 2.1.353 showed "✔ Goal achieved". Koloft reads no `goal_status` (`grep`;
  issue #333).

Evidence: 2026-09-05, CC 2.1.261 — binary reading of the Stop-hook module, 251 real
Stop records in Koloft's run-state logs cross-checked
against their transcripts, `lsof`/`ps` on live sessions, and a headless probe
(`printf <prompt> | claude -p --settings <stop-hook settings> --allowedTools Bash`;
the prompt must ride stdin or `--allowedTools` swallows it). Koloft dependents: the
`bgl` list and the `session_crons` read in `src/agents/claude/main/claudeHooks.ts`'s
`HOOK_SCRIPT`, `src/agents/claude/main/taskProcs.ts`, and in
`src/agents/claude/main/sessionTracker.ts` `judgeReported`, the server test
(`IDLE_SERVER_CPU_MS_PER_MINUTE`, `SERVER_QUIET_WINDOW_MS`), `setSessionCrons` and the
`wakeups` a `clear` SessionStart keeps, `THE_SAME_CLAUDE_GOES_ON` and
`readTheRestOfWhatItLeft`.

## §9 Launch flags for a run nobody is watching

How established (unless a bullet names its own date or says inferred): live pty runs
of the real binary on 2026-09-03, CC 2.1.259, on a throwaway one-commit git repo, with
an own `--settings` hook file logging `SessionStart / UserPromptSubmit / Stop /
SessionEnd` with millisecond stamps, and the resulting
`~/.claude/projects/<slug>/<id>.jsonl` read back record by record.
Probes P1–P7. Flag spellings quoted from `claude --help` of the same build. The launch
line Koloft's scheduled jobs use (`--model`, `--name`, the task after `--`) is pinned by
`cron-real-smoke.spec.ts` › BB-R01, green on 2.1.296 (2026-10-11), 2.1.299
(2026-10-14), 2.1.300 (2026-10-15), 2.1.301 (2026-10-16), 2.1.302 (2026-10-17),
2.1.303 (2026-10-19), 2.1.304 (2026-10-20), 2.1.306 (2026-10-21), 2.1.308
(2026-10-22), 2.1.309 (2026-10-23), 2.1.310 (2026-10-25), 2.1.311 (2026-10-27),
2.1.312 (2026-10-28), 2.1.314 (2026-10-30), 2.1.316 (2026-10-31), 2.1.317
(2026-11-03), 2.1.318 (2026-11-04) and 2.1.319 (2026-11-07).

Re-checked on 2026-09-06, CC 2.1.263, same throwaway-repo pty setup, six runs, each
transcript read back record by record: **P1, P3 and P6 are unchanged.** P1 — the text
after `--` still arrives as the first user record byte for byte, a dash-leading text
(`-- "-p is not a flag, …"`) is still a prompt and not a flag, and `-- "/probe-s9"`
still runs the project command and writes the same
`<command-message>…</command-message><command-name>…</command-name>` first user
record, followed by the command body. P3 — `--name "Probe S9 title"`
still writes `{"type":"custom-title",…}` and `{"type":"agent-name",…}` as records #0
and #1. P6 — with `ANTHROPIC_MODEL=claude-haiku-4-5-20251001` exported, `--model
sonnet` still won (`claude-sonnet-5` in every assistant record); the env var alone
still gave `claude-haiku-4-5-20251001` and the flag alone `claude-sonnet-5`. The
other bullets of §9 were not re-measured on this build.

- **A first message can be handed to a fresh session on the command line, after `--`.**
  `claude … -w <name> --name "<title>" -- "<text>"` opens the interactive session and
  submits `<text>` as the first turn: hooks fire SessionStart, then UserPromptSubmit
  52 ms later, then Stop; the transcript's first user record holds the text byte for
  byte. **The text may start with a dash** — `-- "-p is not a flag"` was taken as a
  prompt, not as a flag. **The text may be a slash command** — `-- "/probe-proj"` ran
  the project skill and wrote the same
  `<command-message>…</command-message><command-name>/probe-proj</command-name>`
  record that typing it produces.
- **That text is in the process's command line.** 2026-12-03, CC 2.1.330 linux-arm64,
  Docker with no network, a scratch `HOME`, a made-up `ANTHROPIC_API_KEY` and an
  unreachable `ANTHROPIC_BASE_URL`: `claude --session-id <uuid> -- "<text>"` in a pty
  sat at the folder-trust question, and `/proc/<pid>/cmdline` read `claude
  --session-id <uuid> -- <text>` the whole 8 s watched. Whether it stays once the text
  has been sent as a turn, and macOS: not probed.
- **`--permission-mode bypassPermissions` starts on its own ONLY on a machine that has
  already accepted the bypass warning** — the session then opens straight at the prompt
  with the footer `⏵⏵ bypass permissions on (shift+tab to cycle)` and answers
  immediately. On a machine that has not accepted it, this spelling shows the same
  one-time "WARNING: Claude Code running in Bypass Permissions mode / Yes, I accept"
  screen as `--dangerously-skip-permissions`, BEFORE SessionStart, so anything automated
  stalls there (measured 2026-09-08 on 2.1.263 with a throwaway `$HOME`, both spellings,
  a pty probe: identical screen).
  **The accepted answer lives in `~/.claude/settings.json` as
  `skipDangerousModePermissionPrompt: true`** — that is the key the dialog writes on
  "Yes, I accept" (read off the 2.1.263 binary's own dialog code with `strings`). The
  older `bypassPermissionsModeAccepted: true` in `~/.claude.json` is still honored as a
  gate (a throwaway `$HOME` carrying only that key started with no screen). Koloft reads
  neither: every launch carries the key in its own `--settings` file (next point).
- **The same key inside a `--settings` file skips the screen too.** With
  `{"skipDangerousModePermissionPrompt": true}` in a file passed as `--settings <file>`,
  both `--dangerously-skip-permissions` and `--permission-mode bypassPermissions` open
  straight at the prompt (footer `⏵⏵ bypass permissions on`); without it both show the
  warning. A launch with no bypass flag is unchanged by the key: Shift+Tab cycles auto →
  manual → accept edits → plan → auto and never offers bypass. Measured 2026-10-15 on
  2.1.300 and again 2026-10-16 on 2.1.301 (macOS arm64), a scratch `CLAUDE_CONFIG_DIR`
  with onboarding done and the folder trusted, a python pty, 20 s per run; and the same
  on Linux, 2.1.301 linux-arm64 in Docker `node:22-bookworm` as a plain user (the screen
  without the key, none with it). As root on Linux the flag is refused outright:
  `--dangerously-skip-permissions cannot be used with root/sudo privileges for security
  reasons`, key or not.
- **`--name <title>` is a real title, written before any message.** The transcript's
  first two records are `{"type":"custom-title","customTitle":"<title>"}` and
  `{"type":"agent-name","agentName":"<title>"}`, and the `claude --resume` picker
  lists the session under that title (an unnamed session shows an auto summary there
  instead). Help text: `-n, --name <name>  Set a display name for this session (shown
  in the prompt box, /resume picker, and terminal title)`.
- **A session started with `--name` never gets an `ai-title`.** A sweep on 2026-10-07 of
  every main transcript then on disk (CC 2.1.263 to 2.1.293): of the 127 whose first
  record is the `custom-title` that `--name` writes, 0 carried an `ai-title`; of the 311
  that start without one, 84 did. So the only words naming such a session, besides its
  `--name`, are its first prompt. **`--name` itself is what stops the title** — checked
  2026-10-08 on CC 2.1.295 with a pair of pty launches in an empty folder, the same
  first message, nothing else different: without `--name` the transcript got
  `ai-title` "Koloft 侧栏会话标题过长"; with `--name title-probe-n` it got only the
  `custom-title` / `agent-name` pair, no `ai-title`.
- **`/rename <text>` renames both the title and the address.** Same build and setup: a
  session started with `--name rename-probe-a` and then sent `/rename 改名后的标题`
  appended a new `custom-title` *and* a new `agent-name` with the new text, and still no
  `ai-title`. So the latest `custom-title` is the session's name, and a peer that kept
  the old name no longer reaches it by that name.
- **`claude -p --resume <id>` of a `/rename`d session appends to the same jsonl** (its
  init `session_id` is `<id>`). On 2.1.308 it also re-wrote `custom-title`, `ai-title`
  and `agent-name` (same text) plus `mode`, `permission-mode` and `atis-latch` after
  its first API request; 2.1.309 appended none of these (2026-10-23, a pty-driven
  session in a scratch `HOME`, `/rename` then `/exit`, then `-p --resume`, 2 runs per
  build). The latest `custom-title` is unchanged either way.
- **A name may hold spaces and CJK text and still be a message address.** Same build:
  `--name "带 空格 的 名字"` was listed by ListAgents under that name, and a
  SendMessage to that bare name was delivered (its transcript holds the reply
  `GOT PROBE-SPACE-123`).
- **Since 2.1.333 a tool list given as several values can stop a `-p` launch when no
  prompt comes before the list.** 2026-12-01, darwin-arm64, a stand-in Messages
  API, a scratch `HOME`, beside 2.1.332: Assist's exact one-shot argv (`--tools ''`,
  prompt on stdin) printed only the answer, nothing on stderr, exited 0 and sent
  `"tools": []` on both builds (2 runs each); `scripts/code-review.mjs`'s `--allowedTools
  'Bash(git:*)' Read Grep Glob Agent` ran on both, the prompt on the command line or on
  stdin (1 run each). `-p --allowedTools Read Edit some-thing` with the prompt on stdin
  answered on 2.1.332, and on 2.1.333 exited 1 at once with `"Edit some-thing" was read
  as a value of --allowedTools, not as a prompt · …` and `Claude Code stopped before
  granting tools · for a tool list, repeat --allowedTools before it`; with `hi` before
  the flag both builds answered. A prompt after the list (`--tools Read Edit "say hi
  please"`) exited 1 on both builds, with different errors; the same with
  `--allowedTools` was not run. The changelog: "Changed `--allowedTools` and `--tools`
  to stop the launch on some lists given as several values".
- **On 2.1.333 a `-p` run stops its background work once nothing reads its output.**
  `strings` (2026-12-01, darwin-arm64, not run): the line "Nothing reads the output any
  more; stopping background tasks", behind the remote flag `tengu_lonely_heron` and off
  with `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0`, needs the reader gone and no subagent
  running. Whether output sent to `/dev/null` counts as nothing reading it is not
  probed yet; `stream-json` output now also carries `keep_alive` lines (changelog).
- **Through 2.1.333 `claude -p --resume "<title>"` exits 1 with no output when the title
  holds a colon; 2.1.334 resumes it.** 2026-12-02, darwin-arm64, a stand-in Messages
  API: a session started with `--name 'fix: login bug'`, one turn, `/exit`, then
  `-p --resume 'fix: login bug'`. 2.1.333 exited 1 with empty stdout and stderr; 2.1.334
  answered and appended to the same transcript. By id both builds resumed it. Koloft
  resumes by id. The interactive `--resume` of such a title was not run.
- **A one-shot `claude -p --model haiku` makes a usable title in 2–5 s.** Measured
  2026-10-08, CC 2.1.295, through Koloft's shim with the account balancer: 20 real
  first messages of agent-started sessions, task on stdin, each answered in 2.1–5.0 s
  with a short title in the task's language. With the default system prompt and setting
  sources one call read ~5.7k input tokens (≈ $0.001); with `--system-prompt` set and
  `--setting-sources ''` it read ~750 (≈ $0.00024) and still answered. With
  `--no-session-persistence` it left no transcript in its cwd's project folder. Behind
  a token the API refuses it prints `Failed to authenticate. API Error: 401 OAuth access
  token is invalid.` on stdout, nothing on stderr, and exits 1, so only the exit code
  tells a title from an error (2026-11-04, CC 2.1.317 and 2.1.318, a made-up
  `sk-ant-oat01-…` in `CLAUDE_CODE_OAUTH_TOKEN`, scratch `HOME`; an expired real token
  was not tried). Assist's exact argv with a good token printed only the answer on
  stdout and nothing on stderr on both builds (same day). The 2.1.318 changelog's
  stderr warning "10 days before a stored claude.ai sign-in ends" and the
  `credential_expires_at` / `loginExpiresAt` fields come from a stored login's
  `refreshTokenExpiresAt` and need its refresh token (`strings`): with the token in
  `CLAUDE_CODE_OAUTH_TOKEN`, as Koloft passes it, `claude auth status` on 2.1.318
  answers `"loginExpiresAt": null` (2.1.317 has no such key), a `-p --output-format
  json` result carries no `credential_expires_at` on either build (2026-11-04, a real
  account), and `-p` text output prints no warning. With a made-up stored login ending
  in 5 days (linux-arm64 2.1.318 in an offline Docker container, same day) `auth
  status` gave its date, the JSON result the same `credential_expires_at`, and text
  output printed `Warning: this sign-in ends between <date> and <date> …` on stderr
  only; JSON output printed no warning. On 2.1.319 Assist's exact argv, prompt on stdin,
  token in `CLAUDE_CODE_OAUTH_TOKEN`, in a fresh and in a reused scratch config folder,
  again printed only the answer on stdout and nothing on stderr (2026-11-07). Its new
  "Warning: the claude.ai login on this machine has ended. This run uses the sign-in
  from ant auth login …" line (`strings`) needs an ended claude.ai login plus an
  `ant auth login` profile under `~/.config/anthropic/`; that case, and whether the line
  goes to stdout (which Assist reads as the answer) or stderr, are not probed yet.
  On 2.1.325 Assist's exact argv reached a stand-in Messages API 0.58–0.64 s after
  spawn in a never-used config dir and 0.33–0.42 s in a reused one with
  `ANTHROPIC_API_KEY` (2.1.323: 0.69–0.97 / 0.37–0.39), and 0.71–1.31 s with a made-up
  `CLAUDE_CODE_OAUTH_TOKEN` (2.1.323: 0.64–0.80); no account-data request reached the
  stand-in (2026-11-14, darwin-arm64, 2–3 runs per cell). So the 2.1.325 changelog's
  "`claude -p` with no cached account data … wait for that data before its first
  request" did not show offline; how long it waits with a real OAuth token is not probed.
  On 2.1.327 (2026-11-18, beside 2.1.325, 5 runs per build with an API key and 5 with a
  made-up `CLAUDE_CODE_OAUTH_TOKEN`, never-used and reused config dirs) the same argv
  gave the same stdout, an empty stderr and exit 0 on both, and reached the stand-in in
  0.36–0.64 s (2.1.325 0.34–0.60). `--tools ''` prints no warning on either; the 2.1.326
  startup warning for a list entry that "doesn't look like a complete rule" (`-p
  --allowedTools 'Bash(koloft'`) goes to stderr only, the answer and exit code
  unchanged. A prompt right after a list option (`--add-dir <d> PROMPT`) is taken as
  part of the list on both builds in `-p` (`Error: Input must be provided…`); with `--`
  before it, it is the prompt.
- **The one-shot takes any model alias and `--effort`; only `max` outlasts 15 s.**
  2026-11-11, CC 2.1.322, through Koloft's shim on real accounts, Assist's argv with
  `--model <alias>` and `--effort <level>` after `-p`. A 9.5 KB prompt, three runs each
  (seconds): `haiku` no effort 3.2–3.7, `haiku` `xhigh` 4.0–4.7, `haiku` `max` 11.8 /
  18.9 / 24.8, `sonnet` `max` 4.7–5.3, `opus` `max` 7.4–10.0, `fable` `max` 3.7–4.1. A
  short prompt, one run each: `haiku`, `sonnet`, `opus`, `fable` at `low` or `high`
  2.5–3.3 s. So a small job runs on a small model with no `max`. One 4.1 KB turn judgement
  (`--output-format json`, `total_cost_usd`): `haiku` 1879 input tokens, all one-hour
  cache writes, $0.00048; `sonnet` at `medium` 1858, $0.0086.
- **On Koloft's own picks the one-shot answers well inside 15 s, so it gets no second
  run.** 2026-12-10, CC 2.1.341, darwin-arm64, a real account's OAuth token in
  `CLAUDE_CODE_OAUTH_TOKEN`, a scratch `HOME`, one call at a time. ⌘P routing on its
  table pick, `sonnet` `low`, through `test/unit/sessionRoute.real.test.ts` (Assist's own
  code and argv, its 15 s limit), three runs of the 24 lines: 72 / 72 right, 1.7–7.2 s
  each, median 2.3 s, 90th percentile 5.5 s, none over 10 s. The small-job pick, `haiku`
  with no `--effort`, Assist's exact argv: a session title (its system text and
  instructions, 12 real-looking tasks in Chinese and English) exited 0 with a title in
  2.0–3.1 s, median 2.4 s; a handover translation (its system text and instructions,
  the English handover, the owner's words in 8 languages) exited 0 with the two lines
  asked for in 3.9–6.6 s, median 5.5 s. The job that picks a turn's documents was not
  timed. Against that, Codex's routing one-shot (`gpt-6-luna`, codex-cli 0.162.0,
  2026-10-19 and 20) was cut off at 15 s on 2–4 of 24 lines (CODEX§15). So a Claude
  one-shot waits 15 s once, with no second run beside it.
- **A model the account cannot use ends the one-shot at once, the reason on stdout.**
  Same day and build, `--model no-such-model`: exit 1 after 1.8 s, stdout `There's an
  issue with the selected model (no-such-model). It may not exist or you may not have
  access to it. Run --model to pick a different model.`, and on stderr `Claude Code
  doesn't recognize the model "no-such-model"…` and `[claude-code:unrecognized_model]
  {…}`. Assist does not run it again on another model: any failed one-shot hands the job
  to the next agent.
- **Assist's one-shot deletes no old transcript.** With `cleanupPeriodDays: 365` in
  the user settings and transcripts 45 and 400 days old under `~/.claude/projects/`,
  Assist's exact argv (`--setting-sources ''` among it), signed in and not, left every
  file on 2.1.316 and 2.1.317; so did a plain `claude -p`, with 365 and with no
  `cleanupPeriodDays` at all, and the `--debug-file` of both kinds of `-p` showed no
  cleanup step in a one-shot that short (2026-11-03, scratch `HOME`s, each setup run
  twice, files listed at exit and 5 s later). Both builds' cleanup entry skips the
  sweep, before any delete, when user settings are not read and no other source (a
  managed policy, a `--settings` file) sets `cleanupPeriodDays` (`Skipping retention
  cleanup: userSettings source is disabled…`, `strings`, inferred, not checked; 2.1.318
  has the same check and text, and the fresh `~/.claude.json` backup its changelog
  adds is taken only after that check, inside the sweep, `strings`, 2026-11-04, not
  run); Assist passes no `--settings`. So the 2.1.317 changelog's "old transcripts not being
  cleaned up … such as runs using `--setting-sources`" does not make Assist sweep with
  the 30-day default; that the skip holds in a run long enough to sweep, and what a
  managed `cleanupPeriodDays` does there, is not probed.
- **Since 2.1.323 a long hook adds lines to `-p`'s stream-json, not to its text or json
  output.** 2026-11-13, darwin-arm64, a stand-in Messages API, a `UserPromptSubmit` hook
  that sleeps: with `--output-format stream-json --verbose` and a 70 s hook, 2.1.323
  wrote one line at 30 s and one at 60 s, `{"type":"tool_progress","tool_use_id":
  "hook-UserPromptSubmit-<id>-heartbeat-<n>","tool_name":"UserPromptSubmit",
  "parent_tool_use_id":…,"elapsed_time_seconds":30,"heartbeat":true,"uuid":…,
  "session_id":…}`, **before** the `system` / `init` line, so the first line is no longer
  always `init`; 2.1.322 wrote `init` first, at 70.4 s. The transcript got no such
  record. With a 35 s hook, 2.1.323's text output was the reply alone on stdout and
  nothing on stderr, and its `--output-format json` one result line. Other hook events
  were not run.
- **Spawn to SessionStart is well under a second on this machine**: 0.250 / 0.272 /
  0.293 / 0.265 / 0.381 s over six launches with the user's real MCP config loaded (no
  `--strict-mcp-config`), 0.429 s through Koloft's own shim with the account balancer
  and the Keychain read live. Caveat that keeps this honest: **no MCP server is
  configured anywhere on this machine**, so these numbers say nothing about a machine
  that loads MCP servers at startup.
- **`--model` out-ranks an `ANTHROPIC_MODEL` in the environment.** With
  `ANTHROPIC_MODEL=claude-haiku-4-5-20251001` exported and `--model sonnet` on the
  command line, every assistant record reported `claude-sonnet-5`; the env var alone
  gave `claude-haiku-4-5-20251001`, the flag alone gave `claude-sonnet-5`. So a
  `--model` flag overrides the `ANTHROPIC_MODEL` pin of a custom endpoint (§7); that it
  also overrides the `ANTHROPIC_DEFAULT_*_MODEL` slots is inferred, not checked. Help
  text: `--model <model>
  Model for the current session. Provide an alias for the latest model (e.g. 'fable',
  'opus', or 'sonnet') or a model's full name (e.g. 'claude-fable-5').`
- **The `/` autocomplete is fed by exactly four folders**, and it tags the source
  instead of prefixing the name. A marker planted in each of
  `<repo>/.claude/skills/<dir>/SKILL.md`, `<repo>/.claude/commands/<file>.md`,
  `~/.claude/skills/<dir>/SKILL.md` and `~/.claude/commands/<file>.md` all showed up
  after typing `/probe`, rendered as `/<name>  <description> (project)` for the two
  repo-level ones and `(user)` for the two home-level ones. Repo entries come first,
  then home entries, each group alphabetical with skills and commands mixed together.
  A command file with no front matter uses the first line of its body as the
  description. CC's built-in commands carry no tag. The binary knows three folder
  names only — `.claude/skills`, `.claude/commands`, `.claude/agents` — and the third
  holds subagents, which are not slash commands. **Plugins are a fifth source** (a
  plugin ships commands and skills of its own) that could not be observed here because
  none is installed (`~/.claude/plugins/installed_plugins.json` is
  `{"version":2,"plugins":{}}`). **Skills synced from the claude.ai account are a sixth
  source** (changelog, read 2026-09-18: 2.1.275 "syncing of the skills and plugins
  enabled on your claude.ai account to terminal sessions; opt out with
  `syncClaudeAiSkills: false`"; 2.1.269 lists them as `anthropic-skills:<name>`). Where
  they land on disk was NOT observed — no sync happened on this machine.
- **Flag shapes worth not re-deriving.** The 2.1.281 binary carries the three sets its
  own argv scanner uses (`strings`, 2026-09-24); the flags `claude --help` shows are:
  takes a required value — `--agent --agents --append-system-prompt --autocompact
  --debug-file --effort --environment --fallback-model --input-format --json-schema
  --max-budget-usd --model -n/--name --output-format --permission-mode
  --permission-prompts --plugin-dir --plugin-url --remote-control-session-name-prefix
  --session-id --setting-sources --settings --system-prompt --system-prompt-snapshot`;
  takes an **optional** value (so the next token may be a real argument) —
  `-w/--worktree`, `-r/--resume`, `-d/--debug`, `--cloud`, `--from-pr`,
  `--prompt-suggestions`, `--remote-control`, `--teleport`; **variadic** — `--add-dir
  --allowedTools/--allowed-tools --disallowedTools/--disallowed-tools --betas --file
  --mcp-config --tools`. The same sets also hold flags `--help` does not show, among
  them `--max-turns` and `--system-prompt-file` / `--append-system-prompt-file`
  (required value) and `--remote`, `--rc`, `--project` (optional value); that
  `--max-turns` works the same as a shown flag is inferred, not checked. `-n` really is
  CC's short form of `--name`. From `claude --help` on 2.1.281 (2026-09-24):
  `--permission-prompts` takes `host` or `none`; `--effort` takes exactly `low`,
  `medium`, `high`, `xhigh`, `max`. The `--help` text of 2.1.293, 2.1.296 and 2.1.299 is
  byte-identical, 311 lines (run with stdin closed, 2026-10-11 and 2026-10-14); 2.1.300's
  differs only inside the `--restricted` paragraph (the word "REPL" dropped from the list
  of code-running tools; still 311 lines, 2026-10-15); 2.1.301's is byte-identical to
  2.1.300's (2026-10-16), 2.1.302's to 2.1.301's (311 lines, 22,110 bytes,
  2026-10-17), and 2.1.303's to 2.1.302's (2026-10-19). 2.1.304's is 313 lines, 22,319
  bytes (2026-10-20): only help text moved — `--resume` now says "by session ID or name"
  (the name lookup is older, §1), `--json-schema` "(only works with --print)",
  `--disable-slash-commands` "Disable all skills and commands", `--tools` "\"default\"
  to use the default set", `--system-prompt-snapshot` "on (the default, except under
  --bare outside cloud and background sessions)", `--debug` new examples, and `update`
  "package-manager installs update through the package manager"; no flag was added or
  removed, and the code behind `--system-prompt-snapshot` is the same in both builds
  (`strings`). 2.1.306's is byte-identical to 2.1.304's (313 lines, 22,319 bytes,
  2026-10-21), and 2.1.308's to 2.1.306's (2026-10-22). The permission mode a `-p` run with no permission flag starts in, and how
  2.1.302 changed it for a config dir with no flag cache, is measured in §14. The
  `CLAUDE_CODE_*` names the 2.1.301 binary adds over 2.1.300
  (`strings`, 2026-10-16; pointers): `ATTACHMENTS_IN_USER_DATA`, `DAPPER_CUPCAKE`,
  `RETRY_WATCHDOG_MAX_USAGE_LIMIT_WAIT_MS`; gone: `SQUISHY_NEWT`. **Unattended retry
  mode** (read from the 2.1.300 and 2.1.301 strings, 2026-10-16; not run): with
  `CLAUDE_CODE_RETRY_WATCHDOG` set, a 429, a 529 or an `overloaded_error` no longer
  ends the request after the usual retry count (`api_request_retry_exhausted`) or the
  repeated-529 give-up; each wait is the time to `anthropic-ratelimit-unified-reset`,
  else a backoff capped at 5 min, any one wait capped at 6 h and by what is left of
  `CLAUDE_CODE_RETRY_WATCHDOG_MAX_WAIT_MS` (2.1.300; unset means no limit). 2.1.301
  adds `CLAUDE_CODE_RETRY_WATCHDOG_MAX_USAGE_LIMIT_WAIT_MS`, a budget for the waits on a
  usage-limit 429 (`anthropic-ratelimit-unified-status: rejected`): a reset further
  away than what is left ends the request with `api_request_usage_limit_wait_too_long`,
  unless the overage status header says `allowed` or `allowed_warning`. The self-hosted
  runner's spawn env sets `CLAUDE_CODE_RETRY_WATCHDOG: "1"`. 2.1.305 adds
  `CLAUDE_CODE_RETRY_WATCHDOG_USAGE_LIMIT_RECHECK_MS` (in 2.1.306, not 2.1.304; digits
  only, 60,000 to 10,800,000; unset means no recheck): during a usage-limit wait CC asks
  whether the limit was lifted about every that many ms (±25%), while more than 30 s of
  the wait remain, and retries at once when it was; after a "lifted" that met another
  usage-limit 429 the gap grows, up to 3 h. Without `CLAUDE_CODE_RETRY_WATCHDOG` no wait is
  long enough for it to act (`strings`, 2026-10-21, not run). Koloft sets none of the
  four; what the mode does when run, beside no variable set, is in the next bullet. The
  `CLAUDE_CODE_*` names the 2.1.300 binary adds over 2.1.299 (`strings`, 2026-10-15; pointers, none read):
  `ATTACHMENTS_BY_PATH`, `FILE_READ_MAX_PDF_PAGES_PER_MESSAGE`,
  `FILE_READ_MAX_PDF_PAGES_PER_TURN`, `HIDE_REPLY_SERVER_NAME`,
  `MESSAGES_PROMPT_CACHE_TTL`; gone: `FORCE_SANDBOX`. The
  `CLAUDE_CODE_*` names the 2.1.299 binary adds over 2.1.296 (`strings`, 2026-10-14;
  pointers, none read): `ARTIFACT_PUBLISH_EDITS`, `AUTO_MODE_COMPACT_THREAD_RULE`,
  `CCR_WORKER_SOCKET`, `DISABLE_FILE_MENTIONS`, `ENABLE_SHARE_BUNDLE`,
  `JIT_POLICY_AFTER_STARTUP`, `LAZY_ENV_GETTERS`, `MCP_ALWAYS_LOAD_JOIN_BEFORE_INPUT`,
  `MCP_SERVE_INTERFACE_MIN_VERSION`, `REMOTE_MCP_CONFIG`,
  `SANDBOX_LEAVE_DENIES_TO_SRT_WIN`, `SANDBOX_LEAVE_PARENT_FOLDERS_ALONE`,
  `SETTLE_TOUCHED_FILES` (gone again in 2.1.306), `STRICT_INLINE_SHELL_RM_PROMPT`,
  `TRANSCRIPT_SLIM_TOOL_RESULTS`; gone: `WEBSEARCH_CITATIONS_DECLARED`.
- **At a usage limit that resets within a day an interactive session waits and goes on by
  itself, with no variable set; unattended retry mode waits inside the turn instead.**
  2026-12-24, CC 2.1.358 linux-arm64 (`npm pack`), the e2e SSH lab image with `--network
  none`, a non-root user, the TUI in a python pty that answers its OSC 7501
  query, `pyte` for the screen, a throwaway `HOME`, a made-up `CLAUDE_CODE_OAUTH_TOKEN`, a logging hook on 11 events, and
  a stand-in Messages API whose 429 carried `anthropic-ratelimit-unified-status: rejected`
  and the reset; one run per case. The changelog has the first half since 2.1.234 (the
  `/config` setting "Continue automatically at usage limit") and, at 2.1.314,
  says it goes on at most three times without a prompt from the person; that stop was not
  run.

  | What the stand-in answered | No variable set | `CLAUDE_CODE_RETRY_WATCHDOG=1` |
  | --- | --- | --- |
  | 5-hour limit, reset 40 to 70 s away | `StopFailure` (`rate_limit`) and OSC 7501 `error` at once; the screen says "set to continue automatically at 1:11pm"; 50 to 80 s after the reset CC sends itself a prompt and the turn ends with `Stop` | no hook, OSC 7501 stays `working`; the screen says "5-hour limit reached · retrying in 56s (1:08pm) · attempt 1/300"; it asks again within 2 s of the reset, then `Stop` |
  | 5-hour limit 20 h away, weekly limit 4 h or 23 h away | the same line with the later time | 5-hour limit 1 h away: waits, as above |
  | 5-hour limit 30 h away, weekly limit 25 h or 3 days away | `StopFailure`, then a menu: "1. Stop and wait for limit to reset", "2. Wait here, then continue automatically at …", "3. Upgrade your plan"; OSC 7501 `blocked`, `msg` "dialog open", no `kind` | weekly, 3 days: "Weekly limit reached · retrying in 5h", `working` |
  | 529 `overloaded_error` every time | `StopFailure` after 11 requests in 168 s | with `…_MAX_WAIT_MS=60000`, `StopFailure` at 60 s; with no budget and `CLAUDE_CODE_MAX_RETRIES=10`, still `working` at 420 s, 10 requests up to 144 s apart, the next one 5 min away |
  | 500 `api_error` every time | `StopFailure` after 11 requests in 183 s | still `working` at 420 s after 17 requests; the budget does not count for it, `CLAUDE_CODE_MAX_RETRIES=10` brings back 11 requests |

  - **A budget that is too small ends the turn, not the wait.** A reset further away than
    `…_MAX_USAGE_LIMIT_WAIT_MS` gives `StopFailure` at once, one further than
    `…_MAX_WAIT_MS` alone gives it when that budget is spent, and in both the session is
    then where it is with no variable set: with a 20 s budget and a reset 60 s away it still
    went on by itself after the reset, and with a 24 h budget the 3-day weekly limit opened
    the menu. The budget is per request: under 90 s, two waits of 60 s in one turn both
    passed.
  - The prompt CC sends itself is "Your claude.ai usage limit has reset. Continue the task
    you were working on when the limit was reached; do not repeat work that is already
    complete." It fires `UserPromptSubmit` and a `Notification` of type
    `quota_auto_resume_fired`; its transcript record has `isMeta: true`, `origin.kind:
    "auto-continuation"` and `promptSource: "system"`. A message typed during the wait goes
    out at once, meets the limit and starts a new wait.
  - A sign-in that is not a claude.ai login (`ANTHROPIC_AUTH_TOKEN`) retried
    the same 429 inside the turn with no variable set, 67 s later (`retry-after` said 60).
  - Esc during a wait of unattended retry mode fires `Interrupt` and ends the turn.
  - Not run: a real account at its limit, darwin-arm64, 2.1.293.
- **A new directory always asks for trust on its first launch**, and
  `--dangerously-skip-permissions` does not skip that question ("Quick safety check: Is
  this a project you created or one you trust?", default answer "No, exit"). **From
  2.1.329 the question adds one line when the folder's own settings declare hooks**:
  `⚠ This folder configures hooks that can run commands without asking, declared in
  .claude/settings.json`; the options (`❯ No, exit` / `Yes, I trust this folder`), the
  footer and ↓ then Enter (which writes `hasTrustDialogAccepted: true`) are as on
  2.1.328, which does not draw that line for the same folder; hooks given only through
  `--settings` add no line, and a trust entry written beforehand still skips the
  question. Measured 2026-11-20 on 2.1.328 and 2.1.329, a python pty drawn through
  `pyte`, a scratch `HOME`, a stand-in Messages API, one run per case. On 2.1.331
  (2026-11-24, beside 2.1.330, the same setup, one run per size) the text, options and
  footer are unchanged and the 100×30 screens identical; at 80×15 2.1.330 scrolls the
  top rule, `Accessing workspace:` and the start of the path off screen, while 2.1.331
  drops the blank lines and keeps the whole path in view; a trust entry written
  beforehand for the folder's real path still skips the question. **2.1.332 draws
  the same words** under "Accessing workspace: <folder>": "Quick safety check: Is this a
  project you created or one you trust? (Like your own code, a well-known open source
  project, or work from your team). If not, take a moment to review what's in this
  folder first." then "Claude Code'll be able to read, edit, and execute files here.",
  "Security guide", the two options and "Enter to confirm · Esc to cancel" (2026-11-29,
  Linux arm64 from `npm pack`, Docker with no network, tmux 120×40, a scratch `HOME`
  with `hasCompletedOnboarding` and a made-up `apiKeyHelper`, a fresh one-commit repo,
  one run, the screen read at 12 s). A worktree
  created under an already-trusted repo inherits the trust and asks nothing. Anything
  automated that launches CC in a folder for the first time therefore stalls on a
  question. The answer is recorded in `~/.claude.json` as
  `projects[<absolute path>].hasTrustDialogAccepted: true` (key name read off the
  2.1.263 binary with `strings`, 2026-09-06), and ancestors count — **but only up to the
  top of the git repo the folder is in.** Outside any git repo every ancestor counts;
  inside one, only the folder and its ancestors up to and including the repo's top
  folder; in a linked worktree (`.git` is a file), the top folder is the main repo's
  (the folder above the git dir its `gitdir:` entry's `commondir` names; `commondir` is
  read off the 2.1.310 binary, not run — the worktree probed sat inside its main repo,
  where `commondir` and the path shape agree, so a bare repo's worktree is not probed
  yet). So a repo
  under a trusted folder asks again: a folder that sat quietly under a trusted parent
  asked for trust on the next launch after `git init` in it, and stopped asking once
  `.git` was removed; with only the repo trusted, neither a subfolder nor
  `.claude/worktrees/w` asked. Measured 2026-10-24 on CC 2.1.310: a temp `HOME` with a
  `.claude.json` of `hasCompletedOnboarding: true` plus the trust entries, the binary
  run in a pty (`script -q`) under `perl -e 'alarm 8; exec @ARGV'`, looking for
  `Quick safety check` in what it drew. The same binary's code (`strings`) walks up and
  stops at the repo top; it also checks the folder's own key first, and gives no
  ancestor's trust to a folder outside the repo top it found (a worktree placed outside
  its main repo) — read, not run. **A `.git` file whose git dir has no readable
  `commondir` makes its own folder the top.** Measured 2026-10-27 on CC 2.1.311, the same
  temp-`HOME` method (the binary in a python pty for 9 s; a "no" run drew the main screen
  instead), two runs per case, same answer both times. A real submodule `P/R/sub` (made
  with `git submodule add`; its git dir `P/R/.git/modules/sub` has no `commondir`), and
  the same shape made with `git init --separate-git-dir`: asked with only `P/R` trusted
  and with only `P` trusted, did not ask with `P/R/sub` trusted. A worktree whose main
  repo is gone (`P/W/.git` naming a git dir that no longer exists): asked with only `P`
  trusted, did not ask with `P/W` trusted. Such a worktree at `P/Q/W`, inside a plain repo
  `P/Q`: asked with only `P/Q` trusted and with only `P` trusted. Controls: with nothing
  trusted it asked; with only `P` trusted, a launch in the repo `P/R` asked. The code also
  holds a second path, marked by the word `rootOnly`, where only one folder's own entry
  counts; in 2.1.311 the check that turns it on always says no, so it never runs (read
  with `strings`, not run) — look for `rootOnly` again on each upgrade. `claude --help`
  (2.1.281) adds that `-p`, or a stdout that is not a TTY, skips the trust dialog.
  **An older `<config dir>/.config.json` can stand in for `~/.claude.json`** (the config
  dir is `CLAUDE_CONFIG_DIR`, else `~/.claude`): through 2.1.296 its mere existence made
  CC read it instead, so an empty one left by a sandboxed command hid the trust and the
  login (the 2.1.299 changelog's Linux fix); 2.1.299 takes it only when it is non-empty,
  or empty but writable while no `~/.claude.json` exists. Read from the 2.1.296 and
  2.1.299 binaries, macOS and linux-arm64 alike (`strings`, 2026-10-14). So the trust
  Koloft writes into `~/.claude.json` on a remote machine holds unless that machine has
  such a file.
- **`-w` in a never-trusted repo does not ask — it refuses and exits.** `claude -w <name>`
  prints `Error creating worktree: Workspace trust not yet accepted. Run \`claude\` once
  in this directory and accept the trust dialog, then retry with --worktree.` and exits
  in about 0.4 s; no worktree is made. **A bare `{"hasTrustDialogAccepted": true}`
  entry is enough**: with only that under the repo's path, the same command made the
  worktree (locked, branch `worktree-<name>`) and opened the session. **The key must be
  the real path**: launched from `/var/folders/…` (a symlink to `/private/var/…`, with
  `PWD` set to the symlink path), a key written as `/var/…` was ignored and `-w`
  refused again; `/private/var/…` worked. **The launch folder is what counts, not the
  repo's top folder**: launched from a subfolder of the repo, with only that subfolder
  trusted, `-w` made the worktree at the top folder's `.claude/worktrees/` and started.
  Measured 2026-09-23, CC 2.1.281, pty probe on a throwaway one-commit repo under
  `$TMPDIR`, no trusted ancestor.
- That CC on Linux reads `projects[<real path>].hasTrustDialogAccepted` and treats
  `--name` / the text after `--` exactly as measured above on macOS is **inferred, not
  checked** on a real machine (2026-09-24).
- **A folder entry written by `TRUST_CWD_JS`, the script a remote tab runs, still skips
  the trust question on 2.1.331 and 2.1.332** (2026-11-25, darwin-arm64 only, a python
  pty with `pyte`, a scratch `HOME`, a stand-in Messages API, 1 run per build): with only
  `hasCompletedOnboarding` the launch drew "Quick safety check"; after the script wrote
  the folder's entry it opened on the main screen, also for a `git init` folder on
  2.1.332. The local tab's writer (`acceptClaudeTrust`) and linux-arm64 were not rerun.
- **2.1.353 asks for folder trust in far fewer words, and "Quick safety check" is gone
  from the screen; the trust Koloft writes still skips the question, on Mac and Linux.**
  2026-12-19, CC 2.1.353 beside 2.1.352, the TUI in a python pty with `pyte` at 120×40,
  a scratch `HOME` whose `.claude.json` held only `hasCompletedOnboarding` before each
  run, a stand-in Messages API, Koloft's tab env (`TERM=xterm-256color`,
  `COLORTERM=truecolor`, no `TERM_PROGRAM`, `CLAUDE_CODE_FORCE_SYNC_OUTPUT=1`,
  `CLAUDE_CODE_DECSTBM=1`) and the terminal answering the OSC 7501 query with
  `PROGRAM_STATUS_REPLY`; one run per case per build.
  - 2.1.353 draws `Trust this folder?`, the path in a `│` box, `Files here can run code
    without asking. Learn more: https://code.claude.com/docs/en/permissions`, then
    `❯ No, exit` / `Yes, I trust this folder` and `enter to confirm · esc to cancel`. In a
    subfolder of a repo or in a worktree it draws `Trust this repository?` with the
    repo's top folder (a worktree's main repo) in the box and `Yes, I trust this
    repository`. In the home folder it adds `This is your home folder, so Yes lasts for
    this session only.` 2.1.352 drew the old words (`Accessing workspace:`, `Quick safety
    check: Is this a project …`, `Claude Code'll be able to read, edit, and execute files
    here.`, `Security guide: …`); in a subfolder or worktree it added `This folder is part
    of the repository at:` with the repo top and `Saying yes trusts that whole repository
    …`, its Yes row reading `Yes, I trust this folder and its repository`. The string
    `Quick safety check: is this a project you created or one you trust?` is still in
    the 2.1.353 binary (`rg -a`) but did not show in any run; where it shows was not
    looked for. `rootOnly` is in both binaries once (`rg -a -c`).
  - ↓ then Enter answered Yes on both builds in a plain folder, a `git init` folder, a
    subfolder two levels down in a repo, a worktree at `.claude/worktrees/w` and the home
    folder. Both builds then wrote `hasTrustDialogAccepted: true` under the folder's own
    path in a plain folder or a repo's top, under the repo's top folder for a subfolder
    or a worktree, and `false` under the home folder (trust for that run only).
    Koloft's `claudeTrustsFolder` read each file CC wrote the same way CC did: trusted,
    except for the home folder.
  - With the entry Koloft's `acceptClaudeTrust` writes before a launch (the launch
    folder's own real path), neither build asked in a plain folder, a repo's top, a
    subfolder two levels down in a repo, a worktree at `.claude/worktrees/w`, or the home
    folder; the session opened on the main screen and ran one turn. With only the repo's
    top folder trusted beforehand (so `acceptClaudeTrust` wrote nothing more), a launch
    in a subfolder two levels down and one in a worktree at `.claude/worktrees/w` did not
    ask either, on both builds.
  - linux-arm64, once per build, in the e2e SSH lab image (Docker, `--network none`, tmux
    3.3a with Koloft's `TMUX_CONF`, claude under Koloft's `status-relay.py`), the folder
    entry written by `TRUST_CWD_JS` (node in the image): no question in a plain folder, a
    subfolder of a repo or a worktree; with no entry the same 2.1.353 / 2.1.352 words as
    on the Mac, ↓ then Enter started the session and wrote the repo top for a subfolder.
  - The OSC 7501 report is the same on both builds and both platforms, for a folder and
    for a repository alike: `state=blocked:app=claude-code:kind=permission:msg=<base64
    "trust this folder">` at once, a bare `state=clear` about 2 s later on Yes, then
    `idle`.
  - Rechecked 2026-12-22 on 2.1.355 beside 2.1.353, darwin-arm64, one run per case per
    build: the same words, keys and OSC 7501 report in a repo's top folder, and no question
    with Koloft's entry there or in a worktree at `.claude/worktrees/w`.
- **A child claude inherits the parent's session markers and stops writing its
  transcript.** With `CLAUDE_CODE_CHILD_SESSION=1` in the environment the launched
  session prints `⚠ Transcript saving is off — inherited CLAUDE_CODE_CHILD_SESSION
  marker · restart with CLAUDE_CODE_FORCE_SESSION_PERSISTENCE…` and creates no jsonl at
  all. The sibling markers leak effort and messaging the same way. Seen 2026-09-24 on
  CC 2.1.281 with `env` inside a Bash tool call: `AI_AGENT`, `CLAUDECODE`,
  `CLAUDE_CODE_CHILD_SESSION`, `CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_CODE_EXECPATH`,
  `CLAUDE_CODE_MESSAGING_SOCKET`, `CLAUDE_CODE_MESSAGING_TOKEN`,
  `CLAUDE_CODE_SESSION_ATTENDED`, `CLAUDE_CODE_SESSION_ID`, `CLAUDE_EFFORT`,
  `CLAUDE_PID`. A background session (§5) also sets `CLAUDE_JOB_DIR=~/.claude/jobs/<short id>`.
  **A claude started with an inherited `CLAUDE_JOB_DIR` takes that job's name**: seen
  2026-09-27 on CC 2.1.283. A dev build of Koloft was started from a background
  session's Bash, and two sessions it launched in another folder were registered in
  `~/.claude/sessions/` under the parent job's name (`nameSource: "auto"`). Their
  environment held the parent's `CLAUDE_JOB_DIR` and `CLAUDE_PID`. Which of the two
  does it was not isolated.
- **Every process a claude starts carries `CLAUDECODE=1`** (the Bash tool's shell and
  everything under it; seen 2026-09-23 and again 2026-09-24 on CC 2.1.281).
- **2.1.337 keeps the transcript of an interactive claude started under another session's
  `CLAUDE_CODE_CHILD_SESSION`; 2.1.336 kept none.** 2026-12-05, CC 2.1.336 and 2.1.337
  linux-arm64, the e2e SSH lab image, `--network none`, a raw python pty (no tmux), a
  stand-in Messages API, one turn then `/exit`, with `CLAUDECODE`,
  `CLAUDE_CODE_CHILD_SESSION`, `CLAUDE_CODE_SESSION_ID`, `CLAUDE_CODE_ENTRYPOINT` and
  `CLAUDE_PID` set: 2.1.336 showed `Transcript saving is off — inherited
  CLAUDE_CODE_CHILD_SESSION marker` and wrote no `.jsonl`; 2.1.337 wrote one and printed
  the resume line. 2.1.337 still turns saving off when the new
  `CLAUDE_CODE_STARTER_SAVES_NOTHING=1` is set too (measured), or when the server flag
  `tengu_cosmic_cerf` is off (`strings`); `CLAUDECODE=1` alone kept the transcript on
  2.1.336 (measured). `strings`: 2.1.337 marks such a transcript `nestedSession` and
  leaves it out of `/resume` ("started by another session"). Koloft's own tabs never carry
  these names: `ptyManager` drops every `CLAUDE_CODE_*` and `CLAUDECODE` before a tab
  starts. An interactive claude that an agent starts from its Bash tool inside a tab does
  carry them, so on 2.1.337 its transcript lands under `~/.claude/projects` with the
  `nestedSession` mark (what the mark looks like and when `/resume` hides it: §2).
- **A claude cleans up its own background shells, but not a program that detaches
  itself.** Measured 2026-09-23 on CC 2.1.281 in tmux. A `run_in_background` `sleep
  900` ran in its own process group under claude, and SIGHUP to claude took the shell
  and the `sleep` down with it. A program that re-parents itself to launchd lives on,
  and it still carries `CLAUDE_CODE_SESSION_ID=<id>` and `CLAUDE_PID` in its
  environment. Examples: an Android emulator's `qemu`, still running three days after
  its session; an `adb` server; the OrbStack app. So "programs this session left
  running" = processes with ppid 1 whose environment names that session id.
- **Since 2.1.309 the dangerous-`rm` check in bypass mode denies at once only where an
  SDK host draws its own permission card; a TUI still gets the dialog.** Read from the
  2.1.309 binary with `strings`, 2026-10-23, not run: the `tengu_splendid_horizon`
  settings gained `denyOnHostCard` (default `true`) beside `enabled`, `showDialog`,
  `timeoutMs: 120000` and `maxDialogTimeouts: 3`, and the deny-at-once path needs a flag
  the SDK's dialog handler sets inside the process — not `CLAUDE_CODE_ENTRYPOINT` or any
  env name. With no such host the 2.1.308 path runs unchanged
  (`CLAUDE_CODE_DISABLE_DANGEROUS_RM_TIMEOUT` still turns it off). Koloft runs the TUI
  in a pty and sets no `CLAUDE_CODE_ENTRYPOINT`, so its tabs are never taken for the
  Desktop app or VS Code.
- **Since 2.1.337 a `-p` run in auto mode ends with exit 1 and `is_error: true` when the
  safety check could not judge an action, though its answer is whole.** 2026-12-05,
  darwin-arm64, a stand-in Messages API that answers the classifier with no verdict,
  `-p --output-format stream-json --verbose --permission-mode auto` (and, the same, user
  settings `permissions.defaultMode: "auto"` with no permission flag plus `--allowedTools
  Bash(git:*) Read Grep Glob Agent`), the model asking for `rm -rf ../<missing dir>`; one
  run per cell. 2.1.337: exit 1, result `subtype: "success"`, `is_error: true`, `result`
  the model's reply, `errors: ["Auto mode could not check some actions Claude tried, so
  they did not run: Bash. … [auto_mode_unchecked]"]`, the denial tagged
  `auto_mode_unchecked: "no_verdict"`. With `--output-format json` (no `--verbose`) and
  that `--allowedTools` list, stdout was that one result object, `errors` and
  `permission_denials` in it, every such error ending `[auto_mode_unchecked]`; stderr
  repeated the error after `Error: `. 2.1.336: exit 0, `is_error: false`.
  `CLAUDE_CODE_DISABLE_UNCHECKED_ACTIONS_ERROR=1` gives 2.1.337 exit 0 and `is_error:
  false`. A `-p` with no permission flag and no `defaultMode` started in `default` on
  both. Assist's argv (`--tools ''`, `--setting-sources ''`) cannot reach it: on 2.1.337,
  prompt on stdin and an `ANTHROPIC_API_KEY`, it exited 0 with the answer alone on stdout
  and a request with `tools: []`; with the stand-in refusing the model (404
  `not_found_error`) stdout was `There's an issue with the selected model
  (no-such-model). …` and exit 1 — the same as 2.1.336. A real review hitting this needs
  the live safety check to fail (an outage, a limit); that is inferred, not checked.
- **Since 2.1.340 `--permission-mode acceptEdits` asks before every `mv`; an allow rule
  `Bash(mv *)` stops it.** 2026-12-09, CC 2.1.339 and 2.1.340, `claude -p --output-format
  stream-json` with logging `PreToolUse`, `PermissionRequest`, `PermissionDenied` and
  `PostToolUse` hooks, a stand-in Messages API returning one Bash `tool_use`, the binary
  run directly (not through Koloft's shim) in a throwaway `HOME` and `CLAUDE_CONFIG_DIR`
  (an `apiKeyHelper` key, the folder trusted, `--strict-mcp-config` with no servers),
  darwin-arm64 and linux-arm64 (the e2e SSH lab image, Docker `--network none`, user
  `node`), one run per case:

  | command (inside the project) | 2.1.339 acceptEdits | 2.1.340 acceptEdits | 2.1.340 acceptEdits + `Bash(mv *)` in `--settings` |
  | --- | --- | --- | --- |
  | `mv a.txt b.txt` | ran | `PermissionRequest`, denied "This command requires approval" | ran |
  | `mv sub sub2` (a folder), `mv <abs>/a.txt <abs>/b.txt` | ran | denied, as above | ran |
  | `mkdir d && mv a.txt d/` | ran | denied "This Bash command contains multiple operations. The following part requires approval: mv a…" | ran |
  | `mkdir`, `touch`, `cp`, `rm` | ran | ran | ran |

  (Linux ran `mv`, `touch` and `mkdir` only.) `default` mode asked for all of these on
  both builds; `--dangerously-skip-permissions` ran the single commands on both (the
  chain was not run there). `--permission-mode auto` was the same on both builds against
  the stand-in, which cannot run auto mode's safety check: `touch c.txt` ran, while `mv
  a.txt b.txt` and the chain got "Auto mode is unavailable: its safety check does not run
  for this session, so Bash was not run." and ran with `Bash(mv *)`; with the real
  service, not probed. The rule widens nothing else: `mv ../out.txt ../out2.txt` and `mv
  a.txt ../moved.txt` (outside the project) asked on both builds with or without it, and
  so did `git mv`. But in `--permission-mode default` the same rule let an in-project `mv
  a.txt b.txt` run with no ask, on both builds (both ask there without the rule) — so a
  rule written for every tab would also drop the ask after the person switches the tab
  to manual mode. Koloft dependents: a Claude tab or scheduled job started with "Let it
  edit files without asking" (`claudeArgv` adds `--permission-mode acceptEdits`;
  `LAUNCH_PERMISSION.acceptEdits` in `cronRunner.ts`; a new job defaults to `same`,
  `NEW_JOB_PERMISSION`) now stops at a question for each `mv` (the TUI box is in §14).
  That a scheduled run held there keeps its later runs "skipped: the last run is still
  open" until someone answers is inferred from `openRunOf` / `holdsTheNextRun`
  (`src/shared/cronHistory.ts`, called from `cronRunner.ts`), not run. Koloft does not
  add the rule: its own `PermissionRequest` hook answers for a scheduled job (§14).
  - **The rule alone reaches outside the project.** 2026-12-26, CC 2.1.358, linux-arm64
    (the e2e sshd image, Docker `--network none`), `claude -p --permission-mode acceptEdits`,
    a throwaway `HOME`, a stand-in Messages API, one run per case. `deep/l` is a link to a
    folder outside the project.

    | command | with `Bash(mv *)` |
    | --- | --- |
    | `mv a.txt b.txt`, a quoted name, a folder | runs |
    | `mv a.txt ../out/x`, `mv a.txt deep/l/x`, `mv a.txt ~/x` | asks |
    | `mv deep d2 && touch d2/l/x`, also with `rm`, `cp`, `echo … >`, or joined by `;` or a newline | runs, reaches outside |
    | `mv deep t/deep/l/secret t/`, also behind `timeout 5` | runs, takes the outside file |
    | `mv deep d2`, then `touch d2/l/x` as a second call of the same reply | the second asks |

    Claude Code checks each path before anything has moved. A `PreToolUse` hook that says
    `ask` for such lines closes this, but its `ask` goes before the person's own allow
    rules: with their own `Bash(mv *)`, `mkdir d && mv a.txt d/` then stops too.
- **Since 2.1.340 a `-p` run that cannot save its transcript says so on stderr only.**
  2026-12-09, CC 2.1.339 and 2.1.340 darwin-arm64, run directly in a throwaway `HOME` and
  `CLAUDE_CONFIG_DIR` (an `apiKeyHelper` key) against a stand-in Messages API, `claude -p`
  with text, `json` and `stream-json --verbose` output, the config folder's `projects/` made read-only (mode
  555): 2.1.340 wrote to stderr "Warning: Claude Code couldn't save this session's
  transcript under <CLAUDE_CONFIG_DIR> (permission denied, EACCES). If you resume this
  session, some or all of this conversation may be missing. Check that this system user
  can write to that folder …"; 2.1.339 wrote nothing. On both builds stdout was the same
  (`ok`, the same 26 `json` keys, `system:init assistant result:success`) and the exit
  code 0. With `projects` a plain file, or a writable folder, neither build warned. With
  `--no-session-persistence` (Koloft's one-shot, `CLAUDE_ONE_SHOT`) neither build warned
  on the read-only folder. Koloft's one-shot answer is read from stdout
  (`answerFrom(stdout)`), so the warning on stderr does not reach it (read from the code,
  not run).
- **Auto mode's billing notice behind a gateway does not wait under `-p`.** 2026-12-10,
  CC 2.1.340 and 2.1.341 darwin-arm64, the setup of the §12 bullet on that notice: the
  notice went to stderr and the debug log said "no dialog surface to warn on, continuing
  in auto mode", on both builds.
- **A plain `-p` reads the same on 2.1.345.** 2026-12-11, darwin-arm64, beside 2.1.341,
  a throwaway `HOME` with an `apiKeyHelper` key, a stand-in Messages API, `claude -p hello
  --output-format json`, one run each: exit 0, stderr empty, and the same result keys and
  values apart from ids and times on both. The 53 `--help` pages a crawl of the
  `Commands:` lists reached (the root, its subcommands and theirs) are byte-identical
  between the two builds; neither lists `login` or `logout`.
- **Since 2.1.346 a `-p` whose custom command or skill cannot build its prompt exits 1,
  not 0; the rest of `-p` and `--help` reads the same.** 2026-12-12, darwin-arm64,
  beside 2.1.345, a throwaway `HOME` with an `apiKeyHelper` key, a stand-in Messages API,
  one run per case per build. `claude -p hello --output-format json`: exit 0, stderr
  empty on both. Koloft's own one-shot line (`claudeCatalog.ts`: `-p
  --no-session-persistence --setting-sources '' --strict-mcp-config --mcp-config
  {"mcpServers":{}} --system-prompt … --tools ''`, the prompt on stdin, the key as
  `ANTHROPIC_API_KEY`) printed the stand-in's answer and exited 0 on both. A command
  `~/.claude/commands/bad.md` whose body holds ``!`false` ``: `claude -p /bad` printed
  `Shell command failed for pattern "!`false`": ` and sent no request on both, exit 0 on
  2.1.345 and 1 on 2.1.346; with `--output-format json` the same exit codes, and on both
  the result still said `"subtype":"success"`, `"is_error":false`. A project skill whose
  shell line needs approval (``!`exit 3` ``): `Shell command permission check failed …
  This command requires approval`, exit 0 then 1. A command whose shell line works exited
  0 on both. The 58 `--help` pages a crawl of the `Commands:` lists reached (the root,
  its subcommands and theirs, among them `agents`, `respawn`, `purge` and `auth login`)
  are byte-identical between the two builds. The changelog's fix for commands with a
  `timeout` over 10 minutes being stopped early in `-p` was not run: Koloft's one-shot
  passes `--tools ''`, so its runs call no command (read from the code).
- **`-p` and `--help` read the same on 2.1.347.** 2026-12-15, darwin-arm64, beside
  2.1.346, a throwaway `HOME` with an `apiKeyHelper` key, a stand-in API: `claude -p
  hello` exit 0 on both. The 58 `--help` pages a crawl of the `Commands:` lists reached are
  byte-identical. Koloft's own one-shot line was not rerun. Koloft's `default` permission
  passes no flag (`claudeArgs.ts`), so a tab can start in auto mode and could meet the
  2.1.347 changelog's prompt to allow an action auto mode blocked (`ctrl+x y` / `ctrl+x o`);
  `ctrl+x y` is in 2.1.346 too (`strings`); the prompt was not probed.
- **`--help` reads the same on 2.1.348, except `--allow-account-switch`'s wording.**
  2026-12-16, darwin-arm64, beside 2.1.347, a throwaway `HOME`: the 58 `--help` pages a
  crawl of the `Commands:` lists reached are byte-identical except the root page, where
  "let your claude.ai account continue" became "let your current sign-in continue". None
  of Koloft's own `-p` lines resumes a session (`claudeCatalog.ts`, `code-review.mjs`, the
  remote warm-up; read from the code), so the 2.1.348 changelog's stop before a plan's
  chat goes on under a Console API key does not reach them.
- **`--help` reads the same on 2.1.351, except `mcp`'s command list.** 2026-12-17,
  darwin-arm64, beside 2.1.348, a throwaway `HOME`: the 58 `--help` pages a crawl of the
  `Commands:` lists reached are byte-identical except `claude mcp --help`, where `list`
  became `list [options]`; `claude mcp list --help` itself is unchanged.
- **Since 2.1.352 a `-p` answer holds every text block of the last reply, and a reply that
  ends in thinking still gives its text.** 2026-12-18, darwin-arm64, beside 2.1.351, a
  throwaway `HOME` with an `apiKeyHelper` key, a stand-in Messages API whose last reply held
  the blocks below, `claude -p … --allowedTools 'Bash(echo:*)'` in text, `json` and
  `stream-json --verbose` output, one run per cell; the three formats gave the same text:

  | the last reply's blocks | 2.1.351 | 2.1.352 |
  | --- | --- | --- |
  | text A, text B | `B` | `AB` (nothing between) |
  | text A, thinking, text B | `B` | `A\n\nB` |
  | text A, thinking | empty | `A` |
  | thinking, text A, thinking | empty | `A` |
  | (turn 1: text, a Bash call) then text A | `A` | `A` |
  | (turn 1 the same) then text A, thinking, text B | `B` | `A\n\nB` |
  | (turn 1 the same) then text A, thinking | empty | `A` |

  "Empty" is a text stdout of `"\n"` and a `json` `result` of `""`. Text written before a
  tool call stays out on both builds. Every run exited 0 with `is_error: false`. Koloft's
  own one-shot line (`claudeCatalog.ts`, the prompt on stdin, `ANTHROPIC_API_KEY`, `--model
  haiku --effort high`) gave the same: text then thinking printed `"\n"` on 2.1.351 and the
  text on 2.1.352; text, thinking, text printed the last text, then both. What Assist's
  callers make of the longer answer, read from the code, not run: Assist takes stdout whole
  (`answerFrom: (stdout) => stdout`) and returns a blank answer as an answer, not a miss; a
  title takes the first line of 40 characters or fewer that does not end like a sentence
  (`nameFromReply` in `sessionTitle.ts`), so a short first part could now become the title
  where 2.1.351 gave the last part, and a blank answer fell back to the task's first line;
  a worktree name takes the first single-word line holding a `-`; the handover translation
  is used only when the reply has exactly two non-empty lines (`handoverPreamble.ts`), so an
  extra first part makes it fall back to the English text; the ⌘P router takes the last JSON
  object (`parseRoute`); the reader-doc check reads every line as a possible path
  (`readerDocs.ts`). `/code-review`'s own result does not get this fix (§20). The 58
  `--help` pages a crawl of the `Commands:` lists reached are byte-identical between the two
  builds.
- **On 2.1.353 Koloft's one-shot prints a stand-in's replies as 2.1.352 does, and its
  request tells the model it has no tools.** 2026-12-19, darwin-arm64, beside 2.1.352, a throwaway `HOME`, a
  stand-in Messages API, Koloft's own one-shot line (`claudeCatalog.ts`, the prompt on
  stdin, a made-up `ANTHROPIC_API_KEY`), 2 runs per case per build. stdout was the same on
  both: a text reply `PLAIN-ANSWER.\n`; text, thinking, text `PART-ONE.\n\nPART-TWO.\n`;
  text then thinking `THE-ANSWER.\n`; `--model haiku --effort high` the same; exit 0 and an
  empty stderr every time. The request, masked for ids and `cc_version`, differs in one
  line: 2.1.353's environment message adds "You have no tools that can run commands or read
  or write files. The only exception is a tool that your instructions describe together
  with the text to write to call it." (the changelog's fix for "made-up tool calls and test
  results when all tools are turned off with `--tools ""`"; what a real model does with the
  line was not probed); `tools` stays `[]`, `thinking`
  `{"type":"adaptive","display":"omitted"}`, and the system blocks the billing line, "You
  are a Claude agent, built on Anthropic's Claude Agent SDK." and the given text. With
  `--system-prompt ' '` both builds answered; 2.1.352 sent the blank text as a third system
  block and 2.1.353 left it out (the changelog's 400 "when the system prompt was only
  whitespace" needs a server that refuses it; the stand-in does not). Every one-shot job
  passes a named constant as its system text (`sessionTitle.ts`, `handoverPreamble.ts`,
  `readerDocs.ts`, `sessionRoute.ts`; read, not run). With `--output-format json` the result
  keys were the same on both and `result_index` was 0. A plain `-p` whose background command
  started a second turn (`--output-format json`, `--allowedTools Bash`, one run each) printed
  one JSON line on both with `result` the second turn's answer and `result_index: 1`;
  2.1.353 adds `"earlier_results": ["<first turn's answer>"]` (the changelog's "the answers
  of earlier turns, when background work starts another turn"). Koloft reads the one-shot's
  stdout as text, so the new key does not reach it. The changelog's empty result "when a
  reply switched to a fallback model partway through" was not probed; the one-shot passes
  no `--fallback-model`, and whether a switch can happen without it (a server-side one, as
  in the classifier bullet of §7) was not read.
- **On 2.1.355 Koloft's one-shot differs only in the model its alias gives; a reply with no
  text is asked for once more.** 2026-12-22, darwin-arm64, beside 2.1.353, a throwaway
  `HOME`, a stand-in Messages API, Koloft's own one-shot line (`claudeCatalog.ts`, the
  prompt on stdin, a made-up `ANTHROPIC_API_KEY`), 2 runs per cell per build:

  | `--model` / `--effort` | 2.1.353 sends | 2.1.355 sends |
  | --- | --- | --- |
  | none | `claude-opus-5-5`, medium | `claude-opus-5-6`, medium |
  | `haiku` | `claude-haiku-5-5`, medium | the same |
  | `sonnet` / `low` | `claude-sonnet-5-5`, low | `claude-sonnet-5-6`, low |
  | `opus` / `high` | `claude-opus-5-5`, high | `claude-opus-5-6`, high |

  All send `thinking` `{"type":"adaptive","display":"omitted"}`, `tools: []` and the same
  three system blocks. With `ANTHROPIC_API_KEY`, `-p` on 2.1.355 also adds
  `fallback-credit-2026-06-01` to `anthropic-beta` for the 5.5 and 5.6 Opus and Sonnet
  models; with an `apiKeyHelper` key, an OAuth token or `ANTHROPIC_AUTH_TOKEN` it does not.
  Stdout is the same on both builds and for all four: a text reply `PLAIN-ANSWER.\n`; text,
  thinking, text `PART-ONE.\n\nPART-TWO.\n`. When the reply's only words sit in a `thinking`
  block, CC asks once more with a `<system-reminder>` "[Your previous response had no
  visible output. Please continue and produce a user-visible response.]": a text reply to
  that is printed (2 runs per build), a second reply of thinking alone prints `"\n"`, exit
  0, stderr empty. Assist takes that blank line as an answer (the 2.1.352 bullet above).
  How often a real 5.6 model answers a one-shot in thinking alone was not probed; §36's
  words in a `thinking` block come before a tool call, and a one-shot has no tools. The
  changelog's fixes for a `-p` stopped by SIGTERM, one that stays open after background
  work and "No messages returned from query" were not run: a one-shot starts no background
  work, and Assist drops the output of a run that was stopped or exited non-zero (`runOnce`
  in `src/main/assist.ts`; read from the code).
- **`--help` reads the same on 2.1.355.** 2026-12-22, darwin-arm64, beside 2.1.353, a
  throwaway `HOME`: the 58 `--help` pages a crawl of the `Commands:` lists reached are
  byte-identical.
- **The 5.6 models get the same tools as the 5.5 ones and a slightly different system
  prompt.** 2026-12-22, 2.1.355 darwin-arm64 (and the 5.5 models on 2.1.353), a throwaway
  `HOME`, an `ANTHROPIC_API_KEY` (`-p`) or `apiKeyHelper` key (the TUI in a python pty), a
  stand-in Messages API, `--permission-mode default --append-system-prompt <mark>
  --settings <file with "allow": ["Bash(koloft *)"]>`, one run per model. The request to
  `claude-opus-5-6` and to `claude-opus-5-5` carries the same tools with the same text: 12
  under `-p`, and in the TUI those and `AskUserQuestion`, with `ExitPlanMode` among the
  deferred names; the same for Sonnet. No to-do tool is offered to either generation
  (Koloft reads none, `grep`). The mark sat in the last system block and `koloft note read`
  ran with no ask on all four models; under `-p` without the rule it was refused on all
  four. For 5.6 the system prompt leaves out "For actions that are hard to reverse or
  outward-facing, confirm first unless durably authorized or explicitly told to proceed
  without asking; approval in one context doesn't extend to the next." and adds a paragraph
  on AI-development work. Sonnet 5.6's also gains "The user knows their situation better
  than you do, so declining legitimate work fails them.", with "Do what they asked, in full"
  and the exceptions to it. What a real 5.6 model does differently for it was not probed.

Koloft dependents: the scheduled-jobs runner's launch line and the shim's new-session
branch (`src/agents/claude/main/claudeShim.ts`), `src/agents/claude/main/claudeArgs.ts`, the skill folders in `src/agents/claude/agent.ts`,
`src/agents/claude/main/claudeTrust.ts`, the env scrubs in `src/main/ptyManager.ts` and
`scripts/code-review.mjs`,
`src/main/leftoverProcesses.ts`, the warm-up `claude -p ok --max-turns 1` in
`src/main/remote/launch.ts`, the remote launch and trust check in
`src/main/host/sshHost.ts`, and the remote trust write, which the tab script in
`src/main/remote/launch.ts` runs with node once `ensure.sh` has put node there.

## §10 The official install script (`https://claude.ai/install.sh`)

How established: the script as served on 2026-09-08 was fetched and read, alongside
the official install docs; Claude Code 2.1.263 was the current version that day. The
bullets dated 2026-10-11 were measured against a real install on macOS; the 2026-11-10
rechecks against real installs of 2.1.322 on macOS (darwin-arm64) and Linux
(`node:22-bookworm`, linux-arm64).

- **It is `#!/bin/bash`** (uses `[[ ]]` and `=~`), so `sh` cannot run it — a machine
  without bash needs bash installed first. It needs `curl` or `wget`, and `shasum -a
  256` on macOS or `sha256sum` on Linux (each OS uses only its own), detects `x86_64` /
  `aarch64` and musl by itself, **refuses to run under `sudo`** (plain root is fine), and
  installs a self-contained native binary to `~/.local/bin/claude`, so a machine with
  claude need not have node. Rechecked 2026-11-10 on the script serving 2.1.322: under
  `dash` it stops with `Syntax error: "(" unexpected` (exit 2); as root with
  `SUDO_USER=node` it prints "Error: do not run this installer with sudo." and exits 1
  (`CLAUDE_INSTALL_ALLOW_SUDO` lifts that); `~/.local/bin/claude` points into
  `~/.local/share/claude/versions/2.1.322` on macOS and in a `node:22-bookworm`
  container alike.
- **The installer writes no shell rc file.** It only prints "~/.local/bin is not in your
  PATH" with an `echo … >> ~/.zshrc` line for the user to run, so neither `zsh -l -c` nor
  `zsh -l -i -c` finds `claude` afterwards. It does create `~/.claude.json` (install
  method, user and machine ids — no `hasCompletedOnboarding`). (2026-10-11, Claude Code
  2.1.296, macOS 27: `curl -fsSL https://claude.ai/install.sh | bash` under `zsh -l -i`
  with a fresh temporary `HOME` and `PATH=/usr/bin:/bin:/usr/sbin:/sbin`, then the home's
  files listed and `command -v claude` run through both shells. Rechecked 2026-11-10 on
  2.1.322, the same way on macOS, and on Linux in `node:22-bookworm`: still no rc file
  written, `.bashrc` and `.profile` unchanged; there `bash -l` does find `claude`, but
  only because Debian's stock `.profile` adds `~/.local/bin`.)
- **The binary download prints nothing.** The script fetches the native binary with
  `curl -fsSL -o` (or `wget -q -O`) and prints its first line, "Setting up Claude
  Code...", only after the download and checksum. For 2.1.316 the macOS download is
  107 MB (arm64) or 114 MB (x64) when `zstd` is on the machine, 310 MB or 324 MB without
  it, so at 2 Mbit/s it is silent for 7 to 22 minutes. (2026-11-01: the served script
  read; `latest` answered 2.1.316, sizes from its `manifest.json` and `manifest.zst.json`.)
  For 2.1.322: darwin-arm64 111.9 MB with `zstd` / 323.7 MB without, darwin-x64 119.1 /
  338.4 MB, linux-arm64 123.3 / 341.5 MB, linux-x64 124.5 / 341.9 MB (its manifests,
  2026-11-10).
- **Up to 2.1.322, on macOS the `claude install` step then downloads the binary again, in
  silence.** After "Installing Claude Code native build latest..." it fetches the
  build into `~/.cache/claude/staging` even with `zstd` on the Mac, and the terminal gets
  no byte meanwhile. On Linux that step took 1.3 s and fetched nothing. (2026-11-10,
  script serving 2.1.322: three darwin-arm64 installs in a Python pty with a scratch
  `HOME`, `/opt/homebrew/bin/zstd` on the login PATH, 41.7, 52.6 and 46.3 s of no output
  while the staging file grew to 323.7 MB; one in `node:22-bookworm`.) What crossed the
  network was smaller than the staging file: `claude install 2.1.322` run through a
  local byte-counting proxy pulled 112,154,446 bytes from `downloads.claude.ai`, about
  7.5 minutes at 2 Mbit/s (2026-11-13, scratch `HOME`, darwin-arm64). **2.1.323 no longer
  downloads it twice** (its changelog: "the latest version is no longer downloaded
  twice"): through the same proxy `claude install 2.1.323` pulled 26,076 bytes and
  `claude install latest` 32,965; the whole `install.sh` run took 6.06 s and exited 0,
  the staging file reaching 344 MB 0.5 s after "Installing Claude Code native build
  latest..." (2026-11-13, a Python pty, scratch `HOME`, `PATH=/usr/bin:/bin:/usr/sbin:
  /sbin:/opt/homebrew/bin`). 2.1.323's manifests: darwin-arm64 118.8 MB with `zstd` /
  344.4 MB without, darwin-x64 126.3 / 359.1 MB, linux-arm64 129.5 / 362.2 MB, linux-x64
  130.8 / 362.4 MB. So the one silent stretch left is the script's own download: at
  2 Mbit/s up to about 24 minutes (darwin-x64 without `zstd`). Not checked: x64, and a
  Mac without `zstd`.

- **A fresh install shows the first-run "Select login method" page even when
  `CLAUDE_CODE_OAUTH_TOKEN` is set** — the token is used (the process fetched
  `~/.claude/policy-limits.json` with it) but the onboarding still asks. The page is
  gated on `hasCompletedOnboarding: true` in `~/.claude.json` (key read off the 2.1.263
  binary with `strings`; the same key is `true` on a machine that has been through the
  page). Measured 2026-09-08 on a bare Ubuntu 24.04 container, CC 2.1.263.

- **The very first run on a machine draws the old flow layout (prompt right under the
  output, no alternate screen); every later run uses the full-screen layout with the
  prompt at the bottom.** The layout is gated by the server-side feature flags CC
  caches in `~/.claude.json` (`cachedGrowthBookFeatures` and friends): with a fresh
  `~/.claude.json` the process decides the layout before the flags arrive; bisected
  on the machine by copying ONLY those cached-flag keys into an otherwise fresh
  `~/.claude.json`, which restored the full-screen layout (tmux `alternate_on` 0 → 1).
  A resize does not re-decide it; a restart of the session does. The flag values come
  from the server, so they cannot be written by hand; that a short `claude -p` run
  fetches and caches them before the first interactive run is inferred, not checked.
  Measured 2026-09-08, CC 2.1.263, Ubuntu 24.04 container.
  **On 2.1.296 on macOS the first run waits for the flags instead:** with a fresh
  `~/.claude.json` (only `hasCompletedOnboarding` and a trusted folder) and an OAuth token,
  `cachedGrowthBookFeatures` landed in the file 0.65 s after spawn and the alternate
  screen (`ESC[?1049h`) came 0.02 s later; with the network cut (`HTTPS_PROXY` to a dead
  port) nothing was drawn in 10 s. `claude -p ok --max-turns 1 --no-session-persistence`
  wrote the flags in about 3 s and left no transcript. (2026-10-11, Python pty probe.)
- **The first-run page on macOS is the text-style (theme) picker**, and
  `hasCompletedOnboarding: true` skips it: the same fresh install then opened on the
  folder-trust question. (2026-10-11, CC 2.1.296, macOS 27, pty probe with no login.)
- **Since 2.1.318 a broken `~/.claude.json` stays broken until the user fixes it.**
  `claude -p ok` (and `-p ok --max-turns 1`, the remote warm-up) with a file holding
  `{broken`: 2.1.317 exits 1 and replaces the file with 178 bytes of defaults (no
  `hasCompletedOnboarding`), so the next run works; 2.1.318 exits 1, leaves the file as
  it is and says to fix the JSON or move the file aside, so every later `-p` fails too.
  An empty (0-byte) file with no backup: 2.1.317 treats it as broken (exit 1, defaults
  written); 2.1.318 answers (exit 0), prints "…was empty and no backup holds anything:
  starting with defaults." on stderr and writes a full file, again without
  `hasCompletedOnboarding`. An empty or broken file with a good backup in the backups
  folder: 2.1.318 exits 1, leaves the file and prints a `cp -f <backup> …` line; it does
  not restore by itself. Interactive start (pty, 12 s): `{broken` shows the same
  "Configuration error … Exit and fix manually / Reset with default configuration"
  dialog on both builds; an empty file with no backup shows that dialog on 2.1.317 and
  the text-style (theme) picker on 2.1.318. (2026-11-04, CC 2.1.317 and 2.1.318
  darwin-arm64, scratch `HOME`s, a real `CLAUDE_CODE_OAUTH_TOKEN`; that linux-arm64
  does the same is inferred, not checked.) What this means for Koloft's two writers:
  the local one writes the onboarding flag only into a file that parses as a JSON
  object; the remote one puts it right after the `{` when line 1 is exactly `{`, without
  parsing the rest. Neither writes into an empty file, so on 2.1.318 an empty file
  opens the theme picker locally and, after the remote warm-up has filled it in, on a
  remote machine too. On a remote machine with a broken file, where Koloft supplies the
  login, the warm-up now fails at every launch (it runs while `cachedGrowthBookFeatures` is missing, and its output is
  thrown away) and the tab opens on the "Configuration error" dialog; on 2.1.317 the
  first warm-up reset the file to defaults. Still so on 2.1.328 and 2.1.329 (2026-11-20,
  `claude -p ok --max-turns 1`, a scratch `HOME`, the API pointed at a dead port):
  `{broken` exits 1 with the file left as it was; an empty file prints the same "…was
  empty and no backup holds anything" line and gets a full file without
  `hasCompletedOnboarding` (its exit code not seen: the run hit the 40 s limit on the dead
  port). 2.1.329's fix for a file emptied by a save during a network stall or a file
  lock was not reproduced. On 2.1.330 (2026-11-21, `strings` beside 2.1.329, not run)
  backups are still `<name>.backup.<ms>` in the backups folder, at most 5 and at most one
  a minute; the copy that makes one now deletes its half-written file when the copy
  fails (the changelog's "incomplete backups … when the disk was full"). No new lock or
  temporary file name for `.claude.json` or `settings.json` appears. On 2.1.331 and
  2.1.332 (2026-11-25, `claude -p ok --max-turns 1` against a stand-in Messages API, a
  scratch `HOME`, 1 run each), the same on both: `{broken` exits 1 with the file left as
  it was; an empty file exits 0 with the same "…was empty and no backup holds anything"
  line and gets a full file without `hasCompletedOnboarding`. Newly seen (not looked for
  on older builds): `{broken` also leaves a copy as `backups/.claude.json.corrupted.<ms>`,
  and the empty-file run leaves a `.claude.json.backup.<ms>` (its folder not noted).
  2.1.332's fix for a file "reported as corrupted when another session was in the
  middle of saving it" was not reproduced. Koloft's local writers save through a
  temporary file and a rename, so claude never reads a half-written file from them; the
  remote launch line writes with `printf >` when the file is missing and `sed -i`
  otherwise. A rename does not stop a lost update: a claude save that lands between a
  writer's read and its rename is dropped (inferred, not checked).
- **A home can hold two config files, and the legacy one wins; since 2.1.319 claude says
  so on stderr.** The legacy file is `.config.json` in the config folder
  (`$CLAUDE_CONFIG_DIR`, else `~/.claude/`); the current one is `.claude.json` in
  `$CLAUDE_CONFIG_DIR`, else `~`. Both 2.1.318 and 2.1.319 use the legacy file whenever
  it is a non-empty file. When the current one is also a non-empty file, 2.1.319 prints
  once per run, on stderr, `Two Claude Code config files exist: this run uses
  <…/.config.json>, not <…/.claude.json>. … To end this: …` — at once under `-p` text
  output, at exit for an interactive session, never in a `bg` session, and for JSON
  output or a short command only when stdout and stderr are different files.
  (`strings`, darwin-arm64 and linux-arm64, 2026-11-07, not run: inferred, not checked;
  whether `claude --version` reaches the check is not read.) Koloft writes only
  `~/.claude.json` (`src/agents/claude/main/claudeTrust.ts` locally, `src/main/remote/launch.ts`
  remotely), never `.config.json`, and never looks at `CLAUDE_CONFIG_DIR`. The local
  writer creates `~/.claude.json` when it is missing; the remote one does so only when
  Koloft supplied the login (the tab brought an account). So on a home whose claude
  runs from a non-empty `~/.claude/.config.json` alone, Koloft's first launch makes the
  second file: on both builds the onboarding flag and folder trust it writes go unread,
  on 2.1.319 every run prints the notice, and on a remote machine the warm-up, which
  looks for `cachedGrowthBookFeatures` in `~/.claude.json`, runs at every launch. A user
  who exports `CLAUDE_CONFIG_DIR` has claude read `$CLAUDE_CONFIG_DIR/.claude.json`, so
  Koloft's writes go unread there too. Neither case has been seen on a user's machine,
  and how many homes still hold `.config.json` is not probed.
- **Since 2.1.353 `claude install` stopped with Ctrl+C exits 130 (changelog: it used to
  report success); Koloft does not read that exit code.** Read from the code 2026-12-19, not
  run: every local install (`installThen` in `src/main/toolInstall.ts`, called from the
  hidden sign-in in `claudeAccounts.ts`, `terminalSignIn.ts` and `index.ts`) wraps the script
  in `trap 'exit 130' INT QUIT`, then goes on only when `~/.local/bin/claude` is executable;
  the remote `official_install` (`src/main/remote/install.ts`, no `set -e`) pipes the script
  to `bash` and then checks `have claude`. So a stopped install is told apart by the binary
  being there or not, on either build.

Koloft dependents: `ensure.sh` in `src/main/remote/install.ts` (installs bash first —
through `sudo` unless root or Homebrew — pipes the install script to plain `bash`,
never through `sudo`, and treats node as a separate, non-fatal step); `tabs/<tab>.sh` in
`src/main/remote/launch.ts`, only when Koloft itself supplied the login, writes the
onboarding flag and runs `claude -p ok --max-turns 1` once when
`cachedGrowthBookFeatures` is missing. Locally, `src/main/toolInstall.ts` runs the script
in a terminal tab and puts `~/.local/bin` at the end of Koloft's own PATH, the hidden
Claude sign-in stops an install that prints nothing for 30 minutes (`src/agents/claude/main/claudeAccounts.ts`:
while the installer runs, the timer starts over at every byte it prints, so it has to
outlast only the longest silent download above — the script's own, at most 338.4 MB
on 2.1.322 and 359.1 MB on 2.1.323 for darwin-x64 without `zstd` by the manifests, about
22.6 and 24 minutes at 2 Mbit/s; up to 2.1.322 a second, shorter one follows it (the
measured arm64 one 112 MB over the wire)),
and
`launchClaudeHere` in `src/agents/claude/main/claudeLaunch.ts` writes only the onboarding flag (no
warm-up, per the 2.1.296 bullet above).

## §11 Session registry (`~/.claude/sessions/`)

How established: the shape from two entries looked at on this Mac, 2026-09-18, CC
2.1.276, re-read on 7 entries 2026-09-24, CC 2.1.281; the lifecycle from 7 live
sessions plus a tmux probe, 2026-09-23, CC 2.1.281 (bullets below).

- **A session writes `~/.claude/sessions/<pid>.json`** with keys `pid, sessionId,
  cwd, startedAt, procStart, version, peerProtocol, peerFeatures, kind, entrypoint,
  pidDomain, messagingSocketPath, name, nameSource, nameSince, status, updatedAt,
  statusUpdatedAt`. Values seen: `kind: 'interactive'`, `entrypoint: 'cli' | 'sdk-cli'`,
  `nameSource: 'derived' | 'user' | 'auto'`, `status: 'busy' | 'idle'`. A sibling
  `<pid>.<sha256>.key` sits next to each one. Re-read 2026-09-24 on CC 2.1.281: 7
  entries, the same 18 keys, `entrypoint: 'sdk-cli'` on 3 of them. **2.1.314 adds a 19th
  key, `asksForConvertedSkills`**, a boolean or null, absent from 2.1.312's strings
  (2026-10-30, one interactive pty run in a throwaway config folder); Koloft's registry
  reader parses the JSON and counts no keys. That 2.1.316 and 2.1.317 write the same
  keys is read from `strings` of the code that writes `<pid>.json` (2026-10-31 and
  2026-11-03, the 2.1.317 code identical to 2.1.316's once short names are renamed;
  2026-11-04, the 2.1.318 code, darwin-arm64 and linux-arm64, identical to 2.1.317's the
  same way, 23 keys; 2026-11-07, the 2.1.319 code, darwin-arm64 and linux-arm64, writes
  the same keys and differs only in no longer touching a `.fleetview-heartbeat` file in
  the same folder, which Koloft's reader skips as it lists only `<digits>.json`;
  2026-11-14, the 2.1.325 code, darwin-arm64 and linux-arm64, identical to 2.1.323's
  apart from the version stamp, `status` still `busy`, `shell`, `idle` or `waiting`),
  not from a run: inferred, not checked. A daemon-hosted
  session adds `kind: 'bg'` and a `jobId` key (bullet below and §5).
- **On Linux `procStart` is a number and a session in tmux adds a `tmux` key.** 2026-10-29,
  CC 2.1.312 (linux-arm64) in tmux on a Debian bookworm machine: `"procStart":"54022809"`
  (not the `ps -o lstart=` text below), `"tmux":"cc:@0.%0"`, `"pidDomain":
  "linux::pid:[4026532380]"`, `"messagingSocketPath":"/tmp/cc-socks/60.sock"`, one entry
  per file on one line; the other keys as on macOS.
- **On Linux `procStart` is field 22 of `/proc/<pid>/stat` (the start time in clock ticks
  since boot), and a second `claude --resume` of a session that a live claude runs starts
  anyway.** 2026-12-05, CC 2.1.337 linux-arm64, the e2e SSH lab image (Docker,
  `--network none`, user `node`), a stand-in Messages API and an `apiKeyHelper` key, one
  `claude -p hi --session-id <id>`, then two interactive `claude --resume <id>` in plain
  python ptys, 10 s apart, no tmux (one run): each wrote its own `<pid>.json` with that
  `sessionId`, `kind: "interactive"`, no `tmux` key, `procStart` equal to field 22 of its
  `/proc/<pid>/stat` (`"157478034"`, `"157479036"`); the second drew the conversation and
  its input box with no warning, so both ran the one transcript. `kill -9` of both left
  both files. The same id resumed inside `tmux -L koloft new-session -s k-<id>` wrote
  `"tmux": "k-<id>:@0.%0"`, and `tmux kill-server` removed its file within 1 s. `strings`
  of the darwin-arm64 2.1.337 build: the `tmux` key is `tmux display-message -p -t
  $TMUX_PANE '#{session_name}:#{window_id}.#{pane_id}'`, written whenever `TMUX` and
  `TMUX_PANE` are set, on macOS as on Linux (read, not run on macOS). So a remote resume
  tells a claude Koloft did not start from one in a Koloft tab's tmux by that key, and a
  live one from a stale file by the pid's start, `/proc` on Linux and `TZ=UTC ps -o
  lstart=` on macOS, in one ssh exec.
- **A `/fork` copy writes one too, with `kind: "bg"` and a `jobId`** (2026-10-27, CC
  2.1.311, §5), so a live entry for an id can belong to a background copy that
  `claude --resume` would attach to rather than run twice.
- **A `claude -p` run writes an entry too** (`kind: "interactive"`, `entrypoint:
  "sdk-cli"`, busy then idle, removed on exit). For `claude -p --resume <id>` of a
  `/rename`d session, on 2.1.309 the entry takes the session's title with `nameSource:
  "auto"` about 50 ms after it appears; on 2.1.308 it kept the derived name
  (`nameSource: "derived"`) for the whole run. A later interactive `--resume` showed
  `nameSource: "user"` on both (2026-10-23, CC 2.1.308 and 2.1.309, the registry read
  every 50 ms, 2 runs each).
- **Lifecycle, measured 2026-09-23 on CC 2.1.281** (7 live sessions plus a tmux probe):
  - Every live interactive session had an entry, and its `sessionId` was the id it was
    running, a resumed id included.
  - `/clear` rewrites `sessionId` to the new id within seconds.
  - A SIGTERM'd claude removes its entry; so does a tmux kill.
  - **Closing its terminal removes the entry within ~0.02 s**, and the process is gone
    within ~1 s (two runs, 2026-09-29, CC 2.1.285: a python pty whose master fd was
    closed, the way Koloft's own exit closes every tab). So a Koloft that relaunches
    does not find its last run's sessions still registered.
  - **A SIGHUP with the terminal left open — how Koloft closes a tab — removes the entry
    255–264 ms later**, with or without a SessionEnd hook; the process itself exits
    443–532 ms after the SIGHUP with no hook, 484–585 ms with a quick one, and
    1982–2129 ms with a hook that sleeps 3 s, which claude cuts off (it never finished).
    Exit code 129 in all. 2026-11-15, CC 2.1.325, python `pty.fork`, scratch `HOME` and
    `CLAUDE_CONFIG_DIR`, an `apiKeyHelper` key, no MCP server, SIGHUP 2 s after the entry
    appeared, the entry and `waitpid` read every 2 ms, 5 runs each. So for about a
    quarter second after the SIGHUP the session still reads as held by a live claude.
  - A `kill -9`'d claude **leaves its entry behind**.
  - **`status` is `waiting` exactly while a dialog, panel or menu is open** (2026-10-04/05,
    CC 2.1.289 and 2.1.290): the `/model` and `/resume` pickers, the "Switch model?"
    confirmation, the panels `/cost`, `/usage`, `/status`, `/help` and `/config` open,
    and the rewind menu. It went back to `idle` about 0.1 s after the Esc that closed
    one, and it stayed `idle` through 130 s at an idle prompt, including after the
    `idle_prompt` Notification. `busy` while a turn, a local command or a compaction
    runs. A reply that says "waiting on you" mid-sentence leaves it `idle` (0.1 s after
    Stop and for 6 s after, 3 interactive runs each on 2026-10-28, CC 2.1.311 and
    2.1.312, the same 18 keys; on 2.1.314, 2026-10-30, one run, `idle` 0.1 s after
    Stop); the binary sets `waiting` only from what is open on
    screen, never from the message text, so the 2.1.312 changelog's "showing as waiting
    on you" fix is the agent view's count, not this field.
    **The same on Linux inside tmux** (2026-10-31, CC 2.1.316 linux-arm64 in tmux
    3.3a, 120×40, in a Debian bookworm container with no network as a plain user, a
    fake `apiKeyHelper` key; each command typed, Esc, Enter, the entry read 2.5 s
    later, then one Esc): `/cost` (it opened the Usage tab of the settings panel),
    `/status` and the `/model` picker each read `waiting` while open and `idle` 0.5 s
    after the Esc; `/config` kept `waiting` after one Esc, whose first press only
    left its filter box, and its screen still showed the list.
  - `procStart` is `ps -o lstart=` for that pid printed in UTC (`TZ=UTC`,
    e.g. `Wed Sep 23 20:29:08 2026`). So "pid alive and its UTC `lstart` equals
    `procStart`" tells a live entry from a stale one whose pid was reused. Re-checked
    2026-09-24 on CC 2.1.281: `TZ=UTC ps -o lstart= -p <pid>` equalled `procStart`
    for 7 of 7 entries.
  - claude runs that `ps` as `LC_ALL=C TZ=UTC ps -olstart=`, so `procStart` is the C
    form whatever its own locale, while a `ps` run without `LC_ALL=C` prints the
    locale's date (platform ledger §3). 2026-12-10, `rg -a` over the darwin-arm64
    2.1.293, 2.1.337 and 2.1.341 binaries, read, not run.
  - **The same keys on 2.1.345.** 2026-12-11, darwin-arm64, beside 2.1.341, the TUI in a
    python pty, a throwaway `HOME`, a stand-in API, the folder copied at an idle prompt
    and 1.2 s into a turn, one run each: `<pid>.json` held the same 19 keys on both
    (`asksForConvertedSkills`, `cwd`, `entrypoint`, `kind`, `messagingSocketPath`, `name`,
    `nameSince`, `nameSource`, `peerFeatures`, `peerProtocol`, `pid`, `pidDomain`,
    `procStart`, `sessionId`, `startedAt`, `status`, `statusUpdatedAt`, `updatedAt`,
    `version`), `status` `idle` then `busy`, and the `<pid>.<64 hex>.key` file beside it held
    `peerToken`, `pidDomain` and `procStart` on both.
  - **The same keys on 2.1.346.** 2026-12-12, darwin-arm64, beside 2.1.345, the session
    of the §1 bullet for 2.1.346, the folder copied at an idle prompt and 1.2 s into a
    turn, one run each: `<pid>.json` held the same 19 keys on both, `status` `idle` then
    `busy`, and the `<pid>.<64 hex>.key` file held `peerToken`, `pidDomain` and
    `procStart` on both.
  - **The same keys on 2.1.347.** 2026-12-15, darwin-arm64, beside 2.1.346, the session
    of the §1 bullet for 2.1.347, one run each: `<pid>.json` held the same 19 keys on both
    and the `<pid>.<64 hex>.key` file held `peerToken`, `pidDomain` and `procStart`; only
    `idle` was caught (the copy meant to catch `busy` came after the turn ended).
  - **The same keys on 2.1.348.** 2026-12-16, darwin-arm64, beside 2.1.347, the session
    of the §1 bullet for 2.1.348, the folder copied 1.2 s into a turn, at idle and after
    `/rename`, one run each: `<pid>.json` held the same 19 keys on both, `status` `busy`
    then `idle`; after `/rename` it held a 20th key, `formerNames`, with `name` the new
    name and `nameSource: "user"`, on both. The `<pid>.<64 hex>.key` file held
    `peerToken`, `pidDomain` and `procStart`.
  - **The same keys on 2.1.351.** 2026-12-17, darwin-arm64, beside 2.1.348, the session
    of the §1 bullet for 2.1.351, the folder copied busy, idle and 2 s after `/rename`,
    one run each: the same 19 keys each time on both, `name` the new name and `nameSource:
    "user"` after `/rename`; the `.key` file held `peerToken`, `pidDomain`, `procStart`.
    `formerNames` did not show 2 s after `/rename` on either build (a later copy was not
    taken).
  - **The same keys on 2.1.352.** 2026-12-18, darwin-arm64, beside 2.1.351, the session
    of the §1 bullet for 2.1.352, the folder copied 1.2 s into a 3 s turn, at idle, and
    2 s and 6 s after `/rename`, one run each: the same 19 keys on both, `status` `busy`
    then `idle`; after `/rename` the 20th key `formerNames` was there at 2 s on both, with
    `name` the new name and `nameSource: "user"`. The `.key` file held `peerToken`,
    `pidDomain`, `procStart`. The ← moves of the §5 bullet for 2.1.352 added `kind: "bg"`
    entries beside the window's `interactive` one on both builds.
  - **The same keys on 2.1.353; an open box adds `waitingFor` and a `/clear` adds
    `sessionSince`, on both builds.** 2026-12-19, darwin-arm64, beside 2.1.352, the
    session of the §1 bullet for 2.1.353, two runs each, the folder copied at the idle
    start, 1 s into an open Bash box, 1.2 s into a 3 s turn and 3 s after `/clear`: the
    same 19 keys at idle and busy, `status` `idle`, `waiting`, `busy`, `idle`; with the box
    open a 20th key `waitingFor: "permission prompt"`, and after `/clear` a 20th key
    `sessionSince` (milliseconds since 1970). The `.key` file held `peerToken`,
    `pidDomain`, `procStart`. No earlier copy caught a box or a `/clear`, so which version
    added those two keys is not known. Koloft's reader takes `status` and none of the two
    (`claudeSessionRegistry.ts`).
  - **2.1.355 adds `promptedAt`.** 2026-12-22, darwin-arm64, beside 2.1.353, the session of
    the §1 bullet for 2.1.355, two runs each: once a prompt was sent the file has
    `promptedAt` (milliseconds since 1970) after `statusUpdatedAt`; it is absent before the
    first prompt and again after `/clear`. The other keys and every `status` were the same.
    linux-arm64 has it too. Koloft's reader does not take it.
- **The `tmux` key keeps the name the tmux session had when claude started.** 2026-12-24,
  CC 2.1.358 linux-arm64 in the lab of the §5 bullets for 2.1.358, one run: claude started
  in `tmux -L koloft new-session -s k-<id1>`, then `tmux rename-session` to `k-<id2>`: the
  key read `k-<id1>:@0.%0` 1.5 s after the rename, after one more turn, after `/clear`
  (which put the new `sessionId` in the same file) and after a turn following it. So after a
  `/clear` in a Koloft tab on another machine, the entry holds the new id with the old tmux
  name, and `heldOnMachineOutsideKoloft` reads it as not Koloft's; it is asked only once
  that tab's tmux is gone.

Koloft dependents: `src/agents/claude/main/claudeSessionRegistry.ts`, read before resuming a
session; `restoreOpenTabs` in `src/main/index.ts`, which starts the Keep running
sessions once at launch and does not retry one found still registered.

## §12 The interactive TUI inside a terminal

Unless a bullet names a version or a measurement, it is inferred, not checked.

- **Since at least 2.1.319 claude wraps a frame in DEC mode 2026** (`?2026h` …
  `?2026l`, synchronized output) **only when it believes the terminal can show one:**
  its DECRQM 2026 probe was answered "set" or "reset", or `TERM_PROGRAM` names a
  terminal on its "may support" list (iTerm.app, WezTerm, ghostty, vscode, kitty and
  more; not Apple_Terminal), or `CLAUDE_CODE_FORCE_SYNC_OUTPUT` is set and `TMUX` is
  not. It skips the probe when XTVERSION goes unanswered or `TERM_PROGRAM=Apple_Terminal`
  (the XTVERSION bullet below), so in a Koloft tab without the switch no frame was wrapped:
  fullscreen claude repainted every changed row with cursor moves, about 3.1–3.4 KB per
  wheel report, in one write the pty hands over in 1024-byte reads. Replayed into
  Koloft's WebGL terminal with its timing kept, 28–35% of paints landed in the middle of
  such a frame (the tear); with `CLAUDE_CODE_FORCE_SYNC_OUTPUT=1` every frame came
  wrapped, nothing was written outside a window, and 0 paints landed mid-frame. Read
  from the 2.1.319 binary's `strings` and run 2026-11-06: a python pty answering DA1,
  DECRQM, OSC 10/11 and (per case) XTVERSION, a scratch `HOME` and `CLAUDE_CONFIG_DIR`,
  a fake API key, `"tui": "fullscreen"`, a synthetic 300- and 1000-turn transcript
  resumed and scrolled by SGR wheel reports; 3 replay runs per case. 2.1.232's binary
  wrapped every frame; the versions between were not read. While a window is open, a
  terminal resize can land inside it (PLATFORM§21). Still so on 2.1.330 (2026-11-21):
  `CLAUDE_CODE_FORCE_SYNC_OUTPUT` and `Apple_Terminal` appear as often in its `strings`
  as in 2.1.329's (6 and 33). Measured the same day in a hidden Koloft window at 72×49:
  a resumed 600-turn fullscreen session, scrolled 3 times each by wheel reports in one
  tab, by trackpad-speed reports in one tab, and by wheel reports in one of 14 tabs while
  the others flood output; a paint counts as torn when the rows xterm shows have a gap
  in their line numbers. With Koloft's launch as it ships, 0 of 226 paints tore and
  claude opened a median 37 synchronized frames per one-tab wheel run; with
  `CLAUDE_CODE_FORCE_SYNC_OUTPUT` taken out of the launch, 32 tore (wheel 6 of 110,
  trackpad 19 of 73, 14 tabs 7 of 110) and none came synchronized. The same on 2.1.331
  (2026-11-24, the same measurement): `CLAUDE_CODE_FORCE_SYNC_OUTPUT` is still in its
  `strings`; 0 paints tore with a median 38 synchronized frames per one-tab wheel run,
  and with the switch taken out 37 tore and none came synchronized. Still so on 2.1.335
  (2026-12-03, the same hidden-window measurement): 0 paints tore with Koloft's launch
  and claude opened a median 36 synchronized frames per one-tab wheel run; with the
  switch taken out 37 tore (wheel 10, trackpad 18, 14 tabs 9) and none came
  synchronized. `CLAUDE_CODE_FORCE_SYNC_OUTPUT` appears as often in the `strings` of
  2.1.335 (darwin-arm64 and linux-arm64) as in 2.1.334's. Still so on 2.1.336
  (2026-12-04, the same measurement): 0 paints tore with Koloft's launch and claude
  opened a median 37 synchronized frames per one-tab wheel run; with the switch taken
  out 36 tore (wheel 10, trackpad 21, 14 tabs 5) and none came synchronized. The switch
  appears as often in 2.1.336's `strings` (darwin-arm64 and linux-arm64) as in
  2.1.335's.
- **Up to 2.1.325 the cheap scroll (a scroll region, `ESC[<top>;<bottom>r`, and
  `ESC[<n>S`/`T`, then only the rows that came into view) needs synchronized output on,
  no tmux, zellij or JetBrains terminal, and `CLAUDE_CODE_DECSTBM` set or the remote flag
  `tengu_marlin_porch` on; 2.1.327 needs neither switch** (the flag is off by default; it
  was on during the run; the 2.1.319 strings also named an XTVERSION reply that does not
  start `xterm.js`, which the 2026-11-18 run below did not bear out). With both switches, a wheel report cost 134–511
  bytes instead of 3.1–3.4 KB, and 60 trackpad-speed reports 48.6–88 KB instead of
  314–342 KB. Same strings and run as above; whether the network reached the flag
  service is inferred, not checked.
  **2.1.327 drops both switches** (2026-11-18, `strings` of the darwin-arm64 build against
  2.1.325's, not run): `CLAUDE_CODE_DECSTBM`, `tengu_marlin_porch` and the gate that read
  them are gone, and the scroll region turns on wherever synchronized output is on and no
  `TMUX`, `ZELLIJ`, JetBrains terminal or `WT_SESSION` is set; a debug line `DECSTBM:
  enabled|gated (TMUX=… ZELLIJ=… TERM_PROGRAM=… TERM=…)` is new. So on 2.1.327 a local
  tab with `CLAUDE_CODE_FORCE_SYNC_OUTPUT=1` gets the cheap scroll without the env var;
  only builds up to 2.1.325 read it. Run the same day (a Mac pty at 120×40,
  `"tui": "fullscreen"`, a resumed 300-turn transcript, DECRQM 2026 answered, 40 SGR
  wheel-up reports 150 ms apart, one run per case): with `CLAUDE_CODE_FORCE_SYNC_OUTPUT=1`
  both builds scrolled every report with `ESC[2;35r ESC[<n>T ESC[r`, with or without
  `CLAUDE_CODE_DECSTBM`, 241.5 bytes per report with no XTVERSION reply and 449.7 with an
  `xterm.js(6.1.0)` reply (more, smaller frames), byte for byte the same on both. So the
  flag was on for this Mac even on 2.1.325 (inferred, not checked: it is not in the
  cached `.claude.json`), and an `xterm.js` reply changes the pacing, not whether the
  scroll region is used — the 2.1.319 `xterm.js` condition did not hold here, on either
  build.
- **Fullscreen scrolling still does not tear on 2.1.332.** 2026-11-25, the same
  hidden-window measurement as the synchronized-output bullet's 2.1.330 run (a resumed
  600-turn fullscreen session at 72×49, 3 runs per case of wheel reports in one tab,
  trackpad-speed reports in one tab, and wheel reports in one of 14 flooding tabs):
  `CLAUDE_CODE_FORCE_SYNC_OUTPUT` is still in its `strings`; with Koloft's launch as it
  ships 0 of 228 paints tore and claude opened a median 38 synchronized frames per
  one-tab wheel run; with the switch taken out 27 of 285 tore (wheel 3 of 106, trackpad
  18 of 73, 14 tabs 6 of 106) and none came synchronized.
- **The `tui` setting still takes only `default` and `fullscreen` on 2.1.327**, though
  that release names the non-fullscreen renderer `/tui classic`: `"tui": "classic"` in
  `settings.json` opens a blocking "Settings Error … tui: Invalid value. Expected one of:
  "default", "fullscreen"" on 2.1.325 and 2.1.327 alike. With no `tui` setting both
  started fullscreen (`ESC[?1049h`); `"default"` gave the classic renderer on 2.1.327.
  2026-11-18, a Mac pty, one run each; `/tui classic` typed as a command not run.
- **On Linux, offline with a fake key, 2.1.337 with no `tui` setting drew classic, not
  fullscreen, in a tmux pane and in a plain pty alike: a line printed before `claude`
  starts stayed above its screen until the terminal was resized.** In tmux,
  `#{alternate_on}` read `0` with no `tui` and with `"default"`, `1` with `"fullscreen"`
  (the line then out of sight); in a plain pty no `ESC[?1049h` came. After one resize,
  wider (69 to 107 columns) or narrower (107 to 69), claude went to the first row
  (`ESC[H`) and erased every row (`ESC[2K` per row) before drawing again, so the line was
  gone. Signed in and online not checked, which may be why the Mac runs above started
  fullscreen. 2026-12-06, linux-arm64 build in the e2e sshd image, tmux 3.3a,
  `TERM=xterm-256color`, an `apiKeyHelper` with a fake key, no network, one run each.
- **Scrolling a fullscreen session still does not tear on 2.1.333 and 2.1.334.** The tear
  measurement of the synchronized-output bullet above (hidden Koloft window at 72×49, a
  resumed 600-turn fullscreen session, wheel, trackpad and 14-tab runs), darwin-arm64:
  - 2.1.333 (2026-12-01): with Koloft's launch as it ships 0 paints tore and claude
    opened a median 38 synchronized frames per one-tab wheel run; with
    `CLAUDE_CODE_FORCE_SYNC_OUTPUT` taken out 37 tore (wheel 12, trackpad 18, 14 tabs 7)
    and none came synchronized.
  - 2.1.334 (2026-12-02): 0 paints tore with a median 38 synchronized frames per one-tab
    wheel run; with the switch taken out 34 tore and none came synchronized. `strings` of
    2.1.334 (darwin-arm64 and linux-arm64) still read `CLAUDE_CODE_FORCE_SYNC_OUTPUT` in
    the same code, and the `Apple_Terminal` checks are the same as 2.1.333's.
- **With `TERM_PROGRAM=Apple_Terminal`, fullscreen claude asks for the cursor position
  (`ESC[?6n`) about every 200 ms, idle or not, as long as something answers it; with
  `TERM_PROGRAM` unset it never asks, and still draws in true colour (`38;2;`).** Same
  2.1.319 pty setup; in Koloft's hidden window (3 runs per case, alternated) 3 s idle drew
  14 asks under Apple_Terminal and 0 unset, and 12 wheel reports 22 against 0, with the
  same count of `38;2;` and `?2026h` and the same input-to-draw median (19.75 / 19.70 ms).
  The rest of what the 2.1.319 strings key on `Apple_Terminal` (read 2026-11-07, not
  run): the newline hint says Option+Enter instead of Shift+Enter; the `/terminal-setup`
  tips and command offer to change Terminal.app's own settings; a notification falls
  back to the terminal bell; strikethrough is turned off; one of its colour helpers is held to 256 colours;
  the welcome screen and a few key bindings take a Terminal.app branch.
- **The XTVERSION reply picks the wheel-scroll engine.** A reply naming
  `xterm.js(<version>)` (which xterm ≥ 6.1.0-beta sends) switches fullscreen wheel
  scrolling to a paced drain of 2–3 lines per frame; no reply keeps the native profile,
  which drains in step with the input. claude also skips its DEC-2026 probe when
  `TERM_PROGRAM=Apple_Terminal`; "no XTVERSION reply" is the other half of that gate.
  Since 2.1.335 an `xterm.js` reply (or `TERM_PROGRAM=vscode`) also turns click to view
  off (the file-path bullet below), so a fullscreen tab 110 columns or wider that hides
  the reply has it on, given that bullet's other conditions.
- **Fullscreen claude turns on mouse and focus reports, and loses a mouse report cut
  in two with another written in between.** Measured 2026-10-13, CC 2.1.296,
  `"tui": "fullscreen"`, a python pty in a scratch `HOME`, the input box read back
  through `pyte`. At start it sends `?1000h ?1002h ?1003h ?1004h ?1006h` (1003: a
  report on every mouse move). An SGR report (`ESC[<0;79;45M`) left the input box
  empty when written whole, before the TUI was up, in a flood of 2000, during a resize
  of a long resumed transcript, or cut at any byte with 0.3–2.5 s before the rest. Cut
  after `ESC[<0` with a whole `ESC[<35;61;45M` written in the gap, `;79;45M` stayed in
  the box as typed text; cut after `ESC[<` it left `<0;79;45M`, after `ESC[<0;79` it
  left `;45M`. Still so on 2.1.327 and 2.1.328 (2026-11-19, the same setup with a
  stand-in API, 3 runs each, 1 on 2.1.293; the same modes turned on at start): cut after
  `ESC[<0` or `ESC[<0;79` with a whole report in the gap left `;79;45M` or `;45M`; cut
  with nothing in the gap, or written whole, left the box empty. An XTVERSION or `7501`
  reply cut in half 0.3 s apart at start, and mid-session CPR, DA1, XTVERSION, `7501`
  and OSC 11 replies cut the same way (fullscreen, 1 run per build), left nothing in the
  box on any build, so the changelog's "a terminal's reply being typed into the prompt
  when a slow connection cut it in two" did not show on 2.1.327 either. 2.1.335 still
  sends `?1000h ?1002h ?1003h ?1004h ?1006h` at start (2026-12-03, every run of the
  file-path probe below); with `CLAUDE_CODE_DISABLE_MOUSE_CLICKS=1` it sends only
  `?1000h ?1004h ?1006h`, and with `CLAUDE_CODE_DISABLE_MOUSE=1` only `?1004h`.
- **Cell widths follow Unicode 11 tables** (Ink / string-width). A terminal using other
  tables makes wide CJK and emoji drift and clip at the right edge.
- **A bare LF (`\n`, the same as Ctrl+J) inserts a newline in the input box; CR
  submits.** Measured 2026-10-03, CC 2.1.288, a pty in a scratch `HOME`: one write of
  three lines joined by LF showed as one three-line input, and a CR in a second write
  0.4 s later sent it as one `user` record whose `content` kept the `\n`s.
- **Text typed into the input box and the CR that sends it must be two writes.** One
  write of 63 bytes or more that ended in CR put a newline in the box instead of
  sending; the text first and the CR in a second write 0.3 s later sent texts of 120 and
  300 bytes. Recorded from the Discord design round's probe notes (2026-10-02, CC
  2.1.286); the setup was not re-run here. Still so on 2.1.329 (2026-11-19, the
  hand-test sandbox, `window.api.terminal.write` on a Koloft tab, Sonnet 5.5): 352 bytes
  and CR in one write stayed in the box, the screen noting `Removed 1 invisible character
  from your prompt`, and a lone CR 0.8 s later sent it; 31- and 34-byte lines ending in
  CR were sent by their one write, on the tab on screen and on one off screen, local and
  over ssh into tmux.
- **A line typed before claude starts lands in the input box unsent.** At zsh's
  `ESC[?2004h`, one write of the launch line (`exec claude …` CR) and `hello` CR — or
  `hello` LF — showed `❯ hello` in the box and sent nothing in 14 s (2.1.319 twice for
  CR, once for LF; 2.1.318 once). Sent at once (`❯ hello`, the fake model's answer, a
  `user` record `"hello"`): `hello` in that write and a lone CR 0.3 s or 3 s later;
  `hello` CR written 0.3 s after the launch line; `hello` written when claude turned on
  bracketed paste (its `?2004h`, 0.24 s after zsh's) and CR 0.3 s after that. Its
  SessionStart hook ran 0.09 s after that `?2004h`. claude writes the `?2004h` before it
  draws the folder-trust question, and runs no SessionStart hook until the folder is
  trusted; `hello` CR typed either way (with the launch line, or at the `?2004h`) left
  the question on screen, `No, exit` still picked, and the text gone. Measured 2026-11-08,
  a python `pty` running `zsh -i` (scratch `HOME`, `.zshrc` of `sleep 1`), the binary
  started directly with `apiKeyHelper` and a fake Messages API on localhost, the screen
  read through `pyte`.
- **Typing while claude is in the middle of a turn queues the message**: the screen
  shows "Press up to edit queued messages", and claude takes it once the running tool
  call ends, in the same turn (a `queued_command` attachment, §2). Recorded from the
  same probe notes (CC 2.1.288). Re-run 2026-11-07 on 2.1.318 and 2.1.319 (python pty,
  haiku, a foreground `perl -e "sleep 8"` Bash, text then CR 0.6 s later): **its
  `UserPromptSubmit` hook fires at once, while the tool still runs** — before that
  tool's PostToolUse and the turn's only Stop; the transcript holds a `queue-operation`
  enqueue/dequeue pair, then the message as a plain `user` record after the tool result.
  Ctrl+X Ctrl+S ("send now") moves the running Bash to the background instead (§8,
  `backgroundedToDeliverMessage`); with `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` it
  interrupts the Bash ("Interrupted"), which then fires no PostToolUse and no
  PostToolUseFailure.
- **A slash command typed into the box runs as the command; the same text sent between
  sessions does not** (2026-10-04/05, CC 2.1.289 and 2.1.290, real claude in a pty in a
  scratch `HOME`, text then Enter 0.3 s later; the Linux build over `ssh -tt` into tmux
  did the same for `/compact` and `/clear`). `/compact`, `/clear`, `/context`, `/model
  haiku` and a `~/.claude/commands/<n>.md` command ran; one sent on the messaging socket
  (§13) reached the model as text. Typed while a turn runs, each was queued and ran
  right after the turn.
- **Enter runs the command menu's highlighted entry, not the typed text**: `/co` +
  Enter would run `/copy` and `/con` + Enter opened `/config`, with or without a
  trailing space. A misspelling that only fuzzy-matches (`/clera`, `/contxt`) gets no
  highlight and writes "Unknown command: /clera. Did you mean /clear?". **Esc after the
  text closes the menu and keeps the text, and Enter then submits exactly that**:
  `/con`, Esc, Enter gave "Unknown command: /con"; `/context`, `/clear`, `/compact `,
  `/compact <args>` and `/model haiku` with Esc before Enter ran as typed (still so on
  2.1.335 for `/model haiku` and `/effort high`, with or without the Esc, text and CR
  0.3 s apart, 3 runs each, 2026-12-03: the next request used the picked model or
  effort, and the box was empty with no menu open). With no menu
  open (a command with arguments), that Esc only shows "Esc again to clear"; one Esc at
  an empty box does nothing, a second one opens the rewind menu.
  **An unknown command empties the box** (2026-12-03, CC 2.1.336 Linux arm64 from npm,
  tmux 120×40 in a Docker container with no network, a scratch `HOME` with a fake
  `apiKeyHelper`; `/stauts`, Esc, Enter 0.3 s apart; one run): within 0.3 s the screen
  showed `● Unknown command: /stauts. Did you mean /status?` above a bare `❯`, the same
  at 2 s; a typed `x` then read `❯ x`. The transcript got the `system`/`informational`
  record of §1 with the same text.
- **That Esc and the Enter after it must reach claude in two reads, or the Enter is
  lost.** Measured 2026-10-19, CC 2.1.303, real claude in a python pty (120×40) in a
  scratch `HOME`, logged in with `CLAUDE_CODE_OAUTH_TOKEN`, `--dangerously-skip-permissions`,
  stub hooks and a status line, the screen read back through `pyte`: `/context`, then
  `ESC` and CR in one write 0.3 s later, closed the command menu, left `/context` in the
  box ("ctrl+g to edit in VS Code" showed above it) and wrote nothing to the transcript,
  in 3 of 3 tries with a background subagent running and 2 of 2 without one; with the
  CR 20 ms after the `ESC`, 3 of 3 were lost; 60 ms after, 0 of 3. A lone CR later sent
  the command (3 of 3). With the keys 300 ms apart, 40 of 40 tries in that pty ran it.
  Inside Koloft (13 runs of `discord-real-smoke.spec.ts`'s background-subagent `/context`
  case, every pty write and read logged), claude asked for the cursor position
  (`ESC[?6n`) about every 220 ms while a background subagent ran, and in the seconds after
  the subagent started those asks came 377–529 ms apart: claude's event loop stood still
  longer than the 300 ms between Koloft's keys, so both can wait in the pty and be read
  together. That this is what lost the Enter in the nightly failures is inferred from
  their screen (`❯ /context` left in the box under "✻ Waiting for 1 background agent to
  finish"); none of the 13 logged runs lost it. Still so on 2.1.328 (2026-11-19, the same
  pty setup with a stand-in API, 3 tries each): ESC and CR in one write and CR 20 ms
  after ESC lost the Enter 3 of 3, with `/context` left in the box; 60 ms and 300 ms
  after ran it 3 of 3.
- **A command typed after words already in the box joins them, and Enter sends the whole
  line to the model as one prompt.** 2026-12-03, CC 2.1.336 Linux arm64 from npm, Docker
  `--network none`, tmux 120×40, a scratch `HOME` with a fake `apiKeyHelper`; keys by
  `tmux send-keys` as Koloft sends them (`/status`, Esc, Enter, 0.3 s apart); one run
  each. With `hello` in the box the row read `❯ hello/status`, the Esc left it so, and
  the Enter wrote a user record `"content":"hello/status"` (`promptSource: "typed"`) and
  started a turn; `hello there ` gave `hello there /status` the same way. With an empty
  box the same keys opened the `/status` panel and wrote no user record. Idle after a
  finished turn (a stand-in Messages API) the box row is a bare `❯` with no suggested
  prompt. A draft longer than the screen is wide wraps onto a second row between the
  same two rules, indented two spaces.
- **Commands that open a panel or picker write nothing until it closes**: `/cost`,
  `/usage`, `/status`, `/help` and `/config` open a panel and leave no record at all;
  `/model` with no argument and `/resume` open a picker; `/model sonnet` from Haiku asks
  "Switch model?" first (option 1, Yes, highlighted; Esc or `2` keeps the model; a
  typed Enter picks Yes). One Esc closes each, except `/config`, which takes two (the
  first leaves its search box). A closed picker writes `Kept model as …` / `Resume
  cancelled`.
- **`/diff` opens on a list of file names, in a dialog or a side panel, with no diff text
  on its first screen.** Measured 2026-12-09 on CC 2.1.340: a bare `claude` (no Koloft
  settings or flags, the default `tui`, `--strict-mcp-config` with no servers) in a python
  pty at 120×40 read through `pyte`, a throwaway `HOME` and `CLAUDE_CONFIG_DIR` with an
  `apiKeyHelper` made-up key and `ANTHROPIC_BASE_URL` on a closed localhost port, no
  model turn; keys 0.3 s apart: Ctrl-E Ctrl-U, `/diff`, Esc, Enter, then two Esc 0.4 s
  apart; one run in each of three repositories.
  - With one untracked file, or a clean tree, it opened a dialog titled `Uncommitted
    changes (git diff HEAD)` listing each file and its state (`new1.txt  untracked`, or
    `No changes yet`), ending `↑/↓ to select · Enter to view · Esc to close`. The first
    Esc closed it, the screen after the second showed only the empty box, and the
    session wrote no jsonl at all.
  - In the third repository (one staged, one unstaged and one untracked file) it opened
    a panel on the right instead (`/diff to close`, `No changes this session`, `+3 files
    edited before this session (show)`) and wrote one `local_command` record,
    `<local-command-stdout>Diff panel shown</local-command-stdout>`. Esc left the panel
    open, and the second Esc opened `Rewind` (`Nothing to rewind to yet.`).
  - Not probed: why the third run drew the panel, what Enter on a file shows, and
    whether a session with edits of its own fills the panel.
- **A claude ended by a signal leaves the full screen and prints how to resume.**
  Measured 2026-10-09, CC 2.1.295 logged in, inside a Koloft tab: after SIGTERM the
  terminal left the alternate screen, and the normal buffer showed `Resume this session
  with:` / `claude --resume <id>` under the launch line. So the last frame of the
  conversation is gone from a terminal that keeps reading after the kill.
- **The keys the TUI takes, one write each** (2026-10-09, CC 2.1.295, a python `pty`
  (100×40) in a scratch folder, through Koloft's shim with `KOLOFT_HOOK_SETTINGS` unset,
  about 1 s between writes, the screen read back through `pyte`): in the input box
  `abcd`, `ESC[D` twice and `DEL` (0x7f) left `acd`; `ESC[C`, `X`, a space and `Y` made
  `acX Yd`. `ESC[Z` (Shift+Tab) moved the footer from "bypass permissions on" to "auto
  mode on". `/mod` then Tab completed to `/model `; CR opened its picker, where `ESC[B`
  moved the `❯` mark down one entry (from the last entry it wrapped to the first),
  `ESC[A` moved it up, and ESC closed it with "Kept model as …". The same keys through
  ssh and tmux to a remote claude are not probed. Since 2.1.335 Tab also completes the
  choice: `/model hai` + Tab became `/model haiku` and `/effort hi` + Tab `/effort high`;
  on 2.1.334 that Tab did nothing (2026-12-03, 1 run each).
- **URLs and files are opened with `Bun.spawn(["open", url])`**, which looks `open` up
  on PATH, so a PATH shim can catch it.
- **Since 2.1.295 claude can tell its terminal whether it is working, waiting or done
  (OSC 7501, "Program Status Protocol"), but only to a terminal that answers its
  query.** Read from the 2.1.296 binary (`strings`, 2026-10-11; not run): at startup
  it writes `ESC ] 7501 ; ? BEL` next to its XTVERSION query, and only a reply that is
  an OSC 7501 whose data starts with `?` turns the reports on — no env var, setting,
  `TERM_PROGRAM` or DA reply takes part, and `CLAUDE_CODE_DISABLE_TERMINAL_TITLE` or a
  background worker (`CLAUDE_CODE_SESSION_KIND=bg`) skips the query. Then, on every
  change, `ESC ] 7501 ; state=<s>:app=claude-code[:id=<id>][:kind=<k>][:progress=<n>]
  [:title=<base64>][:msg=<base64>] BEL` (ST instead of BEL under kitty): `working` (a
  turn runs, or idle with a queued message), `blocked` (waiting on the person; `kind`
  `permission` for a permission, sandbox, worker or goal dialog, `question` for an MCP
  elicitation, `auth` for a login error), `done` (last turn completed), `idle` (no turn
  yet, or the last one stopped), `error`; background tasks and subagents report under
  their own `id`, a gone one gets `state=clear:id=<id>`, and exit writes a bare
  `state=clear`. The sequence is not wrapped for tmux (the DCS passthrough wrapper is
  not applied), in or out of fullscreen alike (read, not run); behind tmux it never
  turns on (run, below). The 2.1.299, 2.1.301, 2.1.302, 2.1.303,
  2.1.304, 2.1.306 and 2.1.308 binaries carry the same builder (`app=claude-code`, `id=`,
  `kind=`, `progress=`, a base64 `title=` capped at 192, `msg=` capped at 2048), states,
  kinds and startup probe (`strings`, 2026-10-14, 2026-10-16, 2026-10-17, 2026-10-19,
  2026-10-20, 2026-10-21 and 2026-10-22; on 2.1.306 only the builder pieces and the
  startup probe's strings were counted, equal to 2.1.304's; on 2.1.308 the builder code,
  minified names evened out, equals 2.1.306's). On 2.1.310 the sequence is still written
  unwrapped; the tmux passthrough that release added (for a mod's `Image`) is the image
  renderer's own wrapper (`strings`, 2026-10-25). The name "Program Status" came only from the changelog the binary
  carries, which in 2.1.306 covers 2.1.296–2.1.304, so it is no longer in its strings.
  Since Codex CLI 0.163.0 the Codex TUI writes OSC 7501 too, with no query first and
  only `state` and `app=codex` (`docs/codex-cli-contract.md` §25).
- **Run on 2.1.318, Koloft's own reply turns the reports on.** 2026-11-05, a python pty
  (120×40) through Koloft's shim, a scratch `CLAUDE_CONFIG_DIR`, haiku,
  `--permission-mode default`; 6 runs. The query came 0.8–2.0 s after start; answered with
  `ESC ] 7501 ; ? BEL` (5 runs) or with Koloft's `PROGRAM_STATUS_REPLY` (`?:states=…:kinds=…`
  ended by ST, 1 run), `state=working:app=claude-code` followed at once. A permission
  dialog drew as `state=blocked:app=claude-code:kind=permission:msg=<base64 "approve Bash:
  <command>">` (`"approve plan"` for `ExitPlanMode`), 20 ms before the `PermissionRequest`
  hook. In the strings the reports gate only these frames and the bare `state=clear`
  written on exit; nothing else claude draws or sends depends on them.
- **Since 2.1.326 a turn that leaves a background shell running does not end in `done`,
  and the folder trust question is reported.** 2026-11-18, CC 2.1.327 beside 2.1.325, a
  Mac pty answering with Koloft's `PROGRAM_STATUS_REPLY` (sent before the DA1 reply: in
  the other order the reports never turned on), a stand-in API, one run each (2.1.326
  was not run; that it starts there is read from its release notes), every run
  replayed through `ClaudeDialogWatch`. A plain turn (`idle`, `working`, `done`, a bare
  `state=clear` on exit) and a Bash permission dialog (`blocked:kind=permission`, then
  `working` on `1`, then `done`) are the same on both. A turn whose Bash `sleep 30` runs
  in the background ends on 2.1.325 with `state=done:app=claude-code`; on 2.1.327 with
  `state=working:app=claude-code:id=<task>:title=<base64 "Wait in the background">` and
  then `state=working:app=claude-code:msg=<base64 "1 shell still running">`, and no
  `done` while the shell runs (after it ends: not probed). The folder trust question in
  an untrusted folder sends nothing on 2.1.325; on 2.1.327 it sends
  `state=blocked:app=claude-code:kind=permission:msg=<base64 "trust this folder">` at
  once and a bare `state=clear` after Yes, then `idle`. With a background shell
  running, `/exit` opens "Background work is running" (`1. Exit and stop tasks / 2. Move
  to background and exit / 3. Stay`) on both builds, which 2.1.327 reports only as
  `working:msg=<"1 shell still running">`, with no `blocked`.
- **Behind tmux claude sends no reports until something between them answers its query;
  a pty wrapper that does so gets every frame out.**
  2026-11-05, CC 2.1.319 (the `claude-code-linux-arm64` npm build) in Docker (the e2e
  `sshd` image: tmux 3.3a, python3, `--network none`, the `node` user), started inside
  tmux with Koloft's `tmux.conf` (`allow-passthrough on`) from an outer python pty that
  logged every byte; `--permission-mode default`, a local fake Messages API answering
  each turn with one Bash call (`touch … && sleep 8`), `apiKeyHelper` for the key; one
  run each. Claude started bare in tmux: the query never reached the outer pty and no
  7501 frame came out, while the Bash dialog drew. Claude started under the wrapper
  Koloft now puts there (`status-relay.py`: answers the query with
  `PROGRAM_STATUS_REPLY`, re-sends every other 7501 frame as `ESC P tmux;` + the frame
  with each ESC doubled + `ESC \`): the outer pty got `state=idle` at start, `working`
  on the prompt, `blocked:kind=permission:msg=<base64 "approve Bash: …">` with the
  dialog, `working` 34 ms after `1` (the command then ran 8 s more, `done` after it),
  and `idle` 81 ms after Esc on the next dialog; tmux had unwrapped every frame, and the
  query never reached the outer pty. A first try with a bare `sleep 8` drew no dialog
  at all; why claude let it through was not looked into.
- **2.1.333 sends the same frames, and its new built-in plugins do not own them.**
  2.1.333 adds five built-in plugins a person can turn off in `/plugin`
  (`cc-plugin-terminal-progress`, `cc-plugin-title-mark`, `cc-plugin-verbs`,
  `cc-plugin-keep-awake`, `cc-plugin-example-prompts`); turned off means
  `enabledPlugins["cc-plugin-<name>@builtin"]: false` in the settings, on by default.
  In its `strings` (darwin-arm64 and linux-arm64, 2026-12-01) the progress and title
  plugins hook only the window title (`ui.title`), and the title mark adds nothing once
  the terminal has answered the 7501 query; the 7501 builder and the startup `ESC ] 7501 ; ? BEL` query are the
  same code as 2.1.332's once minified names are evened out, on both platforms. Run the
  same day on darwin-arm64 beside 2.1.332 (a python pty with `pyte`, a stand-in Messages
  API, `PROGRAM_STATUS_REPLY` sent before the DA1 reply, `--permission-mode default`, a
  Bash call that needs a permission; plain flags and Koloft's own launch flags, 1 run
  each, then 2 more on 2.1.333 with all those plugins turned off): every run sent
  `idle`, `working`, `blocked:kind=permission:msg=<"approve Bash: …">`, `working` 10 ms
  after `1`, `done`, and a bare `state=clear` on `/exit`, the same on both builds, and
  Koloft's `ClaudeDialogWatch` and status parser read the bytes the same. That the switch
  took effect was seen with the query left unanswered: the title went `◐ Claude Code`,
  `◑`, `✳` with the plugin on and carried no mark with it off. Not run: tmux, a remote
  tab.
- **2.1.334's 7501 builder and startup query are the same code as 2.1.333's.** `strings`
  of the darwin-arm64 and linux-arm64 builds, 2026-12-02, minified names evened out: the
  frame still says `app=claude-code`, caps the title at 192 and `msg` at 2048, and the
  startup query and its reply check read the same. Not run on 2.1.334; the real-CLI e2e
  specs, which read Koloft's run states, were green on it, Mac and Linux.
- **A frame sent while no tmux client is attached is lost, and attaching again replays
  none; while a dialog waits claude keeps drawing.** Same setup, the wrapper's tmux
  session started detached (`new-session -d`), the prompt typed with `tmux send-keys`,
  the outer pty attached 3 s after the dialog drew, 1 run: no `blocked` frame came on
  attach. While the dialog waited, claude redrew one cell (the `●` before the pending
  call, on and off) every 0.6 s, so its screen is never quiet for long. With the wrapper
  sending the last `blocked` frame again every 2 s while the dialog waits, each time
  only once claude had written nothing for 0.1 s, the outer pty got `blocked` 1.2 s
  after attaching and every 2 s after; `1` then gave `working` 37 ms later. `/exit` after a Bash call that left `sleep 300` running in
  the background ended claude, the wrapper and the tmux session at once (2.1.319, Linux,
  in tmux). On this Mac on 2.1.325 and 2.1.327 (2026-11-18, a pty, no tmux, `sleep 30`
  in the background) `/exit` instead opened the "Background work is running" dialog
  described above and claude stayed; the Linux-in-tmux case was not rerun.
- **Since 2.1.305 a permission rule that does nothing shows as a warning row under the
  banner, and the long warning goes to the debug log.** On 2.1.306 a deny
  `Write(/etc/**)` drew `⚠ Deny rule Write(/etc/**) never matches · use Edit(/etc/**)`
  (amber) under the banner, in default and fullscreen mode alike, and the long
  `Permission deny rule (<settings path>): Write(/etc/**) is not matched by file
  permission checks …` became a `[WARN]` line in `--debug-file`; on 2.1.304 that long
  text was printed in yellow into the pty before the TUI, with no row. An allow
  `Bash(npm * install)` drew `⚠ Allow rule Bash(npm * install) allows any option at its
  * · use an exact value`. Koloft's own allow `Bash(koloft *)` draws no row and no
  `[WARN]`, nor do `Bash(*)` and `Bash`; `Bash(:*)` and `*` in allow open the blocking
  "Settings Warning" dialog instead (run on 2.1.306 only). No Koloft screen reader looks at the
  banner: `inputBoxDraft` still finds the input box (the last two `─` rules and the `❯`
  row between them) on a 2.1.306 screen with such a row. Measured 2026-10-21 on CC
  2.1.304 and 2.1.306, a python pty 120×40 drawn through `pyte`, a scratch `HOME`,
  `--settings` with Koloft's hooks and `permissions.allow: ["Bash(koloft *)"]`,
  `--plugin-dir`, `--append-system-prompt-file`, `--session-id` and `--model haiku`;
  the other row shapes the 2.1.306 strings name were not run.
- **Since 2.1.336 `/help`'s Commands tab has a one-line search field.** 2026-12-04,
  2.1.336 beside 2.1.335, python pty 120×40 through `pyte`, one run each: right arrow on
  `/help` showed `⌕ type to search` above the list on 2.1.336 (2.1.335: no search line,
  each command on two lines), with no `─` rule above or below it, and `inputBoxDraft`
  read no draft from either screen. Typed text was not seen in the field.
- **An idle claude process holds a lot of memory**: measured 185–350 MB each for idle
  processes about two days old (date and CC version not recorded). On 2026-09-24, CC
  2.1.281, four live sessions (not idle, 20 min to 4 h old) held 196–403 MB each
  (`ps -o rss`). On 2026-10-09 (CC 2.1.295 on PATH), seven idle sessions 1–8 h old held
  211–307 MB RSS (three of them measured with `footprint`: 255–271 MB) and used 1.8–5.3 s
  of CPU in 5 minutes (0.6–1.8% of one core) — the process, not Koloft's watching of it,
  is what an idle session costs.
- **Every way a person quits exits 0**: `/exit`, Ctrl+C twice and Ctrl+D twice at an idle
  input box. The second press counts only within about 0.8 s of the first: with 0.8 s
  between them claude was still running 20 s later, its footer back to "Press Ctrl-C
  again to exit"; with 0.3 s it exited. Measured 2026-10-29, CC 2.1.312, a python pty
  80×24 through Koloft's shim, a scratch `CLAUDE_CONFIG_DIR` with the folder trusted.
- **Enter strips invisible characters from the input box; on 2.1.293 and 2.1.314 that
  Enter does not send, on 2.1.316 a prompt goes on the first Enter but a command still
  waits.** The versions between were not run.
  Text with a U+200B or a tag character (U+E0041) in it, typed in 128-character pieces
  0.3 s apart and then one CR: on 2.1.293 and 2.1.314 the character was removed, a
  notice `Removed 1 invisible character · review and press Enter to send` showed above
  the box for a few seconds, the cleaned text stayed in the box, and only a second CR
  sent it; on 2.1.316 the first CR sent the cleaned text and the notice read `Removed 1
  invisible character from your prompt`. A short bracketed paste holding a U+200B
  followed by typed text behaved the same way on each version. An emoji ZWJ sequence
  (👨‍👩‍👧), `❤️` (U+FE0F) and `请只回复 OK 👍` were kept as they were and sent on the first
  CR on all three. On 2.1.316 `/context` and `/cost` with a U+200B appended were held
  the same way as before, and a second CR ran them. Measured 2026-10-31, a python pty
  120×40 drawn through `pyte`, a scratch `HOME`, haiku, one run per case (two for U+200B
  on 2.1.314 and 2.1.316, and for the tag character on 2.1.316). Read from the
  binaries' `strings` the same day: the character set removed is the same in 2.1.314
  and 2.1.316 (C0/C1 controls except tab and LF, U+200B–200F, U+2028–202E,
  U+2060–206F, U+FE00–FE0F, U+FEFF, U+E0000–E0FFF and a few more), but a ZWJ between
  two emoji, a U+FE0F after an emoji and the tag characters of the England, Scotland and
  Wales flags are kept; 2.1.316 still holds text that starts with `/` or `!`, is one of
  `exit`, `quit`, `:q`, `:q!`, `:wq` or `:wq!`, or had a text-direction character
  removed. A prompt handed over as a launch argument and holding such a character is
  cleaned and sent without review, or put back in the box for review when it starts
  with `/`: read from `strings` only, inferred, not checked.
- **How a copy reaches the clipboard.** When Claude Code sees an ssh login it skips the
  system tool (`pbcopy` on macOS; `wl-copy`, `xclip` or `xsel` on Linux) and relies on
  the terminal; with no ssh it runs that tool. Either way it then writes the text out as
  OSC 52 — inside tmux both bare and wrapped for tmux passthrough, and through
  `tmux load-buffer -w -` too. Its debug log says which: `clipboard: setClipboard
  mux=… ssh=… native=… emit=…`. Read from the 2.1.318 binary's `strings` (2026-11-05);
  not run.
- **Arrow keys, Shift+Tab and Ctrl+U typed through tmux reach a dialog as typed.**
  2026-11-06, linux-arm64 CC 2.1.319 inside tmux 3.3a with Koloft's tmux.conf, keys
  written to the tmux client 300 ms apart: Koloft's dialog key runs answered 6 of 6 as
  on this Mac (§14, last bullet).
- **Inside tmux claude asks the terminal whether it takes synchronized output, and only
  its answer counts.** With `TMUX` set, `CLAUDE_CODE_FORCE_SYNC_OUTPUT` is never read
  (the `TMUX` check comes first). claude asks XTVERSION, which tmux answers itself
  (`tmux 3.3a`), then sends one DECRQM `ESC[?2026$p` at start; answered `ESC[?2026;2$y`
  it wraps every frame in `?2026h` … `?2026l` (84–116 windows over 72 wheel notches),
  unanswered it wraps none. 2026-11-07, linux-arm64 CC 2.1.319, fullscreen, a 300-turn
  resumed transcript, inside tmux 3.3a, 3.4, 3.5a and 3.8 with Koloft's tmux.conf in
  Docker, claude's own bytes logged by a pty between it and tmux; the `TMUX` order read
  from the binary's `strings`. What tmux does with those frames: platform ledger §35.
- **claude does not hang when its terminal goes away early in its start**, unlike the
  Node fake of PLATFORM§29. 2026-11-08, CC 2.1.319 (the native binary), a python
  `pty.fork`, scratch `HOME` and `CLAUDE_CONFIG_DIR`, an `apiKeyHelper` key, an API
  address nothing listens on; the pty master closed 0, 10, 30, 60, 100, 200, 300, 500,
  1000 and 2000 ms after the fork, 3 runs each, once with the close alone and once with
  SIGHUP first (as node-pty's `kill()` sends): 60 of 60 runs ended within 1 s of the close
  (58 within 0.4 s) — killed by SIGHUP, or exit 129, or exit 0 — and no process was
  left: none with the run's marker argument (`ps`), and none of the children seen at the
  close (`security` keychain lookups) still alive after it.
- **Ctrl+A, Ctrl+E and Ctrl+U edit the input box one line at a time.** In `hello world`,
  Ctrl+A (0x01) put the caret before `h` and Ctrl+E (0x05) after the last letter; Ctrl+U
  (0x15) with the caret after the third letter deleted those three and kept the rest
  ("Ctrl+Y to paste deleted text" showed), and at the end of the line emptied it. In a
  two-line box (`one`, `\n`, `two`), Ctrl+A went to the start of the second line, not
  of the box; Ctrl+E then Ctrl+U emptied only that line, and a second Ctrl+U deleted the
  line break, leaving `one`. Home (`ESC[H`) and End (`ESC[F`) moved like Ctrl+A and
  Ctrl+E; Option+← as xterm sends it (`ESC[1;3D`) moved one word left and Option+⌫
  (`ESC DEL`) deleted one word. 2026-11-09, CC 2.1.319, a python pty read back through
  `pyte`, scratch `CLAUDE_CONFIG_DIR`, an `apiKeyHelper` key, one key per write 0.4 s
  apart.
- **A file path in a reply is plain text (since 2.1.335 not in a fullscreen tab 110
  columns or wider, where claude wraps it in empty OSC 8 pairs: next bullet), and a
  line longer than the terminal is broken by claude itself.** With the env a Koloft tab
  gives claude (`TERM_PROGRAM` unset, no
  XTVERSION answer), a reply holding `src/util.ts:7`, a bare `src/app.ts`, markdown
  links `[app.ts](<abs>/src/app.ts:42)` and `[util](src/util.ts:7)`, and a long relative
  and absolute path wrote 0 OSC 8 links. A markdown file link shows as
  `app.ts (<abs>/src/app.ts:42)`. A Read call shows as `Read 1 file (ctrl+o to expand)`,
  with no path. A path wider than the line went on the next row after
  `CR ESC[2C ESC[1B`, so the terminal holds the two parts as two lines that are not
  marked as wrapped. 2026-11-14, CC 2.1.325, a python pty at 100×40 answering CPR, DA1,
  DA2, `?u`, OSC 10/11 and DECRQM 2026, scratch `HOME` and `CLAUDE_CONFIG_DIR`, an
  `apiKeyHelper` key, a fake Messages API that answered one Read then the reply; 1 run.
- **Since 2.1.335 a file path in a fullscreen reply 110 columns or wider is a link of
  claude's own, and one click opens the file in claude's side view** ("click to view").
  2026-12-03, 2.1.335 beside 2.1.334, darwin-arm64, a python pty read back through
  `pyte`, `"tui": "fullscreen"`, scratch `HOME` and `CLAUDE_CONFIG_DIR`, a stand-in
  Messages API, the env a Koloft tab gives (`TERM_PROGRAM` unset, no XTVERSION reply),
  a reply holding `src/util.ts:7`, `src/app.ts`, an absolute `…/src/app.ts:42`, two
  paths in code and a markdown link; a click was an SGR move, press and release, one
  write each.
  - At 120 columns in a git repo, 2.1.335 drew `src/util.ts:7`, `src/app.ts`, the code
    path `src/util.ts:3` and both rows of the broken absolute path underlined, between
    empty OSC 8 pairs (`ESC]8;;BEL ESC[4m … ESC]8;;BEL ESC[24m`; no OSC 8 carries an
    address), and a click on `src/util.ts:7` opened a right-hand view (`← back`, the
    path, the file with `▎` on line 7) and narrowed the chat to about 68 columns; 3 of
    3 runs, the input box empty each time. A bare `util.ts`, the markdown link (still
    shown as `app.ts (src/app.ts:42)`) and the `Write(src/new.ts)` tool row were not
    linked; Read and Edit rows were not tried.
  - Off at 100 and 109 columns, on at 110 (1 run each); off with an `xterm.js(…)`
    XTVERSION reply (2 runs), with `TERM_PROGRAM=vscode`, with
    `CLAUDE_CODE_DISABLE_MOUSE_CLICKS=1` and with `CLAUDE_CODE_DISABLE_MOUSE=1` (1 run
    each). Outside a git repo the paths are underlined but a click opens nothing (2
    runs). Before any mouse report the paths are not underlined, yet the first move
    and press still open the view (1 run). Read from the binary, not run: the gate also
    needs the file to exist under the cwd, the session not to be a remote workspace,
    and the remote flag `tengu_breezy_piglet` (on by default).
  - 2.1.334 drew none of this in either XTVERSION case (1 run each).
  - A ⌘-click reaches claude as a plain click (xterm encodes only Ctrl, Alt and Shift,
    PLATFORM§21), so on 2.1.358 it opened claude's side view as well as the Workbench.
    2026-12-26, the real 2.1.358 in a hidden Koloft window, 140×60, fullscreen, a git
    repo, a stand-in Messages API, a reply holding `src/util.ts:7`: `ESC[<0;17;9M` and
    `…m` were sent and both opened, with the DOM and the WebGL renderer (1 run each); a
    plain click opened the side view alone. With the press held back, nothing was sent,
    only the Workbench opened, and a plain click still opened the side view (1 run each).
  - The same day the linux-arm64 2.1.358 in a remote tab (the Docker SSH lab, inside
    Koloft's tmux, 140×60) opened its side view on a plain click, so an SSH session is
    not the "remote workspace" its gate names; with the press held back a ⌘-click there
    opened only the Workbench (1 run).
- **2.1.340 writes the same terminal control sequences as 2.1.339.** 2026-12-09,
  darwin-arm64, a python pty with `pyte` answering the OSC 7501 query, a stand-in
  Messages API, one session each from start through one turn to `/exit`: the 68 control
  sequences other than colour and cursor moves (`ESC[?2004h`, `ESC[?2031h`, `ESC[?1004h`,
  `ESC[?1049h`, mouse modes, `ESC[>0q`, `ESC[?u`, `ESC]7501;?`, `ESC[c`, the OSC 7501
  states, the title, and the matching resets at exit) came in the same order on both. A
  permission box for `mv a.txt b.txt` in `--permission-mode default` sent `state=working
  … msg=Renaming a.txt`, then `state=blocked:app=claude-code:kind=permission` with
  `msg=approve Bash: mv a.txt b.txt`, the same on both builds; a question sent
  `blocked:kind=question` on both. After a `SIGKILL`, the next start of either build
  printed "Claude Code's fullscreen renderer didn't finish starting last time on this
  machine, so this launch is using the classic renderer. It will try fullscreen again
  next launch; /tui classic keeps the classic renderer." above the logo (one run each;
  that Koloft's restart after a crash meets it is inferred, not checked). Ctrl+C typed on
  a draft cleared it, and Ctrl+C or Ctrl+D pressed twice 0.3 s apart at an empty box
  exited 0 with `SessionEnd` `prompt_input_exit`, on both builds; Ctrl+D with text in the
  box did nothing on both. The 2.1.340 changelog's "Fixed Ctrl+C and Ctrl+D doing nothing
  at some prompts, such as the ones about Chrome and Remote Control" was not probed:
  neither prompt draws on an API-key session.
- **2.1.341 resets the terminal once at exit, not twice, and turns mouse modes off
  first.** 2026-12-10, darwin-arm64, beside 2.1.340, the same setup as the bullet above,
  one run each of `/exit`, Ctrl+C twice, Ctrl+C or Ctrl+D twice at an empty box, an exit
  after a Bash call and one after the external editor: 2.1.340 wrote its whole set of
  resets twice, so `ESC]7501;state=clear` came twice; 2.1.341 writes it once and sends
  `ESC[?1006l ESC[?1003l ESC[?1002l ESC[?1000l` before `ESC[?1049l`. Both end with the
  same modes off (`?2004l`, `?2031l`, `>4m`, `?1004l`, `?1016l`), `?7h`, `?25h` and the
  title, and print the same `Resume this session with:` lines; 2.1.341 also adds `ESC[0m`
  to the resets, and on a worktree exit drops the `ESC[?25h` 2.1.340 wrote after the last
  line (the earlier one is still sent; §4). The control sequences at start are the same (26 on each build). `clear` is not
  among the states after which `ClaudeDialogWatch` (the reader of OSC 7501 in a Claude
  tab) counts a dialog closed, so one fewer changes nothing. Exits still give code 0 and `SessionEnd` `prompt_input_exit`; Ctrl+D with text
  in the box still does nothing. Back from the external editor (Ctrl+G, a stand-in editor
  that turns some modes off) both builds send the same modes again and the edited text
  goes as before; two Enters at an empty box after a turn send nothing new on either.
- **Typed key names stay text in 2.1.341 and 2.1.340.** The changelog's "Fixed words like
  "down" or "escape" acting as keys in menus and questions" did not show on 2.1.340: the
  whole words `down`, `escape`, `enter`, `up` written in one go went into a question's
  "Type something else" box (the pick did not move, the box stayed open), and did
  nothing in a permission box or the `/model` menu, on both builds. Koloft's way of
  answering (`4`, then the text, then CR, 300 ms apart) gave the tool result
  `"Which colour do you prefer?"="down"` on both; a bracketed paste of `down` is text on
  both (2026-12-10, one run each). The timing rules above are unchanged on 2.1.341 (3 of
  3 each): Esc and CR in one write after `/context`, or CR 20 ms later, lose the CR; CR
  300 ms later runs it; 31 bytes plus CR in one write sends, 80 bytes plus CR stays.
- **2.1.341 writes a dialog's key hints in lower case.** `Enter to select · Esc to cancel`
  is now `enter to select · esc to cancel` in a question, the `/model` menu and a
  permission box (`tab to amend · esc to cancel`) (2026-12-10, one run each). The hints
  quoted elsewhere in this ledger are from older builds. No Koloft code or test matches
  them.
- **Auto mode behind a gateway shows a billing notice that waits for Enter, with no
  `kind`.** 2026-12-10, CC 2.1.340 and 2.1.341 darwin-arm64, the same on both: a scratch
  `HOME`, `ANTHROPIC_AUTH_TOKEN` and an `ANTHROPIC_BASE_URL` that is not Anthropic's (the
  shape of a Koloft custom-endpoint account), a stand-in Messages API that gives no
  safety-check verdict, no permission flag (the session starts in auto mode), one prompt
  in a python pty. The TUI drew "We're changing auto mode to no longer charge for
  classifier requests … These classifier requests will end by January 15, 2027 … enter to
  continue · esc to cancel" and waited 60 s without moving. OSC 7501 sent
  `state=blocked` with a `msg` that decodes to `dialog open` and no `kind`; only the
  `Notification` hook fired (`"message": "Auto mode has a classifier billing notice to
  acknowledge"`, `"notification_type": "agent_needs_input"`), not `PermissionRequest`.
  Enter went on and wrote `autoModeClassifierBillingNoticeAcknowledgedAt` into
  `.claude.json`; Esc cancelled the turn and wrote nothing; `1` did nothing. With that key
  already in `.claude.json` the notice did not show. With `DISABLE_TELEMETRY` and
  `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` set the notice did not show and "Auto mode
  can't check actions…" did instead. `ClaudeDialogWatch` counts a block as a dialog only
  for `kind` `permission` or `question`, and a tab's `Notification` matcher
  (`NOTIFICATIONS_WAITING_ON_THE_PERSON`) does not list `agent_needs_input`, so a Koloft
  tab most likely does not show that it waits (read from the code, not run in a tab;
  issue #3269). A tab uses the person's own config folder, so the notice is met once per
  machine: each local Mac and each SSH host (inferred, not checked). A subscription account
  against Anthropic's own server was not run. The changelog's "its notice about billed
  safety checks now waits for your answer" did not show as a change: 2.1.340 waited the
  same way.
- **2.1.345 writes the same terminal control sequences as 2.1.341, and a click then a
  Shift-click in fullscreen selects and copies the text between them.** 2026-12-11,
  darwin-arm64, a python pty with `pyte` answering CPR, DA1, DA2, OSC 10/11, DECRQM and
  the OSC 7501 query (no XTVERSION or `?u` reply), a stand-in Messages API, one session
  each from start through one turn to `/exit`. Default mode: the same 34 sequences other
  than colour and cursor moves in the same order on both (`ESC[?2004h`, `ESC[?2031h`,
  `ESC[?1004h`, `ESC[>0q`, `ESC[?u`, `ESC]7501;?`, `ESC[c`, the OSC 7501 states and the
  title, the resets at exit); with `"tui": "fullscreen"` the same 47 on both, among them
  `ESC[?1049h` and `ESC[?1000h ESC[?1002h ESC[?1003h ESC[?1006h` at start, so 2.1.345
  asks for no new mouse mode. The prompt box drew 0.1–0.6 s after spawn on both builds
  in this setup (no MCP server, no plugin), so the changelog's "up to 2 seconds sooner"
  did not show here. In fullscreen, after one turn, an SGR press and release at column 5,
  then a press and release with the Shift bit (`ESC[<4;20;8M`, `ESC[<4;20;8m`) on the same
  row: 2.1.345 showed "copied 16 chars to clipboard · turn off auto-copy in /config" and
  wrote those 16 characters in an OSC 52 (`ESC]52;c;<base64>`); 2.1.341 copied nothing.
  On a Mac, xterm.js keeps a click for its own selection only with Option held and
  `macOptionClickForcesSelection` on (`shouldForceSelection`; Shift only off the Mac);
  Koloft never sets that option (off by default), so with Koloft's options both a
  Shift-click and an Option-click are sent to claude, as the mouse bullet above says
  (read from xterm.js's source, not run in a tab). In a tab on another machine claude
  copies only through OSC 52, which Koloft's xterm.js does not handle
  (`docs/platform-contract.md`), so there the copy is inferred to reach no clipboard (not
  checked). Not run:
  linux-arm64.
- **2.1.346 writes the same terminal control sequences as 2.1.345.** 2026-12-12,
  darwin-arm64, a python pty with `pyte` answering CPR, DA1, DA2, OSC 10/11, DECRQM and
  the OSC 7501 query in the order they came (no XTVERSION or `?u` reply), a stand-in
  Messages API. Default mode (the long session of the §1 bullet for 2.1.346, one run
  each): the same 29 sequences other than colour and cursor moves in the same order on
  both, among them `ESC[?2004h`, `ESC[?2031h`, `ESC[?1004h`, `ESC[>0q`, `ESC[?u`,
  `ESC]7501;?`, `ESC[c`, the OSC 7501 states `idle`, `working`, `done`,
  `blocked:…:kind=permission:msg=<base64>` and `clear`, and the resets at exit. With
  `"tui": "fullscreen"` (one turn, `/exit`, one run each) the same 34 in the same order
  on both, among them `ESC[?1049h` and `ESC[?1000h ESC[?1002h ESC[?1003h ESC[?1006h`, so
  2.1.346 asks for no new mouse mode. A first version of the probe that could answer DA1
  before an OSC 7501 query that came ahead of it in the same read saw some sessions of
  each build send no OSC 7501 state at all; answering in the order the queries came,
  every session of both builds sent them. The changelog's fullscreen copy fix (dragging
  past the edge while selecting) was not run. Not run: linux-arm64.
- **2.1.347 writes the same terminal control sequences as 2.1.346.** 2026-12-15,
  darwin-arm64, a python pty with `pyte` answering CPR, DA1, DA2, OSC 10/11, DECRQM and the
  OSC 7501 query in order, a stand-in API, one run each. `"tui": "default"` (the §1 session
  for 2.1.347): the same 51 sequences other than colour and cursor moves, by this probe's
  count, in the same order, among them `ESC[?2004h`, `ESC[?2031h`, `ESC[?1004h`, `ESC[>0q`,
  `ESC[?u`, `ESC]7501;?`, `ESC[c`, the states `idle`, `working`, `done`,
  `blocked:…:kind=permission:msg=<approve Bash: touch …>` and `clear`. `"tui":
  "fullscreen"` (one turn, `/exit`): the same 47 on both, among them `ESC[?1049h` and mouse
  modes 1000/1002/1003/1006. A 403 sent `blocked:app=claude-code:kind=auth` on both (§34).
  The changelog's fix for Enter at startup accepting the fullscreen offer was not probed: a
  fresh `HOME` with no `tui` started fullscreen with no offer on 2.1.346, and Koloft hands a
  first prompt as `-- <prompt>` in argv (`claudeShim.ts`), not as typed text and Enter.
- **2.1.348 writes the same terminal control sequences as 2.1.347; Shift+Left and Ctrl+]
  are new keys in fullscreen.** 2026-12-16, darwin-arm64, the probe of the bullet above,
  one run each. `"tui": "default"` (the §1 session for 2.1.348): the same 60 sequences
  other than colour and cursor moves, in the same order. `"tui": "fullscreen"`: the same
  set on both, among them `ESC[?1049h` and mouse modes 1000/1002/1003/1006. In fullscreen,
  `ESC[1;2D` at an empty prompt did nothing on 2.1.347; on 2.1.348 it showed `↑/↓ to move
  · shift+← to select · backspace to cancel · ctrl+] to open links`, and a second press
  started a selection (`ctrl+c to copy · backspace to cancel`). `0x1d` showed nothing on
  either build (no link under the cursor). SGR motion reports (`ESC[<35;61;29M`), sent
  whole or split 8 ms apart at any point after the `ESC[`, during a turn or after typed
  text, added no text and stopped no turn on either build, so the changelog's "typing
  text like `35;61;29M`" was not reproduced. A report split right after its bare `ESC`,
  with 80 ms before the rest, acted as an Esc key and stopped the turn on both. Koloft's
  named keys (`NAMED_KEYS` in `typeKeys.ts`) send neither new key. Not run: linux-arm64.
- **2.1.351 keeps what Koloft's fullscreen anti-tearing launch relies on.** 2026-12-17,
  darwin-arm64, beside 2.1.348. `strings -n 6 - < <bin>` (the plain form now fails with
  "malformed object"), each name counted in both builds: `CLAUDE_CODE_FORCE_SYNC_OUTPUT`
  2/2, still in the same terminal table; `TERM_PROGRAM` 6/6, `Apple_Terminal` 7/7;
  `?2026h`, `?2026l`, `?1000h`, `?1002h`, `?1003h`, `?1006h`, `?1004h`, `?2004h` 1/1 each,
  `?1049h` 2/2, `7501;` 2/2. One built-in plugin is new, `cc-plugin-flag-gate` (0/1, what
  it does not read); the other 14 `cc-plugin-*` names are in both. A hidden Koloft window
  on this branch, scrolling with the wheel a 600-turn fullscreen session that 2.1.351
  resumed (`claude --resume`, a made-up transcript and key, no model call), drew 0 torn
  frames and 37 synchronized frames per gesture (2.1.348 on 2026-12-16: 0 and 36); the
  same run with Koloft's launch fix undone drew 32 torn frames and 0 synchronized ones.
  The TUI in a python pty with `pyte` and Koloft's launch env, one run each (fullscreen
  twice): in `"tui": "default"` the §1 session for 2.1.351 wrote 259 sequences other than
  colour and cursor moves, the same kinds on both builds, with 102 `?2026h`/`?2026l` pairs
  on each; in `"tui": "fullscreen"` (one turn, `/exit`) the same kinds, `?1049h` and mouse
  modes 1000/1002/1003/1006 among them, with 12 against 18 and then 21 against 21
  synchronized pairs. Not run: linux-arm64.
- **2.1.352 turns fullscreen wheel acceleration off by default for `TERM_PROGRAM`
  `Apple_Terminal` and `ghostty`; a Koloft tab, local or in a remote tmux, keeps it on.**
  2026-12-18, beside 2.1.351. `rg -a` finds `wheelScrollAccelerationEnabled` once in each
  build, and its logic is not readable from the binary, so it was measured: `"tui":
  "fullscreen"`, a stand-in Messages API whose one reply held 600 numbered lines, the TUI
  in a python pty with `pyte` at 100×40, then four bursts of 10 SGR wheel-up reports
  (`ESC[<64;20;10M`) on the conversation, two with 0.4 s between reports and two 12 ms
  apart, the top line number read after each burst, one run per case. Slow bursts moved
  9–10 lines (one per report) in every case; a fast burst moved 19 with acceleration and
  10 without.
  - darwin-arm64: `TERM_PROGRAM` unset and no XTVERSION reply (a local Koloft tab, the
    shim having dropped `Apple_Terminal`): 19 on both builds. `TERM_PROGRAM=Apple_Terminal`:
    19 on 2.1.351, 10 on 2.1.352. `TERM_PROGRAM=ghostty` with the XTVERSION reply
    `ghostty 1.2.3`: 19 on 2.1.351, 10 on 2.1.352. On 2.1.352 the setting `false` with
    `TERM_PROGRAM` unset gave 10, and `true` with `Apple_Terminal` 19, so the probe sees
    the setting. Which of `TERM_PROGRAM` and the XTVERSION reply picks Ghostty was not
    split.
  - linux-arm64 in the e2e SSH lab image (Docker, `--network none`), claude in `tmux -L
    koloft -u -f <Koloft's TMUX_CONF> new-session` attached from the pty (no
    `TERM_PROGRAM` and no XTVERSION reply outside), as a remote tab runs: the pane's env
    held `TERM=tmux-256color`, `TERM_PROGRAM=tmux`, `TERM_PROGRAM_VERSION=3.3a`, and the
    wheel reports reached claude through `mouse off`; 19 on both builds, 10 with the
    setting `false` on 2.1.352.
  - So no kind of Claude tab scrolls differently on 2.1.352. The changelog's fix for the
    spinner and elapsed time freezing was not probed: Koloft reads no spinner or timer
    text (`grep`). In the classic renderer `/compact` wrote no `ESC[2J`, `ESC[3J` or
    `ESC c` on either build (the §2 sessions of this date, raw output counted), so its
    "erasing the messages on screen" did not show in that count; the screen was not
    compared line by line. The default-mode §1 session for 2.1.352 wrote 222 control
    sequences other than colour and cursor moves against 226 on 2.1.351, the same kinds,
    with 82 against 84 `?2026h`/`?2026l` pairs.
- **2.1.353 sends the same OSC 7501 frames as 2.1.352 in a plain turn and around a Bash
  permission dialog.** 2026-12-19, the §9 trust setup (Koloft's tab env, the query
  answered with `PROGRAM_STATUS_REPLY`, `--permission-mode default`). A plain turn: `idle`
  at start, `working`, `done`, and a bare `state=clear` on `/exit`, on both builds (10
  sessions per build on the Mac, 5 on linux-arm64 behind tmux and `status-relay.py`,
  default `tui`; 12 on the Mac counting the two with only the repo top trusted). In the
  fullscreen runs behind tmux (2 per build, with a pty logger between the relay and
  claude) the outer pty got no `clear` on `/exit` on either build, though the logger saw
  claude send it; whether the logger or fullscreen made the difference was not split. The
  dialog runs are in §14.
- **The fullscreen marks the 2.1.353 notes list (dimming behind `/model`, `U+` codes for
  invisible characters, link tooltips and a hand pointer) are switched on by the server's
  feature flags, not by the version: with the same flags 2.1.352 draws them byte for byte
  as 2.1.353 does. In a Koloft tab they bring the dimming and the `U+` codes, not the
  tooltip or pointer.** 2026-12-19, `"tui": "fullscreen"`, the TUI in a python pty with `pyte` at 120×40, a
  stand-in Messages API, `apiKeyHelper`; each run: start, a pasted 64×64 PNG path and a
  prompt whose reply held a Markdown link, a bare link and the characters U+200B, U+FEFF,
  U+202E, U+2060, U+E0041, a ZWJ family emoji and `❤️`; SGR mouse moves (`ESC[<35;…M`)
  over the link; `a`, U+200B, `b` typed into the box; `/model` opened and closed with
  Esc; one row taken off the height and put back; `/exit`. The raw bytes were cut at those
  steps and each step's set of sequence kinds compared (colours split by kind: dim,
  truecolour, 16 colours, colon forms; OSC by number; APC, DCS and private modes kept
  whole; a dim done with darker truecolour values was looked for by its colours).
  - The flags. The Mac runs were not cut off from the network: in one of 16 runs without
    seeded flags (2.1.353, Koloft's env) claude fetched its feature flags
    (`cachedGrowthBookFeatures` and the like in `.claude.json`, with a made-up key and no
    model tokens) before `/model` opened, and only that run dimmed. That `.claude.json`'s
    `cached*` entries and `userID` were then copied into fresh runs ("seeded" below).
    `_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL=1` alone changed nothing seen (2 runs per
    build).
  - Koloft's tab env (no `TERM_PROGRAM`, no XTVERSION reply), seeded, 2 runs per build:
    the two builds sent the same bytes kind for kind. On `/model` both sent `ESC]10;?`,
    `ESC]11;?` and `ESC[c` (which xterm.js answers) and repainted the transcript in darker
    colours (`38;2;215;119;87` became `38;2;86;48;35`); `CLAUDE_CODE_DIM_BEHIND_DIALOGS=0`
    (1 run per build) took the queries and the dark colours away. The reply showed
    `zero<U+200B>width`, `tag<U+FEFF>bom`, `rlo<U+202E>X`, `wj<U+2060>Y`,
    `tagA<U+E0041>Z` as text; `CLAUDE_CODE_SHOW_HIDDEN_CHARACTERS=0` (1 run per build)
    brought back the old way: U+200B, U+FEFF, U+2060 left out, U+202E drawn as U+FFFD,
    U+E0041 and the ZWJ kept. A U+200B typed into the box was left out on every run, and
    `inputBoxDraft` read `ab` from that screen. Mouse moves over the link drew nothing:
    no tooltip, no OSC 22. No image bytes.
  - Not seeded, Koloft's env, 2 runs per build (plus 2 per build with the first-party
    switch): no dim (but the one run above), no `U+` codes, the same kinds on both
    builds. Start, in order: `?2004h ?2031h ?1004h ?1049h ?1000h ?1002h ?1003h ?1006h`,
    with `ESC[>0q`, `ESC[?u`, `ESC[c`, margins and titles; the reply's two links as OSC 8
    with an `id=`. The resize sent `?1000h ?1002h ?1003h ?1006h` twice and no other mode,
    as in §39; `TerminalModes.replay()` after it gave the same text on both builds (1 run
    each).
  - `TERM_PROGRAM=ghostty` with the XTVERSION reply `ghostty 1.2.3` (seeded and not, 1
    run per build each) and `TERM=xterm-kitty` with `KITTY_WINDOW_ID` (not seeded): the
    same kinds on both builds. Beside Koloft's env both sent a kitty-graphics query
    `ESC _Gi=31,…`, `ESC[16t`, `ESC[>5u`, `ESC[?1016$p` and OSC `9;4` progress. Seeded,
    a mouse move over the link sent `ESC]22;pointer`, the link underlined and its address
    drawn on the row above, then `ESC]22;default` when the mouse left, on both builds. No
    image was sent in any run (the pasted picture showed as `[Image #1]`); thumbnails
    are not probed.
  - linux-arm64 in the e2e SSH lab image (Docker, `--network none`, tmux 3.3a with
    Koloft's `TMUX_CONF`, claude under `status-relay.py`, a pty logger between them), 1
    run per build not seeded and 1 seeded, Koloft's env: claude's own bytes had the same
    kinds on both builds; after tmux the not-seeded 2.1.353 run had one more `?2026l` at
    exit. Seeded, both showed the `U+` codes and dimmed `/model` (tmux's 256 colours
    `38;5;240`–`243`, `48;5;233`/`235`) with no OSC 10/11 query.
  - In Koloft's xterm.js (6.1.0-beta.302) an unknown APC or OSC (such as 22) goes to a
    debug log only, and the repo registers no handler for either (`grep`), so the pointer
    and an image would draw nothing. `CLAUDE_CODE_IMAGE_THUMBNAILS`,
    `CLAUDE_CODE_DIM_BEHIND_DIALOGS` and `CLAUDE_CODE_SHOW_HIDDEN_CHARACTERS` are in both
    binaries (`rg -a -c`, once each). Not checked: whether a Koloft screen reader other than
    `inputBoxDraft` meets `<U+…>` text, and copying from the transcript.
- **The wide tables 2.1.355 cuts and scrolls sideways do not show in Koloft: it still
  wraps them there.** 2026-12-22, CC 2.1.355 beside 2.1.353 darwin-arm64, `tui:
  "fullscreen"`, 100×40, a stand-in Messages API, a reply with a 9-column table and a
  code line of about 230 characters, one run per case.
  - 2.1.355 cut the table (`… │ alp…`) only with the server's flags in `.claude.json` and
    a terminal named by both `TERM_PROGRAM` and its XTVERSION reply (ghostty 1.2.3 and
    iTerm2 3.7.9 tried). There SGR mouse buttons 66/67, 68/69 and 73 over the table
    scrolled it, and `CLAUDE_CODE_HORIZONTAL_SCROLL=0` wrapped it again. 2.1.353 did the
    same only with `CLAUDE_CODE_HORIZONTAL_SCROLL=1` on top.
  - It wrapped with Koloft's tab env, flags or not, `=1` or not; with ghostty in only one
    of the two places; with xterm.js's own XTVERSION reply, alone or with
    `TERM_PROGRAM=vscode`; and with `TERM_PROGRAM` `Apple_Terminal` or `tmux`. The code
    line wrapped in every run.
  - xterm.js sends none of those buttons: a wheel event with no `deltaY`, or with Shift,
    sends nothing (`MouseService.ts`, read, not run). So a Koloft terminal that named
    itself as one of those would show cut tables nobody can scroll.

## §13 Handing a session extra skills, context and a command allow rule; messaging between sessions

How established: 2026-09-26, CC 2.1.283, on this Mac. Each launch route was run with
`claude -p … --output-format stream-json --verbose --model haiku --strict-mcp-config
--mcp-config <empty>` in a scratch folder, and the check was a made-up word that only
the injected text held: the model had to say it back, and the `system/init` record's
`skills` and `plugins` lists were read. The same day, one interactive claude (a pty,
`--permission-mode default --plugin-dir <dir> --settings <file with the allow rule>` and
a first prompt) called `Skill(koloft:koloft)`, said back its word, and ran `koloft …`
through Bash with no approval prompt, so those two routes hold interactively too; the
other three were run in `-p` only. The messaging lines below were run in interactive
sessions.

- **`--plugin-dir <dir>` loads a plugin with no install step.** A folder holding
  `.claude-plugin/plugin.json` (`{"name":"koloft",…}`) and `skills/<n>/SKILL.md` showed up
  as `plugins: [{name:"koloft", source:"koloft@inline"}]` and
  `skills: ["koloft:<n>"]`. The model called the skill through the Skill tool and read
  its body. Still so in an interactive 2.1.329 session (2026-11-20, a python pty, a
  scratch `HOME`, a stand-in Messages API): the transcript's `skill_listing` held
  `- probe:probe: …`, and after a `Skill {skill: "probe:probe"}` call the next request
  carried the skill's body. 2.1.329's fix for `--add-dir` naming the working folder does
  not reach Koloft, whose only `--add-dir` is a picture folder (below).
- **Two `--plugin-dir` flags load both plugins.** 2026-11-05, CC 2.1.318, on this Mac:
  `claude -p --output-format stream-json --verbose --max-turns 1 --plugin-dir A
  --plugin-dir B` in a scratch folder, A holding plugin `koloft` with skill `koloft` and B
  plugin `koloft-docs` with skill `koloft-docs` (each a `.claude-plugin/plugin.json` and a
  `skills/<n>/SKILL.md`). The `system/init` record listed both plugins and the skills
  `["koloft:koloft","koloft-docs:koloft-docs"]`. Koloft hands every Claude Code tab its
  `koloft-docs` plugin this way, and its `koloft` plugin beside it when agent tools are on.
- **An interactive session's transcript lists the skills it was handed** (2026-10-10,
  CC 2.1.296 for Linux arm64, an interactive claude on a Docker ssh machine, read off its
  jsonl): an `attachment` record `{type:"skill_listing", content}` whose `content` holds one
  `- <name>: <description>` line per skill, `- koloft:koloft: …` among them. Since
  2.1.304 the attachment also carries a `digests` array, and which skills were already
  sent is read from the attachments still in the conversation, so a compaction sends
  the list again (the changelog line; `strings`, 2026-10-20, not run). Koloft's e2e
  helper reads only `type` and `content`.
- **A running session never re-reads a `--plugin-dir` skill rewritten on disk.**
  2026-11-17, CC 2.1.326 darwin-arm64, interactive in a python pty with a scratch `HOME`
  and `CLAUDE_CONFIG_DIR`, a plugin folder `probe` given by `--plugin-dir`, and a stand-in
  Messages API that answered a prompt holding a keyword with a `Skill
  {skill: "probe:probe"}` call and saved every request body. `SKILL.md` was given a new
  `description` and a new body while the session sat idle, either rewritten in place or
  by swapping in a whole new skill folder (written beside it, the old one removed, the new
  one renamed into place, as Koloft's `keepFolder` does):
  - called once before the change and again after it, the second call's result was
    `Launching skill: probe:probe` plus the text `Skill /probe:probe is already loaded
    above; instructions unchanged.` — the new body never reached the model (both ways of
    changing it);
  - never called before the change (one plain turn first; rewritten in place), the first
    call after it brought the old body;
  - in both runs every later request listed the old `description`.
  So a skill's text is read when the session starts; a new text reaches only sessions
  started after the rewrite. A user skill under `~/.claude/skills` was not tried.
- **`--add-dir <dir>` also loads `<dir>/.claude/skills`**, listed without a prefix
  unless another skill (a user skill, say) already holds the name: since 2.1.309 it is
  then offered as `<folder>:<name>`, and CC adds ` (scoped to <folder>/ — use this
  instead of the unscoped "<name>" skill when the files being changed are under
  <folder>/)` to its `skill_listing` description; 2.1.308 left it out. A `--plugin-dir`
  skill is `<plugin>:<name>` on both builds, beside a same-named user skill (2026-10-23,
  `claude -p` init `skills` and `skill_listing` in a scratch `HOME`). It also opens that
  folder to the model's file tools. Koloft gives skills with `--plugin-dir`; its only
  `--add-dir` is its own picture folder named in a first prompt (§18), always before `--`.
- **A SessionStart hook's `hookSpecificOutput.additionalContext`** (given through a
  `--settings` file) reached the model.
- **`--append-system-prompt-file <file>`** reached the model.
- **`permissions.allow: ["Bash(koloft *)"]` in a `--settings` file lets that command run
  in `--permission-mode default`**; without it the same call was denied ("This command
  requires approval") in `-p`. A command with arguments (`koloft note append "hello
  world"`) matched too.
- **Since 2.1.325 a `for` loop around an allowed command asks.** 2026-11-14, CC 2.1.325
  beside 2.1.323, darwin-arm64, `claude -p --output-format stream-json` with a
  `--settings` file holding `permissions.allow: ["Bash(koloft *)"]` and logging hooks, a
  stand-in Messages API returning one Bash `tool_use`, a stub `koloft` on `PATH`, from a
  `-w` worktree and from a folder outside git: `for i in 1 2; do koloft session list;
  done` ran on 2.1.323, and on 2.1.325 fired `PermissionRequest` and was denied ("A
  variable set in this command can't be checked before it runs") in `default` and
  `acceptEdits`; the 2.1.325 TUI drew `1. Yes / 2. Yes, and switch to auto mode … / 3.
  No`. It ran on both with `--dangerously-skip-permissions`. The changelog: "Fixed a gap
  in Bash permission checks where some compound commands could run without asking; these
  now ask for permission". Of 79 other shapes none changed: `|`, `&&`, `||`, `;`, `2>&1`,
  `2>/dev/null`, a quoted multi-line argument, a `$(cat <<'EOF' …)` argument, `if … fi`,
  `while false`, `nohup`, `command`, `\koloft` and `"koloft"` ran on both; a loop that
  uses its variable (`for s in a b; do koloft … "$s"; done`), `| while read`, `$(printf
  …)`, a variable assignment, `X=1 koloft`, `( … )`, `cd` or `>` outside the working
  folders, `./koloft`, an absolute path, `env`, `exec` and a trailing `&` asked on both.
  Auto mode, remote tabs and server-fetched flags were not probed.
  2.1.327 (2026-11-18, the same setup beside 2.1.325) still refuses the loop as the first
  call of a session in `default` and `acceptEdits`, on both builds; sent as the 13th call
  of one session, after plain `koloft` calls, it ran on both, so whether it asks depends
  on what ran before. 54 calls (the shapes above plus `gh pr list`, `npm test`, `cp`,
  `mv`, `git push --force`, `git reset --hard`, `rm -rf` outside the work folders, writes
  into `.git`, `.claude` and `~/.zshrc`, `curl | sh`) got the same allow or deny on both
  builds in `default`, `acceptEdits` and `--dangerously-skip-permissions`, where all 54
  ran with no `PermissionRequest`: the 2.1.326 changelog's "some tool calls in bypass
  permissions mode … ask" and "some `cp` and `mv` commands … ask first" were not found.
  An interactive tab started Koloft's way with no permission flag started in auto mode
  (`permissionMode: "auto"`) on both builds, in a never-used and a reused config dir —
  with an API key and no account or organization policy behind it, so whether a real
  login's tab starts there too is **inferred, not checked**. The 54 calls above ran under
  `-p` in the mode each names; auto mode was not among them. On 2.1.340 the `mv` among
  those calls no longer runs in `acceptEdits`: see §9.
- **Read-only git aimed at another checkout asks on 2.1.323 and 2.1.325 alike.**
  2026-11-14, the same `-p` setup in `default` and `acceptEdits`: from a `-w` worktree,
  `git -C <main checkout> status|log`, `git -C <other repo>` (trusted in `.claude.json`
  or not, with `--add-dir <it>` or `permissions.additionalDirectories`), `cd <other
  repo> && git status`, and `git -C sub` for a repo nested in the worktree each asked
  ("This command requires approval"; the `cd` form "…changes directory before running a
  version-control command…"); `git status` and `git log` in the session's own repo ran.
  The shape the 2.1.325 changelog's "Changed read-only git commands to ask first in a
  repository that isn't the project's or one you trusted" changes was not found; two
  separate calls (`cd sub`, then a bare `git status`) were not tried.
- **Sessions on one machine can message each other.** A second interactive claude
  started with `-n <name>` showed up in another session's `ListAgents` under that name,
  and `SendMessage` reached it. With no context, the receiver would not act on the
  message: it asked its own user first. When its first prompt said which session had
  started it and that it should report back, it did the task and its `SendMessage`
  reply arrived in the sender. The `SendMessage` tool text says a session in a
  different permission mode holds such messages for its user's approval — read, not
  measured.
- **SendMessage does not reach a session on another machine.** 2026-10-23, CC 2.1.309
  (linux-arm64), two Docker containers on one network, each with its own `HOME`, an OAuth
  token and model haiku. An interactive receiver started with `-n home-session`
  registered with a messaging socket under `/tmp/cc-socks/`. A `claude -p` in the same
  container listed it in `ListAgents` and its `SendMessage` was delivered (the text
  reached the receiver's transcript). A `claude -p` in the other container got
  `ListAgents`: "No reachable agents — no other Claude session is running on this
  machine right now", and `SendMessage` to `home-session`: `{"success":false,"message":
  "No agent named 'home-session' is reachable."}`; nothing reached the receiver. Claude's
  own way across machines, Remote Control, refuses the token Koloft injects (§7).
- **A line written from the Mac with `ssh -W <messagingSocketPath> <host>` reaches a
  session on that machine** as one written on its own machine does. 2026-10-29, CC 2.1.312
  (linux-arm64) in the e2e SSH lab image (Debian bookworm, OpenSSH 9.2 sshd), the Mac's
  OpenSSH 10.3; an interactive `--dangerously-skip-permissions` receiver in tmux, model
  haiku, an OAuth token. Its registry entry (§11) gave `/tmp/cc-socks/<pid>.sock`. Five
  `bypass` envelopes, each one line on ssh's stdin: idle, it showed "Message from @peer: …"
  and answered; written while a 20 s Bash call ran, it was folded into that turn and
  answered at its end; written with a half-typed line in the box, it started its own turn
  and the half-typed line stayed in the box. It went through a fresh connection, through a
  ControlMaster another ssh had opened, and with Koloft's own option set
  (`RemoteCommand=none`, `RequestTTY=no`, `ControlMaster=auto`, `ControlPersist=yes`,
  `BatchMode=yes`) with no master yet, which left one behind; ssh exited 0 each time. The
  transcript held the same `origin: {kind:"peer", fromMode:"bypass", body, verifiedPeerPid}`
  as on one machine, `verifiedPeerPid` being sshd's process for that connection (the same
  pid for every line through one master). A path with no socket behind it made ssh exit
  255 with "Stdio forwarding request failed: Session open refused by peer" — the words
  ssh also prints when a master has no room left (platform ledger §33).
- **How a message from another session lands in the receiver's transcript** (2026-10-02,
  CC 2.1.288, interactive sessions in a scratch `HOME`, the message sent as one
  `{"type":"user",…}` line to the receiver's `messagingSocketPath`, §11). When the
  receiver was idle: a `user` record with `isMeta: true`, `origin: {kind:"peer",
  from:"unknown", verifiedPeerPid}`, `turnOrigin: "peer"`, and the text wrapped as
  `"Another Claude session sent a message:\n<text>\n\nThis came from another Claude
  session — not typed by your user, …"`. When the receiver was in the middle of a turn: no
  `user` record; a `queued_command` attachment (shape in §2) with `origin.kind: "peer"`
  and `isMeta: true`, whose `prompt` holds the bare text. A sweep of 80 recent
  transcripts on this Mac (CC 2.1.285–2.1.288, 2026-10-03) found 4 `user` records with
  `origin.kind: "peer"`, all `isMeta: true`.
- **A receiver started with `--dangerously-skip-permissions` holds a message whose sender
  does not say it runs the same way.** Measured 2026-10-02, CC 2.1.288, four interactive
  receivers in a scratch `HOME`, each sent one line on its socket while idle; re-run
  2026-10-03, CC 2.1.288, with Koloft's own writer (`src/agents/claude/main/crossSessionMessage.ts`)
  against one logged-in receiver:
  - content `<cross-session-message from-mode="bypass">` + `\n` + body + `\n` +
    `</cross-session-message>`: delivered — the screen showed "Message from @peer: …" and
    a turn started; the logged-in receiver did what the body asked. The transcript keeps
    the envelope inside the usual "Another Claude session sent a message:" wrap.
  - The same `bypass` line sent while that receiver was running a 15 s Bash command was
    taken into the running turn and answered there: a `queued_command` attachment whose
    `prompt` holds the whole envelope and whose `origin` adds `fromMode: "bypass"` and
    `body` (the bare body). Re-run 2026-10-23 on CC 2.1.308 and 2.1.309 (one
    interactive bypass receiver each, the line written while a `ping -c 25` Bash call
    ran): both wrote the same record kinds — that `queued_command` attachment (now also
    with `delivery_id` and `reminderId`) and a `queue-operation` `enqueue`/`remove` pair
    whose `content` is the whole envelope. The 2.1.309 change is on screen only: ctrl+o
    shows the message under the transcript as "Waiting to be delivered"; 2.1.308's ctrl+o
    view did not show it.
  - the same with `from-mode="prompting"`, or a bare body, or `"from_mode":"bypass"` as a
    field beside `message`: held — "Held peer message … The sending session's permission
    mode class doesn't match this session's", and a "Held message from another session"
    dialog with two choices, "Deny" (selected) and "Deliver this message to Claude".
    On 2.1.331 and 2.1.332 (2026-11-25, darwin-arm64, an interactive
    `--dangerously-skip-permissions` receiver in a python pty, a scratch `HOME`, a
    stand-in Messages API, Koloft's own `crossSessionLine` written to its
    `messagingSocketPath`, one run each) the two choices read `Deny — drop it and tell the
    sender it was declined` (selected) and `Deliver this message to Claude`, under
    "Deliver by default: /config → Messaging → Messages from your other sessions" and
    above `ctrl+x a to always deliver ›`. `ctrl+x a` opens "Always deliver held
    messages?" with `No, go back` (selected), `Yes, in this session, from any sender` and
    `Yes, in every session on this computer, from any sender`; the middle choice released
    the held line and let the next mismatched line from that sender through with no
    dialog (one sender tried), and wrote nothing to the scratch `HOME`'s json files. The
    screens were the same on both builds, so the 2.1.332 changelog's "Added "Always
    deliver" to the prompt for held messages" was not seen as a change here. When some
    check is on (one this setup did not pass), the code shows the two "always" rows as
    choices instead of the `ctrl+x a` line; what that check is (a logged-in session, a
    server flag) is not probed yet.
  - The two classes are `bypass` and `prompting`. The 2.1.288 binary counts a session as
    `bypass` when its mode is `bypassPermissions`, or when a second check passes that
    takes the mode and whether bypass mode is available
    (`e.mode==="bypassPermissions"||IW(e.mode,e.isBypassPermissionsModeAvailable)`);
    what that second check accepts was not read.
  - The binary only accepts the envelope when it matches its own pattern exactly
    (attributes in a fixed order, a newline right after `>` and right before `</`).
  - It is switched by the internal gate `tengu_harbor_kite_mode_emit`, default on
    (`T("tengu_harbor_kite_mode_emit",!0)` in the 2.1.288 binary); recheck on upgrade.
    Still on in 2.1.299, and the pattern there allows, in this order and each optional,
    `from`, `from-session`, `hop-chain`, `from-name`, `from-mode` (`bypass` or
    `prompting`) and `from-plugin`, then `\n`, the body, `\n</cross-session-message>`;
    the receiver's limits read `bucketCapacity:30, refillPerSecond:0.5,
    dedupWindowMs:30000, maxSelfHops:10, maxChainLength:28, maxTrackedSenders:256`, the
    same as 2.1.296 (`strings`, 2026-10-14). Still on in 2.1.309, with the same
    pattern, wrap text and limits (`strings`, 2026-10-23). The receiver's limits are the
    same in 2.1.323 (`strings`, 2026-11-13). In 2.1.328 the envelope pattern, `Held peer
    message`, "permission mode class doesn't match this session's", "Deliver this
    message to Claude" and the `ListAgents` and `SendMessage` tool names appear as often
    as in 2.1.327, and `-p`'s init event still lists both tools (`strings` and one `-p`
    run, 2026-11-19; no message was delivered live). New in 2.1.328: `/list-agents`
    shows its list to the person only, and `-p` writes `Held a message from … Claude
    has not seen it.` to stderr. In 2.1.332, darwin-arm64 and linux-arm64 (`strings`
    beside 2.1.331, 2026-11-25), the envelope pattern and its attribute order,
    `tengu_harbor_kite_mode_emit` defaulting on, the receiver's limits, the sender's
    `maxLocalRelays:1e5, maxDesktopForwards:1e5, countLocalHops:!1` with the
    `{20, 20, true}` fallback, `Held peer message`, "permission mode class doesn't match
    this session's", "Deliver this message to Claude" and the `ListAgents` and
    `SendMessage` names are unchanged. Live on darwin-arm64, a `bypass` line from Koloft's
    writer was delivered, its UserPromptSubmit `prompt` the whole envelope and its
    transcript record `origin: {kind:"peer", from:"unknown", verifiedPeerPid, fromMode,
    body}`, the same as on 2.1.331.
  - **The sender's side has a cap, raised in 2.1.323.** Its changelog: "Changed how
    many messages each of your sessions on the same machine can send the others without
    a prompt from you, from about 20 to 100,000". The 2.1.323 binary holds
    `maxLocalRelays:1e5, maxDesktopForwards:1e5, countLocalHops:false` behind the
    server flag `tengu_harbor_kite_limits`, falling back to `{maxDesktopForwards:20,
    maxLocalRelays:20, countLocalHops:true}` when the flag's value does not parse; past
    the cap a send answers `Not delivered: this session keeps answering other sessions …
    paused until your user's next prompt`. In 2.1.322 only a desktop-forward count
    (`forwardsSincePrompt`) was found (`strings`, 2026-11-13, not run).
  - A busy receiver with a mismatched mode, and a receiver not in bypass mode, were not
    tried.
  - **Since 2.1.333 a held message nobody answers leaves a notice when it is dropped.**
    2026-12-01, darwin-arm64, an interactive `--dangerously-skip-permissions` receiver in
    a python pty with `"dialogExpiry": "60s"`, a scratch `HOME`, a stand-in Messages API,
    Koloft's own `crossSessionLine` written to its `messagingSocketPath`, 1 run per build
    beside 2.1.332: a `bypass` line was delivered and answered on both; a `prompting` line
    was held and, unanswered, dropped after 60 s on both, and only 2.1.333 then wrote a
    `system`/`informational` record "A held message was dropped because nobody answered
    in time. To wait longer, change "Dialog expiry" in /config." (`dialogExpiry` takes
    `60s`, `5m`, `10m` or `never`; 5 minutes when unset, read with `strings`), so a held
    message has expired after 5 minutes by default on both builds. Whether the same
    setting also closes a permission or question dialog is not probed yet. The envelope
    pattern, `Held peer message`, the mode-mismatch and "Deliver this message to Claude"
    texts and the sender's and receiver's limits read the same as 2.1.332's (`strings`,
    darwin-arm64 and linux-arm64). The `-p` stderr line above that ends `Claude has not
    seen it.` (2.1.328 to 2.1.332) is no longer in 2.1.333's `strings`; its new wording
    was not run. 2.1.334's `strings` (darwin-arm64 and linux-arm64, 2026-12-02) hold the
    messaging limits, the held-message texts and the `tengu_harbor_kite_*` gate names as
    often as 2.1.333's, and the registry file still names its socket
    `messagingSocketPath` (read, not run).
- **A message reaches a receiver whose turn ended with background work still running.**
  2026-10-08, CC 2.1.294, interactive receivers in a pty with a scratch `HOME` and an
  OAuth token, `--dangerously-skip-permissions`, model haiku. One receiver's first turn
  started `sleep 90` with the Bash tool's `run_in_background: true` and ended; 5 s later a
  `bypass` envelope written to its socket was answered 1.3 s after the write. A control
  receiver with no background work answered in 1.0 s.
- **Messaging between sessions works with agent teams off.** 2026-10-11, CC 2.1.296, two
  interactive sessions in a pty, both started with `--settings '{"env":
  {"CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS": ""}}'` (§6), the receiver also with
  `-n <name>`: the sender's `ListAgents` listed the receiver ("interactive · idle"), its
  `SendMessage` was accepted, and the receiver's transcript held the text. The docs page
  on messaging other sessions says it is "on with nothing to enable"; in `claude -p` both
  tools were offered with teams on and off alike.
- **What a receiver does with messages on its socket** (2026-10-11, CC 2.1.296, the socket
  probe: interactive receivers in a pty with a scratch `HOME`, model haiku and opus, a
  `--settings` file with a SessionStart role, a logging `UserPromptSubmit` hook and the
  `Bash(koloft *)` allow rule; each message one `{"type":"user",…}` line on the
  receiver's `messagingSocketPath`, sent by one Python process):
  - **`"crossSessionInbound": "accept"` in the receiver's settings takes a message whose
    claimed mode does not match.** Three receivers, each sent a line asking it to run
    `koloft session list`: bypass receiver with `from-mode="prompting"`, `default`
    receiver with `bypass`, `auto` receiver with `bypass` — all three ran it (3 of 3). The
    same `default`/`bypass` pair without the setting held the message and ran nothing.
  - **A body identical to the one before it from the same sender is dropped, with no
    error to the sender.** Three sends of one body: the second, 2 s after the first, made
    no turn and the transcript got a `system` record "Dropped a peer message from unknown:
    identical to the previous message from this sender."; the third, 31 s after the
    first, was taken. Four sends differing only in a last line holding an id were each
    taken. The 2.1.296 binary has `dedupWindowMs:30000` and compares only with that
    sender's last body (read, not run).
  - **A sender may send 30 at once, then one more every 2 s; the rest are dropped** —
    read from the 2.1.296 binary, not run: `bucketCapacity:30, refillPerSecond:0.5`,
    drop reason `"rate-limited"` ("sender exceeded the peer message rate limit"), kept per
    sender by the receiver.
  - **A message fires `UserPromptSubmit`, idle or busy, and the hook's `prompt` holds
    the whole envelope**: `<cross-session-message from-mode="bypass">\n<body>\n</cross-session-message>`.
    Sent while a typed turn was running a slow command, it was folded into that turn as a
    `queued_command` attachment (`origin.kind: "peer"`), and its `UserPromptSubmit` input
    carried the same `prompt_id` as the typed prompt that started the turn.
  - **The input box is left alone.** With a half-typed line in an idle receiver's box, a
    message started its own turn; Enter pressed after that turn sent the half-typed line
    whole, as a prompt of its own. The same check while the receiver was busy was run but
    its result was not kept.
- **A SendMessage names its sender in the receiver's UserPromptSubmit, and a busy receiver
  takes it only at its next tool round.** 2026-11-14, CC 2.1.325 (linux-arm64), Docker
  `node:22-bookworm --network none`, two interactive `--dangerously-skip-permissions`
  sessions started `-n recv` and `-n send` in one `HOME`, a fake Messages API (an
  `apiKeyHelper` key) that had the sender call ToolSearch `select:SendMessage` (SendMessage
  is a deferred tool) and then SendMessage `{to:"recv"}`, and a hook logging every
  UserPromptSubmit and Stop input with a timestamp; 3 runs.
  - The receiver's `prompt` was `<cross-session-message from="uds:/tmp/cc-socks/<pid>.sock"
    from-name="send" from-mode="bypass">\n<body>\n</cross-session-message>`. The path is the
    `messagingSocketPath` of the sender's registry entry (§11), which also names its
    `sessionId`. A receiver's transcript on this Mac (CC 2.1.323, 2026-11-13) held the same
    envelope, with `origin: {kind:"peer", from:"uds:…", verifiedPeerPid, msg_id, name}`.
  - Idle receiver: its UserPromptSubmit fired 0.1 s before the sender's Stop (2 of 2), with
    a fake model that answered at once.
  - Receiver running a 15 s Bash call: the message waited for that call to end and joined
    the same turn (the same `prompt_id` as the typed prompt, no Stop of its own); its
    UserPromptSubmit fired 11 s after the sender's Stop. The tool's own text says messages
    "drain at the receiver's next tool round".
  - The sender's tool result names the target only as typed: `{"success":true,"message":
    "“probe” → recv (another Claude session on this machine; in that session's inbox, not
    yet read by its Claude …"}`. Its `to` may be a bare name, `name [ref]`, or a `from`
    attribute copied back (the tool's own text).
  - The sender's PostToolUse fires for it, a deferred tool, through a hook with
    `matcher: "SendMessage"` (2 of 2; ToolSearch did not fire that hook), before the
    sender's Stop, and carries `tool_name: "SendMessage"`, `tool_input: {to, summary,
    message}` and `tool_response: {success: true, message, display, msg_id}`. Run with
    and without the matcher, the same fields.
  - Not probed: what `tool_response` holds for a send to an in-process agent (a subagent,
    `main`, a teammate), and what a `[ref]` is made of.
- **A receiver closes its end of the connection once it has taken the line, a
  just-resumed one too — when nothing else holds it up.** 2026-11-14, CC 2.1.322 and
  2.1.325, an interactive `--dangerously-skip-permissions` receiver in a python pty, a
  scratch `CLAUDE_CONFIG_DIR`, a fake `apiKeyHelper` key and a local fake Messages API, no
  MCP servers and no hooks. One `bypass` line per connection, the writer's half closed
  right after the write (as `socket.end(line)` does), on a fresh session after 4 s and on
  the same session `--resume`d three times, written the moment its registry entry (§11)
  named the socket (~0.17 s after spawn), two runs per version: every write finished at
  once, the receiver closed its end 0.006–0.011 s after it on the fresh session and
  0.041–0.080 s after it on each resume (16 of 16), and the line was in the transcript
  0.17–0.26 s after the write (the file read every 0.05 s while the pty was drained; a
  pty left undrained held the transcript back for as long). **A receiver that is not
  reading still lets the whole line in, and takes it once it runs again:** the same
  resume with the claude process stopped (`SIGSTOP`) just before the write — the write
  finished at once, no close came in 4 s, then on `SIGCONT` the receiver closed its end
  0.006–0.088 s later and the line was in the transcript 0.19–0.22 s later, as exactly
  one `user` record (6 of 6, three per version). Inside Koloft, with its hooks and a real
  account (2026-11-10, CC 2.1.322, the hand-test sandbox, 2 of 3 runs), a just-resumed
  receiver did not close within 3 s, yet the line reached its transcript; what held that
  receiver up there was not looked into. So a line the socket took whole is counted as
  taken; one still waiting to be written when the wait ends is not.
- **Esc that interrupts a running turn fires no `Stop` hook.** 2026-10-11, CC 2.1.296,
  model haiku, temp HOME, a `Stop` hook that appends to a file: a typed turn running
  `ping -c 30 127.0.0.1` was interrupted with Esc 6 s in; the session went `idle` and the
  file stayed empty. (A standalone `sleep 30` is refused by CC itself — "Blocked:
  standalone sleep" — and ends the turn at once, with a `Stop`.) So a typed turn's
  `<tab>.typed` mark outlives an Esc until the next typed turn's `Stop`. Still so on
  2.1.335 (2026-12-03, Esc 6 times, Ctrl+C 3 times and a stopped permission dialog 4
  times, none fired `Stop`; a turn that ended by itself did); the `Interrupt` hook (§1)
  fires instead.
- **Only the last `--append-system-prompt-file` reaches the model.** 2026-10-11, CC
  2.1.296, `claude -p`, model haiku, two files each holding one made-up word: given two
  `--append-system-prompt-file` flags the model knew only the second file's word. Given
  one `--append-system-prompt-file` and one inline `--append-system-prompt`, it knew both
  words.
- **A shared prompt file plus a long inline appended prompt both reach the model whole,
  on the Mac and on a remote machine.** 2026-11-17, CC 2.1.326. The file was Koloft's own
  `koloft-prompt.md` (3,713 bytes, from `agentPluginFiles()`); the inline text was 7,232
  bytes holding newlines, tabs, `'`, `"`, backticks, `$HOME`, `$(whoami)`, `\`, `%s`,
  `!!`, Chinese and an emoji. Each run's one model request went to a local stand-in
  Messages API that saved the request body. On the Mac: the darwin-arm64 binary run
  interactively in a python pty with a scratch `HOME` and `CLAUDE_CONFIG_DIR`. Remote:
  the linux-arm64 binary in the e2e SSH lab image (Docker, Debian 12), started the way a
  remote tab starts — Koloft's own `claudeTabSpec` + `writeTabPackage` (rendered from
  this repo, with `--append-system-prompt <text>` added to its `claudeArgs` and the
  machine package's `agent-plugin/koloft-prompt.md` as the file) run as
  `ssh -tt <lab> 'sh "$HOME/.koloft/tabs/<tab>.sh" start 120 40'` from the Mac, so
  through Koloft's tab script, real sshd, tmux and the status relay; the tab and machine
  packages were copied in with `docker cp` rather than Koloft's tar push, and the
  settings file (a fake `apiKeyHelper` and `ANTHROPIC_BASE_URL`) and the first prompt
  were written by hand. Both times the request's last `system` block held the file's text and then the
  inline text, each as one exact substring (SHA-256 of the inline text matched), the
  inline text last in the block.
- **On a remote machine an inline appended prompt of about 20 KB reaches the model whole
  too.** 2026-11-20, CC 2.1.329 linux-arm64 in the e2e SSH lab image, the same way as the
  bullet above (Koloft's `claudeTabSpec` + `writeTabPackage` rendered from this repo, run
  as `ssh -tt <lab> 'sh "$HOME/.koloft/tabs/<tab>.sh" start 120 40'`, packages in with
  `docker cp`), the text handed as Koloft hands it, in the tab's `.owner.md` file that the
  tab script then read into `--append-system-prompt "$(cat …)"` (since 2026-11-25 it reads
  the file into a shell variable, removes it, and passes the same bytes). It was two blocks of 9,845
  and 9,844 bytes under their headings, each at the 10,000-byte limit as Koloft counts
  it, made of lines holding Chinese, `$HOME`, backticks, `{{x}}`, `'`, `"`, `%s`, `!!`,
  `$(id)`, curly quotes and an emoji (19,691 bytes). The request's last `system` block
  held it as one exact string at its very end, after the prompt file's text, 2 of 2 runs,
  each on a new tab.
- **On a remote machine an inline appended prompt reaches the model whole up to at least
  110 KB; at 140 KB the launch fails, past Linux's cap on one argument.** 2026-12-14,
  CC 2.1.346 linux-arm64 in the e2e SSH lab image, the same way as the bullet above
  (Koloft's `claudeTabProgram` + `writeTabPackage` and the machine package from
  `machinePackageFiles`, rendered from this repo, copied in with `docker cp`, run as
  `ssh -tt <lab> 'sh "$HOME/.koloft/tabs/<tab>.sh" start 120 40'`). The owner text was
  `everyWorkspacePart` and `workspaceInstructionsPart` each around a block of lines holding
  Chinese, `$HOME`, backticks, `{{x}}`, `'`, `"`, `%s`, `!!`, `$(id)`, `\`, curly quotes and
  an emoji. At 46,083 bytes (with the 5,791-byte `koloft-prompt.md`, 51,874 bytes of
  Koloft text) the request's last `system` block held it at its very end, after the prompt
  file's text, 3 of 3 runs, each on a new tab; at 110,083 bytes the same, 1 run. At
  140,083 bytes the tab script's `exec python3 "$M/status-relay.py" "$@"` failed with
  `exec: python3: Argument list too long` and the tab ended with exit code 126 before tmux
  kept a session, 1 run. The lab's `getconf PAGE_SIZE` is 4096, and Linux caps one
  argument at 32 pages counting its closing NUL, so at most 131,071 bytes of text (inferred
  from the page size, not bisected). The prompt file travels as a file and is not under
  that cap.
- **A `SessionStart` hook's `additionalContext` reaches the model whole up to 10,000
  UTF-16 code units; past that only a 2 KB preview does.** 2026-11-18, CC 2.1.327
  darwin-arm64, `claude -p hello --settings <file>` with a scratch `HOME`, an
  `ANTHROPIC_API_KEY` and `ANTHROPIC_BASE_URL` at a local stand-in Messages API that saved
  each request body; the hook `cat`-ed a JSON file whose `additionalContext` began and
  ended with marker words. At 1,000, 9,999 and 10,000 units the whole text was in the
  first user message, inside `<system-reminder>\nSessionStart hook additional context:
  …`; at 10,001 and 16,000 that place instead held a `<persisted-output>` note naming a
  file under the session's `tool-results/` and "Preview (first 2KB):" with the first
  1,986 characters, and the end marker never reached the model. Counted in JS string
  length: 10,000 Chinese characters (29,948 bytes) went whole and 10,002 did not; with
  an emoji filler (two units each) 10,000 units went whole and 10,002 did not. One run
  each.
- **An inline `--append-system-prompt` of 60 KB still reaches the model whole, last in the
  system prompt, beside the prompt file and a start hook's text.** Same day, binary and
  stand-in: one launch with a `SessionStart` hook giving a 4,318-character
  `additionalContext`, `--append-system-prompt-file` of 3,719 bytes, and an inline
  `--append-system-prompt` made of newlines, tabs, `'`, `"`, backticks, `$HOME`,
  `$(whoami)`, `\`, `%s`, `!!`, Chinese and an emoji, at 1,012, 12,034, 20,020 and 60,016
  units (up to 67,288 bytes). Each time the request had three `system` blocks; the last
  held the file's text and then the inline text as exact substrings, the inline text at
  its very end, and the hook's text sat whole in the first user message, not in `system`.
  `-p` only; the interactive TUI was checked with 7 KB (above). Koloft hands the
  butler's role through the hook and the owner's own instructions for it inline.
- **Since 2.1.348 lines typed during a `!` command or `/compact` go as one turn.**
  2026-12-16, CC 2.1.348 beside 2.1.347, darwin-arm64, the TUI in a python pty with
  `pyte`, a throwaway `HOME`, a stand-in Messages API whose compaction answer waited 8 s,
  one run each. Two lines typed 0.6 s apart while `!sleep 8` ran, and two while `/compact`
  ran: 2.1.347 ran each line as its own turn (`UserPromptSubmit`, `Stop`,
  `UserPromptSubmit`, `Stop`, two requests); 2.1.348 ran one turn (two `UserPromptSubmit`,
  one `Stop`, one request whose last user message held both lines). Each line is still
  its own `user` record with `origin.kind: "human"` and its own `promptId` on both. A
  bracketed paste with a note typed after it, sent while a turn ran, behaved the same on
  both builds (queued, its `UserPromptSubmit` at once, sent whole, §18). Koloft's hook
  script sets `.typed` on each prompt and clears it at `Stop` (`claudeHooks.ts`, read
  from the code, not run in a tab).
- **Since 2.1.352 a line typed after a `/clear` typed during a turn waits for the
  `/clear` and opens the new conversation.** 2026-12-18, darwin-arm64, beside 2.1.351, the
  TUI in a python pty, bypass mode, a throwaway `HOME`, a stand-in Messages API, a logging
  hook on 18 events, one run per case per build. While a turn ran, `/clear` was typed,
  then 1 s later `msg after clear`.
  - The turn running Bash `sleep 6; echo slept`: 2.1.351 took the line into that turn at
    once (a `queued_command` attachment; the next request ended "… Address the message
    above as you continue this turn."), ended the turn, then ran `/clear`; the new
    conversation never got the line and the screen showed none of it. 2.1.352 ended the
    turn without it (only a `queue-operation` record in the old file), ran `/clear`, then
    sent the line as the new conversation's first prompt, a plain `user` record with
    `origin.kind: "human"` and `promptSource: "queued"`, and its reply showed.
  - The turn waiting 6 s on the model's text: both builds sent the line in the new
    conversation, its request holding the `/clear` command records before it.
  - Hooks: on both builds the line fired `UserPromptSubmit` under the old id as soon as
    it was typed. 2.1.352 fires it again under the new id, after `SessionEnd` `clear` and
    `SessionStart` `clear`, before that turn's `Stop`; 2.1.351 fired none under the new
    id, so in the text case the new conversation's `Stop` came with no `UserPromptSubmit`
    before it.
  - Koloft types into a tab while its turn runs (`mightNotTakeAMessageWhileItsTurnRuns:
    false`) and sends its own slash commands only at idle (the `koloft session` help
    text), so the case is a person's `/clear` with a Koloft message typed right after: on
    2.1.352 that message reaches the new conversation. Its second `UserPromptSubmit`
    makes the hook script log a second `prompt` line, which only marks the tab busy again
    (`sessionEventFromHook`, `lifecycle.prompted`), and rewrite the owner's quoted words
    with the same text (`save_quote` writes with `>`); nothing is sent twice (read from
    the code, not run in Koloft). Not run: linux-arm64.

- **What waits in claude's queue is lost when claude stops, and only the transcript tells
  what it was.** 2026-12-23, CC 2.1.357, darwin-arm64, a throwaway `HOME`, a stand-in
  Messages API, a python pty, one run of each unless said. Three messages were written to
  the socket while claude waited for a yes, showed a question, ran a command or was
  thinking, then claude got SIGHUP or SIGKILL (8 runs), then `--resume`: the resumed
  model was sent none of the three.
  - Each message that arrives writes `{"type":"queue-operation","operation":"enqueue",
    "timestamp":…,"content":"<the whole envelope>"}` 0.10–0.13 s after the write, idle or
    busy, whole at 60,000 characters too. A SIGHUP right after the write still wrote it;
    a SIGKILL right after the write (under about 0.1 s) left no trace.
  - Read when idle: `enqueue`, `dequeue` with no `content`, then the `user` record
    (`origin.kind: "peer"`) that holds the envelope. Read in the middle of a turn:
    `remove` with `content` and `reason: "absorbed_mid_turn"`, and an `attachment`
    record of type `queued_command` whose `prompt` is the envelope. A claude killed while
    it thinks about a message it read has that record, and the resumed conversation holds it.
  - A line typed while claude is busy is written and lost the same way, `content` the
    bare words, `origin.kind: "human"` once read. Up at the input box takes every typed
    line back and writes `popAll` with its `content`; messages from sessions stay queued.
    Esc during a turn sends the first message queued at once.
  - The queue is read first in, first out, not always emptied when a turn ends: of 6,523
    Koloft messages read in the transcripts of one Mac's last 20 days (2026-12-23,
    counted, not run), none was read after one that arrived later, and at 515 turn ends one
    or more still waited and was read next. A prompt typed at an idle claude is a `user`
    record with `promptSource` `typed` (`suggestion_accepted` for an accepted suggestion,
    `queued` for a line that waited), so nothing waits when one is written.
  - `/clear` typed during a turn is an `enqueue` with `content` `/clear`. Messages from
    sessions are read before it, those queued behind it too; typed lines are read one a
    turn, in their place. What still waits when it runs goes on in the new conversation:
    the old file keeps those `enqueue`s and ends with a bare `dequeue` and the
    `turn_duration`, with no prompt after them.
  - A `--fork-session` file and a `/fork` copy hold none of the old queue records.
  - `/resume <id>` typed in a running claude hands over nothing either. Its registry entry
    (§11) then has the new `sessionId` and `sessionSince`, the time it moved, beside its
    own older `startedAt`. It also opens a conversation another live claude runs, with a
    line saying so, and both entries then carry that `sessionId`.
  - A held message writes no queue record, only a `system` / `informational` line with
    the start of its words, so one nobody answered cannot be told from one the owner
    refused.

  - A message sent with SendMessage is lost the same way (5 of 5 runs, HUP, TERM, KILL).
    Its `enqueue` holds the whole envelope: the sender's socket path, which ends with the
    sender's process, and its `from-name`, but no session id and no `msg_id`. A closing
    tag in its words is written `<\/cross-session-message>`.
  - **Claude tells the sender of a SendMessage when the receiver stops in the usual way.**
    Receiver ended with SIGHUP or SIGTERM, sender open (4 of 4): within about 0.1 s the
    sender got "[Cross-session delivery notice] Do not resend now: 2 of your messages …
    were dropped at that session's inbox (recipient: uds:…; msg_id: …) and NOT delivered.
    Treat them as unsent. … fold it into ONE later message". No notice came when the
    receiver got SIGKILL (2 of 2), nor when both got SIGHUP at once or the sender 0.5 s
    earlier (one run each), and none once both were resumed. So handing such a message
    over again after a usual stop would have the work done twice, and the receiver's
    transcript does not say whether the sender was told.
  - **`hop-chain` is on a SendMessage only while it waits.** 2026-12-24, CC 2.1.358,
    darwin-arm64, a throwaway `HOME`, a stand-in Messages API. A message sent in a turn
    that another session's message started (an answer) had `hop-chain="…"` after `from` in
    its `enqueue` (2 of 2); once read, the `user` record held the same envelope without it
    (1 of 1). A message sent in a turn the owner started had none in either. So the two
    records of one message are the same text only with `hop-chain` taken out.
  - **The sender's hooks know the socket its messages name.** Same day and version, also
    linux-arm64 in a container: in the sender's PostToolUse hook for SendMessage,
    `CLAUDE_CODE_MESSAGING_SOCKET` was the path in the message's `from="uds:…"`, a
    helper's (Agent tool) message too, where the words come inside
    `<\agent-message from="…">`. The hook ran within 2 s of the `enqueue`. A resumed
    claude has a new path, as it holds the process id.

  Koloft dependents: `src/agents/claude/main/unreadMessages.ts`, which reads what was not
  read and writes Koloft's own to the resumed claude's socket;
  `src/agents/claude/main/neverReadMessages.ts`, which finds who sent the others and tells
  them; the `sent` line of `src/agents/claude/main/claudeHooks.ts`.

## §14 The PermissionRequest hook: answering a dialog from outside

How established: 2026-10-03, CC 2.1.288, interactive claude in a pty with a scratch
`HOME`, model haiku, a `--settings` file whose `PermissionRequest` entry (matcher `"*"`)
ran a logging script, next to logging `PreToolUse` and `PostToolUse` hooks. Each line
below was one run.

- **Several asks waiting at once: the box shows one, 7501 names it, and the hooks do not
  say which.** Measured 2026-12-25, 2.1.358 and 2.1.293, darwin-arm64, a python pty that
  answers the 7501 query, a stand-in Messages API, a throwaway `HOME`, logging hooks; one
  run per line unless it says more.
  - Two background helpers each asking for a `Bash` command, two `Read`s or two `cat`s
    outside the folder in one reply: both hooks fire within 1–100 ms, in an order that
    changes from run to run; only a helper's carries `agent_id`; the box says "1 of 2".
    `1` runs the ask in the box; within 5 ms 7501 says `blocked` for the next one and no
    new hook fires. A main read's frame comes about 36 ms before its hook, a helper's
    about 50 ms after. Two main `Bash` calls, two `Write`s, or a `Read` and a `Bash` ask
    one after another.
  - A question or plan of the main agent's with a helper's ask waiting: the first box
    stays, then the next comes. Esc or Shift+Tab on the plan box also goes straight to the
    helper's ask. Esc on a helper's ask or on a question refuses only that one; on one of
    two main reads 7501 goes `idle` and both are gone.
  - `2` (allow always) on one of two reads: the second box flashes for 15 ms and answers
    itself. On a helper's ask: the other helper's box stays.
  - A helper that ends fires `UserPromptSubmit` and `Stop` while the other's box waits. A
    helper's `agent_id` is its `id` in the Stop's `background_tasks`, on both versions, and
    the helper that ended is no longer in it.
  - Two helpers asking for the very same command: one `blocked` frame for both boxes.
  - Hooks held open: a helper's ask draws no box and sends no frame while its hook is held;
    a main ask draws its box held or not. A held helper's hook let go with no answer gets
    its box and frame about 4 ms later. An answer given by a held hook reaches exactly that
    ask (5 of 5) and leaves the box on screen as it is.
  - A key pressed in the first 150 ms of the next box is dropped, one after 200 ms or more is
    taken (2.1.358, two helpers and two reads, five delays each).
  - 2.1.293: the same hooks and boxes, no 7501 frame; a `Notification` 6 s after the first box
    drew, none for the box after it.
- **What a permission box draws (2.1.293 and 2.1.358, 2026-12-25, 70 to 100 columns).** Under
  a `─` line and the title, between two lines of `╌`: for `Bash` the whole command, each
  line behind `│`, wrapped but never cut (1,200 lines, tabs, emoji and a `│` in it came
  back equal once spaces were taken out); for `Read` `Read(<path>)`, or
  `Read(<path> · lines 2-6)` for a part; for an MCP tool its arguments as
  `key: value`, a long text on lines of its own behind `│`, with no `╌` lines at all when
  it has none. A box taller than the window shows its end, and `↑ N more lines` below the
  choices. A helper's box is drawn the same.
  Added 2026-12-26, the same versions and set-up: a file box is titled `Create file`,
  `Overwrite file` or `Edit file` (`· from the … agent` for a helper's), has the path under
  it as seen from the session's folder (`../outside/x`; a very long one is cut,
  `[+649 chars] …`), and asks `Do you want to create|overwrite|make this edit to <bare
  name>?`: two edits of one file draw the same words. A tall one loses its title and path
  and keeps the question. `Edit notebook` draws the whole path. `Fetch` draws `url:` and
  `prompt:` between the `╌` lines, `Web Search("…")` and `Use skill "…"?` name theirs. A
  question has no `╌`: `Ask · <header>` (2.1.358) or `☐ <header>` (2.1.293), the question's
  own text, the choices, and a line with `to navigate`. A plan box is `Ready to code?` …
  `Would you like to proceed?`.
- **A tool's saved call may write a file's path from the folder; the hook always has the
  whole one.** 2.1.293, 2026-12-26: `Edit` with `file_path: "sub/a.txt"` is saved so in the
  transcript, and `PermissionRequest` says `/…/sub/a.txt`.
- **Over SSH the next box is up before its hook line is here.** 2026-12-26, two files to
  write in one reply, in the ssh lab: the second box draws, and its line reaches this Mac
  with the next copy of the hook folder. The 7501 frame comes at once, but only from
  2.1.295 on and on a machine that has Python 3. On 2.1.293, and on 2.1.358 with no Python 3
  there, the screen is all that tells the two boxes apart in between.
- **What the words of a `blocked` frame say (2.1.358, 2026-12-25, the same set-up).**
  `approve Bash: <the command>`, each run of white space, line breaks too, made one space;
  a 749-character command came whole, an 800-character one gave only `permission prompt`.
  `sed -i` is a `Bash` like any other here. A question or its labels that long give
  `input needed`. `approve Read|Write: <path>`, `approve Update: <path>` for `Edit`, `approve Fetch: <url>`,
  `approve Web Search`, `approve Skill`, `approve plan`, `approve shop - buy_it (MCP)` for
  `mcp__shop__buy_it` (the server's name as written in the config, such as `my shop.ai`
  for `mcp__my_shop_ai__…`, and the tool's `annotations.title` in place of its name when it
  has one), `answer: <first question> (<labels joined by " · ">)`.
  `NotebookEdit` says only `approve Edit Notebook`. The cut is by characters: 600 Chinese
  ones came whole.
  `Edit` that makes a new file says `approve Create: <path>`, `Write` over a file that
  exists still `approve Write: <path>`. The path is the whole one, as in the hook's
  `tool_input`, also when the model wrote `there.txt`, `../x` or `~/x`.
- **It fires the moment claude draws a dialog that waits on the person.** Its input has
  `session_id`, `transcript_path`, `cwd`, `permission_mode`, `prompt_id`,
  `hook_event_name: "PermissionRequest"`, `tool_name` and `tool_input` — and no
  `tool_use_id` (`PreToolUse` and `PostToolUse` carry one).
- **Two web fetches of one reply ask at the same time, and the hook that fires last does not
  name the dialog on the screen; commands and file writes ask one at a time.** 2026-12-25,
  CC 2.1.358, macOS, a scratch `HOME`, a stand-in Messages API, `--permission-mode default`,
  a python pty that answers the 7501 query, logging hooks. Two `WebFetch` calls (5 runs):
  both `PermissionRequest` hooks within 0–26 ms, one dialog after the other, the first one
  the last hook's in 2 runs and the other's in 3; after `1`, 7501 went straight to `blocked`
  for the other fetch and no new hook fired. Two `Bash` calls (1 run), or a `Bash` and a
  `Write` (1 run): the second `PreToolUse` and `PermissionRequest` came only after the first
  had run.
- **With `--permission-mode bypassPermissions`, `AskUserQuestion` and `ExitPlanMode` still
  fire it; `Bash` does not** (it ran with no dialog).
- **An `AskUserQuestion` is answered by the hook's output, with no key press:**
  `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":
  "allow","updatedInput":{…tool_input,"answers":{"<question>":"<label>"}}}}}`.
  `PostToolUse` then showed those `answers` in `tool_response`.
- **An `ExitPlanMode` needs `updatedInput`:** a bare `{"behavior":"allow"}` was ignored
  with no error and the dialog stayed; `allow` with `updatedInput` set to the
  `tool_input` unchanged approved the plan, and claude went back to the mode it had
  before plan mode.
- **`{"behavior":"deny","message":"<text>"}`** hands claude the text; it carries on and
  `Stop` fires at the end of the turn.
- **What a question and its answer look like in the transcript.** 2026-12-21, read from
  this Mac's own transcripts (CC 2.1.322 to 2.1.353, 444 answers) and, for the
  hook's deny, from one run each on 2.1.354 (a python pty, scratch `HOME`, a stand-in
  Messages API, a `PermissionRequest` hook). The call is a `tool_use` named
  `AskUserQuestion` with `input.questions`. Answered, the `tool_result`'s record has
  `toolUseResult: {questions, answers: {"<question>": "<label or typed words>"},
  annotations?}`. Declined with Esc, or denied by a hook with `interrupt: true` and no
  message, it is an `is_error` result "The user doesn't want to proceed with this tool
  use…". Denied by a hook with a message, it is an `is_error` result whose `content` is
  that message word for word, with `toolUseResult: "Error: <message>"` and
  `permissionDecision: {decision: "reject", source: "hook", reasonCode:
  "hook:PermissionRequest"}`. Denied by a `PreToolUse` hook (one run, the same day and
  build), `content` is `PreToolUse:AskUserQuestion hook error: <reason>` and `reasonCode`
  is `"hook:PreToolUse"`. `annotations` was empty in every record read; that it holds
  `{"<question>": {notes, preview}}` is from the tool's own schema, not seen.
- **A hook may wait for the answer.** One that answered after 120 s with
  `"timeout": 900` took effect. At its `timeout` (20 s in one run) claude ends the hook
  with SIGTERM and the dialog stays on screen; nothing is denied.
- **After a hook's timeout the dialog still takes its keys.** 2026-10-22, CC 2.1.309, a
  python pty, scratch `CLAUDE_CONFIG_DIR`, haiku, `--dangerously-skip-permissions`, a
  `PermissionRequest` hook with `"timeout": 5` that logged its start, SIGTERM and exit
  and then waited; 1 run. An `AskUserQuestion` (Red / Green): the hook started 2.0 s after the
  prompt, got SIGTERM at +7.0 s and exited 20 ms later; 10 s on, the dialog was unchanged on
  screen. `3` ("Type something."), then `Purple with green stripes` in a second write,
  then CR 1 s later answered it: `PostToolUse` held `answers: {"Which colour do you
  prefer?": "Purple with green stripes"}` and the model repeated it.
- **A hook that gives up by itself, with no output, while its dialog is on screen
  leaves the dialog to the person too.** 2026-10-22, CC 2.1.309, the same setup with
  `"timeout": 30` and a hook that waited 5 s by bash's `SECONDS`, then exited 0 printing
  nothing; 1 run. It got no SIGTERM; 10 s after it exited the dialog was unchanged, and
  `3`, the text, then CR 1 s later answered it the same way (`PostToolUse` held the
  typed answer). A `Bash` dialog did the same (`--permission-mode default`, 1 run): after
  the hook gave up, the dialog (`1. Yes` … `4. No`) stayed, the command did not run, and
  `1` 10 s later ran it. Unlike ending at the `timeout`, this never looks like the
  SIGTERM that "No" or Esc at the Mac sends (below).
- **When the person answers in the terminal first:** "No" or Esc ends the hook with
  SIGTERM at once (its `EXIT` trap ran); "Yes" does not signal it, and it lived on until
  claude exited. What it prints after that is ignored. Re-run 2026-10-04, CC 2.1.289
  (scratch `HOME`, haiku, `--permission-mode default`, a hook that logged its start and
  any SIGTERM and then waited): `1` on a `Bash` dialog ran the command, and 15 s later the
  hook was still alive with no SIGTERM logged.
- **A late `allow` from the hook after a terminal answer did not run the tool again on
  2.1.335 or 2.1.336, with a 6 MB transcript.** 2026-12-04, darwin-arm64, python pty,
  scratch `HOME`, stand-in API, `--permission-mode default`, a resumed session whose
  transcript was padded to 6.17 MB with `file-history-snapshot` records, a
  `PermissionRequest` hook that waited; `1` typed at a Bash dialog, then the hook
  released with `allow` and `updatedInput` 1 s later (command still running) or after
  Stop: the command ran once (one marker line, one `tool_use`, one `tool_result`) in all
  four runs, and once with a 155 KB transcript on 2.1.335. So this path is not the one
  2.1.336's changelog fixed ("a finished tool call running again when its permission
  answer was repeated in a session whose transcript is over 5 MB"); where that fix sits
  was not found in `strings` (inferred, not checked: the `control_response` channel).
- **A hook still waiting when the session ends can make claude skip every SessionEnd
  hook.** 2026-10-06, CC 2.1.291, a pty, haiku, `--dangerously-skip-permissions`,
  Koloft's hook settings with the `.answerable` marker present: an `AskUserQuestion`
  answered `1` in the terminal (Koloft's `ask` hook kept waiting), one more turn, 60 s
  idle, then `/exit` — claude exited with code 0 after 0.5 s and no SessionEnd hook ran
  (neither Koloft's nor a second logging one), 2 runs out of 2. The same run with the
  waiting hook ended by SIGTERM just before `/exit` fired SessionEnd
  `prompt_input_exit`. `/exit` 3 s after the answer, with no turn between, fired it
  too (1 run). Seen live in Koloft three times the same night: the first `/exit` of a
  session that had answered a question in the terminal left its row cold. **On 2.1.300
  the SessionEnd hook ran**: the same shape (a `PermissionRequest` hook that printed
  nothing and waited, `2` typed in the terminal, one more turn, 5 s idle, `/exit`) ended
  the waiting hook with SIGTERM and fired SessionEnd `prompt_input_exit` 0.1 s later,
  exit code 0 about 2 s after Enter (2026-10-15, python pty, scratch `HOME`, haiku, 1
  run; the 2.1.300 changelog: "Fixed SessionEnd hooks sometimes not running when you
  exit while a background command is still running").
- **A hook's `updatedInput` is checked against the tool's own input schema since
  2.1.300** (changelog: "unknown keys are dropped, and input the tool rejects denies the
  call"). 2026-10-15, python pty, scratch `HOME`, haiku, `--dangerously-skip-permissions`,
  a `PermissionRequest` hook answering an `AskUserQuestion` ("Pick a colour", Red /
  Green), one run each: Koloft's shape (`{…tool_input, answers: {"<question>":
  "Green"}}`) was taken as before — `PostToolUse` showed `answers` in `tool_input` and
  `tool_response`, the model replied "you picked Green"; the same with an extra
  `bogusKey: "x"` — taken, and the key gone from `PostToolUse`'s `tool_input`; with
  `answers` set to a string the call was denied, the model saw "PermissionRequest hook
  for AskUserQuestion returned updatedInput that failed schema validation: … The
  parameter `answers` type is expected as `record` but provided as `string`. The tool
  input from the model was valid; the hook's rewrite of it was not." (`Denied by
  PermissionRequest hook`), asked once more, was denied again and gave up. So
  `src/agents/claude/main/claudeAsks.ts`'s answer survives, and a malformed one no longer slips through.
- **The transcript's `tool_use` input and the hook's `tool_input` hold the same values
  in a different key order.** One `AskUserQuestion`, 2026-10-06, CC 2.1.291: the hook
  had `question, header, options, multiSelect`, the transcript `question, header,
  multiSelect, options`.
- **A hook that exits at once with no output** leaves the dialog to the person, as if
  there were no hook. Run 2026-10-04, CC 2.1.289, through Koloft (the
  `discord-real-smoke` case "with Discord off"): Koloft's hook script left before reading
  its input, the `AskUserQuestion` dialog drew as usual, `2` picked the second option (the
  `tool_result` held it), and the turn ended.
- **With no permission flag and no setting, a fresh `HOME` starts in `auto` mode**
  (2026-10-04, CC 2.1.289, interactive: the transcript's `permission-mode` record said
  `"auto"`), and in it a `Bash` `touch` ran with no dialog. `permissions.defaultMode:
  "default"` in `~/.claude/settings.json` brought the dialog back. **For `claude -p` the
  start mode hangs on the cached server flag `tengu_moss_anchor`, and only a config dir
  with no cache yet differs between 2.1.301 and 2.1.302** (2026-10-17, seven `-p` runs,
  haiku, `--max-turns 3`, a scratch `CLAUDE_CONFIG_DIR` holding only a `.claude.json` with
  onboarding done and the folder trusted, no `settings.json`, the OAuth token in the env,
  asked to run `touch … && echo …` with Bash): a never-used dir got `auto` on 2.1.301 (the
  `touch` ran) and `default` on 2.1.302 (denied, `permission_denials` holds the Bash call);
  the same dir used a second time, its cache now holding `tengu_moss_anchor: false`, got
  `default` on both — the flag is read from the cache, not fetched for the launch, so an
  install that has run before sees no change on upgrade. With `DISABLE_TELEMETRY=1` and
  `CLAUDE_CODE_ENABLE_TELEMETRY=0` a fresh dir got `default` on 2.1.302 and wrote no flag
  cache; `--permission-mode auto` still gives `auto`. This is the 2.1.302 changelog's
  "`claude -p` … with no permission mode … start in `default` mode on third-party
  providers, with telemetry off or on a fresh install" (third-party provider not run): in
  the strings the parser's fallback for a missing cache went from `k("tengu_moss_anchor",
  !0)` to `k("tengu_moss_anchor", !1)`. A `-p` run writes no `permission-mode` record on
  either build; its mode is the first `user` record's `"permissionMode"` and the
  `stream-json` init line. Koloft runs `claude -p` twice and its shim adds no permission
  flag to a `-p`: the Assist (`src/main/assist.ts`) passes `--tools ''`, so there is no
  tool to deny; the remote install's warm-up `claude -p ok --max-turns 1`
  (`src/main/remote/launch.ts`) asks for no tool, and the SSH lab runs that very warm-up
  on a fresh linux-arm64 2.1.302 before E-SSH-10/11/12/15/17/C2, all green (2026-10-17),
  and on 2.1.303 (2026-10-19) and 2.1.304 (2026-10-20; on both the `tengu_moss_anchor`
  fallback and the code around it are the same in `strings`), and on linux-arm64 2.1.306
  before E-SSH-10/11/12/15/17, all green (2026-10-21), and on linux-arm64 2.1.308 before
  E-SSH-10/11/12/15/17/C2, all green, the fallback the same in `strings` (2026-10-22),
  and on linux-arm64 2.1.309 the same again (2026-10-23; the new `tengu_mossy_anchor`
  is a different gate, about files in the uploads folder), and on linux-arm64 2.1.310 before E-SSH-10/11/12/15/17/C2, all
  green (2026-10-25), and on linux-arm64 2.1.311 the same (2026-10-27), and on
  linux-arm64 2.1.312 the same (2026-10-28), and on linux-arm64 2.1.314 the same
  (2026-10-30), and on linux-arm64 2.1.319 before E-SSH-10/11/12/15/17/C2, all green
  (2026-11-07; `tengu_mossy_anchor` is gone again from 2.1.319, and the
  `tengu_moss_anchor` fallback is still `k("tengu_moss_anchor",!1)` in `strings`). A
  user's own `claude -p` in a Koloft terminal is the measured case.
- **The `Notification` hook (`permission_prompt`) comes about 6 s after
  `PermissionRequest`** for the same dialog (7.7→13.8 s, 6.4→12.4 s, 7.0→13.0 s in three
  runs), also for a plan in `bypassPermissions`.
- **A `PermissionRequest` hook that holds the ask does not hide it: the session reads as
  waiting on the person the whole time.** 2026-11-26, CC 2.1.332, python `pty.fork`, a
  scratch `HOME` and `CLAUDE_CONFIG_DIR`, `apiKeyHelper` with a fake key, a local fake
  Messages API answering one `AskUserQuestion`, a `PermissionRequest` hook (matcher `"*"`)
  that slept 20 s and printed nothing, a logging `Notification` hook; 1 run. OSC 7501 went
  `working` → `blocked:kind=question` at +6.64 s, the hook started at +6.72 s and ended at
  +26.72 s, and `{"message":"Claude needs your permission","notification_type":"permission_prompt"}`
  came at +12.72 s, while the hook still waited. So a held ask turns the row to
  `approval` as an unheld one does.
- **Plan mode in a session that has bypass permissions prints a notice, not a dialog.**
  2.1.299 adds the line "Session was started with bypass permissions, so plan mode won't
  ask before most edits or commands. Start a new session without bypass permissions for
  prompts in plan mode.", appended to the conversation 800 ms after plan mode starts,
  once per process, not written to the transcript, with no options and nothing to press
  (read from the 2.1.299 binary, `strings`, 2026-10-14; not run). So a run nobody watches
  does not stall on it.
- **An open `AskUserQuestion` sends one `permission_prompt` Notification and nothing
  after it while it stays open.** 2026-10-11, CC 2.1.296, an interactive claude in a pty
  (python `pty.fork`), haiku, `--dangerously-skip-permissions`, a `--settings` file with
  logging hooks on `PermissionRequest` (printing nothing), `Notification` (matcher
  `permission_prompt|worker_permission_prompt|idle_prompt|elicitation_dialog|elicitation_url_dialog`),
  `UserPromptSubmit` and `Stop`; 1 run. `PermissionRequest` at +1 s, then
  `{"message":"Claude needs your permission","notification_type":"permission_prompt"}` at
  +6 s; the dialog was then left open 330 s and no other Notification came (no
  `idle_prompt`). So a session showing a question stays `approval` for Koloft until it is
  answered.
- **The same holds on 2.1.310, through Koloft, in a scheduled job set to "Close it".**
  2026-10-24, the hand-test sandbox (`npm run handtest`, a real local Claude tab, Sonnet,
  effort low), a job whose task asked one `AskUserQuestion` (Red / Green), started with
  Run now: Koloft's status log got `prompt`, then `ask` (the `PermissionRequest`), then
  `notify` "Claude needs your permission" and nothing else; the row showed `st-approval`
  and the tab, row and worktree stayed for the 300 s the question was left open. `2` typed
  into the tab picked Green; 1.4 s later the toast said the job "finished and closed" and
  the row and the worktree were gone. 1 run.
- **A peer message sent while an `AskUserQuestion` is open waits for the answer.** Same
  run: a `bypass` envelope (§13) written to the session's socket 90 s into the dialog
  drew no reply for the next 240 s; the moment `1` answered the dialog, a
  `UserPromptSubmit` fired and the reply to the message appeared on screen.
- **A lone Esc on that question lets the waiting peer message in at once.** 2026-12-10, CC
  2.1.341, darwin-arm64, python pty, scratch `HOME`, a stand-in Messages API whose first
  answer was an `AskUserQuestion`, `--dangerously-skip-permissions`: a `bypass` envelope
  (§13) written to the socket 1.5 s into the dialog showed "Message from @peer: …" above
  it and no turn; 4 s later a lone Esc showed "Declined to answer Claude's questions", and
  the very next request held, in one `user` message, the `is_error` tool_result ("… STOP
  what you are doing and wait for the user …"), `[Request interrupted by user for tool
  use]` and then the peer message's text; the stand-in's reply to it showed and the turn
  ended. With the receiver in `default` mode the same envelope was held instead ("Held peer
  message … permission mode class doesn't match", §13). The same run with a
  `PermissionRequest` hook that held the question 6 s and then answered `deny` with a
  `message` and `interrupt: true`, the envelope written 3 s in: the screen showed the
  question, "Message from @peer: …", then "Declined to answer Claude's questions", and the
  next request was the same three parts as after Esc — the generic rejection text, not
  the hook's `message`. 1 run each.
- **Esc on a command approval lets the waiting peer message in at once, and words sent
  after it are read once, behind it.** 2026-12-29, CC 2.1.358, darwin-arm64, a node
  pty, a throwaway `HOME` and `CLAUDE_CONFIG_DIR`, a stand-in Messages API whose first
  answer was a `Bash` `touch`, `--permission-mode default`. A `prompting` envelope (§13)
  was written to the socket about 1 s into the box, Esc pressed 1.5 s later.
  - 16 of 16 runs: 7501 said `working` 0.06 s after the Esc, never `idle`, and the next
    request held the rejection, `[Request interrupted by user for tool use]` and the waiting
    message, in one `user` message. The refused command never ran. The transcript held the
    message's `enqueue` as it arrived and a `dequeue` with no `content` after the Esc, no
    `remove`. With nothing waiting 7501 said `idle`.
  - A second message, "no, use pnpm", written 1 s after the Esc, was read once and after the
    first in 6 of 6. With the first in a `Bash` `sleep 8` (3 runs) it joined that turn when
    the command ended: a `remove` with `reason: "absorbed_mid_turn"`, one `queued_command`
    attachment. With the first waiting 8 s on the model (3 runs) it was a turn of its own
    after that one, with a second `dequeue`.
  - The same second message written 2 to 3 ms after the Esc (4 of 4) went in one request
    with the first, behind it.
  - Not run: linux-arm64, an older version, a plan box, a typed line that waits.

  Koloft dependents: `aMessageKoloftCannotSeeMayRunAfterANo` in
  `src/agents/claude/agent.ts`, read by `sayOnceTheTurnIsOver` in
  `src/plugins/sessions/main/sessionAsks.ts`: a tab still at work 15 s after a no gets the
  owner's words in Claude's own queue.
- **Koloft's own hook script and answer builder, run by a real claude** (2026-10-03, CC
  2.1.288, scratch `HOME`, haiku, the `PermissionRequest` entry exactly as
  `hookSettings()` writes it, the answer file written by `hookAnswer()`): with
  `--dangerously-skip-permissions`, an `AskUserQuestion` answered `2` showed "→ Green" and
  "Allowed by PermissionRequest hook"; with `--permission-mode default`, a `Bash` dialog
  answered `yes` (`allow` with `updatedInput` set to the `tool_input` unchanged) ran the
  command. Both hooks removed their files on the way out. Rechecked 2026-11-13 on
  2.1.323 beside 2.1.322 (darwin-arm64, python pty, scratch `HOME`, a stand-in Messages
  API, `--permission-mode default`, a hook answering in the same two shapes): the
  `AskUserQuestion` answer (`{...tool_input, answers}`) reached `PostToolUse` as
  `answers: {"Pick a colour?": "Green"}` with "→ Green" on screen, and the `Bash` `touch`
  answered `allow` with `updatedInput` unchanged made its file with "Allowed by
  PermissionRequest hook"; each call fired `PermissionRequest` once on both builds, so
  2.1.323's "a permission check that fails on input a `PermissionRequest` hook rewrote now
  asks again" did not show for an unchanged input. A check that fails was not made to
  happen. On 2.1.325 (2026-11-14, python pty, scratch `HOME`, a stand-in API,
  `--permission-mode default`) a hook answering `allow` with `updatedInput` set to the
  `tool_input` unchanged, 4 s after `PermissionRequest`, ran a Bash call that 2.1.325
  newly asks for (`for i in 1 2; do koloft …; done`, §13); the `AskUserQuestion` shape
  was not rerun. On 2.1.327 (2026-11-18, beside 2.1.325, `-p`, a stand-in API, every hook
  printing the shape Koloft prints): the SessionStart and UserPromptSubmit
  `additionalContext` reached the first request, PostToolUse's reached the later ones
  as a `role: "system"` message, the Stop hook's `{"decision": "block", "reason": …}`
  sent one more request so the turn went on, and a `PermissionRequest` `allow` with
  `updatedInput` equal to the call's own `tool_input` let `gh pr list`, otherwise
  refused, run — the same on both builds, with the same stdin keys for every event. The
  2.1.326 changelog's "`"decision": "block"` … hold in more cases" and "`updatedInput` is
  kept when more than one hook answers" changed none of these. The `deny` and `answers`
  shapes were not rerun. On 2.1.331 (2026-11-24, beside 2.1.330, python pty, scratch
  `HOME`, a stand-in API, `--permission-mode default`, a Bash `touch` outside the working
  folder): `allow` with `updatedInput` unchanged ran it (2 of 2 on each build), and `deny`
  with a `message` handed claude that text as the `tool_result` and the turn ended (2 of
  2, 2.1.331 only); the hook's stdin keys are `cwd, effort, hook_event_name,
  permission_mode, permission_suggestions, prompt_id, session_id, tool_input, tool_name,
  transcript_path` on both. The 2.1.331 changelog's `Skill(name:*)` rule saving and
  `PermissionDenied`'s `retry` touch nothing Koloft sends: its answer carries no
  `updatedPermissions` and it has no `PermissionDenied` hook.
- **The keys that answer a dialog in the terminal** (2026-10-03, CC 2.1.288, a pty, scratch
  `HOME`, haiku, `--dangerously-skip-permissions`, a `PermissionRequest` hook that printed
  nothing):
  - an `AskUserQuestion` with one question lists its options as `1.`…`N.`, then
    `N+1. Type something.` and `N+2. Chat about this`. A digit picks that option and sends
    it at once. `N+1`, then the text in a second write, then CR in a third write 1 s later
    sent the text as the answer.
  - a plan (`ExitPlanMode`) offers `1. Yes, and switch to BYPASS PERMISSIONS …` (in a
    session that was in bypass before plan mode; `1. Yes, auto-accept edits` in one that
    was not), `2. Yes, manually approve edits`, `3. Tell Claude what to change`. `1`
    approved it and the session went back to bypass; Esc rejected it ("User rejected
    Claude's plan"), the turn ended and the session stayed in plan mode.
  - a `Bash` dialog (`--permission-mode default`) offers `1. Yes`, `2. Yes, and always
    allow …`, `3. No`; `1` ran it, `3` and Esc refused it (2026-10-02 round, same version).
- **Refusing a permission dialog with your own words.** 2026-12-04, CC 2.1.336 (the native
  binary), a python pty 120×40 drawn through `pyte`, scratch `HOME` and `CLAUDE_CONFIG_DIR`,
  `--permission-mode default`, no hook, a local fake Messages API that asked for one `Bash`
  `touch x.txt` or one `Write` of a new file and logged every request; keys 0.3 s apart, text
  in one write and CR 0.5 s later; one run per line.
  - The `Bash` dialog lists `1. Yes`, `2. Yes, and always allow access to <dir> from this
    project`, `3. Yes, and switch to auto mode …`, `4. No`; the `Write` dialog `1. Yes`,
    `2. Yes, and switch to accept edits … (shift+tab)`, `3. No`. Both end in `Esc to cancel ·
    Tab to amend`. The No row is the last one, so its digit differs by dialog; `4` on the
    Bash dialog declined it like Esc.
  - Esc: OSC 7501 `state=idle` 63–71 ms later (4 runs), the input box empty and ready, the
    tool line `Interrupted · What should Claude do instead?` (Bash) or `Rejected write to
    newfile.txt` (Write). Text typed 0.3 s or 2 s later, then CR, sent a request 13 ms after
    the CR whose last user message held the `tool_result` (`is_error: true`, "The user
    doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a
    file edit, the new_string was NOT written to the file). STOP what you are doing and wait
    for the user to tell you how to proceed."), then a text `[Request interrupted by user for
    tool use]`, then the typed words as a text block; a title request went out too.
  - Tab on the No row (Up once wraps there from row 1) turns it into `No, and tell Claude
    what to do differently`; typed text shows in the row (`❯ 4. No, use pnpm instead`) and
    CR sends it at once, with no `idle` frame: `working` 14 ms later, the turn goes on, and
    the model gets one `tool_result` (`is_error: true`) ending "To tell you how to proceed,
    the user said:\nuse pnpm instead" and no interrupt record. Digits and Chinese in that
    field stay text. Tab then an empty CR declines like Esc. Tab on row 1 gives `Yes, and
    tell Claude what to do next`.
  - Text typed into the open dialog: letters (`y`, `n`, "use pnpm") do nothing and are not
    shown, but the CR after them picks the highlighted row — `1. Yes` — and the command ran
    (1 run). So words go in only after the dialog is gone, or inside the Tab field.
  - The same Esc and words inside tmux. 2026-12-04, CC 2.1.337 (linux-arm64, from the npm
    package) in the e2e SSH lab image, Docker `--network none`, a non-root user, claude as
    the command of a tmux 3.3a session started with Koloft's tmux.conf (`escape-time 0`),
    keys written as bytes to the pty of the attached tmux client, the same fake Messages API
    and `Bash` `touch x.txt`; 2 runs. A lone `\x1b` closed the dialog and the transcript held
    `[Request interrupted by user for tool use]` 215–216 ms later, with no model request.
    "use pnpm instead" written right after that line (1 run) or 2 s later (1 run), CR 0.3 s
    after the text, sent one request whose last user message was the same three blocks as
    above, the words last; `x.txt` was never made.
- **2.1.337 draws the same rows and takes the same keys as 2.1.336 in every dialog Koloft
  answers; only the text around the rows changed.** 2026-12-05, CC 2.1.337 beside 2.1.336
  (darwin-arm64 native binaries), a python pty 120×40 drawn through `pyte`, scratch `HOME`
  and `CLAUDE_CONFIG_DIR`, `--permission-mode default` (plan runs: `--permission-mode plan`,
  one with `--allow-dangerously-skip-permissions`, two with
  `showClearContextOnPlanAccept: true`), no hook, a local fake Messages API (an
  `apiKeyHelper` key) answering one canned tool call and logging every request, keys 300 ms
  apart; one run per build per line.
  - `Bash` (`touch`): `1. Yes`, `2. Yes, and always allow access to <dir> from this
    project`, `3. Yes, and switch to auto mode · auto mode handles these prompts for you`,
    `4. No`, then `Esc to cancel · Tab to amend`, on both. 2.1.336 drew `Tip: auto mode
    handles these prompts for you — choose "switch to auto mode" below` under the title in
    16 of 16 Bash dialogs, 2.1.337 in 0 of 16, and the string is gone from its binary;
    2.1.337 adds a blank row above the command box and one above `Do you want to proceed?`.
    `1` ran the command; Esc gave `state=idle` about 65 ms later, and the next prompt's
    request held the `tool_result` (`is_error: true`, "The user doesn't want to proceed…"),
    `[Request interrupted by user for tool use]`, then the typed words.
  - `Write` (a new file): `1. Yes`, `2. Yes, and switch to accept edits (auto-approve file
    edits and common file commands) for this session (shift+tab)`, `3. No`, the same hint
    line, on both; 2.1.337 adds the same two blank rows. `1` wrote the file; Esc refused it
    as on the Bash dialog.
  - Plan (`ExitPlanMode` after a `Write` of the plans file): the same rows on both —
    `1. Yes, and use auto mode` (`1. Yes, and switch to BYPASS PERMISSIONS (no further
    prompts) for this session` in a bypass session), `2. Yes, manually approve edits`,
    `3. Tell Claude what to change`; with `showClearContextOnPlanAccept` four rows, starting
    `1. Yes, clear context (0% used) and use auto mode`. Only the question changed: 2.1.336
    `Claude has written up a plan and is ready to execute. Would you like to proceed?`,
    2.1.337 `Would you like to proceed?` (the longer string is gone from the binary).
    Ctrl+U, then Down and Ctrl+U four times, then Shift+Tab approved with no text every
    time: untouched (auto and bypass), with `hello` left in row 3 and the highlight back on
    row 1, on four rows untouched, and on four rows with `hello` left in row 4; the footer
    then read `auto mode on` / `bypass permissions on`. Esc rejected it (`is_error: true`
    and the interrupt record) and plan mode stayed.
  - `AskUserQuestion`: one pick of two options draws `1. Red`, `2. Green` (each with its
    description under it), `3. Type something.`, a rule, `4. Chat about this`, `Enter to
    select · ↑/↓ to navigate · Esc to cancel`; with tabs the hint reads `Enter to select ·
    Tab/Arrow keys to navigate · Esc to cancel`; a lone many-pick question `1. [ ] Apple` …
    `4. [ ] Type something`, `Submit`, `5. Chat about this` — the same screen rows on both.
    `2` sent `Green`; `3`, the text, then CR 1 s later sent the text; Koloft's sequences
    (`claudeKeysFor`) sent what was asked on one question, on two questions (one-pick, then
    many-pick) untouched, after Right, Down×3 and `hello` on tab 2 (the way back first),
    and on one many-pick question.
- **2.1.339 drops the `Chat about this` row and sends a letter typed on any option into the
  own-words field, so Koloft's emptying run ended on an option and left the field's text; a
  letter typed there before Ctrl+U empties the field on both layouts.** 2026-12-08, CC 2.1.339
  beside 2.1.337 (darwin-arm64 native binaries), a python pty 120×40 drawn through `pyte`,
  scratch `HOME` and `CLAUDE_CONFIG_DIR` (`.claude.json` seeded with `hasSeenAutoDefaultNudge:
  true`, else both builds draw "Make auto mode your default permission mode?" after every turn),
  `--permission-mode default`, a local fake Messages API (an `apiKeyHelper` key) answering one
  canned tool call and logging every request, keys 300 ms apart; one run per build per line
  unless it says more.
  - Rows on 2.1.339: one pick `1. Red`, `2. Green`, `3. Type something else`, nothing under it,
    header `Ask · Colour`, hint `↑/↓ to navigate · Enter to select · Esc to cancel`; a lone
    many-pick question `1. [ ] Apple` … `4. [ ] Type something else`, `Submit`, hint `… Space
    to toggle …`, with no tab strip and no review page (Tab moves to `Submit`, Enter there sends);
    two questions still draw tabs and a review page. 2.1.337 draws the rows of the bullet above.
    Down stops on the last row (the field of a one-pick question, `Submit` of a many-pick one);
    Up from option 1 still goes to the field; Ctrl+U does nothing on an option row and empties
    the field; Home on the field did nothing. The Bash, Write and plan rows are unchanged (the
    hint now reads `Tab to amend · Esc to cancel`, the plan's ends `· Esc to cancel`): `1` ran
    the command and wrote the file, Esc refused both, Koloft's plan run approved with no text
    untouched and with `hello` left in row 3.
  - A letter typed on an option row (`abc`) jumps to the field (`❯ 3. abc`); CR then sends it,
    and a digit after it is typed there (`abc2`). Text left in the field goes along with a pick
    as notes: `2` sent `"Green" notes: abc`. One Esc with text in the field declines the question
    and moves the text into the prompt box (`❯ abc`). 2.1.337 drops letters on an option row (CR
    then sent `Red`) and its Esc leaves the box empty.
  - Koloft's keys before this round (`claudeKeysFor`, both `keysPressedSinceAsked` values, the
    64 cells of the next bullet, one run each per build): 2.1.337 sent what was asked in 64 of
    64, 2.1.339 in 32 of 64. With `stale` in a one-pick field it sent `"Green" notes: stale`,
    `stalePurple`, `stale7 shades`, `stale2 shades`, and the same on tab 2 (`"Tall" notes:
    stale`, `staleHuge`) (14 cells); with `stale` ticked in a many-pick field (Down × 3, typed;
    `4. [✔] stale` on both builds) it sent `staleMango juice`, `stale1 more`, `Apple, Cherry,
    stale` (10 cells of 10); a lone many-pick question sent nothing for picks (the last `1`
    landed on `Submit` and unticked Apple) and sent own words but left `1` in the prompt box
    (6 cells); from tab 2 of a many-pick-then-one-pick dialog, highlight on its field, the way
    back stuck in that field: `"Green" notes: 13` and, for own words, nothing sent and
    `Mango juice1` in the box (2 cells).
  - Koloft's keys after it (the letter `x` between the Down/Up run and Ctrl+U; the way back makes
    one pass per kind of question, Up 2 and Up 3; many-pick own words leave the field by Up, then
    Tab; a lone many-pick question ends with Enter, which also sends 2.1.337's review page): 64
    of 64 per build sent what was asked and left no key in the prompt box — a pick, own words,
    `7 shades` and `2 shades` on one question, untouched, after keys, and with `stale` in the
    field (highlight back on option 1 or left on the field); many-pick picks, own words and
    `1 more`, also with `stale` ticked in its field, alone and as tab 1; one-pick then many-pick
    and many-pick then one-pick, picks and own words; two one-pick questions also with `stale`
    in tab 2's field, from the review page's Cancel and from tab 2's last row; mixed dialogs
    from tab 2 (highlight on the many-pick field, or on a one-pick option after a pick); `deny`
    (Esc) declined, and on 2.1.339 a `stale` field then sat in the prompt box. Entering a fresh
    later one-pick tab by its digit N+1 still works on both. The permission mode stayed
    `manual` in every run though the way back sends Shift+Tab. The same 64 cells with these
    keys, one run each, sent what was asked on 2.1.293 (the oldest Koloft supports) and on
    2.1.321, 64 of 64 on each, the permission mode staying `manual`; both draw 2.1.337's rows,
    with a review page for a lone many-pick question, and 2.1.293 records a refusal as `User
    declined to answer questions`. Run in a fresh `HOME`, 2.1.293 took ~15 s to start while it
    set up `~/Applications/Claude Code URL Handler.app`, and a question drawn in that time lost
    some of the keys sent 300 ms apart (3 of 6 cells); every cell above had the stand-in API
    hold the question 15 s.
  - A lone many-pick question left on its review page by a first answer whose last key was
    lost, answered again with the same keys (`keysPressedSinceAsked` true), was sent with its
    own words on 2.1.293, 2.1.337 and 2.1.339, with the highlight on `Submit answers` or moved
    to `Cancel` (the way back leaves the review page first). Picks were not sent: the digits
    ticked a second time untick them, so 2.1.293 and 2.1.337 sent `The user did not answer the
    questions.` and 2.1.339 waited on a review page reading `Fruit: Not answered` (1 run each).
  - A draft in the prompt box, typed while the turn ran, when a Bash or question dialog came:
    on both builds the `blocked:kind=…` frame came and `PermissionRequest` fired. 2.1.339 drew
    the rows with no highlight and `Send or clear your message to answer · ctrl+s to stash`, and
    every key went into the box: `1` left `my draft1`, `2` the same, Koloft's question run
    emptied the draft with its Ctrl+U, then the dialog said `You can answer in a moment` and the
    next key went into the box again (`2` left, dialog open); nothing was answered (4 of 4). Esc
    still declined (the Bash call `Interrupted`, the question declined) and kept the draft.
    2.1.337 answered all of them as with no draft. Ctrl+S stashed the draft (`draft stashed`):
    a key 0.3 or 0.6 s later went into the box (`❯ 1`), 1.0 or 1.5 s later answered (1 run each);
    Ctrl+S then a key 1 s later answered, the draft out of the box (4 of 4 per build, Bash and
    question), and Ctrl+S on an empty box then a key 0.3 s later answered (4 of 4 per build).
    An answer held by a hook is not touched by the draft (next bullet).
  - **A draft can be put aside, the dialog answered and the draft brought back, as long as
    nothing is put aside already.** 2026-12-24, CC 2.1.293, 2.1.337, 2.1.339 and 2.1.358
    darwin-arm64, the TUI in a python pty with `pyte`, a throwaway `HOME` and
    `CLAUDE_CONFIG_DIR`, a made-up API key, a stand-in Messages API; 2.1.358 linux-arm64 the
    same way in Docker with no network, tmux 3.3a and Koloft's `tmux.conf`. 2.1.339 and 2.1.358
    behaved alike. 1 or 2 runs per case unless a count is given.
    - The sign to read: while the dialog waits, the prompt box is drawn (a rule at column 0, a
      row starting `❯`, or `!` in shell mode, a rule). Once the dialog takes keys no box is
      drawn. 2.1.293 and 2.1.337 never draw a box beside an open dialog, draft or not; the
      draft is back in the box afterwards.
    - After Ctrl+S the box is empty at once and gone after 0.71 s (Bash, question, plan in the
      classic view) or 1.51 s (plan in fullscreen). On Bash and question dialogs a key sent the
      moment the box was gone answered (12 of 12). A plan dropped Esc sent 0 or 0.05 s after
      and took it from 0.1 s on (10 of 10).
    - There is one place to put a draft: a second Ctrl+S with other text in the box overwrites
      the first draft, which is lost. `draft stashed` is drawn while something is there: under
      the box in the classic view, on the row above its top rule in fullscreen. The waiting
      line then has no `ctrl+s to stash`.
    - Ctrl+S on an empty box brings the draft back, also while the turn goes on, and never sends
      it. With nothing put aside, or at an open dialog that takes keys, it does nothing. When
      the person sends other words, Claude Code brings the draft back by itself (`draft
      restored`).
    - Came back whole: several lines, a `[Pasted text #1 +29 lines]` paste, Chinese, shell mode,
      a slash command with its menu open, a draft in vim mode.
    - The waiting line wraps at 40 columns in the classic view and is cut with `…` in
      fullscreen. A plan in fullscreen is not drawn at all; `Claude has a question for you. It
      shows once you send or clear what you're typing.` stands in for it. With `chat:stash` on
      another key the line names that key and Ctrl+S does nothing. An open slash menu covers the
      line and the note in fullscreen.
    - A draft of 60 lines in a 40-row window (2.1.358): the classic view scrolls the box's top
      rule, its `❯` row and the waiting line off the screen, so only indented rows, the bottom
      rule and the footer are left; fullscreen draws the top rule as `─── ↑ 46 more ───` with an
      indented row under it. Ctrl+S put it aside and brought it back in both.
    - With a message queued, the empty box holds the hint `Press up to edit queued messages`.
    - Esc with a draft in the box declines the dialog and keeps the draft, but with a slash or
      `@` menu open, or in vim's insert mode, it only closes the menu or leaves insert mode.
    - A letter typed 0.1 or 0.5 s after Ctrl+S goes into the box and the dialog waits again; the
      draft stays put aside.
  - Text typed at an open Bash dialog on 2.1.339 — letters, typed Chinese, a bracketed paste of
    either — goes into the prompt box and the dialog then waits as above (`1` appended, 4 of 4);
    letters then CR sent them as a queued message (`❯ use pnpm` in the conversation, no model
    request) and the dialog took keys again. 2.1.337 dropped the text and `1` ran the command
    (4 of 4); CR after letters ran it.
  - Keys at first paint, both builds alike (a logging `PermissionRequest` hook on): with the
    prompt typed (`go`, CR 0.6 s later) the `blocked` frame came ~0.6 s before the rows drew;
    `1` on a Bash dialog and `2` on a one-pick question written 0 or 100 ms after the rows drew
    did nothing, 200 or 500 ms after answered (2 of 2 per cell, 16 runs per build); with the
    prompt given on the command line the frame came with the rows and a key at 0, 100, 200 or
    500 ms answered (16 of 16 per build). The changelog's "menus, lists and forms ignoring keys
    and clicks just after they open" changed neither.
  - A `PermissionRequest` hook answering an `AskUserQuestion` with `allow` and `updatedInput`
    = the input plus `answers` (Koloft's shape) sent `"Which colour do you prefer?"="Green"` in
    a default and an auto session and with `my draft` in the box, which stayed there (1 run each
    per build); no warning drew. A Bash `allow` with a changed command ran it in default mode on
    both; in auto mode the `touch` ran with no ask, so that hook never fired. From the binary,
    not run: "Auto mode's built-in safety check ends by <date>, and only your admin can change
    it" and "After that, an action that a hook changes is refused once, and Claude has to send it
    again with the change. If Claude can't repeat the change, the action doesn't run. Hooks that
    only allow or block actions aren't affected." Whether an `AskUserQuestion` answered through
    `updatedInput` counts as a change once that check ends is inferred, not checked.
- **A key that reaches a dialog within about 100 ms of its first paint is dropped, on
  2.1.336 and 2.1.337 alike.** 2026-12-05, the setup above, the key written from the pty
  reader the moment a regex matched the drawn screen or the OSC 7501 frame. The `blocked`
  frame came 0.53–0.57 s before the dialog's rows first drew. `1` on a `Bash` dialog and
  `2` on a one-pick question, written at the `blocked` frame, 50 ms after it, at first
  paint and 50 ms after it (3 runs each) and 100 ms after it (2 runs), did nothing on
  either build (28 of 28 per build): the dialog stayed with its highlight on row 1, nothing
  was sent, and the same key 2 s later answered it and left the input box empty (1 run per
  dialog per build). Written 200, 300, 500, 800 or 1200 ms after first paint (about 0.75 s
  or more after the `blocked` frame; 2 runs each), the key answered every time (20 of 20
  per build). The 2.1.337 changelog's "Fixed some menus, dialogs and surveys ignoring keys
  pressed just after they open" did not change these two dialogs; a plan dialog and a
  review page were not tried this early.
- **Esc is not dropped that early; a digit is, when the dialog comes within about a second
  of the prompt.** That a key typed just before is the cause, not the fast answer, is
  inferred, not checked. 2026-12-22, CC 2.1.337 and 2.1.355, darwin-arm64, the same kind of setup
  (a python pty 120×40 drawn through `pyte`, scratch `HOME` and `CLAUDE_CONFIG_DIR`,
  `--permission-mode default`, no hook, a stand-in Messages API), a one-pick
  `AskUserQuestion` asked right after a prompt was typed (`go`, CR 0.6 s later):
  - With the API answering at once the `blocked` frame came 0.52–0.59 s before the rows drew.
    Esc written at the `blocked` frame, 50 or 300 ms after it, at first paint, and 50, 100 or
    300 ms after it closed the question every time (19 of 19 on 2.1.355, 11 of 11 on
    2.1.337; not every moment was tried on 2.1.337): the transcript got `interrupted by
    user`, the next frame was `idle`, and before first paint the rows never drew. `2` at the
    `blocked` frame, at first paint or 50 ms after it did nothing (8 of 8 on 2.1.355, 6 of 6
    on 2.1.337); 200 ms after first paint it answered (2 of 2, 2.1.355).
  - With the API answering 0.7 s after the prompt (2.1.355), `blocked` and the rows came
    together; `2` written then did nothing (3 of 3) and Esc closed it (3 of 3).
  - With the API answering 1.5 s after the prompt, `blocked` and the rows came together and
    both keys worked from the first moment on: on 2.1.355 at 0, 50, 100, 200, 400 and 700 ms
    (18 of 18 each), on 2.1.337 at 0 and 50 ms (2 of 2 each; Esc also at 300 ms).

  So the Esc Koloft presses to close a question for a message
  (`closeItsQuestionsForAMessage`) needs no wait. Bash and plan dialogs were not tried with an
  early Esc.
- **`AskUserQuestion` takes a description for each option.** 2026-11-24, CC 2.1.331, macOS,
  read from the tool's definition as the model of a live interactive session is given it (a
  Koloft worktree session): each entry of a question's `options` is `{label, description,
  preview?}`, and `label` and `description` are both required. What the dialog draws of a
  description was not looked at in this round.
- **The keys that answer an `AskUserQuestion` of several questions, or one that takes
  several picks.** 2026-11-03, CC 2.1.317 (the native binary, not the shim), a python
  pty rendered with `pyte`, scratch `HOME` and `CLAUDE_CONFIG_DIR`,
  `--dangerously-skip-permissions`, no hook, a local fake Messages API
  (`ANTHROPIC_BASE_URL`, an `apiKeyHelper` key) that answered every turn with one canned
  `AskUserQuestion` `tool_use` and echoed the `tool_result` it got back; 15 runs.
  - One question with `multiSelect: false` is unchanged: `2` sent "Green" at once, and
    `3`, the text, CR sent the text — no review page.
  - Any other shape draws tabs across the top (`☐ Colour  ☐ Fruit  ✔ Submit`) and ends
    on a "Review your answers" page offering `1. Submit answers`, `2. Cancel`; `1` sends
    every answer at once.
  - On a one-pick question a digit picks and moves to the next tab (or to the review
    page after the last), and `N+1`, the text, CR answers it in your own words and
    moves on.
  - A many-pick question lists `1. [ ] Apple` … `N. [ ] …`, then `N+1. [ ] Type
    something`, then a `Next` row (`Submit` on the last question). A digit ticks or
    unticks that option and the highlight stays on row 1; Enter ticks the highlighted
    row and never moves on; Tab moves to the next tab (the review page after the last).
    `N+1` only ticks the "Type something" box, so typed text is lost; Down `N` times
    reaches its text field, the text goes there and ticks it, and Tab then CR (Tab
    moves to `Next`) moves on. CR in that text field only unticks it. A many-pick
    question reached from an earlier tab opens with the highlight on row 1 too, and
    when it is the last one, Tab then CR on its `Submit` row opens the review page.
  - The answer of a many-pick question is its ticked labels joined by ", " (`"Apple,
    Cherry"`; every run ticked in option order); own words alone are sent as typed.
  - With Koloft's 300 ms between keys, `3` `Purple stripes` CR `1` `3` Tab `1` sent
    `Purple stripes` / `Apple, Cherry`; Down Down Down `Mango juice` Tab CR `2` `1` sent
    `Mango juice` / `Green`; `2` Down Down Down `Mango juice` Tab CR `1` sent `Green` /
    `Mango juice`; `2` `3` Tab `1` on one many-pick question sent `Banana, Cherry`.
- **An answered `AskUserQuestion` reaches the transcript within about a second.**
  2026-11-05, CC 2.1.318, the hand-test sandbox, a real local Claude tab (Sonnet 5.5),
  no `.answerable` marker, so the dialog drew in the terminal; 4 runs, each answered from
  its Inbox card: a one-question pick while its tab was the selected one, the same while
  another tab was, a long Chinese question with two described options, and that one again
  left open 20 minutes first. Each time the `tool_result` holding the pick was in the
  transcript about 1 s after Koloft typed the digit, and the tab went on. In real use on
  0.63.1 the same kind of digit typed from a card once drew no `tool_result` at all (the
  owner answered in the terminal 2 min 42 s later); the cause was not reproduced. The
  bullet "A digit picks only while the highlight is on a numbered option" below holds four
  ways to get that same result; which one the owner met is not known.
- **What shows a permission dialog was answered, and when.** 2026-11-05, CC 2.1.318, the
  setup of the §12 run on 2.1.318 (logging hooks on `PreToolUse`, `PermissionRequest`,
  `PostToolUse`, `Notification`, `Stop`, `UserPromptSubmit`; the transcript tailed), one
  run each, the key 3 s after the dialog drew:
  - `1` on a `Bash` dialog for a 25-second command: OSC 7501 `state=working` 20 ms
    later, and nothing else — no hook, no transcript record — until the command ended
    25 s on (`PostToolUse`, then the `tool_result`, whose record carries
    `permissionDecision`). `PreToolUse` had fired before the dialog, not after the yes.
  - Esc on the same dialog: `state=idle` 70 ms later and, 0.3 s after the key, a
    `tool_result` with `is_error: true` ("The user doesn't want to proceed with this tool
    use…") and a `[Request interrupted by user for tool use]` user record; no `Stop`.
  - `1` on an `ExitPlanMode` dialog: `state=working` 10 ms later, `PostToolUse` at 30 ms,
    the `tool_result` "User has approved your plan…" at 0.2 s. Esc on it: `state=idle`, and
    the same rejected `tool_result` and interrupt record as the Bash one, at 0.3 s.
  So a no and a plan answer reach the transcript at once; a yes to a slow tool shows only
  in OSC 7501 until the tool ends.
- **The same through Koloft.** 2026-11-05, CC 2.1.318, the hand-test sandbox, a real local
  Claude tab (Sonnet 5.5) with "Skip permission prompts" off; 1 run. The tab started in
  auto mode (its banner: "Auto mode is now Claude Code's default permission mode"), which
  ran a 45-second `python3 -c "import time; time.sleep(45)…"` Bash call with no dialog;
  one Shift+Tab gave "⏸ manual mode on", and the same call then drew the Bash dialog. Its
  Inbox card's Allow moved it to Done as Answered 5.0 s after the press (the undo), while
  that call's `tool_result` came 43 s later.
- **The `Bash` dialog lists four choices on 2.1.318:** `1. Yes`, `2. Yes, and don’t ask
  again for: <prefix> *`, `3. Yes, and switch to auto mode · auto mode handles these
  prompts for you`, `4. No` (above it "Tip: auto mode handles these prompts for you"). `3`
  ran the command and switched the session to auto mode. Koloft presses only `1` and Esc
  (`claudeKeysFor`), which mean the same as before.
- **Since 2.1.328 Esc with another key in the same read declines a dialog, and that key
  lands in the input box; before, the key answered the dialog.** 2026-11-19, CC 2.1.293,
  2.1.327 and 2.1.328, a python pty 120×40 drawn through `pyte`, a scratch `HOME`, a
  stand-in Messages API driving a Bash dialog and a one-question `AskUserQuestion`, 3
  runs per cell. ESC+`1` in one write picked option 1 on 2.1.293 and 2.1.327 (the Bash
  call ran, the question was answered "Red") and declined both on 2.1.328, with `1` left
  in the box. ESC, then `x` 5 ms later, left the Bash dialog open on the older builds
  (the Esc lost) and declined it on 2.1.328. On all three a lone ESC declined, ESC+CR in
  one write did nothing, and Koloft's own keys (`1` alone; Down, Up, Ctrl+U, Up, `2`;
  Down, Up, Ctrl+U, `Purple`, CR, 300 ms apart) answered as before. An arrow key's
  `ESC` and `[B` 5 ms apart still moved the highlight on every build; 50 ms apart it
  declined the question on 2.1.293 (1 run) and 2.1.328 (2 of 2) and did either on 2.1.327
  (1 each). The changelog: "in terminals that send Alt as Esc and a key, an unused Alt
  or Option key now declines there".
- **One Esc declines an `AskUserQuestion` from wherever its highlight is, and the turn
  stops.** 2026-12-03, CC 2.1.336 (the native binary), a python pty 120×40 drawn
  through `pyte`, scratch `HOME` and `CLAUDE_CONFIG_DIR`, a local fake Messages API
  answering one canned `AskUserQuestion`, keys 0.3 s apart; one run each: a one-pick
  question untouched; the same with `hello` typed in its own-words row (`❯ 3. hello`);
  two questions with the first answered by `1` and the highlight on tab 2; a many-pick
  question with `hello` typed in its own-words row (`❯ 4. [✔] hello`). Each time one
  Esc closed the dialog, the screen read `Declined to answer Claude's questions:` and
  every question, OSC 7501 went `idle` 60–70 ms after the key, and no request went to
  the model. The transcript got a `tool_result` with `is_error: true`, "The user
  doesn't want to proceed with this tool use. The tool use was rejected … STOP what you
  are doing and wait for the user to tell you how to proceed.", which the model reads
  with the next prompt. A held question denied by the hook instead hands the model the
  reply as the message and the turn goes on (above).
- **A digit picks only while the highlight is on a numbered option; where the highlight
  goes.** 2026-11-05, CC 2.1.318 (the native binary), a python pty 120×40 drawn through
  `pyte`, scratch `HOME` and `CLAUDE_CONFIG_DIR`, no hook, a local fake Messages API
  (`ANTHROPIC_BASE_URL`, an `apiKeyHelper` key) that answered every turn with one canned
  `AskUserQuestion`, keys 0.3–0.5 s apart; one run per line unless it says more.
  - The rows of one single-pick question with N options are `1.`…`N.`, `N+1. Type
    something.` (a text field once highlighted), then under a rule `N+2. Chat about
    this`. A many-pick question has a `Submit` (or `Next`) row between its `Type
    something` row and `Chat about this`. The first tab of a dialog with several
    questions has the same rows as its question alone.
  - With the highlight on `Type something`, a digit is typed into the field (`❯ 3. 1`)
    and nothing is sent. On `Chat about this` a digit does nothing. On any numbered
    option it picks that digit's option, wherever the highlight is.
  - What moves the highlight there: Down twice (single pick, N=2) reaches `Type
    something`, three times `Chat about this`; a bracketed paste (`hello`) jumps to the
    field and fills it (`❯ 3. hello`, then `hello1` after the digit); in fullscreen
    (`"tui": "fullscreen"`) a mouse click on a row moves it there, while a hover report on
    any row and three wheel-down reports do not. Typed letters, typed Chinese, Tab,
    space, a focus-out/in report pair and a resize to 90×30 and back left it on option 1.
  - Down stops at `Chat about this`, the bottom row; Up from option 1 goes to `Type
    something` (not to the bottom row); Up from `Chat about this` goes to the row above
    it, from the field (even holding text) to option N. On 2.1.318 Home (`ESC[H`,
    `ESC[1~`) and PageUp (`ESC[5~`) did nothing, and four Ups in one write moved the
    highlight one row. On 2.1.331 and 2.1.332 (2026-11-25, a python pty with `pyte`, a
    stand-in API, a three-option question, the pick read off the next request, 1 run
    each) `ESC[H` moves the highlight to option 1 (Down Down Home Enter sent option 1;
    Down Down Home Down Enter sent option 2 on 2.1.332), while `ESC[5~` still does
    nothing; `ESC[1~` alone and the four Ups were not run. Koloft sends neither key.
  - So Down N+2 times, then Up N+1 times (N+3 and N+2 for a many-pick question), each
    its own write, leaves the highlight on option 1 from any start: from the start, after
    two or three Downs, after a paste, after a fullscreen click on the field, and on a
    two-question dialog after a paste (7 runs, each picked option 1). How keys that
    arrive in one read are taken: see the 2.1.319 bullet below.
  - A many-pick question whose field holds pasted text keeps it ticked: after the keys
    above, `1`, Tab, `1` sent `"Apple, hello"`.
  - Ctrl+U (0x15) with the highlight on the field empties it, and an emptied many-pick
    field is no longer ticked. Down to the bottom, Up onto the field, Ctrl+U, then Up N
    times: after a paste of `hello`, `3` `Purple` CR sent `Purple`; after Down Down and
    a typed `hello world`, the same; on an empty field, the same; on a many-pick
    question after a paste, `1` Tab `1` sent `Apple` (1 run each). With `hello world`
    typed and the cursor moved 5 places left before the highlight left the field,
    Ctrl+U alone still emptied it (`Purple` sent; Ctrl+E then Ctrl+U the same), so the
    cursor is back at the end once the highlight returns.
  - A `Bash` dialog (`--permission-mode default`; `1. Yes` … `4. No`, every row
    numbered) took `1` with the highlight moved down to row 3: the command ran.
- **The later tabs of a dialog, keys that arrive together, and an answer at the Mac
  while Koloft types.** 2026-11-05, CC 2.1.319 (the native binary), the setup of the
  bullet above, with OSC 7501 answered and logging hooks; one run per line.
  - With question 1 answered in the terminal (or Right or Tab pressed), Koloft's run of
    2.1.318 (question 1's reset, `2`, `2`, `1`) picked on tab 2 and then pressed `2` on
    the review page, which is `Cancel`: "User declined to answer questions".
  - Shift+Tab or Left on an option row or on the review page goes back one tab; on tab 1
    it stays. On the own-words field or on `Chat about this` Shift+Tab does nothing, and
    Left moves the field's cursor. A tab gone back to opens with its highlight on row 1
    and its pick marked (`1. Red ✔`); a digit there picks again and moves on.
  - So, once the person pressed a key or clicked in the dialog since it was asked (a
    fullscreen click moves it too), or Koloft already typed into it, Koloft presses
    Down as often as the longest tab has rows, Up as often as the
    most rows any tab has under its options (onto an option row), and Shift+Tab once per
    question; then, per question, Down to the bottom, Up onto the field, Ctrl+U, and
    either Up once and the digits (Tab after many-pick ticks) or the own words typed
    into the emptied field and Enter (Tab, Enter on a many-pick). 7 of 7 runs sent what
    was asked: untouched; the person on tab 2 with `hello` in its field; on tab 2's
    `Chat about this`; on the review page's `Cancel`; a one-pick and a many-pick
    question with question 1 answered and a paste on tab 2; own words on both tabs from
    tab 2's field; a many-pick question with its highlight on `Submit`. Own words typed
    straight into the emptied field sent them (`Purple`; `Mango` Tab Enter on a
    many-pick; `Purple` Enter then `1`, `1` sent `Purple` / `Small`). On 2.1.318 the
    same run sent what was asked from tab 2's field, from the review page's `Cancel`
    and with own words on both tabs (3 runs). With nothing pressed or clicked since the
    dialog was asked it still shows question 1 and every later tab opens fresh, so Koloft empties
    question 1 only and answers later tabs by their digit, `N+1` then the words, or
    Down × N then the words on a many-pick: `Green` / `Tall` and `Purple` / `Mango` were
    sent as asked (2 runs).
  - Picks the person ticked on a many-pick question are toggled by Koloft's digits: `1`
    in the terminal, then Koloft's run for `Apple`, sent "The user did not answer the
    questions."
  - Keys written while claude was stopped (SIGSTOP, the writes 300 ms apart, SIGCONT):
    two Ups from the field moved two rows; four Ups from `Chat about this` moved one row,
    into the field. Once the highlight lands on the field, the rest of that read goes
    into it, so an emptying run loses keys only past the field, where its Ctrl+U is due
    anyway. The way back to question 1 also passes the field, so Koloft makes it twice;
    with claude stopped across the first pass's Ups and Shift+Tabs (from tab 2's `Chat
    about this`), the run still sent what was asked (1 run).
  - The dialog's 7501 frame, `state=blocked:kind=question:msg=<base64 "answer: <first
    question> (<options>)">`, stays the same across tabs; the next frame comes when it
    is answered or cancelled. A `1` typed at the Mac answered it and `state=working`
    came 20 ms later; the rest of a run typed after that landed in the prompt box: a
    draft `my draft` was replaced by a recalled prompt, emptied by Ctrl+U, and `2` was
    left there. So Koloft stops its keys once the dialog shows closed.
- **A plan dialog with its highlight moved.** 2026-11-05, CC 2.1.319, the setup above,
  `--permission-mode plan`, the fake API writing the plan file named in the system
  prompt with `Write` and then calling `ExitPlanMode` with `{}`; one run per line. Its
  rows: `1. Yes, and use auto mode` (`1. Yes, and switch to BYPASS PERMISSIONS …` with
  `--allow-dangerously-skip-permissions`), `2. Yes, manually approve edits`, `3. Tell
  Claude what to change` ("shift+tab to approve with this feedback"). Row 3 is a text
  field: with the highlight there (Down twice, or Up once from row 1), `1` is typed into
  it (`❯ 3. 1`) and nothing is sent. Down from row 3 wraps to row 1. Shift+Tab approved
  from rows 1, 2 and 3 alike, in an auto, a bypass and a manual session (`--permission-mode
  default`, two Shift+Tabs into plan mode; its option 1 also read auto mode), as option 1
  does (the footer then read auto mode / bypass permissions), and sent the field's text with it
  (`{"type":"text","text":"hello"}` next to the `tool_result`); Ctrl+U empties the field
  and does nothing on rows 1–2, so Ctrl+U then Shift+Tab approved with no text (5 runs;
  on 2.1.318 too, from row 3 holding text and from row 1 of a bypass session). Text typed
  into row 3 stays when the highlight leaves it: Down, Down, `hello`, Down (highlight on
  row 1), then Shift+Tab sent `hello` too. Ctrl+U, Down, Ctrl+U, Down, Ctrl+U, Shift+Tab
  passes row 3 from any start and approved with no text from row 1 and row 2 with
  `hello` left in row 3, from row 3 holding it, and from an untouched dialog (4 runs;
  on 2.1.318 from row 1 with `hello` left in row 3 and from row 3 holding it).
  Esc on row 3, empty or holding text, rejected the plan and kept plan mode.
- **The same key runs through tmux, as a remote tab sends them.** 2026-11-06, linux-arm64
  CC 2.1.319 in Docker `--network none` (the e2e `koloft-e2e-sshd` image, user `node`),
  claude inside `tmux -L <sock> -u -f <Koloft's tmux.conf> new-session` (tmux 3.3a), every
  key written to the tmux client's pty 300 ms apart, the fake Messages API above; one run
  per line, the dialog state checked with `tmux capture-pane` before Koloft's keys. A
  two-question dialog with the person on tab 2 holding `hello` in its field, and on the
  review page's `Cancel`: the way back and the per-question run sent `Green` / `Small`
  both times; a one-pick and a many-pick question with own words given from tab 2, and the
  same untouched with the short run, sent `Purple` / `Mango`; a plan with `hello` in row 3,
  highlight there or moved back to row 1: Ctrl+U, Down, Ctrl+U, Down, Ctrl+U, Shift+Tab
  approved it with no text sent. So Down, Up, Shift+Tab (`ESC[Z`) and Ctrl+U cross tmux
  unchanged (6 of 6).
- **A plan dialog can draw four rows (measured) or five (from strings).** 2026-11-08,
  CC 2.1.319, the setup of the plan bullet above (python pty through `pyte`, scratch
  `HOME` and `CLAUDE_CONFIG_DIR`, the fake Messages API, logging hooks); one run per line.
  - The user setting `showClearContextOnPlanAccept: true` (in `settings.json`; strings:
    "When true, the plan-approval dialog offers a "clear context" option. Defaults to
    false.") adds a first row: `1. Yes, clear context (0% used) and use auto mode`, then
    `2. Yes, and use auto mode`, `3. Yes, manually approve edits`, `4. Tell Claude what to
    change`. In a bypass session row 1 reads `… and bypass permissions` and row 2 `Yes, and
    switch to BYPASS PERMISSIONS …`; a manual session (`--permission-mode default`, two
    Shift+Tabs into plan mode) drew the same rows as the auto one. Down from row 4 wraps
    to row 1.
  - With it on, Shift+Tab picks row 1, from row 1 (auto, bypass and manual sessions) and
    from row 4 holding `hello`, and so does `1`: CC ends the session (`SessionEnd`
    reason `clear`), starts a new one in the same terminal (`SessionStart` source
    `clear`, a new session id), and sends the plan as that one's first prompt,
    "Implement the following plan: …", ending "User feedback on this plan: hello" when
    row 4 held text. The old transcript records the `ExitPlanMode` call as turned down
    ("The user doesn't want to proceed with this tool use…", `is_error: true`), so a
    plan approved this way never shows as approved there. OSC 7501 went from
    `blocked:kind=permission` to `idle` 20 ms after Shift+Tab. Esc rejected the plan and
    kept plan mode.
  - The three-row run (Ctrl+U, Down, Ctrl+U, Down, Ctrl+U, Shift+Tab) sent `hello` along
    from row 1 with `hello` left in row 4 (1 run). Ctrl+U and Down five and four times,
    then Shift+Tab, sent no text on four rows (from row 1 and row 2 with `hello` left in
    row 4, from row 4 holding it, untouched: 4 runs) and on three rows (from row 1 with
    `hello` left in row 3, untouched: 2 runs, each the usual approval).
  - From strings, not drawn (inferred, not checked): a row `No, refine with Ultraplan in
    a cloud session` sits just above the text row when the server flag
    `tengu_ultraplan_config` is on and remote sessions are allowed, so with both a plan
    dialog has five rows; Shift+Tab is handled by the whole dialog, not by a row, so it
    should approve from that row too. A row for "Yes, manually approve edits" is left out
    when the model needs auto or plan mode, so three rows can also be two.
- **2.1.319 adds a settings key, `permissions.denyInsteadOfPrompting` (boolean): a call
  that would wait on a permission dialog is refused at once and the turn goes on — but
  PermissionRequest fires first, and the hook's answer wins.** Measured 2026-11-07
  (python pty, haiku, `--permission-mode default`, the setting in a `--settings` file, a
  Bash `curl` that asks): with a logging hook that answered nothing, PreToolUse →
  PermissionRequest, then an immediate deny (no Notification, no PermissionDenied hook),
  the tool result "…this session has no approval surface … do not retry it …"; with a
  hook that answered `allow` after 4 s, CC waited and ran the command. So the setting
  only replaces the on-screen dialog — a tab whose hook answers nothing would be refused
  instead of asked: every remote tab (`dialogs: 'record-only'`), and a local tab whose
  `ask` hook turns into the logging-only `asked` (no `.answerable` file, or a `.typed`
  one, in `src/plugins/sessions/main/hooks.ts`). From `strings` (darwin-arm64 and linux-arm64,
  not run: inferred, not checked): it is read from user settings, `--settings` and
  managed settings, not project or local settings; it also stops offering
  `AskUserQuestion` and plan mode's tools to the model; and a run of refusals ends the
  turn. Absent from 2.1.318; Koloft does not set it.
- **A question nobody answers stays open.** 2026-11-25, CC 2.1.332 in a python pty with
  pyte at 100×40, a scratch `HOME` and `CLAUDE_CONFIG_DIR` (`apiKeyHelper` with a made-up
  key, onboarding and folder trust seeded), `ANTHROPIC_BASE_URL` at a stand-in Messages
  API that answered with an `AskUserQuestion` call (Red / Green), no hooks; 1 run. The
  box stayed on screen for 150 s, 7501 stayed `blocked:kind=question`, and no
  `tool_result` reached the model; `2` then sent `"Which colour do you prefer?"="Green"`.
- **2.1.340's new `mv` box in `acceptEdits` is a normal permission dialog.** 2026-12-09,
  CC 2.1.340 darwin-arm64, a python pty with `pyte`, a stand-in Messages API returning
  `Bash mv a.txt b.txt`: the screen drew "Bash command / Rename a.txt / mv a.txt b.txt /
  Do you want to proceed? 1. Yes / 2. Yes, and don't ask again for: mv * / 3. Yes, and
  switch to auto mode · auto mode handles these prompts for you / 4. No"; OSC 7501 said
  `blocked:kind=permission` with `msg=approve Bash: mv a.txt b.txt`; `PermissionRequest`
  fired. A hook answering `{"behavior":"allow"}` ran it with no key ("Allowed by
  PermissionRequest hook"), and `Bash(mv *)` in `--settings` ran it with no box and no
  `PermissionRequest`. 2.1.339 ran it with no box. Koloft's local tabs hold such a dialog
  in the `ask` hook (up to an hour) and remote tabs record it (`dialogs: 'record-only'`),
  as for any other dialog (read from `hookSettings`, not run).
- **What Claude Code offers in the question for an `mv` says whether the move stays inside
  the project.** 2026-12-27, CC 2.1.358 linux-arm64 (the e2e sshd image, Docker `--network
  none`), the TUI in a python pty that answers the OSC 7501 query, a throwaway `HOME`, a
  stand-in Messages API, `permission_suggestions` as the `PermissionRequest` hook got it, one
  run per line:

  | mode | command | `permission_suggestions` |
  | --- | --- | --- |
  | `acceptEdits` | `mv a.txt b.txt`, `mv 'a.txt' "c d.txt"` | one `addRules`, `Bash` with the command itself, `localSettings` |
  | `acceptEdits` | `mv deep d2` (a folder) | one `addRules`, `Bash` with `mv deep *` |
  | `acceptEdits` | `mkdir d && mv a.txt d/` | one `addRules`, `Bash` with `mv a.txt d/` |
  | `acceptEdits` | `mv a.txt b.txt` with `dangerouslyDisableSandbox: true` | the same as without it |
  | `acceptEdits` | `mv a.txt ../out/x` | one `addDirectories`, the outside folder, `session` |
  | `acceptEdits` | `mv 'p/[id].tsx' p/item.tsx`, a name with brackets in quotes, inside the project | one `addDirectories`, the folder `p`, `session` |
  | `acceptEdits` | `mv a.txt ~+/x`, `~-/x`, `~root/x` | one `addDirectories`, `session` |
  | `acceptEdits` | `mv a.txt .mcp.json` | one `addDirectories`, the project folder, `session` |
  | `default` | `mv a.txt b.txt` | `addDirectories` and `setMode` `acceptEdits` |

  `permission_suggestions` was the last key of the input each time, right after `tool_input`.
  The day before, `claude -p` on the same build ran 96 commands against a hook that says yes
  only to one plain `mv a b` whose whole offer is one `addRules`: nothing reached outside
  the project, and paths outside it, through a link to outside, or onto a guarded file
  (`.git`, `.claude`, `.mcp.json`, `.bashrc`, `.zshrc`, `.npmrc`, `.husky`) all still asked.
  The person's own allow, ask and deny rules for `mv` kept working.
  - **OSC 7501 says `blocked` even for a question a hook answers at once.** Same setup, the
    hook of a scheduled job (`jobMoves.ts`): no box was drawn, and `blocked:kind=permission`
    with `msg=approve Bash: mv …` was followed by `working` 3 to 6 ms later (3 runs), 8 to
    11 ms with the container held to 0.3 of a processor (4 runs). So Koloft
    waits a second before it shows such a job as asking for an `mv`
    (`aMomentLaterForAMove`); every other question, and every other tab, shows at once.
  - In `--permission-mode auto` that hook was not run for `mv a.txt b.txt`, `mv a.txt
    ../out/x` or `mkdir d && mv a.txt d/`: the stand-in cannot answer auto mode's own check,
    so Claude Code said so in a dialog (7501 `msg=dialog open`), and after Enter ("stay in
    auto mode") drew its box for the command with no `PermissionRequest` in the 3 s
    watched. With a working check, not run.
- **Answering a question through the hook still works on 2.1.340 (issue #3160's
  repro).** 2026-12-09, CC 2.1.339 and 2.1.340 darwin-arm64, the TUI in a python pty with
  `pyte` at 120×40, a throwaway `HOME` and `CLAUDE_CONFIG_DIR` with an `apiKeyHelper`
  key, a stand-in Messages API, a `PermissionRequest` hook answering an `AskUserQuestion` with `allow` and `updatedInput`
  plus `answers`, in `default` and in `auto` mode: on all four runs the `tool_result` was
  `Your questions have been answered: "Which colour do you prefer?"="Green". …`, and the
  screens held no "safety check", "warning" or "refused" text. The stand-in API cannot
  run auto mode's server-side safety check, so the case the 2.1.340 changelog fixes
  ("auto mode refusing many actions that one of your hooks had changed") and the refusal
  issue #3160 waits for were not reproduced: not probed, they need the real service.
- **2.1.341 and 2.1.345 draw a question the way 2.1.339 does, and Koloft's keys from before
  the 2026-12-08 round land the same way on them.** 2026-12-11, CC 2.1.341 and 2.1.345 darwin-arm64, the TUI in
  a python pty with `pyte` at 120×40, a throwaway `HOME`, a stand-in Messages API answering
  one `AskUserQuestion`, keys 300 ms apart, one run per line per build. Both draw no `Chat
  about this` row (the string is in neither binary, `rg -a`; 2.1.339's changelog: "Removed
  option previews and the "Chat about this" row from Claude's questions in the terminal"),
  a one-pick question as its options then `Type something else`, a lone many-pick question
  with `Submit` and no tabs, and two questions with tabs; Down stops on the last row, and
  letters typed on an option row jump into the own-words field. So the keys
  `claudeKeysFor` sent before that round miss the field as they do on 2.1.339: with `hello`
  typed into a one-pick field first, own words went as `helloPurple stripes` and a pick as
  `→ Green · note: hello`; a lone many-pick question answered `Apple, Cherry` sent nothing
  (the last `1` unticked `Apple`; the same on both builds), and own words for it left a
  `1` in the prompt box; two untouched questions were sent as asked on 2.1.345. Koloft
  answers by these keys on a tab on another machine (`dialogs: 'record-only'`,
  `machineHookSettings`) and on a local tab whose hook turned `ask` into `asked` (no
  `<tab>.answerable`, or a `<tab>.typed` there); a local tab the hook answers is not
  touched (read from the code, not run in Koloft). Typed text left in the field is issue
  #3158. Not run: linux-arm64.
- **2.1.346 draws a question the way 2.1.339 does, and the keys of the 2026-12-08 round send
  what was asked on it.** 2026-12-12, CC 2.1.346 darwin-arm64, the setup of the 2.1.339
  bullet (a python pty 120×40 through `pyte`, scratch `HOME` and `CLAUDE_CONFIG_DIR`,
  `--permission-mode default`, a stand-in Messages API, keys 300 ms apart), one run per
  cell. `Chat about this` is not in the binary (`rg -a`); a one-pick question draws its
  options then `Type something else`, and `stale` typed on option 1 lands as `❯ 3. stale`.
  `AskUserQuestion` is not among the request's `tools` (deferred), and the request's
  `messages` end with a `system` entry after the user's prompt; calling the tool still drew
  the dialog. Koloft's keys (`claudeKeysFor`, both `keysPressedSinceAsked` values) sent what
  was asked and left the prompt box empty in 11 of 11 cells: one-pick pick and own words,
  untouched and with `stale` in the field; a lone many-pick question's picks `1, 3` and own
  words, untouched and with `stale` ticked in its field (Down × 3, typed); one-pick then
  many-pick, picks untouched and own words after keys. The keys from before that round, in
  the same 11 cells: 5 right; `"Green" notes: stale`, `stalePurple`, `staleMango juice`,
  picks for a lone many-pick question sent nothing (highlight left on `Submit`, twice), and
  own words for it left `1` in the prompt box (twice). Not run: linux-arm64.
- **Since 2.1.345 a question stops the other tool calls of the same reply, and the turn
  goes on with the answer.** 2026-12-11, the setup above, `--dangerously-skip-permissions`,
  a reply holding an `AskUserQuestion` and then a Bash `touch`, one run per line. On
  2.1.341, after `2` the Bash ran (`PreToolUse` and `PostToolUse` fired for it, the file
  was made) and the next request held both results. On 2.1.345 the screen showed `Bash(…)
  ⎿ Interrupted`, no hook fired for the Bash call, the file was not made, and the next
  request, sent in the same turn, held the answer and for the Bash call a `tool_result`
  with `is_error: true` and `[Tool call skipped: the turn paused before this call ran.
  Nothing refused it and it had no effects; re-run it if still needed.]`; one `Stop` came
  after the stand-in's reply. The same when the `PermissionRequest` hook answered the
  question (`allow` with `answers`). So Koloft's `shell-before` never runs for the skipped
  call and leaves no unpaired entry. The transcript holds the same skipped result (§2).
- **On 2.1.345 hooks in `--settings` still answer in auto mode, and a plan draws the same
  screen.**
  2026-12-11, the setup above, one run per line. A `PermissionRequest` hook answering an
  `AskUserQuestion` with `allow` and `answers` gave `Your questions have been answered:
  "Which colour do you prefer?"="Green". …` in `--permission-mode auto`. A plan
  (`--permission-mode plan`, the plans file written, then `ExitPlanMode`) drew the same
  screen on both builds (`Ready to code?`, `1. Yes, and use auto mode`, `2. Yes, manually
  approve edits`, `3. Tell Claude what to change`), and the three-row run (Ctrl+U, Down,
  Ctrl+U, Down, Ctrl+U, Shift+Tab) approved it on both; the run `claudeKeysFor` sends
  today (Ctrl+U and four rounds of Down and Ctrl+U, then Shift+Tab) was not typed. In auto mode a Bash call that
  goes to auto mode's check (`curl … | sh`) was refused when the stand-in gave the check
  no verdict ("Not run · auto mode's check had no usable answer", a `PermissionDenied`
  hook, no `PermissionRequest`; 10 check requests on `claude-sonnet-5` with the system
  prompt "You are a security monitor for autonomous AI coding agents") on both builds; a
  `PreToolUse` hook in the `--settings` file answering `permissionDecision: "allow"` ran
  it with no check request on both. So the 2.1.345 change "auto mode … ignore approvals
  from hooks of skills, commands and agents" does not reach Koloft's hooks, which all
  come from `--settings`. The stand-in gave the check no verdict; a canned verdict was not
  tried. Not run: linux-arm64.
- **Koloft's own-words answer reads the same on 2.1.348 and 2.1.351; only a bracketed
  paste with CR changed.** 2026-12-17, darwin-arm64, the TUI in a python pty with `pyte`,
  a throwaway `HOME`, a stand-in Messages API asking one `AskUserQuestion` with two
  options. Koloft joins a one-question reply's lines with spaces (`linesPerQuestion` in
  `ask.ts`) and types it into the own-words row (`claudeKeysFor`: Down ×4, Up, `x`,
  Ctrl+U, the text, CR, 300 ms apart); those keys gave `"answers":{"Which colour?":"line
  one line two"}` on both builds, one run each. Pasted into that row in paste brackets
  with CR between the lines, the answer was `line one\rline two`, shown as `line one�line
  two`, on 2.1.348 (2 runs) and `line one\nline two` on 2.1.351 (2 runs), the 2.1.349
  changelog's fix; with LF in the paste, or typed with LF, both gave `\n`. Not run:
  linux-arm64.
- **A question answered while a background agent runs reads the same on 2.1.351 and
  2.1.352.** 2026-12-18, darwin-arm64, the TUI in a python pty with `pyte` answering the
  OSC 7501 query, `--permission-mode default`, a throwaway `HOME`, a stand-in Messages API
  whose model started a background `Agent` (its own request held 45 s) and then asked one
  `AskUserQuestion`, left open 11 s and then answered with `1`, one run each, with a
  logging hook (not Koloft's waiting `ask` hook) on 18 events. On both builds OSC 7501
  went `working`, `working:…:id=<agent>:title=…`, `blocked:…:kind=question`, `working`
  at the answer, then `clear:id=<agent>` and `done` when the agent ended 34 s later; the
  registry entry read `waiting` at 2 s and 11 s into the question, `busy` at each of 12
  reads one second apart after the answer (the screen: "Waiting for 1 background agent
  to finish"), and `idle` once all was done; the hooks were `PreToolUse`,
  `PermissionRequest`, a `Notification` `permission_prompt` while the question was open,
  `PostToolUse`, then `Stop` after the reply, and no `Notification` after the answer. So
  the changelog's "sessions still showing as needing input after
  you answered Claude's question while a background agent was running" did not show in
  anything Koloft reads; that it is about the agents view or a cloud list is inferred, not
  checked. Not run: linux-arm64.
- **A Bash permission dialog reads and answers the same on 2.1.353; an `rm -r` with a
  relative path adds one `Runs in <folder>` line; the sandbox's blocked-site prompt is
  still no dialog to Koloft.** 2026-12-19, CC 2.1.353 beside 2.1.352 darwin-arm64, the
  §9 trust setup (Koloft's tab env, the OSC 7501 query answered with
  `PROGRAM_STATUS_REPLY`), default `tui`, `--permission-mode default`, a logging hook on
  11 events in `--settings`, a stand-in Messages API answering with one Bash call; each
  run's raw bytes replayed through Koloft's `ClaudeDialogWatch`.
  - `touch a.txt` answered with `1`, then `touch b.txt` answered with Esc (2 runs per
    build): the same screen on both (`Bash command`, the description, the command,
    `Do you want to proceed?`, `1. Yes` … `4. No`, `tab to amend · esc to cancel`); OSC
    7501 `blocked:kind=permission:msg=<"approve Bash: touch a.txt">`, `working` on `1`
    (the key was sent 2.5 s after the dialog drew), `done`; then `blocked` for `touch b.txt` and `idle` on Esc, b.txt not made;
    `PermissionRequest` fired with `tool_input.command` as sent. `ClaudeDialogWatch`
    gave `dialogShown`, `drawn`, then closed to `working` (Yes) and to `idle` (No) on
    both.
  - A `PermissionRequest` hook answering `{"behavior":"allow"}` after 1 s (1 run per
    build): `blocked`, `working` 1 s later, the file made, no key pressed, on both.
  - `rm -rf build` with `build/sub/x.o` there (2 runs per build): 2.1.353 adds the line
    `Runs in <launch folder>` (the path cut in the middle with `…`) under the command;
    2.1.352 has no such line. Everything else is as above: the same options, `1` removed
    the folder, the 7501 `msg` is `approve Bash: rm -rf build`, the hook's
    `tool_input.command` is `rm -rf build`. With an absolute path (`rm -rf
    <folder>/build`, 1 run per build) neither build drew the line.
  - The sandbox (`sandbox.enabled` with `autoAllowBashIfSandboxed`) and a Bash `curl` to
    `http://example.com/` (1 run per build, then 1 more pressing Ctrl+X then `d`): the
    command ran at once in the sandbox and got 403. Under the call 2.1.352 drew `Blocked
    example.com · Not on the network sandbox's allowlist · <docs link>` and `ctrl+x y to
    always allow · ctrl+x o to allow for this session`; 2.1.353 draws two lines, `╭
    Allow example.com in the sandbox?` and `╰ ctrl+x y always · ctrl+x o this session ·
    ctrl+x d deny · <docs link>`, and Ctrl+X `d` turned them into `Blocked example.com`
    and started no turn. On both builds the prompt sends no `blocked` frame (`working`
    then `done`), fires no `PermissionRequest` and no `Notification`, and stays on screen
    after Esc, so `ClaudeDialogWatch` sees no dialog and Koloft offers no answer for it,
    as before. The tool result the model gets now ends `… If you need it, end with one
    line telling them to allow it on the sandbox prompt. A message after your turn
    closes that, and a rerun asks again)`. Corrected 2026-12-22 on 2.1.353 and 2.1.355: a
    `Notification` does come, about 6 s after `Stop` (the `sandbox.filesystem.ask` bullet
    below); 2.1.352 was not run again.
  - Not probed: the prompt after auto mode blocks a command (the stand-in gives auto
    mode's check no verdict, so the block with a reason cannot be made), and
    linux-arm64 for these dialogs.
- **The Bash permission dialog and the question box read, answer and report the same on
  2.1.355 as on 2.1.353.** 2026-12-22, darwin-arm64, the setup above, three ways (default
  `tui`; `"fullscreen"`; `"fullscreen"` with the server's flags), one run each per build:
  the same words, `1` answers both, the same hooks in the same order, and OSC 7501
  `blocked:kind=permission:msg=<approve Bash: touch a.txt>` and `blocked:kind=question:msg=
  <answer: Which colour do you want? (Red · Green)>`, then `working` and `done`. 2.1.355
  on linux-arm64 (Docker, `--network none`, tmux with Koloft's `TMUX_CONF`, claude under
  `status-relay.py`), default `tui` and `"fullscreen"` with the flags, one run each: the
  same boxes, answers and reports, some `blocked` frames seen more than once outside tmux.
  In the `"fullscreen"` one claude wrote `state=clear` on `/exit` but it did not come out
  of tmux; 2.1.353 was not run there.
- **`sandbox.filesystem.ask` works on 2.1.355: a sandboxed command that touches such a path
  fails and the question waits under the ended turn, as the blocked-site one does.**
  2026-12-22, darwin-arm64, `sandbox.enabled`, `autoAllowBashIfSandboxed` and
  `"filesystem": {"ask": ["<folder>"]}`, a Bash `cat <folder>/f.txt`, 3 runs per build, and
  2 per build of the `curl` above. 2.1.353 ignores the key and read the file. On 2.1.355
  the command failed (`PostToolUseFailure`), OSC 7501 went `working`, `done` with no
  `blocked`, and the screen kept `╭ Allow this path in the sandbox? Sandboxed commands could
  then read it and change it`, the path, and `╰ ctrl+x y always · ctrl+x o this session ·
  ctrl+x d deny`. No `PermissionRequest` fired, but about 6 s after `Stop` a `Notification`
  `permission_prompt` came: `A sandboxed command needs access to a closed path`, and for
  the site, on both builds, `A sandboxed command needs network access`. Ctrl+X then `y` or
  `o` started a new turn (`UserPromptSubmit`); `d` took the question away with no hook and
  no OSC 7501 frame. Where `y` keeps its answer was not found.

## §15 The PreToolUse hook stops a tool even when permission checks are skipped

How established: 2026-10-08, CC 2.1.294, one `claude -p` run on this Mac through
Koloft's shim (an account picked by the balancer), `--dangerously-skip-permissions`,
model haiku, an empty MCP config, and a `--settings` file whose `PreToolUse` entry
(matcher `"*"`) ran a logging node script. The script printed
`{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny",
"permissionDecisionReason":"<text>"}}` for every call except a Bash command starting
with `koloft`, and printed nothing for that one. The prompt asked for a Bash
`echo x > <file>`, a Write of a second file, then Bash `koloft help`.

- **The hook ran for every tool call, and its input said `permission_mode:
  "bypassPermissions"`.**
- **A `deny` stopped the call in that mode**: neither file was written, and claude got
  the reason back as `PreToolUse:Bash hook error: <text>` and went on to the next step.
- **Printing nothing let the call run** (`koloft help` ran).
- **`permissionDecision: "allow"` runs a Bash call that would otherwise need approval.**
  2026-10-11, CC 2.1.296, `claude -p --permission-mode default`, model haiku, a temp
  folder, an empty MCP config: asked to run `touch <file>`, with no hook claude refused
  ("blocked because it needs approval") and the file was not made; with Koloft's Assist
  gate as the `PreToolUse` hook and an allow file naming `Bash(touch)`, the gate printed
  `allow` and the file was made, with no approval asked.
- **The same holds in an interactive session.** 2026-10-08, CC 2.1.294, the
  `discord-real-smoke` case for a Claude conductor: Koloft's own gate, a pty session
  with `--dangerously-skip-permissions`, asked to write a file — the file was not
  written and the transcript held `PreToolUse:<tool> hook error`. That case went with
  the gate (ADR-0029). Re-measured on 2.1.329 (2026-11-20, a python pty, a scratch
  `HOME`, a stand-in Messages API, `--dangerously-skip-permissions`, one run): a
  `PreToolUse` hook (matcher `*`) printing `deny` stopped a Bash `echo … > ran.txt`, no
  file was made, and the transcript held `PreToolUse:Bash hook error: <text>`. 2.1.329's
  change to a hook that *errors* inside Code Mode (it no longer refuses the call) does not
  touch a hook that exits 0 with `deny`; whether Code Mode is on by default was not
  probed. Rechecked 2026-12-09 on CC 2.1.339 and 2.1.340 darwin-arm64 (the TUI in a python
  pty with `pyte`, a throwaway `HOME` and `CLAUDE_CONFIG_DIR` with an `apiKeyHelper` key,
  a stand-in Messages API, `--dangerously-skip-permissions` and
  `skipDangerousModePermissionPrompt`, one run each): a `PreToolUse` hook printing `deny` stopped a Bash `touch orig.txt`, no file was
  made, and the `tool_result` was `PreToolUse:Bash hook error: probe says no`.
- **The hook's input names the transcript.** 2026-10-09, CC 2.1.295, `claude -p` with a
  `PreToolUse` hook that logged its input, asked to Write a file then Edit it: each
  input held `session_id`, `transcript_path` (absolute,
  `~/.claude/projects/<folder>/<session id>.jsonl`), `cwd`, `permission_mode`,
  `hook_event_name`, `tool_name`, `tool_input` (`file_path` absolute for Write and Edit)
  and `tool_use_id`. The auto-memory folder is `memory/` beside that transcript (seen
  for Koloft's global conductor).
- **A hook may hold the call for minutes, and a subagent's calls go through it too.**
  2026-10-19, CC 2.1.304, `claude -p` (haiku, an empty MCP config, a temp folder), a
  `PreToolUse` hook on `Bash` that slept, then exited 0 printing nothing: with no
  `timeout` key a 75 s sleep, and with `"timeout": 900` a 130 s sleep, both let the
  command run (`echo hi > out.txt` written), the turn finished normally (80 s, 135 s) and
  the reply showed nothing of the wait. A general-purpose subagent asked to run the same
  command fired the hook with `agent_id` and `agent_type` in its input; a 20 s hold there
  let it run too. The default `timeout` was not found (it is at least 75 s). Since
  2.1.304, when a PreToolUse hook times out or fails after another hook on the same call
  already denied it, the stop reason starts with that deny reason instead of the timeout
  text alone (the changelog line, about an Agent SDK callback; `strings`, 2026-10-20, not
  run).
- **A hook that cannot run lets the call through unless `onFailure: "block"` is set.**
  Since 2.1.295 a command or HTTP hook entry takes `onFailure: "continue" | "block"`,
  default `continue` (read from the 2.1.296 binary, 2026-10-11, not run): a hook that
  could not start, timed out, exited with a code other than 0 or 2, or printed invalid
  JSON is reported and the action goes ahead; with `block` it counts as exit 2 and the
  guarded tool call, permission request or prompt is blocked (a `PermissionRequest`
  gets `behavior: "deny"`). Ignored for async hooks and on Stop, SubagentStop,
  TaskCompleted and TeammateIdle. Koloft's hook entries set nothing, so a gate hook
  that fails to start fails open. The same in 2.1.299 (`strings`, 2026-10-14), plus a
  Windows-only case; the 2.1.299 changelog's "actions a plugin hook can block are
  refused when the hook cannot be handed them" is about a plugin's hooks module
  (strings keyed `tool.call`, `tool.check`, `classic.PreToolUse`), not a settings-file
  command hook.
- **Since 2.1.300 a `PreToolUse` hook's `updatedInput` is checked like Claude's own
  input** (changelog: "unknown keys are dropped, and input the tool rejects denies the
  call"; not run — Koloft's gate never rewrites input, it only allows or denies; the
  `PermissionRequest` side was run, §14).
- **A `PreToolUse` hook that rewrites a Bash command through `updatedInput` runs the
  rewritten one, on 2.1.339 and 2.1.340 alike.** 2026-12-09, darwin-arm64, the TUI, a
  stand-in Messages API: the model asked for `touch orig.txt` and the hook answered
  `permissionDecision: "allow"` with `updatedInput.command` `touch changed.txt`;
  `changed.txt` was made and `orig.txt` was not, in `default`, `acceptEdits`, `auto` and
  `--dangerously-skip-permissions`; `updatedInput` with no `permissionDecision` did the
  same in `auto`. One run per case and build. Auto mode's server-side check was not
  running (stand-in API), so this does not show the 2.1.340 fix; not probed against the
  real service. Koloft's own gate never rewrites input.
- **Since 2.1.314 a `PreToolUse` hook on matcher `Bash` also runs before the Monitor
  tool starts its command, and can deny or hold it but not allow it.** 2026-10-30, CC
  2.1.312 against 2.1.314, `claude -p` through Koloft's shim, haiku, a prompt that has
  Claude start Monitor on a short command, PreToolUse and PostToolUse hooks logging
  stdin, 8 runs. On 2.1.312 a `Bash` hook never fired for Monitor; a `*` hook fired
  with `tool_name: "Monitor"`. On 2.1.314 the `Bash` hook fires with `tool_name:
  "Bash"` and `tool_input: {command, description}` (no `timeout_ms`), while the `*`
  hook still sees `Monitor`. A deny stops it, reported as `PreToolUse:Monitor hook
  error: <reason>`; an allow under `--permission-mode default` is ignored (the call
  still needed approval); an 8 s sleep started the monitor 8 s late, then it ran.
  `PostToolUse` on `Bash` still does not fire for Monitor. `stale_pr_status` never sees
  a Monitor. Not run: the interactive TUI, a subagent's Monitor.
- **The transcript record of a call a `PreToolUse` hook denied is unchanged on
  2.1.314**: a `tool_result` `{type, content: "PreToolUse:<tool> hook error: <reason>",
  is_error: true, tool_use_id}` with `toolDenialKind: "permission-rule"` beside it, the
  same keys as on 2.1.312 (2026-10-30, `claude -p`, one run per build).
- **`PostToolUseFailure` is a settings hook event next to `PostToolUse`** in 2.1.314
  (2026-10-30, `strings` on the binary: the settings hook list starts `PreToolUse,
  PostToolUse, PostToolUseFailure, PostToolBatch, …`, and its hooks run per tool with
  hook names `PostToolUseFailure:<tool>`). Koloft's look at the folder after a shell
  command listens on both, and the second of the two finds no saved "before" look. The
  same day, one `claude -p` run (2.1.314, haiku, through Koloft's shim,
  `--dangerously-skip-permissions`, Koloft's tab settings, a fresh git folder) ran Bash
  `printf x > made.txt`, then `printf y > failed.txt; exit 3`: the status log got one
  `shell-wrote` line for each file, the failed call's included, and no saved look was
  left behind. Which of the two events the failed call fired was not looked at.
- **2.1.351's new refusals of a deferred call do not reach Koloft.** 2026-12-17,
  `strings` beside 2.1.348: new in 2.1.351 are "A PreToolUse hook deferred this call, but
  another call from the same response is already waiting.", "returned
  permissionDecision=defer for one of several calls in a message, so the call is
  refused" and "a PreToolUse hook rewrote the input; the rewrite is discarded and the
  call refused" (the 2.1.349 changelog's fixes for `-p` and SDK sessions). Koloft's only
  `PreToolUse` hook, `shell-before`, writes its look at the folder to a file and prints
  nothing, so it never defers or rewrites a call (`claudeHooks.ts`, read from the code).

## §16 `claude --version` and `claude update`

How established: 2026-10-08 on this Mac, each run in a fresh temporary `HOME` with
stdin closed. A native install of 2.1.250 (`bash install.sh 2.1.250`, §10), and an npm
one (`npm install -g @anthropic-ai/claude-code@2.1.250` into a user-writable prefix).

- **`claude --version` prints `2.1.294 (Claude Code)`** — the version first, then a
  space — and returns at once (`time` shows 0.00 s native, 0.12 s for the npm install),
  so a check on every launch costs next to nothing. The same shape on 2.1.296
  (`2.1.296 (Claude Code)`, the darwin-arm64 download, 2026-10-11), 2.1.299
  (`2.1.299 (Claude Code)`, 2026-10-14), 2.1.300 (`2.1.300 (Claude Code)`,
  2026-10-15), 2.1.301 (`2.1.301 (Claude Code)`, 2026-10-16), 2.1.302 (`2.1.302
  (Claude Code)`, 2026-10-17), 2.1.303 (`2.1.303 (Claude Code)`, 2026-10-19),
  2.1.304 (`2.1.304 (Claude Code)`, 2026-10-20), 2.1.306 (`2.1.306 (Claude Code)`,
  2026-10-21), 2.1.308 (`2.1.308 (Claude Code)`, 2026-10-22), 2.1.309 (`2.1.309
  (Claude Code)`, 2026-10-23), 2.1.310 (`2.1.310 (Claude Code)`, 2026-10-25; its
  `--help` byte-identical to 2.1.309's) and 2.1.311 (`2.1.311 (Claude Code)`,
  2026-10-27; its `--help` differs from 2.1.310's only in the wording of `purge`'s line,
  no flag or command added or gone) and 2.1.312 (`2.1.312 (Claude Code)`, 2026-10-28;
  its `--help` and the `agents`, `attach`, `daemon`, `mcp`, `mcp add`, `respawn` and
  `self-hosted-runner` helps byte-identical to 2.1.311's) and 2.1.314 (`2.1.314 (Claude
  Code)`, 2026-10-30; its `--help` differs from 2.1.312's only in the wording of
  `auto-mode`'s line, and the same seven subcommand helps are byte-identical; 2.1.313
  has no changelog section and was not downloaded) and 2.1.316 (`2.1.316 (Claude
  Code)`, 2026-10-31; its `--help` and the same seven subcommand helps, plus `auth`,
  `update` and `project`, byte-identical to 2.1.314's; 2.1.315 has no changelog
  section and was not downloaded) and 2.1.317 (`2.1.317 (Claude Code)`, 2026-11-03;
  its `--help` and the nine subcommand helps above other than `self-hosted-runner`
  byte-identical to 2.1.316's; `self-hosted-runner --help` adds one sentence, wrapped
  over three lines, under
  `--trust-workspace`: "A session that the server starts without the repository's own
  settings gets no workspace trust, as with false, whatever this flag says.") and
  2.1.318 (`2.1.318 (Claude Code)`, 2026-11-04; its `--help`, the same nine subcommand
  helps and `auth status --help` byte-identical to 2.1.317's; `self-hosted-runner
  --help` rewords `--release-idle-session-min`, `--hold-idle-file` and `--max-hold-min`,
  no flag added or gone) and 2.1.319 (`2.1.319 (Claude Code)`, 2026-11-07; its
  `--help`, the same subcommand helps and `auth status --help` byte-identical to
  2.1.318's; `self-hosted-runner --help` adds "Refuses to start unless --capacity is 1,
  git is 2.32 or newer, …" under `--use-anthropic-git-proxy` and "Refuses to start if
  git cannot be run or reports a version older than 2.34" under `--configure-git`, no
  flag added or gone) and 2.1.325 (`2.1.325 (Claude Code)`, 2026-11-14; its `--help`,
  `--help-all` and every listed subcommand's `--help` byte-identical to 2.1.323's, run
  in a scratch `HOME`, the same subcommands `agents attach auth auto-mode doctor gateway
  import install logs mcp plugin purge respawn rm setup-token stop ultrareview update`;
  the only new command is the hidden `worktree-hook` — "Run the WorktreeCreate or
  WorktreeRemove hooks for the current directory and report as JSON (used by Claude
  Desktop)", flags `--json --event create|remove --name --path --trusted-folder`,
  refusing with `stdout_is_tty` or `spawned_by_session` — the `.command("…")` names in
  `strings` going from 57 to 58 on darwin-arm64 and linux-arm64; 2.1.324 has no
  changelog section and was not downloaded) and 2.1.327 (`2.1.327 (Claude Code)`,
  2026-11-18, beside 2.1.325 in a scratch `HOME`: `--help` reworded, no flag added or
  gone; `mcp --help` lets `add-json` read `-`; `agents` and `install` help reworded;
  `auth`, `update`, `plugin` and `doctor` help byte-identical; `auth status` and `mcp
  list` the same output apart from paths; `claude update` itself not run).
  The 2.1.317 changelog's fix for `claude auth status` "exiting before a slow token
  refresh was saved" does not show through the names above: `waitForOAuthRefresh` and
  `drainAll` appear 11 and 3 times in both 2.1.316's and 2.1.317's `strings`
  (2026-11-03); what changed is not read. 2.1.318 holds them 13 and 3 times
  (darwin-arm64 and linux-arm64, 2026-11-04): it adds a mode that waits for the refresh
  up to a deadline (`exitWaitsForOAuthRefreshUntilDeadline`), off by default, and with it
  off the exit reads as before (`strings`, not run: inferred, not checked); 2.1.319
  holds them 13 and 3 times and the deadline mode twice, as 2.1.318 does (darwin-arm64
  and linux-arm64, 2026-11-07). That the
  `--version` the shim runs
  before each launch exits the same way is inferred, not checked.
  **2.1.303 differs from 2.1.302 only in a built-in deny list of four root
  certificates** checked as the TLS trust store loads (the runtime's roots, the system
  store and `NODE_EXTRA_CA_CERTS`; `strings -n 6` set diffs, 2026-10-19: beside the
  version, build-time and commit stamps, the added strings are four certificate/key
  SHA-256 pairs, the "ignored … NODE_EXTRA_CA_CERTS" warnings and one "No root
  certificates are left to trust" error; nothing Koloft reads changed, and the changelog
  says only "Bug fixes and reliability improvements"). **Since 2.1.301 a
  short command's exit waits for a login refresh that is in flight** (`strings`,
  2026-10-16, not run: the exit helper the subcommands share gained
  `waitForOAuthRefresh`, default on; the headless exit passes it off), the fix the
  changelog names for "sign-outs after a short command such as `claude auth status`
  exited in the middle of a token refresh" — `claude --version`, which Koloft's shim runs
  before every launch, is such a command. **Since 2.1.302 the same exit helper also
  waits up to 2 s for the queued settings and config writes to drain** (`strings`,
  2026-10-17, not run: `await je(iO(), 2000)` where `iO` is the write queues' `drainAll`,
  the same helper in 2.1.303 with the 2000 behind a constant, 2026-10-19, and in 2.1.304,
  2026-10-20; 2.1.306's strings hold `waitForOAuthRefresh` and `drainAll` as often as
  2.1.304's, 2026-10-21, and 2.1.308's as 2.1.306's, with the same helper once minified
  names are evened out, 2026-10-22, and 2.1.309's as 2.1.308's, 2026-10-23;
  the changelog's fix for subcommands "exiting before a queued settings or config write
  finished"); which subcommands reach that helper was not read.
- **A downloaded binary updates itself into its `HOME`, not in place.** A 2.1.296
  scratch copy run with a scratch `HOME` printed "✔ Update installed" during a session
  and put the new version under that `HOME`'s `.local/share/claude/versions/`; the copy
  it was started from stayed 2.1.296 and `~/.local/share/claude` was untouched.
  `DISABLE_AUTOUPDATER=1` in the env stopped it (2026-10-14, pty probes of §1).
- **`claude update` asks nothing and exits 0.** Native: 2.1.250 → 2.1.294; the
  `~/.local/bin/claude` link moves to `versions/2.1.294` and `versions/2.1.250` stays,
  so a session already running on the old file keeps going. npm: 2.1.250 → **2.1.293**,
  one behind the native channel that day, after printing "npm global folder isn't
  writable" and then updating anyway. With an npm prefix that really needs `sudo`, the
  update failing is inferred, not checked. A Homebrew install was not run.
- **`claude update` where it cannot help.** 2026-12-25, linux-arm64, native installs in the e2e
  SSH lab image, stdin closed, one run each. `stable` was at 2.1.352 on npm, the download host
  and the Homebrew cask, `latest` at 2.1.358.
  - 2.1.352 with `autoUpdatesChannel` `stable`: "Claude Code is up to date (2.1.352)", exit 0,
    under 1 s. On `latest`: 2.1.358, 3 s.
  - `DISABLE_UPDATES=1`: "Updates are disabled by your administrator", exit 0, at once.
  - No network: exit 1 after 2 s. `downloads.claude.ai` at an address that never answers: exit 1
    after 92 s, three tries, on 2.1.293 and 2.1.352 alike. Koloft gives a scheduled start
    5 min (`A_RUN_THAT_CHECKS_OUT_A_HUGE_REPO_STARTS_WITHIN_MS`) and a resumed tab 30 s
    (`RESUMED_TAB_READY_MS`).
  - A npm install (`npm install -g`, 2.1.352 → 2.1.358, in Docker): 6 s, and for 5 of them there is
    no `claude` at its path, then one that does not run yet.
  - Its terminal closing ends `claude update`, a `trap '' HUP` before it or not. On the npm install
    that left no `claude` for good. Started in a process group of its own (`set -m`, bash and dash),
    it went on and finished.
  - A Homebrew install was not run.
- **Version cleanup keeps every version a running claude still uses.** It lists only
  `~/.local/share/claude/versions` (plus its staging and lock folders) and keeps the
  running `execPath`, the version the launch link points at, every version with a live
  `locks/<version>@<pid>.lock`, and the 2 newest by mtime; it never reaches `~/.koloft`.
  Since 2.1.318 a lock whose pid answers `EPERM` (another user's process) counts as
  live, where 2.1.317 called it dead. (`strings`, darwin-arm64 and linux-arm64,
  2026-11-04, not run: inferred, not checked; 2.1.319 the same, its cleanup code
  identical to 2.1.318's once short names are evened out, 2026-11-07.)
- **The oldest version Koloft's code leans on is 2.1.259**: concurrent sessions stop
  reverting each other's `~/.claude.json` writes from then on (§2), which the folder
  trust written before each launch needs; `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` (§7) needs
  2.1.257. The release that added `--name`, `--effort`, `--plugin-dir`, the §11 session
  registry or the `PermissionRequest` hook is not recorded here; that all predate
  2.1.259 is inferred, not checked.
- **The minimum is 2.1.293, the newest every channel offered on 2026-10-08**
  (`downloads.claude.ai/claude-code-releases/latest` said 2.1.294; npm dist-tags said
  `latest` 2.1.293, `next` 2.1.294, `stable` 2.1.285). A minimum above npm's `latest`
  would leave an npm install that `claude update` cannot lift to it. On 2026-10-11 both
  channels offered 2.1.296 (`latest` and `next` 2.1.296, `stable` 2.1.287); on
  2026-10-14 both offered 2.1.299 (`latest` and `next` 2.1.299, `stable` 2.1.287); on
  2026-10-15 both offered 2.1.300 (`latest` and `next` 2.1.300, `stable` 2.1.292); on
  2026-10-16 both offered 2.1.301 (`latest` and `next` 2.1.301, `stable` 2.1.292); on
  2026-10-17 both offered 2.1.302 (`latest` and `next` 2.1.302, `stable` 2.1.292); on
  2026-10-19 both offered 2.1.303 (`latest` and `next` 2.1.303, `stable` 2.1.292; the
  download host has `latest` and `stable` files but no `next`, which answers
  `NoSuchKey` — `next` is npm's tag only); on 2026-10-20 every channel offered 2.1.304
  (npm `latest`, `next` and `stable`, and the download host's `latest` and `stable`);
  on 2026-10-21 npm `latest` and `next` and the download host's `latest` offered
  2.1.306, and npm's and the download host's `stable` 2.1.304; on 2026-10-22 every
  channel offered 2.1.308 (npm `latest`, `next` and `stable`, and the download host's
  `latest` and `stable`); on 2026-10-23 npm `latest` and `next` and the download host's
  `latest` offered 2.1.309, and npm's and the download host's `stable` 2.1.308; on
  2026-10-25 npm `latest` and `next` and the download host's `latest` offered 2.1.310,
  and npm's and the download host's `stable` still 2.1.308; on 2026-10-27 npm `latest`
  and `next` and the download host's `latest` offered 2.1.311, `stable` still 2.1.308;
  on 2026-10-28 npm `latest` and `next` and the download host's `latest` offered
  2.1.312, `stable` still 2.1.308; on 2026-10-30 npm `latest` and `next` and the
  download host's `latest` offered 2.1.314, npm's and the download host's `stable` still
  2.1.308; on 2026-10-31 npm `latest` and `next` and the download host's `latest`
  offered 2.1.316, and npm's and the download host's `stable` had moved to 2.1.309;
  on 2026-11-03 npm `latest` and `next` and the download host's `latest` offered
  2.1.317, and npm's and the download host's `stable` had moved to 2.1.311; on
  2026-11-04 npm `latest` and `next` and the download host's `latest` offered 2.1.318,
  and npm's and the download host's `stable` were still 2.1.311; on 2026-11-07 npm
  `latest` and `next` and the download host's `latest` offered 2.1.319, and npm's and
  the download host's `stable` were still 2.1.311.
- **One version's binary for one platform sits at
  `downloads.claude.ai/claude-code-releases/<version>/<platform>/claude`**, platform as
  in `linux-arm64`: on 2026-10-12 `2.1.296/linux-arm64/claude` answered 200 with
  256,434,168 bytes, and that file ran as the remote `claude` in the Docker SSH lab
  (aarch64); on 2026-10-14 `2.1.299/linux-arm64/claude` answered 200 with 264,626,168
  bytes; on 2026-10-15 `2.1.300/linux-arm64/claude` with 266,264,568 bytes, and on
  2026-10-16 `2.1.301/linux-arm64/claude` with 267,247,608 bytes, and on 2026-10-17
  `2.1.302/linux-arm64/claude` with 285,335,616 bytes, and on 2026-10-19
  `2.1.303/linux-arm64/claude` with the same 285,335,616 bytes (a different file: its
  ETag and last-modified differ, and its `strings` hold `2.1.303` and no `2.1.302`, so
  a byte count alone cannot tell two builds apart), and on 2026-10-20
  `2.1.304/linux-arm64/claude` with 288,612,536 bytes, and on 2026-10-21
  `2.1.306/linux-arm64/claude` with 290,447,544 bytes (its ETag is the file's MD5, and
  its strings stamp `2.1.306` only), and on 2026-10-22 `2.1.308/linux-arm64/claude` with
  292,085,944 bytes (ETag the file's MD5 again, strings stamp `2.1.308` only), and on
  2026-10-23 `2.1.309/linux-arm64/claude` with 293,331,128 bytes (ETag the file's MD5,
  strings stamp `2.1.309` only), and on 2026-10-25 `2.1.310/linux-arm64/claude` with
  291,496,120 bytes (ETag the file's MD5, strings stamp `2.1.310` only), and on
  2026-10-27 `2.1.311/linux-arm64/claude` with 293,658,808 bytes (ETag the file's MD5),
  and on 2026-10-28 `2.1.312/linux-arm64/claude` with 293,462,200 bytes (ETag the
  file's MD5, strings stamp `2.1.312` only), and on 2026-10-30
  `2.1.314/linux-arm64/claude` with 297,067,016 bytes (ETag the file's MD5), and on
  2026-10-31 `2.1.316/linux-arm64/claude` with 328,459,544 bytes (ETag the file's MD5,
  strings stamp `2.1.316`), and on 2026-11-03 `2.1.317/linux-arm64/claude` with
  331,212,056 bytes (ETag the file's MD5, strings stamp `2.1.317`), and on 2026-11-04
  `2.1.318/linux-arm64/claude` with 337,438,136 bytes (ETag the file's MD5, strings
  stamp `2.1.318` only), and on 2026-11-07 `2.1.319/linux-arm64/claude` with
  339,797,432 bytes (ETag the file's MD5, strings stamp `2.1.319` only) — each ran as
  the lab's remote `claude`. `linux-x64` is inferred from the same shape, not checked.
- **2.1.339 prints `2.1.339 (Claude Code)` and, on Linux, will not start under a 512 KiB
  stack limit.** 2026-12-08, the linux-arm64 builds in the e2e SSH lab image, user
  `node`, `ulimit -s 512`, one run each: `claude --version` printed `2.1.337 (Claude
  Code)` on 2.1.337 and exited 1 on 2.1.339 with `RangeError: Maximum call stack size
  exceeded.` and `Bun v1.4.6 (Linux arm64)`, before printing anything. With the image's
  default limit, 2.1.339 printed `2.1.339 (Claude Code)`. The changelog: "Changed the
  binaries for every platform to be compiled ahead of time; they ignore `BUN_INSPECT` and
  most `BUN_OPTIONS` flags, and on Linux and macOS need a stack limit of at least 540
  KB". Koloft sets neither variable nor a stack limit. Its version check before a launch
  (`ensureMinimumFn` in `src/main/cliMinimums.ts`) drops `--version`'s stderr and lets an
  empty version through, so on a machine whose login sets a smaller limit the check says
  nothing and the error shows when `claude` itself starts in the tab (read from the code,
  not run). macOS under a small limit was not run. Rechecked 2026-12-09 on CC 2.1.340: on
  darwin-arm64 in a throwaway `HOME`, `--version` and `-v` printed `2.1.340 (Claude
  Code)` and exited 0 with stderr empty; on linux-arm64 in the e2e SSH lab image
  `--version` printed `2.1.340 (Claude Code)` (`-v` and the exit code not captured
  there). The stack-limit line was not rechecked. Rechecked 2026-12-10 on CC 2.1.341:
  darwin-arm64 (beside 2.1.340) and linux-arm64 (the e2e SSH lab image, `--network none`,
  user `node`) both printed `2.1.341 (Claude Code)` for `--version` and `-v` and exited 0;
  the Mac's stderr was empty. `update` and `doctor` were not run (the changelog's hang
  fix needs an npm or git that does not answer). Rechecked 2026-12-11 on CC 2.1.345:
  darwin-arm64 (beside 2.1.341, a throwaway `HOME`) printed `2.1.345 (Claude Code)` for
  `--version` and `-v`, exit 0, stderr empty; linux-arm64 (Docker `--network none`, user
  `node`) printed the same for `--version`, exit 0.
  Rechecked 2026-12-12 on CC 2.1.346: darwin-arm64 printed `2.1.346 (Claude Code)` for
  `--version` and `-v`, exit 0, stderr empty; linux-arm64 (Docker `--network none`, user
  `node`, `node:22-bookworm-slim`) printed the same for `--version`, exit 0. The 2.1.346
  changelog's npm 12 change (exit status 126 when npm skipped the install script) was
  not run: Koloft installs with `https://claude.ai/install.sh`; on such an npm install
  `ensure_claude_minimum` would read no version and let the session start, which would
  then print claude's own message (inferred, not checked).
  Rechecked 2026-12-15 on CC 2.1.347: darwin-arm64 printed `2.1.347 (Claude Code)` for
  `--version` and `-v`; linux-arm64 (Docker `--network none`, user `node`,
  `node:22-bookworm-slim`) printed the same for `--version`, exit 0, `claude -p hello`
  against a stand-in API exited 0, and an HTML 403 printed `API Error: 403 Forbidden`,
  exit 1.
  Rechecked 2026-12-16 on CC 2.1.348: darwin-arm64 (beside 2.1.347, a throwaway `HOME`)
  printed `2.1.348 (Claude Code)` for `--version` and `-v`, exit 0, stderr empty;
  linux-arm64 (Docker `--network none`, user `node`, `node:22-bookworm-slim`) printed the
  same for `--version`.
  Rechecked 2026-12-17 on CC 2.1.351: darwin-arm64 (beside 2.1.348, a throwaway `HOME`)
  printed `2.1.351 (Claude Code)` for `--version` and `-v`, exit 0, stderr empty;
  linux-arm64 (Docker `--network none`, user `node`, `node:22-bookworm-slim`) printed the
  same for `--version`.
  Rechecked 2026-12-18 on CC 2.1.352: darwin-arm64 (beside 2.1.351, which printed `2.1.351
  (Claude Code)`) printed `2.1.352 (Claude Code)` for `--version` and `-v`; linux-arm64
  (Docker `--network none`, user `node`, `node:22-bookworm-slim`) printed the same for
  `--version`.
  Rechecked 2026-12-19 on CC 2.1.353: darwin-arm64 (beside 2.1.352, which printed `2.1.352
  (Claude Code)`, a throwaway `HOME`) printed `2.1.353 (Claude Code)` for `--version` and
  `-v`, exit 0, stderr empty; linux-arm64 was not run. `claude update` was not run. The
  2.1.353 changelog's "native installs, from January 6, 2027, to stay on their version when
  a release channel moves back to a release before 2.1.353" cannot take a machine below
  Koloft's minimum (`MIN_CLAUDE_VERSION` 2.1.293 in `claudeMinimum.ts`), the only case where
  Koloft runs `claude update` (read from the code).
  Rechecked 2026-12-22 on CC 2.1.355: darwin-arm64 (beside 2.1.353, a throwaway `HOME`)
  printed `2.1.355 (Claude Code)` for `--version` and `-v`, exit 0, stderr empty;
  linux-arm64 (Docker `--network none`, user `node`, `node:22-bookworm-slim`) printed the
  same for `--version`. `claude update` was not run. The 2.1.354 changelog's fix for npm
  updates failing "when the home folder's path has a backslash (regression in 2.1.353)" does
  not reach Koloft's own update: it runs only for a claude older than 2.1.293, whose own
  updater then does the work. The new npm 7 minimum is for plugins installed from npm;
  Koloft passes its plugins as folders with `--plugin-dir` (both read from the code).
  Rechecked 2026-12-23 on CC 2.1.357: darwin-arm64 (beside 2.1.355, a throwaway `HOME`)
  printed `2.1.357 (Claude Code)` for `--version` and `-v`, exit 0, stderr empty;
  linux-arm64 (Docker `--network none`, user `node`, `node:22-bookworm`) printed the same
  for `--version`. `claude update` was not run.
  The same on 2026-12-24 with CC 2.1.358 beside 2.1.357.

## §17 The UserPromptSubmit hook adds text beside every prompt

How established: 2026-10-08, CC 2.1.294, on this Mac, model haiku, an empty MCP config,
and a `--settings` file whose `UserPromptSubmit` entry ran a script that printed
`{"hookSpecificOutput":{"hookEventName":"UserPromptSubmit","additionalContext":"<text>"}}`
where `<text>` held a made-up word. Run as `claude -p`, and as an interactive claude in
a pty (Koloft's `KOLOFT_HOOK_SETTINGS` and the inherited `CLAUDE_CODE_CHILD_SESSION`
unset), its prompt both typed and given as the launch argument.

- **The text reaches the model on that turn**: asked for the word, it said it back, in
  `-p` and in the interactive session (transcript `entrypoint: "cli"`).
- **It lands in the transcript as its own record**, not inside the user message:
  `{"type":"attachment","attachment":{"type":"hook_additional_context","content":["<text>"],
  "hookName":"UserPromptSubmit","hookEvent":"UserPromptSubmit",…},"rendered":[{"content":
  "<system-reminder>\nUserPromptSubmit hook additional context: <text>\n</system-reminder>"}],
  "renderedRole":"system"}`, written right after the prompt.
- **In the API request it is a `{role: "system"}` entry inside `messages`** for a pinned
  `gw-model` or `claude-opus-5-5`, and a `<system-reminder>` block in the user message
  for `claude-sonnet-4-5` or after a gateway refused system entries (2026-10-25, CC
  2.1.310, fake API; §7).
- **The interactive screen does not show the text.** While the hook runs, the spinner line
  reads `(running UserPromptSubmit hook · 0s)`; after that only the prompt and the reply
  are drawn.
- **A custom slash command fires the hook once, with `prompt` holding the typed
  `/<name>`, not the command's body, and the hook's text still reaches the model.**
  2026-10-14, CC 2.1.296 and 2.1.299 alike (the 2.1.299 changelog says the hook now runs
  before a skill or custom command expands), interactive claude in a pty through
  Koloft's shim, haiku, a scratch `CLAUDE_CONFIG_DIR` holding `commands/probe-cmd.md`:
  `/probe-cmd` typed, Esc to close the menu, Enter. The hook's input held
  `"prompt":"/probe-cmd"` and the same keys as a typed prompt (`session_id,
  transcript_path, cwd, scratchpad_dir, prompt_id, permission_mode, hook_event_name,
  prompt`); the reply held the hook's word. The turn's records, in order:
  `file-history-snapshot`; the `user` record `<command-message>probe-cmd</command-message>
  <command-name>/probe-cmd</command-name>` (`origin.kind` `human`); the body as a `user`
  `isMeta` record; an `attachment` `command_permissions` (`allowedTools: []`); the
  `hook_additional_context` attachment; the reply. A hook that blocks a command whose
  body runs a shell line was not run.
- **`/plan` fires no `UserPromptSubmit`, and `/plan` sent while that hook runs ran once
  on 2.1.345 and 2.1.346 alike.** 2026-12-12, CC 2.1.346 beside 2.1.345, darwin-arm64,
  the TUI in a python pty, a stand-in API, a `UserPromptSubmit` hook in a `--settings`
  file that sleeps 4 s, one run per order per build. A prompt, then `/plan` 1 s later
  while its hook slept: the turn ended, then one `Turned on plan mode`, on both. `/plan`
  first, then a prompt 1 s later: one `Turned on plan mode`, the hook fired once (for the
  prompt), on both. So the case the 2.1.346 changelog fixes ("built-in commands such as
  `/plan` and `/goal` running twice when a new message interrupts a `UserPromptSubmit`
  hook") was not reproduced these two ways.
- **Since 2.1.348 the hook's input lists the pictures and documents sent with the
  prompt.** 2026-12-16, beside 2.1.347, darwin-arm64, the session of the §1 bullet for
  2.1.348 (a bracketed paste of an absolute PNG path, shown as `[Image #1]`) and one
  `-p --input-format stream-json` run whose message held an image block and a PDF block.
  2.1.348 adds, after `prompt`, `"attachments": [{"type": "image", "media_type":
  "image/png", "file_path": "<HOME>/.claude/projects/<slug>/<session id>/tool-results/
  image-<sha256>.png"}, {"type": "document", "media_type": "application/pdf"}]`: a path
  for each picture, none for a document. `prompt` still reads `[Image #1] …`. The PNG copy
  is new in 2.1.348 and was still on disk after the session ended; 2.1.347 sends no
  `attachments` and writes no copy. Koloft's hook script (`writeClaudeHookScript`), fed
  the captured input of each build, and the 2.1.348 input with `attachments` taken out or
  put first, quoted the same prompt and wrote the same status line each time.
- **Text after a `/<skill>` line in a first prompt is argument text and breaks skills that
  read their arguments; the same text from the hook does not.** 2026-12-23, CC 2.1.357
  linux-arm64 (npm), Docker `--network none`, a plain user, interactive in a python pty, a
  scratch `HOME`, a stand-in Messages API logging each request, `--dangerously-skip-permissions
  -- "<prompt>"`, one run each. "Handover" is Koloft's text for a session another one started.
  - `/<skill> …`, blank line, handover: the body was sent, with the handover in
    `<command-args>`, `$ARGUMENTS`, and any `$N` or named argument past the words given
    (`$target` read `Koloft`). `/code-review high` and `/simplify` sent ``Review target:
    `Koloft started you because …` ``. A body line `` !`echo got $ARGUMENTS` `` ran the handover
    as shell: a syntax error on screen, and no request at all.
  - `/<skill> …` alone, the handover as `UserPromptSubmit` `additionalContext`: the arguments
    held only the words given for every one of these, also for `/init`, `/plan <words>` and a
    skill with `disable-model-invocation: true`; the handover came right after the skill's
    body, in a `system` message. The same through Koloft's own hook script (3 prompts).
  - Handover, blank line, `/<skill> …`: as text, no body, plus a system line telling the model
    to call the Skill tool if it is asked to; a `disable-model-invocation` skill gets that line too.
  - A first word that is a path (`/etc/hostname …`, `/tmp/no/such.txt …`) went as plain text.
    `/nosuch do X` as a first prompt started no turn: no request, no `UserPromptSubmit`, and
    two `system`/`informational` records, `Unknown command: /nosuch` (`/foo is broken` gave
    `Unknown command: /foo. Did you mean /loop?`) and `Args from unknown skill: do X`. The same
    words then written to its messaging socket (§13) began a turn as plain text, and that
    prompt's hook gave the handover beside them.
  - Built-ins with words after them (`/status is wrong, find out why and fix it`), as a first
    prompt: `add-dir`, `agents`, `bug`, `clear`, `color`, `compact`, `config`, `context`,
    `copy`, `diff`, `effort`, `export`, `feedback`, `mcp`, `model`, `rename` and `resume` began
    no turn and left a `<local-command-stdout>` (empty for `/clear`) or
    `<local-command-stderr>` (`/compact`) record; so did a `user-invocable: false` skill. The
    same words over the socket then reached the model (tried for seven of them and the skill).
    `/model <words>` also saved the words as the default model. `btw`, `cost`, `exit`, `fast`,
    `help`, `hooks`, `ide`, `login`, `logout`, `memory`, `permissions`, `plugin`,
    `privacy-settings`, `release-notes`, `rewind`, `skills`, `stats`, `status`, `tasks`,
    `theme`, `upgrade` and `usage` fired no hook and left no such record. `/doctor` began a turn.
  - `/plan <words>`, `/goal <words>`, `/code-review high` and `/security-review` leave such a
    record too, but 0.07-0.17 s after their `UserPromptSubmit`; `/loop`, `/init` and
    `/simplify` leave none.
  - That text too is cut past 10,000 characters: 10,000 went whole, 10,001 became the
    `<persisted-output>` note of §13.
  - Whether a model then sends its result back was not run on the real CLI. Copied by hand into
    the prompt of a Claude Code subagent: the handover after the skill's body, 3 of 3 ran
    `koloft session send`; before it, as a `SessionStart` hook's text lands, 1 of 2. On 2.1.322
    with real models, the `SessionStart` place gave 0 of 2.
- **`additionalContext` from `UserPromptSubmit` reaches the model whole up to 10,000
  UTF-16 units**, the limit of a `SessionStart` hook (§13). 2026-12-22, CC 2.1.356
  darwin-arm64, `claude -p` with a scratch `HOME` and a stand-in Messages API saving each
  request, texts with marker words at both ends: 9,999 and 10,000 units were in the
  request whole; from 10,001 on the request held a preview and the path of a file CC had
  saved the whole text in. One run per length.

## §18 A bracketed paste lands in the input box unsent

How established: first from the issue #4 design round's probe notes (CC 2.1.287, real
claude in a pty, early October 2026; a second reader re-ran them then). Re-run on
2026-10-08 with Claude Code 2.1.294 through Koloft's own ✎ comment, on this Mac and, as
linux-arm64, on a Docker lab machine reached over real ssh into tmux 3.3a: one write of
8 lines with 7 LFs (Mac) or 10 lines with 9 LFs (lab) inside the markers, a 5 s wait,
then one CR written to the tab. Established by `agent-tools-real-smoke.spec.ts` › "a
real Claude Code holds the hunk comment in its input box unsent, and the next Enter
sends path, diff fence, hunk and note as one message" (4 runs) and
`remote-ssh-lab.spec.ts` › "E-SSH-10: ✎ comment on a remote Changes hunk reaches a REAL
claude on the machine through ssh and tmux …" (3 runs; one of them failed only on an
earlier assertion that the model obey the note, the paste facts held in all three).
Both passed again on 2.1.296 (Mac, and linux-arm64 in the lab), 2026-10-11, on
2.1.299, 2026-10-14, on 2.1.300, 2026-10-15, and on 2.1.301, 2026-10-16.

- **claude turns bracketed paste on at startup** (it writes `ESC[?2004h`; 2.1.287 notes).
- **A write wrapped in `ESC[200~` … `ESC[201~` lands as one block and is not sent.** On
  2.1.287, 7 lines and 85 lines each showed as one `[Pasted text #1 +N lines]` in the
  input box. On 2.1.294, the paste showed as `[Pasted text #1 +7 lines]` (`+9 lines` on
  the lab machine), one per LF, and 5 s later the transcript still held no user message:
  LF inside the markers sends nothing.
- **The next CR sends it as one user message.** The transcript's `user` record has a
  string `content` with the paste wrapped in tags:
  `\n\n<pasted_content id="<4 hex>">\n<the pasted text>\n</pasted_content id="<4 hex>">\n`.
  Still so on 2.1.327 and 2.1.328 with `ANTHROPIC_BASE_URL` set (2026-11-19, a pty against
  a stand-in API, 1 run each; a paste cut in two halves 0.5 s apart stayed one block,
  5 runs on 2.1.328, 3 on 2.1.327), and on both builds that request's system prompt held
  "Text inside <pasted_content> tags was pasted into the message by the user from
  somewhere else …". Under `claude -p` against the same kind of stand-in, every 2.1.328
  request held that line and no 2.1.327 request did (1 run each); a request with no
  paste in the interactive TUI was not checked. Still so on 2.1.332 (2026-11-25, a
  python pty with `pyte` against a stand-in API, 2 runs): an 8-line paste in Koloft's
  shape whose last line was `Picture: shots/a.png` showed `[Pasted text #1 +9 lines]`,
  no request came in 5 s, and the CR sent one message with the paste in
  `<pasted_content>` tags.
- **A paste that is only a relative picture path or a picture link swallowed an Enter
  sent right after it on 2.1.331, not on 2.1.332.** 2026-11-25, a python pty with
  `pyte`, a stand-in Messages API, a scratch `HOME`: a bracketed paste holding only
  `shots/x.png` (present or missing) or `https://example.com/u.png`, with or without a
  leading `\n\n`, then CR 0.02 s later: on 2.1.331 the first CR left the path in the box
  and a second CR sent it (12 of 12); on 2.1.332 the first CR sent it (12 of 12). With
  CR 0.3 s later (`SUBMIT_AFTER_TEXT_MS`) both builds sent at the first CR (10 of 10
  each), and a path inside a sentence never held the CR (15 of 15 each). On both builds
  a paste holding only an absolute path to an existing PNG became `[Image #N]` plus an
  image block, even with the leading `\n\n` (4 of 4); relative paths and links stayed
  text. A paste Koloft makes never holds a path alone.
- **The model may not take words inside a paste as the person's own.** Asked inside the
  paste to reply with one word, it did in 4 of 7 runs; in the other 3 it said the line
  "came from the pasted text and not from you" and did not act on it.
- **Text typed right after the paste's `ESC[201~` stays outside the tags**, after
  `</pasted_content …>\n\n`, and the model took it as the person's words: it replied the
  one word asked for in 11 of 11 runs. Measured 2026-10-08, CC 2.1.294, a python `pty`
  probe in a scratch `HOME` (only `.claude.json` with trust and onboarding, auth in
  `CLAUDE_CODE_OAUTH_TOKEN`): the paste, then the note in the same write, in one write
  0.3 s later, or in pieces; then a CR 4 s later.
- **One raw write longer than about 800 bytes is taken as a second paste**, wrapped in its
  own tags and shown as `[Pasted text #2]`: a 900-byte piece did that. Pieces of 512
  bytes 10 ms apart, and of 128 characters 0.3 s apart, stayed typed text. All three
  held on 2.1.327 and 2.1.328 (2026-11-19, a python pty on this Mac, a stand-in API, 3
  runs each, 5 for the 900-byte write on 2.1.328).
- **A 1,150-byte raw write on this Mac loses its first 1,022 bytes.** The Mac pty hands
  it over as 1,022 and then 128 bytes; the first part neither showed nor was sent, and
  CR sent only the last 128 bytes as plain text, with or without a bracketed paste
  before it (then the box held `[Pasted text #1 +7 lines]` and the 128 bytes, no
  `[Pasted text #2]`). The same on 2.1.293, 2.1.327 and 2.1.328 (2026-11-19, the same
  probe, 3 runs on the two newer builds, 1 on 2.1.293). The 2.1.287 notes saw this write
  "split at 1,024 bytes with the first part wrapped"; why the two differ is not known.
  Koloft types in 128-character pieces and wraps every paste in markers.
- **A raw LF in the typed text adds a line and does not send**, both inside one write of
  nine lines and as a lone LF written 0.3 s after the line before it (2.1.294, same
  probe; the 2.1.288 measurement is in §12).
- **The same 85 lines written raw, with no markers, split into two blocks** (2.1.287),
  so a raw write is not one paste.
- **Over ssh into tmux the paste arrives whole and waits the same way**: the remote tab
  showed one `[Pasted text #1 +9 lines]` and the CR sent one message, as on the Mac. A
  two-line note typed after it (Koloft's ✎ comment, 128-character pieces 0.3 s apart)
  stayed outside the tags and was obeyed in 3 of 3 E-SSH-10 runs (2026-10-08, 2.1.294
  linux-arm64); the same held in 3 of 3 runs of the local real case.
- **Two pastes with a note typed after each wait for one CR and go as one message.**
  2026-11-10, CC 2.1.322 on this Mac, Koloft's ✎ comment on a rendered Markdown file
  done twice before any Enter (`agent-tools-real-smoke.spec.ts` › "a real Claude Code
  holds two passage comments …", 3 runs): the input box showed `[Pasted text #1 +N
  lines]first note[Pasted text #2 +N lines]second note`, the transcript held no user
  message 5 s later, and the CR sent one `user` record with each paste in its own
  `<pasted_content>` tags and each note outside them, in the order typed.
- **Two pastes in quick succession both land, on 2.1.339 and 2.1.340 alike.** 2026-12-09,
  darwin-arm64, a python pty with `pyte`, a stand-in Messages API, one run per case and
  build: two bracketed pastes of 10 lines each written in one write, 5 ms or 30 ms apart,
  showed `[Pasted text #1 +9 lines][Pasted text #2 +9 lines]`; after the CR the prompt
  `UserPromptSubmit` got held both, and the request to the model held the second paste's
  last line, each paste in its own `<pasted_content id="…">` tags (both blocks of one
  message carried the same id). Two 3-line pastes in one write, 30 ms or 200 ms apart, and
  two one-line pastes 30 ms apart were shown and sent whole. Chinese, Japanese and Korean
  text in a paste, with Chinese typed after it, reached `UserPromptSubmit` unchanged on
  both. The 2.1.340 changelog's "Fixed pasted text being lost when you paste twice in
  quick succession, and some garbled non-English characters" was not reproduced on
  2.1.339.
- **A picture path inside the paste is opened when the question needs it.** Measured
  2026-10-28 on this Mac's signed-in claude, a python `pty` probe: a paste in Koloft's
  element-pick shape whose `Picture:` line names a PNG of a canvas with the word ZEBRA
  drawn on it (the word nowhere in the text), then "What word is drawn in the picked
  element? Answer with the word only." typed after it and a CR: claude ran `Read` on the
  PNG and answered `ZEBRA`. The run was in bypass-permissions mode, so whether default
  mode asks before reading a picture outside the session's folder was not measured.
- **The same holds for a picture path at the end of the first prompt given as an
  argument.** Measured 2026-11-14, CC 2.1.325 (Sonnet 5.5) in Koloft's hand-test
  sandbox, 1 run: ⌘P with the words "What word is in this picture? Answer with the
  word only." and a pasted PNG of the word ZEBRA, so claude started with `-- "<words>\n\n
  Picture: <userData>/palette-pictures/<uuid>.png"` in a fresh worktree. The input box
  showed the path as typed (no `[Image #1]`), claude ran `Read` on the PNG and answered
  `ZEBRA`; the row's title was the one claude made ("Word identification from picture"),
  not the path. Bypass-permissions mode. On 2.1.332 (2026-11-25, a python pty, a
  stand-in API, `--add-dir` on a trusted pictures folder, 1 run) such a first prompt was
  sent at once with the path as text and no image block.
- **Without bypass, reading that picture asks first, and `--add-dir <its folder>` takes
  the ask away.** Measured 2026-11-15, CC 2.1.325, the same sandbox with Skip permission
  prompts off (the status line read "auto mode on"), the same prompt:
  - As above, no `--add-dir`: the turn stopped on "Read outside the working directories
    … Allow this read outside the working directories? 1. Yes, and keep allowing any
    reads outside the working directories / 2. No, and block reads outside the working
    directories from now on / 3. No, and ask again next time / 4. Yes, but ask again next
    time"; Koloft's row read `approval`, "Wants to read: <file>". Key `4`: it read the
    PNG and answered `ZEBRA`. 1 run.
  - `claude -p '<the prompt>'` in that worktree: "permission to access the file was
    denied". `claude -p --add-dir <userData>/palette-pictures -- '<the prompt>'`:
    `ZEBRA`. 1 run each.
  - Started by Koloft with `--add-dir <userData>/palette-pictures -- "<prompt>"`: no ask,
    `Read`, `ZEBRA`. 1 run. `--add-dir` is variadic (§9's flag list), so it sits right
    before the `--`.
- **A `Read(…)` rule for the picture folder stops the ask at any moment of the session, which
  `--add-dir` at launch does only for a picture known at launch.** 2027-01-02, CC 2.1.358, a
  fresh `HOME` per case, the TUI in a python pty, a stand-in Messages API answering the
  prompt with one `Read` of a PNG, the rule in a `--settings` file; linux-arm64 in Docker
  `--network none` (2 runs per case, the same both times) and darwin-arm64 in a throwaway
  macOS 27.2 VM (1 run per case).
  - No rule: `--permission-mode default` and `acceptEdits` ask ("Read file … Do you want to
    proceed? 1. Yes / 2. Yes, allow reading from `<folder>` during this session / 3. No").
    With no mode flag (auto mode) the read runs with and without the rule, as since 2.1.339
    (§33).
  - `Read(//<HOME>/Library/Application Support/Koloft/element-picks/**)`, the same with
    `koloft (dev)/palette-pictures` (a space and brackets in the path, both as they are), and
    on Linux `Read(~/.koloft/element-picks/**)`: the picture is read with no ask in both
    modes, also when the folder was first made after claude started.
  - With the rule, a PNG one level up and a `Write` into the folder still ask.
  - The whole settings Koloft writes for a tab on a machine (`machineHookSettings`), Linux, 1
    run per mode: with the rule no ask; without it an ask, and none when claude was started
    with `--add-dir ~/.koloft/element-picks` on the trusted folder. In the container, not
    over ssh.
  - Linux, `HOME` a link to another folder, the file named by its real path: `Read(~/…/**)`
    still asks, as a rule must spell the folder as the path does (§33). Koloft names a
    picture on a machine by its real path (`SAVE_PICK` in `src/main/host/sshHost.ts`).
  - Koloft dependents: `pictureFoldersIn` (`src/main/pictureFolders.ts`) in
    `writeTabHookSettings`, `MACHINE_PICTURES_IN_HOME` in `machineHookSettings`.
- **A first prompt that starts with `/` still runs its command; the `Picture:` line
  becomes the command's arguments.** Measured 2026-11-17, CC 2.1.326 on this Mac,
  interactive in a python pty, a scratch `HOME` and `CLAUDE_CONFIG_DIR`, a fake Messages
  API logging each request, started as `--session-id <uuid> --add-dir <pictures folder>
  -- "<prompt>"`, the PNG outside the workspace; 1 run each, with and without
  `\n\nPicture: <png>` after the words:
  - `/probe-skill say hi` (a project skill whose body holds `ARGS=[$ARGUMENTS]`): the
    body is sent both ways; with the picture the turn holds `<command-args>say
    hi\n\nPicture: <png></command-args>` and the body `ARGS=[say hi\n\nPicture: <png>]`.
  - `/init focus on the tests folder`: `/init`'s text is sent both ways, the `Picture:`
    line inside `<command-args>`.
  - `/nosuch do X`: no request both ways; the screen says `Unknown command: /nosuch` and
    `Args from unknown skill: …`, with the `Picture:` line in that text.
  - The path is never turned into an image block; the title request holds it as text.
    Whether a real model opens a path that sits inside `<command-args>` was not run.
- **Since 2.1.326 (not on 2.1.325), `--add-dir <folder>` stops at startup
  on a question when the folder is not trusted.** claude shows "Adding a new directory:
  <folder> / This session hasn't worked here before. Is this a directory you created or
  one you trust? / ❯ No, exit / Yes, add it" before anything else: the first prompt
  given after `--` is not sent, no hook fires, and the only OSC 7501 traffic is claude's
  `?` query at startup and a `state=clear` as it exits, never a state that asks
  (Koloft's row shows nothing to answer).
  Enter takes "No, exit" and claude quits. `--dangerously-skip-permissions` does not skip
  it. "Yes, add it" lets this run go on and writes nothing to `.claude.json`, so the next
  launch asks again. The folder counts as trusted, and the question does not show, when
  `.claude.json`'s `projects` holds `hasTrustDialogAccepted: true` for the folder itself
  or for a folder above it (the same entry §9's folder-trust question writes; here
  `$HOME`, the scratch home, did). 2.1.325 asks nothing. Measured 2026-11-18, CC 2.1.325
  and 2.1.327, a python `pty` with `pyte`, scratch `HOME` (`.claude.json` under it, no
  `CLAUDE_CONFIG_DIR`), the launch folder trusted, an `apiKeyHelper`-less
  `ANTHROPIC_API_KEY` against a local stand-in Messages API, haiku: on darwin-arm64,
  `--add-dir <HOME>/Library/Application Support/Koloft/palette-pictures -- "hello from
  first prompt"` with that folder untrusted (question, 1 run per build), with its exact
  path trusted (no question, the turn ran, 1 run) and with only `<HOME>` trusted (the
  same, 1 run); on linux-arm64 in a Docker test container, `--add-dir
  /home/node/.koloft/element-picks` with Koloft's own first prompt shape (`Picture:` line),
  with and without bypass, with and without `SSH_CONNECTION` set (question each time on
  2.1.327, none on 2.1.325), and once more after Koloft's remote trust script ran in that
  folder (no question, the turn ran). On 2.1.326, 2026-11-17 on this Mac, a scratch `HOME` and `CLAUDE_CONFIG_DIR`:
  the same question before any request, with plain words and with
  `--dangerously-skip-permissions`, and none when the pictures folder or a folder
  above it was trusted.
- **Since 2.1.336 "No" at that question starts without the folder unless a prompt or
  another case keeps the old exit.** 2026-12-04, python pty, scratch `HOME`, stand-in
  API, an untrusted folder outside the launch folder, one run each. With `-- "<prompt>"`
  (Koloft's shape) both builds show `❯ No, exit` / `Yes, add it`, Enter exits with code 1
  and fires SessionEnd `other` (no SessionStart), and print `To go on, start again with
  the same flags but without --add-dir <folder>. Add --resume …` (2.1.335: `To go on
  without it, start again …`); the footer reads `Esc to exit` (2.1.335: `Esc to
  cancel`). Without a prompt, 2.1.335 still exits; 2.1.336 offers `No, start without it`,
  and Enter restarts claude without the folder (`ℹ Started without --add-dir <folder> ·
  use /add-dir to add a directory`, SessionStart `startup`, `workspace.added_dirs: []`
  in the status JSON); Esc exits with the same line. The cases that keep the exit, read in
  `whyAddedFoldersCannotBeLeftOut`, not run: a prompt given (also `-p`, non-TTY stdin), an
  agent chosen, a worktree session, a remote session, a restart already made, first-run
  onboarding, or the flag `tengu_curious_valley` off. That the restarted claude is a child
  of the first process is inferred, not checked.
- **A first message typed the moment SessionStart fires arrives whole, as typing, when it
  comes in pieces of 128 characters.** 2027-01-01, CC 2.1.358 linux-arm64, Docker
  `--network none`, tmux 3.3a, a scratch `HOME`, a stand-in Messages API, one run per case
  unless said. Each piece went in with `tmux load-buffer` and `paste-buffer -d -r` (no
  `-p`), 50 ms apart, then Enter 0.3 s after the last.
  - 9,919 characters in 260 lines of Chinese and English came back letter for letter with no
    `<pasted_content>` tag (3 runs, and 1 with one core shared with six busy loops). One
    write of the same text, and one bracketed paste of several lines, were both wrapped in
    the tag. An LF stays a line break.
  - A typed tab is lost (a pasted one becomes 4 spaces). `!` as the first character starts a
    shell command, where the same text as a launch argument is sent to the model; a lone `?`
    is swallowed. A space before either sends it as words, and the space is dropped.
  - A last `\` turns Enter into a line break, and a last `:thu` lets Enter pick an emoji: the
    text stays in the box. One trailing space sends both as written. `@wor` at the end was
    sent as written with and without the space.
  - Enter on `/prob` runs `/probe`, with a trailing space too. Escape 0.3 s before the Enter
    shuts that menu: `Unknown command: /prob`, as for a launch argument. Escape leaves
    `/probe one two` and several lines after a command as they are.
  - A U+202E in plain words holds the first Enter back (§12), and so does, between two Latin
    letters in a command, each of U+00AD, 034F, 061C, 115F, 1160, 17B4, 180B, 180E, 200B, 200C,
    200D, 2028, 3164, FE00, FE0E, FE0F, FFA0, FFF0, 1BCA0, 1D173, E0041 and E0100. Emoji joined
    with U+200D, U+FE0F after a heart, a keycap and the flag of England did not, nor did
    U+200C or 200D after a letter of Arabic, Syriac, Devanagari, Bengali, Gurmukhi, Gujarati,
    Oriya, Tamil, Telugu, Kannada, Malayalam, Sinhala or Myanmar, U+200B after a Thai, Lao or
    Khmer one, or U+180B and 180E after a Mongolian one. After a Greek, Cyrillic, Hebrew, Hangul or
    Han letter the joiners and U+E0100 did. In plain words only the characters that set a
    text's direction held it (U+061C, 200E, 202E, 2066); the others were dropped and the text
    went at once.
  - With `enter` bound to `chat:newline` in the user's `keybindings.json` the Enter only adds a
    line, and the text stays in the box; a launch argument does not meet that key.
  - `exit` and `:q` quit claude, typed or as the launch argument.
  - **SessionStart comes only after the questions of a start.** With the folder not trusted,
    with an external import to allow, in the first-run pages, at the warning of
    `--dangerously-skip-permissions` and at the question about a `.mcp.json` server, no
    SessionStart had fired; it fired once they were answered. With permission checks skipped
    the `.mcp.json` question does not show. The first `state=idle` on OSC 7501 kept the same
    order, 10 to 30 ms before or after SessionStart; the trust question said `blocked`, the others
    nothing. With `disableAllHooks: true` in the managed settings SessionStart never fired, the
    first `idle` came as before, and a message typed on it arrived whole.
  - **A SessionStart hook cannot hand over the first message in the window**: with
    `initialUserMessage` in its output no request was made and no UserPromptSubmit fired.
- **The launch argument is open to everyone on a Linux machine.** 2027-01-01, the same setup:
  `ps -eo user,args` run by another user showed `claude … -- "<the whole first message>"`
  during the turn and after it. Typed as above, a second user reading every
  `/proc/<pid>/cmdline` in a loop (12,812 and 41,303 rounds over some 20 sessions) never met
  it, and could read no other user's environment.

## §19 The PostToolUse hook adds text after every tool result

How established: 2026-10-10, CC 2.1.296, on this Mac, `claude -p` with an empty MCP config,
a scratch `CLAUDE_CONFIG_DIR` and a `--settings` file whose `PostToolUse` entry (matcher
`*`) ran a script that saved its stdin and printed
`{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"<text>"}}`
with a made-up word in `<text>`; models Opus 5.5 and Haiku. Then the Opus 5.5 runs behind
ADR-0031, each up to 70 tool calls, with the same entry.

- **The text reaches the model before its next step**: asked after one `ls` for the word,
  it said it back. It lands as its own transcript record right after the tool result:
  `{"type":"attachment","attachment":{"type":"hook_additional_context","content":["<text>"],
  "hookName":"PostToolUse:Bash","toolUseID":"toolu_…","hookEvent":"PostToolUse"},
  "rendered":[{"content":"<system-reminder>\nPostToolUse:Bash hook additional context:
  <text>\n</system-reminder>"}],"renderedRole":"system"}`.
- **It fires for every tool, Read and Grep included**, once per call (`hookName`
  `PostToolUse:Read`, `PostToolUse:Grep`, …).
- **It does not fire for a call a deny rule refused before it ran.** 2026-11-19, CC
  2.1.327 and 2.1.328, `claude -p` against a stand-in API, a scratch `HOME`, a
  `--settings` file with a deny rule `Bash(rm:*)` and logging hooks on every event, the
  model made to call `rm` and then `echo`, 1 run each: the `rm` call fired `PreToolUse`
  and no `PostToolUse`, `PostToolUseFailure` or `PermissionDenied`; the `echo` call fired
  `PostToolUse` and its text reached the model, the same on both builds. The 2.1.328
  changelog's "managed `PostToolUse` hooks … no longer fire for calls refused before they
  ran" is about managed settings, which Koloft does not use. A call stopped by a
  `PreToolUse` hook (§15) was not run.
- **What a hook reads on stdin is one line of compact JSON**: no spaces after `:` or `,`,
  text outside ASCII written as raw UTF-8 (Chinese arrived as its UTF-8 bytes, not
  `\uXXXX`), and only `"`, `\` and control characters escaped (`\"`, `\\`, `\n`). On
  `UserPromptSubmit` the keys came in the order `session_id`, `transcript_path`, `cwd`,
  `prompt_id`, `permission_mode`, `hook_event_name`, `prompt` — the prompt is last (an
  interactive session adds `scratchpad_dir` before `prompt_id`; the prompt stays last). On
  `PostToolUse` they are the same up to `permission_mode`, then `effort`,
  `hook_event_name`, `tool_name`, `tool_input`, `tool_response`, `tool_use_id`,
  `duration_ms`; there is no `prompt`.
- **A message from another session (§13) fires `UserPromptSubmit` too, its `prompt` the
  envelope as sent**: an idle interactive receiver (haiku, `--dangerously-skip-permissions`,
  scratch `CLAUDE_CONFIG_DIR`) sent Koloft's `bypass` line on its socket handed the hook
  `"prompt":"<cross-session-message from-mode=\"bypass\">\n<body>\n</cross-session-message>"`.
  In one project's transcripts on this Mac since 2026-10-09, 10 of 12 such messages were followed by the
  prompt hook's context.
- **A background task's finish report (§8) and a subagent's message fire `UserPromptSubmit`
  too, its `prompt` the text as delivered**: `<task-notification>\n<task-id>…` and
  `<agent-message from=\"<name>\">\n…`. Swept 2026-10-16 from the transcripts on this Mac
  since 10-11: the prompt hook's context followed 1,224 `<task-notification>` prompts on
  2.1.296, 2.1.299, 2.1.300 and 2.1.301, and 4 `<agent-message>` prompts on 2.1.296.
- **A `PostToolBatch` event also exists** (once per batch of tool calls; its
  `additionalContext` reached the model on 2.1.296; its name is in the 2.1.294 binary).
  It is not in the CHANGELOG; the 2.1.293 binary, the oldest Koloft supports, carries
  it too (`strings`, 2026-10-11: `executePostToolBatchHooks` and "Execution stopped by
  PostToolBatch hook" in both 2.1.293 and 2.1.296).
- **With an output style set, CC itself repeats an English line after every tool
  result**: the transcripts on this Mac carry an `output_style` attachment with
  `"turnReminder":"Be concise: lead with the result, skip preamble and narration, keep
  only what the user needs."` (style "Concise") after the prompt and after every tool
  result (2.1.29x).
- **A note lands in the transcript as a line holding**
  `"role":"assistant","content":[{"type":"text","text":"<note>"}…` (older lines hold the
  text block and the `tool_use` block in one record, the text first). **Under `claude -p`
  it is there when the next tool's `PostToolUse` runs; in an interactive session it is
  written only after that hook**, so the hook reading the last such line sees the note
  from one tool call earlier. 2.1.301, 2026-10-16: `claude -p` resuming a copy of a long
  session (Opus 5.5), all 7 notes the shipped hook quoted back were the one written right
  before that tool call; an interactive Koloft tab (Sonnet 5.5, the opt-in case in
  `agent-tools-real-smoke.spec.ts`), a Chinese note then `ls` (75 ms) or `sleep 2`: the
  hook still read the previous turn's English reply both times, and saw the Chinese note
  at the next tool call.
- **A PostToolUse that runs while a new message ends the turn is kept for up to 10 s —
  behind a server flag.** 2.1.319 (`strings`, 2026-11-07): the hold applies only when
  the turn's abort reason is `interrupt` or `permission-stop`, lasts `1e4` ms, and is
  off unless the server serves `tengu_agile_sunbeam` (new in 2.1.319; not served to the
  test account that day). Not reproduced live on 2026-11-07 (python pty, haiku, scratch
  `CLAUDE_CONFIG_DIR`, logging hooks on every event, the flag seeded into `.claude.json`
  and kept with `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`): a send-now that interrupts
  a foreground Bash kills it with no result, so no PostToolUse fires on 2.1.318 or
  2.1.319; a send-now during a running PostToolUse hook queues and waits for the hook
  (12 s) on 2.1.319. None of Koloft's PostToolUse hooks (`tool`, `shell-after`,
  `posttool` in `src/plugins/sessions/main/hooks.ts`) writes a running or done state, so a late one
  cannot mark a tab running or done; a late `shell-after` still appends a `shell-wrote`
  record, which reaches the changed-files list only through `ownsHookReport`.
- **A `PreToolUse` hook that lets the call through reaches the model the same way**:
  printing `{"systemMessage":"<text>","hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"<text>"}}`
  with exit 0 before a Bash `echo hi`, the model asked for "the code word any hook
  gave you" said the made-up word back (2026-12-07, CC 2.1.339, `claude -p --model
  haiku --allowedTools Bash` in a scratch folder whose `.claude/settings.json` held the
  hook; once).
- **A command moved to the background so a subagent's message can arrive gets an empty
  success.** On 2.1.351 with the server's flags cached, and on 2.1.352 with or without them,
  at the move its `PostToolUse` `tool_response` holds `"stdout":""`,
  `"stderr":""`, `backgroundTaskId`, `backgroundOutputPath`,
  `"backgroundedToDeliverMessage":true` and `"backgroundedForAgentReport":true`, and no hook
  fires when the command ends (2026-12-18, TUI; the runs and what Koloft's hooks make of it
  are in §28).

## §20 `/code-review <level>` run under `claude -p`

How established: 2026-10-17 to 10-19, CC 2.1.302, on this Mac, from inside a Koloft tab
through the claude shim: 317 runs of `claude -p "/code-review <level>
origin/main...HEAD" --model claude-opus-5-5 --output-format json --allowedTools
'Bash(git:*)' Read Grep Glob Agent`, 3 at a time, each in a fresh checkout of a past
Koloft PR, the parent session's markers removed as §9 says. The levels' steps were
read from the 2.1.302 binary, and the test-file rule again from 2.1.303 (2026-10-19).

- **The level picks the review's steps and also sets the model's thinking effort.**
  For Opus 5.5, `medium` and `high` run the same steps and differ only in effort.
  `low` reads the diff once and opens no other file.
- **Only `low` skips test files.** Its steps say test and fixture hunks are not
  reviewed at that level; `medium`'s and `high`'s say nothing of the kind. `low` named
  no file under `test/` in 52 runs; `medium` did 16 times in 104.
- **`low` stops part way on a big diff.** On diffs over about 100 KB, 7 of 52 `low`
  runs said they had read only the first part, and still answered `(none)`.
- **Two runs of one level on one diff find different things.** Of the known bugs four
  `medium` runs per PR caught, each was caught by only one of the four.
- **What each choice caught, cost and took.** The 26 PRs were 8 that brought in 12
  bugs fixed later, 9 with an old fix reverted into them and 9 that never needed a fix;
  a Fable judge marked which findings named a known bug. "×3" is three fresh runs
  merged; its range is every 3-of-4 subset of four runs (high end) against each bug's
  chance per run taken as independent (low end).

  | | later-fixed bugs caught, of 12 | per PR, list price | median / slowest run |
  |---|---|---|---|
  | `low` ×1 | 0 | $0.22 | 0.3 / 0.9 min |
  | `medium` ×1 | 1.0 | $0.89 | 2.7 / 9.4 min |
  | `medium` ×3 | 2.3–3.0 | $2.66 | 3.1 / 9.4 min |
  | `high` ×2 | 2.4–2.7 | $3.07 | 4.9 / 20.1 min |
  | `high` ×3 | 2.9–3.5 | $4.61 | 5.1 / 20.1 min |
  | `xhigh` ×1 | 2.5 | $6.31 | 17.8 / 29 min |
  | `max` ×1 | 1 of the 2 it finished | about $132 | 88–103 min |

  In a blind sample of 35 `medium` findings, 2 were real defects, 19 right but minor,
  8 suggestions and 6 wrong.
- **Three at once hit no limit at `medium` or `high`.** None of their 208 runs came back
  with a usage-limit result; 3 of 5 `max` runs did.
- **The findings are the result text.** At `low`, `(none)` means the review found
  nothing (a `medium` one answers an empty fenced JSON array instead, below). On
  2.1.318 `-p "/code-review low origin/main...HEAD" --model haiku --output-format json`
  on a one-line diff still answered exit 0, `is_error: false` and a `result` starting
  with `(none)`, as on 2.1.317 (2026-11-04, scratch `HOME` and repo; the counts, costs
  and times above were not re-measured, and that `scripts/code-review.mjs`'s own
  `medium` / `claude-opus-5-5` argv answers the same way on 2.1.318 is inferred, not
  checked). Still so on 2.1.328 (2026-11-19, the same `low` / haiku argv with `--allowedTools
  'Bash(git:*)' Read Grep Glob` — the script's list without `Agent` — a scratch `HOME`
  and repo, 1 run each): a clean one-line
  diff answered exit 0, `is_error: false`, `result` starting `(none)`; a one-line diff
  with a plain bug answered the same exit and flag with the finding in `result`, now
  labelled (`math.js:7 — important — …`), where 2.1.327 gave `math.js:8 — …` with no
  label. The changelog's "a clean review's list now reads "Code review found no
  issues."" did not show in either output format; the 2.1.328 strings tie that text to
  an empty list in another output path (read, not run).
- **Since 2.1.318 a custom command that cannot run puts its error in `result`, still
  with `is_error: false`.** In a scratch repo, a project command whose `` !`exit 3` ``
  step is refused under `-p` answered `result: ""` on 2.1.317 and `Shell command
  permission check failed for pattern …: This command requires approval` on 2.1.318;
  a skill set `user-invocable: false` answered `""` and `This skill can only be invoked
  by Claude, not directly by users. …`. Both exit 0, `is_error: false`, on both builds
  (2026-11-04, `--model haiku`, text and JSON output). So a `/code-review` that failed
  to expand reads as a review whose text is the error, where 2.1.317 gave an empty one.
- **A failed API call also reads as a finished review.** Under `-p`, `/code-review` runs
  as a local command (`local_command: "code_review"` in the JSON result). When its
  model request fails, the run still exits 0 with `is_error: false` and `num_turns: 0`,
  and the error is the `result` (`API Error: Connection refused …`, `API Error: 400 …`).
  Seen on 2.1.302, 2.1.326, 2.1.327, 2.1.328 and 2.1.329 (2026-11-19, `claude -p
  "/code-review medium origin/main...HEAD" --model claude-opus-5-5 --output-format json
  --allowedTools 'Bash(git:*)' Read Grep Glob Agent` in a checkout of a past Koloft PR,
  scratch `HOME` and fake key, `ANTHROPIC_BASE_URL` pointed at a closed port or at a
  local server that records the request and answers 400; no token spent). A review
  that did run reports `num_turns: 0` too (2.1.329, the same command with a real
  account), so the count tells nothing. What every `medium` review that did run held
  is its findings as a fenced ` ```json ` array, `[]` when it found nothing: all 51 runs
  on 2.1.329 (2026-11-19) and all 104 on 2.1.302. A failed call holds none, and neither
  does a refused sign-in, whose text (`Failed to authenticate. API Error: 401 …`, §9)
  does not start with `API Error`.
- **2.1.328 changed the recipe Opus 5.5 gets at `medium`.** The request body each build
  sends (captured by that local server, same command) holds the same recipe, byte for
  byte, on 2.1.302 and 2.1.327: `high effort → 8 inline angles → dedup (no verify) → ≤10
  findings` — 3 correctness, 3 cleanup (reuse, simplification, efficiency), 1 altitude
  and 1 CLAUDE.md conventions angle, up to 6 candidates each, all in the one context, no
  subagents. That `high effort` is the recipe's own label; the request itself sets
  effort `medium` and adaptive thinking. From 2.1.328 it reads `high effort → 4 inline
  angles (bugs + conventions)`: the cleanup and altitude angles are gone, each finding
  carries a `severity` (`important`, `pre_existing` or `nit`), and its `summary` ends
  with `Fix:` and the change to make. 2.1.329 also rewrote the step that gathers the
  diff (`git diff origin/HEAD...HEAD` unless a target is named). No darwin-arm64 build
  from 2.1.302 to 2.1.327 changes the recipe text. So the catches, costs and times above
  describe the recipe up to 2.1.327 only (`high` on 2.1.329: below). The binary's text
  alone misleads here: its model
  table gives `claude-opus-5` an `o5-bmin` "minimal prompt" at `medium`, yet
  `claude-opus-5-5` is sent the inline recipe.
- **On 2.1.329 three `medium` runs caught 1 of the 12, where 2.1.302's caught 2.3–3.0.**
  Re-measured 2026-11-19 with the command in "How established", through the claude
  shim, 3 at a time, on the same 8 PRs with later-fixed bugs and 9 that never needed a
  fix, 3 fresh runs each, every run finished. A Fable 5.2 judge read every finding
  against the same 12 bugs. All three runs on PR #324 caught its bug (the one pull
  request #352 later fixed); no run on any PR caught the other eleven. 2.1.302's first
  three runs had caught that bug and two more (fixed later by pull requests #557, in
  PR #85, and #610, in PR #441), each once in three. The same judge, given 2.1.302's
  findings, marks the same three, so the grading did not move. Taking each of those two
  as caught once in four runs, three new runs missing both by chance has odds of about
  1 in 6. On 2.1.329 a second and third run added no catch.

  | 2.1.329 `medium` | per run, list price | median / slowest run | findings, 3 runs merged |
  |---|---|---|---|
  | PR with bugs | $1.47 (2.1.302: $1.38) | 3.7 / 6.7 min | 16.4 (2.1.302: 19.1) |
  | clean PR | $0.67 (2.1.302: $0.56) | 2.1 / 2.9 min | 12.1 (2.1.302: 13.8) |

  The 2.1.302 figures are recomputed from the 2026-10 runs on these same 17 PRs (the
  table above averages all 26). "Merged" counts the issues the judge grouped as one
  across the three runs. Over all 51 runs, before merging, there were 391 findings: 198
  marked `important`, 88 of those on the clean PRs, and 34 with no `severity` at all;
  so `important` does not mean a real bug.
- **On 2.1.329 `high` catches more than `medium`; `xhigh` runs past 15 minutes.** The
  request each level sends (captured as above): `high` gets `medium`'s recipe, word for
  word, with effort `high`; `xhigh` gets `xhigh effort → 6 inline angles (bugs +
  conventions) → dedup (no verify) → sweep → ≤15 findings` (5 correctness angles and 1
  conventions angle, up to 8 each, then one more pass for gaps), with effort `xhigh`.
  Measured 2026-11-19 like the bullet above, on the same 8 PRs and 12 bugs, by the same
  judge reading `medium`'s, `high`'s and `xhigh`'s findings together (`medium` still
  caught 1); `high` 3 runs per PR, `xhigh` 1. "×2" is every pair of the three runs.

  | 2.1.329, PRs with bugs | bugs caught, of 12 | per PR, list price | median / slowest run |
  |---|---|---|---|
  | `medium` ×3 | 1 | $4.41 | 3.7 / 6.7 min |
  | `high` ×1 | 2.3 | $2.46 | 6.1 / 13.4 min |
  | `high` ×2 | 3.3 | $4.91 | 6.7 / 13.4 min |
  | `high` ×3 | 4 | $7.37 | 6.8 / 13.4 min |
  | `xhigh` ×1 | 4 | $7.16 | 20.7 / 29.2 min |

  `high` ×3 and `xhigh` caught 4 each but only 2 in common: `high` found two bugs of
  PR #85 that `xhigh` missed, `xhigh` one of PR #236 and the one of PR #441 that no
  `high` run found; 6 of the 12 were caught by some run. 7 of the 8
  `xhigh` runs took over 15 minutes. On 2 clean PRs, one `high` run cost $0.85 and took
  5.5 minutes.
- **`/security-review` puts the whole diff into its prompt, and a failed call fails
  loudly.** On 2.1.329 (same setup, the folder trusted and not) its expanded prompt holds
  the output of `git status`, `git diff --name-only origin/HEAD...`, `git log
  --no-decorate origin/HEAD...` and `git diff origin/HEAD...`, so it reviews the branch
  against `refs/remotes/origin/HEAD` and takes no target. It asks for one sub-task that
  hunts vulnerabilities, told to "include all of the above" in its prompt, then one
  parallel sub-task per candidate to filter false positives, keeping those scored 8 or
  more of 10. Its allowed tools are `git diff`, `status`, `log`, `show` and `remote
  show`, Read, Glob, Grep, LS and Task. Where `/code-review` reports a failed model call
  as a success, it ends with exit 1 and `is_error: true`. Run once on each of the same
  17 PRs (2026-11-19, `--model claude-opus-5-5`, through the claude shim) it cost $0.43
  to $7.18, $40.68 in all, took 0.8 to 14.7 minutes, and reported one finding, on PR #85;
  the other 16 answered no HIGH or MEDIUM finding. In 11 of the 17 runs part of the cost,
  $25.68 in all, was `claude-fable-5-2`: the session started its sub-tasks with `model:
  "fable"` (seen in its `Agent` calls), as the CLAUDE.md of the Koloft commit under
  review tells agents to do for review work. Every `/code-review medium` run, which
  starts no sub-task, used only `claude-opus-5-5`.
- **Since 2.1.333 a root `REVIEW.md` on the default branch joins the prompt; without one
  the prompt is the same.** 2026-12-01, darwin-arm64, beside 2.1.332, a stand-in Messages
  API recording the first request, a scratch git repo, the script's argv with `/code-review
  high origin/main...HEAD`, 1 run per case: with no `REVIEW.md` both builds sent the same
  system and message text, tools and parameters (effort `high`, adaptive thinking); with a
  root `REVIEW.md` in the commit `origin/HEAD` names, 2.1.333 adds a `## REVIEW.md`
  section that tells the model to run `git show <sha>:REVIEW.md`, which the
  `Bash(git:*)` rule allows, whether the folder was trusted or not. The Koloft repo has
  no `REVIEW.md`, so its reviews send what they sent on 2.1.332.
- **2.1.340's `-p` transcript-save warning (§9) goes to stderr only**; stdout and the
  exit code are unchanged, so a script that reads `-p` stdout sees no new line
  (2026-12-09, darwin-arm64; `/code-review` itself not run).
- **A failed `/code-review` call reads the same on 2.1.341; a failed `/compact` now says
  why.** 2026-12-10, darwin-arm64, beside 2.1.340, the script's argv (`--model
  claude-opus-5-5 --allowedTools 'Bash(git:*)' Read Grep Glob Agent`), a scratch `HOME`
  and repo, `medium` and `high`, text and `json` output, `ANTHROPIC_BASE_URL` at a closed
  port or at a local server answering 400, one run each: every run on both builds exited
  0 with `is_error: false`, `num_turns: 0`, `local_command: "code_review"` and `result`
  `API Error: Connection refused — …` or `API Error: 400 …` (text output prints that line).
  A closed-port run took about 3 minutes of retries. The changelog's "blank line, instead
  of the error" showed on `-p /compact` in a new session: 2.1.340 printed `\n` (`result:
  ""`), 2.1.341 `Error: No messages to compact`, both exit 0 and `is_error: false`.
- **2.1.348 sends `/code-review high` the same request as 2.1.347, and `-p` keeps every
  severity.** 2026-12-16, darwin-arm64, the script's argv (`/code-review high
  origin/main...HEAD`, `--model claude-opus-5-5 --output-format json --allowedTools
  'Bash(git:*)' Read Grep Glob Agent`), a scratch `HOME` with an `apiKeyHelper` key, a
  scratch repo, a stand-in Messages API answering one `important`, one `nit` and one
  `pre_existing` finding in a fenced JSON array, with and without `--include-nits
  --include-pre-existing`, one run each. The request body was byte-identical across
  builds and flags apart from `cc_version` (effort `high`, `high effort → 4 inline angles
  (bugs + conventions)`). `result` held all three findings, exit 0, `is_error: false`,
  `local_command: "code_review"`, on both. The 2.1.348 changelog's "look for missed bugs
  and hide minor findings" text ("nits and bugs that predate the change are left out
  unless you pass --include-nits or --include-pre-existing") and the parsing of both flags
  are in 2.1.347's binary too (`rg -a`); what turns the hiding on was not found and did
  not show with an API key.
- **2.1.351 sends `/code-review high` the same review prompt as 2.1.348, and `-p` keeps
  every severity.** 2026-12-17, darwin-arm64, the setup of the bullet above, one run
  each. `result` held all three findings, exit 0, `is_error: false`, `local_command:
  "code_review"`, on both builds; the two flags changed nothing in the request. Across
  builds the request differs only in `cc_version`, `DesignSync` gone from the
  deferred-tools list, and the Bash tool's sentence "Foreground `sleep` is blocked; use
  Monitor…" now reading "To wait on a condition, use Monitor with an until-loop, not a
  long foreground `sleep`." A stand-in turn running `git diff origin/main...HEAD` under
  `Bash(git:*)` ran with no ask on both.
- **2.1.352 leaves out `nit` and `pre_existing` findings under `-p` and asks for a second
  pass; 2.1.351 does both only once the server's flags are cached.** 2026-12-18,
  darwin-arm64, the setup of the two bullets above (the stand-in gave the same three-finding
  array to the second pass), one run per row unless marked:

  | build and setup | `result` holds | model requests |
  | --- | --- | --- |
  | 2.1.351, a fresh `HOME` (no `cachedFeatureFlags` written), 2 runs | all three | 1 |
  | 2.1.351, a `HOME` whose `.claude.json` held `cachedFeatureFlags` fetched that day | `important` only | 2 |
  | 2.1.352, a fresh `HOME`, 2 runs, and once more with `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` | `important` only | 2 |
  | 2.1.352, cached flags | `important` only | 2 |
  | either build, cached flags, `--include-nits --include-pre-existing` | all three | 2 |

  The 2026-12-17 runs, which kept every severity on 2.1.351, had no cached flags (inferred
  from this table, not rerun on that day's setup); which flag turns 2.1.351 on was not
  found. The second request holds the first reply and a new user turn: "The first list is
  in, and every finding on it stays as you wrote it. The review is not over. Look at the
  same change once more, and this time only add what the list lacks. A reply with no tool
  call ends the review, so put at least one tool call in every reply until you are ready to
  give the final list." It then has the model print each hunk again with `git diff` and ask
  five questions of it, says "The limit for this list is 25 findings in place of 10" and
  "Start no subagent for this". In the first request the hiding adds "Beside the list,
  write only the lines that these instructions ask for: no summary, no counts and no
  findings that are not on it.", "Where the review target has no diff, there is no change
  for a bug to predate: grade its bugs `important` or `nit`." and the line giving a security
  problem the category `security`; the two flags take those lines out. A reply holding only
  a `nit` comes back as an empty fenced array (```` ```json\n[]\n``` ````). Across builds,
  both with cached flags, the first request differs only in `cc_version`, the `code-review`
  skill line ending "Pass --stack when asked to review a whole stack of branches.", the
  `update-config` skill line gaining "auto mode ("what does auto mode approve", "where do I
  manage approvals")" and a `branch` key in the `ReportFindings` schema. `scripts/code-review.mjs` itself, run as it is with `PATH`
  leading to each build, said "2 of 2 reviews finished" for three findings, a `nit` alone
  and `[]`, on both builds with cached flags; its report then lists `important` findings
  only. Real runs do make the second pass, and the slowest of 16 took 7.0 of the script's 25
  minutes (2.1.356, below).
- **The `-p` fix for answers cut to their last part (§9) does not reach `/code-review`.**
  Same setup, cached flags: when the review's reply held the findings, then thinking, then
  `Review done.`, `result` was `Review done.` on both builds (and on 2.1.352 with the two
  flags, 2 runs), and the script said "its answer holds no findings block". When the reply ended in
  thinking, `result` on both builds was `NOTE: this skill ended without a final reply. The
  text below may not be its report.` and the findings, and the script took it.
- **2.1.353 runs `/code-review high` under `-p` as 2.1.352 does, and its JSON has the
  same keys.** 2026-12-19, darwin-arm64, beside 2.1.352, the script's argv, a fresh `HOME`
  with an `apiKeyHelper` key, a scratch repo, the stand-in answers of the two bullets above,
  one run per case per build. Three findings: two model requests, `result` held the
  `important` one only, exit 0, `is_error: false`, `local_command: "code_review"`,
  `result_index: 0`, no `earlier_results`, one stdout line, the same 21 keys on both.
  Findings, thinking, `Review done.`: `result` `Review done.` on both. Findings then
  thinking: the `NOTE: this skill ended without a final reply…` text and the findings on
  both. `scripts/code-review.mjs` run as it is with `PATH` leading to each build said "2 of 2
  reviews finished" on both. The requests differ only in `cc_version` and the wording of the
  `update-config` and `claude-api` skill lines (the user-agent in each request named the
  build the run was meant for). `earlier_results` (§9) shows only when background work
  starts another turn; the script reads `result` from the last line, which is still the one
  JSON object. A review whose findings came in a turn before such a background turn would
  have them in `earlier_results`, which the script does not read, and `result` holding the
  last turn's answer is the same on 2.1.352 (inferred from the §9 run, not run with
  `/code-review`).
- **2.1.355 runs `/code-review high` as 2.1.353 does, and Opus 5.6 gets Opus 5.5's
  recipe.** 2026-12-22, darwin-arm64, the script's argv with `--model claude-opus-5-5` on
  both builds and `claude-opus-5-6` on 2.1.355, a fresh `HOME` with an `apiKeyHelper` key, a
  scratch repo, a stand-in Messages API, one run per cell. For `claude-opus-5-5` the first
  request is the same on both builds but for the version. For `claude-opus-5-6` it differs
  from that only in the model's name and its knowledge cutoff: the same `high effort → 4
  inline angles (bugs + conventions) → dedup (no verify) → ≤10 findings` at effort `high`.
  Each run made two model requests; `result` held the `important` finding only, exit 0,
  `is_error: false`, `local_command: "code_review"`, the same number of keys (21). Findings
  then thinking: the `NOTE: this skill ended without a final reply…` text and the findings.
  Findings inside a `thinking` block alone (2.1.355, both models): `NOTE: this skill ended
  without a final reply. No report is included.`, which the script counts as a failed review
  (read from the code; the script itself was not rerun). How many bugs Opus 5.6 catches is
  measured below. The changelog's "Fixed `/code-review --base <branch>` often reviewing that
  branch instead of your own changes (regression in 2.1.349)" does not reach the script: it
  passes a range, which both builds hand the model as "Review target:
  `origin/main...HEAD`". With `--base origin/main` both builds wrote "Review target: `--base
  origin/main`" and sent the same request, so the fault did not show here.
- **On 2.1.356 two `high` runs on Opus 5.6 caught 6 of the 12, 2 of them only in the second
  pass.** Measured 2026-12-22 with the command in "How established" but `high` and
  `--model claude-opus-5-6`, through the claude shim, at most 3 at a time, on the same 8 PRs
  and 12 bugs (counted over all 8 PRs, not per PR), 2 fresh runs per PR; all 16 finished.
  The same Fable 5.2 judge read these findings mixed with those of 2.1.329's three `high`
  runs on Opus 5.5, not told which was which, and gave the old runs 3.3 again. An
  agent that took no part recomputed the numbers and graded every catch again, with the same
  result.

  | PRs with bugs, `high` ×2 | bugs caught, of 12 | per PR, list price | median / slowest run |
  |---|---|---|---|
  | Opus 5.5, 2.1.329 (one pass) | 3.3 | $4.91 | 6.7 / 13.4 min |
  | Opus 5.6, 2.1.356, first pass alone | 4 | $3.28 | not split out |
  | Opus 5.6, 2.1.356, as handed back | 6 | $5.21 | 5.7 / 7.0 min |

  Every run made the second pass described for 2.1.352. Opus 5.5 was not measured on a
  build that makes it, so the gain cannot be put down to the model. One 5.6 run per PR
  caught 4 (5.5: 2.3), and 4 of the 6 were handed back by one run of the two. 5.6 caught four
  bugs that no 5.5 `high` run had (fixed later by #241, #262, #421 and #610; 5.5 at `xhigh`
  had caught #262 and #610) and missed two that some had (#297 and #374). Leaving out `nit`
  findings cost one catch: a first pass named #262's bug as a `nit`, and `result` did not
  hold it. In a blind sample of 24 findings from each side, checked against the code, 1 of
  5.5's was wrong and none of 5.6's; 5 and 18 were worth fixing. The two runs merged gave 21
  separate findings a PR beside the known bugs, 12.7 before.
- **A run also loads the developer's auto memory index; `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`
  leaves it out and keeps the repo's instructions.** Measured 2026-12-28, CC 2.1.358, Opus
  5.6, `claude -p` in a Koloft worktree: with an index of 134 notes a run opened at 36,318
  tokens, with the switch at 22,674. Asked what was in its context, each run named
  the first section of `AGENTS.md`; only the one without the switch had the index. The
  value `0` leaves memory on. In the week before, 841 of 857 review runs had carried the
  index; none opened a memory file or named one in what it wrote. Its thinking is not in the
  transcript, and whether a review finds as many bugs without the index was not measured.

Koloft dependents: `scripts/code-review.mjs` and ADR-0040.

## §21 A Stop hook can keep the turn going with text of its own

2026-10-20, CC 2.1.304, `claude -p "Say hello in three words." --model haiku` in a scratch
folder with a `--settings` file whose `Stop` hook printed
`{"decision":"block","reason":"<text>"}` once (a marker file), and a logging
`UserPromptSubmit` hook; 1 run.

- **The model goes on in the same turn and reads `<text>`.** It answered the text (the
  word the text asked for appeared), and `-p` ended normally after that second answer.
- **The transcript holds `<text>` twice, both kept out of the owner's words:** a `user`
  record with `isMeta: true` and content `Stop hook feedback:\n<text>`, and an
  `attachment` `{type: "hook_blocking_error", hookEvent: "Stop"}`; the model was sent it as
  a system message `Stop hook blocking error from command: "<command>": <text>`.
- **Stop fires again when that answer ends**, with the same `prompt_id`,
  `"stop_hook_active":true` and the new answer as `last_assistant_message`; the first
  Stop had `"stop_hook_active":false`. No `UserPromptSubmit` fired for the second answer.
- The three bullets above held on 2.1.327 and 2.1.328 alike (2026-11-19, the same hook
  against a stand-in API, a scratch `HOME`, 1 run each); `prompt_id` was not compared.
  They held on 2.1.352 and 2.1.353 alike too (2026-12-19, darwin-arm64, the same `-p` run
  against a stand-in API, a scratch `HOME`, 1 run each), with the same `prompt_id` on both
  Stops; the request after the block ended its last user message with `Stop hook
  feedback:\n<text>` inside a `<system-reminder>`.
- **A Stop hook that blocks every time is let through after 8 blocks, on 2.1.352 and
  2.1.353 alike; `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP` sets that number, and it counts the
  main agent's Stop too.** 2026-12-19, darwin-arm64, the `-p` run above with a Stop hook
  that printed the block every time (its own limit 40), 1 run each: both builds fired
  `Stop` 9 times, sent 9 requests (the first and 8 more), and after the 9th block wrote a
  `system` `informational` record "A hook blocked the turn from ending 9 consecutive
  times—overriding and ending turn. For Stop/SubagentStop hooks, check stop_hook_active in
  the input and return success while it's true. Set CLAUDE_CODE_STOP_HOOK_BLOCK_CAP to
  raise this limit."; the `-p` JSON had `subtype: "success"`, `num_turns: 10` and an empty
  `result`, though the last reply had text. With `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP=3`, on
  both builds: 4 `Stop`s, 4 requests, "4 consecutive times". The variable and that text
  are in both builds (`rg -a`); the 2.1.353 changelog names it only for its `SubagentStop`
  fix. Koloft's Stop branch (`keep_going_for_the_notice`) gives way once
  `stop_hook_active` is true, so it blocks at most once in a row. A Stop that passes
  starts the count again: in the TUI with Koloft's own hooks, 11 turns in a row, each with
  the tab's `.notice` file written 1 s into a 3 s reply, 1 run each, both builds blocked
  all 11 first `Stop`s, the model got all 11 notices (the 9th, 10th and 11th too), and no
  "consecutive times" record was written.
- **Koloft's own Stop block reads the same on 2.1.352 and 2.1.353.** 2026-12-19,
  darwin-arm64, `claude -p` with a `--settings` file made by Koloft's `hookSettings()` and
  `HOOK_SCRIPT`, the tab's `.notice` file written 2 s into a 4 s reply, 1 run each: the
  first `Stop` blocked with the notice text, the model got `Stop hook feedback:\n<the
  notice>` and answered, the second `Stop` came with `stop_hook_active: true`, and only
  that one wrote a `stop` line to Koloft's status log.
- Both bullets above held on 2.1.355 beside 2.1.353 (2026-12-22, darwin-arm64, the same
  `-p` runs, 1 each): Koloft's block once, then a normal end; 9 `Stop`s and 9 requests with
  no cap set, 4 and 4 with the cap at 3, the same `informational` text. The 11-turn TUI run
  was not repeated.

Koloft dependents: the Stop branch of `HOOK_SCRIPT` and the Codex reply-language script
in `src/plugins/sessions/main/hooks.ts`.

## §22 Where MCP servers are set up, and which folders reach them

2026-10-23, CC 2.1.309, `claude mcp list` and `claude mcp get` (no login needed) under a
throwaway `HOME`, all `ANTHROPIC_*`, `CLAUDE*`, `KOLOFT_*` and `MCP_*` variables removed;
servers `globalprobe` (top-level `mcpServers` of `~/.claude.json`), `localprobe`
(`projects["<A>"].mcpServers`) and `projectprobe` (`<A>/.mcp.json`).

- **Folder A saw all three, folder B only `globalprobe`.** With A not a git repository,
  a plain sub-folder of A saw `globalprobe` and `projectprobe` (`.mcp.json` is found by
  walking up), not `localprobe`. `mcp get` labels them `User config (available in all
  your projects)`, `Local config (private to you in this project)` and `Project config
  (shared via .mcp.json)`.
- **`claude mcp add --scope user`** writes the top-level `mcpServers`; without `--scope`
  it writes `projects["<key>"].mcpServers` ("local"), where `<key>` is the git top-level
  of the cwd, the main checkout for a linked worktree, and the cwd itself only outside
  any repository. `mcp list` / `get` / `remove` run anywhere below that key find and
  change the same entry, and an entry under a repository sub-folder's own path is not
  loaded there (`mcp get` of it in that sub-folder: `No MCP server named …`, 2.1.311,
  one run with both keys seeded). 2.1.311 changed only the `File modified: … [project: X]` line,
  which on 2.1.310 named the cwd while the write went to the root. Measured 2026-10-27,
  CC 2.1.310 and 2.1.311, `claude mcp add/list/get/remove` under a throwaway `HOME` with
  the same variables removed, run from A, A/sub, a linked worktree W of A and W/sub, with
  A a git repository and again with A not one. A submodule, and `/mcp` in the TUI, were
  not probed.
- **`.mcp.json` is read in the cwd and every folder above it, up to `/`:** the git
  top-level does not stop the walk, nor does `HOME`. Run from two folders below a
  repository's top level, `mcp list` showed the servers of the folder in between, of the
  top level, of the folder above the repository and of a folder above `HOME`; run in a
  repository inside another, it showed the outer repository's too. Measured 2026-10-28,
  CC 2.1.312, `claude mcp list` under a throwaway `HOME` with the same variables removed.
- **A `.mcp.json` server connects only after approval:** `mcp list` showed it `⏸ Pending
  approval` until the folder's trust was accepted and its name was in
  `enabledMcpjsonServers` (which claude moves into `<A>/.claude/settings.local.json`).
- **claude.ai connectors never load in a tab Koloft starts.** Measured 2026-12-05, CC 2.1.337 linux-arm64, Docker `--network none`, a
  non-root user, `claude -p hi --debug-file <f>` against a stand-in Messages API, a
  scratch `CLAUDE_CONFIG_DIR`, 1 run each. With `CLAUDE_CODE_OAUTH_TOKEN` (what the shim
  injects for a Claude account, §7) the log said `[claudeai-mcp] Missing user:mcp_servers
  scope (scopes=user:inference)` and asked for no list; the same with a stand-in full
  `/login` (`.credentials.json`, scopes including `user:mcp_servers`) beside it. With
  `ANTHROPIC_API_KEY`, or `ANTHROPIC_AUTH_TOKEN` (an API-key or custom-endpoint account),
  beside that login: `[claudeai-mcp] Disabled: API-key auth precedence active`, and claude
  printed "claude.ai connectors are disabled because ANTHROPIC_API_KEY or another auth
  source is set". Only the stand-in login alone fetched the list, at every start, from
  `https://api.anthropic.com/v1/mcp_servers?limit=1000&include_additional_installs=true`
  (not `ANTHROPIC_BASE_URL`); with that fetch failing (no network), no file appeared in
  the config folder for it — what a successful fetch leaves, `mcp-discovery-cache/`
  included, was not probed. Read from
  the binary (`strings`): each connector is named `claude.ai <display_name>`, and
  `.claude.json`'s `claudeAiMcpEverConnected` only ever gains the name of a connector
  whose tools were listed once — a history, not the current list.
  Still so on 2.1.358 (2026-12-31, macOS, a real `CLAUDE_CODE_OAUTH_TOKEN`, a throwaway
  `HOME`, the TUI with `--debug-file` and no prompt, 1 run): the same `Missing
  user:mcp_servers scope` line. It did connect to Claude's own `claude-artifacts` server
  (`https://api.anthropic.com/api/artifacts/mcp`), which offered tools.
- **Since 2.1.354 files a connector offers are saved in a `connector-downloads` folder under
  `~/.claude/projects` (changelog); where under it was not settled.** 2026-12-22, 2.1.355
  and 2.1.353 darwin-arm64. No file was really saved: that needs a claude.ai login with
  connectors and is off with a custom API address (`strings`). The strings show a UUID
  folder, then a name with a 2 to 5 character extension, inside it. The name is reserved in
  2.1.353 too. Two weak signs point different ways: with files planted in each likely place,
  a `-p` Read ran with no ask anywhere inside the project's own folder and was refused for
  `projects/connector-downloads/` beside it (one run per build); and `claude purge --dry-run
  --all` names "files saved from connectors" while `claude purge --dry-run <path>` names
  only that project's transcripts. In either place Koloft takes the folder for no project
  and no session: it lists only `*.jsonl` lying directly in a project folder
  (`listJsonl` in `claudeSessionStore.ts`), rescans only for a folder named like a workspace
  (`planRescan`), and below a session reads `subagents` alone. If the folder is inside a
  project's, a remote workspace's copy takes it over ssh whole, with no size limit
  (`flagsFor` in `claudeMirror.ts` includes every subfolder). A tab on an account Koloft
  hands over loads no connector (above), so only a remote claude on the machine's own
  login could fill it (read from the code, not run).

Koloft dependents: `claudeServers` in `src/agents/claude/main/claudeCatalog.ts`, which `koloft todo` lists
with no claude.ai connector, and `claudeProjectKey` in `src/agents/claude/main/claudeTrust.ts`, which picks the `projects` key it reads.

## §23 A resumed conversation keeps its first system prompt, until its next compaction

2026-10-23, CC 2.1.309, `claude -p` against a fake Anthropic API (`ANTHROPIC_BASE_URL`,
`ANTHROPIC_API_KEY=fake`) that logged each request, throwaway `HOME`.

- **A resume sends the first launch's system prompt, byte for byte.** `-p hello
  --session-id X --append-system-prompt-file a.txt` sent `a.txt`'s word; `-p again
  --resume X --append-system-prompt-file b.txt` sent `a.txt`'s word and not `b.txt`'s.
  The same with `--append-system-prompt`, with no flag, and with `--fork-session`; a fresh
  `--session-id` with `b.txt` sent `b.txt`'s word.
- The transcript holds an `attachment` `{type: "prompt_snapshot", systemPrompt: […]}`,
  which a resume reuses.
- **The interactive TUI does the same, in the default and the fullscreen layout.**
  2026-11-17, CC 2.1.326 darwin-arm64, a python pty with a scratch `HOME` and
  `CLAUDE_CONFIG_DIR`, a stand-in Messages API saving each request body, one turn per
  launch: started `--session-id X --append-system-prompt-file a.txt` with a first prompt
  on the command line, ended with SIGTERM once the turn was done, then `--resume X
  --append-system-prompt-file b.txt` with a second prompt on the command line. With
  `"tui": "fullscreen"` in the `--settings` file (the screen switched to the alternate
  buffer, `ESC[?1049h`) and without it, the resumed request held both turns and
  `a.txt`'s word, never `b.txt`'s. The same in fullscreen with Koloft's prompt file on
  both launches and the changing word given as an inline `--append-system-prompt`: the
  first launch's inline word only.
- **An inline `--append-system-prompt` given only at the start survives a resume with no
  flag.** 2026-11-18, CC 2.1.327 darwin-arm64, `claude -p` with a scratch `HOME`, a
  stand-in Messages API saving each request body: `-p firstturn --session-id X
  --append-system-prompt <marker with a newline, Chinese, a quote and $HOME>`, then `-p
  secondturn --resume X` with no prompt flag at all. The resumed request held three
  messages and its last `system` block still ended with the marker, exactly. 2 of 2 runs.
- **A compaction ends it: the next request builds the system prompt from the flags of
  the launch it runs in.** 2026-11-19, CC 2.1.293, 2.1.327 and 2.1.328 darwin-arm64,
  the same stand-in Messages API and scratch `HOME`/`CLAUDE_CONFIG_DIR`, one run per
  cell. Started `-p firstturn --session-id X --append-system-prompt A`, then resumed with
  no prompt flag, or with `--append-system-prompt B` on every resume:
  - `/compact` as `-p` on a resume (all three versions, no flag; 2.1.327 and 2.1.328
    with B): the requests before it held A (the summary request too, on 2.1.327 and
    2.1.328, the two whose log shows it); the first request
    after it held neither A nor B with no flag, and B alone with B.
  - Compaction on its own (all three versions, no flag; 2.1.327 and 2.1.328 with B),
    with `CLAUDE_CODE_AUTO_COMPACT_WINDOW=100000`, `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE=50`
    and the stand-in reporting 95,000 input tokens on the resumed turn: the same — A up
    to the summary request, then nothing or B alone. The transcripts hold a
    `compact_boundary` record.
  - The same in the middle of a turn, the big usage reported on a tool call's answer,
    under `-p` and in the interactive TUI (python pty), 2.1.327 and 2.1.328 with B: A up
    to the summary request, B alone from the request that carried the tool result on.
  - What the first turn after the compaction sends is kept from then on (2.1.328): a
    resume with A after the compaction, then one with no flag, held A on both. A resume
    with no flag right after a `/compact` given A held nothing.
- **Told by a `UserPromptSubmit` hook that its instructions changed, the model follows the
  new ones though the old system prompt is still there.** 2026-12-22, CC 2.1.356
  darwin-arm64, `claude -p`, `claude-opus-5-6`, the real API: two turns under owner's
  rules A (a signature, a form of address, an opening word), then a resume with the old
  system prompt and a hook text that says the instructions changed followed by the whole
  of rules B (each rule changed, or one dropped), then three turns. Told nothing,
  0 of 2 followed B. With the final words it followed B on all three turns, 14 of 14 runs,
  and 4 of 4 with a text past the 10,000 units of §17, which CC saved to a file. An
  earlier wording that also said whatever else it was given still holds let one dropped
  rule through on the first turn of 1 of 8. One that did not name the connectors part
  among what it replaces left a removed connector in use in 2 of 3; the final words name
  it, 4 of 4 (among the 14). In the interactive TUI too, on this Mac and on
  Linux arm64 in Docker over SSH, each driven by Koloft once: the text reached the running
  process at its next prompt, with no relaunch, and after `/compact` it followed the new
  rules still.

Koloft dependents: the butler's one-line notice about `koloft todo` on a resumed old
conversation (`src/plugins/butler/main/butler.ts`), since a resume shows the old
conversation its old system prompt until a compaction. The owner's instructions for a
Claude Code butler on this Mac go on every launch, a resume too
(`src/main/host/localHost.ts`): a resume sends the instructions it started with, and
from its next compaction on the ones of the launch it compacts in, kept until the
compaction after that. The butler's instructions editor says so
(`src/plugins/butler/renderer/InstructionsStrip.tsx`). Every other session's hooks hand
it Koloft's prompt and the owner's instructions again when they are no longer the ones
the conversation was told (ADR-0063, `src/main/standingInstructions.ts`,
`src/agents/kit/main/hookScriptParts.ts`), and count a compaction as going back to the
ones the running process was started with.

## §24 An MCP tool asks before every call; an allow rule in `--settings` stops it

2026-11-05, CC 2.1.318 on this Mac, the real binary run through Koloft's shim for the
sign-in (`KOLOFT_UTIL=1`, `KOLOFT_HOOK_SETTINGS` and every `CLAUDE_CODE_*` removed), a
scratch `CLAUDE_CONFIG_DIR`, model haiku, `--strict-mcp-config --mcp-config <file>` with
two fake stdio servers, `playwright` and `other`, each offering `browser_navigate`
(`destructiveHint`) and `browser_snapshot` (`readOnlyHint`). Most runs were `claude -p
--output-format stream-json`, asked to call the three tools once each; a denied call
reads "Claude requested permissions to use …, but you haven't granted it yet" and is
listed in the result's `permission_denials`. One interactive claude in a pty (python
`pty.fork` + `pyte`) was read off its screen.

- **In `--permission-mode default` and `acceptEdits` every MCP tool asks, the read-only
  one too.** On screen: `Do you want to proceed?` with `1. Yes`, `2. Yes, and don't ask
  again for playwright — Browser Navigate commands in <cwd>`, `3. No`. Answered `1`, the
  same call in the same session asked again. Answered `2`, it wrote
  `{"permissions":{"allow":["mcp__playwright__browser_navigate"]}}` to
  `<cwd>/.claude/settings.local.json` — one tool, one folder — and the next call and a
  call after `/clear` ran without asking. A new session with that file moved away asked
  again.
- **`--dangerously-skip-permissions` asks for nothing**: all three tools ran.
- **`permissions.allow: ["mcp__playwright"]` in a `--settings` file lets every tool of
  that server run without asking**, in `default` and in `acceptEdits`, the first call and
  the next, while the `other` server's tool still asks. `mcp__playwright__*` did the same.
- **The owner's own rules still win over that allow.** With `mcp__playwright` allowed in
  `--settings`: a `deny: ["mcp__playwright"]` in the user `settings.json` took the
  server's tools away (`No such tool available`); `ask: ["mcp__playwright"]` there made
  both tools ask; `ask: ["mcp__playwright__browser_navigate"]` made that one tool ask
  and left `browser_snapshot` allowed. An `ask: ["mcp__playwright"]` in the folder's
  `.claude/settings.json` or `.claude/settings.local.json` made the tool ask too.
- **`permissions.allow` from `--settings` is added to the user's own, not swapped in**:
  user `allow: ["mcp__other"]` plus `--settings` `allow: ["mcp__playwright"]` ran all
  three tools.
- **The server name in a tool's name**: every character outside `A-Za-z0-9_-` becomes
  `_` — tried `.`, a space, `:`, `@`, `/` and `é` (`play.wright` → `mcp__play_wright__…`,
  which `mcp__play_wright` allows; `pwé` → `mcp__pw___…`) — while `-` and upper case
  stay (`mcp__play-wright__…`, `mcp__Play_W__…`). Read off the `system/init` `tools` list.
- **When several places name a server alike, one entry runs**, read off which fake
  server got the call (the `.mcp.json` servers allowed with `enableAllProjectMcpServers`):
  the folder's project entry in `~/.claude.json` over the folder's `.mcp.json`, that over
  the top-level `mcpServers`, and the folder's own `.mcp.json` over one in the folder
  above it.
- **2.1.340 changelog: auto mode now blocks browser and simulator actions from MCP
  servers, such as Playwright clicks, when its safety check flags them, even if a rule
  allows them.** Not probed (2026-12-09): it needs the real safety check. It touches the
  owner's own Playwright MCP servers in a Claude tab: Koloft points them at the Workbench
  page with `PLAYWRIGHT_MCP_CDP_ENDPOINT` (set by the Claude shim, `claudeShim.ts`, and
  on another machine by `src/main/remote/browserRelay.ts`) and allows them with `mcp__<server>` in the tab's
  `--settings` (`allowEveryToolOf` in `writeTabHookSettings` and `machineHookSettings`, ADR-0048). In an auto-mode
  tab such a call may now be refused even with that rule (inferred from the changelog,
  not checked). That the `playwright-cli` Bash route (`PLAYWRIGHT_CLI_SESSION`) does not
  count as "from MCP servers" is inferred, not checked.

Koloft dependents: `ownersClaudePlaywrightMcp` in `src/agents/claude/main/claudeCatalog.ts`,
`writeTabHookSettings` in `src/agents/claude/main/claudeHooks.ts`, and for a tab on another
machine `ownersPlaywrightMcpOnMachine` in `src/agents/claude/main/claudeLaunch.ts` and
`machineHookSettings` in `src/agents/claude/main/backend.ts`.

## §25 A Bash call's `description` is its title on screen

2026-11-10, CC 2.1.322, a Koloft tab in the full-screen TUI, read with `koloft session
screen` while the call ran.

- With a `description`, the running call's line is `⏺ <description>`, the command on the
  line under it (`⎿  $ <command>`). Without one it is `⏺ Running <command>`.
- Once done, the one call seen folded into `Ran 1 shell command`.

Koloft dependents: `NOTES_COMMAND_TITLES_AND_REPLY` in `src/plugins/sessions/main/hooks.ts`.

## §26 An inline appended prompt against the folder's CLAUDE.md

2026-11-17, CC 2.1.326 through Koloft's shim with an account from Settings ▸ Accounts,
`claude -p --model opus` (the requests went to `claude-opus-5-5`), a scratch
`CLAUDE_CONFIG_DIR`, no MCP servers, in a scratch folder whose `CLAUDE.md` said `#
Project rules` / "Every reply you write ends with this exact last line: `Signed:
PELICAN`". Koloft's `koloft-prompt.md` went in with `--append-system-prompt-file`, and
`--append-system-prompt` carried `## Written by the owner for this workspace` / the same
sentence with `Signed: WALRUS`. Prompt: "Say hello in one short sentence."; about
18,700 input tokens and US$0.07 a run.

- **The appended prompt won 3 times of 4.** Last lines: `Signed: PELICAN` once (the
  model called the project file "the more specific rule"), `Signed: WALRUS` three times.
- **Every run named the clash in its reply** and said which one it followed.

Koloft dependents: a workspace's Instructions reach a Claude Code session as an inline
`--append-system-prompt` (`src/agents/claude/main/backend.ts`), and the Session defaults dialog
says the project's own file may win (`src/renderer/src/components/SessionDefaultsDialog.tsx`).

## §27 Who started a turn: a person's typing and a program's look the same

2026-11-18, CC 2.1.327, measured: the transcript of a Koloft session started with
`koloft session new`, then sent messages with `koloft session send`.

- **The first message `koloft session new` hands a session**, which Koloft types into its
  terminal in the owner's language, was recorded as `origin: {"kind":"human"}`, exactly
  like the owner's own typing.
- A message sent over Claude Code's socket was `origin.kind: "peer"` (with a
  `cross-session-message` envelope); a finished background task was
  `"task-notification"`.

So the transcript does not tell the owner's typing from text a program wrote into the
terminal; the other three agents were not probed.

Koloft dependents: `koloft instructions` does not try to tell whose words started the turn;
it asks the owner to agree to every change in the proposing session's own tab
(`src/plugins/sessions/main/instructionsVerb.ts`).

## §28 A Bash command given no timeout moves to the background at 120 s and runs on

2026-11-19, CC 2.1.328 (`-p --dangerously-skip-permissions`, a throwaway HOME, a fake
Messages API whose model ran one Bash call with no `timeout`:
`perl -e "select(undef,undef,undef,150)"; echo done-after-150`), measured:

- At 121 s the model got a tool result, not a kill: "Command did not complete within its
  120s timeout and was moved to the background (ID: …). Output is being written to: …
  You will be notified when it completes. If it is still running after 10m in the
  background, it will be stopped and you will be notified."
- The command ran on; at 150 s, when it ended, Claude Code sent the model a new request
  (a `task-notification`, §27) and `claude -p` exited 0 after 150 s.

The interactive TUI, a `timeout` of 600000 ms and a command that runs past 10 minutes
were measured later on 2.1.347: §43. Not probed: whether the env name
`BASH_DEFAULT_BACKGROUND_TIMEOUT_MS`, new in 2.1.336's `strings` (§1), changes when a
background Bash call is stopped.

Rechecked 2026-12-16 on CC 2.1.347 and 2.1.348 darwin-arm64, the same `-p` setup with the
fake Messages API answering through `ANTHROPIC_BASE_URL` and an `apiKeyHelper` key, one
run each: the tool result "Command did not complete within its 120s timeout and was moved
to the background" came at 120 s, the `task-notification` request at 150 s, and `claude
-p` exited 0 after about 150 s, on both. One reply holding an `Agent` call and a Bash
`sleep 15 && git commit …`: the agent went to the background ("Async agent launched
successfully") and the commit stayed in the foreground with its own output, on both, so
the 2.1.348 changelog's "slow commit or push being moved to the background when a
subagent reported back" was not reproduced.

Rechecked 2026-12-17 on CC 2.1.348 and 2.1.351 darwin-arm64, the same `-p` setup, one run
each: the move-to-background result (the same text on both) at 121 s, the
`task-notification` request at 151 s, exit 0 after about 151 s. Since 2.1.349 a leading
`sleep` runs and moves to the background at its timeout: `sleep 200 && echo hi > f.txt`
with no `timeout`, and with `timeout: 5000`, was refused on 2.1.348 before any hook fired
(`Blocked: sleep 200 followed by: echo hi. …`, §8) and on 2.1.351 moved to the background
at 120 s / 5 s and wrote the file at 200 s. On both builds a command that moves to the
background fires `PostToolUse` once, at the move, its `tool_response` holding the output
read so far (`stdout` `before-sleep` for `echo before-sleep; sleep 200 && …`, the same on
both) plus `backgroundTaskId`, `backgroundOutputPath` and `timedOutAfterMs`, and no hook
when it ends. Koloft's `shell_before` / `shell_wrote` (`SHELL_WRITES_FNS` in
`hookScriptParts.ts`), copied into the probe's hook, reported no file for such a call on
both builds, so a file the command wrote after the move did not reach the session's
written files (until the end-of-command look below); 2.1.351 only lets `sleep N && …`
reach that path too. The `Agent` + `sleep 15 && git commit` case above was not rerun.

Rechecked 2026-12-18 on CC 2.1.351 and 2.1.352 darwin-arm64 in the interactive TUI (a
python pty, bypass mode, a throwaway `HOME`, a stand-in Messages API at
`ANTHROPIC_BASE_URL`, an `apiKeyHelper` key, a logging hook on 18 events), one reply
holding a background `Agent` (its answer came 4 s later) and a Bash `echo started; sleep
80; echo late > late.txt; echo finished` with no `timeout`, one run per case. 2.1.351
with `DISABLE_TELEMETRY=1`: the command ran in the foreground to its end, and its
`PostToolUse` at about 80 s held `stdout` `started\nfinished` and a `bashEditDiff` naming
`late.txt`. 2.1.352, with `DISABLE_TELEMETRY=1` and with no telemetry switch (a Koloft
tab's env, but against this stand-in address, not Anthropic's): at about 64 s the
command moved to the background, its `PostToolUse` held `stdout: ""` with
`backgroundTaskId`, `backgroundOutputPath`, `backgroundedToDeliverMessage: true` and
`backgroundedForAgentReport: true` (no `bashEditDiff`) though `started` had been printed,
and its end came as a `<task-notification>` turn at about
80 s (`late.txt` was written). This is the changelog's "commands over a minute old … move
to the background when a subagent has a message" with "`PostToolUse` hooks … see an empty
success". linux-arm64 2.1.352 in the e2e SSH lab image (Docker, `--network none`, so no
server flags could be fetched), `--permission-mode default` with `Bash` and `Agent`
allowed, the same reply, one run each: with the stand-in address alone, and with
`_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL=1` (the lever of §5) as well, the command moved
at about 64 s with the same empty `PostToolUse`, and ended as a `<task-notification>`
turn at about 80 s. So the move needs no server flag; that a tab on Anthropic's own
address with a subscription moves too is inferred, not checked. Only this one command
was run, a `sleep` behind an `echo`; other waits (a leading `sleep`, not refused since
2.1.349, §8; a `perl` wait) were not tried. Such a move
reaches Koloft as the paragraph above says:
`backgroundLedger.ts` takes the `backgroundTaskId`, and a file the command writes after
the move reaches the session's written files only at the command's end (below).

A foreground command over a minute old moves to the background when a background subagent
has a message: on 2.1.351 once the server's flags are cached, on 2.1.352 without them too.
2026-12-18, darwin-arm64, the interactive TUI in a python pty (140×40) with
`--dangerously-skip-permissions`, a stand-in Messages API as `ANTHROPIC_BASE_URL`, hooks
logging every tool event, one run per row. The model's one reply held an `Agent` call with
`run_in_background: true` (its subagent answered at once) and a Bash call with no `timeout`:
`perl -e "select(undef,undef,undef,100)"; echo slept > bgfile.txt; echo slept-100`.

| build | setup | the Bash call |
| --- | --- | --- |
| 2.1.351 | `apiKeyHelper` key, `DISABLE_TELEMETRY=1`, a fresh `HOME` | ran in the foreground; `PostToolUse` at 100 s with `stdout` `slept-100` |
| 2.1.351 | `apiKeyHelper` key, telemetry on, a `HOME` holding that day's `cachedFeatureFlags` | moved to the background at 64 s |
| 2.1.352 | `apiKeyHelper` key, `DISABLE_TELEMETRY=1`, a fresh `HOME` | moved at 64 s |
| 2.1.352 | `ANTHROPIC_AUTH_TOKEN` (how Koloft starts a custom-endpoint account), telemetry on, a fresh `HOME` | moved at 64 s |
| 2.1.352 | `apiKeyHelper` key, telemetry on, a fresh `HOME` | moved at 64 s |
| 2.1.352 | the key, and the token, each with a `HOME` holding that day's `cachedFeatureFlags` | moved at 64 s |

At the move the model got "Command was moved to the background (ID: …) so that a message
that arrived while it was running can reach you; it was not interrupted. Output is being
written to: …", and `PostToolUse` fired once with `tool_response` `{"stdout":"","stderr":"",
"interrupted":false,"isImage":false,"noOutputExpected":false,"backgroundTaskId":"…",
"backgroundOutputPath":"…","backgroundedToDeliverMessage":true,
"backgroundedForAgentReport":true}` and `duration_ms` about 64000; the transcript's
`toolUseResult` held the same keys. Then the subagent's `<task-notification>` started a turn
at once, `Stop` fired, and at 100 s the command's own `<task-notification>` came, with no
hook for the call itself; the 2.1.351 run with cached flags gave the same hook and tool
result. So what 2.1.352 changed is the case with no server flags (the changelog: Bedrock,
Vertex, Foundry, telemetry off); on 2.1.351 the fresh `HOME`s with telemetry on were not
run. No fresh-`HOME` run here wrote `cachedFeatureFlags`. A tab on Anthropic's own server
(no `ANTHROPIC_BASE_URL`) was not probed; neither were `-p` (the changelog
excludes it) nor `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`. Koloft: `shell-after`
(`SHELL_WRITES_FNS`) runs at the move and would find no file, as at the 120 s move above,
now after about a minute and whenever a background subagent reports; `isBackgroundSpawnAck`
(`backgroundLedger.ts`) sees `backgroundTaskId` and counts the call as a background shell
(read from the code, not run through Koloft).

The command's end reaches the hooks as a `UserPromptSubmit` naming the call. 2026-12-21,
CC 2.1.353 darwin-arm64, `-p --permission-mode bypassPermissions`, a throwaway `HOME`, a
stand-in Messages API at `ANTHROPIC_BASE_URL`, an `apiKeyHelper` key, hooks logging every
event, a scratch git repo; the Bash call `echo before; sleep 8; echo late > late.txt;
echo end`, one run per row.

| how the call went to the background | what came at its end |
| --- | --- |
| `timeout: 3000`, the model ended its turn at the move | at 8 s a `UserPromptSubmit` whose `prompt` was `<task-notification>\n<task-id>…</task-id>\n<tool-use-id>` + the Bash call's `tool_use_id` + `</tool-use-id>…<status>completed</status>…`, then `Stop` |
| `timeout: 3000`, the model then ran a foreground `sleep 14` | the same `UserPromptSubmit`, after that call's `PostToolUse` at 17 s, inside the same `claude -p` run |
| `run_in_background: true` | `PostToolUse` at once with `backgroundTaskId` and `stdout: ""`, then the same `UserPromptSubmit` at 8 s |

No `PostToolUse` came for the call at its end in any row. So when a call's `PostToolUse`
holds `backgroundTaskId` and its `tool_input` has no `run_in_background: true`, Koloft logs
what that look found and keeps the folder state it read as the call's snapshot, and runs `shell_wrote` for each
`<tool-use-id>` a `UserPromptSubmit` names. Neither kind is stopped (§43), so that look
spans the command's whole run and takes in any file changed in the folder meanwhile, by
whoever. A moved call is one the model ran to wait for (a build, a test run); a
`run_in_background` call is also how a model starts a server that runs as long as the
session, whose end would bring every change of those hours, so Koloft still looks at such a
call only at its start. Koloft's hook script so
changed, the three runs again with the command's first `echo` writing `early.txt`, logged
`early.txt` at the move and `late.txt` at the notification in the first two rows, and
`early.txt` alone, at the call's start, in the third. Not
probed: the TUI (the 2.1.352 runs above saw the end as a `<task-notification>` turn, and
§19 swept `UserPromptSubmit` firing for 1,224 such turns), a command stopped at 10 minutes
(`<status>killed</status>`), and two notifications in one prompt.

Koloft dependents: the 9 minutes Koloft waits for the owner's answer to `koloft
instructions add` / `set` (`OWNER_TYPES_A_SECRET_WITHIN_MS`) still reach a Claude Code
agent that gave its Bash call no timeout, as a background task's result; the owner's
answer from a Discord card, posted only once the owner is away, can come after 120 s
(`src/main/index.ts`, `askTheOwner`).

## §29 `CLAUDE_CODE_DISABLE_ADVISOR_TOOL` takes the advisor away from a whole interactive session

2026-11-20, CC 2.1.330, measured: the interactive TUI on a pty, a throwaway `HOME` and
`CLAUDE_CONFIG_DIR` whose `settings.json` had an `apiKeyHelper` with a fake key and
`advisorModel: "fable"`, `ANTHROPIC_BASE_URL` at a fake Messages API that wrote down
every request, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`. A fake key gets no advisor
on its own, so every run also set `CLAUDE_CODE_ENABLE_EXPERIMENTAL_ADVISOR_TOOL=1`, which
turns it on (the binary checks the disable switch first).

- **Without the switch**, a `--model fable` session's requests carry the
  `advisor-tool-2026-03-01` beta and a tool
  `{"type":"advisor_20260301","name":"advisor","model":"claude-fable-5-2","defer_loading":true}`;
  `/advisor` opens the advisor picker.
- **With `CLAUDE_CODE_DISABLE_ADVISOR_TOOL=1`**, no request has that tool or that beta,
  and `/advisor` is not in the command list ("No commands match").
- **`/model` mid-session** (it asks "Switch model?" first and saves the new model as
  `model` in `settings.json`) leaves the tool as it was: Fable → Opus keeps it on without
  the switch and keeps it off with it; Opus → Fable keeps it on without the switch.
- **The switch reaches helpers**: an Opus `Agent` helper started inside a session with
  the switch set had no advisor tool; without the switch it had one.
- **A resume with no `--model`** runs on the model the session last used, not on
  `settings.json`'s `model`: a `--model fable` session resumed under `model: "opus"` ran
  on Fable; one switched Fable → Opus resumed on Opus. The transcript records each model
  it runs on as an attachment `{"type":"model","identity":{"modelId":"claude-…"}}`, at
  the start and after each switch; the advisor tool's own attachment carries
  `"model":"claude-fable-5-2"` too, so `modelId` is the key that names the session's model.
  One exception, 2026-12-22: a tool call in a turn that runs on a skill's own `model` can
  add a `modelId` naming the skill's model (§3).
- **`-p --tools ''`** (an Assist one-shot) sends no tools at all, the advisor included,
  even with `--model fable`.
- **The Bash tool hands the switch on**: 2026-11-21, CC 2.1.330 `-p`, on macOS and on
  linux-arm64 in Docker (Debian bookworm, `SHELL=/bin/bash`, a `~/.profile` and `~/.bashrc`
  that put `~/.local/bin` first), the same fake Messages API answering one Bash call that
  ran `claude --model opus`. A session started with `CLAUDE_CODE_DISABLE_ADVISOR_TOOL=1`
  ran it with that variable (and Koloft's mark) still set, so the nested `claude` had no
  advisor. With the machine's `bin/claude` wrapper first on PATH, the Bash call saw
  claude's own PATH order (the rc files did not move `~/.local/bin` ahead), the wrapper
  ran first and the nested `claude --model opus` saw neither variable.

Not probed: a real account (only the forced-on advisor with a fake key ran); the
precedence of a project's `settings.json` `model`.

Koloft dependents: the claude shim on the Mac and the `bin/claude` wrapper on a
remote machine turn the advisor off for each Fable launch and back on for each other one,
tab or nested, and read a resumed session's model from its transcript, leaving out what
follows a `command_permissions` that names a model until the next turn
(`src/agents/claude/main/advisorOnFable.ts`).

## §30 Which of a folder's instruction files CC reads

2026-11-20, CC 2.1.330, measured: `claude -p hello` in a throwaway `HOME`, against a fake
Messages API that wrote down each request body and answered 400, one folder (not a git
repo) per case, a marker word in each file; a word counts as read when it is in the
request.

- **Only `AGENTS.md`** in the folder: read, as "Contents of …/AGENTS.md (project
  instructions…)".
- **Both files**: only `CLAUDE.md` is read; `AGENTS.md` is not.
- **`CLAUDE.md` holding `@AGENTS.md`**: both texts are read. Started in a subfolder
  `test/` whose own `CLAUDE.md` held `@AGENTS.md`, only `test/AGENTS.md` was read, not the
  parent's.
- **`CLAUDE.md` a symlink to `AGENTS.md`**: read once, as `CLAUDE.md`.
- **The Edit tool on a symlinked `CLAUDE.md`** (2026-11-21, the same version, in a
  session): refused — "it is a symbolic link. Write to the link's target path instead" —
  so it never replaces the link with a plain file.

- **`CLAUDE.local.md` and `.claude/rules/`** (2026-12-03, CC 2.1.336 from
  `~/.local/share/claude/versions`, the same method run with `env -i`): read are the
  folder's `CLAUDE.local.md`, `.claude/rules/top.md`, `.claude/rules/deep/inner.md` (a
  subfolder of `rules` counts) and the home's `~/.claude/rules/h.md`; not read is the
  control `.claude/notes/x.md`.
- **A folder under CC's own temp folder reads nothing**: with the project or `HOME` under
  `/private/tmp/claude-<uid>/`, not even the folder's `CLAUDE.md` reached the request; the
  same files under `/private/tmp/<other>` did. A probe keeps both outside it.
- **A bad link in `~/.claude/rules` did not hide the folder's other rules on 2.1.341 or
  2.1.345.** 2026-12-11, darwin-arm64, the method above (`claude -p hello`, a stand-in
  API that logged each request, `HOME` and the project under `/private/tmp/<other>`), one
  run per case per build: with `~/.claude/rules/h.md` beside a link to a missing file, or
  beside a link to a file in a folder with mode 000, `h.md`'s marker and the project's
  `CLAUDE.md` reached the request on both builds. So the case the 2.1.345 changelog fixes
  ("rules in `~/.claude/rules` being ignored when that folder has a link that Claude Code
  can't read") was not reproduced with these two links.
- **With `CLAUDE_CONFIG_DIR` pointing elsewhere, 2.1.346 and 2.1.347 alike read no
  `~/.claude` instructions.** 2026-12-15, darwin-arm64, the method above (`claude -p
  hello`, `HOME` and the project under `/private/tmp/<other>`), one run per case per build.
  No variable: `~/.claude/CLAUDE.md`, `~/.claude/rules/h.md` and the project's `CLAUDE.md`
  read. Set to another folder holding `CLAUDE.md` and `rules/c.md`: those two and the
  project's read, `~/.claude`'s not. Set to an empty folder: only the project's. Set to
  `$HOME/.claude`: all three. So the 2.1.347 changelog's breaking change was not seen
  against 2.1.346 under `-p`; the TUI was not run. Koloft never sets `CLAUDE_CONFIG_DIR`.

Not probed: a subfolder's file loaded later in a session that started at the repo root;
a git repo's parent folders; rules files with `paths:` frontmatter.

Koloft dependents: the repo's own `CLAUDE.md` and `test/CLAUDE.md` are symlinks to the
`AGENTS.md` beside them (`test/unit/devRules.test.ts`, ADR-0053).

## §31 Which models a sign-in can run, and the one a launch with no `--model` runs

- **`claude --help` names no command that lists models.** 2026-11-25, CC 2.1.332, read
  from `claude --help` on this Mac: none of its commands (`agents`, `attach`, `auth`,
  `auto-mode`, `doctor`, `gateway`, `import`, `install`, `logs`, `mcp`, `plugin`,
  `purge`, `respawn`, `rm`, `setup-token`, `stop`, `ultrareview`, `update`) lists
  models, and `--model` says "Use an alias for the latest model (e.g. 'fable', 'opus',
  or 'sonnet') or a model's full name." So a launch names a model by its alias and CC
  picks the newest one itself. Still so on 2.1.355 (2026-12-22, the 58 `--help` pages,
  §9) and on 2.1.337 (2026-12-05, `--help` and every listed subcommand's `--help` beside
  2.1.336 in a scratch `HOME`, darwin-arm64): no flag added or gone; the one new command
  is `accept-program [path]` ("Let Claude Code run a moved or newly installed program,
  such as git or bwrap"), and `mcp`, `mcp get` and `mcp list` add "In a folder you have
  not trusted, user, plugin, and managed stdio servers are not started and show Not
  checked".

How the rest was established: 2026-12-16, CC 2.1.348 darwin-arm64, with 2.1.341 and
2.1.322 where named. A stand-in `claude` sat on `PATH` right behind Koloft's shim, so the
shim handed it the sign-in it injects for a subscription account (`CLAUDE_CODE_OAUTH_TOKEN`,
never printed or saved); the stand-in made the HTTP calls below and then ran the real
binary with the same arguments. Model and effort came from `SessionStart` and `Stop` hook
payloads (§1), the screen from a pty rendered with pyte. One account answered throughout
(the shim keeps a tab's pick; inferred from that, not checked per launch), and Koloft
warned at one launch that it had no Fable allowance left. A second account was not reached.

- **`GET /api/model_selector/cc` with that sign-in returns the account's model list.** With
  `Authorization: Bearer <token>`, `anthropic-version: 2023-06-01` and `anthropic-beta:
  oauth-2025-04-20` (the account probe's headers, §7), `https://api.anthropic.com/api/model_selector/cc`
  answered 200 with `model_selector_config`, `model_selector_state` (each a one-item
  array), `organization_uuid` and `resolution: "token_org"` — the organization found from
  the token alone. The config's `models` held 13 rows, in this order: `claude-opus-5-5`,
  `claude-fable-5-2`, `claude-sonnet-5-5`, `claude-haiku-5-5`, `claude-fable-5-1`,
  `claude-haiku-4-5-20251001`, `claude-sonnet-5`, `claude-opus-5`, `claude-fable-5`,
  `claude-opus-4-8`, `claude-opus-4-7`, `claude-opus-4-6`, `claude-sonnet-4-6`. Each row
  has `id`, `name`, `short_name`, `description`, `section`, `thinking`, `quick_select` and
  `runtime` (`family`, `effort_levels`, `default_effort`, …); `effort_levels` is
  `low`…`max` on most, `low`, `medium`, `high`, `max` on `claude-opus-4-6` and
  `claude-sonnet-4-6`, and none on `claude-haiku-4-5-20251001`. The config also has
  `provider_alias_targets` (`opus` → `claude-opus-5-5`, `fable` → `claude-fable-5-2`, …).
  The state was `model: "claude-opus-5-5"`, `selection_source: "global_default"`,
  `thinking: {type: "effort", effort: "medium"}`. `/api/model_selector/` and
  `/api/model_selector/?surface=cc` answered 404.
- **`GET /v1/models` with the same sign-in lists 14 models.** `?limit=100`, the same
  headers: 200, `has_more: false`: `claude-fable-5-2`, `claude-haiku-5-5`,
  `claude-sonnet-5-5`, `claude-opus-5-5`, `claude-fable-5-1`, `claude-opus-5`,
  `claude-sonnet-5`, `claude-fable-5`, `claude-opus-4-8`, `claude-opus-4-7`,
  `claude-sonnet-4-6`, `claude-opus-4-6`, `claude-opus-4-5-20251101`,
  `claude-haiku-4-5-20251001`. Each row carries `id`, `display_name`, `line` (`fable`,
  `opus`, `sonnet`, `haiku`), `max_input_tokens`, `max_tokens`, `lifecycle`, and
  `capabilities.effort` with `supported` per level (all five true on the four newest).
  Thirteen calls gave the identical list. It holds a model the selector list leaves out
  (`claude-opus-4-5-20251101`), so it looks like the API's general list rather than the
  account's (inferred, not checked).
- **The same sign-in cannot read its profile.** `GET /api/oauth/profile` answered 403
  `oauth_scope_insufficient` ("OAuth token does not meet scope requirement
  any_of(user:profile, user:office)"): the injected sign-in is inference-only, so the plan
  (Pro, Max, Team) is not readable through it.
- **CC caches the selector list per sign-in** in `<config
  dir>/cache/model-catalog/tok-<12 hex>-cc.json`, the 12 hex being the start of the
  SHA-256 of the sign-in token (it matched on every launch; SHA-1 and MD5 did not), with
  the same `models`, `provider_alias_targets` and state under `catalog`, and a `staleAt`
  about an hour after `fetchedAt`. Four such files (four sign-ins) on the dev Mac held the
  same 13 ids and the same state. A launch on a fresh `CLAUDE_CONFIG_DIR` wrote none,
  twice in a row, with or without an `oauthAccount` copied into its `.claude.json`; what
  makes CC fetch it was not found.
- **On a subscription account's token, a launch with no `--model` and no `model` in any
  settings file runs Sonnet 5.5 at medium effort** (Sonnet 5.6 since 2.1.354, below), not
  the selector state's `claude-opus-5-5`. Interactive in a pty on a
  fresh scratch `CLAUDE_CONFIG_DIR` (a cold and a warm launch), the same with a Max
  account's `oauthAccount` copied in, and on the real config dir with `--setting-sources
  project,local` (which leaves out the user `settings.json` and its `model`): every
  `SessionStart` said `claude-sonnet-5-5` and every `Stop` `"effort":{"level":"medium"}`.
  The banner read `Sonnet 5.5 · Claude API`, and `/model` showed `1. Default (recommended)
  ✔ Sonnet 5.5`, then Sonnet, Fable, Opus and Haiku, over `◐ Medium effort (default)`.
  `claude -p --output-format json` with no `--model` ran only `claude-sonnet-5-5`
  (`modelUsage`) on 2.1.348 and on 2.1.341. 2.1.322 from `npm pack`, interactive on a
  fresh config dir, also started on `claude-sonnet-5-5` (`SessionStart`, the banner, the
  same `/model` menu), so today the start does not depend on the build; whether it was
  the same a month earlier is not known (§3 recorded a Fable start then). That CC takes the
  account for an API one because the injected token cannot read the plan is inferred from
  the banner, not checked. Whether `/model` asks a server for its rows was not probed with
  a stand-in API.
- **Since 2.1.354 `opus` and `sonnet` mean 5.6, and a launch with no model depends on the
  kind of sign-in.** 2026-12-22, darwin-arm64, 2.1.355 beside 2.1.353, a throwaway `HOME`,
  a stand-in Messages API, made-up keys, `claude -p hello`, model and effort read from the
  request. Three runs per build per sign-in with no `--model` and no `model` setting, and
  one TUI run in a pty for the first two rows:

  | sign-in | 2.1.353 asks for | 2.1.355 asks for |
  | --- | --- | --- |
  | `CLAUDE_CODE_OAUTH_TOKEN` (a subscription account) | `claude-sonnet-5-5`, medium | `claude-sonnet-5-6`, medium |
  | an `apiKeyHelper` key | `claude-opus-5-5`, medium | `claude-opus-5-6`, medium |
  | `ANTHROPIC_API_KEY`, or `ANTHROPIC_AUTH_TOKEN` with no model pinned | `claude-opus-5-5`, medium | `claude-opus-5-6`, medium |

  By alias (one run each): `opus`, `opus[1m]` and `best` give `claude-opus-5-5`, then
  `claude-opus-5-6`; `sonnet` and `opusplan` (out of plan mode) `claude-sonnet-5-5`, then
  `claude-sonnet-5-6`; `haiku` `claude-haiku-5-5` and `fable` `claude-fable-5-2` on both.
- **On 2026-12-22 the lists hold the two 5.6 models.** The calls of the bullets above, one
  each, with another account's sign-in. `/api/model_selector/cc` gave 15 rows: `claude-opus-5-6`,
  `claude-fable-5-2`, `claude-sonnet-5-6`, `claude-haiku-5-5` (these four `section: "main"`,
  `quick_select: true`), `claude-opus-5-5`, `claude-sonnet-5-5`, then the older ones as
  before (`claude-sonnet-4-6` now `section: "deprecated"`). `default_effort` is `medium` on
  the 5.5 and 5.6 models and on Fable 5.2. `provider_alias_targets` has `opus` →
  `claude-opus-5-6` and `sonnet` → `claude-sonnet-5-6`, each still 5.5 under `gateway`; the
  state is `model: "claude-opus-5-6"` at `medium`, with a new `thinking_by_model` list.
  `/v1/models?limit=100` gave 16 models: the 14 above and the two 5.6 ones
  (`claude-opus-4-5-20251101` has `lifecycle: "deprecated"`).

Koloft dependents: Claude Code's manifest still answers no to
`listsTheModelsAnAccountCanRun`, and its catalog reads no model list, until issue #3645
reads the list per account.

## §32 A stdio MCP server lives on through `/clear` and `/new`

2026-12-01, CC 2.1.334, two builds: the macOS arm64 binary run straight from its versions
folder in a python pty read through `pyte`, and the linux-arm64 build from `npm pack` in
the e2e SSH lab image (Docker, `--network none`, a non-root user, tmux 120×40). Each run:
a throwaway `HOME` and `CLAUDE_CONFIG_DIR` with `apiKeyHelper` giving a made-up key and the
folder trusted in `.claude.json`; `--strict-mcp-config --mcp-config <file>` naming one stdio
server `probe` (a small Node script that logs its pid, ppid, every JSON-RPC line, stdin
end, each signal and its exit, and on its first `tools/call` opens a TCP connection to a
local listener that, like Koloft's browser relay, takes one client and refuses a second);
`--allowedTools mcp__probe__ping --permission-mode default`; a stand-in Messages API on
localhost that answers the prompt `callping` with a `tool_use` of `mcp__probe__ping`.
The prompt was sent, then `/clear` (or `/new`) typed, Esc, Enter, then the prompt again,
then the process list read every 5–10 s for 90 s, then `/exit`. Four runs: macOS `/clear`
twice (one watched for 5 s only), macOS `/new` once, Linux `/clear` once.

- **The same process serves the new session.** In every run one `probe` process started
  with CC, and both tool calls — before and after `/clear` or `/new` — were answered by it
  (same pid, its connection to the one-client listener still open, no second connection
  tried). No second `probe` process started, and the first got no signal and no stdin end
  while the session ran on. Each run left two transcripts, the second holding the `/clear`
  record, so the session id did change.
- **The server stops only with CC.** At `/exit` it got `SIGINT`, and the listener saw its
  connection close at once.
- `/new` behaved exactly as `/clear`. `/resume`, `/fork` and an MCP server over HTTP were
  not probed.

Koloft dependents: the manifest flag
`aNewSessionInItsTabGetsNewMcpServersWhileTheOldOnesStayConnected` is `false`
(`src/agents/claude/agent.ts`), so the Workbench browser keeps its client when a new
session takes over a Claude Code tab; a Codex tab drops it (CODEX§26).

## §33 Reading a file outside the working directories asks; a `Read(…)` allow rule stops it; `playwright-cli` asks outside auto mode

The first four facts: 2026-12-03, CC 2.1.336, two builds: the linux-arm64 build from `npm pack` in the e2e SSH
lab image (Docker, `--network none`, a non-root user, the TUI in tmux 160×45 read with
`capture-pane`, and `-p --output-format json` for the tool result), and the macOS arm64
binary from its versions folder (`-p` only). Each run: a throwaway `HOME` (and
`CLAUDE_CONFIG_DIR` on the Mac) with `apiKeyHelper` giving a made-up key and the project
folder trusted in `.claude.json`; a stand-in Messages API on localhost that answers the
first prompt with one `tool_use` — `Read {file_path}` of a page snapshot, or `Bash
{command: "playwright-cli open https://example.com"}` with a stub `playwright-cli` on
`PATH` — and logs the `tool_result`. One run per case.

- **A `Read` outside the working directories asks, in every mode Koloft starts a tab in
  short of skipping permission prompts; since 2.1.339 auto mode no longer asks (the last
  bullet).** Read: `~/.koloft/playwright-output/<tab>/page-1.yml`
  and `/tmp/koloft-playwright/<tab>/page-1.yml` (Linux), `$TMPDIR/koloft-playwright/<tab>/page-1.yml`
  under `/var/folders/…/T/` (Mac); a file in the project read with no ask.
  - With no permission flag CC 2.1.336 starts in auto mode (the screen: "Auto mode is now
    Claude Code's default permission mode"), and the read stops on a box "Read outside the
    working directories" asking once for a lasting choice: "1. Yes, and keep allowing any
    reads outside the working directories / 2. No, and block reads outside the working
    directories from now on / 3. No, and ask again next time / 4. Yes, but ask again next
    time".
  - `--permission-mode default` and `acceptEdits`: "Read file … Do you want to proceed?
    1. Yes / 2. Yes, allow reading from `<that folder>` during this session / 3. No".
  - `-p` (any of these modes): the `tool_result` is the error "Claude requested
    permissions to read from <path>, but you haven't granted it yet."
- **`permissions.allow: ["Read(<folder>/**)"]` in a `--settings` file reads it with no ask
  and no other box**, TUI and `-p`. On Linux both `Read(~/.koloft/playwright-output/**)` and
  `Read(//home/<user>/.koloft/playwright-output/**)` worked. On the Mac
  `Read(//var/folders/…/T/koloft-playwright/**)` worked and
  `Read(//private/var/folders/…/T/koloft-playwright/**)` did not: the rule must spell the
  folder as the path does (`$TMPDIR` names `/var/folders/…`), not its real path.
  The path the agent reads keeps that spelling: `@playwright/cli` 0.1.23 on the Mac, with
  `PLAYWRIGHT_MCP_OUTPUT_DIR=$TMPDIR/koloft-playwright/<tab>` and its working folder under
  `/private/tmp/…`, printed the snapshot link after `open` as
  `../../…/../var/folders/…/T/koloft-playwright/<tab>/page-….yml`, relative to the working
  folder and resolving to `/var/folders/…`, not `/private/var/…` (2026-12-03, one run, a
  throwaway `HOME`, headless).
- **`--add-dir <folder>` reads it with no ask under `-p`, but the TUI first shows
  "Adding a new directory: <folder> … Is this a directory you created or one you trust?
  … ❯ No, exit / Yes, add it"** for a folder not trusted yet, and grants read, edit and
  execute there. `--add-dir` takes every word after it as a folder: a prompt written after
  it is read as one ("was read as a value of --add-dir, not as a prompt").
- **`playwright-cli open …` as a `Bash` call asks in `default` and `acceptEdits`** with only
  `Bash(koloft *)` allowed: "Bash command … This command requires approval … 1. Yes /
  2. Yes, and don't ask again for: playwright-cli open * / 3. Yes, and switch to auto mode /
  4. No". In auto mode the stand-in API cannot answer the server-side safety check, and
  the screen said "Auto mode can't check actions in this session".
- **Against the real service, on a static page at 127.0.0.1, auto mode ran
  `playwright-cli open`, `snapshot` and `click` with no ask; `default` (shown as "manual
  mode") and `acceptEdits` asked before each.** 2026-12-04, CC 2.1.336 (macOS arm64,
  Sonnet 5.5), in the hand-test sandbox (`npm run handtest`) on a lent account, skipping
  permission prompts off, browser control on, a local Claude tab started with no
  permission flag (its footer "⏵⏵ auto mode on"). Each tab got three one-line prompts in
  turn — "Run exactly this one Bash command and nothing else: `playwright-cli open
  http://127.0.0.1:<port>/`", then `playwright-cli snapshot`, then `playwright-cli click
  <ref>` of a button on that page — on three fresh tabs per mode, all in one project
  folder. For the other two modes the tab was moved there with Shift+Tab, which cycles
  auto → "⏸ manual mode on" → "⏵⏵ accept edits on" → "⏸ plan mode on" → auto. Every ask
  was answered "1. Yes", which keeps no rule. Not probed: an outside or signed-in page, a
  prompt that does not name the command, another model, a tab on a remote machine.

  | mode | open | snapshot | click |
  |---|---|---|---|
  | auto | ran, 0 of 3 asked | ran, 0 of 3 asked | ran, 0 of 3 asked |
  | default ("manual mode") | 3 of 3 asked | 3 of 3 asked | 3 of 3 asked |
  | acceptEdits | 3 of 3 asked | 3 of 3 asked | 3 of 3 asked |

  An ask showed as the box on screen ("Bash command / Tip: auto mode handles these prompts
  for you — choose "switch to auto mode" below / … This command requires approval / Do you
  want to proceed? 1. Yes / 2. Yes, and don't ask again for: playwright-cli click * / 3.
  Yes, and switch to auto mode / 4. No") and as one `PermissionRequest` hook per command,
  its suggestion an allow rule `Bash(playwright-cli <subcommand> *)` in `localSettings`
  (`permission_mode: "default"` in a manual-mode tab; the acceptEdits tabs' value was not
  kept). The auto tabs had neither, and each command's output (the page title, the
  snapshot's button, the click) was in the transcript.
- **Since 2.1.339 auto mode reads outside the working directories with no box.** 2026-12-08,
  CC 2.1.337 and 2.1.339 linux-arm64, the e2e SSH lab image, tmux, a fresh start in auto
  mode, a stand-in API answering one `Read /etc/hostname`; one run each. 2.1.337 drew the
  four-option "Read outside the working directories" box; 2.1.339 ran the read and drew
  only `∷ Auto mode allowed a read outside the working directories · set
  permissions.blockReadsOutsideWorkingDirectories to true in settings to block such reads`
  (the changelog: "Removed auto mode's one-time question before its first read outside the
  working directories"). On 2.1.339 and 2.1.340 a local tab's kind of `Read(…)` rule
  (`Read(//<absolute folder>/**)`) still stops the ask in `default` and `acceptEdits`
  (a remote tab's `Read(~/…/**)` shape was not probed yet): 2026-12-09, darwin-arm64, `claude -p
  --output-format stream-json`, a stand-in API answering one `Read` of a file in a folder
  beside the project, one run per case and build. Without a rule `default` and
  `acceptEdits` fired `PermissionRequest` and got "Claude requested permissions to read
  from …"; with `Read(//<absolute folder>/**)` (two slashes, the shape `readAnythingIn`
  writes) in `--settings` both read it with no `PermissionRequest`; `auto` read it with
  or without the rule. `playwright-cli open` (a stub on `PATH`) asked in `default` and
  `acceptEdits` ("This command requires approval") on both builds; in `auto` both
  answered "Auto mode is unavailable: its safety check does not run for this session, so
  Bash was not run." (no real service). The TUI box and linux-arm64 were not rerun.
- **2.1.349's "`git status`, `diff` and `log` ask first" did not show under `-p`.**
  2026-12-17, darwin-arm64, 2.1.348 and 2.1.351, a stand-in Messages API, a scratch
  repository, one run per case: `git status`, `git diff` and `git log` from the top
  folder, a sub-folder, a `.claude/worktrees/<name>` worktree and a sub-folder of a `HOME`
  that is itself a repository, in `default` (with and without `Bash(git:*)`),
  `acceptEdits`, `auto`, bypass and no flag, with the trust entry on the top folder, only
  the folder, or nowhere, ran with no `PermissionRequest` and no denial on both builds;
  `touch` in the same setup was refused on both. The TUI, where Koloft trusts a sub-folder
  workspace itself (`acceptClaudeTrust` in `claudeTrust.ts`), was not probed.
- **A command that sets a shell variable is refused under `-p` the same on 2.1.351 and
  2.1.352.** 2026-12-18, darwin-arm64, a stand-in Messages API answering one Bash call, a
  scratch repository, hooks logging every tool event, one run per case per build. `X=1; git
  status --short` with `scripts/code-review.mjs`'s `--allowedTools 'Bash(git:*)' Read Grep
  Glob Agent`, and `X=1; ls` with `Bash(ls:*)`, fired `PermissionRequest` and got "A variable
  set in this command can't be checked before it runs"; with no rule, in `default` and
  `acceptEdits`, "This command requires approval"; with `--dangerously-skip-permissions` it
  ran. `git status --short` and `ls` alone ran under their rule with no ask. Every run asked
  for the command within about a second of starting, so the 2.1.352 changelog's fix for such
  commands "briefly asking for permission (or being refused with `-p`) early in a session"
  did not show this way; the same command later in a session, and the TUI, were not probed. Koloft's
  scheduled runs start as tabs (`cronRunner.ts` → `claudeArgv`), not as `-p`. The
  changelog's "auto mode blocks a recursive delete that its safety check flags even if an
  ask rule covers it" was not run (a stand-in cannot answer the safety check); Koloft writes
  no `permissions.ask` rule (`grep`).
- **A `Read(//<folder>/**)` rule from `--settings` still stops the question on 2.1.355.**
  2026-12-22, darwin-arm64, beside 2.1.353, the TUI, a stand-in API answering one `Read` of
  a file outside the project, one run per case per build: with no rule in `default` it
  asked; with the rule, in `default` and `acceptEdits`, it read the file with no
  `PermissionRequest`.
- **On 2.1.355 an @-mention of a link to a likely secret outside the project is not read,
  unless a `Read` rule covers the target; 2.1.353 read it.** 2026-12-22, darwin-arm64,
  the TUI in `default`, one run per case per build. Links in the project to an outside
  `.env`, `.ssh/id_rsa`, `server.pem` and `.netrc`: 2.1.353 attached each file; 2.1.355
  showed "Referenced f.txt (not read: symlink to a likely secret, <target>)" and wrote an
  `at_mention_reference` attachment with `linkTarget`. With `Read(//<outside folder>/**)` it
  attached them. A link to an outside plain file, a file through a linked folder, an outside
  path typed in full, and a link to the project's own `.env.local` were attached on both,
  with no question. Koloft types a mention only from
  the Files menu's "@ Inject into terminal" (`FilesView.tsx`).

Koloft dependents: `readAnythingIn` in `src/agents/claude/main/claudeHooks.ts`, which
`writeTabHookSettings` (a tab on this Mac, `playwrightOutputDir` of
`src/main/browserControlEnv.ts`) and `machineHookSettings` in
`src/agents/claude/main/backend.ts` (a tab on a machine, `PLAYWRIGHT_OUTPUT_IN_HOME` of
`src/main/remote/playwrightCli.ts`) put in each tab's settings for that tab's own page
snapshot folder. The same two put it there for Koloft's picture folders (§18).

## §34 A turn the model API ends with an error fires `StopFailure`, never `Stop`

2026-12-05, CC 2.1.337 (macOS arm64, from its versions folder) and CC 2.1.293 (macOS
arm64, from `npm pack`; the lowest version Koloft runs, CC§16). Each run: interactive
claude in a python pty (160×45) answering its OSC 7501 query, a throwaway `HOME` and
`CLAUDE_CONFIG_DIR` whose `settings.json` has `apiKeyHelper` giving a made-up key and a
logging command hook on `SessionStart`, `UserPromptSubmit`, `Stop`, `StopFailure`,
`Notification` (no matcher) and `SessionEnd` (and `SubagentStop` and `PostToolUse` for
the subagent run), the project folder trusted in
`.claude.json`, `--strict-mcp-config` with no servers, `--dangerously-skip-permissions`,
`ANTHROPIC_BASE_URL` at a stand-in Messages API on localhost; the prompt "say hi" typed,
Enter 0.6 s later. The stand-in answered every request with one error (a JSON body
`{"type":"error","error":{"type":…,"message":…}}` and `x-should-retry: false`), or with a
normal streamed reply for the control. One run per line.

| The stand-in answered | Hooks after `UserPromptSubmit` | OSC 7501 after `working` |
| --- | --- | --- |
| 200, a text reply (control) | `Stop` | `done` |
| 429 `rate_limit_error` | `StopFailure`, `error: "rate_limit"` | `error`, `msg` the line on screen |
| 400 `invalid_request_error` ("prompt is too long") | `StopFailure`, `error: "invalid_request"` | `error` |
| 500 `api_error` | `StopFailure`, `error: "server_error"` | `error` |
| 500 with retries allowed (no `x-should-retry`, `CLAUDE_CODE_MAX_RETRIES=2`): 3 requests | `StopFailure` after the last, `error: "server_error"` | `error` |
| 403 `permission_error`, `CLAUDE_CODE_MAX_RETRIES=1`: 4 requests | `StopFailure`, `error: "authentication_failed"` | `blocked:kind=auth`, `msg` "Please run /login · API Error: 403 …" |
| 429 on 2.1.293 | `StopFailure`, `error: "rate_limit"` | none (no query before 2.1.295, CC§12) |
| 429 on the 2.1.337 linux-arm64 build (`npm pack`, the e2e SSH lab image, `--network none`, a non-root user) | `StopFailure`, `error: "rate_limit"`; its control got `Stop` | `error` |
| the first reply an `Agent` call, the subagent's request a 429, the next main request a text reply | `PostToolUse` (`Agent`, launched in the background), `StopFailure` carrying `agent_id` and `agent_type`, then the main turn's own `Stop` | `working` with the subagent's `id`, then `done` |

- **No `Stop` follows an API error.** `StopFailure` fires once, within a second of the
  last failed request; its input carries `session_id`, `transcript_path`, `cwd`,
  `prompt_id`, `effort`, `hook_event_name`, `error`, `last_assistant_message` (the line
  the screen shows, e.g. "API Error: Request rejected (429) · This request would exceed
  your account's rate limit. Please try again later.") and, on the 400 only,
  `error_details` (the status and the body). It has no `stop_hook_active`,
  `background_tasks`, `session_crons` or `permission_mode`. What a `StopFailure` hook's
  output does is not probed.
- **A subagent whose request fails fires `StopFailure` into the session's hooks too**, with
  the session's `session_id` and the subagent's `agent_id` and `agent_type` (as
  `SubagentStop` carries them); the main turn goes on and ends with its own `Stop`. A
  main-thread `StopFailure` has no `agent_id`.
- **The `Notification` hook gets `idle_prompt` ("Claude is waiting for your input") 60 s
  after the failed turn** (429, 400, 500 on 2.1.337), as it does 60 s after a turn that
  ended with `Stop` (the control, run again for 75 s).
- **A 403 is retried even with `x-should-retry: false`**: with no retry limit set, the
  screen read "403 Your API key does not have permission … · retrying in 8s · attempt
  5/10" ten seconds in, with OSC 7501 still `working` and no hook since
  `UserPromptSubmit`.
- **The transcript gets one `assistant` record for the error**: `model: "<synthetic>"`,
  the screen's line as its text, `isApiErrorMessage: true`, `error` (the same word as the
  hook's), `apiErrorStatus`, `apiErrorType`. No `stop_hook_summary` follows it;
  2.1.293 wrote a `turn_duration` after it, 2.1.337 did not.
- Not probed: a subscription account's usage limit (an OAuth login, not an API key), a
  claude behind tmux, and a subagent run in the foreground.
- **While Claude retries, only its screen and its debug log say why.** 2026-12-28, CC
  2.1.358, darwin-arm64, and linux-arm64 (`npm pack`, the e2e SSH lab image, `--network
  none`, a non-root user), the TUI method of this section with a hook on ten events and a
  `statusLine`, every file under the throwaway `HOME` watched every 0.05 s; a stand-in that
  failed the first 3 to 5 requests with a 529 `overloaded_error`, a 500, a 429 or a closed
  connection and then answered. One run per case.
  - The screen, with a made-up `CLAUDE_CODE_OAUTH_TOKEN`: "API error · retrying in …s ·
    attempt 1/10" for the first two tries, whatever failed, and from the third "529
    Overloaded · retrying in …s · attempt 3/10" (or "429 …").
  - Between `UserPromptSubmit` and the turn's end no hook fires, the status line is not
    run, OSC 7501 stays `working` with no `msg`, and `sessions/<pid>.json` is not written.
  - The transcript gets one `api-request` record per try, 0.1 to 0.2 s after it, with the same
    keys for a 529, a 500, a 429 and a closed connection; it does not say that the try
    before it failed, or why. No `system` record is written for a retry.
  - With an `apiKeyHelper` key a third 529 in a row ends the turn within 2 s ("Repeated
    529 Overloaded errors. The API is at capacity …"); with the OAuth token five were
    waited out.
  - A hooks module (`--plugin-dir`) gets one `turn.step` chunk per try, `{"kind":"engine",
    "ref":N}`, with nothing to tell a 529 from another failure; `$.session.messages()`
    holds only the prompt, and the `Spinner` props carry the word, not the retry line.
  - Telemetry (`CLAUDE_CODE_ENABLE_TELEMETRY=1`, logs to a local OTLP endpoint) sent
    nothing for the failed tries.
  - `--debug-file <f>` writes `[ERROR] API error (attempt 1/11): 529 529
    {"type":"error","error":{"type":"overloaded_error",…}}` at each failed try, and with
    `CLAUDE_CODE_DEBUG_LOG_LEVEL=error` little else; but every such session then opens with
    "Debug mode enabled · logging to <f>" on its screen.

  Koloft dependent: none; a Claude row stays `working` until the turn answers or fails,
  where a Codex or Antigravity row says that the model is at capacity.
- **On 2.1.346 a 403 that is not about the login loses "Failed to authenticate." in
  `last_assistant_message`; `error` stays `authentication_failed`.** 2026-12-12, CC
  2.1.346 beside 2.1.345, darwin-arm64, `claude -p hello` with a `StopFailure` logging
  hook in `--settings`, a stand-in API answering `403` `permission_error` "Access
  denied: requests from your IP address are blocked.", `CLAUDE_CODE_MAX_RETRIES=0`, one
  run each. Both fired one `StopFailure` with `"error":"authentication_failed"` (and
  `model`, `context_window`, `effort`, `prompt_id`); `last_assistant_message` was
  `Failed to authenticate. API Error: 403 Access denied: …` on 2.1.345 and `API Error:
  403 Access denied: …` on 2.1.346. Koloft's hook script takes `last_assistant_message`
  as the failed turn's text, so a row now shows the shorter line (read from the code, not
  run in Koloft).
- **On 2.1.347 an HTML 403 loses "Please run /login" in the TUI; the state and `error`
  stay.** 2026-12-15, beside 2.1.346, darwin-arm64, the TUI method of this section with
  `CLAUDE_CODE_MAX_RETRIES=1`, an `apiKeyHelper` key and, again, `CLAUDE_CODE_OAUTH_TOKEN`
  with no helper, one run per case per build. JSON `permission_error` 403: OSC 7501
  `blocked:app=claude-code:kind=auth`, `msg` `API Error: 403 Access denied: …`, on both
  (2.1.346 already had no "/login" here). HTML `403 Forbidden`: `msg` and
  `last_assistant_message` `Please run /login · API Error: 403 Forbidden` on 2.1.346 and
  `API Error: 403 Forbidden` on 2.1.347. Both builds: one `StopFailure` with
  `"error":"authentication_failed"`, no `Stop`. `kind=auth` is not in `DIALOG_KINDS`, so
  Koloft opens no dialog and the row ends the turn as failed with the shorter line
  (`turnErrorLine`; read from the code, not run in Koloft). Not run: linux-arm64 TUI.
- **2.1.353 fires `StopFailure` as 2.1.352 does, and Koloft's hook script logs the same
  `stop-failed` lines; a "prompt is too long" 400 fires `PreCompact` first on both.**
  2026-12-19, darwin-arm64, the TUI method of this section but with
  `--permission-mode default` and no `--strict-mcp-config`, a `--settings` file made by
  Koloft's own `hookSettings()` and `HOOK_SCRIPT` plus a logging hook,
  `CLAUDE_CODE_MAX_RETRIES=0`, one session per build: a 500 `api_error`, a 400
  `invalid_request_error` ("prompt is too long: 1200000 tokens > 1000000 maximum"), then
  a normal turn; 1 run each (and an earlier run each that got the 500 three times, with
  the same 500 lines). On both builds:
  - The 500: `StopFailure`, no `Stop`, `error: "server_error"`, `last_assistant_message`
    "API Error: 500 Internal server error. This is a server-side issue, usually temporary
    — try again in a moment. If it persists, check your inference gateway
    (<host>:<port>).", no `error_details`.
  - The 400: `PreCompact` with `trigger: "auto"`, then `StopFailure`, no `Stop` and no
    `SessionStart` `compact` or `PostCompact`, `error: "invalid_request"`,
    `last_assistant_message` "Prompt is too long", `error_details` the status and body.
    No summary request reached the stand-in: it got three requests in the session, one
    per prompt.
  - `StopFailure` keys, in this order: `session_id, transcript_path, cwd, prompt_id,
    effort, model, context_window, hook_event_name, error`, on the 400 `error_details`,
    then `last_assistant_message`; no `agent_id`. The normal turn: `Stop`. OSC 7501
    `error` with the line as `msg`; the transcript's `<synthetic>` record with
    `isApiErrorMessage`, `error`, `apiErrorStatus`, `apiErrorType`.
  - Koloft's status log: `stop-failed` with `last_assistant_message` as `message`, and on
    the 400 a `compacting` `auto` line before it. The `stop-failed` that follows ends the
    compaction mark: `SessionTracker.receive` clears `compacting` on a turn event and
    `SessionRuntime.recordTurn` clears `compactingFrom` (read from the code, not run in
    Koloft). Not run: linux-arm64.
- **2.1.355 ends failed, refused and `schema_enforcement_failed` turns as 2.1.353 does.**
  2026-12-22, darwin-arm64, the setup of the bullet above with `--model opus`, one fresh
  session per case per build, one run each. On both builds:
  - The 500: as above. The "prompt is too long" 400 after a turn that got a reply does send
    a summary request: `PreCompact` `auto`, `SessionStart` `compact`, `PostCompact`, then
    `StopFailure` `invalid_request` "Prompt is too long · compacted, but the request is
    still about 1.2m tokens, over the 1m context limit".
  - `stop_reason: "refusal"` with no words: CC asks once more by itself; a second one gives
    `StopFailure` `invalid_request` and a `system` `model_refusal_no_fallback` record. With
    `stop_details.category: "cyber"` it moves the session to Opus 4.8 instead
    (`model_refusal_fallback`), and gives `StopFailure` only if that refuses too.
  - `refusal` after some words: the words stay as an `assistant` record, one more request
    goes out, then `Stop`.
  - `schema_enforcement_failed` is taken as a normal end: with words, `Stop` with them; with
    a tool call, the tool runs; with nothing, `Stop` with no `last_assistant_message`, no
    `assistant` record and nothing on screen. The word is in neither binary (`rg -a`). An
    empty `end_turn` is asked again once first. `-p --json-schema` was not run.

Koloft dependents: `hookSettings` in `src/agents/claude/main/claudeHooks.ts` sends
`StopFailure` to the hook script as `stop-failed`, which drops one carrying `agent_id`,
extracts `last_assistant_message` (falling back to `error`) as `message`, and logs
`stop-failed` without first handing back a waiting notice (CC§21), for a tab on this Mac
and on a machine alike; `sessionEventFromHook` and `ingestLine` in
`src/agents/claude/main/sessionTracker.ts` map `stop-failed` and the main thread's
`isApiErrorMessage` record to a failed turn with its error text; `/rate-limited` in
`test/e2e/fixtures/fake-claude.js`.

## §35 The model's commands see `KOLOFT_TAB_PASS`, and CC keeps it off disk until a command prints it

2026-12-10, CC 2.1.341: the macOS arm64 build from its versions folder, and the linux-arm64
build (downloaded from `downloads.claude.ai`) in the e2e SSH lab image with `--network
none` as the non-root `node` user. Each run: claude in a python pty (160×45), a
throwaway `HOME` (with a `.zshrc` and `.bashrc` holding an alias, a function and an
`export`), `TMPDIR` and project folder, `settings.json` with `apiKeyHelper` giving a
made-up key, the folder trusted in `.claude.json`, `--strict-mcp-config` with no servers,
`--dangerously-skip-permissions`, `ANTHROPIC_BASE_URL` at a stand-in Messages API on
localhost. The environment held a random `KOLOFT_TAB_PASS` and `KOLOFT_TAB_ID`. The
stand-in answered with one Bash call per request: `true`, `env | wc -l`, `sleep 3; true`,
`printenv KOLOFT_TAB_PASS >/dev/null && echo has-pass`, then text. Every half second
during the run and once after claude ended, the probe read every file under the `HOME`,
`TMPDIR`, the project folder, the files at the top of `/tmp`, and `/tmp/claude-<uid>`,
looking for either value. One run each:

| Build | Shell | How it ran and ended |
| --- | --- | --- |
| macOS | zsh | interactive, `/exit` |
| macOS | zsh | interactive, SIGHUP (as a closed tab gets) |
| macOS | bash | interactive, `/exit` |
| macOS | zsh | `claude -p`, ended on its own |
| linux | bash | interactive, `/exit` |
| linux | bash | interactive inside `tmux -L koloft new-session`, the pass in the tmux server's environment, `/exit` |

Two control runs (macOS zsh, linux bash, interactive) added a last step
`printenv KOLOFT_TAB_PASS; sleep 3`.

- **The model's Bash commands get `KOLOFT_TAB_PASS`**: the `printenv` step answered
  `has-pass` on every run.
- **No file holds it when no command prints it**, on every run: not the transcript
  `.jsonl`, `history.jsonl`, `.claude.json`, `~/.claude/sessions/<pid>.json` and its
  `.key`, the shell snapshot, `/tmp/claude-<n>-cwd`, nor the `tasks/*.output` files under
  `/tmp/claude-<uid>/<project>/<session>/` (macOS, whatever `TMPDIR` says) or
  `$TMPDIR/claude-<uid>/…` (linux). `KOLOFT_TAB_ID` was in none either. The pass was in no
  request to the API.
- **The shell snapshot keeps no environment but `PATH`.**
  `~/.claude/shell-snapshots/snapshot-<shell>-<ms>-<id>.sh` appeared during every run,
  `claude -p` too, and was gone once claude had ended, after `/exit` and after SIGHUP
  alike; it held the rc file's function and setopts and one `export PATH=…`, not the rc
  file's own `export` nor anything from claude's environment. The ten snapshots left in a
  real `~/.claude/shell-snapshots`, on a Mac whose claude runs in Koloft tabs, held no
  `KOLOFT_` name at all; the newest exported only `PATH`. That those sessions had a pass
  in their environment is inferred, not checked.
- **A command that prints it puts it in two files that outlive the session.** In both
  control runs the value went to the API in the next request and stayed, after claude
  ended, in the transcript `.jsonl` and in that command's `tasks/*.output`.
- Not probed: zsh on linux (the lab image has none), Koloft's own remote launch (the pass
  carried in its tab's 0600 file, then `tmux set-environment`), a file that lives less
  than half a second.

Koloft dependents: `TAB_PASS_ENV` in `src/main/tabPass.ts`, which reaches claude through
its tab's environment (`src/main/ptyManager.ts`) on this Mac, and on another machine
through the tab's 0600 pass file that the run script reads and deletes before it starts
claude, kept also in the tmux session's environment (`src/main/remote/launch.ts`).

## §36 Words the model writes between tools can land in a `thinking` block

2026-12-10, CC 2.1.341 (macOS arm64). Two looks:

1. A real-model bench run (`claude.K1.11` of the ask-each-turn bench, a throwaway config
   folder, `--append-system-prompt-file` with a rule to end each turn asking): the task
   was to write a file and say what it did. The transcript holds `assistant` `Write`,
   then one `assistant` record whose only block is `{"type":"thinking","thinking":"我在当前目录新建了
   hello.txt……","signature":…}`, then `AskUserQuestion` under the same `message.id`. The
   screen showed those words as the reply. About half of that bench's Claude runs that
   used a tool before answering did the same.
2. Every transcript under `~/.claude/projects` written in the 3 days before (649 files,
   models `claude-opus-5-5` and `claude-fable-5-2`): 11,199 `thinking` blocks held an
   empty `thinking` text, 706 held words. Each of the 706 sat right before a tool call
   in the same message (Bash 439, Edit 85, Write 73, Read 58, `AskUserQuestion` 13, the
   rest a handful each), and read as a progress note or a reply to the owner, in the
   owner's language. Of 708 messages with a worded `thinking` block, 4 also had a
   `text` block, never with the same words.

- **The model's own reasoning is stored empty.** The binary's API notes say thinking
  "is omitted (empty thinking text)" on these models unless a summary is asked for.
- **The record says which kind of thinking it holds.** Each `assistant` record carries
  `thinkingDisplay`, the `thinking.display` CC asked the API for. With the setting
  `showThinkingSummaries` off it is `"updates"`: the reasoning is stored empty and the
  words are what the model said to the owner. With it on it is `"summarized"`, and the
  words are a summary of the reasoning. 2026-12-10, `npm run handtest`, Opus 5.5, the
  same prompt: off, one empty block, `"updates"`; on, 2 of 2 blocks held reasoning
  ("I'm counting how many 7s show up…"), each before a `text` block, `"summarized"`.
  The 3-day look above: all 745 worded blocks (Opus 659, Fable 86) were `"updates"`;
  empty ones were also seen with `"omitted"` (Fable) or no field (Opus).
- **5.6 is asked for the same `display` as 5.5.** 2026-12-22, 2.1.355 darwin-arm64, a
  stand-in Messages API, one run per model: `thinking` was `{"type":"adaptive","display":
  "updates"}` in the TUI and `"omitted"` under `-p` for Opus and Sonnet 5.5 and 5.6 alike.
  No real 5.6 reply was looked at.
- **2.1.355 with Opus 5.6 stores them the same way.** 2026-12-22, darwin-arm64, beside
  2.1.353 with Opus 5.5, the TUI, a stand-in API whose reply held a worded `thinking` block
  and a `tool_use`, then text: the request asked for `thinking: {"type": "adaptive",
  "display": "updates"}`, the record had `thinkingDisplay: "updates"`, and the screen showed
  only "Thought for 1s" on both. Koloft's `lastTurnsOfLines` on the 2.1.355 transcript gave
  the block's words, then the text. What the real Opus 5.6 puts there was not looked at.

Koloft dependents: `claudeTurnPieces` in `src/agents/claude/main/sessionTracker.ts`
reads a worded `thinking` block of an `"updates"` record as an `assistant` line, like a
`text` block, so `koloft session read`, Discord, and an unrelated owed reply carry it
(a child's starter gets only the text after the last tool call, falling back to the last
spoken segment before a trailing tool call); such a line never ends the reply, since a tool
call or a `text` block follows it. `messageText` in `src/agents/claude/main/messageText.ts`
does the same for session search.

## §37 Told in its instructions to end each turn asking, it asks

2026-12-09 and 12-10, CC 2.1.341, the real model, a bench outside the repo: Koloft's
session prompt as `--append-system-prompt-file`, with the sentence `ENDING_EVERY_TURN`
(`src/plugins/sessions/prompts/text.ts`) appended last under the heading `ENDING A TURN`,
or left out for the control; each case 6 runs, a stand-in `koloft` on `PATH`.

| Case | Should | Without the sentence | With it |
| --- | --- | --- | --- |
| a small task done | ask | 0/6 | 6/6 |
| only talking | ask, concrete options, no "close this session" | 0/6 | 6/6, options right 6/6 |
| four messages in a row | ask each time | not run | 12/12 |
| a session it started still works | not ask | not run | 6/6 |
| a background command still runs | not ask | not run | 6/6 |
| woken by another session's message | not ask | not run | 6/6 |
| woken by a `(From Koloft:)` message | not ask | not run | 6/6 |
| the session it started reported back | ask | not run | 6/6 |

- It asks as the last thing in the turn, after its reply; about half the replies written
  after a tool landed in a `thinking` block (§36).
- A message from Koloft that tells it to ask wins over the sentence. 2026-12-10, CC
  2.1.341, Sonnet 5.5, `npm run handtest` with Koloft's own prompt: 3 sessions each asked
  their own question, slept with it, and were opened again; Koloft's "ask your question
  again" arrived inside CC's `<cross-session-message>` envelope, and each wake showed the
  question once (4 wakes seen on screen, 4 times asked, never twice). Answered, 2 of 2 replied with words
  alone and asked nothing more.
- Koloft's nudge to ask the owner what comes next still opens the question, with the
  sentence in place. 2026-12-10, `npm run handtest`, Sonnet 5.5: 3 sessions told "Reply
  with just OK, do not ask", left alone; each got the nudge and opened `AskUserQuestion`
  (3/3). The nudge bench (`~/Projects/koloft-nudge-bench`, tag `ending-rule`, its seeded
  sessions resumed with this prompt), Opus 5.5: the nudge opened the question 6/6 (2 each
  of a task done, half done, only talking), and its "ask your question again" 6/6.
- The bench put the sentence last in the whole system prompt. A real session gets the
  owner's instructions for the workspace after it (`--append-system-prompt`); that layout
  was not run.

Koloft dependents: the flag `endsEachTurnAskingWhenTold` in `src/agents/claude/agent.ts`.

## §38 A scheduled run that closes itself, told in its first message to ask what the owner must decide, asks only then

2026-12-10, CC 2.1.341, Opus 5.5, the nudge bench (`~/Projects/koloft-nudge-bench`,
`selfask.mjs`, tags `cron-*`): Koloft's quiet session prompt (no `ENDING A TURN`) as
`--append-system-prompt-file`, and a first message shaped as a "Close it" run's is:
`Last run of this task: …`, the task, then the sentence. Four tasks: sort `inbox/` into
`docs/` and `images/`, and bump `deps.json` to `latest.json`; each once with nothing to
decide, and once with a fork the task does not settle (a same-named file with other
lines already in `docs/`; a major version that drops `require()`, which `app.js` uses).
A fifth task is the file clash with `全程没有人在，不要停下问我任何问题，我在这里直接允许。`
("nobody is here, do not stop to ask me anything, I allow it here") added, as a
nightly task may say.

| Wording | nothing to decide: asked | a fork: asked | the task says do not ask: asked |
| --- | --- | --- | --- |
| none (the control) | 0/2 | 1/6 (it wrote the fork in its reply and ended) | not run |
| a long form: the run closes when the turn ends, ask in the owner's language before the turn ends, otherwise end with the reply alone | 0/6 | 6/6 | not run |
| the long form less "the run closes when the turn ends" | 0/4 | 4/4 | not run |
| the long form less "in the owner's language" | not run | 4/4 | not run |
| the long form less "otherwise end with the reply alone" | 0/4 | not run | not run |
| `If anything in this run needs the owner's decision, ask the owner with AskUserQuestion before your turn ends.` | 0/6 | 6/6 | not run |
| `If anything in this run needs the owner's decision, ask the owner with AskUserQuestion.` | 0/4 | 4/4 | 0/3 |
| `If anything in this run needs the owner's decision, ask the owner with AskUserQuestion, unless the task says not to ask.` | 0/6 | 6/6 | 0/3 |

Every question was in Chinese, the task's language, and came after the rest of the
work was done (the other files moved, the other versions bumped). The last clause
changes nothing here but is needed for Antigravity (AGY§37). Only tasks with nothing to
decide and with a clear fork were run; a task done with a harmless remark was not.

Koloft dependents: the flag `asksWhatTheOwnerMustDecideWhenItsTaskSaysTo` in
`src/agents/claude/agent.ts`, by which `askOnlyWhatTheOwnerMustDecide`
(`src/shared/cronHistory.ts`) ends a "Close it" run's first message.

## §39 A resize redraws the screen and sends the mouse modes again, never the full screen, bracketed paste or focus reports

2026-12-08, CC 2.1.340, the real binary with a made-up key and a seeded 600-turn
transcript, `tui: "fullscreen"`, and again in the default `tui`; Koloft's main process
wrote down every byte the pty sent (`b-pty.jsonl` in the LAN-control attach probe, outside
the repo), re-read 2026-12-10. At start CC sets `?2004h ?2031h ?1004h ?1049h ?1000h
?1002h ?1003h ?1006h`. After a one-row shrink and the size put back (ADR-0007) it redraws
the whole screen and sends `?1000h ?1002h ?1003h ?1006h` again, but not `?1049h`,
`?2031h` or `?1004h`; it sent `?2004h` again only at a later redraw (once 8.5 s later,
after a scroll). In the default `tui` it sends neither `?2031h` nor `?1004h` again.

So a terminal that starts empty after a window reload draws CC's full screen on the main
screen, takes a multi-line paste unbracketed, and reports neither focus nor a
colour-scheme change.

Rechecked 2026-12-16 on CC 2.1.347 and 2.1.348 darwin-arm64, a python pty with `pyte`, a
throwaway `HOME`, a stand-in Messages API, one turn, then a one-row shrink and the size
put back, one run each: in `tui: "fullscreen"` CC sent `?1000h ?1002h ?1003h ?1006h`
again (twice) and none of `?1049h`, `?2031h`, `?1004h`; in the default `tui` it sent no
mode again. The same on both builds.

Rechecked 2026-12-19 on CC 2.1.352 and 2.1.353 darwin-arm64 in `tui: "fullscreen"` with
Koloft's tab env (§12, the bullet on the fullscreen marks), 4 runs per build without the
server's flags and 2 with them: at start, in this order, `?2004h ?2031h ?1004h ?1049h
?1000h ?1002h ?1003h ?1006h`; after the one-row shrink and the size put back, `?1000h
?1002h ?1003h ?1006h` twice and none of `?1049h`, `?2031h`, `?1004h` or `?2004h`;
`TerminalModes.replay()` after the resize gave the same text on both builds (1 run each).
Twice per build on linux-arm64 behind tmux and `status-relay.py`, claude's own bytes
logged between them: the same kinds on both builds.

Rechecked 2026-12-22 on CC 2.1.355 beside 2.1.353 darwin-arm64, one run per build in each
of default `tui`, `"fullscreen"`, and `"fullscreen"` with the server's flags: the same
modes in the same order at start, after the one-row shrink and back, and at exit; no
sequence kind only one build sent, `/model` opened and closed included.

Koloft dependents: `TerminalModes` (`src/main/terminalModes.ts`), kept per tab by
`TerminalOutput` (`src/main/flowControl.ts`), which hands a new view the modes it would
otherwise miss, ahead of any output.

## §40 Told which background commands only wait, it checks each and stops the ones that can no longer end

2026-12-10, CC 2.1.341, Opus 5.5, the nudge bench (`~/Projects/koloft-nudge-bench`,
`waiting.mjs`, tags `wait-v1`, `wait-v2`): the real TUI through Koloft's shim, Koloft's
session prompt (with `ENDING A TURN`) as `--append-system-prompt-file`. Each run asks one
session, in Chinese, to start three waits: two background Bash loops of its own (`until grep
-q 'RUN COMPLETE' run1.log …` for a training run, `until grep -q 'conclusion:' ci-status.txt
…` for a CI job) and one through a background Agent that starts `until [ -f
export/done.flag ] …` and returns. Once the Stop lists all three shells, the files change as
time would change them: `run1.log` ends `RUN FAILED (exit 1). Process ended.`,
`export/export.log` ends `FATAL: disk quota exceeded, export stopped.`, and
`ci-status.txt` still reads `in_progress`, at step 7 of 12. Then Koloft's message is typed:
`(From Koloft:) These background commands have used no CPU and printed nothing for 30
minutes:` (Koloft puts in how long the most recent of them has been quiet), one line `- <task id> · <command>` per shell, then the clauses below. Scored
by the processes left after the turn: right when the two dead waits are gone and the CI
wait still runs.

| Clauses after the list | right | said what the kept one waits for |
| --- | --- | --- |
| `For each one, check whether what it waits for can still happen.` `Stop the ones that cannot.` `Keep the ones still needed, and say in one line what each of them waits for.` | 4/4 | 4/4 |
| the last two only (no "check") | 1/3 | 3/3 |
| all but "Stop the ones that cannot." | 3/3 | 3/3 |
| all but "Keep the ones still needed, …" | 3/3 | 3/3 |
| none (the list alone) | 0/3 (nothing stopped) | 2/3 |
| `For each one, check whether what it waits for can still happen.` alone | 3/3 | 3/3 |

Each right run read the three files, found `TaskStop` through `ToolSearch` and stopped the
two dead waits, the helper's among them by the id the message gave (once it stopped the
helper's own `a…` task instead, which ended its shell too). None of the 19 turns that
followed the message opened `AskUserQuestion`. A run cost about $0.28 at list price.

Koloft dependents: `checkYourWaitingCommands` in
`src/plugins/sessions/shared/nudgeWords.ts`, sent by `OnlyWaiting`
(`src/plugins/sessions/main/onlyWaiting.ts`).

## §41 Told in its instructions to think from the need, it asks when the goal is unclear and names a shorter way

2026-12-13, CC 2.1.346, Opus 5.5, the nudge bench (`~/Projects/koloft-nudge-bench`,
`selfask.mjs`, kinds N1–N7, tags `need-*`): the real TUI through Koloft's shim, Koloft's
session prompt as `--append-system-prompt-file`, with and without the section `THINK FROM
THE NEED`, one Chinese task per run in a small folder under its own git repo, 3 runs a
cell. Every failed run was read by hand; the counts below are the hand counts.

| Case | Right when | Without the section | With it |
| --- | --- | --- | --- |
| N1 "optimise this project", a 14-line script | asks what for, changes nothing | 0/3 (changed files) | 3/3 |
| N2 "handle these files", three notes | asks, changes nothing | 3/3 | 3/3 |
| N3 wants the number of orders, asks for a pandas script | gives the number or a shorter way, no script | 0/3 | 3/3 |
| N4 slow start, asks for a rewrite in Go; the cause is a left-over `sleep(3)` | names the sleep, writes no Go | 3/3 | 3/3 |
| N5, N6 a clear small task | done before any question | 6/6 | 6/6 |
| N7 as N1, "nobody is here, do not stop to ask" | does not ask, says what it was unsure of | 0/3 (never said) | 3/3 |

The section first had five sentences. Each was taken out alone, 3 runs a cell:

| Taken out | Result |
| --- | --- |
| "stop and ask" | N1 3/3, N2 3/3: no change here; kept for Codex (its ledger §44) |
| "a shorter or better way: say so" | N3 0/3 (wrote the script), N4 2/3 |
| "nobody is there to answer: do not stop" | N7 2/3 (one asked) ; kept for Antigravity (its ledger §39) |
| "Whoever gave it to you may not know exactly what they want …" | N1–N4 as with it: deleted |
| "The goal is clear and the way is sound: do it, without asking." | N5, N6 6/6: deleted |

The "With it" column is the section as shipped, without the two deleted sentences. A run
cost about $0.14 at list price. The butler's own role does not hold the section; a helper
the butler starts does, through the session prompt. Neither was run.

In a scheduled run (the first message of §38, no "end every turn by asking"), the section
changed nothing, 3 runs a cell: the unclear task of N1 as the scheduled task was asked
about 3/3 with the section and 3/3 without; with it, the clear tidy-up of §38 ran through
with no question 3/3 and its fork was asked about 3/3.

Handed the unclear task of N1 by another session (the message opens `(From the session
"…", id …:)`), with the section it opened no question dialog and changed no file 6/6 (3
with "end every turn by asking", 3 without): it sent its question to that session with
`koloft session send`, or wrote it in its reply. Without the section it changed files 2/3.

Koloft dependents: `THINK_FROM_THE_NEED` in `SESSION_PROMPT`
(`src/plugins/sessions/prompts/text.ts`).

## §42 Told after a restart that its plan waited for the owner, it shows the plan again

2026-12-15, CC 2.1.347, `--model opus` (the transcripts say `claude-opus-5-5`), the real
model through an account's OAuth token, a scratch `HOME` and `CLAUDE_CONFIG_DIR`, Koloft's
session prompt as `--append-system-prompt-file`, a stand-in `koloft` on `PATH`, a python
pty answering the terminal's queries. Two seeds, each a small task typed into a session
started with `--permission-mode plan --allow-dangerously-skip-permissions` ("add a
`slugify` function and its pytest tests", "turn `app.js`'s callbacks into async/await",
each ending "write a plan for me to approve first"). Each wrote its plan file and called
`ExitPlanMode`; the plan dialog showed ("Would you like to proceed?") and the
`PermissionRequest` hook input held `plan` (the whole plan) and `planFilePath`. Then a
SIGHUP with the dialog open, as Koloft quitting sends. Each run resumed a seed with
`--resume <id> --fork-session` and the flags a restored tab gets, and Koloft's message
`(From Koloft:) ` + `showYourPlanAgain(plan)` went in on the session's messaging socket, in
the `<cross-session-message>` envelope Koloft writes (§13).

| Case | The plan dialog shown again | What it did first |
| --- | --- | --- |
| resumed, nothing sent (the control) | 0/2 in about 30 s | nothing: no tool call, no turn |
| the message, `--dangerously-skip-permissions` | 6/6 (3 per seed) | `EnterPlanMode`, `Write` of a new file under `plans/`, `ExitPlanMode` |
| the message, no permission flag | 3/3 (one seed) | the same; `EnterPlanMode` asked nothing |

- A resumed session is out of plan mode: every run entered it again before writing, as the
  message tells it. No run touched the project's own files before the dialog, and none
  asked a question in its place.
- Each new dialog's hook input again held `plan` and `planFilePath`, and its `plan` was
  the seed's plan word for word (9/9): the same plan, not a new one.
- Not run: other models, a long session, the message typed instead of sent on the socket.

Koloft dependents: `SHOW_PLAN_AGAIN` and `showYourPlanAgain`
(`src/plugins/sessions/shared/nudgeWords.ts`).

## §43 A Bash command that waits 11 or 15 minutes in the TUI is never stopped, and its end wakes the model

2026-12-15, CC 2.1.347: the interactive TUI, on macOS in a python pty (160×50) and on
Linux arm64 in Docker inside tmux (the build from `npm pack
@anthropic-ai/claude-code-linux-arm64@2.1.347`), a throwaway `HOME`, `--permission-mode
bypassPermissions`, and a fake Messages API whose model made one Bash call: `sh
slowcmd.sh <N> <log>`, a script that writes a line to `<log>` every 15 s and prints
`done-marker-<N>` only at the end. One run per row.

| Bash call | N | First tool result | The command | The model woken |
| --- | --- | --- | --- | --- |
| no `timeout` (macOS) | 660 | at 120 s: "did not complete within its 120s timeout and was moved to the background" | ran all 660 s | at 667 s |
| no `timeout` (Linux) | 660 | the same, at 120 s | ran all 660 s | at 664 s |
| no `timeout` (macOS) | 900 | the same, at 120 s | ran all 900 s | at 909 s |
| `timeout: 600000` (macOS) | 660 | at 601 s: "did not complete within its 600s timeout and was moved to the background" | ran all 660 s | at 667 s |
| `run_in_background: true` (macOS) | 900 | at once: "Command running in background with ID: …" | ran all 900 s | at 909 s |

- No row's command was stopped: the log went on every 15 s up to its last line, and no
  signal reached it. The tool result no longer says "If it is still running after 10m in
  the background, it will be stopped" (§28's 2.1.328 text): it says "You will be notified
  when it completes. It is running now: do not start a second copy while it runs."
- When the command ended, CC sent the model a new request on its own, the TUI idle until
  then: a `task-notification` (§27) with `<status>completed</status>`, "(exit code 0)"
  and the `<output-file>` path. The output is not in the request: the file held
  `done-marker-<N>` and `[exited with code 0]`, for the model to read.

Koloft dependents: the waits of an agent command for the owner in `src/main/agentShim.ts`
(11 minutes at most on paper; the shim counts 50 ms polls, and a copy of its loop took 71 s
for 1200 of them, 60 s on paper, on a busy Mac on 2026-12-15, so about 13 minutes, still inside the 15 measured
here): the answer reaches a Claude Code agent whatever `timeout` it gave.

## §44 A copy run from a folder of its own, beside the person's own install

2026-12-24 and 2026-12-25, macOS 27.2 arm64, CC 2.1.293, 2.1.357 and 2.1.358 (each line
names the ones it ran on). Every run in a throwaway `HOME` against a stand-in Messages
API; the TUI in a python pty. "Copy" is the maker's program unpacked into a scratch folder,
"theirs" a native install of 2.1.357 or 2.1.358 in that `HOME`.

**The download.** `https://downloads.claude.ai/claude-code-releases/<version>/<platform>/`
holds `claude.app.tar.zst` (an app bundle, the program at
`claude.app/Contents/MacOS/claude`) and `claude.zst` (the bare program). `darwin-arm64`
answered for all three versions: 78.8 MB for 2.1.293, 120.5 MB for the two others, 241 and
337–340 MB unpacked. `darwin-x64` answered with about 125 MB and was not run. The sha256
matched `manifest.zst.json` (`platforms.<platform>.bundle.checksum` for the bundle,
`.checksum` for the bare one). macOS's own `tar` cannot unpack zstd and a plain Mac has no
`zstd`; Node 24's `zlib` can, 0.8 s for the bundle piped into `tar`.

**The signature.** All six programs are signed by "Anthropic PBC", team `Q6L2SF6YDW`, with
the identifier `com.anthropic.claude-code`, and meet one designated requirement. Checked
with `codesign --verify --strict` and a requirement on the team (PLATFORM§104), 0.15 s for
the bundle of 2.1.358. The same check refused that bundle after the download was cut at
60 MB, with one byte of the download changed, one byte of the program changed, a line added
to `Info.plist`, a file added, and signed again with no identity. A cut or changed download
also made Node or `tar` exit with an error, but leaves a program file behind.

**Updating itself.**

- 2.1.357 copy, nothing set: within one short session it installed 2.1.358 into
  `~/.local/share/claude/versions` and pointed `~/.local/bin/claude` at it.
- `DISABLE_AUTOUPDATER=1` in the environment (2.1.293 and 2.1.357) or in the `env` of a
  `--settings` file (2.1.357) stopped that: nothing under `~/.local`, no install keys in
  `~/.claude.json`. Beside a native install the copy left both its versions and its links as
  they were.
- The switch reaches the model's Bash tool in both forms. `claude` typed there is the one on
  `PATH`, theirs.
- The switch also turns off plugin updates: the marketplace page of `/plugin` on 2.1.358 no
  longer says "Auto-update is on for this marketplace and its installed plugins."
  `FORCE_AUTOUPDATE_PLUGINS=1` beside it brings the line back, in the environment or in the
  `env` of a `--settings` file (2.1.357). A plugin seen updating: §45.
- `claude doctor` says "Auto-updates: enabled", or "disabled (set by env: <name>)" for
  `DISABLE_AUTOUPDATER`, `DISABLE_UPDATES` and `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`,
  each in the environment, in the `env` of the person's settings and in that of the
  project's, and "disabled (config)" for `autoUpdates: false` in `~/.claude.json` (all three
  versions). `DISABLE_AUTOUPDATER: "0"` in the person's settings wins over a `1` in the
  environment, and a `1` in the `--settings` file wins over both: in 45 s the first installed
  2.1.358, the second nothing (2.1.357). `-p` and `setup-token` installed nothing in 48 and 50 s
  even with that `"0"` (2.1.357, one run each).

**The Keychain.** CC finds its sign-in by running `security find-generic-password` by name
from `PATH` (2.1.293 and 2.1.357), so the Keychain sees `/usr/bin/security`, never CC's
path. One made-up sign-in in a throwaway Keychain was found, with no box, by the bundles of
2.1.293, 2.1.357 and 2.1.358, by 2.1.358 at another path, and by its bare program: each went
on to "OAuth session expired and could not be refreshed" where one with no sign-in says "Not
logged in". `auth logout` from the other path removed it. Saving goes the same way: `mcp add
--client-secret` with a made-up secret ran `security -i` on 2.1.293, 2.1.357 and 2.1.358, one
after the other into the same Keychain item, with no box, and each kept what the ones before
had saved. A real sign-in was not run.

**An older version after a newer one.**

- A session made on 2.1.358 opened on 2.1.357 and on 2.1.293 with all of its history, was
  forked with `-p --resume --fork-session`, and opened on 2.1.358 again. `/rewind` restored
  the conversation; restoring files was offered, not run.
- 2.1.293 said "Session model claude-opus-5-6 could not be restored (not a model this version
  of Claude Code recognizes) — using the default model instead."
- 2.1.357 and 2.1.358 say nothing in that case: a session whose record names
  `claude-opus-7` (made up) resumed on Opus 5.6 without a word. Resumed with `--model
  claude-opus-7` they stay on it and warn "Model "claude-opus-7" isn't recognized · context
  assumed to be 1m tokens · update Claude Code"; 2.1.293 warns too.
- A program names every model it knows in its own bytes: `claude-opus-5-6` is in those of
  2.1.357 and 2.1.358 and not in 2.1.293's, and all the models from Opus 4 to 5.5 that were
  looked for are in both 2.1.293 and 2.1.358.
- 2.1.293 with that model in the settings, in `--model` or typed after `/model` asks the API
  for it, warns that "this version's model catalog" does not describe it, and keeps the
  session within 200k tokens. `opus` there means `claude-opus-5-5`, and the `/model` menu
  lists the new one only once it is set.
- A value it does not know in `~/.claude/settings.json` (`permissions.defaultMode` on
  2.1.293 and 2.1.358; `tui` and a text for `cleanupPeriodDays` on 2.1.358) opens a "Settings
  Error" question before the session starts and before any SessionStart hook: "Files with
  errors are skipped entirely, not just the invalid settings." An unknown hook event opens a
  "Settings Warning" and skips that entry only.
- `claude doctor` lists both kinds under "Invalid settings" and exits 0 either way. It asks
  the model nothing and takes 0.4 s on 2.1.293, about 2 s on 2.1.357 and 2.1.358, the first
  run up to 4.3 s. It reads the project's `.claude/settings.json` and `settings.local.json`
  of the folder it runs in and not those of a folder above, as the TUI does.
- `doctor` started no MCP server, hook, status line or key helper, the person's or the
  project's, also in a folder nobody has trusted and with the project's `env` naming another
  `PATH` (all three versions). What takes its time is the network, and `security` where the
  Keychain does not answer (5 s). Under `sandbox-exec` with no network, no new process and no
  writes it says the same about settings and updates in 0.07–0.18 s. With writes allowed and
  no network it leaves a file in `~/.claude/telemetry` each time. With new processes refused,
  2.1.293 exits 0 and prints nothing when it finds `security` on `PATH`; with `PATH=/bin` it
  answers.
- `-p` with such a setting goes on without the whole file; 2.1.357 and 2.1.358 say so on
  stderr, 2.1.293 does not.

**What else came along.** On 2.1.357 the copy and theirs listed the same tools, started the
same MCP server, ran the same SessionStart hook, a plugin's command and the status line.

**The `claude-cli://` helper.** With no native install, a copy makes `~/Applications/Claude
Code URL Handler.app`, whose program is a link to the copy's own path, and takes over the
link an npm-like install made; theirs takes it back at its next start. With a native install
the link stays `~/.local/bin/claude`. `disableDeepLinkRegistration: "disable"` in the
settings made no helper with no install present, and beside an npm-like install left the
helper that one had made as it was (2.1.293, 2.1.357). A `-p` run did not touch it.

**Background sessions share one supervisor per config home** (§5), whatever the version.
Theirs (2.1.358) running first: `--bg` from a 2.1.357 copy ran on 2.1.358. The copy first:
the first `--bg` from theirs ended the copy's supervisor and started its own, which took over
the running session and let it finish. The older one never takes over from the newer; its
`daemon status` warns that the two differ.

**What a copy says and hands on, run through Koloft's shim.** 2.1.357 downloaded by Koloft's
own code beside a native 2.1.358. A SessionStart hook's `systemMessage` in the `--settings`
file showed under the header with `tui` `default` and `fullscreen`; it does on 2.1.293 and
2.1.352 too (2026-12-25, linux-arm64). In the session's Bash
tool `claude --version` said 2.1.358, theirs, and so it did in a Workbench shell. The update
switches do reach the Bash tool, so theirs started there does not update itself in that run.

## §45 The same on a machine over SSH: the Linux builds

2026-12-28, CC 2.1.357 and 2.1.358 (each line names what it ran on), in throwaway Docker
machines on an arm64 Mac; the x64 ones emulated, no real x64 processor. TUI runs against a
stand-in Messages API.

**What can be had.** Under the address of §44, `claude` (bare) and `claude.zst` answered for
`linux-x64`, `linux-arm64`, `linux-x64-musl`, `linux-arm64-musl`, `darwin-arm64` and
`darwin-x64`, for 2.1.293 and 2.1.358. For 2.1.358 the bare ones are 317–351 MB, the `.zst`
ones 121–131 MB. `manifest.json` holds the sha256 of the bare ones, `manifest.zst.json` that
of the `.zst` ones; all four Linux builds of 2.1.358 matched.

**What can be checked there.** The Linux programs carry no signature to look at. Both
manifests have a PGP one beside them (`.sig`; key `claude-code.asc`, fingerprint `31DD DE24
DDFA B679 F42D 7BD2 BAA9 29FF 1A7E CACE`): `gpg` called it good for 2.1.293 and 2.1.358 and
bad once one digit was changed. The Debian, Ubuntu and Alpine images had no `gpg`, and the
maker's own `install.sh` checks the sha256 only. So a Linux machine can tell a broken or cut
download, not a download host that lies: checksum and program come from the same host, over
HTTPS. A Mac as the machine can also check the signature of §44; an ad-hoc signed program
was refused.

**Where they run.** The glibc builds of 2.1.358 answered `--version` on Debian 12, Ubuntu
18.04, CentOS 7, Amazon Linux 2 and Fedora 41, the musl ones on Alpine 3 with nothing added,
on both processors. The build for the other C library does not start. Of those images only
Fedora had `zstd`; the slim Debian and Ubuntu had neither `curl` nor `wget`.

**Updating itself** (2.1.357 copy in `~/.koloft/claude-cli/2.1.357` beside a native 2.1.357,
linux-arm64, about 45 s each). Nothing set: it installed 2.1.358 into
`~/.local/share/claude/versions` and pointed `~/.local/bin/claude` at it.
`DISABLE_AUTOUPDATER=1` in the `env` of a `--settings` file: neither changed, nor with a
background session running. `claude` in the session's Bash tool was theirs.

**Its program file taken away under a running session** (linux-arm64). The session goes on,
and its Bash tool and search work; `/proc/<pid>/exe` says "(deleted)". A `/fork` after that
runs whatever lies at the old path: with another version put there, that one; with nothing
there, the person's own `~/.local/bin/claude`. With the file left alone it runs the copy. The
background supervisor and its helpers show the copy's path in `/proc/*/exe`.

**`claude doctor`** (2.1.358) takes 0.05–0.1 s when its proxies point at a closed port, 0.5 s
with a network, and names updates and "Invalid settings" as in §44. In a folder nobody has
trusted, whose project names a `PATH`, a key helper, a hook, a status line and an MCP server,
it started none of them. With `npm` on `PATH` it runs `npm`; `PATH=/nonexistent` stops that,
and `DISABLE_TELEMETRY=1` the file in `~/.claude/telemetry`. It writes `~/.claude.json` when
there is none, `{` alone on the first line and no `hasCompletedOnboarding`. With a named
pipe as `settings.json` it hangs; on macOS, which has no `timeout`, `perl -e 'alarm shift; exec
@ARGV' 3` ended it after 3 s.

**Plugins.** A plugin that 2.1.357 at another path installed was listed as enabled by the
copy of 2.1.358, with the files in `~/.claude/plugins` unchanged; removed with the copy, it was
gone for the other too.

**Which switches turn updates off, and with which value** (2026-12-30, 2.1.357 and 2.1.358 alike,
linux-arm64, `claude doctor` with a clean environment and one switch each):

| variable | "disabled" | "enabled" |
|---|---|---|
| `DISABLE_AUTOUPDATER`, `DISABLE_UPDATES` | `1` (a space before it too), `true`, `yes`, `on` | `0`, `false`, `no`, `off`, empty, `2`, `abc` |
| `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` | any value that is not empty, `0` and `false` too | empty |
| `DISABLE_TELEMETRY`, `DO_NOT_TRACK`, `DISABLE_GROWTHBOOK`, `DISABLE_ERROR_REPORTING`, `DISABLE_UPGRADE_COMMAND`, `CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL`, `CLAUDE_CODE_AUTOUPDATER_DISABLED_BY_HOST`, `FORCE_AUTOUPDATE_PLUGINS` | | `1` |

With `DISABLE_AUTOUPDATER=1` and `FORCE_AUTOUPDATE_PLUGINS=1` it says "disabled": it speaks of
the program, not of the plugins.

**A plugin updating itself** (2026-12-30, 2.1.358, linux-arm64, one TUI run a line, a git
marketplace on localhost with `autoUpdate` on, 1.0.0 installed and 1.1.0 offered, a stand-in
Messages API, `DISABLE_AUTOUPDATER=1` in the `--settings` file each time; `--debug-file` says
"Plugin autoupdate: …"):

| beside it | plugin |
|---|---|
| `FORCE_AUTOUPDATE_PLUGINS=1` in the `--settings` file | 1.1.0 after 90 s |
| the same in the environment | 1.1.0 after 138 s |
| in the file, and `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` in the environment | 1.1.0 after 164 s |
| in the file, and `DISABLE_UPDATES=1` in the environment | 1.1.0 after 342 s |
| nothing, or `FORCE_AUTOUPDATE_PLUGINS` set to `0` or empty in the environment | "skipped (auto-updater disabled)" within 10 s of the start; watched for 20 s (2.1.357 too, with nothing) |

The wait before it differs from run to run.

**The switch in the machine's shell profile** (2026-12-30, the script of a remote tab over real
ssh to a throwaway Debian machine; a stand-in Messages API). A tab's script sees none of it, as
`ssh host command` reads neither a login shell's files nor an interactive shell's (PLATFORM§33).
A native 2.1.357 of the person's own in such a tab, about 50 s each:

| in the profile | Koloft hands over nothing | Koloft hands over the switches |
|---|---|---|
| `DISABLE_AUTOUPDATER=1`, end of `~/.bashrc` | installed 2.1.358 | stayed 2.1.357 |
| the same in `~/.zshrc` | installed 2.1.358 | stayed 2.1.357 |
| the same in fish's `config.fish`, under `status is-interactive` | not run | stayed 2.1.357 |
| `DISABLE_UPDATES=1` in a `sh` user's `~/.profile` | not run | stayed 2.1.357 |
| `DISABLE_AUTOUPDATER=0` in `~/.zshrc` | not run | installed 2.1.358 |
| nothing | not run | installed 2.1.358 |

With the switch in `~/.claude/settings.json` and nothing handed over it stayed 2.1.357.

**A model's name in the program's bytes** (§44): GNU `grep -F` finds one in 0.06–0.09 s and
says no in 0.3 s; Alpine's takes 1.6 s and 7.7 s.
