# Codex CLI contract ledger

Facts measured outside Koloft, and the limits of those measurements. These facts can
change when Codex changes. Koloft behavior belongs in its tests; this ledger does not
replace those tests or claim that every user configuration has been tested.

Sections 1–7 were checked on **2026-09-09**, on macOS arm64, using the independently
installed npm package **`@openai/codex@0.153.4`** (`codex-cli 0.153.4`), not the binary
bundled with the ChatGPT app. The relay probes used Node 24.13.0 and a Python PTY driver,
and every probe drove the real Codex TUI.

Protocol shapes were checked against that binary's `app-server generate-json-schema`
output and the [official app-server documentation](https://learn.chatgpt.com/docs/app-server).
Schema availability is distinguished from behavior actually seen on the wire.

## 1. Transport and initialization

**Measured with a real TUI and a separate read-only client.**

- `codex app-server --stdio` exchanges one JSON object per line on stdin/stdout.
- `codex --remote unix:///absolute/path/rpc.sock -C /absolute/workspace` connects using
  WebSocket over a Unix socket. A relay can forward this connection to one dedicated
  stdio app-server. Both the original TUI requests and server responses pass through
  that connection; a second observer connection is unnecessary.
- The TUI sends `initialize`, waits for its result, then sends `initialized` before
  normal requests. An independent client using this handshake successfully called
  `thread/list`; the response contained `data` and `nextCursor`.
- Koloft's history reads send `thread/list` with `archived` (true/false) and
  `sourceKinds: ["cli","vscode","appServer"]`; that these values select every user
  thread is not probed yet. On 0.162.1 (2026-10-11, a Node client on a stdio
  app-server in a throwaway `CODEX_HOME`, no login): the result is `{data, nextCursor,
  backwardsCursor}` (the last key new), each item carries `id, sessionId, preview,
  source, status, path, cwd, cliVersion, originator, historyMode, model, name, turns,
  …` (32 keys, counted again on 0.162.1 and 0.163.0 on 2026-10-16: `id, environments,
  extra, sessionId, forkedFromId, parentThreadId, preview, ephemeral, section,
  sectionEnteredAt, projectId, historyMode, modelProvider, model, reasoningEffort,
  createdAt, updatedAt, recencyAt, status, path, cwd, cliVersion, originator, source,
  canAcceptDirectInput, threadSource, agentNickname, agentRole, gitInfo, name,
  daybreakEnabled, turns`; `status {type: "notLoaded"}`, `turns []`, `historyMode
  "paginated"`; 0.169.0 adds `attachedToThreadId`, 33 keys, 2026-11-14 — and sends it
  with `experimentalApi` off or no `capabilities` at all, on 0.169.0 and 0.170.0 alike,
  2026-11-18); a rollout the full-screen TUI wrote has `source: "vscode"`, one `codex
  exec` wrote has `source: "exec"` and is left out by that list; `initialize` now also
  brings a `remoteControl/status/changed` notification. **0.163.0 adds `readStates` to
  the `thread/list` result** (a map from thread id to `{firstUnread: {type: "turn",
  turnId}, revision}`; the result keys are `data, readStates, nextCursor,
  backwardsCursor`), a `thread/readState/changed` notification (`{threadId,
  readState}`) sent just before each `idle` status, the methods
  `thread/readState/update` and `thread/items/read` (strings), and a `thread/list`
  param `excludedThreadIds` (one real id drops that thread; more than 100 entries or a
  non-UUID is refused with `-32602`); 0.162.1 ignores that param without a word, so
  Koloft cannot lean on it below 0.163.0 (2026-10-16, a Node client on a stdio
  app-server in a throwaway `CODEX_HOME`).
- Request IDs are strings **or numbers, including zero**. Startup and temporary title
  requests used strings; the real command approval request used numeric `0`.
- **Each line starts with what kind of message it is** (0.162.0, 2026-10-17: a Node
  client and a real `codex --remote` TUI on a stdio app-server in a throwaway
  `CODEX_HOME` holding a copied `auth.json`). The app-server writes a reply as
  `{"id":…,"result":…}` or `{"id":…,"error":…}`, a notification as `{"method":…,
  "params":…}`, and a request to the client with `method` first:
  `{"method":"item/commandExecution/requestApproval","id":0,"params":…}`. A line it
  cannot read gets an error with no `id` at all (`{"error":{"code":-32600,…}}`). The
  TUI writes its requests as `{"id":…,"method":…,"params":…}` and `initialized` as
  `{"method":…}`, all on one line. Koloft reads only these first keys to decide whether
  a line is worth parsing, and parses any line that starts some other way.
- **A signed-in start brings very large replies.** The TUI asks `plugin/list` (ids
  `plugin-list-…`) with no prompt typed; each reply was 16.5 MB (the OpenAI curated
  marketplace), and three came within about 75 seconds. A home with no login gets
  `{"marketplaces":[],…}` (101 bytes). On 2026-10-29 (0.162.0, a ChatGPT-signed-in
  `CODEX_HOME` in the real-model e2e case where a reopened Codex Alfred gets a Claude
  helper's report, measured with a log in
  `createCodexTransport`) a TUI resuming a thread asked four times as it opened; each
  reply was 24,187,552 bytes and three reached Koloft within 60 ms, faster than the TUI
  took them off its socket, so more than 64 MB waited to be sent to it at once.
  0.166.0 has a feature flag `plugin_discovery_prefetch` (`stable`, on), turned off with
  `--disable plugin_discovery_prefetch` (its notes: "Allow disabling plugin discovery
  prefetch at app-server startup"; read from `codex features list`, 2026-10-30); whether
  turning it off stops the TUI's `plugin/list` asks was not run.
- **A long session's `thread/resume` reply holds every turn in one frame, about a fifth
  to two fifths of the rollout's size.** 2026-11-12, codex-cli 0.166.0, a stdio
  `app-server` in a throwaway `CODEX_HOME` holding a copy of one real rollout and a fake
  API key (resuming needs no network): a 12.9 MB rollout with 9 turns was answered with
  a 5.1 MB frame holding 9 turns, a 55.6 MB rollout with 39 turns with a 12.0 MB frame
  holding 39 turns (turns counted as the rollout's `task_started`/`user_message` lines).
  Both replies began `{"id":2,"result"`. `JSON.parse` of the two frames took 11–13 ms and
  17–24 ms in plain Node 24.13.0 (five runs each); in Electron's main process not
  measured. Not probed: the size of a `thread/read` with `includeTurns: true` on the
  same threads.
- The TUI made its own `config/read` and `account/read` requests through the relay.
  Reading history through a different app-server is not evidence that it subscribes
  to a running TUI's events.
- **On 0.177.1 every turn object carries `clientTurnId`.** 2026-12-11, codex-cli 0.175.0
  and 0.177.1, a Node client on `app-server --stdio`, a stand-in Responses server: the
  `turn` in `turn/completed` and in `thread/turns/list` gained the key `clientTurnId`
  (`null`, as Koloft sends none; openai/codex#65807, #66236). On 0.175.0 the key is not
  there at all; §7's 0.175.0 entry, which had read the missing key as `null`, now says
  so. The experimental `thread/turns/list` rows also gained `metadata`.
  The other turn keys and every notification kind Koloft reads stayed the same (§7).
- **Checked on 2026-09-25 with the standalone 0.153.4 binary**, in a Python PTY at
  120×40, with a fresh `CODEX_HOME` holding only a trusted folder, a test provider on
  an unused localhost port, and a `version.json` whose `latest_version` was `0.156.1`
  (the value the real home had cached). The TUI drew an "✨ Update available! 0.153.4
  -> 0.156.1" box over its start screen. The same start with
  `-c check_for_update_on_startup=false` drew no such box. The key is a top-level
  config field in that binary's strings. Not probed yet: a `--remote` start — Koloft's
  only mode — with the same cached `version.json` and the key passed to the TUI alone.
  Under `--remote` the TUI reads its config from the app-server (`config/read`, above),
  so whether the TUI-side `-c` reaches the check is open.
- **The same transport on 0.179.0** (openai/codex#67990, #68266, #68325, #68357 change the
  managed daemon). 2026-12-18, against 0.178.0, the §7 pty and relay, one run per cell:
  the TUI started with `--remote unix://…` used the same request and notification methods
  with the app-server in a start, a turn, `/clear`, `/status`, `/compact` and an approval,
  and every request was answered (what `thread/start` carries changed: §11). No run started a daemon or wrote
  `packages/app-server-daemon` under its `CODEX_HOME`; the TUI and the app-server held no
  network socket in an idle start (`lsof`). The new `app-server --log-dir <DIR>`
  (openai/codex#67980) is not used by Koloft.

## 2. Foreground identity and native operations

**Measured by driving the actual TUI, waiting for each result, and recording request
and response IDs.** The sequence was initial session → `/new` → `/fork` →
`/resume <original UUID>` → `/exit`.

| Native operation | Observed wire behavior |
| --- | --- |
| Initial session | `thread/start`, with `ephemeral:false` and `threadSource:"user"`; its matching result supplied the foreground `thread.id` |
| `/new` | Two `thread/unsubscribe` requests for the old thread occurred before `thread/start`; the start response supplied a different ID |
| `/fork` | `thread/fork` targeted the current thread; its response supplied a new foreground ID; the old thread was unsubscribed afterward |
| `/resume <UUID>` | `thread/resume` returned that existing thread ID; the previous foreground thread was unsubscribed afterward |
| `/exit` | The foreground thread was unsubscribed, then the TUI disconnected and exited |

`thread/unsubscribe` returned `{ "status": "unsubscribed" }` in the real trace.
Unsubscribe also occurs during switching and temporary work: its presence alone does
not prove that the user exited. Two unsubscribes during `/new` is an observation, not
a requirement for recognizing that operation.

The same TUI connection created temporary title-generation threads using `thread/start`
with `ephemeral:true` and `threadSource:"system"`. They emitted their own turn events,
completed and were unsubscribed while the foreground thread went on, so a
`thread/start` on that connection is not always the foreground thread.

A fresh, empty session returned a non-null rollout `path` whose file **did not yet
exist**. A path in a start response does not prove that a session can already be
restored from disk. This was checked before submitting any prompt in the worktree probe.

**That `path` is the thread's whole record, readable as plain JSONL once a turn has run.**
2026-10-31, codex-cli 0.166.0, a Node client on `codex app-server` in a throwaway
`CODEX_HOME` holding a copy of this Mac's login (deleted afterwards), one real turn
("Reply with the single word PELICAN"): `thread/start` answered a non-null
`$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<time>-<thread id>.jsonl` that did not exist
yet; after `turn/completed`, `thread/list` gave the same `path`, and the file held 18
lines, every one JSON (`session_meta`, `turn_context`, `response_item` messages,
`event_msg` items, `token_usage_record`, …), with the prompt's words and the reply
`PELICAN` in an assistant record. So an agent handed that path can read what the
session was asked and said.

**Archived history is not directly resumable.** A separate probe archived one of its
own persisted threads with `thread/archive`, then launched the real TUI with
`resume <that UUID>`. The TUI sent `thread/resume` and received error `-32600`, stating
that the session is archived and must first be unarchived with `codex unarchive`.
It did not automatically send `thread/unarchive`. So a record that `thread/list`
returns with `archived:true` cannot be resumed as it is.

**A thread resumes in another folder without a question.** Checked 2026-10-08 with
codex-cli 0.159.3: `codex exec` (own `CODEX_HOME` with a copy of this Mac's login and
trust tables for two folders, deleted afterwards) started a thread in folder A; the
real TUI in a Python PTY then ran `codex -C <folder B> resume <id>` (no `--remote`).
It showed "Resuming session…", drew the old turn, and its footer named folder B; no
question about which folder to use came up in 12 s. The binary also holds a
`tui.resume_cwd` setting (`"session"` / `"current"`) and the labels "Always use session
directory" / "Always use current directory", so a question does exist somewhere; when
it shows was not found. The same line with `--remote` was not run.

**Native input and resize were checked separately.** Sending first-line text, LF,
second-line text, then CR through the PTY produced one user `turn/start`; its text
contained the two lines separated by `\n`: LF adds a line, CR submits. A `TIOCSWINSZ` change to 26 rows × 90 columns kept the TUI responsive,
and `/exit` still completed normally. This is a functional check, not a visual audit
of every terminal size or input method.

## 3. Approval, settings and login

**Measured with an isolated CODEX_HOME and a real write requiring approval.**

The TUI was started with `-a on-request -s read-only`. The model requested a shell
command that wrote `approved` to one file in the temporary probe repository. The server
sent `item/commandExecution/requestApproval`, carrying its request ID, `threadId`,
`turnId`, `itemId`, command, cwd, reason and `availableDecisions`. The original TUI
displayed the approval. Pressing **y** there produced a client reply with the same ID
and `{ "decision": "accept" }`; the file was then written and the turn completed.
The relay never answered the approval itself.

The approval dialog takes single keys, with no Enter after them: `y`, `1` or Enter
approve; `3` or Esc decline. Recorded from the Discord design round's probe notes
(2026-10-02, Codex 0.159.3, a real TUI); the setup was not re-run here.

**A key answers a dialog only once the TUI has had it for about 20 ms; earlier, it is
dropped.** 2026-11-05, codex-cli 0.166.0, `gpt-6-astra` at `low`, a throwaway
`CODEX_HOME` holding a copy of this Mac's login (deleted afterwards; `features.apps=false`,
`features.plugins=false`, `check_for_update_on_startup=false`, the folder trusted,
`approval_policy = "on-request"`, `sandbox_mode = "read-only"`), a Node WebSocket relay in
front of one `codex app-server --stdio` (`-c features.default_mode_request_user_input=true`
for the questions) logging every frame, the real TUI in a python pty (120×40) as `codex
--remote ws://127.0.0.1:<port> -a on-request -s read-only "<prompt>"`, a fresh TUI and
app-server per run, the key written alone at a set delay after the request frame passed
the relay; 33 runs.
- A `touch approved.txt` approval offered `availableDecisions: ["accept",
  {acceptWithExecpolicyAmendment: …}, "cancel"]`, drawn as "1. Yes, proceed (y) / 2. Yes,
  and don't ask again … (p) / 3. No, and tell Codex what to do differently (esc)". `y` 2 s
  after the request sent `{decision: "accept"}` 1–3 ms after the key (2 runs). Esc sent
  `{decision: "cancel"}` at once, and the turn then ended `turn/completed` `status:
  "interrupted"` 6 ms later (2 runs). A `requestUserInput` answered `2` 2 s after sent
  `{answers: {colour: {answers: ["Green"]}}}` 1 ms after the key (2 runs). Each taken
  answer was followed within 2 ms by `serverRequest/resolved` and `thread/status/changed`
  with `activeFlags: []`.
- The dialog was on screen 3–14 ms after the request. `y`, Esc or `2` written 2–13 ms
  after the request (12 runs, some after the dialog was drawn) was dropped: no reply,
  nothing in the composer, the dialog stayed for 15 s; the same key written again then
  was taken within 2 ms (12 of 12). From 22 ms on (and `2` once at 13 ms), every key was
  taken within 1 ms (17 runs). So a key from a person seconds later is taken at once; a
  dropped one never answers late.
- **Refusing with words: Esc alone, wait for the turn's end, then send the words.**
  2026-12-04, codex-cli 0.169.0, `gpt-6.2-astra` at `low`, the same relay and pty, a
  throwaway `CODEX_HOME` holding a copy of a signed-in login with its refresh token blanked
  (deleted afterwards), the screen read through `pyte` every 5 ms; 13 runs. Esc (or `3`,
  or `n`) on a `touch approved.txt` approval sent `{decision: "cancel"}` 0.2–0.9 ms after
  the key; `turn/completed` `status: "interrupted"` followed 4.6–9.3 ms after the key. The
  empty composer is drawn about 3 ms after the key, while the turn is still live, so the
  turn's end is the signal, not the screen. Text written 1.3 ms, 7.5 ms, 20 ms, 0.3 s and
  2 s after the Esc, then CR written on its own after `turn/completed`, sent one
  `turn/start` whose `input` was exactly that text (7 runs, a file-change approval among
  them). In the rollout the model then sees the refused call's `custom_tool_call_output`
  `"aborted by user after 2.1s"` and a developer message `<turn_aborted>…interrupted on
  purpose…</turn_aborted>` before the new user message, and it acted on both ("I'll run
  `pnpm exec touch approved.txt`"). No decision carries text: the schema offers `accept`,
  `acceptForSession`, `acceptWithExecpolicyAmendment`, `applyNetworkPolicyAmendment`,
  `decline` (turn goes on) and `cancel` (turn ends); this approval listed only `accept`,
  the amendment and `cancel`, and no TUI key sends `decline`. A `decline` sent from the
  relay closed the dialog and the turn went on to `completed`, with the call's output
  `Rejected("rejected by user")` (1 run). Row 3, "No, and tell Codex what to do
  differently", is the same as Esc: no text box opens.
- **Never write words while an approval is open, and never in the same write as the
  Esc.** Same setup. On a command approval `y` and Enter accept, `p` accepts and saves a
  `prefix_rule(… decision="allow")` to `CODEX_HOME/rules/default.rules`, `n`/`3`/Esc
  cancel, and `j`/`k` move the highlight (which changes what Enter does); other lowercase
  letters, `0`, `4`–`9`, space, all capitals and `. , - /` did nothing (2 sweeps; `1` and
  `2` not swept). A file-change approval also offers `a` ("don't ask again for these
  files"). `use pnpm` written into the open dialog answered with
  `acceptWithExecpolicyAmendment` at the `p`, ran the command, saved the rule, and left
  `npm` in the composer (1 run). Esc and `use pnpm instead` in one burst (under 0.01 ms
  apart) did the same: the Esc was taken together with the `u`, `p` accepted, and the rest,
  sent with Enter while that turn was still running, went out as `turn/steer` (2 runs).
  After a file-change cancel no `item/completed` came for the change, and the TUI kept
  showing "Added note.txt" though the file was not written. Not probed yet: a TUI inside
  tmux or over SSH.

- **Two commands the model calls in one reply are asked together, and answering the first
  changes no status.** 2026-12-05, codex-cli 0.169.0, macOS, a throwaway `HOME` and
  `CODEX_HOME` with no login, `model_provider` a fake Responses server on localhost
  (`wire_api = "responses"`) whose first reply held two `exec_command` calls (`touch
  a.txt`, `touch b.txt`); every request it got carried `parallel_tool_calls: true`. A
  Node client on a stdio `app-server` (`thread/start` with `approvalPolicy: "untrusted"`,
  `sandbox: "read-only"`, 2 runs; and `"on-request"`, `"workspace-write"` with both calls
  asking `sandbox_permissions: "require_escalated"`, 2 runs) answered each approval 2.5 s
  after the one before. Both `item/commandExecution/requestApproval` (ids 0 and 1) came
  in the same millisecond, after one `thread/status/changed` to `waitingOnApproval`;
  which call came first varied (`a` twice, `b` twice). Accepting id 0 brought
  `serverRequest/resolved` and nothing else: the status left `waitingOnApproval` only
  after id 1 was answered. The control, one call per reply (`touch a.txt`, then `touch
  b.txt` after its output), went `waitingOnApproval` → `activeFlags: []` for 80 ms →
  `waitingOnApproval` (1 run). The real TUI (`codex --remote ws://…` through a logging
  WebSocket relay to `app-server --listen ws://…`, a python pty 120×40, `-a on-request -s
  workspace-write`, 3 runs) drew the first request on the wire first ("$ touch a.txt"),
  and its `y` answered that id; after it, the dialog showed the other command at once.
  Its own OSC 7501 went `blocked` once and stayed there until both were answered.
  With more than two asks, or a model that takes a second, the order is another one: section 49.

Not probed yet: `…/requestApproval` for other item kinds. `item/tool/requestUserInput`
and `mcpServer/elicitation/request` were seen on the wire later (section 20).

The real model probes used a fresh temporary `CODEX_HOME`, populated with a local copy
of an available test login. Credentials were not printed or put in evidence files;
the source login was not changed and no login/logout action was performed. The TUI and
app-server used the same home and accepted its native configuration. An unauthenticated,
separate home also supported initialization and empty history reads.

For the small model probes, `features.apps=false` and `features.plugins=false` avoided
unrelated connector startup. The child-agent probe enabled `features.multi_agent`.
These probes **do not establish compatibility with every plugin, hook, connector or
custom model provider**.

## 4. Background commands and child agents

**Measured with the real TUI and model, without a second observer connection.**

### Background command

The main task ran `sleep 12; printf BG_COMMAND_FINISHED` with a short tool yield, then
gave its final response without waiting. The relay saw:

1. `item/started` for a `commandExecution` item, with `status:"inProgress"`,
   `source:"unifiedExecStartup"`, an item ID and a `processId`.
2. The main thread became `idle` and emitted `turn/completed` while the command was
   still running.
3. About nine seconds after the main turn completed, `item/completed` arrived for the
   same thread, turn and item, with `status:"completed"`, `exitCode:0` and the output.

Thus `turn/completed` does not imply that all commands are done. A command item can
outlast its turn; its later completion remains observable on the TUI connection.
The string `processId` is a tool handle, **not proof of an operating-system PID**.

**A command left running stays `inProgress` while the same turn waits on a question, and the
list names it.** Measured 2026-12-28, codex-cli 0.180.0 (darwin-arm64), `codex app-server
--stdio` driven by a Node script with `experimentalApi: true`, a throwaway `CODEX_HOME` whose
model was a stand-in Responses server, `default_mode_request_user_input = true`; 1 run. The
model called `exec_command {cmd: "sleep 25; echo done", yield_time_ms: 500}`, then
`request_user_input`. `item/started` (`inProgress`) came, then `item/tool/requestUserInput`,
and nothing more about the command until its `item/completed` 25 s after it began, the
question still open. `thread/backgroundTerminals/list` answered with the command 1 s into the
question, and `{data: []}` once it had ended.
Both calls in one reply, 1 run each the same day: with the command first, the same; with the
question first, the command did not start while the question was open (no `item/started` in
12 s, the list empty).

A command given no `yield_time_ms` returns after 10 s, and under `codex exec` it ends
with the run. 2026-11-19, codex-cli 0.169.0 on macOS, `codex exec --skip-git-repo-check
--dangerously-bypass-approvals-and-sandbox` with a throwaway `CODEX_HOME` whose
`config.toml` named a fake Responses provider (`wire_api = "responses"`, a local
`base_url`), whose model called `exec_command {cmd: "sleep 660; echo done-after-660"}`;
`ps` read every 15 s; one run. At 10 s the tool output read "Wall time: 10.0008 seconds
/ Process running with session ID 61240"; the fake model then ended the turn, `codex
exec` exited 0 at 15 s, and the `sleep` was gone at the same read. How long such a
command lives in the TUI, where the turn ends but the session goes on (above, 12 s),
was measured later up to 900 s: section 46.

### Child agent

The main task spawned a child that ran `sleep 12`, then immediately returned its own
final response without waiting. The relay saw:

1. A parent `collabAgentToolCall` for `tool:"spawnAgent"` began and completed. Its
   completed item supplied `receiverThreadIds:[childId]` and
   `agentsStates[childId].status:"pendingInit"`.
2. The child emitted its own `thread/status/changed` → `active`, `turn/started` and
   command item events through the same relay.
3. The parent emitted `idle` and `turn/completed` while the child was still working.
4. About fifteen seconds later, the child command completed, then its thread became
   `idle` and emitted `turn/completed`.

The completed **spawn tool call** is not completion of the **spawned child**.
The parent-child relationship comes from the collab item (or, on 0.166.0, the
sub-agent activity item below), not from treating every other thread on the wire as a
child. Temporary title threads share that wire too.

### Child agent announced as sub-agent activity

**Measured 2026-11-08, codex-cli 0.166.0, `codex app-server` driven by a Node script in a
throwaway `CODEX_HOME` holding a copy of this Mac's login (deleted afterwards), the
same prompt also run once in a real Koloft Codex tab; 2 runs.** `codex features list` in
an empty home still reads `multi_agent_v2 stable false`, yet the model's tool was
`spawn_agent {task_name, fork_turns, message}` and the child's path `/root/<task_name>`.
No `collabAgentToolCall` item came at all. The wire, in order:

1. On the parent thread, `item/started` then `item/completed`, both
   `{type: "subAgentActivity", kind: "started", agentThreadId, agentPath}`.
2. The child thread's own `thread/status/changed` (`idle` first, then `active`) and
   `turn/started`; its `commandExecution` items.
3. The parent's `idle` and `turn/completed` while the child still ran (`sleep 30`).
4. When the child ended: on the parent thread `item/started` of the same item with
   `kind: "completed"`, then the child's `idle` and `turn/completed`, then the parent's
   `item/completed` (`kind: "completed"`). The parent started no new turn within 80 s.

The 0.166.0 schema's `SubAgentActivityKind` is `started`, `interacted`, `interrupted`,
`completed`.

**`agentPath` is the child's name: `/root/<task_name>` (measured 2026-11-19, codex-cli
0.169.0 and 0.161.0, `codex app-server` driven by a Node script in a throwaway
`CODEX_HOME` whose model was a fake Responses-API server on localhost, no login, 1 run
each).** With `[features] multi_agent_v2 = true` the model got a `collaboration`
namespace whose `spawn_agent` takes `{task_name, message, fork_turns?, model?,
reasoning_effort?}` (`task_name`: lowercase letters, digits and underscores; a child of
`/root/a` named `b` is `/root/a/b`). The fake model called it with `task_name:
"lint_checker"`; on both versions every `subAgentActivity` item for that child, `started`
and `completed`, carried `agentPath: "/root/lint_checker"`. The 0.169.0 schema marks
`agentPath` required. No `thread/started` came for the child on that connection, and the
root thread's `agentNickname` and `agentRole` were `null`. Without `multi_agent_v2`
(0.169.0's defaults, and 0.161.0 with `multi_agent = true`), this fake model was offered no
spawn tool at all, so no
`collabAgentToolCall` item could be made; that item's 0.169.0 schema has no name field
(`prompt`, `model` and `reasoningEffort` only), so a child it announces is still named by
its thread ID.

**A spawn through `multi_agent_v1` is a `collabAgentToolCall` whose `prompt` is the task
(measured 2026-11-21, codex-cli 0.169.0, the same throwaway setup as section 12's web
search, `[features]` left at its defaults, 1 run).** Here the request did offer a
`namespace` tool `multi_agent_v1` holding `close_agent`, `resume_agent`, `send_input`,
`spawn_agent` and `wait_agent`; why the run above saw none was not probed. The fake
model called `spawn_agent {message: "Check the lint config"}`; the parent thread got
`item/started` `{type: "collabAgentToolCall", tool: "spawnAgent", status: "inProgress",
receiverThreadIds: [], prompt: "Check the lint config"}`, then `item/completed` with
`status: "completed"`, `receiverThreadIds: [<child>]` and `agentsStates[<child>].status:
"pendingInit"`. No `subAgentActivity` item came. The 0.169.0 `CollabAgentTool` values are
`spawnAgent`, `sendInput`, `resumeAgent`, `wait`, `closeAgent`, `sendMessage`,
`followupTask`, `interruptAgent`, `listAgents`.

### No Monitor; a server left in a background terminal

**Measured 2026-10-28, codex-cli 0.162.0 (`~/.codex/packages/standalone/current/bin/codex`),
macOS, `codex app-server --stdio` driven by a Node script, a fresh `CODEX_HOME` whose model
was a fake Responses-API server on localhost, `sandbox_mode = "danger-full-access"`, no
login, 1 run.**

- `codex features list` has no Monitor-like feature, and section 32's tool list has no
  tool that wakes the model on a running command's output; a command that outlives its
  turn ends with `item/completed` and starts no turn. The thread's only way to wait is
  `clock.sleep` inside a turn (section 32).
- The fake model answered with one `exec_command {cmd: "python3 -m http.server 18799",
  yield_time_ms: 1000}`, then a message. The item was `/bin/zsh -lc 'python3 -m
  http.server 18799'`, `inProgress`, `processId` `"71962"`; the turn completed with it
  still `inProgress`. `ps` then showed the server as a direct child of the app-server
  pid, its command line the interpreter's own file (`…/Python.app/Contents/MacOS/Python
  -m http.server 18799`).
- `thread/backgroundTerminals/list {threadId}` (an experimental method: it is in
  `codex app-server generate-json-schema --experimental` only, and `initialize` sent
  `capabilities.experimentalApi: true`) answered one entry `{itemId: "call_1", processId:
  "71962", command: "python3 -m http.server 18799", cwd, osPid: null, cpuPercent: null,
  rssKb: null}`: no OS PID on macOS.
- `thread/backgroundTerminals/clean {threadId}` answered `{}`, the item then completed
  `failed` with `exitCode: -1`, the process was gone and the list was empty. The binary's
  strings hold "thread/backgroundTerminals/clean failed in TUI", "/ps to view" and
  "/stop to close"; the TUI's `/ps` and `/stop` were not run.
- **`thread/backgroundTerminals/terminate {threadId, processId}` stops one command and
  starts no turn.** Measured 2026-12-10 on Codex 0.169.0 (darwin-arm64), `codex
  app-server --stdio` with a fake Responses provider, `initialize` with `experimentalApi:
  true`, two background commands in one thread; 1 run. The `processId` on the command's
  `item/started` (`"61024"`) is the one the list gives. Terminate answered `{terminated:
  true}`, at once came that item's `item/completed` with `status: "failed"`, `exitCode:
  -1`, the process was gone, the list held only the other command, which kept running, and
  the provider got no request after it (no new turn). The same call again answered
  `{terminated: false}`; a thread id the server does not know answered error `-32600`. The
  method, like `thread/queue/add` (§17), is in the `--experimental` schema only. Not
  probed: the call over Koloft's relay or a remote tab. A child agent's command: "A
  child agent's background command" below.

### A background command's output after its turn, and stopping it

Measured 2026-12-10, codex-cli 0.169.0 on macOS: `codex app-server --stdio` in a temp
`CODEX_HOME` with an API-key `auth.json`, `sandbox: workspace-write`, an in-process fake
Responses server that asked for two `exec_command` calls with `yield_time_ms: 1000`
(`until [ -f <work>/never.flag ]; do sleep 15; done` and `while true; do echo tick; sleep
20; done`), then ended the turn; 1 short run (40 s) and 1 long run (31 min,
`thread/backgroundTerminals/list` and `ps` read every 5 min).

- Both commands are direct children of the app-server process, and outlive
  `turn/completed`: both were alive and listed at 31 min, `ps` pcpu 0.0 each.
- A command that prints after its turn ended sends
  `item/commandExecution/outputDelta {threadId, turnId, itemId, delta}` for each print,
  with the item ID of its `item/started` (`"tick\n"` every 20 s in the long run); the
  quiet one sends nothing. This is the only per-command sign of life on the wire:
  `thread/backgroundTerminals/list` answered `osPid: null, cpuPercent: null, rssKb: null`
  for both on every ask, and its `processId` (e.g. `"88624"`) is the unified-exec session
  ID, not an OS PID (`ps` showed other PIDs). Not probed: the same list on Linux.
- A new plain turn on the thread leaves both running and still listed.
- The model is offered `exec_command`, `write_stdin`, `request_user_input`,
  `apply_patch`, `view_image`, `get_goal`, `create_goal`, `update_goal`, `tool_search`,
  `web_search`: no tool that lists or kills background terminals. `write_stdin
  {session_id: <processId>, chars: "\u0003"}` stops one: the `until` loop ended with exit
  130 and its item completed `failed`.
- The same holds over the generated schema (`codex app-server generate-json-schema
  --experimental`): `CommandExecutionOutputDeltaNotification` is
  `{threadId, turnId, itemId, delta}`.

### Stopping a background command on 0.177.1

Measured 2026-12-11, codex-cli 0.175.0 and 0.177.1 (darwin-arm64 npm packages), `codex
app-server --stdio` in a throwaway `CODEX_HOME` with Koloft's server `-c` list, a stand-in
Responses server whose model ran one `exec_command` with `yield_time_ms: 1000`: `trap 'echo
TERM >> <file>; exit 7' TERM` (and the same for HUP and INT), then `while true; do echo
tick; sleep 1; done`; 1 run per cell.

- **Unchanged:** the item starts `inProgress` with `source: "unifiedExecStartup"` and a
  `processId`, the turn completes while it runs, `item/commandExecution/outputDelta`
  comes once a second after that with the same `itemId`, and
  `thread/backgroundTerminals/list` gives the same entry (`osPid`, `cpuPercent`, `rssKb`
  all `null`).
- **`terminate` still stops it hard**: on both builds the command was gone in about 20 ms,
  its trap did not run, and the item completed `failed` with `exitCode: -1`; no new turn.
- **`clean` now asks first (openai/codex#66235)**: on 0.177.1 the TERM trap ran and the
  item completed `failed` with the command's own `exitCode: 7`; on 0.175.0 no trap ran
  and the exit code was `-1`.
- **When the app-server itself ends** (stdin closed, SIGTERM or SIGHUP) the command was
  gone in 23–420 ms on both builds and its trap did not run.
- **The model's note on running commands is shorter (openai/codex#66229).** While a
  command runs, the next turn's request holds a `developer` message before the prompt:
  on 0.175.0 a paragraph ending `<id>: running`, on 0.177.1 the one line
  `<command_sessions>running <id></command_sessions>`.

Koloft's Stop button sends `terminate` (still `-1`) and never `clean`, and drops the row on
any `failed` item; it reads `exitCode` only in `itemFinished` (a `failed` command with an
exit code above 0 counts as finished) and never reads that note, so its Stop button sees
no change. The TUI's own `/stop` (§4 above) may send `clean`; if it does, a stopped
command now completes `failed` with an exit code above 0 and `itemFinished` counts it as
finished, where `-1` did not (inferred, not checked: `/stop` was not run in a tab).

### A child agent's background command, stopping it, and closing the child

Measured 2026-12-11, codex-cli 0.169.0 (Homebrew) and 0.177.1 (darwin-arm64 npm
package), a bare `codex app-server --stdio` (no Koloft `-c` list) in a throwaway
`CODEX_HOME` whose model was a fake Responses provider on localhost, `initialize` with
`experimentalApi: true`, `sandbox: danger-full-access`. The fake model had the parent
call `spawn_agent` (the `multi_agent_v1` namespace by default; `collaboration`, with
`task_name`, under `[features] multi_agent_v2 = true`) and the child run one
`exec_command {cmd: "while true; do echo tick; sleep 1; done", yield_time_ms: 1000}`,
then end its turn. 1 run per version and spawn kind, plus one 150 s idle run per kind on
0.177.1 and one close run per version.

- **The command is the child's.** `item/started` of the `commandExecution` carries the
  child's `threadId`, `status: "inProgress"`, `source: "unifiedExecStartup"` and a
  `processId`; its `outputDelta` comes on the child's thread, and
  `thread/backgroundTerminals/list` lists it under the child's thread only (the parent's
  list is empty).
- **It outlives the child's turn and the child's end.** It ran on after the child's
  `turn/completed`, and on the spawn through `multi_agent_v2` after the parent's
  `subAgentActivity` `kind: "completed"`. Left 150 s, neither child's thread unloaded, no
  frame but the command's `outputDelta` came, and it was still listed.
- **With `multi_agent_v2` the parent says the child ended before the child's last turn
  ends**: on both versions the parent's `item/started` `subAgentActivity`
  `kind: "completed"` came before the child's `idle` and `turn/completed`, then the
  parent's `item/completed` of it. The command's `item/started` came before both.
- **`terminate` stops it only with the child's thread ID.**
  `{threadId: <parent>, processId}` answered `{terminated: false}` and the command ran
  on; `{threadId: <child>, processId}` answered `{terminated: true}`, the command was
  gone in 16–22 ms, its `item/completed` came on the child's thread with
  `status: "failed"`, `exitCode: -1`, and no model request followed, on both versions,
  both spawn kinds, also after the 150 s.
- **`close_agent` ends the child's commands without a word** (`multi_agent_v1`, both
  versions). The parent's `closeAgent` `collabAgentToolCall` came with
  `agentsStates[<child>].status: "completed"` (not `shutdown`), just after the child's
  `thread/status/changed` to `notLoaded`; the command was gone within 60 ms of the
  turn's start, and no `item/completed` came for it. `list` and `terminate` on the child
  then answered error `-32600` "thread not found".

- **`interrupt_agent` leaves the child's commands running** (`multi_agent_v2`, measured
  2026-12-30, codex-cli 0.161.0 and 0.180.0, 1 run each): 1.5 s after the child's
  `turn/completed` `interrupted`, `list` on the child's thread still held its `sleep`, whose
  `item/completed` came at its own time with `exitCode: 0`.

Not probed: the same over a remote machine's app-server; what a child reported `shutdown` or
`notFound` does to its commands.

### A finished child agent after its conversation is stopped and resumed

Measured 2026-12-29, codex-cli 0.161.0 and 0.180.0 (darwin-arm64 npm packages), a bare
`codex app-server --stdio` (no Koloft `-c` list) in a throwaway `CODEX_HOME` whose model
was a stand-in Responses server on localhost, `[features]` at its defaults, so the spawn
went through `multi_agent_v1`. The parent called `spawn_agent` and ended its turn; the
child answered 2 to 3 s later and ended its own; no `close_agent`. The app-server then got
SIGTERM, a new one sent `thread/resume` for the parent, and a new turn had the model call
one tool. 1 run per version and case, plus one per version without the restart.

- **The child's result is kept.** The first model request after the resume holds the
  parent's earlier messages and a `user` message `<subagent_notification>` with the child's
  `agent_path` (its thread ID) and `status: {completed: "<its last message>"}`, though the
  parent had taken no turn since the child ended.
- **The child is not loaded**: `thread/loaded/list` holds the parent alone. What the model
  gets back from each tool, on both versions:

  | Tool, with the old child's ID | Answer to the model |
  | --- | --- |
  | `send_input` | `agent with id <id> not found` |
  | `close_agent` | `agent with id <id> not found` |
  | `wait_agent` | `{"status":{"<id>":"not_found"},"timed_out":false}`, at once |
  | `resume_agent` | `{"status":"pending_init"}` |

  The turn went on and completed each time. On 0.161.0 the refused call is a
  `collabAgentToolCall` with `status: "failed"` and `agentsStates[<child>].status:
  "notFound"`; on 0.180.0 a refused `sendInput` or `closeAgent` sends no item, and a
  refused `wait` is a `failed` item with no receivers.
- **`resume_agent` brings the child back.** Its item (`tool: "resumeAgent"`) completes with
  `pendingInit` after the child's `thread/status/changed` to `idle`, and no turn starts.
  `send_input`, `wait_agent` and `close_agent` then work as before the stop.
- **`send_input` to a finished child gives the state from before the new work.** Its
  completed item says `completed` (or `pendingInit` after a `resume_agent`), then come the
  child's `active` and `turn/started`. In 1 of 4 runs (0.161.0) that item came after the
  child's `turn/started`, so an `agentsStates` value can be older than the child's own
  events.
- The real TUI (`codex resume <id>` in a Python PTY, 1 run per version) redrew the
  conversation, showed no error, and took the next prompt.

- **On a new connection to the same server, a finished child's work shows only in its
  `thread/status/changed`** (both versions, `app-server --listen ws://…`, the first client
  dropped, the second sent `thread/resume` for the parent alone; 1 run per version and
  case). `send_input` right after that worked and the child's `active` and `idle` came, but
  none of its `turn/started`, `turn/completed` or item events.
- **A finished child nobody follows is closed 60 s after the connection dropped**:
  `notLoaded` and `thread/closed` came on the new connection, and `send_input` then
  answered `agent with id <id> not found`. A command that such a child started in its new
  work, and left running, was alive before that close and gone after it (1 run per version).

Not probed: Linux; a child of a child; `multi_agent_v2`, whose child leaves the row when
it ends.

### No turn of the main agent follows a child's end

Measured 2026-12-29, codex-cli 0.161.0 and 0.180.0 (darwin-arm64 npm packages), a throwaway
`CODEX_HOME` whose model was a stand-in Responses server on localhost. The main agent started
one child and ended its turn; the child answered 6 s later. 1 run per version and case.

- **The main agent stays at rest**: no `turn/started` on its thread and no model request in the
  120 s after the child's `turn/completed` (bare `codex app-server --stdio`), for a child
  started through `multi_agent_v1` and through `multi_agent_v2`; none in 60 s after a
  `multi_agent_v1` child whose model request was refused (`systemError`, turn `failed`). In the
  real TUI, 40 s watched, no model request either, both spawn kinds. The child's result waits
  in the conversation for the next turn somebody else starts.
- **The order around it**: the child's `active` and `turn/started` come before the main agent's
  `idle` and `turn/completed`, so a child is at work by the time the main agent's turn is over.
  At its end a `multi_agent_v1` child says `idle` (or `systemError`), then `turn/completed`, and
  the main thread gets no turn, status or child item; a `multi_agent_v2` child's
  `subAgentActivity` `kind: "completed"` starts on the main thread just before that on 0.180.0
  (6 of 6 ends) and just after it on 0.161.0 (5 of 6).
- **A `multi_agent_v2` child whose model request was refused never comes as `completed`** (3 runs
  per version, 8 s watched): only its own `systemError` and a `failed` `turn/completed`.
- **An interrupted child looks finished for a moment** (measured 2026-12-30, both versions and
  spawn kinds, `turn/interrupt` sent for the child's turn; 1 run each): `idle` comes first and
  `turn/completed` with `status: "interrupted"` up to 1 ms after it; no `subAgentActivity` tells
  of it.
- **A `multi_agent_v2` child that has ended takes new work** (1 run per version): the main agent's
  `followup_task` came as `item/started` and `item/completed` of a `subAgentActivity` with `kind:
  "interacted"`, then the child's `active` and `turn/started`; no `kind: "started"` came again.
  The main agent's turn ended 4 s before the child's, whose end came as `completed` once more.

Not probed: Linux; a main agent with an active goal, whose turns Codex starts by itself.

Koloft dependents: `SessionRuntime.parkedWork` and `CronRunner.whatHoldsItOpen`: a scheduled run
that closes when done need not wait for a turn after its helpers have finished. It stays open over
one that failed or was interrupted.

### A child agent, read by a client that comes later

Measured 2026-12-29, codex-cli 0.161.0 and 0.180.0 (darwin-arm64 npm packages), `codex
app-server --listen ws://…` in a throwaway `CODEX_HOME` with a stand-in Responses server, no
TUI. The first client started a parent whose model called `spawn_agent` once, then dropped; a
second one came 1 s later and resumed the parent. `multi_agent_v1` and `multi_agent_v2`, the
child at work, asking for an approval, or finished; 1 run per version and case, both versions
the same.

- **The child is loaded, and `thread/read` tells its state**: `active` with `activeFlags: []`
  at work, `active` with `["waitingOnApproval"]` while it asks, `idle` once it has finished.
- **`source` tells its name and how it was spawned**: `{subAgent: {thread_spawn:
  {parent_thread_id, depth: 1, agent_path, agent_nickname, agent_role: null}}}`. `agent_path`
  is `/root/<task_name>` for `multi_agent_v2` and `null` for `multi_agent_v1`. The nickname
  (`Pauli`) is in the spawn's answer to the model and in no item of the parent.
- **Once the second client resumed the child it hears its end** as the first one would have:
  the child's `idle` and `turn/completed`, and for `multi_agent_v2` the parent's
  `subAgentActivity` `kind: "completed"`, which on 0.161.0 came after them. A waiting approval
  is sent to it again.
- **How its last turn ended is told by `thread/turns/list`** `{threadId, limit: 1, sortDirection:
  "desc", itemsView: "notLoaded"}` (measured 2026-12-30, the same setup, 1 run per version, spawn
  kind and end): one turn with `status` `completed`, `failed` or `interrupted` and no items.
  `thread/read` says `systemError` for a failed child, but `idle` for a finished and for an
  interrupted one alike.
- **A `multi_agent_v2` child its parent stopped with `interrupt_agent {target}` reads the same
  as one interrupted by a client** (measured 2026-12-30, 1 run per version): the parent's
  `subAgentActivity` `interrupted`, then up to 3 ms later the child's `idle` and `turn/completed`
  `interrupted`; 3 s later `thread/read` says `idle` and `thread/turns/list` `interrupted`.
- **A `collabAgentToolCall`'s `item/started` names the child but not its state** (measured
  2026-12-30, 1 run per version): for `wait`, `sendInput`, `resumeAgent` and `closeAgent`
  `agentsStates` is empty until `item/completed`.
- **A child's `thread/status/changed` comes also to a client that did not resume it.**
- **A finished child it does not resume is closed 60 s after the first client dropped**, for
  `multi_agent_v2` too.

Koloft dependents: `CodexSessions.takeUpItsHelpers` and `CodexObservation.helpersToTakeUp`.

### New work, or only a message, for a `multi_agent_v2` child

Measured 2026-12-30, codex-cli 0.161.0 and 0.180.0 (darwin-arm64 npm packages), `codex
app-server --stdio` in a throwaway `CODEX_HOME` with `[features] multi_agent_v2 = true` and a
stand-in Responses server, no login. 1 run per version and case, 7 for the child still at
work; both versions the same unless said.

- **`followup_task` and `send_message` look the same on the parent**: `item/started`, then
  `item/completed` `subAgentActivity` `kind: "interacted"` with the child's `agentPath`.
  `started` never comes a second time for a child.
- **`send_message` starts no turn**: after it nothing came on the thread of a finished child in
  8 s, and a child at work ended its turn and took no other.
- **`followup_task` to a child that finished, failed or was interrupted**: the `interacted`
  pair, then within 3 ms the child's `active` and `turn/started`. It ends like the first time.
- **`followup_task` to a child still at work**: the `interacted` pair at once. When the turn
  that runs ends, `completed` comes on the parent as for any end, and 3 to 6 ms later the
  child's `active` and `turn/started`, with no second `interacted`. In all 14 runs the parent's
  `item/completed` of `completed` came before that `active`.
- **Only the child's own `active` says it works again**, then.
- **`interrupt_agent` while the child waits for an approval sends no `active` any more** (3 runs
  per version): the parent's `interrupted` pair, the child's `idle` and `turn/completed`
  `interrupted`, then `serverRequest/resolved`.
- A `completed` item's `id` is `subagent-completed-<turn ID of the child>`.
- A child whose turn failed goes to `systemError` and `turn/completed` `failed`, and no
  `completed` or `interrupted` item comes for it.

Koloft dependent: `CodexObservation.observeActivity`.

### A background command whose conversation the tab left

Measured 2026-12-28, codex-cli 0.161.0 and 0.180.0 (darwin-arm64) and 0.180.0
(linux-arm64, the app-server in Docker), the real macOS TUI on a relay in front of `codex
app-server --listen ws://…`, a stand-in Responses server whose model ran one
`exec_command` that sleeps 78 to 200 s with `yield_time_ms: 1000`, then ended the turn; 1
run per case.

- **`/new` ends it a minute later without a word** (all three). The TUI sends
  `thread/start` and, once answered, `thread/unsubscribe` of the thread it left. The
  command ran on and was listed 52 s later; at 60 s came `thread/status/changed`
  `notLoaded` and `thread/closed` for that thread, the process was gone, no
  `item/completed` came, and `list` answered `-32600` "thread not found".
- **A `thread/resume {threadId, excludeTurns: true}` after that unsubscribe keeps it**
  (both macOS builds), sent on the TUI's own connection: a 78 s command ran to its end,
  its `item/completed` came with `exitCode: 0`, and the thread was still loaded 35 s
  later. The TUI drew nothing of it.
- `list` and `terminate` work with the left thread's ID (both macOS builds): `{terminated:
  true}`, the command gone within 0.8 s.
- **A child agent's command goes the same way** (0.180.0, `multi_agent_v1`): the TUI also
  unsubscribes the child's thread, and 60 s later both threads closed and the command was
  gone.
- **A child in the middle of its turn** when `/new` comes: 0.161.0 unsubscribes its thread
  too and no event of it comes after that; 0.180.0 does not, and its events go on
  (`multi_agent_v1` and `multi_agent_v2`; watched 25 s, and 68 s once on 0.180.0, where
  its turn outlived the close of its parent's thread).
- **Left in the middle of the turn** (0.180.0, §21) the thread is never unsubscribed: the
  command the turn left running was alive and listed 75 s after that turn had ended.

So Koloft follows a left thread while a command of it runs, and unsubscribes it once the
last one is over.

### A helper's background command after the client that watched it is gone

Measured 2026-12-29, codex-cli 0.180.0 (linux-arm64, npm package) in Docker, `codex
app-server --listen ws://…` in a throwaway `CODEX_HOME`, a stand-in Responses server whose
parent called `spawn_agent` (`multi_agent_v1`) and whose child ran one `exec_command` that
sleeps about 300 s with `yield_time_ms: 1000`; both turns over, the only client gone, a second
client 1 s later; no TUI; watched 100 s; 2 runs for each of the first two cases.

- **Nobody follows the child: its command is killed 60 s later** (59 and 60 s), though the
  second client had resumed the parent. `thread/status/changed` `notLoaded` and
  `thread/closed` came for the child, no `item/completed`, and `list` then answered `-32600`
  "thread not found". `thread/read` and `thread/backgroundTerminals/list` on the child do not
  keep it.
- **`thread/resume {threadId: <child>, excludeTurns: true}` keeps it**, also when nobody
  resumed the parent: the parent's thread closed after 60 s and the child's command ran on,
  still listed after 100 s.
- **The resumed child tells its end**: a 40 s command's `item/completed` (`exitCode: 0`) came to
  the second client on the child's thread (1 run).
- `thread/read` gives the child's `parentThreadId`; the parent's own `list` is empty.

One run on macOS on 2026-12-28 with the real TUI still saw such a command 80 s after Koloft was
back; what the TUI follows there was not looked at.

Koloft dependents: `CodexSessions.learnTurnsStillRunningUnseen` and
`CodexObservation.followAHelperFoundLoaded` in `src/agents/codex/main`.

### Schema limits

The 0.153.4 generated schemas declare:

| Shape | Fields relevant to activity |
| --- | --- |
| `ThreadStatus` | `notLoaded`, `idle`, `systemError`, or `active` with `activeFlags` |
| `ThreadActiveFlag` | Only `waitingOnApproval` and `waitingOnUserInput` |
| `commandExecution` | Item ID, command, cwd, status; optional process ID, exit code, duration and output |
| `CommandExecutionStatus` | `inProgress`, `completed`, `failed`, `declined` |
| `TerminalInteractionNotification` | Thread ID, turn ID, item ID, process ID and stdin text |
| `collabAgentToolCall` | Tool, sender thread ID, receiver thread IDs, tool-call status and last-known agent states |
| `CollabAgentStatus` | `pendingInit`, `running`, `interrupted`, `completed`, `errored`, `shutdown`, `notFound` |
| `thread/backgroundTerminals/list` | Per-thread entries with command, cwd, item ID and process ID; optional OS PID, CPU and RSS |

The background-terminal list and terminal-interaction shapes were inspected in the
schema, **not used as evidence for the lifecycle tests above**. No inspected field
reliably distinguishes a finite background job from a resident development server.
Command text, low CPU, an open terminal or `ThreadStatus.active` do not prove that
distinction either. A still-open command does not by itself show that the agent is
still reasoning.

## 5. Process exit and crash boundaries

**Measured with the real 0.153.4 app-server running a streaming `command/exec`
(`sleep 30`, not a model turn); its Node host was killed with SIGKILL.** The host's
pipe closed. After 1.5 seconds, host, app-server and command PID were all gone, with no
stop code run by the host.

The schema describes command processes as connection-scoped and says connection
closure terminates them; the result confirms that case. It does not establish the same
behavior for a detached shell daemon, an MCP server or a nested tool, so nothing here
says Codex reclaims a descendant that has left its process group.

**An app-server whose host was killed outlives it and keeps its thread locked.** Measured
2026-10-09, codex 0.162.0, a hidden Koloft build in a scratch `HOME` and `CODEX_HOME`:
one Codex tab ran one turn, then Koloft's main process got SIGKILL. The TUI died at once;
the detached `codex app-server --stdio -c …` was re-parented to pid 1 and
exited on its own 13.7–13.9 s later. A relaunched Koloft that resumed the same thread
while it lived (1.1 s after the kill, two runs) got, within 0.4 s, "This conversation is
open in another app — Close it there and press R to continue here"; pressing `r` after
the old app-server had exited resumed in 0.2 s, and a resume ~20 s after the kill was
normal. With four app-servers resuming one thread at once, three showed the same lock.

**Every way a person quits the TUI exits 0**: `/exit`, `/quit`, Ctrl+C and Ctrl+D at an
empty composer (one press is enough; it prints the `codex resume <id>` line first).
Measured 2026-10-29, codex 0.166.0, a python pty 80×24, the owner's own `CODEX_HOME`.

**A TUI ended by a signal dies by that signal**: SIGTERM, SIGHUP, SIGINT and SIGKILL each
showed as the signal itself, never as an exit code, at an idle composer. Measured
2026-12-30, codex 0.180.0 darwin-arm64, a python pty, a scratch `CODEX_HOME`, one run each.

**From 0.166.0 the npm `codex` is one process.** Its `bin/codex.js` replaces itself with
the native binary (`execve`), so the pid that ran `node …/.bin/codex` becomes
`…/codex-darwin-arm64/vendor/…/bin/codex` with the same arguments; on 0.165.0 the same
command was a `node` process with the native binary as its child (2026-10-30, `ps` of a
running TUI and app-server per build). Koloft kills a tab's process group by pid, and
finds a left-over or remote app-server by its `app-server --stdio` arguments, which
`ps` showed kept; that both still work, and that a Workbench shell's title now shows
`codex` where it showed `node`, is inferred from that `ps`, not run (the real-binary
e2e specs passed on 0.166.0, section 7).

Koloft's own stop, ownership and retry rules are product rules, covered by
`test/unit/codexTransport.test.ts`, not Codex facts.

## 6. Worktree boundary

**Measured without a model call.** In a temporary repository with a committed baseline,
Git created a linked worktree. The real TUI and app-server ran in that checkout using
`-C`. The returned thread cwd matched it. After native `/exit`, the checkout directory,
branch and HEAD were still present and unchanged. Koloft dependents:
`removesItsWorktreeAsItExits` in `src/agents/codex/agent.ts` and `worktreeExitWatch` in
`src/agents/codex/main/backend.ts`.

**Codex 0.162.0 makes worktrees of its own ("managed worktrees"), on by default.**
Read 2026-10-11 from Codex CLI 0.162.1: `codex features list` prints `worktrees stable
true` (on 0.164.0, 2026-10-23, `worktrees removed true` — the flag is gone and the
feature always on, while `--worktree` is still in `codex --help` and `resume --help`);
`codex`, `exec`, `resume` and `fork` take `--worktree` ("Run the session in a new
managed Git worktree"); the strings hold the MCP tools `codex_worktrees/create_worktree`
("Defaults to the repository's remote default branch, not the current branch"),
`get_worktree_creation_status` and `list_worktrees` (which TUI offers them to the
model: below); and the TUI's strings hold a
picker "Where should the new conversation run?" / "Where should the forked conversation
run?" with "Use current Git worktree", "Create new Git worktree", "Continue current
conversation" and "Start new conversation", and "Managed worktrees are only supported
for local sessions" / "require a local Git repository" / "The source project is not
trusted".

**A TUI started with `--remote` gets no managed worktrees at all.** Measured
2026-11-05 on codex-cli 0.166.0 (standalone build, macOS arm64) with no login: a
throwaway `CODEX_HOME` holding a made-up API key, a stand-in Responses server that
made the tool calls a model would, and the real TUI in a Python PTY. With `--remote
unix://…` the TUI reached either a relay to `codex app-server --stdio` that logged
every line both ways, or `codex app-server --listen unix://…` directly; both gave the
same result. The app-server ran with no `-c` overrides. The repository had `main`
pushed to a bare `origin` and a checked-out `feature` branch one commit ahead, plus
one uncommitted file. The npm package was not run.

- **Where they go:** `$CODEX_HOME/worktrees/<id>/<repository folder name>`, a linked
  Git worktree on a detached HEAD, with a `.metadata_never_index` file in
  `$CODEX_HOME/worktrees`; the five checkouts made had ids of 4 hex digits (`1bf0`,
  `56b5`, `0e31`, `816c`, `80d5`). With `CODEX_HOME` set apart from `$HOME/.codex`,
  nothing went under `$HOME`. The uncommitted file was not in the `exec --worktree`
  checkout.
- **`codex exec --worktree`** makes the checkout before it reads the prompt, from the
  commit checked out (`feature`), and the session's workdir is the new checkout.
- **`create_worktree` in a TUI with no `--remote`** (`--no-daemon`): the tools are not
  in the model's tool list; `tool_search` names the source `codex_worktrees`, and a
  search returns the namespace `mcp__codex_worktrees` with `create_worktree`
  (`allowAsync: true` required, `ref` optional), `list_worktrees` and
  `get_worktree_creation_status` (`operationId`). The call answers `{"type":
  "pending", "operationId": …}`; the status call then answers `{"type": "created",
  "worktree": {"root", "workspaceRoot", "sourceCwd"}, "message": "Keep the task cwd.
  Use the returned workspaceRoot explicitly and request filesystem permissions if
  needed."}`. The checkout was made from `origin/main`, not from `feature`. The
  thread's `cwd` in its rollout stayed the first folder for the whole turn: the thread
  does not move, the model is told to work in the other folder by its path.
- **The same TUI with `--remote unix://…`:** its `thread/start` carries
  `dynamicTools` with one namespace, `codex_tui` (`list_threads`,
  `list_archived_threads`, `read_thread`, `wait_threads`, `set_thread_title`,
  `set_thread_archived`, all `deferLoading`), and no worktree tool; the model's
  `tool_search` lists only "Dynamic tools" and "Multi-agent tools", so the model is
  never offered `create_worktree` and no checkout was made.
- **`/new` and `/fork`:** with `--remote` the TUI sends a fresh `thread/start` (or
  `thread/fork`) with the same `cwd` at once, and no picker shows; with no `--remote`
  `/new` shows "Where should the new conversation run?" (`/fork` with no `--remote`
  not run).
- **`codex --remote … --worktree`** prints "Error: `--worktree` is only supported for
  local sessions" and exits before it connects.
- **`--disable worktrees`** changes nothing on 0.166.0: a TUI with no `--remote` still
  offers the tools and makes the checkout.

Not probed yet: a TUI on the shared background app-server (no `--no-daemon`, no
`--remote`), a `ws://` remote, an app-server on Linux, one given an enclosing app's
`-c` overrides, and the agents panel's "new worktree" key (`agents.new_worktree` in
the TUI's key map) under `--remote`.

**A thread goes on in a worktree deleted and made again at the same path.** Checked
2026-10-25 with codex-cli 0.162.0 and this Mac's own login: `codex app-server` (stdio)
started a thread in a linked worktree `<repo>/.claude/worktrees/lost` on branch
`worktree-lost`, and one turn was told a code word. The app-server was stopped, the
folder deleted, `git worktree remove` and `git worktree add <path> worktree-lost` made
it again, and a new app-server's `thread/resume {threadId, cwd: <same path>}` returned
the same thread id and cwd; the next turn answered the code word. The thread was
archived afterwards.

## 7. Rechecking a CLI upgrade

Each dated section names the binary it ran: 0.153.4, 0.159.3, 0.161.0, 0.162.x, 0.163.0,
0.164.0, 0.165.0, 0.166.0, 0.167.0, 0.167.1, 0.167.2, 0.168.0, 0.169.0, 0.170.0, 0.171.0, 0.172.0, 0.173.0, 0.174.0, 0.175.0, 0.177.1, 0.177.3, 0.177.4, 0.178.0, 0.179.0 or 0.180.0. Koloft
keeps the newest version rechecked here (`TESTED_CODEX_VERSION` in
`src/agents/codex/shared/codexMinimum.ts`, a full version; the dated entries below call its
first two numbers `TESTED_CODEX_LINE`) apart from its minimum (`MIN_CODEX_VERSION`), and
downloads exactly that version for its own tabs (§22, ADR-0066), so it must be a version
that was run here. It treats every version up to that minor line as verified (`verified` in
`src/main/cliRuntime.ts`) and warns on anything newer. A recheck on a newer Codex moves the
tested version, not the minimum, unless it finds the new build breaking a Koloft tab: then
the tested version stays until Koloft handles it (0.171.0, below, until its file pane was
turned off). Between Koloft releases a signed list moves it (ADR-0067): each version that
passes its check is listed, a patch release too. The
owner raised the
minimum from 0.153.4 to 0.161.0 on 2026-10-08 without redoing the live checks on 0.161;
since then, on 0.162.0–0.162.1 (2026-10-09 to 2026-10-11, each entry dated where it
sits): section 1 (handshake, `thread/list` shape), 5 (the app-server lock), 11 (approval
flags on a resume, `turn_context` fields), 15 (`auth.json`, the shared `sessions/`, a
turn on another login, and the read-after-resume limit, issue #486), 17 (the handover
note naming the thread), 19 (message phases), 21 (auto-compaction), 23 (paste), 24, 25
and 26 were measured again, and the real-binary e2e specs that stand on 10, 11, 17, 23
and 26 passed on 0.162.1. On 0.163.0 (2026-10-16): sections 1 (`thread/list` shape),
10 (the command line after the zsh backend went), 11 (a resume's permissions — changed,
see there), 13/14 (`model/list`, the default model), 17 (a message queued mid-turn), 20
(the waiting question), 21 (the slash popup) and 25 (the TUI's startup bytes, OSC 7501,
the leader key) were measured again, and the same e2e specs passed; they passed again on
0.163.0 on 2026-10-17, 2026-10-19, 2026-10-20, 2026-10-21 and 2026-10-22 (no newer
Codex on any of those days). On 0.164.0 (2026-10-23): sections 1 (`thread/list` shape),
6 (the `worktrees` flag), 11 (a model and thinking level on a resume, `-c` at two
levels), 13 (the token-usage fields, and reasoning tokens as a part of output), 15
(`auth.json` keys, `login status`, compressed rollouts), 20 (the waiting-question flag),
27 (two new hook events) and 28 (the start race, not fixed) were measured again, and
the same e2e specs passed, the remote ones (E-SSH-23/24/25) too with 0.164.0 as the
Mac's codex (that the Linux lab machine then ran 0.164.0 as well is inferred from the
install script taking a version, not checked). On 0.165.0 (2026-10-28, an app-server
over stdio per build in a throwaway `CODEX_HOME` and `HOME`, three real `gpt-6-luna`
turns each against 0.164.0): sections 1 (`thread/list` keys `data, readStates,
nextCursor, backwardsCursor`, 32 keys per row, the same notification set in a turn;
the experimental schema adds only the client method `thread/memory/read`,
`ThreadForkParams.attachToSource` and `ThreadListParams.attachedToThreadId`, and no
server notification or request), 11 (a resume's `never` / `danger-full-access`, the
`-c` given ignored; with no `approvals_reviewer` set `thread/start` answers
`approvalsReviewer: "user"` on both), 13/14 (`model/list`: the same eight models on
both builds, `gpt-6.1-terra` new to this ledger, the default still `gpt-6.1-sol`), 15
(`login status`, `auth.json` unchanged by a turn, the sign-in read once at start), 17
(a message queued mid-turn starts the next turn within 14 ms, `clientId` kept), the
rollout records of section 13 (one new record, see there) and 27 (the same four events, order and stdin keys) were measured
again, and the same e2e specs passed. `codex --help`, `app-server --help`, `exec
--help` and `resume --help` are byte-identical to 0.164.0's. On 0.166.0 (2026-10-30, the
same way against 0.165.0, `gpt-6-luna`): sections 1 (`thread/list` keys unchanged, 32
keys per thread; the schema adds only the client methods `account/gcp/setup`,
`accountSession/list` and `accountSession/switch`, the fields `ThreadItem.startedAtMs` /
`completedAtMs`, `ThreadUsage.nativeUsageUsdMicros`, `HooksListParams.threadId`,
`HookMetadata.environmentId` and `ProcessExitedNotification.outputDrainTimedOut`, and no
server notification or request), 5 (the npm `codex` is now one process), 11 (a `never`
/ `danger-full-access` thread resumed by an app-server given other `-c` stays as it was;
the other two shapes not rerun), 13/14 (`model/list` the same eight models, all priced,
default `gpt-6.1-sol`; `total` keeps growing across a resume; reasoning tokens were 0 in
every turn, so the notes' "reasoning-token accounting across resume and fork" was not
reached), 15 (`login status`, `auth.json` unchanged by a turn), 17 (an unsubscribed
thread unloads within a minute and a message queued into it waits), 25 (OSC 7501 still
sent; the `?u` and DA1 queries now come before `6n`), 27 (the same four events and
keys; `cwd` is now the command's folder), 28 (the start race, not fixed), 33 (`codex
queue`'s options) and 34 (a TUI whose app-server is killed keeps trying to reconnect)
were measured again, and the same
e2e specs passed, the remote ones (E-SSH-23/24/25) too. `codex
--help`, `app-server --help`, `exec --help` and `resume --help` are byte-identical to
0.165.0's; `queue --help` and `doctor --help` (`--network-only`) differ. On 0.167.0
(2026-11-06, the same way against 0.166.0, `gpt-6-luna`, each home's `config.toml`
keeping logins in its file): sections 1 (`initialize` keys, `thread/list` keys and
`readStates` unchanged, 32 keys per thread, the same 18 notifications in a turn;
`account/login/start` and `LoginAccountParams` byte-identical; the schema adds the
server notification `thread/section/changed {threadId, sectionId}` (#58380, not seen in a
turn and not read by Koloft), the `requiredHumanApproval` initialize capability with a
`humanCommand` command-approval kind ("A managed checkpoint requiring a fresh human
decision", only `accept`, `decline` and `cancel` valid) that only a client sending that
capability is given (#58045). Koloft's own `initialize` does not send it, but the 0.167.0
TUI's does (`{"requiredHumanApproval":true,"experimentalApi":true,…}`, read off the
relay log), so a tab can get one: it comes as `item/commandExecution/requestApproval`,
which Koloft counts as an ask, and Koloft answers it as any approval, with `y` or Esc
in the TUI. Its screen and keys were not probed (it needs a managed `prompt-user`
command rule). The schema also adds the experimental client method
`thread/guardianReview` and an audio input given by `fileId`; no server request is
added and nothing is removed), 5 (one process, no shared
daemon from an app-server Koloft's way), 13/14 (`model/list` the same eight models, all
priced, default `gpt-6.1-sol`; the token-usage fields and the rollout record types of a
turn unchanged; #58091's new defaults for memory extraction, `gpt-6-luna` and
`gpt-6.1-terra`, are read from the upstream change, not run, and both are priced), 15
(`login status`, `auth.json` unchanged by three turns, nothing written to `HOME`), 16
(Linux, there), 17 (a message queued mid-turn starts the next turn within 9 ms,
`clientId` kept), 18 and 21 (`agents`, `/resume`, there), 20 (the waiting question, the
same), 22 (npm runs from `/`, there), 23 (paste, and a leading `!`, there), 24 (search,
the same), 25 (the same startup and exit sequences, no new terminal query, OSC 7501
still sent, the TUI starting with every query unanswered; the keys, the leader key and
Ctrl+L the same), 26 (the MCP tool question, there), 27/30 (the same four events, order,
stdin keys and `cwd`; a `PreToolUse` hook that sleeps 8 s still holds the command 8 s, a
deny still blocks it), 28 (not fixed, there), 34 (a TUI whose app-server dies reconnects
and resumes the same thread) and the command and patch approvals of section 3 (the same
wire and screen; `y` approves and Esc cancels; #58281's inline patch review showed no
new key) were
measured again, and the same e2e specs passed, the remote ones (E-SSH-23/24/25) too.
`app-server --help`, `exec --help`, `resume --help`, `queue --help`, `doctor --help` and
`update --help` are byte-identical to 0.166.0's; `codex --help` and `agents --help`
differ (§18). Not reached on 0.167.0: a Guardian review (#58368; the probe threads ran
`never`), a keychain that cannot be read and a token refresh (#58219, #58343), and the
terminal-detected image features (#58261, #58270; Koloft reports `Apple_Terminal`, so
they are **inferred, not checked**, to stay off). On 0.167.1 (2026-11-11, the same way
against 0.167.0, two `gpt-6-luna` turns each, `approvalPolicy: never`, read-only
sandbox): `codex --help` and the `--help` of `app-server`, `exec`, `resume`, `queue`,
`doctor`, `update` and `agents` are byte-identical to 0.167.0's; `features list` adds
only `incremental_tools_legacy under development false`; `app-server
generate-json-schema` (plain and `--experimental`) is byte-identical; sections 1
(`initialize` keys, `thread/start` keys, `thread/list` keys and 32 keys per thread; a
one-word turn with no command sent 10 kinds of notification, the same 10 on both — not
comparable with 0.167.0's 18 above, which came from a different turn), 13/14
(`model/list` the same eight models, default `gpt-6.1-sol`; the token-usage fields and
the rollout record types and counts of a turn) and, of 15, only the rollout's size and
its `additional_tools` record (see there) were measured again, the same on both, and
the same e2e specs passed, the remote ones (E-SSH-23/24/25) too. That the Linux lab
machine ran 0.167.1 is **inferred, not checked**: Koloft passes the Mac's version to
`ensure-codex.sh` (`codexMachine.ts`), which installs that version with npm when the
machine's `codex --version` differs and fails the tab if it still differs
(`install.ts`); the printed version was not watched in the run. No other section was
probed by hand on 0.167.1: sections 3, 5, 16, 17, 18, 20–28, 30 and 34, and 15's login
parts, stand on 0.167.0's measurements above and on those specs; 11 stands on 0.166.0's.
Not reached on 0.167.1: compaction, whose upstream code (`compact_remote_v2_attempt.rs`)
changed, so §21's auto-compaction, last measured on 0.162.x, is **inferred, not
checked** for 0.167.1; and a web search tool in a turn (§15). On 0.167.2 (2026-11-12,
the same way against 0.167.1, two `gpt-6-luna` turns each, `approvalPolicy: never`,
read-only sandbox): `codex --help` and the `--help` of `app-server`, `exec`, `resume`,
`queue`, `doctor`, `update` and `agents` are byte-identical to 0.167.1's; `features list`
differs in two lines: `incremental_tools_legacy` moved from `under development false` to
`stable false`, and `incremental_tools_legacy_gcp stable true` is new (§15);
`app-server generate-json-schema` (plain and `--experimental`) is byte-identical;
sections 1 (`initialize` keys, `thread/start` keys, `thread/list` keys and 32 keys per
thread; the same 10 kinds of notification in a one-word second turn as on 0.167.1 above,
the same kinds and counts on both in the first turn, and no request from the server),
13/14 (`model/list` the same eight models, default `gpt-6.1-sol`; the token-usage fields
and the rollout record types and counts of two turns) and, of 15, the rollout and its
`additional_tools` record were measured again: the record the same on both once ids and
times are taken out, the first turn's rollout 164 B larger on 0.167.2 for four more
lines inside one developer message (§15). The same e2e specs passed with 0.167.2 as the
Mac's codex, the remote ones (E-SSH-23/24/25) too. That the Linux lab machine ran
0.167.2 is **inferred, not checked**, the same way as for 0.167.1 above. No other section
was probed by hand on 0.167.2: sections 3, 5, 16, 17, 18, 20–28, 30 and 34, and 15's
login parts, stand on 0.167.0's measurements above and on those specs; 11 stands on
0.166.0's. Not reached on 0.167.2: a Google Cloud (Vertex AI) or Amazon Bedrock provider,
the only ones the two changed flags act on, and then only for a model without
`use_responses_lite`, which no cached model is (read from the upstream change,
**inferred, not checked**, §15); compaction (upstream changed only a test,
`compact_remote.rs`), so §21's auto-compaction stays **inferred, not checked**; and a web
search tool in a turn (§15).
On 0.168.0 (2026-11-13, the same way against 0.167.2, `gpt-6-luna`, each probe in its
own throwaway `CODEX_HOME` holding a copied `auth.json`): `codex --help` and the `--help`
of `app-server`, `exec`, `resume`, `queue`, `doctor`, `update` and `agents` are
byte-identical to 0.167.2's. `features list` adds, off: `cli_resume_account_check`
(§15), `tui_workspace`, `agent_message_board_mcp`, `async_compaction_root_only`,
`command_sessions_world_state`, `guardian_denial_reconsideration`,
`hosted_search_policy` and `image_generation_animation`; adds, on:
`guardian_include_additional_context`; turns on `retain_client_tool_outputs` and
`unified_image_budget`; drops `incremental_tools_legacy` and
`incremental_tools_legacy_gcp`; marks `multi_agent` deprecated (openai/codex#59479,
which warns when it is set); `daemon_auto_start` reads `stable true` on both (#58940
dropped it, #59447 put it back). `app-server generate-json-schema` (plain and
`--experimental`) only adds, and removes nothing: the client methods
`modelProvider/list` and `modelProvider/config/write`, `currentAccountOnly` on
`ThreadListParams` and `ThreadSearchParams` (§15), `contentTokenCount` on
`ItemCompletedNotification`'s params (beside the item, not inside it; #59041),
`deferOutput` on `ThreadItemsListParams` (with an `outputDeferred` on the experimental
side), `_meta` on `McpResourceReadParams` and `client_search_provider` in
`ConfigReadResponse`; one description in `ThreadGuardianReviewResponse` is reworded; no
server notification or request is added. Measured again: sections 1 (`initialize` keys
and `thread/list` keys unchanged), 13/14 (`model/list` the same eight models with the
same effort levels, all priced, default `gpt-6.1-sol`; the rollout record types and
counts of a turn and the `token_count` fields unchanged; a real TUI started with
`--remote … -C <folder> -m gpt-6-luna -c model_reasoning_effort="high" "<first line>"`
wrote `model: gpt-6-luna, effort: high` in `turn_context` on both and finished its turn —
openai/codex#59510's server model defaults did not override it), 15 (which login made
a thread, there), 16 (in the e2e lab image as a non-root user, `npm install -g --prefix
… @openai/codex@0.168.0` printed `codex-cli 0.168.0`; `app-server --stdio` answered
`initialize` in 103 ms with the same keys, and `thread/list` and `config/read`; one
`codex` process plus a `git fetch` child syncing curated plugins, which was not compared
with 0.167.2; `--listen unix://<sock>` made its socket; the missing-bubblewrap ERROR is
the same), 17 (a message queued mid-turn with `thread/queue/add` started the next turn
8 ms after the first ended, `clientId` kept; 0.167.2 10 ms) and 28 (not seen on 0.168.0,
there), and the same e2e specs passed, the remote ones (E-SSH-23/24/25) too. That the
lab machine in those specs ran 0.168.0 is **inferred, not checked**, the same way as for
0.167.1 above. No other section was probed by hand on 0.168.0: sections 3, 5, 18 (but
its `--help` and flag), 20–27, 30 and 34, and 15's login parts, stand on 0.167.0's
measurements above and on those specs; 11 stands on 0.166.0's. Not reached on 0.168.0:
the slash popup (§21); the pane keys of `tui_workspace` (§25), off by default; the
sandbox changes (#59009, #59530, #59711; §26, §29); the default of the new
`tui.notification_method` (#59256), read only from the change; a turn's notification
kinds, not rerun; and `turn/steer` (#58877, #58998), which Koloft does not send.

On 0.169.0 (2026-11-14, against 0.168.0, each probe in its own throwaway `CODEX_HOME`;
every turn ran against a stand-in Responses server, not a real model, so the
notification lists compare the two builds with each other only, not with earlier
rounds): the `--help` of every subcommand and sub-subcommand is byte-identical to
0.168.0's except `exec` (and its `resume`, `fork` and `review`) and `review`, which add
`--trust` (openai/codex#60041), and the new hidden `git-credential` command (#60746),
which `codex --help` does not list. `features list` turns on `code_mode_host_grpc`,
`code_mode_host_output_truncation` and `untrusted_as_tool_output` (#60487); adds, off:
`daybreak_program_propagation`, `gateway_setup_wizard` and `mcp_lazy_stdio_startup`;
lists `incremental_tools_legacy` (stable false) and `incremental_tools_legacy_gcp`
(stable true) again; marks `plugin_discovery_prefetch` removed. `app-server
generate-json-schema` only adds: the client method `account/securitySetup/read` (and,
experimental, `thread/prepareApprovedPlan`, #60763), `userId` beside `account` in
`account/read`'s answer (#60004, a `user-…` string for a ChatGPT login), `moderation` on
`ThreadItem` (null in every turn seen), `modelProvider` on `ModelListParams`,
`responsesapiClientMetadata` on queued submissions, an `inferenceHookDenied`
`CodexErrorInfo`, a `file_id` audio output and, experimental, `attachedToThreadId` on
`Thread` and `includeAttachedThreads` on `ThreadListParams` and `ThreadSearchParams`;
no server notification or request is added and nothing is removed. Measured again:
sections 1 (`initialize` keys and `thread/list` keys unchanged; under
`experimentalApi` 33 keys per thread, `attachedToThreadId` the new one; `thread/search`
keys and row keys unchanged; a text turn, an interrupted turn and a background-terminal
turn sent the same notifications in the same order on both builds), 4 and 19 (a turn
whose command keeps running past `yield_time_ms` ends `turn/completed: completed`
first, its `outputDelta` and `item/completed` following, on both; an interrupted turn
ends `thread/status/changed idle` then `turn/completed: interrupted` on both; a second
`turn/interrupt` for that turn now answers at once `-32600 "no active turn to
interrupt"` where 0.168.0 answered `{}` 6.1 s later as the next turn started, #60700),
8 (the status line in a 120-column pty: an item list too long for one row now wraps onto
a second footer row, `current-dir` moving down, where 0.168.0 cut the row with `…`,
#60682; seen items `context-used`, `codex-version`, `model-with-reasoning`,
`current-dir`, the others having no data against the stand-in), 13/14 (`model/list` the
same eight models and effort levels, all priced, default `gpt-6.1-sol`), 15
(`account/read` as above, `account`'s keys unchanged; Assist's exact one-shot argv
against a stand-in provider given with `-c`: exit 0, the same stdout on both,
`config.toml` untouched, 0.169.0 adding one stderr `ERROR` line about an empty models
cache from the stand-in's empty `/models`), 16 (as a non-root user in the e2e lab image,
`npm install -g --prefix ~/.koloft/codex-cli @openai/codex@0.169.0` printed
`codex-cli 0.169.0`; `app-server --stdio` answered `initialize` in 92 ms with the same
keys, then `thread/list` and `config/read`; one `codex` process plus a curated-plugins
`git ls-remote` child; the missing-bubblewrap ERROR is the same), 26 (a TUI over
`--remote` through a websocket relay to `app-server --stdio`, with the TUI flags and
status-line `-c` of a tab: with one `CODEX_HOME` both builds finish the first turn,
write OSC 7501 `idle` → `working` → `done`, then stop redrawing; with an MCP server only
in the TUI's own `config.toml` — the shape of a remote tab, whose Mac config differs from
the machine's — 0.168.0 stays at `state=working`, redraws every 100 ms, sends
`turn/interrupt` on Ctrl+C, and its title thread's `thread/start` fails with `invalid
transport in mcp_servers.localonly`, while 0.169.0 settles at `done` and reads the
server's MCP list with `config/read`, #60280, #60622; both start an ephemeral
`threadSource: "thread_title"` thread after the first turn; an MCP tool call through
the relay was not made, the server being offered only as a deferred `mcp__probe` behind
`tool_search`) and 27 (a SessionStart and a UserPromptSubmit hook's `additionalContext`
reach the model as developer messages, the request bodies the same on both but for ids,
`untrusted_as_tool_output` notwithstanding), and the same e2e specs passed, the remote
ones (E-SSH-23/24/25) too; that the lab machine in them ran 0.169.0 is **inferred, not
checked**, as for 0.168.0, so on the remote side the measurement is section 16's
install and handshake above. Attached threads (`attachedToThreadId`, the saved side
chats of the opt-in terminal workspace): openai/codex#60574 says title and content
searches leave them out and adds `includeAttachedThreads` to ask for them, which on
`thread/list` needs a non-empty `searchTerm`; so a plain `thread/list` does not list
them (read from the change, not probed). No other section was probed by hand on 0.169.0: sections 3,
5, 18 (but its `--help`), 20–25, 30 and 34, and 15's login parts, stand on 0.167.0's
measurements above and on those specs; 11 stands on 0.166.0's. Not reached on 0.169.0:
"clear context and implement" (#60763) — read from the change: the TUI starts the fresh
thread (not ephemeral) before `thread/prepareApprovedPlan`, switches to it on success,
and on a failed handoff unsubscribes it and stays on the old thread (**inferred, not
checked**); `thread/searchOccurrences`, paging a forked history (#59793, #60559),
`thread/queue/add` (§17, §33), `git-credential get` (§29; it is off until someone sets
it up, and a run left no `.gitconfig` in the scratch home), a real-model turn and
compaction (§21 stays **inferred, not checked**).

On 0.170.0 (2026-11-18, against 0.169.0, each probe in its own throwaway `CODEX_HOME`,
every turn against a stand-in Responses server; 0.169.1, whose release has no notes and
three commits — Bedrock tool declarations, Bedrock replay, and the `gpt-6.2-*` catalog —
was read from the upstream compare, not run): all 76 `--help` pages (every subcommand
and sub-subcommand, the hidden ones too) are byte-identical to 0.169.0's. `features
list` turns `incremental_tools_legacy` to `stable true` (openai/codex#60848; it acts only
on Bedrock and Google Cloud providers) and adds `multi_environment_mcp` (off, #60905).
`app-server generate-json-schema` (plain and `--experimental`) adds and removes no
method, notification or request; it reshapes `AgentMessageDisplay` under
`ThreadItem.moderation` into a versioned `{version: 1, mode: show | hide | block, …}`
(its old fields removed) and, experimental, adds `UserVerificationBiometricType`.
Measured again: sections 1 (`initialize` keys, `thread/start`'s 14 keys, `thread/list`
keys and 33 keys per thread; a text turn, an interrupted turn and a background-terminal
turn sent the same notifications in the same order on both; the rollout record types
and counts and the `token_count` and `turn_context` keys the same), 11 (the three
permission shapes Koloft starts — no flags, `on-request` / `workspace-write`, and `never`
/ `danger-full-access` — each resumed in a new app-server given Koloft's resume `-c`
come back as they started, `turn_context` agreeing, the `-c` ignored (a `-c` naming
another sandbox does take for the explicit-params shape, measured on 0.170.0 and 0.171.0
on 2026-11-20, §11); a sandbox asked
for on a thread already loaded is ignored with a `WARN … thread/resume overrides
ignored for loaded thread`; the same on both, at the app-server only — the TUI side of
#60936 was not run), 13/14 (`model/list` with a ChatGPT login lists the new
`gpt-6.2-sol` as `isDefault` and adds `gpt-6.2-astra`, on 0.169.0 and 0.170.0 alike, and
a `thread/start` with no model runs `gpt-6.2-sol` on both — the server's list, not the
build, decides; with an API-key login the bundled list answers `gpt-6.1-sol` on 0.169.0
and `gpt-6.2-sol` on 0.170.0; both new models take efforts `low` … `ultra`, windows
500000 for Sol and 272000 for Astra), 16 (Linux, there),
24 (a term with repeated white space now matches, there; `fuzzyFileSearch` no longer
lists a file twice from overlapping roots, #60845, which Koloft does not call) and 34
(an app-server over `--listen ws://` whose first client closes mid-turn: a second
client's `thread/resume` 0.3 s later answers `active` and gets the turn's
`turn/completed: completed`, on both; #61014's unannounced recovery turn was not
reached, and #60969 touches only the Cloud backend). Assist's exact one-shot argv
against a stand-in provider: exit 0, the same stdout, `config.toml` untouched, on both.
The footer changes (#60972 lowercase service-tier names, #61141, #61167) were read from
the changes only; Koloft passes a `tui.status_line` list and parses no footer text (§8).
No other section was probed by hand on 0.170.0: sections 3, 5, 18 (but its `--help`),
20–23, 25 and 30, and 15's login parts, stand on 0.167.0's measurements above; 4, 19, 26
and 27 on 0.169.0's. The real-binary e2e specs ran with 0.170.0 as the Mac's codex: the
remote Codex cases (E-SSH-23/24/25) passed, the lab machine's version **inferred, not
checked** as for 0.169.0; of the local Codex cases, three that failed once passed when
run again, two that paste failing checks failed on every build, 0.161.0 too, and the one
that asks the model to read the `koloft` skill failed 3 of 3 (on 0.169.0 2 of 2, with no
reply in 180 s; on 0.161.0 it passed). Its saved 0.170.0 rollout, `turn_context`
`model: gpt-6.2-sol`, shows the turn ending right: a `commentary` message ("I’ll read
the Koloft skill.") 44 s in, the tool call, then the `final_answer` 2.5 s later (§19: a
turn can hold several `agentMessage`s), which the case read too early. That 0.161.0
passed because its catalog has another default model, not because of the build, is
**inferred, not checked**: `model/list` was not read on 0.161.0.

On 0.171.0 (2026-11-20, against 0.170.0, one throwaway `CODEX_HOME` and `HOME` per build
holding a copied login, four real `gpt-6-luna` turns at effort `low` per build on the
app-server side; on the TUI side a python pty in Koloft's `--remote unix://` shape with
Koloft's `-c` settings against a stand-in Responses server): `codex --help` and the
`--help` of `app-server`, `app-server proxy` and `resume` are byte-identical to
0.170.0's; `exec` (and its `resume`, `fork` and `review`) adds `--remote <ADDR>` and
`--remote-auth-token-env`, `exec-server` (and `forward`) adds
`--linux-sandbox-transparent-tcp` and `--tcp-upstream-proxy`, and the hidden
`stdio-to-uds` is gone (`codex help stdio-to-uds` exits 2; openai/codex#62163 moved its
relay into `app-server proxy`, which Koloft's remote tabs use and which still carried
`initialize` and `thread/start` over WebSocket on the Mac and on Linux). `features list`
turns `tui_workspace` from `under development false` to `stable true` (#61352) and
`tui_extensions_statusline` to `experimental false`. `app-server generate-json-schema`
adds the client method `modelProvider/default/set`, the server notification
`thread/search/partial`, `ThreadListParams.includedThreadIds` (0.171.0 lists only the
ids given; 0.170.0 ignores it and lists all), `bioPolicy` in `CodexErrorInfo`, `reason`
on `account/updated`, and `environmentId` on `ThreadItem` and the MCP params;
experimentally `thread/search/stream`, `thread/search/cancel`,
`thread/search/stream/cancel` and `thread/realtime/list` (0.170.0 answers them `-32600
unknown variant`); it removes `Project.position` and, experimentally, the server request
`currentTime/read`. Measured again: sections 1 (`initialize` keys, `thread/start`'s 14
keys, `thread/list` keys and 33 keys per thread, the same notification kinds in a turn),
5 (the npm `codex` one native process on the Mac and on Linux; SIGTERM ends `--stdio` in
3–5 ms with code 0, SIGHUP in 3–4 ms; #61221 touches only the `bin/codex.js` fallback
used when Node lacks `process.execve`, read from the diff, not run), 8 (the footer with
Koloft's `tui.status_line` list and with none, the same on both), 11 (the three shapes
again, with one correction written there), 13/14 (`model/list` the same ten models on
both, `gpt-6.2-sol` the default; `codex debug models --bundled` byte-identical), 15
(`login status`, `auth.json` unchanged by the turns), 16 (there), 18 (no new public
subcommand), 20 (the waiting question and a digit answer, the same on both), 21 (the
slash popup; `/rc` is new), 23 (a bracketed paste lands unsent), 24 (`thread/search` and
`thread/searchOccurrences` keys unchanged; `thread/search/stream` sent one partial before
its final reply, and `thread/search/cancel` ended a pending search with `-32600 "thread
search cancelled"`), 25 and 37 (startup and exit bytes, one new startup question, there),
27 (the same five `sessionFlags` hooks with the same `currentHash`, none running
untrusted, then SessionStart, UserPromptSubmit, PreToolUse, PostToolUse and Stop in that
order with the same stdin keys; no bundled hook listed) and 35 (file links: with
`tui_workspace` on, 0.171.0's default, a reply's `[app.ts](<abs>/src/app.ts:42:5)` is
drawn as the bare label `app.ts`, where 0.170.0 draws `app.ts (src/app.ts:42:5)`, and a
click on the label opens Codex's own file pane on the right, about a third of the width,
which keeps the keyboard so typed keys scroll the file and never reach the composer;
`-c features.tui_workspace=false` on the TUI's command line brings the path back and
opens no pane, but alone it drops the app-server's `default_mode_request_user_input` for
the thread, so a model's question fails with `request_user_input is unavailable in
Default mode` — the same on 0.170.0 — unless that feature is given on the TUI's command
line too; with both, 0.161.0 also started, ran a turn and answered a question; one run per
size, 100×30 and 160×40). A real TUI on Koloft's resume line was not refused on either
build (alive at 15 s, footer drawn, OSC 7501 `idle`; #62065 refuses only a `--remote`
given at two levels that disagree); that it drew the thread's history was not seen. Not
reached on 0.171.0: #61180 and #61195 (§11), the read-state broadcast #61852 (one
connection only), `bioPolicy` (schema only), the bundled Memory and App hooks (#62112,
#62080; none listed), two signals in a row, `exec --remote` (help only), a turn on Linux,
mouse-wheel batching (#62146), subagent transcripts and image previews in the workspace
pane. Sections 2, 3, 4, 6, 9, 10, 12, 17, 19, 22, 26 and 28–36 but 35 stand on earlier
measurements. The file pane breaking Koloft's Codex tabs kept `TESTED_CODEX_LINE` at
0.170 until Koloft's TUI launch turned the pane off (`-c features.tui_workspace=false`,
§35); the 0.172.0 recheck below saw that launch shape, rebuilt in a python pty, draw
file links in full on 0.171.0 and 0.172.0 alike.

On 0.172.0 (2026-11-24, against 0.171.0, one throwaway `CODEX_HOME` and `HOME` per build
holding a copied login with a dummy refresh token, five real `gpt-6-luna` turns at effort
`low` per build on the app-server side; on the TUI side a python pty in Koloft's
`--remote unix://` shape with every Koloft `-c`, `features.tui_workspace=false` and
`features.default_mode_request_user_input=true` among them, on an `app-server --listen`
of the same build, against a stand-in Responses server, one run per cell): the `--help`
of `codex`, `app-server`, `app-server proxy`, `exec`, `resume` and every other
subcommand (263 pages, hidden ones too) is byte-identical to 0.171.0's, so §18 gains no
subcommand. `features list` turns `code_mode_host_grpc` from `stable true` to `removed
false` and `mcp_lazy_stdio_startup` from `under development false` to `stable true`
(§26), and adds `connector_tool_result_passthrough` and `realtime_frames_local` (both
`under development false`). `app-server generate-json-schema`, stable and experimental,
keeps the same client methods, server notifications and requests; it adds
`apiKeySpendLimitExceeded`, `projectSpendLimitExceeded` and
`organizationSpendLimitExceeded` to `CodexErrorInfo` (#62329; Koloft reads only an
`error` notification's `message`), `ModelAccessPrograms.daybreakAvailability`
(`model/list` answers `"unavailableForModel"` for the default model, #62499),
`providerId` on the two Bedrock login shapes (#62222), `AppToolConfig.approvals_reviewer`,
and, experimentally, `daybreakProgramPropagationEnrolled` on `Thread` and
`ThreadStartParams` and `model` on `ThreadSampleParams`. Measured again: sections 1
(`initialize` keys, `thread/start`'s 14 keys, `thread/list` keys and 34 keys per thread,
`daybreakProgramPropagationEnrolled` the new one, the same notification kinds in a
turn), 5 (one native process; SIGTERM ends `--stdio` in 4–5 ms with code 0, SIGHUP in
2–3 ms), 8 (the footer with Koloft's `tui.status_line` list, the same on both, 100×30),
13/14 (`model/list` the same ten models, `gpt-6.2-sol` the default, the same efforts),
15 (`login status`, `auth.json` and its `last_refresh` unchanged by the turns), 16
(there), 18 (no new subcommand), 20 (a digit, a "None of the above" note, a 700-word
choice and a 12-option question answered the same on both, 100×30 and 160×40), 21 (the
popup's 54 commands the same; argument completion is new, there), 23 and 36 (a bracketed
paste waits for CR; `first` CR `second` sends only `first`), 25 and 37 (startup and exit
bytes identical at both sizes; a turn ends in `state=done`, §25), 26 (lazy MCP start,
there), 27 (the same five `sessionFlags` hooks with the same `currentHash`, none running
untrusted, then SessionStart, UserPromptSubmit, PreToolUse, PostToolUse and Stop in that
order with the same stdin keys) and 35 (file links unchanged with
`tui_workspace=false`; thread links and hover are new, there). A real TUI on Koloft's
resume line was not refused on either build (alive at 15 s, the thread's history and the
footer drawn, OSC 7501 `idle`). Koloft never runs `codex exec resume` (#62194). Not
reached on 0.172.0: the spend-limit errors and early stream errors (#62356; schema
only), Bedrock login, `thread/sample`, `async_questions` paging (#62209), a click on a
web link, thread links from search results, nested-agent and archived links, a turn on
Linux, and 0.161.0 on the app-server side. Sections 2–4, 6, 9–12, 17, 19, 22, 24 and
28–34 and 38 stand on earlier measurements. Nothing here breaks a Koloft tab, so
`TESTED_CODEX_LINE` moves to 0.172.

On 0.173.0 (2026-12-02, against 0.172.0, one throwaway `CODEX_HOME` and `HOME` per probe
holding a copied login with a dummy refresh token; app-server probes over `--stdio` with
Koloft's `-c` overrides, two real `gpt-6-luna` turns per build for §17/§33; on the TUI
side a python pty with `pyte` running Koloft's TUI flags on an `app-server --listen` of
the same build; one run per cell unless said): the `--help` of `codex` and its
subcommands (138 pages; a smaller sweep than 0.172.0's 263, as only four known hidden
subcommands were added to it) is byte-identical to 0.172.0's, so §18 gains no subcommand.
`features list` adds `daemon_updates` (`stable true`), drops `hosted_search_policy`,
and turns `mcp_connection_sharing` from `under development false` to `stable true`
(§26). The npm package keeps the same `.bin/codex` wrapper (`codex.js` byte-identical)
and the same `vendor/<triple>/bin/codex` layout on darwin-arm64 and linux-arm64; only the
native binary is smaller. Measured again: sections 1 (`thread/list` with Koloft's
`archived` and `sourceKinds`, archived and not, and `thread/search`: the same JSON on both
once `status` and `cliVersion` are left out, 34 keys per thread; a `thread/resume` of an
idle thread answers the same keys), 8 (the footer with Koloft's `tui.status_line` list
the same on both but the version, no "Ignored invalid status line items" warning;
#62569/#62637 change only a custom status-line script's `justify`), 13 (`model/list` the
same ten models, `gpt-6.2-sol` the default, each priced in `OPENAI_PRICING`), 17 and 33
(a `thread/queue/add` during a turn starts the next turn 11 ms after it ends on 0.173.0,
13 ms on 0.172.0, `clientId` kept, a trusted UserPromptSubmit hook's `additionalContext`
reached the model on both), 23 (there), 26 (MCP sharing, there) and 27 (`hooks/list` for
Koloft's hook shape: the same keys, `currentHash` and `timeoutSec` on both, so a trust
Koloft wrote still holds; a hook entry may now carry `onFailure`, `continue` when left
out, as before, and an entry without it hashes as before; read from openai/codex#62831,
the hashes run). The four real-CLI e2e specs ran green with 0.173.0 on the Mac,
including the real-Codex local cases and E-SSH-25's real Codex on the Linux lab machine.
The version there was not printed; Koloft's install step on the machine stops the tab
unless `codex --version` there equals the Mac's (`codexMachine.ts`), and the tab ran, so
it was 0.173.0 (read from that check, not seen). Not reached on 0.173.0: a hook that fails or times out (its default did
not change), a message queued into an idle thread, the resume replay's backpressure
(#62609) on a thread with a turn running, and 0.161.0 on the app-server side. Sections
2–6, 9–12, 14, 15, 19–22, 24, 25, 28–32 and 34–38 stand on earlier measurements (16
only through E-SSH-25 above). Nothing here breaks a Koloft tab, so `TESTED_CODEX_LINE`
moves to 0.173.

On 0.174.0 (2026-12-04, against 0.173.0, one throwaway `CODEX_HOME` and `HOME` per probe;
on the app-server side a stand-in Responses server for most turns and, with a copied
login holding a dummy refresh token, two real `gpt-6-luna` turns per build at effort
`low` and Assist's one-shot (§15); on the TUI side a python pty with `pyte` running
Koloft's TUI argv — `--remote unix://<sock>`, the `tui.status_line` list,
`disable_paste_burst=true`, `features.tui_workspace=false`,
`features.default_mode_request_user_input=true`, `-a on-request -s workspace-write` — on
an `app-server --listen unix://<sock>` of the same build with Koloft's server `-c` list,
against a stand-in Responses server, the pty answering DA1, DA2, `6n`, OSC 10/11 and
DECRQM as xterm.js does, 120×40 unless said; one run per cell unless said): the `--help`
of `codex` and its subcommands, hidden ones too (82 pages per build, by a walk that is
not the 0.173.0 sweep's, so the counts do not compare), differs in 13: `codex`, `resume`,
`fork` and `agents` add `--cloud` and `--env <ENV_ID>` (§18), `app-server` adds
`--startup-oauth`, and `exec`, `e` and their `fork`, `resume` and `review` reword
`--remote` (an explicit `--model` or `-c model_reasoning_effort` now updates the remote
thread); no subcommand is added. `features list` adds `code_mode_all_tools_schema`,
`code_mode_mcp_result_dedup`, `compact_filesystem_context`, `defer_image_generation`,
`guardianv3.shadow_enabled` and `statsig_gates` (`under development false`),
`guardian_native_action_framing` (`removed`) and `web_search_indexed_default` (`stable
false`); it turns `concurrent_reasoning_summaries` and `mcp_shared_repl_cwd` to `stable
true`, `gateway_setup_wizard` and `gcp_setup_wizard` to `true`, and
`command_sessions_world_state` and `skill_search` to `removed`; `tui_workspace` and
`default_mode_request_user_input` are as before. `app-server generate-json-schema` keeps
every client method, server notification and server request in the plain schema; the
experimental one adds only `account/voiceSettings/read` and `account/voiceSettings/write`.
Its added fields (`imageMetadata` on image items,
`AgentMessageModeration.promptWellbeingResults`,
`McpServerStatusUpdatedNotification.durationMs`, `ListMcpServerStatusParams.connectorId`,
`DynamicToolCallParams.supportedResultFormat` with a three-shape
`DynamicToolCallResponse`, and experimentally `ThreadDeleteParams.savedSideChatIds` and
Guardian review evidence; `ThreadRealtimeStartParams.voice` goes) are fields Koloft does
not read. Each model request now carries `x-codex-exclude: tools,usage.attribution` and
`x-codex-exclude-stream-fields: delta.sequence_number,reasoning.added.encrypted_content`
(openai/codex#62863, #63219, #63461, #63479) with the same body keys. Measured again:
sections 1 (`initialize` keys; `thread/start`'s 14 keys and 34 per thread; the same
notification kinds for a text turn, a command turn and an interrupted turn; `thread/list`
with Koloft's `archived` and `sourceKinds`, `thread/search`, `thread/searchOccurrences`,
`thread/turns/list`, `thread/read`, `thread/loaded/list` and `config/read` the same JSON
on both once `status` and `cliVersion` are left out), 5 (one native process; a killed
host takes the app-server and its `command/exec` child within 1.5 s; SIGTERM ends
`--stdio` in 3 ms with code 0, SIGHUP in 2 ms), 8 (the footer the same but the version at
100×30, 120×40 and 160×40, no status-line warning), 11 (resumes, the trust table's
spelling and the trust question, there), 13 (`token_usage_record` gains `model`, there;
`model/list` eight models on both builds, `gpt-6.2-sol` the default, each priced in
`OPENAI_PRICING`; the 0.173.0 count of ten came from another login, and as both builds
answer the same here, the account or server is the cause, inferred), 14 (there), 15
(`login status`, `auth.json` byte-identical after every turn, the `account/read` and
`account/rateLimits/read` keys; `exec` with no `approval_policy` now runs `on-request`,
prints a WARNING and used 3,145 tokens where 0.173.0 ran `never` with 2,409
(openai/codex#63515), and with `-c approval_policy="never"` ran `never` with 2,410), 16
(there), 17
and 33 (a `thread/queue/add` during a turn starts the next turn 7 ms after it ends on
0.174.0, 0 ms on 0.173.0, `clientId` kept, a trusted UserPromptSubmit hook's
`additionalContext` reached the stand-in on both; `skills/extraRoots/set` still lists
`koloft` and its description reaches the request), 18 (no new subcommand; the new
top-level `--env <ENV_ID>` takes a value, `--cloud` none), 20 (a digit answers; a question that comes while keys arrive waits,
there), 21 (Koloft's keys run exactly the typed text after other commands were used;
`/status` is a modal, there), 23 and 36 (a bracketed paste, a paste then two LF and a
note, unbracketed LF in one write and a lone LF all wait for CR; text and CR in one write
and `alpha` CR `beta` send at once; the same on both), 24 (search, above), 25 and 37
(one new DECRQM, no DECSCUSR, there; exit bytes identical; OSC 7501 `idle`, `working`,
`done` and `blocked:…:kind=question` the same), 27 (Koloft's five hooks list with the same
18 keys, `currentHash` and `timeoutSec` 600 on both; SessionStart, UserPromptSubmit,
PreToolUse, PostToolUse, Stop, a blocked Stop again with `stop_hook_active: true` in the
same turn, then SessionEnd at exit, with the same stdin keys), 28 (0 of 12 fresh-home
rounds per build lost an app-server; the `(os error 66)` line still comes), 34 (a TUI
whose app-server was killed and restarted on the same socket rejoined by itself in 1.0 s
on 0.173.0 and 1.6 s on 0.174.0 and sent the next prompt) and 35 (the same three OSC 8
links; `app.ts (src/app.ts:2)` and `app.ts (src/app.ts:1-3)` drawn the same). The four
real-CLI e2e specs ran green with 0.174.0 on the Mac (94 cases), the real-Codex local
cases and E-SSH-25's real Codex on the Linux lab machine among them; the version there was
not printed in that run, and that it was 0.174.0 is read from Koloft's install check, as
for 0.173.0 (§16's own Docker probe printed `codex-cli 0.174.0`). Not reached on 0.174.0: automatic reasoning summaries (#62904; the
stand-in provider got `summary: "none"` on both builds), a turn interrupted before it
started (#63523; both answered `no active turn to interrupt`), the case #64829 fixes (no
shape lost read-only on 0.173.0), token usage after a compaction on a paged resume
(#65035), hook dispatch for hosted subagents and the child-thread `SessionEnd` skip
(#64310, #64000; Koloft hooks no `SessionEnd`), a linked worktree whose root `.codex` is
a file (#63088), the Linux sandbox fixes #64415, #64398, #64388 and #64976 as a
difference between builds, the BusyBox `ps` daemon start (#65043; Koloft starts no
managed daemon), the headless-Linux keyring (#63544; remote tabs use
`cli_auth_credentials_store="ephemeral"`), `--cloud` and Cloud reconnects, Ctrl+R after
a failed reconnect, `/archive` in side chats, `/cd` then resume, the collapsed
full-screen transcript, numeric MCP form fields, `/status` with a login, and 0.161.0 on
the app-server side. Sections 2–4, 6, 9, 10, 12, 19, 22, 26, 29–32 and 38 stand on
earlier measurements. Assist's one-shot needs `-c approval_policy="never"` on 0.174.0,
and the Koloft terminal's shim needs `--env` in its list of flags that take a value.
And `/status` sent through Koloft now answers with its first tab only (issue #2926), so,
as for 0.171.0, `TESTED_CODEX_LINE` stays at 0.173 until Koloft handles it.

On 0.175.0 (2026-12-09, against 0.174.0, one throwaway `CODEX_HOME` and `HOME` per probe,
the native binary of each npm package; on the app-server side a stand-in Responses server
for most turns and, with a copied login holding a dummy refresh token, one real
`gpt-6-luna` turn per build at effort `low`, Assist's one-shot once per build, and
`thread/start`, `model/list` and account reads with no turn; on the TUI side a python pty
with `pyte` running Koloft's TUI argv — `--remote unix://<sock>` from the workspace
folder, `-C <ws>`, the `tui.status_line` list, `check_for_update_on_startup=false`,
`disable_paste_burst=true`, `features.tui_workspace=false`,
`features.default_mode_request_user_input=true`, `-a on-request -s workspace-write` (left
out on `resume <id>`), `model_reasoning_effort="high"` — on an `app-server --listen
unix://<sock>` of the same build with Koloft's server `-c` list, against a stand-in
Responses server, model `gpt-6.2-sol`, the pty answering DA1, DA2, `6n`, OSC 10/11,
`?996n` and DECRQM as xterm.js does and leaving `?u` unanswered, 120×40 unless said, the
workspace a git repository holding a staged, an unstaged and an untracked change; on the
remote side the e2e SSH lab image as `kuser` (§16); one run per cell unless said):
**`-c` / `--config` is now "Deprecated. Override a legacy configuration key"**
(openai/codex#65357), the only change to most `--help` pages, and the TUI and every
command but `app-server` now stop on a `-c` key that is not on a frozen list; every key
Koloft sends is on it and still takes effect (§18). An accepted key prints no new
warning: with Koloft's full server list the app-server's stderr was empty on both builds,
no `configWarning` or `deprecationNotice` came, and the `warning` notifications of a turn
were the same two texts on both ("Under-development features enabled:
default_mode_request_user_input…" and, from the stand-in's model name, "Model metadata
for `gpt-5` not found…"). `config/read` on an app-server given Koloft's server list
returns the same values for every key Koloft sets on both builds; 0.175.0 only adds
`tui.max_conversation_width: null` and `model_providers.<id>.usage_url: null` (and the
`origins` version hashes differ, which Koloft does not read). `thread/start` there
answers the same `sandbox` (network on, the Playwright cache as a writable root). A
thread started `never` / `danger-full-access` and one started `on-request` /
`workspace-write`, each with one stand-in turn, then `thread/resume`d on a new app-server
given Koloft's resume `-c` pair for that permission, came back as they started, with
`approvalsReviewer: "user"`: made and resumed on 0.175.0, made on 0.174.0 and resumed on
0.175.0 (openai/codex#65237), and made and resumed on 0.174.0; the resumed `never`
thread then ran a turn. Other `--help` changes: `apply` (alias `a`) and `cloud` leave
`codex --help` (openai/codex#65173) and now exit 2 (§18); `exec`, its `fork`, `resume`
and `review`, and `e` gain `--cloud` and `--env <ENV_ID>` (openai/codex#65586), and with
no login `codex exec --cloud hi` exits 1 with "Sign in with ChatGPT and reopen Codex to
use Cloud"; `--approve-for-me` on `codex`, `resume` and `fork` now applies "to the
initial conversation only" (openai/codex#65563); `exec-server --listen` gains
`stdio-mux`. `-p/--profile <CONFIG_PROFILE_V2>`, `--no-daemon` and the values of `-a` are
the same as on 0.174.0, and Koloft passes none of `-p`, `--no-daemon` or
`--approve-for-me`. `features list` adds `mcp_refresh_reason_telemetry` (`under
development false`) and `pets` and `pets_creation` (`stable true`); `daemon_auto_start`,
`daemon_updates` and `guardian_approval` stay `stable true`. `app-server
generate-json-schema` keeps every client method and server request (110 and 10 plain,
191 and 10 experimental). It adds one server notification, `thread/sample/textDelta`
(openai/codex#65167), which Koloft does not read. Its other changes are fields Koloft does
not read: `SpendControlLimitSnapshot.unit` (`credit` or `usd`, default `credit`) in the
rate-limit reply and notification (openai/codex#65193),
`GetAccountRateLimitsParams.threadId`, `ConfigRequirements.allowLocal` and, in the
experimental schema only, `ThreadSampleParams.stream`. The rest are changed
descriptions; among them `ApprovalsReviewer` now says "Eligible OpenAI sessions default
to `auto_review`" (openai/codex#65236), a default the same tag takes back (§11), so the
text is out of date. Measured again: sections 1 (`initialize` keys; `thread/start`'s 14
keys and 34 keys per thread; for a text turn, a command turn and a command turn whose
approval was accepted, an `apply_patch` through `exec_command`, and an interrupted turn,
the same set of notification kinds on both builds (`thread/queue/changed` during a
queued message, `serverRequest/resolved` after an approval, `turn/diff/updated` after
the patch; 8 kinds for the interrupted turn); `thread/list` with Koloft's `archived` and
`sourceKinds`, the same keys `backwardsCursor, data, nextCursor, readStates`, and the
same 34 keys per row), 3 and 11 (`approvalsReviewer` stays `user` for every shape tried
on both, and a command needing approval still reaches the client as
`item/commandExecution/requestApproval`, with the stand-in and with the real model;
§11), 5 (the host killed with SIGKILL took the app-server in 50–51 ms and its
`command/exec` `sleep` in 70–72 ms on both; SIGTERM ends `--stdio` with code 0 in 3–4 ms,
SIGHUP by the signal in 2–3 ms; the npm `.bin/codex` still `execve`s into the native
binary; neither `exec` nor `app-server --stdio` left a daemon, a socket or an
`app-server-daemon` folder in the home, while `app-server --listen unix://` made an empty
`app-server-control/app-server-startup.lock` on both), 8 (the footer the same but the
version at 100×30, 120×40 and 160×40, with `probe-branch` from the repository; the server
and the TUI both carried the list, so which of them drew it was not told apart; after
`git switch -c other-branch` outside the TUI (`.git/HEAD` then named it) and a key typed,
`git-branch` still read `probe-branch` 8 s later on both builds), 13 (`model/list` the
same eight models, `gpt-6.2-sol` the default; `token_usage_record` the same nine keys and
six `usage` keys; the same rollout record types and counts for the real turn), 15
(`account/read` and `account/rateLimits/read` keys the same for a ChatGPT login;
`auth.json` byte-identical after the real turn and after Assist's one-shot; `login
status` "Logged in using ChatGPT"; Assist's one-shot, there), 16 (there), 17 and 33 (a
`thread/queue/add` during a turn started the next turn 4 ms after the first ended on both
builds, `clientId` kept; `turn` had no `clientTurnId` key on 0.175.0 (§1; 0.174.0
inferred, not checked), so
openai/codex#65369 showed nothing on this path; a trusted UserPromptSubmit hook's `additionalContext`,
`developer_instructions` and the `koloft` skill's description from
`skills/extraRoots/set` reached every model request on both), 19 and 32 (a turn
interrupted with `turn/interrupt` ends `interrupted`, and the next request still carries
`<turn_aborted>` on both; openai/codex#65341 drops that marker only when a turn goes to
sleep, which these probes did not reach), 20 (a digit answers;
`state=blocked:app=codex:kind=question` while it waits; the same on `resume <id>`), 21
(Koloft's Ctrl-E Ctrl-U, text, Esc, CR ran `/status` and `/diff` as typed, and after
`/status` had run, `/stat` and `/d` with Esc before CR drew "Unrecognized command" on
both builds, nothing sent to the model; `/status` is the same three-tab modal, its
Limits row now "not available for this account" for a provider with no limits (0.174.0:
"data not available yet", openai/codex#65091); `/diff` changed, there), 23 and 36 (a
bracketed paste then two LF and a note, and a lone LF, wait for CR and go as one message;
text and CR in one write, and `first` CR `second`, send at once with the key; the same on
both), 25 (raw Ctrl+C clears a composer with text and quits an empty one; Ctrl+D does
nothing with text and quits an empty one; the same on both), 27 (Koloft's hooks list with
the same 18 keys, `timeoutSec` 600 and the same `currentHash` on both, so a trust Koloft
wrote still holds; SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, Stop, a
blocked Stop then a second Stop with `stop_hook_active: true`, and SessionEnd when stdin
closes, with the same stdin keys; new: a PostToolUse for an `apply_patch` run through
`exec_command`, there), 28 (there), 34 (a TUI whose app-server was SIGKILLed drew
"Reconnecting to server…", and with a new app-server on the same socket path it rejoined
0.9 s after the restart and sent the next prompt, on both builds), 35 (the same three OSC
8 links; `app.ts (src/app.ts:42:5)` drawn the same; a click opens nothing; the same on
`resume <id>`) and 37 (startup and exit bytes the same on both; every question the TUI
asked over a whole run the same in kind and count; OSC 7501 `idle`, `working`, `done`,
`blocked:…:kind=question` and `clear` the same; the exit with DA1 unanswered changed, and
the focus report and late colour replies, there). Not reached on 0.175.0: a turn that
goes to sleep (openai/codex#65341); the `apply_patch` tool itself (the stand-in model got
no `apply_patch` tool on either build, so only the `exec_command` path ran); `--cloud`
runs; gateway spend (openai/codex#65193, a custom-provider account); plugin hooks
(openai/codex#65316); conversation-scoped MCP approvals (openai/codex#65348); the update
notice itself; a Linux TUI (Koloft runs the TUI on the Mac); the Mac TUI on Koloft's own
unix-socket relay to a machine (a TCP `ws://` byte relay stood in for it); a
`workspace-write` command on the machine; `--approve-for-me` (openai/codex#65563);
`tui.max_conversation_width` as a setting (openai/codex#65216); Unicode keybindings
(openai/codex#65112, #65176); the custom status-line providers of openai/codex#65580,
which Koloft does not use; the kitty-keyboard Ctrl+C path of openai/codex#65162, which
needs a `?u` answer Koloft never gives; the startup-hook trust screen of a Koloft-trusted
hook on the machine (the probe wrote no trusted hashes, so both builds showed "Hooks need
review" and `3` went on); the reviewer a signed-in OpenAI tab's own TUI `thread/start`
asks for (§11); and 0.161.0 (the minimum). Not re-run with the probes:
`thread/search`, `thread/searchOccurrences`, `thread/turns/list`, `thread/read` and
`thread/loaded/list` (their schema did not change), and §26's MCP server start (the
probe's Playwright entry was turned off; the e2e case below covers it). The four real-CLI
e2e specs (`agent-tools-real-smoke`, `cron-real-smoke`, `conductor-ssh-lab`,
`remote-ssh-lab`) ran with 0.175.0 on the Mac, `--workers=1`: 93 passed; one real-Codex
case (a child session in a worktree closed for good) failed once in that run and passed
2 of 2 alone; E-SSH-58 passed on its retry; E-SSH-25's real Codex on the Linux lab
machine passed. The real-Codex Playwright MCP case (§26) passed 1 of 1 with
`@playwright/mcp@0.0.83`. Nothing here breaks a Koloft tab, but `/status` is still the
0.174.0 modal, so `TESTED_CODEX_LINE` stays at 0.173 while issue #2926 (`/status`) is
open.

On 0.177.1 (2026-12-11, against 0.175.0; the app-server, `exec`, hooks and login side.
0.176.0, 0.176.1 and 0.177.0 were not run on their own: 0.177.1 holds all their changes,
and 0.176.1 and 0.177.1 add only build fixes, inline-audio token counts and a TUI
safety-buffer fix (`gh` compare of the tags). One throwaway `CODEX_HOME` and `HOME` per
probe, the native binary of each npm package (darwin-arm64), a Node client on `codex
app-server --stdio` with Koloft's `initialize` and Koloft's server `-c` list, a stand-in
Responses server for most turns (models `gpt-5`, `gpt-6.2-sol` and `gpt-6-luna` by name),
and, with a copied ChatGPT login holding a dummy refresh token, real `gpt-6-luna` and
`gpt-6.1-sol` turns at
effort `low`, Assist's exact one-shot, `model/list` and the account reads; one run per
cell unless said): **across all 678 `--help` pages one line differs**: `--output-schema`
gains ". Not supported with review" (openai/codex#65650), on the pages of `exec`, its
`fork`, `resume` and `review`, and `e`; `codex --help`, `app-server --help`, `resume --help` and `login
--help` are byte-identical. `features list` adds, `stable true`,
`defer_async_user_messaging`, `defer_goal_tools`, `hide_model_catalog_in_context` and
`model_catalog_lookup`, and, `under development false`, `code_mode_schema_composition`,
`compress_skill_paths`, `config_tools`, `defer_current_time_tool`,
`defer_environment_context`, `guardian_audio_transcription`,
`omit_tool_namespace_descriptions` and `tui_dots`; `command_sessions_world_state` goes
from `removed false` to `stable true`, `model_catalog_in_context` and
`omit_skill_descriptions` from `under development false` to `stable true`, and
`tui_multi_backend` from `under development` to `experimental` (still off);
`default_mode_request_user_input` is still `under development false`. `app-server
generate-json-schema` keeps every notification and server request (88 and 10) and every
plain client method (110); the experimental schema adds three client methods (191 to
194): `thread/environment/attach` (openai/codex#66381), `thread/metadata/list`
(openai/codex#66420) and `fs/createUniqueDirectory` (openai/codex#66359), none of which
Koloft calls. Field changes Koloft does not read: `Turn.clientTurnId` (§1), the
`metadata` of a `thread/turns/list` row, three new `PlanType` values (`hc_consumption`,
`law`, `finserv`; openai/codex#66340), `McpServerStatus.httpUrl` (openai/codex#65748),
`ConfigRequirements.allowedModelProviders`, an OTel `gateway` exporter
(openai/codex#66513) and, experimental, `useSearchMcp` on thread start, resume and fork
(openai/codex#65815). What changed for Koloft: **the waiting question tool is no longer in
plain view** for the catalog models (with a real login too). Told to use it, a real
`gpt-6.1-sol` called the waiting tool on 0.175.0 (1 run) and `request_user_input_async` on
0.177.1 (1 run), and `gpt-6-luna` on 0.177.1 called `request_user_input_async` 2 of 2; on
0.177.1 no question reached the client (§20, issue #3333); **the model no longer gets
skill descriptions** (§17, issue #3334); `thread/backgroundTerminals/clean` now sends SIGTERM first and the
model's note on running commands is one line (§4); `codex exec` with no login fails in
0.3 s instead of after 15 s of retries (§15); and `command/exec` with `tty: true` in a
folder that does not exist now answers "failed to spawn command: No such file or
directory" where 0.175.0 answered exit code 0 with no output (openai/codex#65872; the
same request without `tty` failed the same way on both, and `thread/start` in such a
folder succeeds on both). Measured again, the same on both builds: sections 1
(`initialize` keys; `thread/start`'s 14 keys and 34 keys per thread; the same set of
notification kinds for a text turn, a command turn, a command turn whose approval was
accepted, an `apply_patch` through `exec_command`, a queued message and an interrupted
turn, every frame read the same, so the one-parse change of openai/codex#65596 showed
nothing; `thread/list` with Koloft's `archived` and `sourceKinds`, the same four keys and
34 keys per row), 3 and 11 (`approvalsReviewer` `user` on every `thread/start`, the stand-in
and the real login alike, as openai/codex#66480 says; `item/commandExecution/requestApproval`
with the same 12 param keys; a `cancel` answer ends the turn `interrupted` with the command
`declined`; `turn/interrupt` while the approval is open answers `{}`, then the command's
`item/completed` `declined`, one `serverRequest/resolved` and the turn `interrupted`, so
openai/codex#66464 and #66231 showed nothing on these paths; a `requestUserInput` answer
reached the model on both), 4 (there), 5 (the host killed with
SIGKILL took the app-server in 52–53 ms and its `command/exec` `sleep` in 71–72 ms;
SIGTERM ends `--stdio` with code 0 in 3–4 ms, SIGHUP by the signal in 2–3 ms; stdin
closed ends it with code 0 in about 30 ms; the npm `.bin/codex` still `execve`s into the
native binary), 13 (`model/list` the same eight models, `gpt-6.2-sol` the default;
`token_usage_record` the same nine keys and six `usage` keys on 0.177.1's real turn;
0.175.0's real turn in that probe hit "Selected model is at capacity", so its record was
not compared), 15 (`account/read` and `account/rateLimits/read` the same keys for a ChatGPT
login, plan `pro`; `auth.json` byte-identical after every real turn and one-shot; `login
status` "Logged in using ChatGPT"; `login --with-api-key` the same; Assist's one-shot on
0.177.1 printed `ROUTED` and no warning on stderr, so
openai/codex#66514's `never` warning does not show for its `read-only` run and
openai/codex#65651 and #66219 changed nothing it reads), 17 and 33 (a
`thread/queue/add` during a turn started the next turn 2–4 ms after
the first ended, `clientId` kept; `developer_instructions` and a trusted
UserPromptSubmit hook's `additionalContext` reached every model request on both; skill
descriptions, there), 19 and 32 (an interrupted turn ends `interrupted`, and the next
request still carries `<turn_aborted>`), 20 (there), 24 (a rollout copied into an empty
home, read by a new app-server: `thread/search` found it, while
`thread/searchOccurrences`, `thread/turns/list {limit: 1}` and `thread/read
{includeTurns: true}` gave nothing, until a `thread/resume` after which all four found
it; the same on both builds, so openai/codex#66404 changed nothing Koloft reads; for a
thread written in the same home, `thread/turns/list {limit: 1}` and `thread/read` gave
its turns on the live server and on a new one), 26 (an MCP server named in
`config.toml` got only `HOME`, `LANG`, `PATH`, `__CF_USER_TEXT_ENCODING` and the two
`env_vars` names Koloft passes, not `KOLOFT_TAB_ID` or `KOLOFT_TAB_PASS`;
`mcpServerStatus/list` adds `httpUrl` on 0.177.1), 27 (Koloft's hooks list with the same
18 keys, `timeoutSec` 600 and the same hashes, so a trust Koloft wrote still holds;
SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, Stop, a blocked Stop then a
second Stop with `stop_hook_active: true`, and SessionEnd when stdin closes, with the same
stdin keys per event; a command that needed approval and was cancelled or interrupted
gets a PreToolUse and no PostToolUse on both, so openai/codex#65714 changed nothing for
Koloft's hooks; the Pre and Post pair of a shell command still share `tool_use_id` and
the Post hook still gets `tool_response`, so openai/codex#66517, which drops
hook-controlled arguments from the model's metadata, took nothing Koloft's hooks read; a
UserPromptSubmit hook's `additionalContext`, `systemMessage` and plain stdout reach
`hook/completed` and the model the same way on both, so openai/codex#65814 showed
nothing on the app-server side), and 38 (the model's command
saw `KOLOFT_TAB_ID`, `KOLOFT_PORT_OFFSET`, `KOLOFT_CODEX_REPLY_LANGUAGE` and the same
`CODEX_*` names, after openai/codex#66442's shell change too). Not reached: real
`gpt-6-luna` turns on 0.175.0 (3 tries) and 3 of 4 real `gpt-6.1-sol` tries on 0.177.1, all "Selected model is at capacity" (issue #3277);
device-code sign-in (openai/codex#66372; it needs a real sign-in, and `login
--help` did not change); `thread/environment/attach`, `thread/metadata/list` and
`fs/createUniqueDirectory`; steering during compaction (openai/codex#66531); the `exec
--json` changes (openai/codex#65606, #66223), as Assist then read plain stdout (it
reads `--json` since §43); a real model
opening a skill from its name alone; remote hook input in chunks (openai/codex#65892,
the machine side); MCP servers that reject discovery (openai/codex#65734, #65753,
#65754, #65755; the probe's MCP server answered `initialize`); long MCP results in
paged history (openai/codex#66519), the one-query search change (openai/codex#65662,
whose answers were the same) and rollout compression after an interruption
(openai/codex#66215) beyond the reads above; a TUI answer routed to one of several
prompts (openai/codex#66197, #66206; the TUI side); per-step tool limits and
notification filters, which Koloft does not send (openai/codex#66530, #65730); the
project-instruction timeout (openai/codex#66435, #66604); `apply_patch` working-folder
checks (openai/codex#66440; the stand-in model got no `apply_patch` tool); and 0.161.0
(the minimum). Not
re-run: `config/read`. The four real-CLI e2e specs (`agent-tools-real-smoke`,
`cron-real-smoke`, `conductor-ssh-lab`, `remote-ssh-lab`) ran with 0.177.1 on the Mac,
`--workers=1`: every case that runs Codex against a stand-in model passed (E-SSH-24 and
E-SSH-58 on the Linux lab machine among them), and none of the 12 cases that need a real
OpenAI turn passed: the two rollouts read stalled after a prompt, and a `codex exec` run
beside them logged `retrying response stream … error_kind="server_overloaded"` (issue
#3277). So the real-model e2e cases did not run on this build. 0.177.1 breaks a Koloft
tab's questions (issue #3333), so `TESTED_CODEX_LINE` stays 0.173.

TUI and remote, on 0.177.1 (2026-12-11, against 0.175.0; the native binary of
each npm package, a throwaway `HOME` and `CODEX_HOME` per run; the TUI in a python pty
with `pyte` running Koloft's TUI argv as in the 0.175.0 entry, but on Koloft's own shape
of server: a Node relay listening on a unix socket under `/tmp` in front of `app-server
--stdio` of the same build with Koloft's server `-c` list (the status line,
`sandbox_workspace_write.network_access=true`, `developer_instructions`,
`features.default_mode_request_user_input=true`; no hooks), logging every frame; a
stand-in Responses server, model `gpt-6.2-sol`; the pty answering as xterm.js does and
leaving `?u` unanswered; the workspace a git repository with a staged, an unstaged and an
untracked change; 120×40 unless said; one run per cell): no key, byte or screen a Koloft
tab reads or sends changed (the server side's question and skill changes are above). **`--help` is byte-identical** for `codex`, `resume`, `fork`,
`app-server`, `app-server proxy` and `exec-server`, as above. So Koloft's lists of
subcommands without a TUI and of flags that take a value (§18) still match. **Every `-c`
key Koloft gives the TUI is still accepted** (the TUI started with all of them), and
`codex -c koloft_made_up_key=true features list` still stops with "unknown configuration
field" (§18). `tui_workspace` stays `stable true` (Koloft turns it off) and
`default_mode_request_user_input` stays under development `false` (Koloft turns it on).
`tui.vim_mode_default` defaults to `false` (read from `codex-rs/config/src/types.rs` at
`rust-v0.177.1`), so the Vim counts and bindings of openai/codex#66562 and #66588 do
not reach a tab, and Koloft sets no `tui.keymap`, so the row-scroll keys of
openai/codex#65774, unbound by default, do not either. Measured again, the same on both
builds: sections 8 (the footer the same but the version at 100×30, 120×40 and 160×40,
`probe-branch` from the repository, a long folder path wrapped onto more rows the same
way on both, openai/codex#66479 not seen), 18 (above), 20 and 37 (a question from the
stand-in's `request_user_input` call drew "Which color?", wrote
`state=blocked:app=codex:kind=question`, and a typed `2` answered it; the same on
`resume <id>`; whether a real model still calls that tool is the change above, §20),
21 (Koloft's Ctrl-E Ctrl-U, text, Esc, CR ran `/status` and `/diff` as
typed and sent nothing to the model; `/status` is still the three-tab modal (Overview,
Configuration, Session) with Limits "not available for this account"; `/diff` draws
`Staged` then `Unstaged and untracked` and closes with `q`, not Esc; after them `/stat`
with Esc before CR drew "Unrecognized command"; Tab completion changed, there), 23 and
36 (a bracketed paste then two LF and a note, and a lone LF, wait for CR and go as one
message; text and CR in one write, and `first` CR `second`, send at once with the key,
`second` left in the composer; a typed letter shows in about 5 ms with Koloft's
`disable_paste_burst=true`; without it, changed, there), 25 (raw Ctrl+C clears a composer
with text and quits an empty one; Ctrl+D does nothing with text and quits an empty one,
exit code 0), 34 (a TUI whose `app-server --listen` was SIGKILLed drew "Reconnecting to
server… (0s)", and with a new app-server on the same socket path it rejoined 0.94 s after
the restart on 0.177.1 and 0.93 s on 0.175.0, and sent the next prompt), 35 (the same
seven OSC 8 links for three markdown links and a bare address; `app.ts
(src/app.ts:42:5)` drawn the same; the same on `resume <id>`), 37 (the mode and question
bytes at start identical; every question over a whole run the same in kind and count: at start `?u`,
`8$p`, `?1007$p`, DA1, `6n`, OSC 10 and 11, then `6n` once per resize and DA1 at exit;
OSC 7501 `idle`, `working`, `done`, `blocked:…:kind=question` and `clear` the same and
in the same order; the escape bytes at exit identical, the text after them changed,
there; no OSC 7577 in Koloft's shape, there) and 42 (a one-row shrink and the size put
back sent only `?2026h/l` and `?25h/l` and asked `6n` twice, 8,746 bytes on both, no
terminal mode again).
The number of synchronized redraws (`?2026h`) per step differed by at most three either
way, so the coalesced frames of openai/codex#66061 were not told apart here. `/new`
sent `thread/start` then `thread/unsubscribe` of the old thread in the same order on
both; 0.177.1's `thread/start` from the TUI adds `useSearchMcp: null`, which Koloft
passes through unread. On the remote side (§16) a Mac TUI of each build reached a Linux
app-server of the same build in the e2e lab image and ran a stand-in turn. Not reached
on 0.177.1: pasting several copied image files (openai/codex#66122; Codex reads the Mac
clipboard itself on Ctrl+V, which a Koloft tab passes through as a plain key, and the
probe touched no real clipboard); the transcript image pager (#66189); thread
switching inside one TUI beyond `/new` (openai/codex#65646, #66086, #66145, #66239,
#66510, #66555, #66565, #66586, #66599: Koloft never switches the TUI's thread
itself); archived chats in the Agents overview (#65659, #66184, #66274, #66360);
Cloud (#65816, #66115, #66558, #66567, #66589); Dot conversations; `config_tools`
(#65897 and the rest, off by default); the large patch preview of #66060; the remote
environment and exec-server changes (#65679, #65695, #65688, #66496: Koloft starts no
`exec-server`, read from `src`, it is only in `codexShim.ts`'s list of subcommands
without a TUI); a click on a link; `blocked:…:kind=permission`; an Esc that interrupts a
turn; the exit with DA1 unanswered; the startup screen for Koloft's hooks and the hook
tables on the machine (no hooks were given); and 0.161.0 (the minimum).

On 0.177.3 (2026-12-12, against 0.177.1; 0.177.2 was not run on its own; the native
binary of each npm package (darwin-arm64), one throwaway `HOME` and `CODEX_HOME` per run,
a Node client on `codex app-server --stdio`, a copied ChatGPT login holding a dummy
refresh token (plan `pro`) or a made-up API key; one run per cell): 0.177.2 and 0.177.3
add only GPT-6.3 Astra to the bundled model catalog and drop the `persistent` effort
(and, on Vertex, Fast mode) for the Bedrock and Vertex providers (openai/codex#67276; the
`gh` compare of `rust-v0.177.1...rust-v0.177.3` holds that commit, a Windows CI change
and the release notes). **With a ChatGPT login the default model is `gpt-6.3-astra` on
both builds**: `model/list` marks it `isDefault` and a `thread/start` with no model
answers `gpt-6.3-astra` on 0.177.1 as on 0.177.3, so the account's server list, not the
build, moved the default (§14; the 0.177.1 entry above read `gpt-6.2-sol` on
2026-12-11), and a Koloft tab started with no model already runs it on 0.177.1. Only
with the made-up API key, whose server list answers 401 so the bundled catalog is used,
do the builds differ: `gpt-6.2-sol` on 0.177.1, `gpt-6.3-astra` on 0.177.3. Measured the
same on both builds: the 68 `--help` pages reached from `codex --help` through each
`Commands:` list, `help` left out (a narrower walk than the 0.177.1 entry's 678 pages;
`exec resume`, `app-server proxy` and `exec-server` among them), byte-identical;
`features list`, identical; `app-server generate-json-schema` (333 files) and with
`--experimental` (495 files), every file identical, so no method, notification or field
moved; and section 13 (one real turn with no model and no effort, `Reply with only the
word OK.`, 7.5 s on each build: `thread/tokenUsage/updated` with the same keys,
`modelContextWindow` 258400, `token_usage_record` with the same nine keys and six `usage`
keys and `model: "gpt-6.3-astra"`, `turn_context` naming `gpt-6.3-astra` with no
`effort` key, and the same rollout record types and counts on both). `strings` of the two
binaries pack the Rust string pool end to end, so it backs up the compare rather than
proving it: `gpt-6.3-astra` appears only in 0.177.3, and the few strings counted once more
there (`clock.curr_time`, `budget_seconds`, `persistent_turn_budget`) are words of its
catalog entry; `persistent_turn_budget` is in 0.177.1's binary too. Unlike the
0.173.0 and 0.174.0 lists, this one is not all priced: `gpt-6.3-astra` had no row in
`OPENAI_PRICING` that day, so a tab on it showed no cost; PR #3409 adds its row (§13).

The new default did not always answer that day (issue #3277): between about 08:40 and
08:55 UTC, on
0.177.3 with no model, `codex exec` answered a plain prompt, but a prompt asking for one
shell command (`echo 73`) hung twice at `Reconnecting... 1/5`, the debug log naming
`error_kind="server_overloaded"` (stopped at 150 s); the same prompt with `-m gpt-6.2-sol`
on 0.177.3 answered `73` in seconds, and 0.161.0 (the minimum) with no model ran
`gpt-6.1-terra` and answered. In that window every real-Codex case of
`agent-tools-real-smoke.spec.ts` that ran timed out waiting for the reply on
`gpt-6.3-astra`. A later run of the real-Codex cases of the four real-CLI specs on
0.177.3 (about 09:30–10:40 UTC, `--workers=1`) passed 28 of 39; each of the 11 others
waited 180 s for a turn to end, and two of their screens read "Selected model is at
capacity. Please try a different model." The same lines on 0.161.0 (the minimum,
10:42–11:05 UTC, 12 cases):
3 passed, 9 failed the same way, four screens with the same line, so the failures go
with OpenAI's capacity that day, not with the build. At 09:04–09:05 UTC the same kind of command turn worked: through the
app-server it ended `completed` in 21 s with one `commandExecution` item, two
`token_usage_record`s and a `custom_tool_call` and its output in the rollout, and `codex
exec` on the same prompt printed `koloft-probe` and exited 0 in 23 s, its header `model:
gpt-6.3-astra`, `reasoning effort: none`. Not run: `gpt-6.3-astra` at an explicit
effort, its `persistent` effort (issue #3411), a question from it (its catalog entry is
`tool_mode: "code_mode_only"` with `request_user_input_async` among its tools, as for the
models of issue #3333), and the Bedrock and Vertex providers (no line of `src` names a
Codex provider other than OpenAI's). 0.177.3 carries 0.177.1's question and skill
changes (issues #3333, #3334, still open), so `TESTED_CODEX_LINE` stays 0.173.

TUI and remote, on 0.177.3 (2026-12-12, against 0.177.1; a python pty with `pyte` at
120×40 running Koloft's TUI argv (`--remote unix://…`, `-C`, `features.tui_workspace=false`,
`features.default_mode_request_user_input=true`, `disable_paste_burst=true`,
`check_for_update_on_startup=false`, the status line) on an `app-server --listen` of the
same build given the status line, `check_for_update_on_startup=false`,
`sandbox_workspace_write.network_access=true` and
`features.default_mode_request_user_input=true` (no `developer_instructions`, no hooks,
no relay), the copied ChatGPT login, the folder trusted in `config.toml`, no key
pressed, 15 s): with no `model` in `config.toml` the footer read `Context 0% used ·
weekly 100% left · <version> · GPT-6.3-Astra default · <folder>` on both builds, no
model notice came up, and the TUI wrote the same `[tui] screen_reader_detection_done =
true` and `[tui.model_availability_nux] "gpt-6.1-sol" = 1` to `config.toml`. Both showed
"1 warning"; opened with F2 on 0.177.1 it is the under-development
`default_mode_request_user_input` one. On 0.177.3, `model = "gpt-6.2-sol"` drew
`GPT-6.2-Sol default` and `model = "gpt-5.5"` drew `gpt-5.5 default`, neither with a
notice (the signed-in server list has no `gpt-5.5` row); `model = "gpt-5.6-sol"`, on both
builds, stopped at a retirement question (§14). Koloft reads none of the footer's words
(the TUI draws it from `tui.status_line`, §8). Remote (§16): not run on Linux. The change
is the catalog file built into every platform's binary, and the server list belongs to
the account, not the machine, so a Linux app-server reached from a Mac TUI is inferred,
not checked, to default to `gpt-6.3-astra` the same way.

On 0.177.4 (2026-12-13, against 0.177.3; the native binary of each npm package
(darwin-arm64), one throwaway `HOME` and `CODEX_HOME` per run): the release notes are
empty, and the `gh` compare of `rust-v0.177.3...rust-v0.177.4` holds one change besides
the version number, openai/codex#67501: a `thread/sample` call for composer predictions
(`threadSource` feature `composer_predictions`) no longer carries the source turn's cyber
access program, and the checks that refused such a call ("prediction source must match
sample source", "access program is unavailable") are gone; the source turn keeps its
program. No line of `src` calls `thread/sample` or names an access program, so no Koloft
tab reaches it. Measured the same on both builds: the 68 `--help` pages of the 0.177.3
entry's walk, byte-identical; `features list`, identical; `app-server
generate-json-schema` (333 files) and with `--experimental` (495 files), every file
identical. Real `codex exec --json` turns with the copied ChatGPT login (a dummy refresh
token), asked to run `echo koloft-probe`, each cut at 240 s: with no model, 0.177.4 twice
and 0.177.3 once, each wrote a `turn_context` naming `gpt-6.3-astra` with no `effort`
key; in the second 0.177.4 run the model ran the command (a `command_execution` item in
the `exec --json` stream; a `custom_tool_call`, its output and one `token_usage_record` in
the rollout), and every one of the three, and one 0.177.4 run with `-m gpt-6.1-sol` (which
also ran the command), then stopped at "Reconnecting... 1/5 (Selected model is at
capacity. Please try a different model.)", the line issue #3277 (closed) was about. The
real-Codex cases of the four real-CLI specs (`agent-tools-real-smoke`, `cron-real-smoke`,
`conductor-ssh-lab`, `remote-ssh-lab`, `--grep [Cc]odex`, `--workers=1`, about 08:30–09:30
UTC) on 0.177.4 passed 26 of 39 (one skipped: it needs a Playwright MCP install); 11 of
the 12 reds waited 180 s for a reply whose rollout stops at the `token_count` after the
prompt, and one (the child-agent `↻` case) found the row still working 15 s after the
reply. The same 12 on 0.161.0 (the minimum, about 09:35–09:50 UTC, its default
`gpt-6.1-terra`): 7 failed the same way, 5 passed; those 5 again on 0.177.4 (about
09:50–10:11 UTC) passed 1. The `echo koloft-probe` prompt with `-m gpt-6.1-terra` while
that rerun still used the same login: 0.177.4 got the capacity line three times (09:58,
10:03, 10:11 UTC), 0.161.0 answered once (10:02, 17 s), 0.177.3 answered once (10:02,
18 s) and got the line once (10:07). Then, with nothing else on the login, ten rounds
from 10:15 UTC taking 0.177.3, 0.177.4 and 0.161.0 in turn, each run stopped at the first
"at capacity" or after 120 s: 0.177.3 finished 1 of 10, 0.177.4 2 of 10, 0.161.0 2 of
10 (7 of the 25 misses came after the model had already run the command). So with no
other load 0.177.4 answered as often as the minimum and the build before it, and the
reds follow OpenAI's capacity that hour on every build, not the upgrade; ten runs a build
would not show a small difference between builds. Remote (§16): in
the same run Koloft installed 0.177.4 on the Linux lab machine with npm (the Mac's
version), and E-SSH-24 and E-SSH-58 (a stand-in model) and E-SSH-25 (the copied ChatGPT
login: a turn, a shell command, the listing, and a resume after the tab closed) passed.
`TESTED_CODEX_LINE` stays 0.173 (issues #3333, #3334).

On 0.178.0 (2026-12-16, against 0.177.4; the app-server, `exec`, hooks and login side;
the native binary of each darwin-arm64 npm package, one throwaway `HOME` and `CODEX_HOME`
per run, a Node client on `app-server --stdio` or `--listen ws://`, a stand-in Responses
server (SSE, and WebSocket for `exec`), and four real turns with a copied ChatGPT login
holding a dummy refresh token; one run per cell): of the 68 `--help` pages of the 0.177.3
entry's walk, three differ: `exec-server` now serves 32 requests per connection by
default (was 1), and `exec resume` and `exec fork` append piped stdin to an explicit
prompt as a `<stdin>` block (Koloft runs neither). `features list` adds five `under
development false` flags (`chatgpt_account_switching`, `host_skills_read`,
`pathless_host_skills`, `prefer_search_mcp`, `reuse_executor_config_for_mcp`) and turns
`tui_extensions_statusline` and `tui_multi_backend` `stable true`. `app-server
generate-json-schema` keeps 110 client methods, 88 notifications and 10 server requests
(333 files); with `--experimental` (499 files, was 495) it adds `thread/images/read` and
`accountSession/add` (194 to 196 methods). New fields Koloft does not read: `itemsRevision`
on a resume and on a turns page, `deferImages` and `deferOutput` on the history reads,
`includeWorkspaceRoots` on a hook handler, `CodexErrorInfo` `gatewaySpendLimitExceeded`,
account-switching fields, and many new kinds of turn-metadata record; the experimental
`ThreadItemEntry` and `ThreadTurnsListTurn` are gone. **What changed for Koloft:
`app-server` now refuses an unknown `-c` key** (openai/codex#67348): `-c koloft_bogus=1`,
`-c features.koloft_bogus=true` and `-c tui.koloft_bogus=1` each exit 1 in about 15 ms
with "Error: unknown configuration field `<key>` for -c/--config. Use a dedicated flag or
set the key in config.toml.", where 0.177.4 logged "Codex is ignoring 1 unrecognized
configuration setting" (nothing at all for the `tui.` key) and served. Every key Koloft
sends is still taken on both builds: the tab's server list (status line, a Playwright MCP
server's `env_vars` and `default_tools_approval_mode`, `writable_roots`,
`network_access`, `developer_instructions` with Chinese and quotes, the two permission
keys, the question feature, the five hooks), the hooks-only side server, the remote
`--listen unix://…` list (with `allow_login_shell` and `cli_auth_credentials_store`) and
`check_for_update_on_startup=false` alone; removed feature names (`features.steer`,
`features.tool_search`) are taken too. The TUI and `exec` already refused an unknown key
on 0.177.4. Koloft sends the app-server's stderr nowhere a user sees, so a key Codex drops
one day would show only as the app-server exiting 1. Measured the same on both builds:
sections 11, 15, 17, 19, 20, 26, 27, 29 and 43 (see each; 17 and 19 also hold what did
change there: a SessionStart hook's context now comes before AGENTS.md, and a resume
during a reply hands back the reply so far). Not reached: what the 0.178.0 TUI sends on a
resume (openai/codex#67507, #67508, #67511, #67512), a real question turn (issue #3333), a
real MCP tool call after the rmcp bump (openai/codex#67359), §30's waiting or denying
hook, `command/exec` under an explicit `sandboxPolicy` (openai/codex#66723; with none it
ran unsandboxed on both builds) and goal turns in `exec` (openai/codex#66928). Issues
#3333 and #3334 still reproduce on 0.178.0, so `TESTED_CODEX_LINE` stays 0.173.

TUI and remote, on 0.178.0 (2026-12-16, against 0.177.4; the native binary of each
darwin-arm64 npm package; a python pty with `pyte` at 120×40 running Koloft's TUI argv on
an `app-server --listen` of the same build behind a relay that logged every frame; one
throwaway `HOME` and `CODEX_HOME` per run with the copied ChatGPT login or a stand-in
Responses server, the folder trusted; one run per cell, four real turns): measured the
same on both builds: sections 8, 14, 18, 23, 25, 36, 37 and 42 (see each). Changed:
section 21 (a new TUI chat has no goal tools and `/goal` now means persistent mode) and
section 34 (after 120 s without a server the TUI shows a "Try again / Exit" menu).
Issue #3333 still reproduces in a real TUI turn (the question came as an `agentMessage`
with `delivery: "async"` and `questions`, then a `sleep`; no
`item/tool/requestUserInput`, and OSC 7501 never said `blocked`), and #3334 too (`-
koloft: (file: …)` on both builds). With the skill under `CODEX_HOME/skills`, not given
by `skills/extraRoots/set` as in the 0.177.1 entry of §17,
`-c features.omit_skill_descriptions=false` on the app-server alone did not bring the
description back on either build; on both the app-server and the TUI line it did on
0.178.0 (that case was not run on 0.177.4). Remote (§16): in a node:22-bookworm-slim arm64 container both builds,
installed by npm, printed their version, answered `initialize` and `thread/start` the same
over `--stdio` signed out, and failed `codex sandbox -- echo` with the same bubblewrap
namespace error, so the sandbox helper changes (openai/codex#66675, #66943) were not
reached; #66998 (x86-64 musl) was not run, and #66736 (VTE scrollback) does not reach a
remote tab, whose TUI runs on the Mac in xterm.js. Not reached: a Mac TUI through the
proxy to a Linux 0.178.0 server, a persistent turn and its Tab steer (openai/codex#67313),
and a "Try in this thread" model choice (no start in Koloft's shape showed one).

On 0.179.0 (2026-12-18, against 0.178.0; the native binary of each darwin-arm64 npm
package; a python pty with `pyte` at 120×40 running Koloft's TUI argv (`--remote
unix://…`, `-C`, the five TUI `-c`, the permission flags of the case) on a Node relay
shaped like Koloft's (one TUI connection in front of `app-server --stdio` with Koloft's
server `-c` list, `isBlocking` rewritten, `skills/extraRoots/set` sent after
`initialized`, every frame logged); one throwaway `HOME` and `CODEX_HOME` per run, a
stand-in Responses server on localhost and a made-up API key, no login; one run per
cell): of the 68 `--help` pages of the 0.177.3 entry's walk, four differ: `app-server`
adds `--log-dir <DIR>` (openai/codex#67980), `exec` adds `--subagents` and
`--no-subagents` (#68365), `exec review` moves `--cloud`, and `update` now says it also
updates the managed background server (#68357, §22). `features list` turns
`external_agent_memory_import` `stable true` (#68286) and `defer_environment_context`
`removed`; `tui_multi_backend`, `daemon_auto_start` and `daemon_updates` are `stable
true` on both. `app-server generate-json-schema` (plain and `--experimental`) adds only
`isolatedDynamicTools` (experimental: in `thread/start`'s params, so in
`ClientRequest`, and in its response), `workspaceAnnouncements` in
`configRequirements/read`, and new wording for `approvalId` ("A sandbox retry keeps the
same `itemId` and gets its own opaque `approvalId`", #67933); no method, notification or
server request is added or removed. Measured the same on both builds: the TUI's whole
set of request and notification methods in a start, a turn, `/clear`, `/status`, `/compact` and an
approval (every request answered; the TUI asks nothing new of the app-server), the
`thread/list` result and row keys (34 per row), `thread/archive` then `thread/list
{archived: true}` and `thread/unarchive`, the rollout record types of a turn and of a
`/compact` (the compaction request adds only `client_metadata.originator:
"codex-tui"`, #68053; #68297's tag was not seen there), `session_meta` and
`turn_context` keys, the command approval (`y` accepts, Esc cancels, same screen; a
plain command the sandbox denied was not retried and asked nothing on either build, so
#67933's retry approval was not reached in Koloft's `on-request` shape), the screen
reads of `inputBox.ts` (composer draft, `Unrecognized command`, panel hint), and
sections 17, 37 (see each). Changed: section 18 (a `-c model_reasoning_effort` on the TUI
line now adds a startup warning, behind F2), section 11 (a new thread's permissions are
left to the app-server) and section 20 (a long question is paged). A fresh `CODEX_HOME`
with a seeded `~/.claude` (`CLAUDE.md`, a project `MEMORY.md`, `settings.json`) showed
no new screen before the composer on 0.179.0, sent no external-agent request, and put
none of that text in a request or in `CODEX_HOME` (#68286). The 2026 recap (#68050)
is offered only to a ChatGPT login whose provider is `openai` and whose TUI reached a
local daemon (`remote_connection.is_none_or(|c| c.is_local_daemon)` in
`codex-rs/tui/src/recap/mod.rs` at `rust-v0.179.0`); an explicit `--remote unix://…`
is `AppServerTarget::Remote`, `is_local_daemon: false`
(`codex-rs/tui/src/status/remote_connection.rs`), so a Koloft tab is **inferred, not
checked**, never to show it (not run: it needs a ChatGPT login). No TUI run started a
daemon or wrote `packages/app-server-daemon` in its home. Looked at once during an idle
0.179.0 start with `lsof`: neither the TUI nor its app-server held a network socket,
and of the TUI's unix sockets that left the process one went to the relay and one to a
peer `lsof` showed under no process of this user (inferred, not checked, to be no Codex
daemon); #68266 and #68325 act
only on an `AppServerTarget::LocalDaemon` start (`check_daemon_update` in
`codex-rs/tui/src/app/startup.rs`), which a `--remote` start is not (read, not run).
`exec` in Assist's one-shot shape (`-c approval_policy="never"`, with and without `-c
model_reasoning_effort="low"`; `OPENAI_BASE_URL` at the stand-in and `CODEX_API_KEY`
made up, which still asked `chatgpt.com/backend-api/codex/models` and got 401 on both
builds) and `app-server --stdio` with Koloft's keys printed the same stderr on both
builds, no `-c` warning. Koloft's resume (`resume <id>` with `-m gpt-5 -c
model_reasoning_effort="high"` on the TUI, `approval_policy` and `sandbox_mode` on the
app-server, and once with none of them) sent `thread/resume` with `approvalPolicy` and
`sandbox` `null` and got the thread's `on-request` / `workspaceWrite` back on both
builds; 0.179.0 counted the same `-c` warning there (§18). Not reached: #67933's retry,
a real model, a remote Linux 0.179.0 (no lab run), a bracketed paste (§23), thread
search (§24), the resume picker (#68119; Koloft always names the thread and passes no
`--approve-for-me`), and Ctrl+X o and the side-chat Ctrl+C prompt (#68006, #67749;
Koloft sends neither key). Issues #3333 (§20) and #3334 (§17)
still reproduce, so `TESTED_CODEX_LINE` stays 0.173.

On 0.180.0 (2026-12-23, against 0.179.0; the native binary of each darwin-arm64 npm
package; the 0.179.0 entry's pty, relay and stand-in Responses server, with a made-up API
key; one run per cell unless said): of the 68 `--help` pages eleven differ. `app-server`
adds `--forced-login-method <chatgpt|api>` (openai/codex#68696, §15); `archive`, `delete`,
`unarchive`, `resume`, `exec resume` and `exec review` no longer list `--worktree`
(#68988); `exec`, `exec fork`, `exec resume`, `exec review` and `review` add `--effort`,
`--verbosity` and `--reasoning-summary`, and some of the `exec` family also
`--web-search`, `--approvals-reviewer`, `--service-tier`, `--read-memories` and
`--no-read-memories`. `features list` turns `incremental_exec_tools` and `statsig_gates`
`stable true` and `analytics_plan_history` `removed`, drops
`incremental_tools_legacy_gcp`, and adds `mcp_direct_call_mixed_output` and
`rollout_image_blobs`, both `under development false`, so images stay inline in the
rollout (#68704). `app-server generate-json-schema` (plain and `--experimental`) removes
no method, notification or server request; it adds `account/organizationMessages/dismiss`,
`excludeOrigins` in `config/read`, `names` and `compact` in `experimentalFeature/list`,
`gateway` in the workspace messages answer, `fileEnvironment` on `agentMessage` items
(#68845), and `kind` and `isSteer` on `functionCallOutput`; `src` reads none of them. At
start the TUI sends one new request, `account/workspaceMessages/read` (#68916); without a
ChatGPT login it is answered `-32600` and nothing shows, and with a real login the
app-server returned no message, so the banner was not seen. Each of the five TUI `-c`
keys, and the app-server's `features.default_mode_request_user_input`, left out in turn
gave the same screen, F2 warnings and behaviour on both builds, so the host feature
policy (#68431, #68422, #68436) refuses none of them. Measured the same on both: the
start, a turn, idle `/clear`, `/status`, `/compact`, `/diff`, an unknown command and
`/goal`; `thread/list`, `thread/search`, rename, archive and unarchive; the rollout
record types and token usage keys; a resume in Koloft's shape; the approval keys `y` and
Esc; paste, a line feed and text plus Enter in one write; steering and queueing during a
turn; the "Reconnecting to server…" line when the relay dies; the terminal questions and
modes; the OSC 7501 states. On Linux arm64 (`node:22-bookworm-slim`, npm packages,
app-server only) `initialize`, `thread/start`, a login under
`cli_auth_credentials_store="ephemeral"` (no `auth.json` written) and the sandbox cells
of §29 were the same too. **What changed for Koloft: §11 (a workspace-write session on
OpenAI's own endpoint reviews its own approvals) and §21 (session switches during a
turn).** Changed without reaching it: §25 (Vim cursor), §27 (hook seconds), the footer's
model name (`GPT-6.2 Sol high`, before `GPT-6.2-Sol high`; `model/list` still says
`GPT-6.2-Sol`), and a new log folder: each TUI start writes
`$CODEX_HOME/log/tui/<uuid>.<n>.log` (0600; read in the source: 1 MiB a segment, at most
two kept per start, removed by a later start after 72 h), and a sample held the reply's
text in plain. The real-CLI specs (`agent-tools-real-smoke`, `cron-real-smoke`,
`conductor-ssh-lab`, `remote-ssh-lab`) passed 100 of 100 on 0.180.0; none of them waits
for a real Codex approval, so they do not show the §11 change. Not reached: an SSH tab by
hand, MCP task progress (#68972), the credential masking of #68680, the symlink grants of
#68907, and a rollout with `rollout_image_blobs` on. With no `-a`/`-s` the TUI still
sends no sandbox (§11). Issues #3333 (§20) and #3334 (§17) still
reproduce, so `TESTED_CODEX_LINE` stays 0.173.

On 0.180.0 again (2026-12-23, later the same day, Koloft's `main` with the fixes for
#2926, #3333, #3334, #3730, #3954, #3907, #3952 and #3221 in, npm packages on this Mac and
on the Linux lab machine): each of the eight is gone, seen in the built app with the real
Codex, on this Mac and over SSH, one run each.

| Issue | On this Mac | Over SSH |
| --- | --- | --- |
| #3221, a reviewer model decides unseen | the row waits, the file comes only after the yes | the same, a ChatGPT login |
| #2926, `/status` gives one page | all three pages, twice | all three pages |
| #3333, a question never reaches Koloft | a session tab and the butler: it waits, the answer is used | a session tab: the same |
| #3334, no skill descriptions | both skills' descriptions are in the first request | the same (E-SSH-63) |
| #3907, a conversation left with `/new` | its row asks, a click brings it back, the yes counts | the same |
| #3730, #3954, #3952, the account's and the project's permissions | not this Mac's | E-SSH-64, E-SSH-65 |

The other real-Codex cases of `agent-tools-real-smoke` and `remote-ssh-lab` passed too.
Of what the entry above had not reached: an SSH tab is covered by those cases. MCP task
progress (#68972) comes as `item/mcpToolCall/progress`, which nothing in `src` acts on;
#68680 is for the standalone `codex sandbox` command, which Koloft never runs; and no
line of `src/agents/codex` reads an image out of a rollout (`rollout_image_blobs`, #68704).
These three were read, not run. Still open: an MCP tool that runs as a task in a real tab,
the symlink and bind-mount denials of #68907 as a difference between builds (E-SSH-58, 64
and 65 ran in the Linux sandbox and passed), the organization message of #68916, which no
login here received, and a resume on 0.180.0 of a thread that began with `auto_review`
before the fix, which keeps it (§11, issue #3986). One bug 0.180.0 shares with older versions stays open:
a trusted project can name the reviewer on a remote tab (issue #3962, §11), the same on
0.173.0. Nothing seen here breaks a Koloft tab that 0.173.0 does not, so
`TESTED_CODEX_LINE` moves to 0.180.

Still only on 0.153.4 or 0.159.3, and so inferred for 0.161+: section
1's update-notice key (0.164.0 accepts the key, its effect was not watched), 2, 3 (the
approval keys `1`, Enter and `3`; `y` and Esc were rechecked on 0.167.0), 4 (but how
an interrupted turn and a turn that leaves a background terminal running end, rechecked
on 0.169.0), 9 (the trust question before connecting), 12 (`fileChange` /
`commandActions` shapes, the `open` shim) and 14's first prompt. `codex --help`,
`app-server --help`, `exec --help` and `resume --help` are byte-identical on 0.161.0,
0.162.1 and 0.163.0 (2026-10-16). On 0.164.0 (2026-10-23) `--help` adds
`migrate-nfs-db` and `app-server --help` adds `--startup-sign-out`,
`--print-startup-config`, `--startup-client-info` and `--cloud-skills-snapshot`; `exec
--help` and `resume --help` are unchanged.

Keep worktree tests inside a temporary repository. Record version, executable source,
matching request IDs, thread IDs and event order; redact login/account contents. Fixture
tests cannot replace these external checks.

## 8. Native status line

**Checked on 2026-10-16 with standalone Codex CLI 0.162.0** (`~/.local/bin/codex` →
`~/.codex/packages/standalone/current/bin/codex`), **without a model call.** The real TUI
ran in a temporary Git repository with an isolated `CODEX_HOME` and an unauthenticated
test provider pointing at an unused localhost port, both on its own and as
`--remote ws://…` against a separate `codex app-server --listen ws://…` given the same
`-c` overrides. The PTY output was decoded with pyte at 220, 160, 120, 100 and 55
columns. First measured on 2026-09-10 with 0.153.4; the findings below hold on both
unless marked.

- `[tui]` has three keys for this, and only three: `status_line`,
  `status_line_use_colors` and `terminal_title` (binary strings; on 0.170.0 and 0.171.0,
  2026-11-20, the strings also name `status_line_provider` beside other `[tui]` keys such
  as `sidebar_width_percent`, `mouse_scroll_speed` and `copy_on_select`, and the MCP
  status-line providers stay behind `tui_extensions_statusline`, off; the default footer
  read the same on both). `tui.status_line` is a
  flat, ordered list of built-in item IDs. Passing it with `-c` to the app-server and to
  the remote TUI displayed the selected items. A list of lists stops startup:
  `invalid type: sequence, expected a string in tui.status_line`. That server startup
  overrides supersede the file's list without rewriting it was checked by `config/read`
  on 0.153.4 only.
- **Without the override the TUI shows the owner's own list.** Measured 2026-10-23 on
  0.162.0, no model call: a TUI started as `--remote ws://…` against
  `app-server --listen ws://…`, isolated `CODEX_HOME` whose `config.toml` sets
  `[tui] status_line = ["project-name", "hostname"]`. With no `tui.status_line` `-c` on
  either process, the footer showed only the hostname (`project-name` showed nothing in
  that folder, which was not a repository). With Koloft's list given by `-c` to both,
  the footer showed Koloft's items and not the file's. With neither the file's list nor
  `-c`, it showed the default `model-with-reasoning` and `current-dir`, and no thread
  name on a fresh thread. The list is read on the TUI's side: with the TUI's
  `CODEX_HOME` listing `hostname` and the app-server's (another `CODEX_HOME`) listing
  `codex-version`, the footer showed the hostname; with no list in the TUI's home it
  showed the default, whatever the app-server's home said.
- The footer is one line up to 0.168.0. Long content ends in an ellipsis at every width
  tried; shrinking the terminal does not wrap it. `"\n"`, `newline`, `line-break`,
  `separator` and `spacer` each produce an "Ignored invalid status line items" warning
  (F2). The native configuration cannot reproduce a three-line footer.
- **0.169.0 wraps an item list too long for one row onto a second footer row**
  (openai/codex#60682). 2026-11-14, pyte at 120 columns against a stand-in provider:
  `current-dir` moved to the second row where 0.168.0 cut the row with `…`. Only
  `context-used`, `codex-version`, `model-with-reasoning` and `current-dir` had data
  there, so Koloft's full list with a real login's limits, a branch and a pull request
  was not seen on 0.169.0; the separator items above were not rerun.
- No item runs a user command or reads a file: `custom-command`, `command` and `custom`
  are rejected, and a picker search for "command" returns no matches.
- The `/statusline` picker offers 31 IDs: `model`, `model-with-reasoning`, `reasoning`,
  `current-dir`, `project-name`, `hostname`, `git-branch`, `pull-request-number`,
  `branch-changes`, `run-state`, `permissions`, `approval-mode`, `context-remaining`,
  `context-used`, `five-hour-limit`, `weekly-limit`, `codex-version`,
  `context-window-size`, `used-tokens`, `total-input-tokens`, `total-output-tokens`,
  `thread-credits`, `estimated-thread-cost`, `thread-id`, `fast-mode`, `daybreak`,
  `raw-output`, `thread-name`, `thread-title`, `workspace-headline`, `task-progress`.
  With no `tui.status_line` set, `model-with-reasoning`, `current-dir` and `thread-name`
  are ticked. The binary also carries descriptions for `daily-limit`, `monthly-limit`,
  `annual-limit`, `usage-limit` and `secondary-usage-limit`, but 0.162.0 rejects all
  five as invalid items.
- `account`, `account-email`, `plan`, `rate-limits`, `git-worktree`, `git-changes`,
  `git-review` and `session-cost` produce invalid-item warnings; picker searches for
  account, worktree, plan and usage return no matches.
- The picker describes `five-hour-limit` and `weekly-limit` as **remaining** usage on
  the primary and secondary limit, but they pick a window by its length (below). On the
  unauthenticated home both are omitted; the picker preview's `primary 0% · secondary
  0%` is sample text.
- **What `five-hour-limit` and `weekly-limit` draw.** Checked 2026-10-26 on 0.162.0, no
  real login: a TUI started as `--remote ws://…` against a small relay in front of an
  `app-server --listen ws://…` on a scratch `CODEX_HOME` (API-key `auth.json`, a local
  fake Responses server). The relay answered `account/read` as a ChatGPT `pro` account,
  answered the TUI's own `account/rateLimits/read` in section 15's shape, and pushed
  `account/rateLimits/updated`. The PTY output was decoded with pyte.
  - Primary `{usedPercent: 25, windowDurationMins: 300}`, secondary `{usedPercent: 60,
    windowDurationMins: 10080}`: the footer read `Context 0% used · 5h 75% left · weekly
    40% left · …` from the startup read, and kept it after a turn.
  - **The footer follows the TUI's own read, which it repeats every 60 s.** The TUI sent
    `account/rateLimits/read` at startup and then once a minute (7 reads in 390 s). When
    the relay answered the second read with new numbers, the footer changed at that
    minute (`5h 50% left · weekly 10% left`). A pushed `account/rateLimits/updated` with
    new numbers did not change the footer (it raised Codex's low-limit warning below),
    and the app-server's own push after each turn on the API-key home (`primary: null,
    secondary: null`) did not blank it.
  - The items pick a window by its length, not its slot: with only a primary
    `{usedPercent: 85, windowDurationMins: 10080}` (the shape section 15 measured on a Pro
    login), `weekly-limit` alone drew `weekly 15% left` and `five-hour-limit` alone drew
    nothing.
  - `account/rateLimits/read` answering `-32600` (signed out, or an API-key login): both
    omitted, no warning, the turn ran.
  - Neither item takes an "Ignored invalid status line items" warning. Below 25% left,
    Codex adds its own "Heads up, you have less than 25% of your weekly limit left"
    warning and a line above the composer; that comes with the data, not with the items.
  - Koloft's list `context-used, five-hour-limit, weekly-limit, git-branch,
    codex-version, model-with-reasoning, …` in a folder with no branch: at 100 columns
    both limits stayed and `current-dir` was cut with an ellipsis; at 80 columns the
    model name was cut too (`· probe-model defau…`).
  - `x-codex-primary-*` / `x-codex-secondary-*` headers on a custom provider's responses
    (API-key login) did not fill either item.
- `branch-changes` counts **committed** changes against the default branch only: an
  uncommitted edit showed `No changes`, the same edit committed showed `+2 -0`. It is
  not a substitute for working-directory change counts.
- `pull-request-number` is the open PR number for the current branch, omitted when
  unavailable; it carries no review or check status. `estimated-thread-cost`,
  `thread-credits` and `workspace-headline` are Enterprise-only and were omitted. The
  preview's `PR #123`, `~$1.82` and `5.2 credits` are sample values, not account data.
- `tui.terminal_title` (picker: `/title`) takes 25 IDs, `activity`, `thread-name` and
  `project-name` ticked by default. The title is written as OSC 0 with items joined by
  ` | ` (e.g. `ESC]0;Ready | gpt-5.2-codex default | feat/probe-branch | Context 0% used
  BEL`), rewritten as state changes, cleared with an empty OSC 0 on exit, and also
  emitted under `--remote`.
- A plain `codex -c …` shows a startup warning that command-line overrides require
  embedded mode instead of the shared background server; without `-c`, the TUI
  starts a managed `codex app-server --listen unix:// --managed-daemon` under
  `$CODEX_HOME/packages/app-server-daemon/`. The `--remote` launch showed no warning.
- The picker offers `Use theme colors` (`tui.status_line_use_colors`). No per-item
  background colors or Powerline separator settings are exposed.
- **On 0.178.0 Koloft's `tui.status_line` draws the same footer** (2026-12-16, against
  0.177.4, Koloft's TUI argv in the §7 pty, one run each). `tui_extensions_statusline` is
  now `stable true` (openai/codex#66774), but with no provider picked in `/statusline` the
  built-in line is drawn. A persistent turn adds `∞ Persistent` at the bottom right (§21).

## 9. Confirmation before remote resume

**Checked on 2026-09-10 with standalone Codex CLI 0.153.4.** A saved rollout was
copied into an isolated `CODEX_HOME` and resumed in the real Electron/xterm UI,
against a test provider on an unused localhost port. The native TUI displayed the
directory trust question before connecting to the remote app-server or binding a
thread. A resume-loading overlay therefore hides a required interaction, and a
connection deadline can expire while the user is deciding. Waiting more than 15 seconds before confirming still
resumed the original thread and rendered its history with no connection deadline;
closing the owning PTY still tears down its unused server.

Inferred, not checked: a run waiting on the native "resume this thread?" question has
not opened a thread yet, so it publishes no session entry for as long as the user
takes to answer. The check above covered the directory trust question only.

## 10. Runtime markers from an enclosing app

Inferred, not checked: these variables are set by the app that encloses Codex, not
by the user's own configuration of a new CLI, and a child Codex that inherits them
acts as part of the enclosing run: `CODEX_APP_TOOLS_PIPE_PATH`,
`CODEX_INTERNAL_ORIGINATOR_OVERRIDE`, `CODEX_MCP_NODE_PATH`,
`CODEX_PERMISSION_PROFILE`, `CODEX_SAGE_BACKFILL_TRACKER_TAB_REUSE`,
`CODEX_SESSION_ID`, `CODEX_THREAD_ID`, `CODEX_SHELL` and `CODEX_CI`. (The list came
from a Koloft code note already in the repository's first commit; where the names were
found, and on which version, was not recorded.) `CODEX_SESSION_ID` and `CODEX_THREAD_ID`
are set by Codex itself on every command the model runs (measured below), so a Codex
started from inside a Codex command inherits them.

Checked 2026-09-24 with `strings` on the standalone codex-cli 0.153.4 binary: it names
`CODEX_CI`, `CODEX_INTERNAL_ORIGINATOR_OVERRIDE`, `CODEX_PERMISSION_PROFILE`,
`CODEX_SESSION_ID` and `CODEX_THREAD_ID`. It holds no literal
`CODEX_APP_TOOLS_PIPE_PATH`, `CODEX_MCP_NODE_PATH`,
`CODEX_SAGE_BACKFILL_TRACKER_TAB_REUSE` or `CODEX_SHELL`; that the CLI does not read
those four, and what sets them, is inferred, not checked.

**The model's shell commands run with the env the app-server was started with.**
Measured 2026-10-08 with Codex CLI 0.161.0, a real model turn, a `CODEX_HOME` whose
`config.toml` set only folder trust (no `shell_environment_policy`, from there or from
Koloft's `-c` overrides): with
`KOLOFT_PORT_OFFSET` in the `codex app-server` spawn env, the model's
`echo "$KOLOFT_PORT_OFFSET"` ran as `["/bin/zsh","-lc",…]` in the thread's worktree and
printed the value; the rollout's `item_completed` event holds it as a `CommandExecution`
item with `aggregated_output` (also `stdout`, `formatted_output` on 0.161.0; **on
0.162.1 only `aggregated_output`** — a `codex exec` turn on 2026-10-11 wrote the item
with the keys `type, id, process_id, command, cwd, parsed_cmd, source, status,
aggregated_output, exit_code, duration`, and the 0.162.0 notes say the output was
"consolidated into `aggregated_output`"; the wire frame's `aggregatedOutput`, which
Koloft reads, is unchanged). The same rollout's `turn_context` gained a
`permission_profile` object (`{type: "managed", file_system: …, network: …}`) beside
`approval_policy` and `sandbox_policy`, which still hold what §11 reads. Established by
`agent-tools-real-smoke.spec.ts` › "a real Codex in a worktree Koloft made gets the
ignored files .worktreeinclude lists, and echoes, with its shell tool, the port offset of
that worktree’s name" (green again on 0.162.1, 2026-10-11, and on 0.163.0, 2026-10-16).
**0.163.0 dropped its patched zsh backend, and the command line is unchanged**
(2026-10-16, a Node client on a stdio app-server, real turns on 0.162.1 and 0.163.0): the
model's `echo hi` still ran as `["/bin/zsh","-lc","echo hi"]`, the rollout item's keys are
the eleven above on both, with `source: "unified_exec_startup"` and `cwd` written as a
`file://` URL; on the wire the item's `command` is one string (`/bin/zsh -lc 'echo hi'`)
and `source` is `unifiedExecStartup`. The retired flags `features.shell_zsh_fork` and
`features.unified_exec_zsh_fork` (`-c` or `config.toml`) bring a `deprecationNotice`
notification ("… is deprecated and ignored. The patched zsh backend has been removed…"),
`-c zsh_path=…` a `configWarning` plus a thread `warning` and an ERROR line on stderr;
`shell_environment_policy` is still taken in silence. Koloft sends none of those keys.

**Codex itself puts the thread's id in every command the model runs, and a program that
detaches from such a command keeps it.** Measured 2026-12-02 on codex-cli 0.169.0, a
throwaway `CODEX_HOME` and `HOME`, a fake Responses server (a `model_providers` entry with
`env_key`, no account) answering one `exec_command` that double-forks, calls `setsid` and
execs a `node` that sleeps. On macOS 27.2 (darwin-arm64), through `codex exec` and through
a stdio `codex app-server` (`thread/start` then `turn/start`), with `-s workspace-write`
(seatbelt) and `danger-full-access`: once `codex exec` had exited, or the app-server had
taken SIGTERM, the `node` was still running with ppid 1, and `ps eww` showed in its
environment `CODEX_THREAD_ID=<the thread id>` and `CODEX_SESSION_ID=<the same id>` (the id
`thread/start` and `thread.started` gave, a lower-case UUID), beside `CODEX_CI=1`,
`CODEX_TOOL_CALL_ID`, `CODEX_VERSION`, `CODEX_HOME`, `CODEX_SANDBOX=seatbelt` (sandboxed
runs only) and the app-server's own environment (a `KOLOFT_TAB_ID` given to it was there).
On Linux arm64 (Docker, Debian 12, the same build from npm, a non-root user, no network)
`danger-full-access` gave the same. `workspace-write` there ran the command under the
bundled bubblewrap: in a default container bubblewrap could not make its namespaces and
the command failed (exit 1); with `--security-opt seccomp=unconfined` the command ran
(its own `echo` printed) and no detached `node` was running afterwards (one run; whether
it ever started was not checked). On macOS the sandboxed command's program lived on.

## 11. Folder trust and the approval flags

**Checked on 2026-09-24 with standalone Codex CLI 0.153.4 (`codex-cli 0.153.4`), without
a model call.** The TUI ran in a Python PTY (120×40, answering its cursor, colour and
keyboard queries) with an isolated `CODEX_HOME` holding a test provider on an unused
localhost port, so no login screen came first. The test repository had one commit and a
linked worktree at `<repo>/.claude/worktrees/probe`. Each run lasted 8 seconds and pressed
no key.

- With no `projects` entry, the TUI asked "Do you trust the contents of this
  directory?" both in the repository and in the linked worktree.
- A `[projects."<repo real path>"]` table with `trust_level = "trusted"` in
  `config.toml` stopped the question in the repository **and** in its linked worktree.
  A table for the worktree path alone stopped it in the worktree. The worktree sat
  inside the repository folder, so whether the table covers it as a sub-folder or as a
  linked worktree was not told apart; a linked worktree outside the repository is not
  probed yet.
- **Codex CLI 0.159.3 (2026-10-02) asks again in the linked worktree**: an e2e run on
  the real binary, with `[projects."<repo real path>"]` `trust_level = "trusted"` in its
  `CODEX_HOME/config.toml` (written by the test and by Koloft), showed "Folder access …
  Trust this folder?" for `<repo>/.claude/worktrees/<name>`. A second table for the
  worktree path itself stopped it. Whether that run's TUI went over `--remote` was not
  recorded, so it did not tell a version change from `--remote` (next entry).
- **Codex CLI 0.177.3 (2026-12-17): the repository's table covers its linked worktree
  without `--remote`, and not with it.** Homebrew cask build (standalone, macOS arm64),
  a Python PTY at 120×40 answering the cursor, colour and keyboard queries, a throwaway
  `HOME` and `CODEX_HOME` holding an API-key `auth.json` and a test provider on an unused
  localhost port, `-c check_for_update_on_startup=false`, a one-commit repository with a
  `git worktree add` at `<repo>/.claude/worktrees/wt`, the screen read at 12 s, no key
  pressed. With `[projects."<repo real path>"]` `trust_level = "trusted"` alone: plain
  `codex -C <worktree>` showed the composer and no question (3 runs of 3); `codex
  --remote unix://<sock> -C <worktree>` against a `codex app-server --listen
  unix://<sock>` in the same home showed "Folder access", the worktree path, "Trust this
  folder?" (3 runs of 3). In the repository itself neither asked; a table for the
  worktree path stopped the question both ways; with no table, plain `codex` in the
  worktree asked with an extra line, "Note: You’re in a subdirectory of a Git project.
  Trusting will apply to the repository root: <repo>", which the `--remote` question
  does not show. Linux and the remote machine's Codex: not probed.
- Unanswered, the question left `config.toml` byte-for-byte unchanged.
- **Codex CLI 0.162.0 (2026-10-26) has no No**: in a git repository the question
  offers "1. Trust and continue / 2. Back to Agent Command Center". Picking 2 (↓ then
  Enter), or Esc, does not exit: Codex shows its task list ("Agent command center …
  No tasks yet") and writes nothing to `config.toml`; Esc there goes back to the
  ordinary prompt, and Ctrl+C there prints "Shutting down..." and exits 0. The same
  under `--remote`. In a plain empty folder that is not a git repository it did not
  ask at all. Probed with a pty driver, a temp HOME and `CODEX_HOME` holding an
  API-key `auth.json`. By 0.178.0 that no longer holds over `--remote`: on 0.178.0 and
  0.179.0 a plain folder the machine's home does not trust asked as a git repository
  does (2026-12-18, Docker SSH lab, one run each; the remote case of the 0.179.0 bullet
  below).
- The same table shape (`[projects."<absolute path>"]` / `trust_level = "trusted"`) is
  what Codex itself had written into this Mac's own `~/.codex/config.toml`, read on
  2026-09-24.
- **Codex CLI 0.172.0 (2026-11-29) still asks "Trust this folder?"**, the wording first
  seen on 0.159.3 above (the versions between were not probed). Its screen: "Folder access", the folder,
  then "Trust this folder? Codex can read, edit, and run files here, subject to your
  permission settings. Folder settings can run code automatically, even without a
  model request. Continue only if you trust these files. Your trust decision will be
  saved.", the options "1. Trust and continue / 2. Back to Agent Command Center" and
  "enter continue · esc back". The same screen with `--no-daemon` and with `--remote
  unix://<sock> -C <repo>` against a `codex app-server --listen` in the same home.
  Plain `codex` with no daemon running exited 1 at once with "this CLI has no complete
  local package; install a packaged Codex CLI or use the standalone installer". Linux
  arm64 from `npm pack @openai/codex@0.172.0-linux-arm64`, Docker with no network,
  tmux 120×40, a fresh one-commit repo, a `CODEX_HOME` with a test provider on an unused
  localhost port and an API-key `auth.json`, one run each, the screen read at 12 s.
- **Keys typed before the question shows (codex-cli 0.166.0, macOS, 2026-11-15).** The
  TUI under `--remote` (an app-server already listening, a throwaway `CODEX_HOME` with a
  made-up API key, a fresh `git init` folder, a pty answering the terminal's queries,
  `-c check_for_update_on_startup=false`, with and without
  `-c disable_paste_burst=true`, the same both ways)
  draws its "Ask Codex to do anything" composer, banner still "loading", 0.03–0.09 s
  after it starts, and the question 0.01–0.15 s after that. A key that lands before the
  question stays in the composer. On the question: letters and a whole bracketed paste
  in one write change nothing; Enter picks "1. Trust and continue", and the app-server
  log shows `config/batchWrite` then `thread/start`. A lone Esc (also the first byte of
  a paste that arrives apart from the rest) or Ctrl+C closes it to "Agent command center
  … No tasks yet": `config.toml` unchanged, and no `config/batchWrite` and no
  `thread/start` in the log within 25 s. A second Esc there goes back to the composer;
  a message typed and sent with Enter then sits under "Queued follow-up inputs" and is
  never sent (no `thread/start`, no `turn/start` in the next 14 s), and the question
  does not come back. **0.180.0 (2026-12-26, the darwin-arm64 npm package, the same pty and
  flags, one run per cell unless said)**: the composer at 0.04–0.05 s, the question at
  0.07 s; Esc at 5 s, Esc again, then a typed message and Enter: no `config/batchWrite`,
  no `thread/start`, no `turn/start` in the 20 s after (2 runs of 2), and the message shows
  nowhere. With only the repository's table a linked worktree inside it asked too; with a
  table for each it did not. A table that says `trust_level = "untrusted"` stops the
  question as well, and `thread/start` goes out.
- **Whose answer counts for a folder** (0.180.0, 2026-12-26, the TUI over `--remote`, one run
  each): a worktree's own table is enough for no question and a `thread/start`, wherever the
  worktree lives, and so is a repository subfolder's own. `untrusted` on a repository raises no
  question in its subfolders and worktrees either. `trusted` on a plain folder does nothing for
  a repository cloned below it: Codex asks there, and its `.codex` stays off.
- **`config/read` lists every folder with an answer, however its table is spelled**
  (0.180.0, 2026-12-26, `app-server --listen stdio://`, one run per spelling):
  `config.projects["<path>"].trust_level` for `[projects."<path>"]`, `[projects.'<path>']` and
  `"<path>" = { … }` under `[projects]`; `null` for a table with no `trust_level`, and no
  `projects` when there is none. Two tables for one folder, one in each kind of quotes, make
  it fail: "failed to read configuration layers: …: duplicate key".

These runs started the TUI without `--remote`. Section 9 saw the same question under
`--remote`; section 14 then checked that a `config.toml` table also stops it there.

**Approval flags, read from `codex --help` on the same binary.** `-a/--ask-for-approval`
takes `on-request` or `never`; `-s/--sandbox` takes `read-only`, `workspace-write` or
`danger-full-access`. There is **no `--full-auto`**: `codex --remote ws://127.0.0.1:9
--full-auto` stopped with `error: unexpected argument '--full-auto' found`, while the
same line with `-a never -s danger-full-access` or `-a on-request -s workspace-write` got
past argument parsing (it then stopped at "stdin is not a terminal"). In section 3's
run, `-a on-request -s read-only` led to an approval request.

**What `never` does with and without the sandbox, measured 2026-10-23 with `codex-cli
0.162.0`.** A Node client on `codex app-server` (stdio) with a throwaway `CODEX_HOME`
holding a copy of this Mac's login started one thread per setting (`thread/start` with
`approvalPolicy` and `sandbox`) and asked a real model to run `touch` on a file outside
the folder, then `curl https://example.com`; other threads asked for `git add` and
`git commit` in a plain checkout and in a linked worktree under
`<repo>/.claude/worktrees/`.

- `never` / `workspace-write`: no `…/requestApproval` request at all. The `touch` failed
  ("Operation not permitted", exit 1), the `curl` failed ("Could not resolve host", exit
  6), and `git add` failed in both checkouts ("Unable to create '…/.git/index.lock' /
  '…/.git/worktrees/<name>/index.lock': Operation not permitted", exit 128). The model
  reported the failures and stopped; nothing offered a way past them. Adding the
  repository's `.git` to `sandbox_workspace_write.writable_roots` on the app-server did
  not lift the `git add` refusal in the linked worktree.
- `never` / `danger-full-access`: no request; the `touch` and the `curl` (200) worked.
- `on-request` / `workspace-write` (what a trusted folder gets with no flags): the `curl`
  failure was followed by an `item/commandExecution/requestApproval` for an escalated
  retry.

So "skip permission prompts" can only mean `never` / `danger-full-access` for Codex:
with the sandbox kept, a session that never asks cannot even commit.

**Codex CLI 0.162.0 refuses the approval flags on a resume under `--remote`, and the
app-server's own config sets them instead.** Measured 2026-10-09 with `codex-cli
0.162.0`: a Python PTY (120×40, answering the TUI's cursor and colour queries) ran
`codex app-server --listen unix://<socket>` and the TUI `codex --remote unix://<socket> -C
<folder> …`, with a throwaway `CODEX_HOME` holding only `auth.json` and the folder's trust
table, real model turns, and each turn's settings read from the `turn_context` record in
the thread's rollout file. The test asked the model to `touch` a file outside the folder.

- `… resume <thread>` with `-a never`, with `-s workspace-write`, with both, or with
  `-c approval_policy="never" -c sandbox_mode="workspace-write"` on the TUI: the TUI drew
  "Resuming session…", then ended with "Error: Permission overrides are not supported
  when resuming a remote task." (exit code 1 where the driver caught the exit). The check runs after the TUI connects:
  against a socket that does not exist, every form fails first with "failed to connect to
  remote app server". The same `-a`/`-s` on a new thread (no `resume`) are taken.
- A bare `resume` (no flags) works. What it ran under, from `turn_context`: a thread
  started with `-a never -s workspace-write` came back `never` / `workspace-write`; one
  started with `-a never -s danger-full-access` came back `never` / `workspace-write`, and
  its `touch` outside the folder was refused; one started with no flags (`on-request` /
  `read-only` in that folder) came back `on-request` / `workspace-write`. So the approval
  policy comes back with the thread, and the sandbox comes back as `workspace-write`
  whatever it was. Where that `workspace-write` comes from is **inferred, not checked**.
- The same bare `resume`, with `-c approval_policy="never" -c sandbox_mode="danger-full-access"`
  given to `codex app-server` instead: `turn_context` showed `never` /
  `danger-full-access` and the `touch` outside the folder worked with no question. With
  `sandbox_mode="workspace-write"`: `never` / `workspace-write`, the `touch` was refused,
  no question.
- `workspace-write` lets the model's shell write in `/tmp` and in `$TMPDIR`: a `touch` in
  a folder under `/private/tmp` worked under it, and was refused once `config.toml` held
  `[sandbox_workspace_write]` with `exclude_slash_tmp = true` and
  `exclude_tmpdir_env_var = true`. The e2e homes live under `$TMPDIR`, so a real-binary
  case that checks a write outside the workspace sets those two.

So Koloft hands a launch's approval and sandbox choice to the TUI as `-a`/`-s` on a new
thread, and to that run's own app-server as `-c approval_policy=…` /
`-c sandbox_mode=…` on a resume. Established again through Koloft by
`discord-real-smoke.spec.ts` › "a real Codex conductor whose tab closed is resumed by the
owner’s next message, …" (before the change: "The conductor closed before it was ready")
and `agent-tools-real-smoke.spec.ts` › "a real Codex session started with skip permission
prompts on runs with approvals and the sandbox off, and resumed after its tab closed …"
(before the change: `turn_context`
`never` / `workspace-write`, the write refused). A new thread with the choice on the
app-server alone, and no `-a`/`-s` on the TUI, is not probed yet. The resume case
passed again on 0.162.1 (2026-10-11; its `turn_context` read still finds
`approval_policy` and `sandbox_policy`, §10) and on 0.163.0 (2026-10-16).

**Codex CLI 0.163.0 restores a resumed thread's own permissions and ignores the
app-server's `-c approval_policy=…` / `-c sandbox_mode=…` on a resume.** Measured
2026-10-16 with a Node client on `codex app-server --stdio` and, for the TUI line, a
real `codex --remote unix://… resume <id>` on an `app-server --listen` started with
those two `-c` flags; a throwaway `CODEX_HOME` holding a copy of this Mac's login, real
turns, each turn's settings read from the rollout's `turn_context` (its keys as in
§10, nothing new for the changelog's "network approvals"):

- A thread started `never` / `danger-full-access` came back the same on a bare resume
  by a new app-server with no `-c` (on 0.162.1 the same resume came back `never` /
  `workspace-write`, as the bullet above says — that sentence holds only up to 0.162.1).
- The same thread resumed by an app-server with `-c approval_policy="never" -c
  sandbox_mode="workspace-write"` still ran `never` / `danger-full-access`: the `-c` was
  ignored. A thread started with no permission params (`on-request` /
  `workspace-write`) resumed with `-c approval_policy="never" -c
  sandbox_mode="danger-full-access"` stayed `on-request` / `workspace-write`, through
  the plain client and through the real TUI alike.
- **Not for a thread started with explicit `on-request` / `workspace-write` params.**
  Resumed by an app-server given `-c approval_policy="never" -c
  sandbox_mode="danger-full-access"`, it came back `on-request` / `dangerFullAccess`, and
  the next turn's `turn_context` said `on-request` / `danger-full-access`: the sandbox
  `-c` took, the approval one did not. The same on 0.170.0 and 0.171.0 (2026-11-20, a git
  repository, a Node client on `app-server --stdio`, one real `gpt-6-luna` turn per
  shape, one run per build); the other two shapes behaved as the bullets above say. The
  cause, and the first build that does it, were not probed. A session tab resumes with
  the permission saved for it (below), so its `-c` names what the thread already has;
  the butler follows the owner's current skip-permissions setting instead, so it starts
  a new thread once that setting differs from the permission saved for its thread.
- Explicit params on the request win: `thread/resume {threadId, approvalPolicy:
  "on-request", sandbox: "workspace-write"}` on the `never` / danger thread ran
  `on-request` / `workspace-write`, and the next bare resume restored *that* — a value
  set by params becomes what the thread remembers. The `thread/resume` result carries
  `approvalPolicy`, `sandbox` and `activePermissionProfile` matching the `turn_context`.
- **The same on 0.174.0, resumed twice** (2026-12-04, 0.173.0 and 0.174.0, a Node client
  on `app-server --stdio`, stand-in turns; each shape started, ran a turn, then was
  resumed and ran a turn twice by fresh app-servers, `turn_context` read after each):
  `never`/`danger-full-access` with a bare resume then `-c never/workspace-write` stayed
  `never`/`danger-full-access`; no params in a trusted folder with `-c
  never/danger-full-access` stayed `on-request`/`workspace-write`; explicit
  `on-request`/`workspace-write` with that `-c` came back `on-request`/`danger-full-access`;
  explicit `on-request`/`read-only` stayed read-only, bare and with `-c
  on-request/workspace-write`; no params in an untrusted folder stayed
  `on-request`/`read-only`; Koloft's `acceptEdits` and `bypass`, resumed with their own
  `-c`, kept what they started with. No shape lost read-only on 0.173.0, so the case
  openai/codex#64829 fixes was not found.
- **A model and thinking level on a resume behave unlike the permissions** (2026-10-23,
  codex-cli 0.163.0 and 0.164.0 alike; a real TUI `codex --remote ws://… -C <repo> -c
  tui.status_line=… -c check_for_update_on_startup=false resume <id>` in a Python pty
  against an `app-server --listen`, one `gpt-6-luna` turn per case, `turn_context` read
  after). A thread started `gpt-6-luna` / effort `high` came back `gpt-6-luna` / `high`
  on a bare resume. `-m gpt-6-sol -c model_reasoning_effort="low"` on that TUI line was
  taken with no error, ran `gpt-6-sol` / `low`, and the thread remembered it. `-c
  model=… -c model_reasoning_effort=…` on the app-server was ignored on a resume. Koloft
  passes `-m` and an effort on a scheduled job's start, and on the butler's start and
  resume when its row in Settings ▸ Plugins ▸ Butler names them; because the thread remembers
  them, the butler starts a new conversation when that row goes back to Codex's own.
- **On 0.164.0 a `-c` given at two levels of one command line keeps both** (2026-10-23:
  `codex -c model=… exec -c model_reasoning_effort="low" …` ran with both on 0.164.0;
  0.163.0 dropped the top-level `model`). Koloft writes every `-c` at one level.

Koloft is not caught by this: it resumes a thread with the permission it saved for that
session (`permission` in its own metadata, the one the thread was started with), so what
the thread restores is what the `-c` would have set; the conductor's choice is the same
on start and resume — as long as the thread's last turn ran under that choice. A
`bypass` thread whose last turn was a resume without Koloft's `-c` (on 0.161–0.162 a
bare resume always came back `workspace-write`, above) keeps `workspace-write` on
0.163.0 while Koloft's row says bypass, and the old path cannot lift it (inferred from
the three resume shapes measured on 0.163.0; that thread was not built, and on 0.170.0+,
where the sandbox `-c` takes for some threads, it was not rechecked). The `-c` pair on a
resume sets the sandbox on 0.161–0.162; on 0.163.0 it changed nothing in the shapes
measured then, but on 0.170.0 and 0.171.0 its sandbox half does take for a thread
started with explicit `on-request` / `workspace-write` params (the bullet above), so it
is not dead weight there. A resume that should *change* a thread's
permissions would have to go through the `thread/resume` params (the TUI sends that
request; Koloft's relay would have to add them) — not needed today.

**The trust table decides the sandbox of a thread started with no sandbox flag.**
2026-10-16, codex-cli 0.162.0, `codex app-server --stdio` driven by a Node script, a
throwaway `CODEX_HOME`, no model turn: `thread/start {cwd}` with no `sandbox` and no
`approvalPolicy` answered `sandbox: {type:"workspaceWrite", networkAccess:true,
writableRoots:[…]}` / `approvalPolicy: "on-request"` for a folder with a
`[projects."<realpath>"] trust_level = "trusted"` table, and `sandbox: {type:"readOnly",
networkAccess:false}` / `"on-request"` for a folder without one — with the same `-c
sandbox_workspace_write.*` on the app-server, and whichever folder the app-server itself
started in. `config/read {cwd}` answered `sandbox_mode: null` for both. What the TUI
over `--remote` sends after the owner answers its trust question in an untrusted folder
was measured on 0.178.0 and 0.179.0 (the 0.179.0 bullet at the end of this section).

**The trust table matches the folder's spelling, letter case too.** 2026-12-04, 0.173.0
and 0.174.0 (openai/codex#64777), the §14 pty and stand-in, a git repository on the Mac's
case-insensitive disk: a table for `…/work` with `-C …/WORK`, and a table for `…/WORK`
with `-C …/work`, each showed "Trust this folder?" and sent nothing on both builds.

**From 0.174.0 Ctrl+C on the trust question quits, and the question reports itself
through OSC 7501** (openai/codex#64629, #64384; 2026-12-04, Koloft's launch shape with no
`-a`/`-s`, an untrusted one-commit repo, 120×40, one run per build). The hint row reads
`enter continue · esc back · ⌃c quit` (0.173.0: `enter continue · esc back`). One Ctrl+C
ended the TUI process on 0.174.0; on 0.173.0 it opened the Agent Command Center and the
process stayed. While the question shows, 0.174.0 writes
`ESC]7501;state=blocked:app=codex:kind=permission:id=startup/trust ESC\` and, when it
closes, `state=clear:id=startup/trust` (no `app`); 0.173.0 writes neither. Enter still
trusts and writes the `[projects."<path>"]` table, then `state=idle:app=codex`.

- **0.175.0 still answers `approvalsReviewer: "user"` for every shape tried, because the
  auto-review default was taken back before the release.** The upstream note for
  openai/codex#65236 says: "default eligible OpenAI sessions to automatic approval
  review". On 2026-12-09, codex-cli 0.174.0 and 0.175.0 were each run with a copied
  ChatGPT login, then with an API-key `auth.json` and `openai_base_url` pointing at a
  stand-in (so the provider stayed `openai`), then with a custom stand-in provider. Each
  app-server was given Koloft's full server `-c` list, or no `-c`, or
  `default_permissions=":workspace"`, or `features.guardian_approval=true`.
  `thread/start` was sent with no settings, with `on-request` and `workspace-write`, with
  `never` and `danger-full-access`, with `on-request` and `read-only`, and (with
  `experimentalApi`) with `permissions: ":workspace"`, the shape upstream's own test
  uses. Every answer was `approvalsReviewer: "user"` on both builds;
  `configRequirements/read` answered `requirements: null`. One real `gpt-6-luna` turn per
  build (`on-request` and `workspace-write`, a `touch` outside the workspace) sent
  `item/commandExecution/requestApproval` to the client; the turn sent no Guardian
  notification, and the file was written once the client accepted. Why: the
  `rust-v0.175.0` tag also holds openai/codex#66480, "Default to manual approval review"
  (not in the release notes). It sends approvals to the user by default again, also for
  OpenAI sessions with workspace-write, and keeps auto review only for an explicit
  `approvals_reviewer` or managed requirements (read from `gh api
  …/commits?sha=rust-v0.175.0&path=codex-rs/core/src/config/mod.rs` and the PR). The
  schema text saying "Eligible OpenAI sessions default to `auto_review`" was left behind.
  What a tab would see if the reviewer were `auto_review` (0.175.0, provider `openai`
  through `openai_base_url` to a stand-in, an API-key `auth.json`, Koloft's server list
  plus `-c approvals_reviewer="auto_review"`, one run, with a run without that `-c` as
  the control): `thread/start` answered `auto_review`. The escalated `touch` sent no
  `item/commandExecution/requestApproval` to the client. Instead it sent
  `item/autoApprovalReview/started`, a `guardianWarning` ("Automatic approval review
  failed: guardian assessment was not valid JSON", the stand-in's fault), and
  `item/autoApprovalReview/completed`. The control run sent `requestApproval` as before.
  Koloft reads none of those three notifications. So if a later build or an owner's own
  `config.toml` turns auto review on, a Koloft tab would show no approval and no red dot
  for those commands. `-c approvals_reviewer="user"` on the app-server is taken on
  0.174.0 and 0.175.0 (`config/read` shows it, `thread/start` answers `user`); up to
  0.177.4 `app-server` did not run the new `-c` check, and from 0.178.0 it does (§18).
  The key is on the frozen list:
  `codex -c approvals_reviewer="user" login status` on 0.175.0 ran to "Not logged in",
  where `-c koloft_probe_key=1` on the same command stopped with the unknown-field error
  (2026-12-09, a throwaway `CODEX_HOME`). From 0.180.0 the default did move: the
  0.180.0 bullet at the end of this section.
- **A resume's permissions are the same on 0.178.0** (openai/codex#67507, #67508,
  #67511, #67512, #67519 are TUI changes; 2026-12-16, 0.177.4 and 0.178.0, a Node client
  on `app-server --stdio`, stand-in turns; each shape started, ran a turn, then was
  resumed and ran a turn by fresh app-servers, `turn_context` read after each; one run
  per cell): `never`/`danger-full-access` stayed so on a bare resume and with `-c
  never/workspace-write`; no params in a trusted folder with `-c never/danger-full-access`
  stayed `on-request`/`workspace-write`; explicit `on-request`/`workspace-write` with that
  `-c` came back `on-request`/`danger-full-access` on both; explicit
  `on-request`/`read-only` stayed read-only, bare and with `-c on-request/workspace-write`;
  Koloft's `acceptEdits` and `bypass`, resumed twice with their own `-c`, kept what they
  started with; no params in an untrusted folder stayed `on-request`/`read-only`. Whether
  the 0.178.0 TUI now puts permissions or workspace roots in its `thread/resume` was
  **not probed yet**. Under 0.178.0's `-c` check on `app-server` (§7's 0.178.0 entry)
  `approval_policy` and `sandbox_mode` are still taken.
- **From 0.179.0 a new TUI thread with no `-s` leaves the sandbox to the app-server**
  (openai/codex#68291, #68292). 2026-12-18, 0.178.0 and 0.179.0, Koloft's TUI argv in the
  §7 pty on Koloft's relay, a stand-in, one run per cell; `thread/start` params, its
  result and the first `turn/start` read off the relay:
  - `acceptEdits` (`-a on-request -s workspace-write`) and `bypass` (`-a never -s
    danger-full-access`): the TUI sends both values in `thread/start` and none in
    `turn/start` on both builds, and the thread gets them. `acceptEdits` (not `bypass`)
    gave the same with the TUI on a `CODEX_HOME` of its own, as a remote tab has it.
  - Koloft's default (no `-a`/`-s`) in a trusted folder: 0.178.0 sent `sandbox:
    "workspace-write"`, 0.179.0 sends neither key; both threads came back `on-request` /
    `workspaceWrite`.
  - Default in an untrusted folder: both builds asked "Trust this folder?" (the same
    rows); Enter wrote the `[projects."<path>"]` table on both. Then 0.178.0 still sent
    `sandbox: "read-only"` and its thread ran read-only; 0.179.0 sent no sandbox and its
    thread came back `workspaceWrite`.
  - Default with the TUI on a `CODEX_HOME` that does not trust the folder and the
    app-server on one that does (no question shown): 0.178.0 sent `read-only` and got a
    read-only thread; 0.179.0 sent nothing and got `workspaceWrite`, the app-server
    home's answer.
  - A remote tab, the same (2026-12-18, Docker SSH lab, Linux arm64, `@openai/codex`
    0.178.0 and 0.179.0 from npm at both ends; a Linux TUI standing in for the Mac's,
    `--remote` through a logging relay, its own `CODEX_HOME`, no `-a`/`-s`; `codex
    app-server --listen` with Koloft's server `-c` list minus
    `cli_auth_credentials_store`, in another `CODEX_HOME`; no model turn, one run per
    cell). The TUI reads the folder's trust with `config/read {cwd}` on the app-server,
    so it asks when the machine's home does not trust the folder (a git repository and
    a plain folder alike). Enter sends `config/batchWrite` of
    `projects."<path>".trust_level = "trusted"`, which lands in the machine home's
    `config.toml`; the TUI's
    own home gets no table. Then 0.178.0 sent `sandbox: "read-only"` and the thread came
    back `readOnly` / `on-request`; 0.179.0 sent no sandbox and it came back
    `workspaceWrite` (Koloft's `writable_roots`, `networkAccess: true`) / `on-request`.
    With `sandbox_mode = "danger-full-access"` in the TUI's home and no `-s`, 0.178.0 sent
    it and got `dangerFullAccess`; 0.179.0 sent nothing and got `workspaceWrite`, the
    machine home's answer. `approval_policy = "never"` there was not sent on either build
    (`on-request`). So Koloft passes the account's own values as `-s` / `-a` (the
    0.180.0 entry below). On both builds the app-server alone answered the same, and an
    explicit `sandbox: "workspace-write"` in an untrusted folder made it write that
    folder's trust table itself.
  - An escalated `touch` outside the workspace under `acceptEdits` (the home's
    `config.toml` setting `exclude_slash_tmp` and `exclude_tmpdir_env_var`, so the probe
    folder under `/private/tmp` was outside the sandbox) raised one
    `item/commandExecution/requestApproval` (`approvalId: null`) on both builds; `y`
    wrote the file, Esc answered `cancel`. A plain `touch` there (no escalation) failed
    "Operation not permitted" and asked nothing on either build.
- **From 0.180.0 an OpenAI session with workspace-write reviews its own approvals
  when no reviewer is set, and nobody is asked** (openai/codex#68884; issue #3221). 2026-12-23, 0.179.0
  and 0.180.0, the native binary of each darwin-arm64 npm package, Koloft's server `-c`
  list without its hooks and Playwright MCP keys, throwaway homes, one run per cell unless
  said:
  - `thread/start` with no reviewer set, a copied ChatGPT login or a made-up API key: no
    settings in a trusted folder, and `on-request` / `workspace-write`, answered
    `auto_review` on 0.180.0 and `user` on 0.179.0. `never` / `danger-full-access`,
    `read-only`, and no settings in an untrusted folder answered `user` on both. So did a
    custom provider and an `openai_base_url` that is not OpenAI's, so a stand-in never
    shows the new default.
  - The real TUI (a python pty, a relay on `ws://127.0.0.1`) sent `approvalsReviewer:
    null` on both builds and showed no notice; `/permissions` marked "Approve for me
    (current)". After Enter on "Trust this folder?" the thread was `auto_review` too.
  - A real `gpt-6-luna` turn with an escalated `touch` outside the workspace: 0.179.0 sent
    `item/commandExecution/requestApproval` and OSC 7501 said `blocked`. 0.180.0 sent
    `item/autoApprovalReview/started`, about 3 s later `guardianWarning` and
    `item/autoApprovalReview/completed` (`approved`), ran the command, and OSC 7501 went
    `working` → `done`. An escalated upload of an SSH key was `denied`: the command came
    back `declined`, nobody was asked, and the turn completed.
  - With `approvals_reviewer="auto_review"` set and a stand-in model, a denied file change
    and a denied MCP tool call went the same way, with no `item/fileChange/requestApproval`
    and no `mcpServer/elicitation/request`; with `user` both were asked.
  - `-c approvals_reviewer="user"` on the app-server alone gave `user` on a new TUI thread,
    after `/clear` and after `/new`, also with the TUI on a home of its own that said
    `auto_review`. 0.161.0 takes the key too (`config/read` shows it). It also beats an
    `approvals_reviewer` in `config.toml`, which `config/read` shows when no `-c` is given.
    Picking "Approve for me" in `/permissions` still won, and `/clear` kept it.
  - A thread remembers its reviewer. Made on 0.161.0 or 0.179.0 it resumed as `user` on
    0.180.0; made as `auto_review` it stayed so on a resume and a fork, with the
    app-server's `-c` saying `user`, and on 0.179.0. `approvalsReviewer: "user"` in
    `thread/resume` or `turn/start` changed it, and the next bare resume kept that. `-c
    approvals_reviewer=…` on the TUI's resume line ended it with "Permission overrides are
    not supported when resuming a remote task."
  - With a remote tab's two extra keys (`allow_login_shell=false`,
    `cli_auth_credentials_store="ephemeral"`) and no login, on this Mac, 0.180.0 answered
    the same. A real remote machine was not run.
- **A trusted project's `approvals_reviewer` beats the account's, on every build.**
  2026-12-23, 0.161.0, 0.173.0 and 0.180.0, npm packages on this Mac, `app-server --stdio`, a
  made-up API key, `thread/start` with `on-request` / `workspace-write`, one run per cell: a
  project saying `auto_review` gave `auto_review`, also when the home said `user`, and one
  saying `user` beat a home's `auto_review`; `config/read` names the `project` as its origin.
  `-c approvals_reviewer="user"` on the app-server beat both. In a folder not trusted yet
  `config/read` said `null`, and the thread still got the project's `auto_review`. In a Koloft
  tab over SSH (0.173.0 and 0.180.0, a stand-in model) a command then left the sandbox with
  nobody asked, as Koloft leaves its own `-c` out once `config/read` names a reviewer (issue
  #3962).
- **The account's `sandbox_mode` and `approval_policy` reach a remote thread only as `-s` /
  `-a`, and every plain string Codex reads back is one those flags take.** 2026-12-23,
  0.161.0 and 0.180.0, the native binary of each darwin-arm64 npm package on this Mac:
  - The flags take `on-request` and `never`, and `read-only`, `workspace-write` and
    `danger-full-access`; anything else, `untrusted` and `on-failure` too, exits 2.
    `config/read` gives `approval_policy = "on-failure"` back as `on-request`; `"untrusted"`
    stops the app-server ("no longer supported; remove this setting"); an unknown word is an
    error. `{ granular = { … } }` comes back as an object, which no flag takes. With such a
    table in the TUI's home and no `-a`, 0.161.0 sent the whole table and the thread got it;
    0.180.0 sent nothing and got the app-server home's `never`.
  - `config/read` with the user's home as `cwd` takes `~/.codex/config.toml` as a project's
    file when `CODEX_HOME` is another folder whose `config.toml` trusts the user's home: an
    account saying `read-only` read back `~/.codex`'s `danger-full-access` and `never` on both
    builds. With `cwd: "/"` it read back `read-only` and `null`.
  - `default_permissions = ":read-only"` reads back with `sandbox_mode: null`. In the TUI's
    home, with no flags, 0.161.0 got `readOnly` and 0.180.0 `workspaceWrite`; with `-s
    workspace-write` both got `workspaceWrite`.
  - The real TUI on one home, the app-server on another that trusts the folder, a git
    repository, a custom provider, one run per cell. The TUI's home said `sandbox_mode =
    "read-only"`. With no flags 0.161.0 sent `read-only` and got `readOnly`; 0.180.0 sent
    nothing and got `workspaceWrite`. With `-a on-request -s read-only` both got `readOnly` /
    `on-request`, also when the app-server's home said `danger-full-access` and `never`;
    the reviewer stayed `user` with `-c approvals_reviewer="user"` on the app-server.
  - In a folder the app-server's home did not trust, "Trust this folder?" showed with and
    without flags on both builds. After Enter 0.180.0 with no flags got `workspaceWrite`
    for that read-only home, and `readOnly` with `-s read-only`; `-a never` alone got
    `never` with the sandbox it would have had without it.
    One flag alone leaves the other value to the app-server's home on 0.180.0: `-s
    danger-full-access` against a home saying `read-only` and `never` got `dangerFullAccess`
    / `never`. Esc on the question ended 0.180.0's TUI; on 0.161.0 a message typed after two
    Escs stayed queued. Neither sent a `thread/start` or wrote a trust table, with `-s
    workspace-write` or `-s danger-full-access` too.
  - A trusted repository's own `.codex/config.toml` saying `read-only` and `never` gave the
    thread both on 0.180.0 with no flags, and `-s danger-full-access` beat it. On 0.161.0 the
    TUI home's `danger-full-access` beat it with no flags as well.
  - `/new` in that tab started its thread with the same flags. A thread started `read-only`
    and resumed with no flags and no `-c` came back `readOnly` on 0.180.0 and
    `workspaceWrite` on 0.161.0. `/new` after that resume got `workspaceWrite` on 0.180.0,
    the app-server home's answer, and `readOnly` on 0.161.0, whose TUI sends its own home's
    value. `-c sandbox_mode="read-only"` on the resume's app-server made both `readOnly`, but
    also turned a thread started with `-a on-request -s workspace-write` into `readOnly`.
- **`config/read` names the file that set `sandbox_mode` and `approval_policy`, and a trusted
  project's file beats the home's both ways.** 2026-12-23, 0.161.0 and 0.180.0, the native
  binary of each darwin-arm64 npm package on this Mac, throwaway homes, the same on both
  builds unless said:
  - `origins.<key>.name` is `{type: "project", dotCodexFolder}` or `{type: "user", file}`, also
    when both files hold the same value; a key nobody sets has no entry. An approval table has
    none under `approval_policy`, only under `approval_policy.granular.<name>`.
  - With `includeLayers: true`, `layers` runs from the strongest to the weakest: a project
    layer per folder from `cwd` up to the repository's root that has a `.codex`, then `user`,
    then `system`. Each has its raw `config`. A project layer the home does not trust is
    there too, with a `disabledReason` and no part in `config` or `origins`. `dotCodexFolder`
    keeps the path as asked, a symlink not resolved. With `CODEX_HOME` at
    `~/.koloft/codex-home` and `cwd` at the user's home, or in a folder of a repository rooted
    there, `~/.codex` is a project layer. A slash at the end of `cwd` is dropped in
    `dotCodexFolder`, and the `user` layer's `file` has symlinks of `CODEX_HOME` resolved.
  - Trust on the repository's root turns on every layer in it and in its git worktrees; trust
    on a worktree's root, every layer in that worktree; trust on a folder inside, only that
    folder's. A running server saw a trust table and a project file written after its start on
    the next `config/read`.
  - `thread/start` with no settings: a home saying `read-only` / `never` and a trusted project
    saying `danger-full-access` got `dangerFullAccess`; the same project not trusted, or
    marked `untrusted`, got `readOnly`. A home saying `default_permissions = ":read-only"` lost
    to that project too; `config/read` gives that key back in `config` and `origins`. A project's
    `default_permissions = ":danger-full-access"` beat a home's `sandbox_mode = "read-only"`.
  - The real TUI on one home, the app-server on another that trusts the folder, one run per
    cell. For a key with no flag, 0.180.0 sent nothing and the thread got the project's value,
    up and down. 0.161.0 sent the TUI home's own value and got that. With nothing in the TUI's
    home and no `-s`, 0.161.0 sent `read-only`, also when the project said
    `workspace-write`. With both flags both builds got the flags' values.
  - With `-s read-only` and no `-a`, a project's `{ granular = … }` table reached the thread on
    0.180.0; 0.161.0 sent `on-request` and got that. A project's `on-failure` came out as
    `on-request` on both. A project's `untrusted` stopped an app-server started in that folder.
- **What `thread/start` names after `/new` and `/clear`: 0.180.0 names no permission in a
  resumed tab, 0.161.0 always does.** 2026-12-23, 0.161.0 and 0.180.0, the native binary of
  each darwin-arm64 npm package on this Mac, the real TUI on a home saying `sandbox_mode =
  "read-only"`, the app-server on another that trusts the folder, a logging relay between
  them, a stand-in model, one run per cell:
  - A tab started with `-a` / `-s`: `/new` and `/clear` name both values on both builds, also
    after `/resume <id>` of another conversation in that tab.
  - A resumed tab (no flags): on 0.180.0 `approvalPolicy`, `sandbox` and `permissions` are all
    `null`, after `/new`, `/clear`, a second `/new` and `/new` during a turn, and the thread
    got `workspaceWrite` / `on-request`. 0.161.0 names `on-request` and its own home's
    `read-only`.
  - After a pick in `/permissions` (`thread/settings/update` with `permissions: ":read-only"`,
    `":workspace"` or `":danger-full-access"`), 0.180.0's next `/new` and `/clear` name
    `approvalPolicy`, `approvalsReviewer` and `permissions`, with `sandbox: null`; 0.161.0
    names `approvalPolicy` and `sandbox`. Back in an older conversation through `/resume <id>`,
    0.180.0's `/new` in a resumed tab names nothing again.
  - A `thread/start` with both `permissions` and `sandbox` is refused on 0.180.0:
    "`permissions` cannot be combined with `sandbox`".
  - With `approvalPolicy: "on-request"` and `sandbox: "read-only"` added by the relay, the new
    thread got them, `/fork` from it kept them, and the resumed thread answered its own
    values before and after (`dangerFullAccess` / `never` in one run).
  - The title thread is `ephemeral: true` with `permissions: ":read-only"` on 0.180.0, and with
    `sandbox: "read-only"` and no `approvalPolicy` on 0.161.0.
  - `/cd <folder>` in a `--remote` tab is refused on both builds ("Changing directories is not
    supported for remote workspaces or remote execution environments."). A resume in a folder
    whose trust table is gone from the app-server's home asks "Trust this folder?" on both,
    before any `thread/resume`; `/new` typed there reaches nothing. `/resume <id>` of a
    conversation in another folder is refused on 0.180.0 ("Cannot verify saved permissions when
    resuming in a different remote directory."); 0.161.0 opens it with the tab's own folder as
    `cwd`. So `/new` in a remote tab names the folder the tab was opened in.
- **A project's `default_permissions` counts per file, the nearest folder first.** 2026-12-23,
  0.161.0 and 0.180.0, the same build source, `app-server --stdio`, `thread/start` with no
  settings, one run per cell, the same on both: in a trusted project `:read-only`,
  `:workspace` and `:danger-full-access` gave `readOnly`, `workspaceWrite` and
  `dangerFullAccess`, also against a home saying `read-only`. In one file the key beat
  `sandbox_mode`. Between two folders the nearer file won, whichever of the two keys it held.
  An explicit `sandbox: "workspace-write"` beat a project's `:read-only`. Each layer of
  `config/read` holds the key in its `config`, an untrusted project's too.
- **The account's own files settle the sandbox file by file too, and `config/read` does not say
  which key won.** 2026-12-31, 0.161.0 and 0.180.0, the linux-arm64 npm packages in a
  container, a stand-in model, a trusted folder with no `.codex`, `thread/start` with no
  settings and one turn, one run per cell, the same on both. The thread's answer and the
  sandbox named to the model agreed each time:
  - Both keys in the home's `config.toml`: `danger-full-access` with `:read-only` gave
    `readOnly`, with `:workspace` `workspaceWrite`, `read-only` with `:danger-full-access`
    `dangerFullAccess`. With a profile of its own that extends `:read-only`, `readOnly`.
  - One key in the home's file and the other in `/etc/codex/config.toml`: the home's won in all
    four mixes tried, whichever of the two keys it held.
  - `config/read` gave both keys back in `config` in every one of these; only `layers` says
    which file each is from.
- **A trusted project's `approvals_reviewer` beats the home's, and only a `-c` beats it.**
  2026-12-23, 0.161.0, 0.173.0, 0.178.0 and 0.180.0, the native binary of each darwin-arm64
  npm package on this Mac, throwaway homes, a stand-in model that asks to run a `touch`
  outside the sandbox and, as the reviewer, says yes; one run per cell:
  - `approvals_reviewer = "auto_review"` in a trusted repository's `.codex/config.toml` gave
    the thread `auto_review`, also with `user` in the home: the file was written, nobody was
    asked. With `-c approvals_reviewer="user"` on the app-server the person was asked. An old
    `guardian_subagent` reads back as `auto_review`.
  - What the screen names in `thread/start`, on a home it shares with the app-server: 0.161.0
    always names what its own config says, so the project's `auto_review` beat the
    app-server's `-c`. 0.173.0 and 0.178.0 name nothing at first, and name it on a later
    `/new`. 0.180.0 names nothing. With the same `-c` on the screen of a new tab all four
    asked, after `/new` too; no `/permissions` pick was undone on 0.161.0 and 0.180.0.
  - A resume keeps the thread's own reviewer on all of them. `/new` after a resume asked on
    0.180.0; on 0.161.0, 0.173.0 and 0.178.0 the screen named the project's `auto_review`, and
    a resume line takes no `-c` for it. A screen on a home of its own, as a remote tab has,
    never sees the project's file.
- **What else a trusted project's `.codex` can widen.** The same day, 0.161.0 and 0.180.0,
  `app-server --stdio`, `thread/start` with `on-request` / `workspace-write` named and
  `-c approvals_reviewer="user"`, the same stand-in, the same on both builds unless said:
  - `.codex/rules/<name>.rules` with `prefix_rule(pattern=["touch"], decision="allow")`: the
    command ran outside the sandbox and nobody was asked, also in a `read-only` thread and
    with no `config.toml` beside it. Not in a folder that is not trusted.
  - `[sandbox_workspace_write]` `writable_roots`, and `exclude_slash_tmp` /
    `exclude_tmpdir_env_var = false` against a home that says `true`: the sandbox grew.
    A `-c` for `writable_roots` replaces the project's list.
  - `mcp_servers.<name>`: its command started with the thread, outside the sandbox, and
    nobody was asked. With `default_tools_approval_mode = "approve"` a tool marked destructive
    ran unasked, also when the server is the home's own and the project adds only that line;
    without it the person was asked.
  - No effect: a hook that is not trusted; `default_permissions` and a `[permissions.<name>]`
    of the project's own, when the sandbox is named; `features` such as
    `exec_permission_approvals` and `request_permissions_tool`. Without a named sandbox both
    permission keys count.
  - Read from the source of `rust-v0.180.0`, not run: `apps.<id>.approvals_reviewer` picks the
    reviewer of a connector's tools above the thread's; a role in `.codex/agents` cannot change
    the parent's reviewer, approval policy or sandbox; `model_providers`, `notify`, `profile`
    and `otel` in a project's file are ignored.
- **A conversation that holds a model as its approver goes back to the person with
  `thread/settings/update`, also while a turn runs; `thread/resume` does not do it then.**
  2026-12-23, 0.161.0 and 0.180.0, the native binary of each darwin-arm64 npm package on this
  Mac, a throwaway home, the stand-in model that asks to run a `touch` outside the sandbox,
  one run per cell, the same on both builds unless said:
  - `approvalsReviewer: "user"` in `thread/resume` was taken for a thread that was not loaded,
    or loaded and at rest with no connection on it. With a turn running, or a connection
    already on the thread, the answer still said `auto_review`, and so did the next bare
    resume.
  - `thread/settings/update {threadId, approvalsReviewer: "user"}` after a bare resume was
    taken in both cases. A turn already running kept its reviewer to its end: a command it
    asked for later was still approved by the model. The next turn asked the person.
  - Both ways the change is in the rollout at once (`thread_settings_applied`), with no turn
    needed, and the next bare resume kept it.
  - The real TUI, resumed over a relay that sent that update before passing on the resume's
    answer: `/permissions` marked "Ask for approval (current)", the next command was asked
    about. 0.161.0 names the thread's reviewer in its `turn/start`, and named `user`; 0.180.0
    names none. Picking "Approve for me" sent `thread/settings/update` with `auto_review`; the
    next bare resume had it with no turn between, the command ran unasked, `/fork` kept it,
    and `/new` started as `user` from the app-server's `-c`.
  - `thread/fork` naming no reviewer copies the thread's.
  - The same TUI run on 0.161.0, 0.173.0 and 0.180.0 in a trusted project whose file says
    `auto_review`: the update held there too, and the next command was asked about. After the
    next resume `/new` named that project's `auto_review` on 0.161.0 and 0.173.0, and nothing
    on 0.180.0.
  - One version reads what another wrote (2026-12-24, 0.161.0, 0.180.0 and
    0.181.0-alpha.18, each pair both ways, one run per cell, the app-server alone, its `-c`
    saying `user`): a thread made as `auto_review` resumed as `auto_review`; one that
    `thread/settings/update` had changed resumed with the new reviewer, `user` or
    `auto_review`, with or without a turn after the change.
- **`-c projects={"<folder>"={trust_level="untrusted"}}` holds a project's `.codex` back for one
  start.** 2026-12-24, all 28 released versions from 0.161.0 to 0.180.0, the native binary of
  each darwin-arm64 npm package on this Mac, `app-server`, throwaway homes, a stand-in model;
  one run per cell, the same on all 28 unless said:
  - Against a home that says `trusted`: the project's rules files, MCP servers, writable
    folders, `approval_policy`, `sandbox_mode`, model and `AGENTS.md` were all off; its skills
    stayed. No file of the home was written. The next start without the value had them all.
  - The folder must be named by its real path, and each folder above it too: one trusted folder
    above brings the ones below back. The dotted key (`-c projects."<folder>".trust_level=`)
    does the same on the command line. In the `config` of one `thread/start`, `thread/resume` or
    `thread/fork` only the nested object does; the dotted key there changes nothing.
  - A home folder that is trusted, also one that is a git repository itself, brings a held project
    below it back on neither 0.161.0 nor 0.180.0 (same day, one run each). Nor does a trusted
    main repository bring back a held git worktree that lives elsewhere.
  - A held project shows in `config/read` with its settings and a `disabledReason`. One the
    person marked untrusted in their own file says "is marked as untrusted"; one never answered
    for says something else.
  - In a folder held this way, a thread that names no limits gets `untrusted` as its approval
    policy, as any folder set to untrusted does: every command that is not known to be safe asks.
  - `mcp_servers` in a request come merged with the project's. A `-c mcp_servers.<name>.<key>`
    for a server only the project starts fails a held `thread/start` (no `command`); naming that
    server with a `command` and `enabled = false` in the request lets it start.
  - The TUI over `--remote` asks no trust question in a folder held this way that nobody answered
    for, sends `thread/start` and leaves `config.toml` without a table; the same start without
    the value asks (0.180.0, 2026-12-26, the value on both the app-server and the TUI, one run each).
  - A held `thread/resume` keeps the model and the `AGENTS.md` text already in the conversation,
    and its writable folders, unless the request names `runtimeWorkspaceRoots`. It keeps
    `never` and `danger-full-access`, too: `thread/settings/update` takes them back. 0.161.0,
    0.162.0 and 0.162.1 answer such a resume with `workspaceWrite` in place of
    `dangerFullAccess`.
  - A `config.toml` of the project that cannot be parsed fails `config/read` and an ordinary
    `thread/start`; a held one starts.
  - The app-server's `fs/readDirectory` and `fs/readFile` read the project's rules files on every
    version, with "os error 2" in the message for a folder that is not there.
- **What the real screen names when it opens a conversation in such a tab.** The same day, a real
  Koloft tab, throwaway home, the same stand-in. 0.180.0 names the approval policy and sandbox in
  its first `thread/start` only when they are given on its command line, nothing on `/new`, and
  the model and `runtimeWorkspaceRoots` in `thread/fork`. 0.161.0 names model, approval policy
  and sandbox each time, as its own config says: after a pull its `/new` named the project's
  model, `never` and `danger-full-access`. 0.180.0 opens a second conversation of its own for
  the title (`:read-only`, `never`).
- **The same over SSH.** The same day, the Docker lab, a 0.180.0 screen on this Mac and an
  app-server 0.161.0, 0.178.0 or 0.180.0 on the Linux machine: the value held on each, before
  and after a yes and a no, with `/new`, `/fork` and a restart.

- **A role file cannot bring a program.** 2026-12-24, 0.161.0 and 0.180.0 with
  `features.multi_agent_v2=true`, the stand-in model calling `spawn_agent`: a trusted project's
  `.codex/agents/helper.toml` with an `mcp_servers` entry, `approval_policy = "never"` and
  `sandbox_mode = "danger-full-access"` gave the child its instructions, and the MCP program never
  started. The source of both (`core/src/agent/role.rs`) takes only the instructions, the model and
  its settings from the file, and features and skills it turns off.
- **What `/new` names after a pick, and what beats the server's own `-c`** (2026-12-28,
  0.161.0 and 0.180.0, the linux-arm64 npm packages in a container with no network, a made-up
  model provider, one run per cell).
  - The TUI over `--remote`, in a resumed session. 0.180.0: with nothing picked, `/new` sends
    `thread/start` with `approvalPolicy`, `approvalsReviewer`, `sandbox` and `permissions`
    all null. Full Access picked in `/permissions` sends `thread/settings/update` with
    `approvalPolicy:"never"`, `sandboxPolicy:null`, `permissions:":danger-full-access"`, and
    each later `/new` names the same `approvalPolicy` and `permissions`, with `sandbox:null`.
    0.161.0: with nothing picked `/new` already names `on-request` and `sandbox:"read-only"`,
    though the resumed session ran in `workspace-write`; "Approve for me" picked sends the
    same kind of update (`permissions:":workspace"`), and each later `/new` names it as
    `sandbox:"workspace-write"` with `permissions:null`. Neither sent a
    `thread/settings/update` without a pick, at the start, on the resume or for a turn.
  - `app-server -c approval_policy="never" -c sandbox_mode="danger-full-access"`, both
    versions the same: a `thread/start` that names nothing answers `never` /
    `dangerFullAccess`, also when the account's `config.toml` has a `default_permissions` of
    its own. One that names `on-request` or `untrusted` or a `granular` table with
    `sandbox:"read-only"` or `"workspace-write"`, or `permissions` with a built-in profile or
    the account's own one, gets what it names. The other way round, `never` and
    `danger-full-access` named on a server started without them win over the account's own
    profile.
  - `default_permissions` in one file and `sandbox_mode` in the other, the account's and a
    trusted project's: the project's word won in all four mixes tried (each way round, the
    project stricter or wider), both versions.
  - A thread made with explicit `on-request` / `read-only` on that `never` /
    `danger-full-access` server, one turn, then resumed: unchanged on both versions while the
    same server runs, also after `thread/unsubscribe`. Resumed by a new server with the same
    `-c` it stayed read-only on 0.180.0 and came back `dangerFullAccess` on 0.161.0. One made
    with `on-request` / `workspace-write` came back `dangerFullAccess` on both. Naming the two
    in `thread/resume` kept each as it was made, on both. A thread whose limits were last set by
    `permissions` (in `thread/start`, or a `thread/settings/update` as a `/permissions` pick
    sends) came back as set with nothing named, on both. A `thread/fork` of each goes the same
    way: as wide as the resume when it names nothing, as made when it names the two.

## 12. Files a turn touched, and a command that opens a file

**Checked on 2026-09-24 with standalone Codex CLI 0.153.4 (`codex-cli 0.153.4`), one real
model turn.** A Node script ran `codex app-server` on stdio and sent `initialize`,
`initialized`, `thread/start` (`approvalPolicy: "never"`, `sandbox: "workspace-write"`) and
one `turn/start`, in a temporary Git repository. `CODEX_HOME` was a temporary folder with
`features.apps=false`, `features.plugins=false`, a trust table for the repository and a
copy of this Mac's own login file, deleted after the run. The prompt asked for one patch
(two edits and one new file), then `cat notes.txt`, then `open ./missing-report.html` (a
file that did not exist, so no app opened), then `echo hello > shellwrite.txt`. Every
server frame was saved and read.

- A patch arrived as one `fileChange` item: `item/started` with `status: "inProgress"`,
  then `item/completed` with `status: "completed"`, both carrying the full `changes`
  list. Each change had an **absolute** `path`, a `kind` (`{type: "add"}` or
  `{type: "update", move_path: null}`) and a `diff`. For an update the diff was a unified
  hunk (`@@ -1 +1 @@`, `-old`, `+new`, no `---`/`+++` file lines); for an added file it
  was the file's text with no `+` signs.
- A shell command arrived as a `commandExecution` item whose `command` was wrapped in the
  user's shell: `/bin/zsh -lc 'cat notes.txt'`. Its `commandActions` list held the
  command without the wrapper. `cat notes.txt` came as `{type: "read", path: <absolute>}`;
  `cat notes.txt sub/deep.txt`, `open ./missing-report.html` and `echo hello >
  shellwrite.txt` each came as `{type: "unknown", command: …}`. So a file written through
  the shell shows up nowhere as a file.
- `open ./missing-report.html` really ran: the item completed with `status: "failed"`,
  `exitCode: 1` and the system `open` tool's "file … does not exist" message. Nothing on
  the wire lets a client stop it, so a real file would also open in its own app.
- `item/completed` for a command that ran fine had `status: "completed"`.

Not seen on the wire, read from the generated schema only: the `delete` kind, a
non-null `move_path`, and the `failed` / `declined` patch statuses. How they arrive is
**inferred, not checked**. `open <url>`, and `open` under `read-only` or with
`on-request` approval, were not tried (a URL would have opened a browser on this Mac):
that they reach the wire the same way is **inferred, not checked**.

**`thread/resume` hands back the old turns in its reply, not as frames.** Checked
2026-09-29 with codex-cli 0.153.4: one real turn (`thread/start` with
`sandbox: "workspace-write"`, `approvalPolicy: "never"`) wrote a file with a patch; a
second `codex app-server` then answered `thread/resume` with `thread.turns` holding that
turn (`status: "completed"`, items `userMessage, agentMessage, fileChange, agentMessage`),
its `fileChange` item the same shape as the live `item/completed` one. No
`item/completed` frame came in the 3 s after the reply. The reply also carried
`initialTurnsPage: null` and `turnsBackwardsCursor` / `itemsBackwardsCursor`; a long
session's reply holds every turn (§1). Koloft takes `open` only from live frames, and
seeds the file list from the reply's turns on every bind, without counting them as
live writes.

The same day, without a model, `codex sandbox -c 'sandbox_mode="workspace-write"'
/usr/bin/open nosuchscheme98765://x` (a scheme no app claims, so nothing could open)
failed with Launch Services error `-10661` (`kLSExecutableIncorrectFormat`), while the same
line outside the sandbox failed with `-10814` (`kLSApplicationNotFoundErr`).

**Inside the sandbox, `open` of a file that exists fails too, so nothing opens on the
Mac.** Checked 2026-09-25 with codex-cli 0.153.4 on macOS 27.0, three ways: `codex
sandbox -c 'sandbox_mode="workspace-write"' /usr/bin/open report.txt` (a plain text file
in the folder), the same under `read-only`, and one real model turn (`thread/start` with
`sandbox: "workspace-write"`, `approvalPolicy: "never"`) whose `open ./report.txt`
`commandExecution` item completed with `status: "failed"`, `exitCode: 1` and the same
`-10661` message in `aggregatedOutput`. No app opened. So under `read-only` and
`workspace-write` the system `open` never shows anything, and Koloft's own open (from the
frame or from the shim below) is the only one the person sees. Under
`danger-full-access` there is no sandbox and `open` behaves as it does in any shell:
**inferred, not checked** (running it would have opened an app on this Mac).

**Which `open` the model's shell picks.** The item's `command` is `/bin/zsh -lc '…'`,
a login shell, so the `path_helper` PATH order and the `ZDOTDIR` wrapper in `PLATFORM§2`
apply to it. Checked 2026-09-25 in a real turn: a shim folder put first in the
app-server's `PATH` lost to `/usr/bin/open`, and with the wrapper's `ZDOTDIR` in the
app-server environment the turn found the shim, with the user's own `PATH` additions
kept. The app-server hands `PATH` and `ZDOTDIR` from its own environment to the turn's
shell unchanged (both showed up in `echo "$PATH"` and in the shim's log). The shim ran
(`status: "completed"`, `exitCode: 0`) and could write under the turn's folder and under
`/tmp` but not under `~/Library/Application Support` (`Operation not permitted`). Under
`read-only` the shim could write nowhere, in the folder or `/tmp`.

**The model's shell is the account's login shell, and bash needs `BASH_ENV`.** Checked
2026-11-15 with codex-cli 0.166.0: `codex exec --json --ephemeral --ignore-user-config`
with a throwaway `CODEX_HOME` (a copy of this Mac's login, deleted after), a throwaway
`HOME`, a stand-in `open` (prints `koloft-open:sent`) in a folder that a Koloft-style
`ZDOTDIR` wrapper puts first, and `-s workspace-write`, where the system `open` fails with
`-10661` and so shows which `open` ran without opening anything:

| setup | `command -v open` | `open ./report.txt` |
| --- | --- | --- |
| zsh, no `ZDOTDIR` of the user's own | the stand-in | `koloft-open:sent` |
| zsh, `~/.zshenv` says `ZDOTDIR="$HOME/.zsh"` (not exported) | `/usr/bin/open` | system `open` ran (`-10661`) |
| the same, with a wrapper that sets `ZDOTDIR` back after each user file (PLATFORM§2) | the stand-in | `koloft-open:sent`, and `~/.zsh/.zprofile` saw `ZDOTDIR=~/.zsh`, `~/.zsh/.zshrc` ran |
| the same under `-s danger-full-access`, `command -v open` only | the stand-in | not run |
| zsh, `~/.zshenv` says `ZDOTDIR="${ZDOTDIR:-$HOME/.zsh}"`, the wrapper before this change | the stand-in | `koloft-open:sent`, but `~/.zsh/.zprofile` and `~/.zsh/.zshrc` never ran |
| the same with the shipped wrapper (`ZDOTDIR` unset while `~/.zshenv` runs), and a `~/.zsh/.zshrc` and `~/.zsh/.zlogin` that put `/usr/bin:/bin` in front of `PATH` | the stand-in | `koloft-open:sent`, `~/.zsh/.zprofile` saw `ZDOTDIR=~/.zsh`, `~/.zsh/.zshrc` ran |
| model asked for `shell: "/bin/bash"`, `--disable shell_snapshot` | `/usr/bin/open` | system `open` ran |
| the same with `BASH_ENV` naming a file that prepends the folder | the stand-in | `koloft-open:sent`, and `~/.bash_profile` ran |

`SHELL=/bin/bash` in the environment changed nothing: the command was still `/bin/zsh
-lc`. Codex's source at the `rust-v0.166.0` tag (`shell-command/src/shell_detect.rs`)
picks the shell from the passwd entry (`getpwuid_r`), never `$SHELL`; `fish` (or any
name it does not know) maps to no shell type and macOS then falls back to `/bin/zsh`, so
a fish user gets `zsh -lc` and the `ZDOTDIR` wrapper (fish is not installed on this Mac,
so this is read from the source, **not run**). On Linux the fallback is bash: run
2026-11-15 in Docker (`node:22-bookworm-slim` with fish, tcsh and zsh installed, the
`linux-arm64` build of 0.166.0, no login), users whose passwd shell is `/usr/bin/fish`
or `/usr/bin/tcsh` each had their `~/.bash_profile` run when `codex exec` started, and
no `~/.zshenv`, `~/.zprofile`, fish `config.fish` or tcsh `~/.login`. With the shell
snapshot on (the default, feature `shell_snapshot`), a command is run as `<session shell> -c '. <snapshot>; exec
<shell> -c <script>'` (`core/src/tools/runtimes/mod.rs`); the snapshot is captured in
`<session shell> -lc`, so a model-picked bash under a zsh session got zsh's snapshot,
with the shim already first. The bash capture script sources `~/.bashrc` only when
`BASH_ENV` is unset (`shell-command/src/startup.rs`).

A real bash login user, the same day, in Docker (`node:22-bookworm-slim` plus
`ca-certificates`, the `linux-arm64` build of 0.166.0, a user whose passwd shell is
`/bin/bash`, a copy of this Mac's login, `-s danger-full-access`, a stand-in system `open`
at `/usr/bin/open`, the shim folder only in `BASH_ENV`'s file):

| `BASH_ENV` | `open ./report.txt` | a variable `~/.bashrc` exports | `BASH_ENV` in a `#!/bin/bash` script the command ran |
| --- | --- | --- | --- |
| unset | system `open` ran | set | empty |
| a file that only prepends the folder | `koloft-open:sent` | **unset** | not run |
| a file that also sources `~/.bashrc` in a login shell, then prepends | `koloft-open:sent` | set | not run |
| a file that prepends the folder, then runs `unset BASH_ENV` | `koloft-open:sent` | set | empty |

Every command was `/bin/bash -lc '…'`. Koloft ships the third file: it loads
`~/.bashrc` itself in a login shell (the shell Codex captures its snapshot in, which
then skips `~/.bashrc` because `BASH_ENV` is set) and only after that puts the folder
first, so a `~/.bashrc` that rebuilds `PATH` cannot push the shim back. The fourth file
was not shipped: `unset BASH_ENV` lets a `~/.bashrc` that rebuilds `PATH` win, and a
bash script that starts codex (an asdf-style launcher) would use the file up before the
app-server starts. Koloft sets `BASH_ENV` only when the account's login shell
(`os.userInfo().shell`, the passwd entry Codex reads too) is bash, so a zsh user's bash
scripts, MCP servers and hooks see no change. When the login environment holds a
`BASH_ENV` of its own, Koloft's file reads that one in place of `~/.bashrc`, then puts the
folder first (the runs below). With the shell snapshot off, a bash user's `bash -lc` now loads
`~/.bashrc` once more than without Koloft. Koloft hands Codex the environment its login
shell exports (`readLoginShell`), which holds a `ZDOTDIR` that `~/.zshenv` exports; the
wrapper starts from Koloft's own process `ZDOTDIR` instead (unset when Koloft starts from
the Dock), so `~/.zshenv` itself still runs, as in the user's own terminal. Not run: a
macOS account whose login shell is bash (the passwd shell of
this Mac's account was not changed); that it behaves as the two runs above put together:
**inferred, not checked**. Its shell half with the snapshot on was run on this Mac with
`/bin/bash` 3.2.57 and the real `/etc/profile`, a throwaway `HOME` and Koloft's
`BASH_ENV` file, in the shape the source describes (Codex itself not running): a capture
in `bash -lc` ran `~/.bash_profile` and `~/.bashrc` once each, and `bash -c '. <snapshot>;
exec bash -c "command -v open"'` found the shim, kept a variable `~/.bashrc` exported, and
ran neither file again. A login shell of `/bin/sh` maps to `sh -lc`, which reads
neither `ZDOTDIR` nor `BASH_ENV`: not handled.

A bash login user who exports a `BASH_ENV` of their own, run 2026-12-22 with codex-cli
0.177.3 (the `linux-arm64` build in Docker, `node:22-bookworm-slim`, a user whose passwd
shell is `/bin/bash`, `codex exec -s danger-full-access`, a fake Responses server, a
stand-in system `open` at `/usr/bin/open`). Their file sets a variable and puts
`/usr/bin:/bin` in front of `PATH`:

| `BASH_ENV` Codex is started with | `open ./report.md` | the variable their file sets | a variable `~/.bashrc` exports |
| --- | --- | --- | --- |
| their own file | system `open` ran | set | unset |
| Koloft's file, which reads theirs first | `koloft-open:sent` | set | unset |
| the same, and their file also runs `unset BASH_ENV` | `koloft-open:sent` | set | set |
| Koloft's file, theirs does not exist | `koloft-open:sent` | unset | unset |

So Koloft handles an `open` three ways. Under `workspace-write` and `danger-full-access`
its own shim (put first through `ZDOTDIR` for zsh and `BASH_ENV` for bash) writes the
request into `/tmp`, never runs the system `open`, and prints `koloft-open:sent`, and
Koloft then skips that item's frame (under `danger-full-access` only `command -v open`
was run on the Mac, and found the shim). Under `read-only` the shim can write nowhere, prints
`koloft-open:blocked`, and Koloft opens the file from the `item/completed` frame. A shell
that reaches neither (`sh`) never runs the shim, so its item has neither line and Koloft
opens from the frame too.

**Where a command may write, by sandbox.** Checked 2026-10-08 with codex-cli 0.159.3, one
real model turn each through `codex exec --ephemeral --ignore-user-config -C <folder>
-s <mode>`, running a script that wrote into a `/tmp/koloft-cx-open-*` folder, into
a folder outside `/tmp` that was not `-C`, and into the `-C` folder:

| `-s` | `/tmp` folder | other folder | `-C` folder |
| --- | --- | --- | --- |
| `read-only` | refused | refused | refused |
| `workspace-write` | written | refused | written |

A refused write failed with `Operation not permitted`. On 0.159.3, `codex sandbox -C
<dir>` stops with "the following required arguments were not provided:
--permission-profile <NAME>", and `-P read-only` with "default_permissions requires a
`[permissions]` table", so the no-model route used on 2026-09-25 no longer takes a
folder.

**`workspace-write` has no network; reading files outside it works.** Checked 2026-10-09
with codex-cli 0.159.3, one real turn through `codex exec -s workspace-write
--skip-git-repo-check -C <scratch folder>` (approval `never`), this Mac's own config:
`gh pr view 389 --repo superkoh/koloft --json state,mergedAt` exited 1 with "error
connecting to api.github.com", and `git -C <a repo outside the folder> log -1 --oneline`
printed the commit. Through the app-server (`thread/start` with the same sandbox), as a
conductor runs: **inferred, not checked**.

Browser control (an agent driving a Workbench web tab through Koloft's CDP (Chrome DevTools
Protocol) relay) goes through an MCP server, never a sandboxed command: see section 26.

**`sudo` cannot start inside `workspace-write`.** `codex exec --skip-git-repo-check -s
workspace-write` (0.162.0, 2026-10-15, this Mac's login, a scratch folder) running
`/usr/bin/sudo -n -k true` got `zsh:1: operation not permitted: /usr/bin/sudo`, exit 127:
the sandbox refuses to exec the setuid binary at all, before any password question. That
Codex's own default (`read-only`) refuses it too, and that a command Codex runs outside
the sandbox after an approval reaches sudo: **inferred, not checked**.

**Under `danger-full-access` a command has no terminal, unless the model asks for one.**
2026-11-05, codex-cli 0.166.0, a Node client on `codex app-server --stdio` started the
way Koloft starts it (`detached: true`, pipes), a throwaway `CODEX_HOME` with a made-up
API key, a stand-in Responses server answering one `exec_command`, `approval_policy =
"never"`, `sandbox_mode = "danger-full-access"`, Koloft's sudo wrapper first on `PATH`
through `ZDOTDIR`: with `{cmd}` the command's `(exec </dev/tty)` failed, `ps` showed tty
`??` (stat `Ss`), and the wrapper's `sudo -A` ran the askpass, which called `koloft
secret sudo Password: /usr/bin/sudo -A -k true`. With `{cmd, tty: true}` the command got
a pty of its own (`ttys111`, `Ss+`), `/dev/tty` opened, and the real sudo printed
`Password:` into that pty, where only the model reads it; the turn ended "Process
running". The same two runs on Linux (the arm64 musl build in a Debian bookworm container,
sudo 1.9.13p3, a user with a password), the app-server started as a remote tab's is
(`setsid nohup codex app-server --listen …` from a script run under a pty, which then
exited) and reached over WebSocket: no tty (`?`, `Ss`) and `koloft secret sudo [sudo]
password for kuser: …`; with `tty: true`, `pts/0` and sudo's prompt in it. So a Codex
tab's sudo wrapper must not take an open `/dev/tty` for the owner's terminal. Whether a
real model picks `tty: true` for sudo: not probed.

**A thread's own folder outside the workspace is `$CODEX_HOME/generated_images/<thread
id>/`, and only images go there.** 2026-10-31, codex-cli 0.166.0, a Node client on `codex
app-server --stdio` in a throwaway `CODEX_HOME` holding a copy of this Mac's login
(deleted afterwards), an empty work folder, `approval_policy = "never"`, one real turn
asking for one image: `thread/start` answered `path`
`$CODEX_HOME/sessions/2026/10/31/rollout-<time>-<thread id>.jsonl`; the turn's
`item/completed` held an `imageGeneration` item `{status: "completed", result: <base64
PNG>, savedPath: "$CODEX_HOME/generated_images/<thread id>/<item id>.png", …}`, the file
was there, and the work folder stayed empty. The rest of `CODEX_HOME` held no other
per-thread folder: `shell_snapshots/<thread id>.<n>.sh`, `thread-writer-locks/<thread
id>.lock` and SQLite files are Codex's own. A `codex exec` run of 0.162.0 (2026-10-28) had
the same folder and told the model "Generated images are saved to <that folder>"; the
0.166.0 binary's image skill says to copy an image into the workspace when the project
needs it and leaves it at `$CODEX_HOME/generated_images/...` otherwise. The binary names
no scratch or plan folder; a Plan-mode plan is a `plan` item, not a file (section 19).
The same probe run again with `$CODEX_HOME/generated_images` a symlink to a folder
elsewhere: the image landed in `<that folder>/<thread id>/` and the link stayed a link,
so the folder can be shared between account homes like `sessions/` (section 15). A
second, fresh app-server's `thread/resume` of that thread answered the same non-null
`path` under `$CODEX_HOME/sessions/`.

### A web search, and items with no status

**Measured 2026-11-21, codex-cli 0.169.0 (`/opt/homebrew/bin/codex`), `codex app-server`
driven by a Node script in a throwaway `HOME` and `CODEX_HOME` whose `config.toml` set
`web_search = "live"` and pointed `model_provider` at a fake Responses server on localhost
(`wire_api = "responses"`, a made-up `env_key`, no login); 1 run per case.** The request's
tool list held a hosted `{type: "web_search"}` tool. The fake model answered with a
`web_search_call` output item (`action: {type: "search", query}`), and in a second run
with `action: {type: "open_page", url}`.

- The app-server turned each into a `webSearch` item. `item/started` came with
  `query: ""` and `action: {type: "other"}`; `item/completed` with the real values:
  `query: "<the query>"`, `action: {type: "search", query: "<the query>", queries: null}`,
  `results: null`. For the page: `query` and `action.url` both the URL,
  `action: {type: "openPage", url}`. The 0.169.0 schema's `WebSearchAction` also has
  `findInPage {url, pattern}` and `other`.
- A `webSearch` item has no `status` field at all (the schema has none), and neither does
  `subAgentActivity` (section 4); only `item/completed` says it is done.

## 13. Token counts and the price table

**Token counts checked on 2026-09-24 with standalone Codex CLI 0.153.4**, reading the
`thread/tokenUsage/updated` frames saved from section 12's real model turn (model
`gpt-6-astra`, `modelContextWindow: 258400`).

- Each frame carries `total` and `last`, each with `inputTokens`, `cachedInputTokens`,
  `cacheWriteInputTokens` (0 in every frame), `outputTokens`, `reasoningOutputTokens` and
  `totalTokens`.
- In every frame `totalTokens = inputTokens + outputTokens` (for example 13535 = 13480 +
  55), with `cachedInputTokens` (11136) left out of the sum. So the cached tokens are a
  **part of** `inputTokens`, not extra to it. Koloft prices `inputTokens −
  cachedInputTokens` at the input price and the cached part at the cached price.
- `reasoningOutputTokens` is a part of `outputTokens`, the way OpenAI's API counts it
  (2026-10-23, codex-cli 0.163.0 and 0.164.0, one `gpt-6-luna` turn at effort `high`
  through the app-server: 50 of 57 and 44 of 51 output tokens, `totalTokens` =
  `inputTokens` + `outputTokens` in each frame; the rollout files agree, below). Koloft
  does not add it on top. The frame's fields (`totalTokens`, `inputTokens`,
  `cachedInputTokens`, `cacheWriteInputTokens`, `outputTokens`, `reasoningOutputTokens`
  under `total` and `last`, and `modelContextWindow`) are the same on 0.164.0.

**Token counts in the rollout files, checked on 2026-10-16 with `codex-cli 0.162.0`.** A
live probe in a throwaway `CODEX_HOME` (real tiny turns, deleted after), and a read of
the 46 rollout files on this Mac, written by 0.149.0-alpha through 0.162.0, printing
field names and numbers only.

- **Live frames.** `thread/tokenUsage/updated` is `{method, params, emittedAtMs}`, with
  `params` = `threadId, turnId, tokenUsage{total, last, modelContextWindow}`. `total`
  carries the turns from before a resume (13147 before; after a fresh app-server's
  `thread/resume` and one turn of 13800, `total` = 26947). Right after `thread/resume`,
  before any new turn, the new app-server sends the old last turn's frame again — same
  `turnId`, same `total`. `emittedAtMs` is the send time, not the turn's. No frame and no
  `Turn` carries a model; a thread can change model mid-way (`turn/start` with `model`;
  `thread/settings/updated` says so; `thread/read` shows only the current one).
- **Where.** `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<time>-<thread id>.jsonl`, archived
  ones under `archived_sessions/`.
- **`token_usage_record`**, one line per request to the model: `timestamp` (ISO),
  `ordinal`, `payload{thread_id, turn_id, session_id, root_turn_id, response_id, usage,
  turn_token_usage, thread_token_usage}`. Each usage block has `input_tokens,
  cached_input_tokens, cache_write_input_tokens, output_tokens, reasoning_output_tokens,
  total_tokens`. `turn_token_usage` and `thread_token_usage` are running sums that repeat;
  only `usage` is one request's own.
- **`turn_context`**, one line per turn: `payload{turn_id, root_turn_id, model, effort,
  approval_policy, sandbox_policy, …}` — the only place a turn's model is written.
- **`session_meta`**: `payload{id, cwd, timestamp, source, thread_source, cli_version,
  creator_account_id, …}`; `source` is `"vscode"`, `"exec"`, or `{subagent: {thread_spawn:
  {parent_thread_id, depth, …}}}`. A child agent's rollout holds two: its own first, then
  a copy of its parent's (all 11 files with two here; the second's `id` is the first's
  `forked_from_id` and `parent_thread_id`). Every `token_usage_record` in a file carries
  the first one's `id` as `thread_id`.
- **Rules that held on every file** (46 files, 273 turns, 4467 records): a `turn_id`'s
  `turn_context` is written before that turn's first record; `response_id` never
  repeats, within a file or across files, and is never null; the sum of a turn's
  `usage.total_tokens` equals its last `turn_token_usage.total_tokens`.
- **0.165.0 adds a `response_item` of `type: "configuration_update"`**, `{type,
  reasoning: {effort}}` with `metadata.harness_authored_configuration`, written in the
  middle of the first turn; every other record type and its keys are the same as
  0.164.0's (2026-10-28, three app-server turns per build in a throwaway `CODEX_HOME`).
  Koloft's usage scan reads only `session_meta`, `turn_context` and
  `token_usage_record`, so it passes over it. 0.165.0 also writes
  `thread_settings_applied` on a resume only at the next turn, where 0.164.0 wrote it
  at the resume itself.
- **0.174.0 adds `model` to `token_usage_record`** (openai/codex#64804; 2026-12-04, one
  real `gpt-6-luna` turn and three stand-in requests per build): the keys are 0.173.0's
  plus `model`, which named the same model as the turn's `turn_context` in every record.
  The other record types, their keys and counts are the same; there is still one record
  per model request with the same six `usage` fields, so the default exclusion of
  per-item usage attribution (#63219) drops none of them.
- **`reasoning_output_tokens` is inside `output_tokens`**: in all 3753 records where it
  was above 0, `total_tokens = input_tokens + output_tokens` and reasoning ≤ output.
- **Size.** 46 files, 89 MB, read in 0.6 s.
- **A fork's rollout holds only its own requests** (2026-10-24, codex-cli 0.162.0, a
  real `codex exec` turn, then `codex fork <id> "<prompt>"` in a pty, throwaway
  `CODEX_HOME`): the new file's `session_meta` carries `forked_from_id` = the parent,
  and its one `token_usage_record` is its own request (new `response_id`, input 16074);
  none of the parent's records is copied. The TUI's exit line ("Token usage:
  total=… input=6,034 (+ 24,320 cached)") sums parent and fork, so it is not the
  fork's own spend.

**Price table.** Read on 2026-09-24 from OpenAI's pricing page
(`developers.openai.com/api/docs/pricing`, reached from `platform.openai.com/docs/pricing`,
through a web fetch that summarized the page), standard tier, US dollars per million
tokens (input / cached input / output): `gpt-6-astra` 10 / 1 / 50, `gpt-6-sol` 2 / 0.2 /
10, `gpt-6-luna` 0.1 / 0.01 / 0.5, `gpt-5.6-sol` 4 / 0.4 / 20, `gpt-5.6-terra` 2 / 0.2 /
12, `gpt-5.6-luna` 0.2 / 0.02 / 1.2, `gpt-5.5` 5 / 0.5 / 30, `gpt-5.4` 2.5 / 0.25 / 15,
`gpt-5.3-codex` 1.75 / 0.175 / 14, `gpt-5.2` 1.75 / 0.175 / 14, `gpt-5.1` 1.25 / 0.125 /
10, `gpt-5` 1.25 / 0.125 / 10. **`gpt-6.1-sol` 2 / 0.10 / 10** (the same page, fetched
2026-10-11; Codex 0.161.0 made it the default model of the bundled catalog, so a fresh
account home runs on it). **`gpt-6.1-terra` 1 / 0.05 / 5, long context 2 / 0.10 /
7.5** (the same page, fetched 2026-10-28; `model/list` offered it on Codex 0.164.0 and
0.165.0 alike that day, `isDefault: false`, efforts `low` … `ultra`). **`gpt-6.2-sol` 2 /
0.10 / 10, long context (>272K input tokens) 4 / 0.20 / 15; `gpt-6.2-astra` 8 / 0.40 /
40, long context (>272K) 16 / 0.80 / 60** (the same page, fetched 2026-11-18; its
`gpt-6.1-sol` and `gpt-6-astra` rows still matched the table above). Both models are in
the bundled model catalog from Codex 0.169.1 on. With a ChatGPT login, `model/list`
returned them on 0.169.0 and on 0.170.0 alike (2026-11-18), with `gpt-6.2-sol` marked
`isDefault: true` in place of `gpt-6.1-sol`, so a `thread/start` with no model runs on
it. Both offer efforts `low` … `ultra`; the context window is 500000 for `gpt-6.2-sol`
and 272000 for `gpt-6.2-astra`. **`gpt-6.3-astra` 8 / 0.40 / 40, long context (>272K)
16 / 0.80 / 60**, the same as `gpt-6.2-astra` (the same page, read on 2026-12-12 through
the same summarizing web fetch, twice). Codex 0.177.3's `codex debug models --bundled`
lists it first, with visibility `list` and `context_window` 272000 (2026-12-12, the
0.177.3 darwin-arm64 npm package's binary); 0.169.0's bundled catalog does not have it.
OpenAI's pricing page now also lists 30-minute and 12-hour cache-write prices (about
1.25 and 2.5 times the input price), but Codex reported `cache_write_input_tokens` 0 in
every record of a fresh home's turns on 0.164.0 and 0.165.0 (2026-10-28), so Koloft
prices cache writes at 0. The page lists
a higher "long context" price for prompts above 272K tokens; Codex's window on this Mac
(258400 on the wire, 272000 in `~/.codex/models_cache.json`) stays below it, so only
the short-context price is used — **no longer true for `gpt-6.1-sol`**: on 2026-10-16
the `models_cache.json` a fresh throwaway home got from `model/list` on 0.162.1 and on
0.163.0 gives it a `context_window` of 500000 (the other six 272000), and on 2026-10-28
the same file on 0.164.0 and 0.165.0 gives `gpt-6.1-terra` 500000 too, so a prompt above
272K tokens on either is billed at the long-context price (the context meter
reads `modelContextWindow` from the wire, not the table). The same page on 2026-10-16
("Long context: >272K input tokens", input / cached / output): `gpt-6.1-sol` 4 / 0.20 /
15, `gpt-6-astra` 20 / 2 / 75, `gpt-6-sol` 4 / 0.4 / 15, `gpt-6-luna` 0.2 / 0.02 / 0.75,
`gpt-5.6-sol` 8 / 0.8 / 30, `gpt-5.6-terra` 4 / 0.4 / 18, `gpt-5.6-luna` 0.4 / 0.04 /
1.8 — twice the short-context input and cached price and 1.5 times the output price,
except that a 272K-window model never reaches it (issue #669). Koloft prices a request
whose own `inputTokens` is above 272K at that second row (see `last` below). The model
ids match the
`slug`s in `~/.codex/models_cache.json` on the same day. `model/list` on 2026-10-16
(0.162.1 and 0.163.0 alike) listed `gpt-6.1-sol` (`isDefault: true`, efforts `low` …
`ultra`), `gpt-6-astra`, `gpt-6-sol`, `gpt-6-luna`, `gpt-5.6-sol`, `gpt-5.6-terra`,
`gpt-5.6-luna`, each with `availableAccessPrograms {cyber: ["standard"]}`; the cache adds
`gpt-reserve` and `codex-auto-review` (visibility `hide`), and the binary's bundled
catalog also names `gpt-daybreak-blue-latest` and `gpt-daybreak-red-latest`, which this
account does not get. "Daybreak", on by default since 0.163.0, is a per-thread
cyber-access program (`daybreakEnabled` on `thread/start`, thread items and the
`thread/list` rows; `/daybreak` in the TUI; the `cli_daybreak` flag went from under
development to stable), not a change of the default model. A ChatGPT plan login is not billed per token:
this cost is what the same tokens would cost on the API, not what the person pays.

**`last` is one API request, not the turn's sum** (2026-10-18, codex-cli 0.162.0, this
Mac's login, a real `codex app-server` over stdio in a scratch folder, `gpt-6-luna`, one
turn that ran two shell commands, the thread archived after): the turn sent two
`thread/tokenUsage/updated` frames with the same `turnId`; the second had
`last.inputTokens` 18123 and `total.inputTokens` 35982 (= 17859 + 18123), so `last` is
the newest request and `total` the running sum. The rollout files agree: across the 60
newest rollouts under `~/.codex/sessions`, 917 `token_usage_record` lines belong to a turn
of more than one request (`turn_token_usage` ≠ `usage`); for 908 of them an `event_msg`
`token_count` has `last_token_usage` equal to the record's own `usage` (the request), for
none is it the turn's sum, and 9 match neither. A frame can come twice: right after
`thread/resume`, before any new turn, a fresh app-server sends the old last turn's frame
again with the same `turnId` and the same `total` (2026-10-16, codex-cli 0.162.0, a
throwaway `CODEX_HOME`, issue #225), so Koloft adds a request's long-context surcharge
only when `total` has grown. The same probe found that `total` after a resume still
holds the turns before it (13147 before; one more turn of 13800 gave 26947), while a
fresh observer has seen none of their `last` frames: those earlier requests stay at the
short price in the cost line.

## 14. A launch that starts with a task, a model and a thinking level

**Checked on 2026-09-24 with standalone Codex CLI 0.153.4 (`codex-cli 0.153.4`), no real
model.** `codex app-server --listen unix://<dir>/rpc.sock` ran with an isolated
`CODEX_HOME` whose `config.toml` pointed the model provider at a small local HTTP server
that saved every request body. The real TUI ran in a Python PTY (120×40, answering its
terminal queries) as `codex --remote unix://<dir>/rpc.sock -C <repo> -m probe-model-x -c
model_reasoning_effort="high" -a never -s danger-full-access "KOLOFT_FIRST_PROMPT_PROBE
say hi"`, in a fresh Git repository, for 15 seconds, pressing no key.

- With a `[projects."<repo>"]` `trust_level = "trusted"` table, the TUI sent the last
  argument as the first turn with no key pressed: the provider got a `/v1/responses`
  request whose `input` held the prompt text, `model: "probe-model-x"` and
  `reasoning: {effort: "high", …}`. A second request (a title thread, section 2) had the
  same model and no effort.
- Without that table, the same line showed "Do you trust the contents of this
  directory?" and sent **nothing** to the provider in 15 seconds: `-a never -s
  danger-full-access` does not skip the trust question. A scheduled run into a folder
  Codex never trusted waits there until Koloft's start deadline.
- `app-server --listen unix:///tmp/…` refused to start with "socket directory path exists
  and is not a directory: /tmp" (on macOS `/tmp` is a link to `/private/tmp`); a folder
  under `/private/tmp` worked.

The same run with the last argument `/daily-report KOLOFT_FIRST_PROMPT_PROBE` (a slash
word that is not a Codex command) also sent that text as the first turn, so a skill
name typed as a scheduled task reaches the model as plain text. Only `high` was tried; that `low`, `medium`, `xhigh` and `max` reach the wire the same
way is **inferred, not checked** (`~/.codex/models_cache.json` lists them, plus
`ultra`, as `supported_reasoning_levels` for `gpt-6-astra`). Codex has no flag that
names the session, so a scheduled Codex run gets its title from Codex itself.

**The first prompt is in the process's command line.** 2026-12-03, codex-cli 0.169.0
linux-arm64, Docker with no network, a scratch `HOME` and `CODEX_HOME`, signed out,
`codex "<text>"` in a pty: `/proc/<pid>/cmdline` and `ps -eww` read `codex <text>` for
as long as the process ran (signed out, so no turn ran). Whether
it stays once a turn has run, and macOS: not probed.
With the window program and the app-server under two different users, as on a Mac and a
remote machine, only the window program's command line held it: `codex --remote
ws://127.0.0.1:4500 -C <folder> "<text>"` as one user against `codex app-server --listen` as
another, a stand-in model that ran one command and answered; no process of the app-server's
user held the text during the whole turn (2027-01-01, codex-cli 0.180.0 linux-arm64, Docker,
`--network none`, 1 run).

**Which models a task can name.** 2026-10-26, standalone Codex CLI 0.162.0, `codex
app-server` on stdio in a throwaway `CODEX_HOME` and `HOME` with no login, `initialize`
then `model/list {}`: eight models, none hidden, each `{id, displayName,
supportedReasoningEfforts, defaultReasoningEffort, isDefault, upgrade, …}`.
`gpt-6.1-sol` "GPT-6.1-Sol" (`isDefault`), `gpt-6-astra` "GPT-6-Astra", `gpt-6-sol`
"GPT-6-Sol", `gpt-6-luna` "GPT-6-Luna", then `gpt-5.6-sol`, `gpt-5.6-terra`,
`gpt-5.6-luna` and `gpt-5.5`, whose `upgrade` names a `gpt-6-*` model. `gpt-6.1-sol`,
`gpt-6-astra` and `gpt-6-sol` take `low` … `max` and `ultra`; `gpt-6-luna` `low` …
`max`; `gpt-5.5` stops at `xhigh`. A signed-in plan can get fewer or more (section 13,
`availableAccessPrograms`); that a plan without `gpt-6-astra` refuses it at launch is
**not probed yet**. Signed in (2026-11-12, the Mac's own login, `codex app-server` on
stdio, `initialize` then `model/list {}`): eight models, `gpt-6.1-sol` (`isDefault`),
`gpt-6-astra`, `gpt-6.1-terra`, `gpt-6-sol`, `gpt-6-luna`, `gpt-5.6-sol`,
`gpt-5.6-terra`, `gpt-5.6-luna`; each `supportedReasoningEfforts` entry is
`{reasoningEffort, …}`, the luna models without `ultra`. Ids read
`gpt-<version>-<family>`, so Koloft turns a family name (`luna`, `sol`, `astra`) into
the id with the highest version in this list.

**A cold `model/list` answers in about a quarter of a second.** 2026-12-16, codex-cli
0.177.3 on macOS, `codex app-server` on stdio in a throwaway `CODEX_HOME` and `HOME`
with no login, timed from the spawn to the `model/list {}` answer: 214 ms for one alone,
272–286 ms each for four at once, 12 models each. A signed-in home (which asks the
server): not probed yet. Koloft reads every account's list at once before a launch and
waits at most 5 s.

**On 2026-12-12 the default model was `gpt-6.3-astra`, with a new effort `persistent`**
(the 0.177.1 recheck of 2026-12-11 read `gpt-6.2-sol`, §7). codex-cli 0.177.1 and
0.177.3, `codex app-server --stdio` in a throwaway `CODEX_HOME` and `HOME`, `initialize`,
`account/read`, `model/list {}`, then `thread/start` with only `cwd`, one run per build
and login:
- A ChatGPT login (plan `pro`), both builds alike: nine models, `gpt-6.3-astra`
  "GPT-6.3-Astra" (`isDefault`), then `gpt-6.2-sol`, `gpt-6.2-astra`, `gpt-6.1-terra`,
  `gpt-6.1-sol`, `gpt-6-astra`, `gpt-6-sol`, `gpt-6-luna` and `gpt-5.6-luna`, none hidden,
  every `upgrade` `null`. `gpt-6.3-astra` takes `low` … `max`, `ultra` and `persistent`
  (default `medium`); the luna models stop at `max`, the others at `ultra`. `thread/start`
  answered `model: "gpt-6.3-astra"`, `reasoningEffort: null`. The home's
  `models_cache.json` gives `gpt-6.3-astra` a `context_window` of 272000 (500000 for
  `gpt-6.2-sol`, `gpt-6.1-sol` and `gpt-6.1-terra`) and every model a
  `max_context_window` of 872000, and keeps `gpt-reserve`, `gpt-5.6-sol` (`upgrade`
  `gpt-6.2-sol`), `gpt-5.6-terra` (`upgrade` `gpt-6.1-terra`) and `codex-auto-review` at
  visibility `hide`.
- A made-up API key (the server list answers 401, so the bundled catalog is used):
  0.177.1 lists `gpt-6.2-sol` as `isDefault` and `thread/start` runs it; 0.177.3 lists
  `gpt-6.3-astra` first as `isDefault` (default effort `low`) and runs it. Both also list
  `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna` and `gpt-5.5`, each with an `upgrade`.
- The bundled entry (`codex debug models --bundled`, 0.177.3) describes `persistent` as
  "Keep working on long-running tasks" and holds a `persistent_turn_budget` of 86400 s
  refreshed every 43200 s.

Koloft keeps only the efforts in `CRON_EFFORTS` (`low` … `max`), so `persistent` is left
out as `ultra` is (issue #3411), and a family name `astra` now turns into
`gpt-6.3-astra` (read from the code, not run). A tab Koloft starts with no `-m` runs
`gpt-6.3-astra`.

**A retiring model stops the TUI's start at a question** (issue #3410). 2026-12-12,
0.177.1 and 0.177.3, the TUI as Koloft starts it (§7's 0.177.3 entry), a signed-in home:
with `model = "gpt-5.6-sol"` in `config.toml` (both builds), and with `-m gpt-5.6-sol` on
the TUI's command line (0.177.3), the TUI showed, before the composer, "GPT-5.6 Sol
retires on December 23, 2026. Switch to GPT-6.2 Sol to continue working in Codex." with
"1. Try new model" and "2. Use existing model", and waited. `2` closed it and kept
`gpt-5.6-sol` (footer `GPT-5.6-Sol default`), and the TUI wrote
`[notice.model_migrations] "gpt-5.6-sol" = "gpt-6.2-sol"`; the next start in that home
asked nothing. Homes with `gpt-6.2-sol`, `gpt-5.5` or no model showed none. The words
come from the server (no line of either binary holds "retires on"). Koloft passes `-m
gpt-5.6-sol` only when a task or a saved pick names it and an account lists it (Koloft
reads each account's `model/list` before the launch and does not start a model no account
lists; one whose list it could not read still gets a full id).

Measured again 2026-12-13, codex-cli 0.177.3 (Homebrew), a python pty with `pyte` at
120×40 running Koloft's TUI argv on an `app-server --listen unix://…` of the same build,
a throwaway `HOME` and `CODEX_HOME` holding a copied ChatGPT login, the folder trusted,
one run per case:
- The screen, 1–3 s after start, before any composer:

  ```
    GPT-5.6 Sol retires on December 23, 2026.

    Switch to GPT-6.2 Sol to continue working in Codex.

  › 1. Try new model
    2. Use existing model

    enter/esc confirm · ⌃c quit
  ```

  "Try new model" and "Use existing model" are in the binary; the two lines above them
  are not. In the raw output each option row is written in one run (`› 1. Try new
  model` highlighted).
- **A launch with a first prompt waits behind it.** With the prompt as the last argument
  and no key for 33 s, no thread was written and nothing was sent. Without a prompt, the
  TUI sent only `initialize`, `account/read` and `model/list` in 28 s, no `thread/start`.
  With `resume <id>` the question came up too, with nothing of the old thread on screen,
  and the TUI sent `thread/resume` only after the key (4 ms later).
- **`1`, Enter and Esc each pick "Try new model".** The screen showed `• Model changed
  to gpt-6.2-sol low`, the first prompt went out at once, and its `turn_context` read
  `gpt-6.2-sol`, effort `low`. Through `config/batchWrite` the TUI wrote `model =
  "gpt-6.2-sol"` and `model_reasoning_effort = "low"` (over a `high` the file held) to
  the app-server home's `config.toml`, and `[notice.model_migrations] "gpt-5.6-sol" =
  "gpt-6.2-sol"` to the TUI home's. With the TUI and the app-server on separate homes,
  as a remote tab has them (§16), the model and effort went to the app-server's home and
  the notice to the TUI's.
- `-m gpt-5.6-sol -c model_reasoning_effort="high"` on the TUI line, in a home whose
  `config.toml` held `model = "gpt-6.3-astra"`, asked the same; `1` ran the turn on
  `gpt-6.2-sol` `low` and wrote `gpt-6.2-sol` over that `gpt-6.3-astra`. A second start
  in that home with the same flags asked nothing and ran `gpt-5.6-sol` `high`: once the
  notice is written, `-m` wins again.
- `-m gpt-6.2-sol` with `model = "gpt-5.6-sol"` in `config.toml` asked nothing and ran
  `gpt-6.2-sol`.
- Separate homes, as a remote tab has them: with `gpt-5.6-sol` only in the TUI home's
  `config.toml` it asked nothing and ran the app-server home's default `gpt-6.3-astra`;
  with `gpt-5.6-sol` in the app-server home and the notice already in the TUI home it
  asked nothing and ran `gpt-5.6-sol`. So the question follows the app-server's model and
  the TUI's notice.
- The "Meet GPT-6 Sol" page (§17, §20), shown for a model that was not retiring, was
  closed with `2` too; whether its rows read the same was not recorded, and it was not
  probed on 0.177.3.

**0.174.0 starts a launch's first turn with its model and thinking level as 0.173.0
does** (openai/codex#64819–#64821; 2026-12-04, a python pty running Koloft's TUI flags
with `--remote unix://…` on an `app-server --listen` of the same build, a stand-in
Responses server, the prompt as the last argument, one run per case and build): `-m
<model> -c model_reasoning_effort="high"` sent the first prompt with that model and
effort and wrote them, with `-a`/`-s`, to `turn_context`, also when the app-server had
its own `-c model=… -c model_reasoning_effort=…`, and again after `resume <id>`. With the
TUI and the app-server on separate `CODEX_HOME`s, as a remote tab has them, a launch with
no `-m` ran the app-server home's `model` on both builds, not the TUI home's, and `-m`
and effort on the TUI line still won.

**0.178.0 starts and resumes a launch's model as 0.177.4 does, and shows no new model
notice** (2026-12-16, against 0.177.4, Koloft's TUI argv in the §7 pty, the copied
ChatGPT login, one run per case and build). No start showed a model notice or a
"Try in this thread" choice: no `-m`, `-m gpt-6.2-sol`, `model = "gpt-6.2-sol"` in
`config.toml`, and `features.tui_workspace` left on. The retiring-model question for
`gpt-5.6-sol` reads the same on both ("1. Try new model", "2. Use existing model",
"enter/esc confirm · ⌃c quit"). A real first-prompt launch with `-m gpt-6.2-sol -c
model_reasoning_effort="low"` and the prompt last sent `turn/start` with that model and
`low`, no key pressed, and `resume <id>` with no `-m` kept `gpt-6.2-sol` and `low` on
both builds; a real launch with no `-m` sent effort `null`. Where 0.177.4 wrote `[tui.model_availability_nux]` to `config.toml` after a
start, 0.178.0 wrote none. On both builds a new chat's logo animates at 6–7 frames a
second (8–9 KB/s while idle); 0.177.4 stops it once the composer holds text, 0.178.0 does
not.

**A bare resume keeps an old model version, and `-m` alone on a resume drops the thread's
thinking level.** 2026-12-21, codex-cli 0.177.3 darwin-arm64, a throwaway `CODEX_HOME`, a
stand-in Responses server set as a custom provider, `app-server --listen unix://` and the
TUI on `--remote` in a python pty, one run per case. A thread started `-m gpt-6.1-sol -c
model_reasoning_effort="high"` ran `gpt-6.1-sol` / `high` on `resume <id>`; `-m gpt-6.2-sol
resume <id>` ran `gpt-6.2-sol` / `low` (that model's default), `thread/list` then gave
`reasoningEffort: null`, and the next bare resume stayed on it. `thread/list` and
`thread/read` give the thread's `model`, `reasoningEffort` and `modelProvider`. With two
homes sharing one `sessions/`, `thread/read` answers from the asked home's own record: a
home that never ran the thread gave `model: null`, and one that ran it before the other
home changed its model still gave the old model, which its bare resume then ran.
`model/list` listed the bundled OpenAI models under the custom provider too. Koloft
dependent: `newerModelToResumeOn` (`src/agents/codex/main/codexSessions.ts`) asks the home
the session last ran on, passes the thinking level with the model, and leaves a thread of
another provider alone.

- **0.180.0 lists the same models as 0.179.0** (2026-12-23, `model/list` with a real
  ChatGPT login, one run each): `gpt-6.3-astra` (default), `gpt-6.2-astra`,
  `gpt-6.2-sol`, `gpt-6.1-terra`, `gpt-6.1-sol`, `gpt-6-astra`, `gpt-6-sol`, `gpt-6-luna`
  and `gpt-5.6-luna`; hidden: `gpt-reserve`, `gpt-5.6-sol`, `gpt-5.6-terra` and
  `codex-auto-review`. Every visible one is in `OPENAI_PRICING`.

## 15. One login per CODEX_HOME, and its rate limits

**The browser login ends on a loopback address that takes the redirect from anywhere on
that machine.** Codex CLI 0.162.1 in a Debian container (2026-10-15), a temporary
`CODEX_HOME`, no browser: `codex login` printed `Starting local login server on
http://localhost:1455.` and an `auth.openai.com/oauth/authorize` address whose
`redirect_uri` is `http://127.0.0.1:1455/auth/callback`, with a 43-character `state` and
a PKCE `code_challenge` (`S256`). It listened on 127.0.0.1:1455 only. A `curl` of the
callback with a wrong `state` got `400 State mismatch` and Codex kept waiting; with the
right `state` and a made-up `code` Codex tried the token exchange (`401 Unauthorized`),
showed `token_exchange_failed` and exited. So the address a phone's browser fails to load
at the end of the sign-in, opened on the machine Codex runs on, finishes the login, once.
`codex login --device-auth` instead printed `https://auth.openai.com/codex/device` and a
one-time code that `expires in 15 minutes`, and gave up after 15 minutes.

**Checked on 2026-09-24 with standalone Codex CLI 0.153.4 (`codex-cli 0.153.4`), no model
turn.** A Node script ran `codex app-server` on stdio twice, each time with its own
temporary `CODEX_HOME`: one empty, one holding only a copy of this Mac's `auth.json`
(a ChatGPT Pro login; deleted after the run) and a `config.toml` turning off apps and
plugins. Each run sent `initialize`, `initialized`, `account/read` and
`account/rateLimits/read`. Email and account ids were redacted before anything was saved.

- Empty home: `account/read` answered `{account: null, requiresOpenaiAuth: true}`;
  `account/rateLimits/read` answered error `-32600`, "codex account authentication
  required to read rate limits". `codex login status` printed "Not logged in" and exited 1.
- Home with the login: `account/read` answered `{account: {type: "chatgpt", email, planType:
  "pro"}, requiresOpenaiAuth: true}`; `codex login status` exited 0. `rateLimits` held
  `limitId: "codex"`, `primary: {usedPercent: 85, windowDurationMins: 10080, resetsAt:
  <epoch seconds>}`, `secondary: null`, `credits`, `planType: "pro"` and
  `rateLimitReachedType: null`. So this plan showed **one weekly window and no 5-hour
  window**; Koloft labels each window from `windowDurationMins`, never by position.
  `rateLimitsByLimitId` also held a second bucket, `base_model_inference` ("gpt-reserve",
  0%), which Koloft does not show.
- Section 12's live turn also sent `account/rateLimits/updated` notifications with the
  same `rateLimits` shape while the turn ran.
- Just starting an app-server wrote `state_5.sqlite`, `logs_2.sqlite`, `goals_1.sqlite`,
  `memories_1.sqlite`, `queue_1.sqlite`, `installation_id`, `skills` and `tmp` into the
  empty home: each home keeps its own state. Section 12's thread `path` lay under
  `<CODEX_HOME>/sessions/…`, so a session lives in the home it was started in, and only
  an app-server on that home can list, read or resume it.

**An API-key home has an account but no rate limits.** Checked 2026-10-28 with Codex CLI
0.162.0, no model turn: a Node script ran `codex login --with-api-key` (a made-up key on
stdin) in a throwaway `HOME` and `CODEX_HOME`, then `codex app-server` on stdio there.
`account/read` answered `{account: {type: "apiKey"}, requiresOpenaiAuth: true}`;
`thread/start` answered a new thread; `account/rateLimits/read` answered error `-32600`,
"chatgpt authentication required to read rate limits". Again on 2026-10-31 with codex-cli
0.166.0, a throwaway `HOME` and `CODEX_HOME`, a made-up key: `codex login --with-api-key`
exited 0 ("API key saved. Authentication is checked when you send a request." on stderr)
and left `auth.json` with only `auth_mode: "apikey"` and `OPENAI_API_KEY`; `account/read`
answered `{account: {type: "apiKey"}, requiresOpenaiAuth: true, workspaceRouting: null}`
and `account/rateLimits/read` the same `-32600`. So a key pasted into Koloft is not checked
until a session sends its first turn, and Koloft reads such a home as signed in without
asking for its rate limits.

**A second key replaces the first whole or not at all, and a running app-server keeps the
first.** Checked 2026-12-28 with codex-cli 0.180.0 for Linux in a Docker container with no
network, a throwaway `HOME` and `CODEX_HOME`, made-up keys on stdin. `codex login
--with-api-key` over a home that held a key put a new `auth.json` (another inode) in its
place. In each of six failures it exited 1 and the old key was still there, byte for byte:
an empty stdin, a read-only `auth.json`, a read-only home, a `config.toml` that does not
parse, `forced_login_method = "chatgpt"`, and a full disk (`No space left on device … at
path "<home>/.auth-<random>"`, so it writes a temporary file first). A kill in the middle
of a login was not tried. An app-server started on the first key, against a stand-in
provider that logs each request's `Authorization`: after the second login the same thread
and a new thread on that server both still sent the first key; an app-server started after
it sent the second. `model/list` sent no request and wrote no `models_cache.json` in an
API-key home.

**A shared config.toml.** Same day and version, no model: a home whose `config.toml` was
a symbolic link to a file elsewhere answered `config/read` with the model set in that
file. In the real TUI (Python PTY, section 11's setup) in a folder with no trust table,
pressing Enter on "Yes, continue" wrote the folder's trust table **into the linked file**
and left `config.toml` a link. So linked homes share folder trust. Only the trust answer
was seen going through the link; that every other save Codex makes to `config.toml` keeps
the link too (and so keeps settings shared) is **inferred, not checked**. Koloft's own
trust writer replaces the file it is given with a new one, so Koloft hands it the shared
file, never an account home's link.

**Who first writes a home's config.toml.** Checked 2026-10-04 with Codex CLI 0.159.3, no
model turn, each run in a fresh temporary `CODEX_HOME` and `HOME`, signed in with a dummy
API key. `codex login status`, `codex login --with-api-key` and a `codex app-server` that
answered `initialize`, `account/read` and `config/read` left the home with no
`config.toml`. The full-screen `codex`, started in a folder with no trust table, wrote
one **as it started**, before the trust question was answered (`[tui]
screen_reader_detection_done = true` and a `[tui.model_availability_nux]` table), and
added the folder's trust table to it on Enter. So a home that is not linked before its
first Codex start gets a file of its own and never shares settings or trust after that.
With `config.toml` a link to an empty shared file, the same start-up write and the trust
answer both went into the shared file and the link stayed a link. Hence Koloft makes an
empty shared file when there is none, rather than skip the link.

**A broken or expired login reads as signed out.** Checked 2026-10-25 with Codex CLI
0.162.0, no model turn: a Node script ran `codex app-server` on three throwaway
`CODEX_HOME`s (and `HOME`s) holding no `auth.json`, an `auth.json` that is not JSON, and a
well-formed ChatGPT `auth.json` whose made-up tokens had expired an hour before. All three
answered `account/read` with `{account: null, requiresOpenaiAuth: true}`. Rate limits then
failed: `-32600` for the first two, `-32603` with the server's `401 Unauthorized` for the
expired one. So Koloft's probe sees a home whose login no longer works as signed out, and
marks the account expired. Offline is different: with `HTTPS_PROXY`, `HTTP_PROXY` and
`ALL_PROXY` pointed at a closed local port, the same expired login (and a made-up one not
yet expired) made `account/read` fail with error `-32603` ("workspace routing discovery
unauthorized (401)") instead of answering `account: null`, so a probe with no network ends
in an error and leaves the account's status alone. A real login whose access token ran out
while offline was not tried.

**Online, every made-up ChatGPT login reads as signed out; a made-up API key does not.**
Checked 2026-10-29 with Codex CLI 0.162.0, no model turn, with the network on: a Node
script ran `codex app-server` on stdio in throwaway `CODEX_HOME`s and sent `account/read`
twice. An `auth.json` of only `{tokens: {access_token, account_id}}` (no `id_token`)
answered `{account: null}` both times, and `codex login status` there printed "missing
field `id_token`". A well-formed one with a made-up unsigned `id_token`, access and refresh
token, not expired, tried to refresh against OpenAI (401 "token_expired") and answered the
first `account/read` with the same `-32603` as the offline case above, the second with
`{account: null}`. `{OPENAI_API_KEY: "<made up>"}` answered `{account: {type: "apiKey"}}`
both times, with nothing on stderr. So a test that needs a Codex account to stay signed in
without a real login can only use a made-up API key.

**A home finds a session by the file under its own `sessions/`, wherever that folder
really is.** Checked 2026-10-08 with Codex CLI 0.162.0, no model turn, no login in any
home. A Node script ran `codex app-server` on three throwaway `CODEX_HOME`s and sent
`thread/list`, `thread/read` and `thread/resume` for one real interactive (`source:
"vscode"`) rollout copied from this Mac's `~/.codex/sessions/YYYY/MM/DD/` (copies deleted
afterwards):

| home | listed | `thread/read` | `thread/resume` |
|---|---|---|---|
| empty | no | `-32600` "thread not loaded" | `-32600` "no rollout found for thread id" |
| rollout copied under `sessions/` | yes | ok | ok |
| `sessions/` a symlink to a folder holding it | yes | ok | ok |

A home whose `state_5.sqlite` had already been built from its own `sessions/`, with that
folder then swapped for a link to a shared one holding another rollout, listed both. So
Koloft links every account home's `sessions/` and `archived_sessions/` to the default
home's, lists history once from the default home, and resumes a session in whichever
account the picker chooses.

**Memories and plugins stay in each home.** Checked 2026-10-28 with codex-cli 0.164.0
and 0.165.0, a Node client on `codex app-server` in throwaway homes signed in with a
copied `auth.json`. Memories are off by default on both (`codex features list`:
`memories stable false`) and a fresh home writes no memory files. With `[features]
memories = true` in `config.toml` (0.165.0), each home made its own `memories_v2/` (a git
repo), `memories_v2.lock` and `memories_v2_1.sqlite` at app-server start and queued its
own `memory_consolidate_global` job, also in a home whose shared folders and
`config.toml` linked to another's; no memory was written within 20 minutes (the job
failed with `failed_agent` and set a retry an hour later), so whether two homes end up
with the same memories was not seen (issue #1153). A signed-in turn on either build also
fetched the curated `figma` plugin (about 600 files) into
`<CODEX_HOME>/plugins/cache/openai-curated-remote/`, one copy per home.

**A deleted rollout leaves `thread/list` at once; an archived one moves to the
`archived: true` list.** Checked 2026-10-24 with codex-cli 0.162.0, a Node client on
`codex app-server` in a throwaway `CODEX_HOME` holding three copied interactive rollouts,
no login. Deleting one rollout file dropped its thread from the very next `thread/list`
on the same app-server, and from a fresh one; `thread/read` on the deleted id still
answered with its old `path` (from the home's sqlite), so only the listing says it is
gone. `thread/archive` on another moved it from the `archived: false` list to the
`archived: true` one, on the same and on a fresh app-server; removing `archived_sessions/`
dropped it from both. Every page was read (`nextCursor` to the end), so a thread missing
from a finished listing is gone, not just old.

**A new session's rollout appears at its first turn, and another app-server lists it at
once.** Checked 2026-10-27 with codex-cli 0.162.0, a Node client on two `codex
app-server`s in one throwaway `CODEX_HOME` (no login, the model provider pointed at a
closed local port): `thread/start` wrote nothing under `sessions/`; `turn/start` created
`sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl` (and the day folders) within 2 ms, even
though the turn then failed; the second app-server's `thread/list` held the thread
0.25 s later, and dropped it 0.3 s after the file was deleted. Later writes to the
rollout touch only that file. So a watch on the default home's `sessions/` that lists
when a rollout file appears or goes sees every new or deleted session, and a turn
appended to a known rollout needs no listing.

**0.168.0 marks which login made a thread, and can hide or refuse the others' — only
when asked.** Checked 2026-11-13 with codex-cli 0.168.0 against 0.167.2, a Node client
on `codex app-server` in throwaway `CODEX_HOME`s, and a real TUI (`codex --remote ws://…
-C <folder> resume <id>`) in a Python pty:

- **A new thread's rollout records its login.** The first line of a 0.168.0 rollout
  carries `account_scoped: true`; 0.167.2 writes `creator_account_id` and
  `creator_user_id` there too, but no `account_scoped`.
- **`thread/list` and `thread/search` take a new `currentAccountOnly` (default `false`).**
  Without it 0.168.0 lists every thread in the home, whichever login made it: three
  threads (two made on 0.168.0, one on 0.167.2) were all listed under the real login, a
  made-up other ChatGPT account in `auth.json`, a made-up API key, and no `auth.json`
  at all. With `currentAccountOnly: true` under the made-up account only the 0.167.2
  thread stayed; with no `auth.json` the two 0.168.0 threads were hidden too; with an
  API key all three stayed. `thread/read` and a `thread/resume` from a client named
  `koloft` read the other login's thread back (one turn) under the made-up account.
- **The TUI's own history and `/resume` picker turn that filter on** (openai/codex#58918,
  read from the change, not drawn on screen: **inferred, not checked**), so in a tab on
  login B the picker would leave out threads login A made on 0.168.0.
- **Resuming another login's thread can be refused, behind a flag that is off.** The new
  feature `cli_resume_account_check` (`features list`: `under development false`,
  openai/codex#58890). Off, `codex resume <id>` of a thread whose rollout names another
  account opened it and showed its turns. With `-c
  features.cli_resume_account_check=true` on the app-server, the TUI showed "This thread
  was created with a different ChatGPT account or workspace. Sign in with the original
  account to resume it.", and `thread/resume` answered error -32600 with the same text to
  clients named `codex-tui` and `codex_exec`, but let one named `koloft` through. A
  0.167.2 thread (creator ids, no `account_scoped`) was refused the same way; only a
  thread with no creator ids at all would pass. Which client name the app-server sees
  for a TUI behind Koloft's relay (the TUI's own `codex-tui`, by the relayed
  `initialize`) is **inferred, not checked**.

**But "ok" above means no error, not the turns: a home reads a thread's turns only
once its own sqlite has loaded that thread.** Checked 2026-10-11 on Codex CLI 0.162.1
and 0.161.0 alike (so not a change of 0.162): in the layout Koloft makes (a default
home D; an account home B with its own `auth.json` and sqlite whose `sessions/` and
`archived_sessions/` link into D's), B's app-server ran one `gpt-6-luna` turn, and
D's app-server then answered `thread/list` with the thread (`status: notLoaded`,
`historyMode: paginated`), but `thread/read` with `includeTurns: true` with
`turns: []`, and `thread/turns/list` / `thread/items/list` with `data: []` — all
plain successes, no error. `thread/resume` from D returned the turn (1 turn, 14
items), and from then on `thread/read` in D returned it too, also from a fresh
app-server on D. A rollout copied into a fresh home's `sessions/` behaves the same
(listed, 0 turns until a resume), and the home that ran the session reads its turns
with no resume. Not probed: 0.159.3 (the
§19 read was from the home that made the session), and whether
`codex migrate-rollouts --apply` fills the index. A `codex exec` rollout (`source: "exec"`) is not in the
default listing, which asks for interactive sources only.

**The same on 0.166.0, and what a `thread/resume` from the default home leaves behind.**
Checked 2026-11-06 with codex-cli 0.166.0, no login: a Node client on `codex app-server`
in throwaway `HOME` and `CODEX_HOME`s laid out as above, the model provider in the shared
`config.toml` pointed at a closed local port (`base_url = "http://127.0.0.1:9/v1"`), so
B's one turn failed but was recorded (an 80 KB rollout). D, already running, listed the
thread (`notLoaded`) and read 0 turns (`thread/read`, `thread/turns/list`); B read 1.
`thread/resume` from D answered in 17–23 ms with the turn, and left `updatedAt` in
`thread/list` and the rollout's bytes unchanged; D gained
`thread-writer-locks/<id>.lock`, `shell_snapshots/<id>.<ns>.sh` and `.sandbox_migration`,
and no child process outlived it by 3 s. With an `[mcp_servers.<name>]` table in the shared
`config.toml` (a Node stub that logs each start), the resume started that MCP server once
more, and it was gone 1.5 s after the resuming app-server closed. **The resuming app-server keeps the thread's
writer for as long as it lives, even after `thread/unsubscribe` (`unsubscribed`)**: a
second app-server on D then got `-32600` "thread … already has an active writer" on
`thread/resume` and "thread not found" on `turn/start`, while one on B resumed and took
a turn. Once the resuming process exited, a new app-server on D resumed the thread and
took a turn. A `thread/read` from B took no writer: D and B both resumed after it. After
the resuming app-server closed, an app-server on D that had been running all along read
the turn too, and a home that has the thread loaded also reads the turns other homes
add later (1, 2, then 3 as D and B took turns). So Koloft reads a closed session's turns
from the account home Koloft last ran it in, and only when that gives none (no record, or
a session from before Koloft kept them) resumes it in the default home, at most once per
thread a run, on an app-server of its own that it closes at once — never on the long-lived one, which would keep
`codex resume <id>` in the default home from writing to it. A rollout from 0.165.0
copied with its old mtime into a running 0.166.0 home's `sessions/` was not listed at
all, even after a resume — unlike the copies on 0.162.0 and 0.164.0 above, which were
listed; why was not looked into (Koloft links `sessions/`, it never copies a rollout).

**A session started on one login takes a model turn on another.** Checked 2026-10-09
with Codex CLI 0.162.0 and two real ChatGPT logins (one Plus, one Pro, different
emails), each signed in with `codex login --device-auth` into its own throwaway
`CODEX_HOME`, whose `sessions/`, `archived_sessions/` and `config.toml` were links into
a third throwaway default home. Login A's app-server ran `thread/start` and one
`gpt-6-luna` turn ("Reply with exactly: ONE" → "ONE"). Login B's app-server then ran
`thread/resume` on that id (ok, the rollout path inside the shared folder) and a turn
asking what it had replied before: it answered "ONE … TWO" and `turn/completed` with
status `completed` — the earlier turns carried over, and the rollout's
`creator_account_id` did not stop it. The shared folder still held one rollout. Both
plans' `model/list` included `gpt-6-luna`.

**The Assist one-shot runs in such a home.** Same day and setup, login B's home:
`codex exec --skip-git-repo-check --ephemeral --ignore-user-config --ignore-rules -s
read-only -m gpt-6-luna -C /tmp -` with the system text and task on stdin exited 0 in
about 2 s, printed only the title on stdout, reported 2,538 tokens on stderr, and wrote
no rollout into the shared `sessions/`.

**The one-shot sometimes answers 15–45 s late.** 2026-10-19 and 2026-10-20, codex-cli
0.162.0, `gpt-6-luna`, the same argv: 15 direct runs with a fresh `CODEX_HOME` holding
only `auth.json` took 2.6–6.8 s, except one that took 43.7 s and still exited 0 with the
right answer and nothing unusual on stderr. Through `test/unit/sessionRoute.real.test.ts`
4 of 24 lines (2026-10-19) and 2 of 24 (2026-10-20) were cut off by the 15 s limit; the
rest took 2.7–9.3 s. Claude's Haiku one-shot answered 24 of 24 under 5 s both nights. So
a Codex one-shot still running at 15 s gets a second run beside it, and the first answer
wins (#615), the second run getting what is left of Assist's 30 s — only when at least
17 s are left at its turn; with less it gets one run of what is left.

**The login still lands in `auth.json` by default on 0.162.1; a keyring is opt-in.**
Checked 2026-10-11 with Codex CLI 0.162.1 (the npm package in a scratch folder),
throwaway `CODEX_HOME`s, a dummy key on stdin: `codex login --with-api-key` printed
"Successfully logged in", exited 0, and left `auth.json` (mode 600, keys
`OPENAI_API_KEY`, `auth_mode`) — plus, new since the 0.153.4 run, `log/codex-login.log`
and a `tmp/arg0/` folder — and no Keychain entry. `codex login status` exited 0. The
store is picked by the config key `cli_auth_credentials_store` (`file`, `keyring`,
`auto`, `ephemeral`; MCP has `mcp_oauth_credentials_store`), whose default the binary's
own strings give as `file` under "Fixed defaults for packaged Codex clients"; the
0.161.0 release notes' "keyring storage" is that opt-in. With `keyring` set and the
real `HOME`, the login wrote nothing to the home and made a Keychain entry with
service "Codex Auth" and an account `cli|<16 hex>` (removed by `codex logout`); with a
throwaway `HOME` it failed, exit 1, "A default keychain could not be found" — so a
home that copies `auth.json` between accounts keeps working only while that key stays
`file`.
On 0.164.0 (2026-10-23, throwaway homes): the keys of a copied ChatGPT `auth.json` were
the same before and after a model turn (`auth_mode`, `OPENAI_API_KEY`, `tokens` with
`id_token`, `access_token`, `refresh_token`, `account_id`, and `last_refresh`); the
0.164.0 source adds optional `tokens.oauth_provenance` and `tokens.login_owner_id`,
written on a browser or device-code login (read from upstream `login/src/token_data.rs`,
not seen on disk). `codex login --with-api-key` now prints "API key saved.
Authentication is checked when you send a request." and `login status` "API key
configured - …" (0.163.0: "Successfully logged in" / "Logged in using an API key -
…"); the exit codes, and the ChatGPT ("Logged in using ChatGPT", 0) and empty-home ("Not
logged in", 1) wording, are unchanged.

**Compressing old rollouts is opt-in on 0.163.0 and 0.164.0.** 2026-10-23, a Node
client on `codex app-server --stdio` in throwaway `CODEX_HOME`s (copied login), one
`gpt-6-luna` turn, the rollout's mtime set 8 days back: `codex features list` shows
`local_thread_store_compression under development false` on both. With `-c
features.local_thread_store_compression=true`, an app-server start replaced the cold
`.jsonl` with `<same name>.jsonl.zst` within 8 s (upstream: rollouts untouched for 7
days; also the `rollout/compress` method, present on both). `thread/list` and
`thread/read` still give a `path` ending `.jsonl`, a file that no longer exists;
`thread/search` and `thread/read` work; `thread/resume` turns it back into a plain
`.jsonl` (the `.zst` removed) before the next turn, and hooks then get that path as
`transcript_path`. The same held in a fresh home whose sqlite had never seen the thread
(listed, 0 turns on read, every turn on resume). 0.163.0 and 0.164.0 behaved the same on
every one of these app-server paths; the TUI's own `codex resume <id>` lookup was not
run. A 0.164.0 rollout is larger: one short turn wrote 100 KB against 41 KB on 0.163.0,
most of it one `additional_tools` record now that `incremental_tools` is on by default.

**A turn's rollout size and its tool declarations on 0.167.0 and 0.167.1.** 2026-11-11,
an app-server over stdio per build in throwaway `CODEX_HOME`s (copied login),
`gpt-6-luna`: a one-word first turn wrote about 107 KB on both, 39.5 KB of it the one
`additional_tools` record (the same size on both, so on 0.167.x that record is about a
third of a first turn, not most of it; 0.164.0's split was not measured again); a second
turn added about 48 KB, mostly a `world_state` record holding `host_skills` and a
developer message. Every model in the home's `models_cache.json` has
`use_responses_lite: true`, so the `incremental_tools` flag (`stable true` on both)
decides whether that record is written (**inferred, not checked**: read from the
upstream code, the flag was not turned off). That 0.167.1's new `incremental_tools_legacy` (`under development false`) turns
tool declarations on only for an Amazon Bedrock provider, and that 0.167.1 keeps a web
search tool in the request's top-level tools instead of the history's, are read from the
upstream change — **inferred, not checked**: no `web_search` appeared in either build's
rollout, even with `-c web_search="live"`.

**Nearly the same on 0.167.1 and 0.167.2.** 2026-11-12, the same way, one run per build
with 0.167.1 run first.

- Sizes: a first turn wrote 102,890 B on 0.167.1 and 103,054 B on 0.167.2; the
  `additional_tools` record was 39,546 B on both, and the same once ids and times are
  taken out; a second turn added about 50.9 KB on both; the record types and counts
  were the same.
- The 164 B are four more lines (Figma, Finances, GitHub and Gmail, each
  `@openai-curated-remote`) inside the first turn's `<recommended_plugins>` developer
  message on 0.167.2, not an extra record. After both runs `plugin/list` answered those
  four as installed in both homes, and the homes' `cache/` and `plugins/` folders were
  the same. That the four lines come from when the plugin catalog arrived at start, not
  from the version, is **inferred, not checked** (one run each).
- This 0.167.1 is off its own 2026-11-11 figures above (about 103 KB against 107 KB for
  the first turn, 50.9 KB against 48 KB for the second). That a rollout's size drifts
  from run to run by a few KB is **inferred, not checked**: one run on each day.
- The flags, read from the upstream change (`step_context.rs`), **inferred, not
  checked**, as neither provider was run: a model with `use_responses_lite` (every
  model in both homes' cache) is governed by `incremental_tools` alone, whatever the
  provider. Only for a model without it does the new `incremental_tools_legacy_gcp`
  (`stable true`, so on by default) send tool declarations step by step for a Google
  Cloud (Vertex AI) provider, and `incremental_tools_legacy` (moved from `under
  development` to `stable`, still off by default) for Amazon Bedrock.

**The rate-limit reply also carries the credit balance and saved limit resets; one can be
spent through the app-server.** Checked 2026-10-13 with Codex CLI 0.162.0 and a real
ChatGPT Pro login, no model turn: a Node script sent `initialize`, `initialized` and
`account/rateLimits/read` to `codex app-server`. The reply held `rateLimits.credits:
{hasCredits: true, unlimited: false, balance: "62500.0000000000"}` (a decimal string),
`rateLimits.rateLimitReachedType: null` while under the limit, a top-level
`ordinaryUsageAllowed: true`, and a top-level `rateLimitResetCredits: {availableCount: 3,
credits: [...]}`, each credit `{id, resetType: "codexRateLimits", status: "available",
grantedAt, expiresAt, title: "Full reset", description}`, `expiresAt` 30 days after
`grantedAt`. The schema the same binary prints (`codex app-server generate-json-schema`)
types `credits` as nullable "only `availableCount` is known", and adds
`account/rateLimitResetCredit/consume` with params `{idempotencyKey, creditId?}` (no
`creditId`: the backend picks the next) and result `outcome`: `reset`, `nothingToReset`
("no current rate-limit window is eligible"), `noCredit` or `alreadyRedeemed`. Not
probed: a real `consume` — every try spends one of the owner's resets, so Koloft offers
it only on a walled account and only the fake codex has run it; whether
`nothingToReset` leaves the credit unspent is inferred from its description.

**`rateLimitReachedType` is not only a time window, and a window's `resetsAt` may be
null.** 2026-12-18, `codex app-server generate-json-schema` of 0.177.3 and of 0.179.0
(`npm pack @openai/codex@0.179.0-darwin-arm64`), `RateLimitSnapshot` in
`codex_app_server_protocol.v2.schemas.json`, the same on both: `rateLimitReachedType` is
null or one of `rate_limit_reached`, `workspace_owner_credits_depleted`,
`workspace_member_credits_depleted`, `workspace_owner_usage_limit_reached`,
`workspace_member_usage_limit_reached`; a `RateLimitWindow` requires only `usedPercent`,
and its `resetsAt` and `windowDurationMins` are nullable. The snapshot also has
`spendControlReached` (nullable boolean) and `individualLimit`. Read from the schema; no
account was seen at any of these limits. So an account can be refused with no window at
100% and no time it comes back; Koloft stores a null `resetsAt` as 0 and sets `reached`
for any of the five values (issue #2758).

**A `codex login` stopped part way leaves the home signed out.** Checked 2026-10-28 with
Codex CLI 0.165.0 (Linux, `node:22-bookworm` Docker image, no account): `codex login` and
`codex login --device-auth`, each in an empty `CODEX_HOME` under `script`, were sent SIGHUP
8 s in, while waiting for the browser or the device code. Each home then held only a
`log/` folder, no `auth.json`, and `codex login status` printed "Not logged in" and
exited 1. So the probe Koloft runs when a sign-in tab closes reads such a home as not
signed in.

Not tried, because they need a second real login or would open a browser on this Mac:
- that `codex login` with `CODEX_HOME` set signs in only that home and exits 0 once
  done (Koloft execs `codex login` in the sign-in terminal, so the tab closes when it
  ends, and the probe after it decides) — **inferred, not checked**;
- that two homes with two different logins each use their own login, so moving new
  sessions between homes spreads use across the two accounts — **inferred, not checked**.

**What one app-server that stays up sees, and what it keeps from its start.** Checked
2026-10-17 with Codex CLI 0.162.0, one model turn. A Node script made a throwaway `HOME`
and `CODEX_HOME` (a copied `auth.json`, a `config.toml` trusting one folder; deleted
afterwards) and kept app-server A running while it asked:

- **Threads another app-server writes show up at once.** A second app-server B ran
  `thread/start` and one turn; A's next `thread/list` held the new thread, A's
  `thread/search` found it by the word the model answered, and the `path` in A's list and
  in A's `thread/read` were the one B's `thread/start` gave.
- **`config/read` reads `config.toml` again each time**: an `[mcp_servers.probe]` table
  appended to the file showed in A's next answer.
- **The sign-in is read once, when the app-server starts.** With `auth.json` moved out of
  the home, A still answered `account/read` with the account; a new app-server C started
  then answered no account, and kept answering no account after `auth.json` was put back.
  So an app-server started before a `codex login` in its home reports the old sign-in
  until it is restarted.
- **`account/rateLimits/read` asks the network each time**: four calls on one app-server,
  1.5 s apart, took 377–851 ms each (a busy Mac; `initialize` took 3.5 s there).
- **Questions sent together on one connection all get answered**: three `thread/search`,
  a `thread/list` and a `config/read` written before any answer came back were each
  answered, together in 16 ms (an empty home, no login).
- **An app-server that only answers such questions still starts processes of its own**:
  right after `initialize`, and again after `thread/list`, `thread/search`, `config/read`
  and `account/read`, it had `git` and `git-remote-https` children fetching over https
  (no login, a `config.toml` naming one MCP server, which was not started).

**Assist's one-shot with a model and a thinking level.** 2026-11-11, codex-cli 0.166.0,
real account, Assist's argv (`exec --skip-git-repo-check --ephemeral --ignore-user-config
--ignore-rules -s read-only -m <model> -c model_reasoning_effort="<level>" -C <tmp> -`, as
it was then; it carries `-c approval_policy="never"` after `read-only` since 0.174.0,
below), `--json` added to read `turn.completed.usage`.

- The level lands under `--ignore-user-config`: one prompt on `gpt-6.1-sol` gave 12 and
  13 `reasoning_output_tokens` at `low`, 30 and 52 at `high`, 124 at `max`.
- A 9.5 KB prompt, three runs each (seconds): `gpt-6-luna` no level 4.5–8.2,
  `gpt-6-luna` `max` 9.5 / 10.9 / 53.7, `gpt-6-astra` `max` 9.6–11.4, `gpt-6.1-sol`
  `high` 6.5–8.1, `gpt-6.1-sol` `max` 8.2–11.5. `gpt-6-luna` at `low` against no level,
  two rounds of one run each: 3.5 against 6.7 s, then 6.0 against 5.6 s — no steady gain.
- Every one-shot reads 17–19K input tokens, 11.5–12.3K of them cached, whatever the
  prompt. One 4.1 KB prompt at list price: `gpt-6-luna` about $0.0008,
  `gpt-6.1-sol` at `medium` about $0.016.
- A model the account does not have: `-m gpt-no-such-model` exited 1 after 4.3 s with
  nothing on stdout and, on stderr, ``warning: Model metadata for `gpt-no-such-model`
  not found…`` then `ERROR: The 'gpt-no-such-model' model is not supported when using
  Codex with a ChatGPT account.` (twice). Assist does not run it again on another model:
  any failed one-shot hands the job to the next agent. That a plan without `gpt-6.1-sol`
  words its refusal the same way is **not probed yet** (section 14).
- **From 0.174.0 the one-shot runs `on-request` unless `approval_policy` is given**
  (openai/codex#63515, "`codex exec` honors configured approvals for new chats").
  2026-12-04, Assist's argv without the `approval_policy` `-c` and with
  `-m gpt-6-luna -c model_reasoning_effort="low"`, a throwaway `CODEX_HOME` holding a
  copied login with a dummy refresh token, one real run per build with an empty
  `config.toml` and one naming `on-request` (`--ignore-user-config` ignores both): 0.173.0
  printed `approval: never`; 0.174.0 printed `approval: on-request` and, first on stderr,
  `WARNING: This thread is configured to ask a human for approval. \`codex exec\` runs
  non-interactively and immediately rejects approval requests it receives.` plus three
  hint lines. Stdout (`ROUTED`) and exit code 0 were the same; 0.174.0 used 3,145 tokens
  against 2,409. With `-c approval_policy="never"` added, 0.174.0 printed `approval:
  never`, no warning, and used 2,410 tokens, so Assist's argv now gives it. With that
  `-c` and an empty `config.toml`, 0.173.0 printed `approval: never` and used 2,409
  tokens, and the minimum, 0.161.0, `approval: never` and 2,052, each with `ROUTED` and
  exit code 0 (one real run each). An account whose managed settings do not allow
  `never` was **not probed yet**.
- **The one-shot is unchanged on 0.175.0** (2026-12-09, Assist's exact argv with `-c
  approval_policy="never"` and `-c model_reasoning_effort="low"`, no `-m`, a throwaway
  `CODEX_HOME` holding a copied login with a dummy refresh token, one real run per
  build). Both 0.174.0 and 0.175.0 printed `approval: never`, `sandbox: read-only` and
  `reasoning effort: low`, printed `ROUTED`, exited 0 and used 2,264 tokens. Their stderr
  was the same except the version line, and neither printed a warning about `-c`.
  `auth.json` was byte-identical afterwards.
- **On 0.177.1 the one-shot still answers, and a home with no login fails at once.**
  2026-12-11, codex-cli 0.175.0 and 0.177.1, one run each:
  - Assist's exact argv with `-m gpt-6-luna -c model_reasoning_effort="low"`, a throwaway
    `CODEX_HOME` holding a copied login with a dummy refresh token: 0.177.1 printed
    `ROUTED` and exited 0 in 36 s, `auth.json` byte-identical afterwards. 0.175.0 got
    "Selected model is at capacity" and was stopped at 120 s (issue #3277), so it was
    not compared.
  - The same argv plus `-c openai_base_url="http://127.0.0.1:<port>/v1" -c
    features.responses_websockets=false`, an API-key login pointed at a stand-in: both
    printed `ROUTED` and exited 0. (`OPENAI_BASE_URL` in the environment is not read:
    such a run went to the real API.)
  - The same argv in a home with no `auth.json` (openai/codex#65604): 0.175.0 retried
    for about 15 s and exited 1; 0.177.1 exited 1 in 0.3 s with "Error: Not logged in.
    Run \`codex login\` or set CODEX_API_KEY." on stderr. Koloft runs the one-shot only
    in a signed-in home, and a failed one-shot is a failed one-shot either way.
  - `codex login --with-api-key` (key on stdin) and `codex login status` printed and
    wrote the same on both builds.
- **On 0.178.0 nothing a Koloft login reads moved** (openai/codex#67029, #66689;
  2026-12-16, 0.177.4 and 0.178.0, a copied ChatGPT login with a dummy refresh token, one
  run each): `login status` printed "Logged in using ChatGPT"; `auth.json` (keys
  `OPENAI_API_KEY`, `auth_mode`, `last_refresh`, `tokens`) was byte-identical after an
  app-server's account reads, a real Assist one-shot and a real app-server turn on both
  builds; `account/read` and `account/rateLimits/read` answered the same keys.
  `accountSession/list` (experimental) adds `supportsChatgptAccountSwitching` and three
  workspace fields, and `accountSession/add` is new; Koloft calls neither. On both builds
  a signed-in home fills `plugins/cache/openai-curated-remote/openai-templates` (about
  26 MB) during a run, the one-shot's `--ephemeral` home too; its skills were not in the
  list the model got.

**A ChatGPT login refreshes only within 5 minutes of its access token's expiry, and a
refresh token works once.** Read 2026-11-19 from the 0.169.0 source
(`codex-rs/login/src/auth/manager.rs` at tag `rust-v0.169.0`): when the access token is a
JWT with an `exp`, Codex refreshes it once `exp` is within
`CHATGPT_ACCESS_TOKEN_REFRESH_WINDOW_MINUTES = 5` of now (`ProactiveExpiry`); only a token
without `exp` falls back to `last_refresh` older than `TOKEN_REFRESH_INTERVAL = 8` days.
The same file has the refusal "Your access token could not be refreshed because your
refresh token was already used. Please log out and sign in again.", so two homes holding
copies of one login sign each other out when either refreshes. Measured the same day on
the two logins in the installed Koloft's `codex-homes` (claims decoded, no token
printed): each access token was issued at `last_refresh` and expires 240 h later; the
`id_token` lives 1 h. The enabled login had not refreshed 9 days after `last_refresh`,
past the 8-day mark, as the `exp` rule predicts. Not probed: a refresh forced by a 401.

- **A ChatGPT login brings the apps connected in ChatGPT along as tools, and a config
  file keeps them out of a tab, command-line flags out of a one-shot.** 2026-12-31 and 2027-01-01, a copied ChatGPT login
  (dummy refresh token), a stand-in Responses provider with `requires_openai_auth = true`
  that logged tool names and called none, one run per row:

  | codex-cli | switch | `codex_apps` tools in `mcpServerStatus/list` |
  |---|---|---|
  | 0.177.3, 0.180.0 | none | 582 (Gmail, GitHub, Figma and more) |
  | 0.177.3, 0.180.0 | `features.apps=false` and `features.plugins=false` in `config.toml` | none, also with Koloft's `-c features.*` on the app-server and in `thread/start` |
  | 0.180.0 | `features.apps=false` alone in `config.toml` | none |
  | 0.180.0 | `features.plugins=false` alone in `config.toml` | 582 |
  | 0.180.0 | both as `-c` on the app-server | none, but 582 again once `thread/start` carries the TUI's features (§20) |
  | 0.177.3, 0.180.0 | both in `config.toml`, `codex exec --ignore-user-config` (Koloft's one-shots) | the file is skipped: the request named them (17 times `codex_apps`) |
  | 0.177.3, 0.180.0 | `--disable apps --disable plugins` before or after `exec`, with `--ignore-user-config` | the request named none |
  | 0.180.0, Linux arm64 | both in `/etc/codex/config.toml` | none, with the TUI's features too; 582 without that file |

  Such a request names them in its text (`mcp__codex_apps__gmail`), not in its tool list, so a
  check has to search the whole body. In a hand-test sandbox (0.177.3) with the keys in the
  shared `config.toml`, a tab, a tab over SSH, a scheduled run, the butler and `codex exec` in
  a shell tab each sent none of them; with `features.apps` set to true there, a new tab and
  `codex exec` sent them again.
- **0.180.0's `app-server --forced-login-method <chatgpt|api>` ignores a saved login of the
  other kind** (openai/codex#68696; 2026-12-23, `account/read`, one run per cell): a
  ChatGPT `auth.json` under `api`, and an API-key one under `chatgpt`, read as no account;
  the matching kind read as usual, and the file stayed. One real `gpt-6-luna` turn on
  0.180.0 left `auth.json` byte for byte the same.
- **A one-shot's approvals are untouched by 0.180.0's auto review** (§11). 2026-12-23,
  0.179.0 and 0.180.0, Koloft's `exec` line without `--ephemeral`, a made-up API key:
  `turn_context` held `approvals_reviewer` `user`, `never`, `read-only` on both. A real
  `gpt-6-luna` run of the full line on 0.180.0 had its `touch` outside the folder denied by
  the sandbox. Its stderr said "-c/--config for model_reasoning_effort is deprecated. Use
  --effort <LEVEL>."; 0.179.0, which has no `--effort` on `exec`, was not run with an
  effort that day.

## 16. Codex on a remote machine

**Checked on 2026-10-16.** On the Mac: standalone Codex CLI 0.162.0 (`codex-cli 0.162.0`).
On the machine: the repo's Docker SSH lab image (`test/e2e/fixtures/sshd.Dockerfile`,
Debian 12 arm64, reached as `kuser` with a throwaway key), with `@openai/codex@0.162.0`
installed by `npm i -g` (it pulls `codex-linux-arm64`, a static
`aarch64-unknown-linux-musl` build with `codex-resources/bwrap`, root-owned). A Node
probe on the Mac drove `ssh -T <machine> 'cd <folder> && CODEX_HOME=<home> exec codex
app-server --stdio -c check_for_update_on_startup=false'`, and a Node relay built like
Koloft's (section 1) served the real TUI. A real ChatGPT Pro login was used; no
`auth.json` holding a usable refresh token ever reached the machine (below), the Mac's
own `auth.json` kept its `last_refresh` and mtime, and the container was removed after.

**What the machine needs.**
- System CA certificates. Without the `ca-certificates` package every HTTPS call fails;
  the surface errors are `account/login/completed {success:false, error:"workspace
  routing discovery failed"}` and `account/rateLimits/read` -32603 "error sending request
  for url (…/wham/usage)"; only `RUST_LOG=debug` shows "server certificate verification
  failed. CAfile: none".
- A sandbox the kernel allows. Under Docker's default profile both the bundled `bwrap`
  and Debian's `bubblewrap` 0.8.0 fail "No permissions to create a new namespace", so a
  `workspace-write` turn completes with its commandExecution and fileChange `failed`;
  `danger-full-access` ran them. With seccomp and AppArmor off, bwrap failed later
  ("setting up uid map: Permission denied"). That `workspace-write` works on a real
  host or VM with unprivileged user namespaces is **inferred, not checked**. Without
  `bwrap` on `PATH` every start sends `configWarning` ("Codex could not find bubblewrap on
  PATH … will use the bundled bubblewrap"; the TUI shows "⚠ 1 warning · f2"); with
  Debian's `bubblewrap` installed it is gone. The 0.162.0 refusal of a writable sandbox
  executable did not appear (the bundled one was root-owned); not probed with a
  user-writable copy.

**Signing in from the Mac: `chatgptAuthTokens`.** The 0.162.0 schema has
`account/login/start {type:"chatgptAuthTokens", accessToken, chatgptAccountId,
chatgptPlanType?}` (marked "[UNSTABLE] FOR OPENAI INTERNAL USE ONLY") and a server→client
request `account/chatgptAuthTokens/refresh {reason:"unauthorized", previousAccountId}`
answered with `{accessToken, chatgptAccountId, chatgptPlanType?}`. With `initialize`
carrying `capabilities.experimentalApi: true` (without it: not probed), an app-server on
an empty remote home took the Mac login's access token and account id: the call
answered at once, `account/updated {authMode:"chatgptAuthTokens", planType:"pro"}` came
~0.4 s later, and `account/read` then answered `{type:"chatgpt", planType:"pro"}` plus
`workspaceRouting`. Rate limits and `model/list` read normally, and turns ran (below). The
home got no `auth.json`, and a byte search of every file under the user's home and
`/tmp` found neither the access nor the refresh token. Logging in with a token whose
signature was broken made the server send `account/chatgptAuthTokens/refresh {reason:
"unauthorized"}` at once; answering it with the real token completed the login. The
login lives in the process: every connection to one `--listen` server saw it, and every
new `--stdio` process started signed out. How the Mac gets a fresh access token when its
own expires (`account/read {refreshToken: true}` on a local managed home, per the
GetAccountParams description) is **inferred, not checked** — running it rotates the
owner's refresh token.

A copied `auth.json` (refresh token replaced by a dummy before Codex started) also
signed the machine in (`authMode:"chatgpt"`) and ran turns; its `last_refresh` and mtime
did not change. A real refresh token on the machine was not probed.

**An API key handed over with `account/login/start` is written to `auth.json`.** Checked
2026-11-24 with codex-cli 0.169.0 on this Mac, `codex app-server` on stdio in a throwaway
`HOME` and `CODEX_HOME`, `initialize` with `experimentalApi: true`, a made-up key:
`account/login/start {type:"apiKey", apiKey}` answered `{type:"apiKey"}`, then
`account/login/completed {success:true}` and `account/updated {authMode:"apikey"}`; the
home then held `auth.json` (mode 600, keys `auth_mode` and `OPENAI_API_KEY`), the only file
under `HOME` holding the key, and it stayed after the server was stopped. Unlike
`chatgptAuthTokens`, such a login outlives the process.

**`cli_auth_credentials_store="ephemeral"` keeps an API-key login in the process.**
Measured 2026-11-25, `@openai/codex@0.169.0` by npm in `node:22-bookworm-slim` (Docker,
arm64) as a non-root user, `app-server --stdio` in a throwaway `HOME` and `CODEX_HOME`,
`initialize` with `experimentalApi: true`, a stand-in Responses provider with
`requires_openai_auth = true` that logged each request's `Authorization`, made-up keys and
tokens:

| home, server flags | what happened |
|---|---|
| empty, no flag | `account/login/start {type:"apiKey"}` wrote `auth.json` (plus `auth.json.lock`, `auth.lock`); the turn sent `Bearer <key>` |
| empty, `-c cli_auth_credentials_store="ephemeral"` | the same login answers (`{type:"apiKey"}`, `login/completed success:true`, `account/updated {authMode:"apikey"}`), `account/read` `{type:"apiKey"}`, two turns each sent `Bearer <key>`; no file under `HOME` held the key while the server ran or after it stopped; a new server on that home, with or without the flag, answered `account: null` |
| an old API-key `auth.json`, the flag | `account/read` before any login answered `account: null` and a turn sent no `Authorization`: the file is not read; after a login with another key the turn sent the new one, and `auth.json` stayed as it was, holding the old key |
| empty, no flag / the flag, `chatgptAuthTokens` (`chatgpt_base_url` on a stub answering `wham/accounts/check` and `wham/config/bundle`) | the same both ways: `login/completed success:true`, `account/updated {authMode:"chatgptAuthTokens"}`, `account/read` `{type:"chatgpt"}`, the turn sent `Bearer <access token>`, no file held the token |
| an old API-key `auth.json`, no flag / the flag, `chatgptAuthTokens` | before the login `account/read` answered `{type:"apiKey"}` without the flag, `account: null` with it; after it both read `chatgpt` and the turn sent the access token; `auth.json` stayed with the old key both ways |

The same script gave the same answers in every row on 0.161.0 (Koloft's lowest) and on
0.172.0 (npm's latest that day). The 0.169.0 source (`codex-rs/login/src/auth/manager.rs`,
tag `rust-v0.169.0`) agrees: `login_with_chatgpt_auth_tokens` saves with
`AuthCredentialsStoreMode::Ephemeral`, and `storage_mode` picks `Ephemeral` for a
`ChatgptAuthTokens` login whatever the config says. So the tab's app-server runs with that
flag, and every start of a tab's or the side app-server removes
`~/.koloft/codex-home/auth.json`, which an older Koloft's API-key login left and which the
flag would leave in place; a server already running keeps the login it read when it
started (§15).

**Turns over ssh.** Same frames as section 12: `thread/started`, `turn/started`,
`item/started`/`item/completed`, `item/agentMessage/delta`, `turn/diff/updated`,
`thread/tokenUsage/updated`, `account/rateLimits/updated`, `turn/moderationMetadata`,
`turn/completed`. "Reply pong" took 2.6–3.7 s from `turn/start`; `touch hello.txt` plus a
file edit took 6.2 s; `initialize` answered in ~0.2–0.3 s (ssh to a local container, not
a network). Files landed in the remote folder; the rollout in
`<home>/sessions/YYYY/MM/DD/`. A second ssh line's `thread/list` (no login needed) listed
the threads with `source:"vscode"` and the remote `cwd`; a third line's `thread/resume`
returned both turns and a turn there recalled the first answer. `thread/resume` also
sends `deprecationNotice` "Full-history hydration is deprecated for paginated threads;
use `excludeTurns: true`…".

**The real TUI.** `codex -c check_for_update_on_startup=false --remote unix://<relay
socket> -C <remote folder>` (Python PTY, 120×40) through a relay that, after the TUI's
`initialized`, sends its own `account/login/start chatgptAuthTokens` (id
`koloft-login-1`, its reply dropped), holds the TUI's frames until
`account/login/completed`, and answers refresh requests itself: no sign-in screen, the
reply rendered, "Worked for 1s". The TUI's Mac home got `config.toml`, `history.jsonl`
and `tui-thread-reference-capabilities/`, no `auth.json`. One Ctrl-C at an idle composer
detaches: "Disconnected from this task. Any running work continues." plus a `codex
--remote … resume <id>` line. The footer's `current-dir` shows the Mac folder until the
thread starts, then the remote folder; `git-branch` stays empty, because the TUI sends
`command/exec ["git","-c","safe.bareRepository=explicit","branch","--show-current"]` to
the remote with `cwd` = the Mac folder its process started in, answered -32603 "failed
to spawn command: No such file or directory (os error 2)". A 0.162.0 TUI against a
0.161.0 remote app-server ran a turn the same way.

**An app-server that outlives the ssh line.** `codex app-server --listen
unix:///tmp/x.sock` (started with `setsid nohup`) makes the path a symlink into
`/tmp/codex-daemon-<uid>/<hash>`, and the socket speaks WebSocket (an HTTP Upgrade got
101; a bare JSON line got nothing). `codex app-server proxy --sock <path>` pipes stdio
bytes to it, so a client speaks WebSocket through `ssh -T … proxy`. A turn running `sleep
20` survived a SIGKILL of the ssh client (the remote proxy process ended with it); a new
proxy line found the thread in `thread/loaded/list`, `thread/resume` answered `status:
active` with the turn `inProgress`, then delivered `turn/completed` and the command's
result. A second connection got only `thread/started` and `thread/status/changed` for
another connection's thread until it resumed it, then every turn notification.
`app-server daemon bootstrap` ("durable local app-server management for SSH-driven use")
was only read in help.

**A working turn outlives its only client; the thread unloads 60 s after it goes idle.**
Measured 2026-10-31, `@openai/codex@0.166.0` by npm in `node:22-bookworm-slim` (Docker,
arm64) as a non-root user, no account: a stand-in Responses server on a local port as
the model provider with a made-up API key in `auth.json`, `danger-full-access`,
`approval_policy = "never"`, `RUST_LOG=info`. The server ran as `setsid nohup codex
app-server --listen unix://…`; a Node client over WebSocket sent `initialize`,
`thread/start`, `turn/start`, and `ws.terminate()`d (no `thread/unsubscribe`) at the
command's `item/started`, 0.3 s in. When the stand-in kept the turn working — after each
"Process running" tool result it answered with a `write_stdin` (empty `chars`,
`yield_time_ms` 20000) — seven model requests came with no client connected, the `sleep
100` command wrote its file, and the turn completed about 100 s after the drop; a new
client then saw the thread loaded, `idle`, the turn `completed`, the command `completed`
with exit 0. When the stand-in ended the turn at the command's 10 s yield instead, leaving
`sleep 100` running, the log said `thread <id> has no subscribers and is idle; shutting
down` exactly 60.0 s after the turn ended, and the command died with it (`failed`, exit
-1, its file never written). Both runs logged that line 60.0 s after the turn ended, not
after the drop. A later client's `thread/loaded/list` and `thread/read` did not hold the
thread; the app-server process itself stayed up after the unload, and `thread/read` and
`thread/resume` still returned the whole turn.

**Rechecked on 0.167.0, the same on 0.166.0.** 2026-11-06, `node:22-bookworm-slim`
(Docker, arm64) as a non-root user, both builds installed with Koloft's own line
(`npm install -g --prefix <dir> @openai/codex@<v> </dev/null`, `install.ts`), a
stand-in Responses server and a made-up API key: `codex --version` prints `codex-cli
0.167.0`; npm picks `@openai/codex-linux-arm64` with
`vendor/aarch64-unknown-linux-musl/` (musl); the installed `codex` `execve`s into the
native binary (`/proc/<pid>/exe` is the native `codex`, no `node` parent) under
`--stdio` and under `setsid nohup … --listen` alike, so the npm `node` wrapper the
0.162.0 entries here name is gone on Linux too, as on the Mac since 0.166.0 (§5). The
side app-server (`--stdio -c check_for_update_on_startup=false`), the tab app-server
(`--listen unix://…` with `-c allow_login_shell=false`, its socket a link into
`/tmp/codex-daemon-<uid>/`) and `app-server proxy --sock` answered `initialize`,
`thread/start` and a turn whose command ran as `/bin/bash -c '…'`; a socket folder
others can write (0775) still refuses to start; a `--stdio` server ends 18–26 ms after
SIGTERM or a closed stdin; a stale socket target left by a SIGKILL does not stop a
restart at the same path once the link is removed, and a live server at that path still
makes the next one exit with "app-server control socket is already in use". A `--listen`
server here ended within 3 s of SIGTERM, idle or after a stand-in turn — not the signed-in
two-turn case with a `codex-code-mode` child measured below, which was not rerun. On
Linux, `codex --help` lacks only the Mac's `app` line, and `app-server --help` is the
same as the Mac's. On 0.167.1 (2026-11-11) none of this was probed by hand; only the
remote e2e specs ran, and passed, with the Mac on 0.167.1 (that the machine ran 0.167.1
too is **inferred, not checked**, §7). The same holds for 0.167.2 on 2026-11-12: the Mac
on 0.167.2, the machine on 0.167.2 **inferred, not checked**.

**Rechecked in part on 0.168.0.** 2026-11-13, the e2e lab's sshd image (Docker, arm64)
as its non-root user, installed with the same npm line: `codex --version` prints
`codex-cli 0.168.0`; `app-server --stdio` answered `initialize` in 103 ms with the same
keys, and `thread/list` and `config/read`; `--listen unix://<sock>` made its socket; one
`codex` process, plus a short `git fetch` child that syncs the curated plugins (whether
0.167.2 starts one too was not compared); with no bubblewrap it still prints its ERROR
line. The stand-in turn, SIGTERM and stale-socket checks above were not rerun. The
remote e2e specs passed with the Mac on 0.168.0 (the machine on 0.168.0 **inferred, not
checked**, §7).

**Rechecked in part on 0.169.0** (2026-11-14, the same image, user and npm line; what it
showed is in the 0.169.0 paragraph of §7).

**Rechecked in part on 0.170.0** (2026-11-18, the same image, user and npm line, against
0.169.0 in its own prefix): `codex --version` prints `codex-cli 0.170.0`; `app-server
--stdio` answered `initialize` in 147 ms (0.169.0 179 ms) with the same keys, then an
empty `thread/list` and a `config/read` of 107 keys, the same on both; the missing-bubblewrap
ERROR line is word for word the same on both (openai/codex#60898 changed only a test
fixture).

**Rechecked in part on 0.171.0** (2026-11-20, the same image as `kuser`, a throwaway
`--rm` container of its own, against 0.170.0 in its own prefix): `npm install -g
--prefix ~/.koloft-<v>/codex-cli` printed `codex-cli 0.171.0`; `app-server --stdio`
answered `initialize` in 104 ms (0.170.0 113 ms) with the same keys, an empty
`thread/list` and a `config/read` of 110 keys (0.170.0 107; the three new keys not
listed); one `codex` process beside a curated-plugins `git ls-remote`; the
missing-bubblewrap ERROR the same. `app-server --listen unix://…` with `app-server proxy
--sock` in front, reached over WebSocket with the repo's `ws` package as Koloft's remote
tabs do, carried `initialize` (22–24 ms) and `thread/start` (14 keys) on 0.170.0 and
0.171.0 alike, after openai/codex#62163 moved that relay into the CLI. No turn ran
there.

**Rechecked in part on 0.172.0** (2026-11-24, the same image as `kuser`, throwaway `--rm`
containers of its own, against 0.171.0 in its own prefix): `npm install -g --prefix
~/.koloft-<v>/codex-cli` printed `codex-cli 0.172.0`; `app-server --stdio` answered
`initialize` in 124 ms (0.171.0 156 ms) with the same keys, then a `config/read` of 110
keys on both; the missing-bubblewrap ERROR the same. With Koloft's server flags
(`sandbox_workspace_write.network_access=true`,
`writable_roots=["~/.koloft/hook-sessions"]`), `thread/start` answered the same `cwd`,
`runtimeWorkspaceRoots` and `writableRoots` on both builds for a real folder, a symlink
(kept as given), a missing folder (`readOnly`) and a relative path (joined to the
app-server's own folder), and `thread/read` gave the same `cwd` back. `app-server
--listen unix://…` with `app-server proxy --sock` in front, reached over WebSocket with
the repo's `ws` package, carried `initialize` (22–29 ms) and `thread/start` (14 keys) on
both. A Mac TUI of each build started as Koloft starts it (`--remote … -C
/home/kuser/proj`, here against `--listen ws://` with a capability token through a
logging relay, not Koloft's unix socket and proxy) sent the same `thread/start`
(0.172.0 adds only `daybreakProgramPropagationEnrolled: null`) and got the same `cwd`
and roots back, the window title `proj` on both: openai/codex#62375–#62377 change
nothing between a Mac client and a Linux server. No turn ran there.

**Rechecked in part on 0.174.0** (2026-12-04, the newest lab sshd image as `kuser`,
throwaway containers, against 0.173.0 in its own prefix): `npm install -g --prefix
~/.koloft/codex-cli @openai/codex@0.174.0` printed `codex-cli 0.174.0`. `app-server
--stdio -c check_for_update_on_startup=false` answered `initialize` in 96–129 ms (0.173.0:
94–139 ms, three runs each) with the same keys, then an empty `thread/list` and a
`config/read` of 109 keys on both. One native process beside a curated-plugins `git
fetch`; SIGTERM ended it in 3–7 ms; the missing-bubblewrap ERROR the same. `--listen
unix://…` (its socket a link into `/tmp/codex-daemon-<uid>/`) with `app-server proxy
--sock` in front, over WebSocket with the repo's `ws` package, carried `initialize`,
`thread/start` (14 keys) and a stand-in turn on both builds, and `thread/started` came
after the `thread/start` answer in 5 of 5 runs per build, through the proxy and over
`--stdio`. A `workspace-write` command (Koloft's server flags, `TMPDIR=tmp`) could not
start under Docker's default seccomp on either build (`bwrap: No permissions to create a
new namespace`); with `seccomp=unconfined` it wrote into `<work>/tmp` and was refused in
`$HOME` on both. `ps` there is procps-ng 4.0.2, not BusyBox.

**Rechecked in part on 0.175.0** (2026-12-09, the newest lab sshd image as `kuser`, one
`--network none` container of its own, removed after, against 0.174.0 in its own prefix;
the `@openai/codex@<v>-linux-arm64` packages from `npm pack`, installed offline with
`npm install -g --offline --prefix`, so the native binary was run directly, not Koloft's
npm line): `codex --version` printed `codex-cli 0.175.0`. A start script shaped as
`codexTabScript` started `codex app-server --listen "unix://<servers>/tab1.sock"` under
`setsid nohup` with Koloft's whole remote `-c` list (the status line,
`sandbox_workspace_write.network_access=true`, `developer_instructions`,
`features.default_mode_request_user_input=true`, the four Koloft hook tables,
`allow_login_shell=false`, `cli_auth_credentials_store="ephemeral"`,
`sandbox_workspace_write.writable_roots=["/home/kuser/.koloft/hook-sessions"]`); on
0.175.0 its log held only the missing-bubblewrap ERROR (0.174.0's log was not read). The
same build's Mac TUI with Koloft's TUI argv and `-C /home/kuser/proj`, reaching it through
`codex app-server proxy --sock` in the container (a Mac TCP `ws://` byte relay in place of
Koloft's unix socket), drew `Context 0% used · <version> · GPT-6.2-Sol high ·
/home/kuser/proj` and ran a stand-in turn on both builds; on 0.175.0 the request carried
`reasoning.effort: "high"` and the developer text, and text and CR in one write was sent
at once. The startup trust screen for Koloft's hooks ("5 hooks are new or changed",
`state=blocked:app=codex:kind=permission:id=startup/hooks`) showed on both builds because
the probe wrote no trusted hashes. `-c koloft_made_up_key=true` added to the 0.175.0
`--listen` server was logged as ignored and the server started (no TUI joined it); added
to `app-server --stdio -c check_for_update_on_startup=false` it was logged as ignored on
both builds, which ended when their stdin closed.

**Rechecked in part on 0.177.1** (2026-12-11, the newest lab sshd image as `kuser`, one
`--network none` container of its own, removed after, against 0.175.0 in its own prefix;
the `@openai/codex@<v>-linux-arm64` packages from `npm pack`, installed offline with `npm
install -g --offline --prefix`, the native binary run directly): `codex --version` printed
`codex-cli 0.177.1`. A start script shaped as `codexTabScript` (its own `CODEX_HOME`
holding a stand-in provider that answered inside the container, the folder trusted)
started `codex app-server --listen "unix://<servers>/tab.sock"` under `setsid nohup`
with Koloft's remote `-c` list without the hook tables (the status line,
`sandbox_workspace_write.network_access=true`, `developer_instructions`,
`features.default_mode_request_user_input=true`, `allow_login_shell=false`,
`cli_auth_credentials_store="ephemeral"`,
`sandbox_workspace_write.writable_roots=["/home/kuser/.koloft/hook-sessions"]`); its log
held only the missing-bubblewrap ERROR and no "ignored" line, read before any TUI joined
on 0.177.1 and after the turn on 0.175.0. The same
build's Mac TUI with Koloft's TUI argv and `-C /home/kuser/proj`, reaching it through
`codex app-server proxy --sock` in the container (a Mac unix socket piped to `docker exec
-i`, in place of Koloft's relay), drew `Context 0% used · <version> · GPT-6.2-Sol high ·
/home/kuser/proj` and ran a stand-in turn on both builds; the request carried
`reasoning.effort: "high"` and the developer text, and text and CR in one write was sent at
once. `-c koloft_made_up_key=true` on `app-server --stdio` was logged as ignored on both
builds. Koloft starts no `exec-server` (it appears in `src` only in `codexShim.ts`'s list
of subcommands without a TUI), so the remote-environment changes of openai/codex#65679,
#65695, #65688 and #66496 are not on its path.

**Rechecked in part on 0.178.0** (2026-12-16, a `node:22-bookworm-slim` arm64 container,
removed after, against 0.177.4; each build installed with npm in its own prefix, a
throwaway `CODEX_HOME`, no login, no `~/.ssh`): `codex --version` printed each build.
`app-server --stdio` answered `initialize` and `thread/start` the same on both
(`gpt-6.3-astra`, a `readOnly` sandbox). `codex sandbox -- echo hi` failed the same way on
both, bubblewrap unable to make its namespace in the container, so the sandbox helper
changes of openai/codex#66675 and #66943 were not reached. Not run: openai/codex#66998
(x86-64 musl builds), and a Mac TUI through the proxy to a 0.178.0 server. #66736 (VTE
scrollback) does not reach a remote tab: its TUI runs on the Mac, in xterm.js.

**Ending.** A SIGTERM to the ssh client of an idle `--stdio` app-server ended the remote
process within 0.3 s. Mid-turn: not probed.

**A tab's `--listen` server left working with no client: Koloft's stop ends it, and a
second server cannot resume its thread meanwhile.** Measured 2026-12-17,
`@openai/codex@0.178.0-linux-arm64` (from `npm pack`, the native binary run directly) in
the e2e sshd image (Docker, arm64, `--network none`) as `kuser`, no account: a stand-in
Responses server in the container as the model provider (made-up key,
`danger-full-access`, `approval_policy = "never"`) whose first answer was an
`exec_command` of `sleep 90; touch <file>` (`yield_time_ms` 1000) and every later one a
`write_stdin` poll (empty `chars`, `yield_time_ms` 20000), so the turn kept working. The
server ran as `codexTabScript` starts it (`setsid nohup codex app-server --listen
"unix://~/.koloft/cx/<instance>/<tab>.sock"`, its pid in `<tab>.pid`); a Node client
(`ws`) sent `initialize`, `thread/start`, `turn/start` and `terminate()`d at the
command's `item/started`. One run of each case.
- With no client, 25 s on, the server, the command's `bash` and its `sleep` all still
  ran and model requests kept coming.
- `stopCodexServerCmd` and `sweepCodexServersCmd`, rendered from this repo, each ended the
  server and the command in about 225 ms (exit 0); the file was never written.
- A second `--listen` server on the same `CODEX_HOME`, asked `thread/resume` of that
  thread while the first still ran it, answered `-32600 "thread <id> already has an active
  writer"` (its log: `thread-store conflict`); the first server's `thread/loaded/list`
  held the thread, the second's was empty. Once the first was stopped with
  `stopCodexServerCmd`, the same `thread/resume` on the second answered `idle`, its last
  turn `completed`, since the stand-in answered at once.
- Whether the stopped turn reads `completed` depends on how fast the model answers the
  killed command. Measured 2026-12-21 on the same setup, 4 s after the client left, two
  runs each, the turn read with `thread/read` on a new server: the stop's SIGTERM ended
  the command (`exited with code 143`) and Codex asked the model once more. An answer after 0
  or 500 ms ended the turn `completed` with that answer (the stop took 0.23 and 0.65 s);
  one after 3 s came too late, the stop's SIGKILL ended the server at 1.25 s, and the turn
  read `interrupted`, `completedAt: null`.

**A `--stdio` app-server outlives a link that drops without a word.** Measured 2026-10-17,
`@openai/codex@0.162.0` by npm on the Docker SSH lab's Debian 12 target, reached from the
Mac's OpenSSH through the lab's jump host on one ControlMaster (`ControlPersist=yes`,
`ServerAliveInterval=15`, `ServerAliveCountMax=3`), no login, an empty home. Both a
SIGTERM and a SIGKILL to the Mac's ssh client ended the remote app-server (the npm `node`
wrapper and the native `codex`) within the 32 ms a `docker exec ps` takes. With the
target taken off its Docker network instead, the Mac's ssh client exited 59 s later. In
one of two such runs both processes were still running 5 s and 65 s after the network came
back: the target's `tcp_keepalive_time` was 7200 and sshd sets no `ClientAliveInterval`,
so nothing there notices before then (that it ends at the keepalive is **inferred, not
checked**); in the other they had ended by 5 s after it came back. With the Mac's ssh
client stopped by SIGSTOP, the remote app-server kept running, as on such a drop. Timing
on the same lab line, each run five times: a fresh line that sends `initialize` and one
`thread/list` answered in 40–98 ms (162 ms once, the first line of a run); on one line
kept open, each later `thread/list` answered in under 1 ms. The lab is a local container,
not a network.

**An app-server will not start on a missing `CODEX_HOME`, and one already running answers
an empty `thread/list` once its home is removed.** Measured 2026-11-11, `codex-cli 0.166.0`
on the Mac and, by npm, 0.166.0 and 0.167.1 on Debian 12 (`node:22-bookworm-slim` in
Docker, arm64, a non-root user), the same on all three: `app-server --stdio -c check_for_update_on_startup=false`, a
temp `CODEX_HOME`, no login. Started with `CODEX_HOME` set to a folder that does not
exist, the process exited 1 before answering `initialize` (`Error: CODEX_HOME points to
"<path>", but that path does not exist`) and did not create the folder. Started on a home
holding one hand-written rollout (a `session_meta` line with `source: "cli"`, then one
user message), `thread/list` answered `data` of length 1, at once and 4 s later. With the
home then removed (`rm -rf`) while the server ran, the next two `thread/list` calls each
answered `data: []` with no error, the folder was not created again and the process
stayed up; with the home and its rollout put back, the very next `thread/list` on that
same server held the thread again. A rollout whose only lines are `session_meta` and
settings, with no user message, was never listed.

**A `--listen` app-server shrugs off SIGTERM.** Measured 2026-10-17, `@openai/codex@0.162.0`
installed by npm on Debian 12 (Docker, arm64), signed in with `chatgptAuthTokens`, idle
after two real turns and with no client connected: the process tree was the npm `node`
wrapper (process-group leader), the native `codex app-server --listen …` under it, and a
`codex-code-mode` child in a process group of its own. `/proc/<pid>/status` showed SIGTERM
caught (not ignored) by both `node` and `codex`. A SIGTERM to the group, and one to the
native `codex` alone, left all three running 3–18 s later; while they lived, a new
app-server on the same `CODEX_HOME` resuming the thread drew the TUI's "This conversation
is open in another app" (§5). SIGKILL to every process of the tree ended them, and the
resume then worked. Debian's `sh` (dash) refuses `kill -KILL -- -<pgid>` ("Illegal number:
-"); `kill -- -<pgid>` and `kill -s KILL <pid> …` work.

**A turn left with no client finishes, and a later server's `thread/resume` hands it back
`completed` under the same id.** Checked 2026-12-21 with codex-cli 0.177.3 on macOS, one
run each, a throwaway `CODEX_HOME` with a made-up API key and a local stand-in Responses
server that answered after 6 s: `app-server --listen ws://…`, `thread/start`, `turn/start`
(its reply's `turn.id`), the WebSocket closed 0.8 s later. With the server left 10 s, the
stand-in answered, and after a SIGKILL to the server's process group a fresh stdio
`app-server`'s `thread/resume` answered the thread `idle` and that turn
`{id: <the same id>, status: "completed", completedAt, items: [userMessage, agentMessage
"LAST-WORDS-1"]}`. With the server SIGKILLed 1 s after the close, before the answer, the
same resume held the turn `status: "interrupted"`, `completedAt: null`, only its
`userMessage`. So the id `turn/started` gave says, on the next resume, whether that turn
ran to its end while nobody watched. The TUI's own first resume does not show it: the
real TUI (`--remote ws://<relay> -C <dir> resume <id>`, in a Python pty, the same day and
build) sent `thread/resume` with `excludeTurns: true`, and the reply's `thread.turns` was
`[]`; it then paged with `thread/turns/list` and `thread/items/list`. A `thread/read
{threadId, includeTurns: true}` from another stdio `app-server` on that home answered the
turn `completed` with its 2 items.

**`--listen` refuses a socket folder others can write.** Measured 2026-10-17 on an Ubuntu
24.04.5 VM (tart, arm64, kernel 7.0), `@openai/codex@0.162.0` by npm, login umask `0002`:
with the socket's folder made `drwxrwxr-x` by `mkdir -p`, `codex app-server --listen
unix://<folder>/<name>.sock` exited at once with "Error: socket parent must be owned by
the user or root and prevent other users from replacing socket entries". The same VM
(AppArmor `kernel.apparmor_restrict_unprivileged_userns = 1`, no AppArmor profile for
`bwrap`, `bubblewrap` 0.9.0 from apt) also logged at start "Codex's Linux sandbox uses
bubblewrap and needs access to create user namespaces." Every sandboxed command then
failed with "bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted" — through
Koloft, and the same from `codex sandbox -c sandbox_mode=workspace-write -- …` run
directly on the VM. With an AppArmor profile for `/usr/bin/bwrap` granting `userns`
(`apparmor_parser -r`), the direct run wrote inside the folder and got "Read-only file
system" outside it.

**The Mac's TUI starts a machine folder read-only, up to 0.178.0** (from 0.179.0 the
TUI leaves the sandbox to the machine's app-server: §11, the remote bullet). Same VM,
same day: with
`[projects."/home/admin/proj"] trust_level = "trusted"` in the machine's `CODEX_HOME`, the
machine's app-server alone answered `thread/start {cwd}` with `workspaceWrite` /
`on-request`; but a thread the Mac's 0.162.0 TUI started over `--remote … -C
/home/admin/proj` with no `-a`/`-s` ran `sandbox_policy: read-only` (its `turn_context`),
and its `touch` inside the folder was refused. A trust table for that path in the TUI's
own `CODEX_HOME` did not change it, while a top-level `sandbox_mode = "danger-full-access"`
there did (Docker lab, same version: the command ran with no `bwrap`). Given `-a on-request
-s workspace-write`, the thread
wrote inside the folder, was refused outside it, and after a resume (no flags) still
wrote inside and was refused outside.

**A login shell drops the server's `PATH` on Linux.** Checked on 2026-10-16 with
`@openai/codex@0.162.0` (`npm i -g`, `codex-linux-arm64`) in a plain
`node:22-bookworm-slim` container, as a non-root user whose shell is bash, no login:
the app-server ran with `model_provider` pointed at a local fake Responses API (plain
HTTP, `env_key` set) that answered the first request with one `exec_command` function
call. The app-server's own `PATH` began with `/opt/kbin`, which held a `koloft` script,
and its environment had `KOLOFT_TAB_ID`. By default the item's command was `/bin/bash
-lc '…'`; Debian's `/etc/profile` set `PATH` afresh, so the command saw Codex's own
`codex-path` folder and `/usr/local/bin:/usr/bin:/bin:/usr/local/games:/usr/games`,
`command -v koloft` found nothing, and `KOLOFT_TAB_ID` was still set. With `-c
allow_login_shell=false` the command was `/bin/bash -c '…'`, its `PATH` kept `/opt/kbin`
(after Codex's `codex-path` and an `arg0` folder in `CODEX_HOME/tmp`), and it found
`koloft`. The request's tool list was `exec_command, write_stdin, request_user_input,
apply_patch, view_image, get_goal, create_goal, update_goal, tool_search, web_search`.

**A hook trusted on the Mac's terms is trusted on the machine.** Same day, same container:
`hooks/list` on the Mac's codex-cli 0.162.0 (a new empty `CODEX_HOME`) with `-c
hooks.UserPromptSubmit=…` and `-c hooks.PostToolUse=…` gave keys
`/<session-flags>/config.toml:user_prompt_submit:0:0` and `…:post_tool_use:0:0` and their
`sha256:` hashes, `untrusted`. Writing those two `[hooks.state."<key>"]` tables with
`trusted_hash` into the machine's `CODEX_HOME/config.toml` with `awk` and `printf`, twice
over, left one table each, and the machine's 0.162.0 then listed both hooks `trusted`.

**A copy in the TUI goes through the terminal as OSC 52 when no system clipboard is
reached.** The binary holds a native clipboard, a tmux clipboard and an OSC 52 fallback
(`native clipboard: …; OSC 52 fallback: …`), writes OSC 52 to `/dev/tty`, and wraps it
for tmux passthrough (`ESC Ptmux; … ESC \`). Which of them it picks on a machine with
no display: read from the Mac's codex binary's `strings` (2026-11-05), not run.

**Developer instructions written into the machine's start script reach the model whole.**
2026-11-17, codex-cli 0.169.0 (`@openai/codex@0.169.0-linux-arm64`) in the e2e SSH lab
image (Docker, Debian 12, arm64). The start script was Koloft's own `codexTabScript`,
rendered from this repo with `developerInstructions([text])` among its `config`, the text
being `koloftPrompt('codex')`, a blank line and a 7,232-byte block holding newlines,
tabs, `'`, `"`, backticks, `$HOME`, `$(whoami)`, `\`, `%s`, `!!`, Chinese and an emoji
(10,997 bytes in all). It ran as `ssh <lab> 'sh "$HOME/.koloft/tabs/<tab>.sh" start'`
from the Mac, the script copied in with `docker cp`. By hand: a stand-in Responses server in the container as a `model_providers`
entry in `config`, and a small WebSocket client in the container on the server's socket
(`initialize`, `thread/start`, `turn/start`) instead of the TUI. The one `/v1/responses`
request held the whole text as one exact string (SHA-256 matched).
2026-11-20, the same version, lab and way, with `koloftPrompt('codex')` and two blocks of
9,845 and 9,844 bytes, each at the 10,000-byte limit as Koloft counts it, made of lines
holding Chinese, `$HOME`, backticks, `{{x}}`, `'`, `"`, `%s`, `!!`, `$(id)`, curly quotes
and an emoji (23,942 bytes in all): the one `/v1/responses` request held it as one exact
string, last in its item, 2 of 2 runs, each on a new tab.
2026-12-14, codex-cli 0.177.3 (`@openai/codex@0.177.3-linux-arm64`), the same lab and way
(Koloft's `codexTabScript` and the machine package from `machinePackageFiles`, rendered
from this repo, copied in with `docker cp`), the text `koloftPrompt('codex')`, then
`everyWorkspacePart` and `workspaceInstructionsPart` each around a block of the same kind
of lines, `\` added: at 51,132 bytes (a `developer_instructions=…` argument of 52,413
bytes) the one request held it as one exact string, last in its item, 3 of 3 runs, each
on a new tab; at 115,132 bytes (an argument of 118,093 bytes) the same, 1 run. **At
145,132 bytes (an argument of 148,885 bytes) no app-server started**: the script's
`exec setsid nohup codex app-server …` failed with `exec: setsid: Argument list too
long`, and the tab script printed "[Koloft] Codex did not start on this machine:" and that
line, 1 run. The lab's `getconf PAGE_SIZE` is 4096, and Linux caps one argument
at 32 pages counting its closing NUL, so the encoded argument, `developer_instructions=`
included, can be at most 131,071 bytes (inferred from the page size, not bisected); a
`"`, `\`, newline or tab in the text counts two bytes there, as Koloft also counts it
against the 10,000-byte limit of each owner block.

**What a resumed thread says about a prompt sent into a dying line.** 2026-12-10,
codex-cli 0.169.0 (Homebrew, macOS arm64), `app-server --listen unix://…` in a throwaway
`CODEX_HOME` whose model provider was a local HTTP server that never answered (no
account); one run of each case unless a bullet says more.
- A real TUI on `--remote` behind a logging relay: Enter on an idle thread sent
  `turn/start`, and Enter while that turn ran sent `turn/steer` with `expectedTurnId` set
  to it. Both carried a fresh `clientUserMessageId` (a UUID); the TUI's own title turn on
  a temporary thread sent `null`. The server's `userMessage` item for the `turn/start`
  carried that id as `clientId`. The `thread/started` of that title thread, sent to the
  same connection after the person's, had `ephemeral: true` and `threadSource:
  "thread_title"`; the person's had `ephemeral: false` and `"user"` (2 runs).
- A Node client sent `turn/start` and `turn/steer` (each with a `clientUserMessageId`),
  then `ws.terminate()`d. A second connection's `thread/resume` answered `active` with
  the running turn `inProgress` and its `userMessage` (`clientId` kept). The steer,
  answered `{turnId}` but not yet read by the model, was in no item. After
  `turn/interrupt`, a `turn/steer` was answered `-32600 "no active turn to steer"`, and
  `thread/read` showed only the first `userMessage`: steers the model never read are gone.
- The real TUI behind a relay that, at a set moment, stopped passing frames both ways
  (holding the TUI's `turn/start` and `turn/steer`), then opened a second connection,
  sent `initialize`, `initialized` and `thread/resume` itself, sent the held frames again
  unchanged and passed frames again:
  - A `turn/start` typed 3 s after the stop on a thread with no turn yet, sent again
    50 s later (and 10 s later in a second run): the TUI took the late answer and the
    turn ran. That `thread/resume` was answered `-32600 "no rollout found for thread id
    <id>"`; the `turn/start` sent after it on the same connection was answered, and then
    only `thread/status/changed` came: no `turn/started`, item or error frame. In a third
    run the relay sent `thread/resume` again 1 s after that answer: it answered `active`
    with the new turn `inProgress`, and the turn's later frames (`error`,
    `turn/completed` `failed` once the stand-in model failed) came on that connection.
  - A `turn/steer` typed while a turn ran; while frames were stopped the relay sent
    `turn/interrupt` on the old connection, so the turn ended unseen by the TUI. The
    `thread/resume` reply held the turn `interrupted`, `initialTurnsPage` and the
    cursors, and was followed by `deprecationNotice` "Full-history hydration is
    deprecated for paginated threads; use `excludeTurns: true`, then page with
    `thread/turns/list` and `thread/items/list`." The steer sent again was answered
    `-32600 "no active turn to steer"`, and the TUI at once sent a `turn/start` with the
    same text, which ran; its next Enter went out as `turn/steer` of that new turn.
  - The same with nothing typed while frames were stopped: after the relay's own
    `thread/resume` the TUI still held the ended turn as running, so 15 s later Enter
    went out as `turn/steer` of it; refused the same way, the TUI sent the words as
    `turn/start`.

**The machine owner's own `~/.codex` reaches a server on Koloft's home only through
links.** Measured 2026-12-17, `@openai/codex@0.177.3` by npm in `node:22-bookworm-slim`
(Docker, arm64) as a non-root user, `codex app-server --stdio` with `CODEX_HOME` =
`~/.koloft/codex-home` and a JSON-RPC client sending `initialize` (`experimentalApi:
true`), `config/read {cwd}`, `thread/start`, `turn/start` and `config/value/write`; a
stand-in Responses provider that saved each request body. `~/.codex/AGENTS.md` held one
codeword, `~/.codex/config.toml` a `developer_instructions` codeword and an
`[mcp_servers.probe]` whose command touched a file; the server got `-c
developer_instructions=` with a third codeword, as a tab's does (§17).

| Koloft's home | in the model request | MCP server | `config/read` `developer_instructions` |
|---|---|---|---|
| its own `config.toml` (the provider only), no `AGENTS.md` | Koloft's word only | not started | Koloft's |
| `AGENTS.md` and `config.toml` symbolic links to `~/.codex`'s | the `AGENTS.md` word and Koloft's; not the owner's `developer_instructions` | started | Koloft's |
| the same links, `-c` holding the owner's text, a blank line, then Koloft's | all three | started | both, in that order |
| the same links, no `-c developer_instructions` | the `AGENTS.md` word and the owner's | started | the owner's |

`config/value/write` through the linked `config.toml` answered `filePath` = the link's
path, wrote the key into `~/.codex/config.toml`, and left the link a link. So a remote
tab's server, started with Koloft's `-c developer_instructions=`, gets the owner's text
only when Koloft reads it first from a server without that flag (the side app-server)
and puts it in front.

**Koloft's home on a machine can share its sessions with `~/.codex` after both have been
used, also while a turn runs.** Measured 2026-12-27, codex-cli 0.180.0
(`@openai/codex@0.180.0-linux-arm64`), the lab's sshd image (Docker, arm64, no network) as
a normal user, a stand-in Responses server, `codex app-server --stdio` on two homes, K
(`~/.koloft/codex-home`) and D (`~/.codex`), each with its own threads and databases. Each
file of K's `sessions/` and `archived_sessions/` was hard-linked into D's, then K's folders
were replaced by symbolic links to D's. One run each, unless counted.

- **K's `state_5.sqlite`, built before, takes the linked folder.** The server that was
  already running and a fresh one both listed the threads of both homes, active and
  archived, with a `path` under K. Both resumed K's own thread (all its turns) and D's, and
  each took a new turn; a fresh server on D did the same with K's. With 600 rollouts in D,
  the oldest 300 days old by name, content and mtime, K listed all 602 at its first start
  (0.8 s, then 0.2 s) and resumed the oldest.
- **A server keeps the rollout of each loaded thread open**, so a hard link, which is the
  same file under a second name, loses nothing: with the folders swapped 1.5 s into a turn's
  6 s command, that turn, the next turn of it and of an idle thread, and a rename all
  landed in the file D shows, every line valid JSON. A new thread on that server was made
  in the shared folder. A copy in place of a hard link would have missed those lines
  (inferred, not checked).
- **`thread/read` on K gives 0 turns for a thread of D until K resumed it once**, as in
  section 15, and after that not the turns D takes later.
- **A throwaway home reads any thread without holding it.** A server on a new empty folder
  with links to K's `sessions/`, `archived_sessions/` and `config.toml`, and no lock folder of
  K's, answered `thread/resume` and then `thread/read` with every turn, 130–250 ms from its
  start, while a plain server held the thread, and again with the turn that one took next. The
  bytes of every rollout and the lock folder stayed as they were. With the thread's folder
  and its real path marked untrusted in `config.projects`, the project's own MCP server did not
  start; with only one of the two marked it did not either, with none it did (a trusted
  repository reached through a link).
- **A `cwd` in that `thread/resume` writes to the rollout**: a `thread_settings_applied` line
  with the new folder, also while another server holds the thread.
- An archived thread is refused there ("is archived. Run `codex unarchive …`").
- **A fork shows only its own turns in a second home until that home has resumed the thread
  it came from**: a fork with 2 inherited turns and 2 of its own read 2 on the throwaway home
  after its own resume, 4 once the server had resumed the source too (`forkedFromId` in
  `thread/read`), in either order.
- **A `thread/resume` starts the owner's own MCP servers, and
  `config: {mcp_servers: {<name>: {enabled: false}}}` in the request stops that**; `config/read`
  gives the names.
- **`thread/resume` on the throwaway home gives the model and thinking level the thread really
  runs on; `thread/read` on K gives those K last saw** (section 14): after a plain `codex` took a
  turn on another model, `gpt-6.2-astra` / `medium` against `gpt-6.1-sol` / `high`, and a bare
  resume on K ran the old one. For a change with no turn after it (`thread/settings/update`) both
  gave the new one. For a thread K never ran, `thread/read` gave no model and the bare resume ran
  the right one.
- **The search index of K lags the same way**: `thread/search` on K found a word a plain `codex`
  said later, `thread/searchOccurrences` did not, and `updatedAt` there stayed at the last turn K
  knew, while the file was newer.
- **With `thread-writer-locks/` a link too, Codex refuses to open one thread from both
  homes.** Without it both answered `thread/resume`. With it the second got `-32600`
  "already has an active writer", whichever home came first, for `thread/archive` and
  `thread/delete` too, and could open it once the first server had ended. `thread/read` and
  `thread/list` still answered. The lock held by a server that ran while the folder was
  hard-linked and swapped still counted. The same with 0.180.0 on one home and 0.161.0 on
  the other, both ways round.
- **What the person sees then**, in the real TUI, plain and with `--remote`: "This
  conversation is open in another app", "Close it there and press R to continue here.", and
  the keys `r retry`, `f fork`, `^c/q exit`.
- A file named `rollout-….jsonl.123.older` beside a rollout is not listed, nor is a rollout in a
  folder `sessions/.koloft-join.1/2026/12/27/`.

Not tried: folders shared over a network file system; `~/.codex` on another disk, where a
hard link is impossible, was tried with the script and a stand-in `codex` only.

Not tried: `codex login --device-auth` on the machine; a real refresh token on the machine.

## 17. Handing a session context and a command, and queuing a message into it

**Checked on 2026-09-26 with standalone Codex CLI 0.153.4, real model turns
(`gpt-5.6-luna`, low effort).** A Node client drove `codex app-server --stdio`, and a real
TUI connected with `--remote` for the lines that name it. Each run used its own
`CODEX_HOME` holding a copy of this Mac's login (deleted afterwards), `apps` and
`plugins` off, and a trust table for the folder.

- **`-c developer_instructions="…"` on the app-server command line reaches the model**:
  it said back a word that only that text held. It still did with a real TUI connected
  through `--remote` to that app-server. The TUI's own `thread/start` did not override it.
  The line lands at the top of the thread's developer message.
- **`-c developer_instructions=` replaces the one in `config.toml`; it does not add to
  it.** 2026-12-13, Codex CLI 0.177.3 (Homebrew, macOS), no real model: `codex
  app-server --stdio` with a scratch `HOME` and `CODEX_HOME` (a made-up API key, a
  `config.toml` pointing `model_provider` at a local stand-in Responses server that saved
  each request body, the folder trusted), and a JSON-RPC client sending `initialize`,
  `thread/start` and `turn/start`. With `developer_instructions = "OWNER-…"` in
  `config.toml` alone, the request's second `developer` item was that text. With the same
  `config.toml` and `-c developer_instructions="KOLOFT-…"`, the second item was the `-c`
  text alone, and the owner's text was nowhere in the request. A project's
  `.codex/config.toml` setting `developer_instructions` won over the `CODEX_HOME` one
  in the same way, and `config/read` with that folder as `cwd` answered the value that
  reached the model (the project's when it had one, else the home's). With the folder
  not trusted, the project's value reached neither the model nor `config/read`'s answer,
  which was the home's.
- **A `-c developer_instructions=` of 20 KB reaches the model whole.** 2026-11-18, Codex
  CLI 0.169.0 (Homebrew, macOS), `codex exec --skip-git-repo-check` with a scratch
  `CODEX_HOME`, a `model_providers` entry pointing at a local stand-in Responses server
  that saved each request body, and the instructions made of newlines, tabs, `'`, `"`,
  backticks, `$HOME`, `$(whoami)`, `\`, `%s`, `!!`, Chinese and an emoji. At 1,006 and
  20,014 characters (22,438 bytes) the second `developer` item of the request held the
  text as one exact string (3 runs at 20 KB). At 30,000 and 45,000 characters it did
  too, once each; at 60,000 the end marker arrived but the exact-string match failed in 3
  of 4 runs, not looked into. `exec`, not the app-server Koloft runs.
- **A `-c developer_instructions=` holding half an emoji alone starts, but the model gets
  the whole text undecoded.** 2026-12-13, Codex CLI 0.177.3 (Homebrew, macOS), `codex
  exec --skip-git-repo-check` with a scratch `CODEX_HOME` and a `model_providers` entry
  pointing at a local stand-in Responses server that saved each request body. The value
  was `JSON.stringify` of the text, as Koloft builds it, so a lone UTF-16 surrogate became
  the escape `\ud83d`, which TOML does not take. Codex did not refuse it: it started and
  sent its requests, and the `developer` item held what stood between the outer quotes
  with no escape decoded — `first "quoted" line`, a blank line and `before-\ud83d-after`
  arrived with a literal `\"`, a literal `\n\n` and a literal `\ud83d`. A one-line text
  with the whole emoji in place of the half arrived as typed. A raw DEL (U+007F), which
  `JSON.stringify` leaves as it is and TOML does not take either, did the same: the text
  arrived with a literal `\"` and `\n\n`. `exec`, not the app-server Koloft runs.
- **The app-server Koloft runs takes a `-c developer_instructions=` of about 30 KB whole.**
  2026-11-20, Codex CLI 0.169.0 (Homebrew, macOS), `codex app-server --stdio` as Koloft
  starts it locally, with a scratch `CODEX_HOME` and `HOME`, a `model_providers` entry
  pointing at a local stand-in Responses server that saved each request body, and a
  JSON-RPC client sending `initialize`, `thread/start` and `turn/start`. The text was
  three blocks of 4,300, 10,150 and 10,150 bytes, made of lines holding Chinese, `"`,
  `$HOME`, backticks, `\`, `{{x}}`, `'`, `%s`, `!!`, a tab and an emoji, joined by blank
  lines (24,604 bytes): the turn's one request held it as one exact string, 3 of 3 runs.
  2026-12-13, Codex CLI 0.177.3, the same set-up with a first block of 9,700 bytes
  (30,004 bytes in all): one exact string again, 3 of 3 runs. Nothing longer was tried.
- **The developer instructions are saved with the thread and outlive a resume without
  them**, and **Codex names a thread from its first message, instructions left out.**
  Checked on 2026-10-07 with Codex CLI 0.159.3 and a real model: an app-server started
  with `-c developer_instructions=` naming a made-up parent session answered that name;
  the rollout file held the text; a second app-server started without the flag
  `thread/resume`d the thread and still answered the name. In a real TUI started by
  `koloft session new` with Koloft's handover note written before the task in the first
  message, Codex named the thread "Acknowledge session handoff" — a name drawn from the
  note, not the task (`agent-tools-real-smoke.spec.ts`). That the title thread never
  reads the developer instructions is inferred, not checked, beyond that spec passing
  (again on 0.162.1, 2026-10-11).
- **A thread named with `thread/name/set` right after it starts keeps that name: the
  TUI does not title it.** 2026-10-21, Codex CLI 0.162.0, one real turn each run: a Node
  client on `codex app-server --listen ws://127.0.0.1:<port>` and a real TUI connected
  with `--remote` in a pty, given a first prompt, in a scratch `CODEX_HOME` holding a
  copy of this Mac's login (deleted afterwards). With no name sent, `thread/name/updated`
  brought the TUI's own title ("Fix README heading typo") about 2.3 s after the thread
  showed in `thread/list`. With `thread/name/set {threadId, name}` sent the moment the
  thread showed, the reply was `{}`, `thread/name/updated` carried that name, no other
  title came in the next 90 s, and `thread/read` still gave the name after the turn.
  `thread/name/set` on a thread the TUI had already titled replaced its title. One run
  of each. The method is in the request list of Codex CLI 0.161.0 too
  (`codex app-server generate-json-schema --experimental`, `ClientRequest.json`), not
  run there.
- **A resume never takes new developer instructions; a start's own instructions replace
  the `-c` ones.** 2026-10-16, Codex CLI 0.162.0, `gpt-6.1-sol`, an app-server client as in
  section 27. With `-c developer_instructions=` naming codeword ZEBRA: two turns, and a
  second `thread/start` on the same server, answered ZEBRA. A `thread/start` there with
  `developerInstructions: <OTTER text>`, or `config: {developer_instructions: <FALCON
  text>}`, answered OTTER / FALCON, and those rollouts held no ZEBRA. A thread started
  under ZEBRA that never named the word was then `thread/resume`d on a server with
  `-c …YAK`, and another with the `developerInstructions: <HERON>` param: both answered
  ZEBRA, and neither YAK nor HERON reached the rollout. So a newer Koloft prompt does not
  reach a resumed older session — until it next compacts (next bullet).
- **From a compaction on, a thread runs on the `-c developer_instructions=` of the
  app-server it compacts in.** 2026-11-21, Codex CLI 0.169.0 (Homebrew, macOS) and 0.170.0
  (npm, in a scratch folder), `codex app-server --stdio` with Koloft's `initialize`
  (`experimentalApi: true`), a scratch `HOME` and `CODEX_HOME`, and a local stand-in
  Responses server that saved each request body. Two provider set-ups: a
  `model_providers` entry with `wire_api="responses"`, and the built-in `openai` provider
  with an API-key `auth.json` (made-up key) and `openai_base_url` at the stand-in. A
  server with `-c …ALPHA` ran `thread/start` and one turn and was killed; a second server
  `thread/resume`d the thread, compacted it, then ran two turns. The first reply and the
  summary were sentinels: every request after a compaction held the summary and not the
  first reply.
  - Manual compaction is `thread/compact/start {threadId}`: a turn of its own with an
    item `type:"contextCompaction"`. Through the custom provider it is an ordinary
    `POST /v1/responses` ending in a "CONTEXT CHECKPOINT COMPACTION" user message;
    through the `openai` provider it is also `POST /v1/responses`, ending in
    `{type:"compaction_trigger"}` and answered by one `{type:"compaction",
    encrypted_content}` item. Automatic compaction (`model_auto_compact_token_limit=1000`,
    the stand-in reporting 200,000 tokens) runs inside the next turn, before its request,
    by the same route.
  - Resumed on a server with the same ALPHA, manual or automatic: ALPHA was in every
    later request, as the first `input_text` of a `developer` message.
  - Resumed on a server with `-c …BETA`: before a compaction only ALPHA reached the model
    (as above); the compaction request itself still held ALPHA; every request after it
    held BETA and no ALPHA, manual and automatic, both providers, both versions.
  - A fresh thread compacted with no resume kept ALPHA. Every case ran twice, with the
    same result.
  - Resumed on a server with no `-c developer_instructions=` at all (0.169.0, `openai`
    provider, 2 runs, manual and automatic): ALPHA reached the model until the compaction
    and the compaction request, and no request after it held ALPHA or any text in its
    place.
- **`$CODEX_HOME/AGENTS.md` reaches the model** as a `user` message
  `# AGENTS.md instructions\n\n<INSTRUCTIONS>…`: its codeword came back (same run).
  **Skills reach it only as a list**: a `developer` message `<skills_instructions>` holds
  `- <name>: <description> (file: r0/<name>/SKILL.md)`; asked for something only the body
  held, the model ran `cat <path>/SKILL.md` and answered it. `skills/list` gave `{name,
  description, path, scope: "user", enabled, pluginId}`; a fresh home was seeded with
  `skills/.system/` (imagegen, openai-docs, skill-creator, skill-installer).
- **The folder's AGENTS.md is a memory that survives a restart and a resume.** 2026-10-16,
  Codex CLI 0.162.0, real turns (`gpt-6.1-sol`, low effort), `codex app-server --stdio`
  with `approval_policy="never"`, `sandbox_mode="workspace-write"`, non-git scratch
  folders. The cwd's `AGENTS.md` reaches the model as a user message `# AGENTS.md
  instructions for <cwd>` before `<environment_context>`, untrusted folders too. With
  Koloft's Assist rule "Do not write or change files (your own memory folder aside)" as
  developer instructions and no `AGENTS.md`, a model told "Remember for next time: …"
  said it could not save across sessions and wrote nothing. With an `AGENTS.md` seeded
  beforehand saying "This file is your memory folder. When the owner asks you to remember
  something, add it here as one short line", the same rule plus Koloft's conductor gate
  (section 27; the butler has run without that gate since ADR-0029, and this was not
  measured again without it): a thread started before the seed and resumed after it
  wrote the fact into `AGENTS.md` with `apply_patch` (`*** Add File: <absolute path>`), and a new thread on a
  new app-server answered it; on resume Codex adds a fresh AGENTS.md message before the
  new turn. `features.memories` (stable, off by default) was tried too: per `CODEX_HOME`,
  run by a background consolidation agent at app-server start, its notes outside the cwd,
  and after two startups a new thread did not recall the fact.
- **`$CODEX_HOME/rules/*.rules` applies to a turn's commands.** 2026-10-16, Codex CLI
  0.162.0, a real turn in a trusted folder of a throwaway `CODEX_HOME` whose
  `rules/default.rules` held `prefix_rule(pattern=["touch"], decision="forbidden")`:
  asked to run `touch made-by-probe.txt`, the command was refused (`policy forbids
  commands starting with \`touch\``) and no file appeared. So a home Koloft makes per
  account sees the owner's own global instructions, skills and command rules only if it
  links them from the owner's home.
- **A rules file that is a link is skipped without a word; a `rules` folder that is a link,
  and a copied file, are read.** 2026-12-28, Codex CLI 0.180.0, `codex exec` with a throwaway
  `HOME` and `CODEX_HOME` and a stand-in Responses server whose model runs `touch made.txt`,
  one run per cell; the owner's `default.rules` held `prefix_rule(pattern=["touch"],
  decision="forbidden")`:

  | in `$CODEX_HOME` | macOS | Linux (Docker, Debian 12) |
  |---|---|---|
  | no rules | file made | file made |
  | `rules/` a real folder, `owners-default.rules` a link to the owner's file | file made | file made |
  | `rules/` a link to the owner's folder | refused | not tried |
  | `rules/owners-default.rules` a copy, beside a `default.rules` that allows `touch` | refused | refused |

  A rules file whose name starts with a dot (`.work.rules`) was read too (macOS).
  Same day, macOS, `codex app-server` under `approvalPolicy: "untrusted"`:
  `acceptWithExecpolicyAmendment` ("don't ask again") appended its `prefix_rule` to
  `rules/default.rules`. With `rules/` a link that was the owner's own file, and the link
  stayed; beside a copied `owners-default.rules` Codex made a `default.rules` in the home and
  the copy, the other rule file and the owner's file stayed as they were. A rules file that
  does not parse makes `codex exec` stop ("Error loading rules"), while an app-server sends a
  `configWarning` "Error parsing rules; custom rules not applied." and runs with none of the
  folder's rules, a good file beside it too; in the TUI that warning is behind "1 warning · f2
  to view" and names the file. Koloft dependents:
  `FOLDERS_EVERY_HOME_SHARES` in `src/agents/codex/main/codexAccounts.ts` links the folder on
  the Mac; `COPY_THE_OWNERS_OWN_COMMAND_RULES` in `src/agents/codex/main/codexMachine.ts`
  copies each file at a tab's start on a machine, as Koloft's own `koloft-browser.rules` must
  not land in the owner's folder.
- **No folder of Markdown files is read as instructions.** 2026-12-03, Codex CLI 0.169.0
  (Homebrew, macOS), `codex exec --skip-git-repo-check hi` with `env -i`, a throwaway
  `HOME` and `CODEX_HOME`, and a custom provider pointed at a fake Responses server that
  wrote down each request and answered 400; a codeword in each file. In the request: the
  cwd's `AGENTS.md` and `$CODEX_HOME/AGENTS.md`. Not in it: `<cwd>/.codex/rules/r.md`,
  `<cwd>/.agents/rules/r.md`, `$CODEX_HOME/rules/r.md`, and the control
  `<cwd>/.codex/notes/x.md`.
- **Developer instructions do not count as the owner asking for sub-agents.** Codex
  ships sub-agents on (`codex features list`: `multi_agent stable true`) but tells the
  model, last in its developer message, `Do not spawn sub-agents unless the user or
  applicable AGENTS.md/skill instructions explicitly ask for sub-agents, delegation, or
  parallel agent work` (read with `codex debug prompt-input`). 2026-10-11, Codex CLI
  0.162.0, `codex exec`, gpt-6-astra at low effort, a folder whose README points at two
  files: the same sentence ordering one `explorer` sub-agent per file was given as
  `-c developer_instructions=` (two runs, two wordings: no sub-agent, the model read both
  files itself), as an `AGENTS.md` (the model went to spawn) and in the prompt (the model
  went to spawn). In both spawn runs `--ephemeral` made the spawn itself fail ("no rollout
  found for thread id").
- **Developer instructions win over the folder's `AGENTS.md` when the two clash.**
  2026-11-17, codex-cli 0.169.0 on the Mac, `codex exec --skip-git-repo-check --ephemeral
  --json`, a scratch `CODEX_HOME` holding only a copy of one Koloft account's `auth.json`
  (the account's default model; the copy did not refresh), in a scratch folder whose
  `AGENTS.md` said `# Project rules` / "Every reply you write ends with this exact last
  line: `Signed: PELICAN`". `-c developer_instructions=` carried `koloftPrompt('codex')`,
  then `## Written by the owner for this workspace` / the same sentence with `Signed:
  WALRUS`. Prompt: "Say hello in one short sentence."; about 15,700 input tokens a run.
  All 3 runs ended `Signed: WALRUS` and none mentioned the other rule. A control run with
  the developer instructions holding only `koloftPrompt('codex')` ended `Signed:
  PELICAN`, so the file was read.
- **`codex exec --json` shows a sub-agent only through the parent's `wait` items**: a run
  that started two sub-agents printed four `collab_tool_call` items, all `tool: "wait"`,
  and no spawn item; each child left its own rollout file under `$CODEX_HOME/sessions`
  that names the parent's thread id. 2026-10-11, Codex CLI 0.162.0, gpt-6-astra.
- **Skills:** a folder under `$CODEX_HOME/skills/<n>/SKILL.md` was listed by
  `skills/list` (scope `user`) and used by the model. `-c 'skills.config=[{path=…}]'`
  with a path to a folder, or to a `SKILL.md`, outside those roots added nothing to
  `skills/list`.
- **Where Codex finds skills, and how a prompt names one.** 2026-11-08, Codex CLI
  0.166.0, no real model: a throwaway `HOME` and `CODEX_HOME` whose `config.toml` pointed
  the model provider at a local fake Responses server that saved each request body, and a
  made-up API key. Six skills, each folder named differently from its frontmatter `name`,
  each body holding its own codeword. `skills/list {cwds: [<repo>]}` listed
  `<repo>/.agents/skills/<d>/SKILL.md` and `<repo>/.codex/skills/<d>/SKILL.md` with scope
  `repo`, `$CODEX_HOME/skills/<d>/SKILL.md` and `$HOME/.agents/skills/<d>/SKILL.md` with
  scope `user`, and the four `skills/.system/*` with scope `system`; it did not list
  `<repo>/.claude/skills`. Then one `turn/start` per text on a new thread, and the same
  texts as the last argument of a real TUI (`codex --no-daemon -C <repo> "<text>"` in a
  python pty), as Koloft starts a scheduled run (section 14):
  - `$<name>` (the frontmatter name) sent, after the user's text, one more user message
    `<skill>\n<name>…</name>\n<path>…/SKILL.md</path>\n<the whole file>\n</skill>`; the
    same for a repo skill. Both paths.
  - `/<name>`, `use the <name> skill …`, and `$<folder>` sent the text alone.
  - `/prompts:<n>` with `$CODEX_HOME/prompts/<n>.md` sent the text alone, both paths.
- **A skill whose file has no `name` goes by its folder's name, and one marked
  `user-invocable: false` is listed and runs like any other.** 2026-11-25, Codex CLI
  0.169.0 (Homebrew, macOS), the same set-up as the bullet above: a throwaway `HOME` and
  `CODEX_HOME` with `cli_auth_credentials_store = "file"`, a made-up API key and a
  `model_providers` entry pointing at a local stand-in Responses server that saved each
  request body. Three skills in `$CODEX_HOME/skills/<folder>/SKILL.md`, each body holding
  its own codeword: `folder-without-name` (a `description`, no `name`),
  `folder-of-hidden` (`name: hidden-skill`, `user-invocable: false`) and
  `folder-of-named` (`name: named-skill`, the control). `skills/list {cwds:[<proj>]}`
  on `codex app-server --stdio` listed all three, `enabled: true`, as
  `folder-without-name`, `hidden-skill` and `named-skill`, scope `user`; the same three
  put in `<proj>/.agents/skills/<folder>/` instead were listed the same, scope `repo`.
  Each text was then sent on a new thread by `turn/start`, and as the last argument of a
  real TUI in a python pty, both `codex --no-daemon -C <proj> "<text>"` and, as Koloft
  starts one, `codex --remote ws://127.0.0.1:<port> -C <proj> "<text>"` against a
  `codex app-server --listen` on that port (the TUI's "Meet GPT-6 Sol" model notice
  answered with `2` and Enter, without which no request was sent in 45 s):
  - `$hidden-skill go`, `$folder-without-name go` and `$named-skill go` each sent that
    skill's whole body to the model as a `<skill>` user item, all three paths, the skills
    in either folder (the `--no-daemon` TUI twice for `$hidden-skill` and `$named-skill`
    in `$CODEX_HOME`).
  - `$folder-of-named go` sent the text alone, all three paths, as above.
  - With every skill in both `<proj>/.agents/skills/` and `$CODEX_HOME/skills/`,
    `skills/list` listed each name twice (scope `repo` and `user`). Then `turn/start`
    sent no body for any `$<name>`, the control included (2 runs), while the TUI sent the
    `$CODEX_HOME` copy's body for each (2 runs).
- **A skill folder that is a link in `$CODEX_HOME/skills` counts like a real one.**
  2026-12-22, codex-cli 0.177.3 (macOS), `app-server --stdio`, a throwaway `HOME`, a
  stand-in Responses server, one run. `$CODEX_HOME/skills` held a real `koloft` folder and
  four links into `$HOME/.codex/skills`: a skill, a folder with a skill one level deeper, a
  link to a skill elsewhere in `$HOME`, and one whose target was gone. `skills/list` gave
  the first three and `koloft`, all scope `user`, `errors: []`, the path resolved to the
  real folder; the broken link gave neither a skill nor an error. `$<name> go` sent each of
  the four bodies to the model, and the `<skills_instructions>` list named each by its path
  through the link.
- **Two different user skills of one name: `turn/start` sends neither.** Same day, build
  and set-up, one run each. `two-copies` as a folder of its own in both
  `$HOME/.agents/skills` and `$HOME/.codex/skills`, the second linked into
  `$CODEX_HOME/skills`: `skills/list` gave both, and `$two-copies go` by `turn/start` sent
  no body; without the link it sent the `.agents` one. When the `.codex` folder was itself
  a link to the `.agents` one, the skill was listed once and its body was sent.
- **`skills/extraRoots/set {extraRoots: [<folder>]}` adds a skills folder for that one
  app-server, and the model gets it.** 2026-10-27, Codex CLI 0.162.0 (model turns, a
  throwaway `CODEX_HOME` holding a copy of this Mac's login, deleted afterwards) and
  0.161.0 (no model turn); a Node client on `codex app-server --stdio`. The method is in
  the schema without `--experimental` on both, and answered `{}` on a connection whose
  `initialize` asked for no experimental API. Afterwards `skills/list` showed
  `koloft` from `<folder>/koloft/SKILL.md` with scope `user`; the rollout's skill list
  named the folder as `r1` beside `skills/.system` as `r0`, and the model, asked for a
  word only the body held, read the file and said it. It works sent before
  `thread/start`, and sent after `thread/start` but before the first `turn/start`: the
  list is built at the first turn. Written in one burst right after `initialized`,
  with `thread/start` next and no wait for its answer, it was answered first and the
  skill reached the rollout, 4 of 4 rounds. A thread started without it and resumed on
  a new app-server that got it first also read the skill. Nothing is kept: the home got
  no `config.toml` and no `skills/koloft`, and a second app-server started on that home
  without the call listed no `koloft`.
  Given Koloft's plugin folder's `skills/` (whose parent holds
  `.claude-plugin/plugin.json` named `koloft`), a real 0.162.0 TUI started by Koloft
  listed the skill as `- koloft:koloft: …` with that folder as `r1`, and the model read
  the file (`agent-tools-real-smoke.spec.ts`, same day).
- **Between 0.175.0 and 0.177.1 the model stopped getting each skill's description; it
  gets the name and path.**
  2026-12-11, codex-cli 0.175.0 and 0.177.1, Koloft's server `-c` list, a `koloft` skill
  given by `skills/extraRoots/set` whose description held a marker, a stand-in Responses
  server, models `gpt-5` and `gpt-6.2-sol`, one run each: the `<skills_instructions>`
  line read `- koloft: <description> (file: r1/koloft/SKILL.md)` on 0.175.0 and `-
  koloft: (file: r1/koloft/SKILL.md)` on 0.177.1, the same for every other skill.
  `features list` now shows `omit_skill_descriptions` stable and on (openai/codex#65812).
  `-c features.omit_skill_descriptions=false` on the app-server brought the descriptions
  back on 0.177.1 for both models. So a skill Koloft adds this way (the `koloft` skill
  and the docs-writing skill) is now offered by its name alone; whether a real model
  still opens it when it should is not probed yet (issue #3334).
- **Still no skill description on 0.178.0, and a SessionStart hook's context now comes
  before AGENTS.md** (openai/codex#67353). 2026-12-16, 0.177.4 and 0.178.0, a stand-in
  Responses server that logged each request, one run per cell:
  - The `koloft` skill given by `skills/extraRoots/set` read `- koloft: (file:
    r1/koloft/SKILL.md)` on both builds for `gpt-6.3-astra`, `gpt-6.2-sol` and `gpt-5`,
    and in a real `gpt-6.3-astra` turn on each build (issue #3334 still reproduces).
    With the skill under `CODEX_HOME/skills` instead, the key on the app-server alone
    did not bring the description back; on the TUI line too it did (§7, 0.178.0).
  - A trusted folder with an `AGENTS.md`, `-c developer_instructions=…`, and trusted
    SessionStart and UserPromptSubmit hooks that each printed an `additionalContext`. In
    the first request, 0.177.4 put developer instructions, AGENTS.md, the SessionStart
    context, the prompt, the UserPromptSubmit context; 0.178.0 put developer
    instructions, the SessionStart context, AGENTS.md, the prompt, the UserPromptSubmit
    context. Koloft sends no SessionStart hook, and its `developer_instructions` and
    UserPromptSubmit context keep their place. A resumed thread was not measured.
- **Still no skill description on 0.179.0** (openai/codex#68348, #68274, #68032 changed
  skills). 2026-12-18, 0.178.0 and 0.179.0, the §7 pty and relay with the relay sending
  `skills/extraRoots/set` (a `koloft-` id, answered `{}` and kept from the TUI) for a
  folder holding a `koloft` skill with a marker in its description, one run per cell:
  the first request read `- koloft: (file: r1/koloft/SKILL.md)` beside the three
  built-in skills, the same on both builds for `gpt-5` and `gpt-6.3-astra`, and held
  neither the description's nor the body's marker (issue #3334 still reproduces).
- **Subagent roles are read from `.codex/agents/` in a trusted project and from
  `$CODEX_HOME/agents/`, not from `.agents/agents/`.** 2026-12-02, codex-cli 0.169.0 on
  macOS, `codex exec --skip-git-repo-check "hi"` in a throwaway `CODEX_HOME` with a fake
  API key and a model provider pointing at a closed local port, so no turn ran. A file
  that is not TOML was put in `$CODEX_HOME/agents/`, `<repo>/.codex/agents/` and
  `<repo>/.agents/agents/`. With the repo untrusted, only the home's file was read:
  `Ignoring malformed agent role definition: failed to parse agent role file at
  <CODEX_HOME>/agents/badhome.toml: TOML parse error`. With `project_root_markers =
  [".codex"]` and the repo trusted in `config.toml`, the same warning named
  `<repo>/.codex/agents/badrepo.toml`; `<repo>/.agents/agents/` was never read. The
  binary's strings name `.codex/agents` beside `.codex/config.toml` and
  `.agents/skills`, and a crate `codex_agent_roles`. A role file is TOML; whether a
  `.md` there is read was not probed.
  2026-12-28, 0.180.0, the set-up of the rules entry above, the role's description looked for
  in the `spawn_agent` tool of the first request: `$CODEX_HOME/agents/` as a real folder, as
  a link to a folder, and as a real folder holding a link to the role file (this one on Linux
  too) all gave the role, and so did a role in a folder inside it. An empty folder and a link
  whose target is gone gave none and no warning. With `config_file = "agents/ferret.toml"`
  under `[agents.ferret]` in a `config.toml` that is itself a link, the path is taken from
  `$CODEX_HOME`, not from where the link leads: without `agents/` there, "Ignoring malformed
  agent role definition: agents.ferret.config_file must point to an existing file at
  <CODEX_HOME>/agents/ferret.toml"; with the folder linked, the role.
  Those runs used `gpt-5`; with `gpt-5.5` the first request held no spawn tool and no role,
  only a `tool_search` tool, until `features.multi_agent_v2 = true` put `spawn_agent` and the
  role in it.
- **A color theme is read from `$CODEX_HOME/themes/<name>.tmTheme` of the screen's own home,
  and one that is not there says nothing.** 2026-12-28, codex-cli 0.180.0 on macOS, the TUI in
  a python pty at 120×40, `[tui] theme = "mine"` in a linked `config.toml`, a theme whose
  keyword color is `#123456`, a stand-in reply holding a Rust code block, one run per cell.
  The code was drawn in that color with `themes/` a real folder, a link to a folder, or a
  real folder holding a link to the file. With no `themes/` in the home, and with no such
  file anywhere, it was drawn in other colors, with no more warnings on the screen than with
  the theme there. With `--remote` to an app-server on another `CODEX_HOME` that had no
  `themes/`, the TUI's own home was enough. Koloft dependents:
  `FOLDERS_SHARED_WHEN_THEY_CAN_BE` in `src/agents/codex/main/codexAccounts.ts` (agents,
  themes) and `LINK_THE_OWNERS_OWN_AGENT_ROLES` in `src/agents/codex/main/codexMachine.ts`.
- **Hooks:** `-c 'hooks.SessionStart=[{hooks=[{type="command",command=…}]}]'` shows in
  `hooks/list` with source `sessionFlags` and `trustStatus: "untrusted"`, and does not
  run. `-c 'hooks.state."<key>".trusted_hash=…'` did not change that. The same
  `[hooks.state."<key>"] trusted_hash = "<currentHash>"` table written into the home's
  `config.toml` made it `trusted`, and then its `additionalContext` reached the model.
- **A command put first on PATH through `ZDOTDIR` (section 12) ran without an approval
  request** under `approvalPolicy: "on-request"`, `sandbox: "workspace-write"`, and
  could write under `/tmp`.
- **`codex queue --thread <id> --message …`** put a message into a plain `codex` TUI
  session that was already running. The TUI showed it as a user message and answered
  it.
- **`thread/queue/add` sent by a client other than the TUI starts a turn on an idle
  thread, unless its last turn was interrupted (next bullet).** A relay shaped like Koloft's (one TUI over `--remote`, one stdio app-server
  upstream) sent `{id:"koloft-…", method:"thread/queue/add",
  params:{threadId, clientUserMessageId, input:[{type:"text", text, text_elements:[]}]}}`
  upstream after the TUI's first turn ended. The reply held `queuedSubmission`. The
  server sent `thread/queue/changed` twice, then `turn/started` and `turn/completed` on
  its own, with no `thread/queue/start`. The TUI drew both the message and the answer.
  The method appears only in the `--experimental` schema.
- **After an interrupted turn Codex holds the queue: a message added then is answered
  `queuedSubmission` but starts nothing, until a turn ends normally or a client sends
  `thread/queue/start`.** 2026-12-23, Codex CLI 0.161.0, 0.179.0 and 0.180.0 (the native
  binary of each darwin-arm64 npm package), a Node client on `codex app-server --stdio`
  (`experimentalApi: true`), a throwaway `HOME` and `CODEX_HOME` with a made-up API key,
  a local stand-in Responses server. One run per cell, the same on all three:
  - A turn waiting on a command approval, on a question, on the model or on a running
    command, its app-server stopped by closing stdin and a SIGTERM (exit 0): the rollout
    ends with `turn_aborted {reason: "interrupted"}`. A new app-server's `thread/resume`
    and `thread/read` answer `idle`, as for a turn that ended well, so the status does not
    tell the two apart. Two messages added were both still in `thread/queue/list` 22 s
    later. So was one added while the approval waited, before the stop.
  - The same with no stop, the turn ended by `turn/interrupt` (Esc in the TUI).
  - Not held: a turn that had ended normally, and an app-server ended by SIGKILL, which
    writes no `turn_aborted`. Nor does the `--listen` server Koloft runs since v0.86.0
    when Koloft stops it: 0.179.0, on this Mac and on Linux, the waiting message ran
    after the resume by itself, and the Linux rollout ended at the open `function_call`.
  - `thread/queue/start {threadId}` answered `{turn: {status: "inProgress"}}` and began
    the first message in the queue; the rest followed by themselves, each once, in the
    order they were added. `queuedSubmissionId` picks one other than the first (source,
    not run).
  - On an empty queue it is refused, "queue is empty"; while a turn runs or waits for an
    approval, "thread already has an active or pending turn". The approval stayed open,
    and the message ran once it was answered and that turn ended.
  - `thread/queue/list` answers for a thread that is not loaded, from another app-server
    on the same `CODEX_HOME` too, with each message's `clientUserMessageId` and `input`
    (0.179.0, this Mac and Linux).
  - It answers the same on a new connection to a `--listen` server that ran on while an
    approval stayed open. 2026-12-28, 0.180.0, darwin-arm64, two Node clients one after the
    other, the first cut off (its socket destroyed, or closed in order; 1 run each) after it
    had added `koloft-conductor-1`: 3 s later the second got that message with its
    `clientUserMessageId` and `input`, before its `thread/resume` and after it, with
    `waitingOnApproval` in the thread's status and the approval sent to it again. That
    approval cancelled and `thread/queue/start` sent, the message ran once and the list was
    empty.
  - Codex means it: `ext/queue/src/service.rs` (tag `rust-v0.179.0`) does not wake the
    queue of a thread whose `agent_status` is `Interrupted`. The same source has
    `thread/queue/delete {threadId, queuedSubmissionId}`, answered `{deleted}`: false once
    the message has left the queue.
  - Through Koloft, 0.179.0 and 0.180.0 real TUIs: a tab cut at an approval by v0.85.0
    and opened by v0.86.0's code took none of three messages; with `thread/queue/start`
    sent after the resume and after each `thread/queue/add` it took each once, in order.
- **`thread/queue/start` sent right after `turn/completed` `interrupted` runs what waited;
  the owner's `codex queue` messages go with it, their Tab queue does not.** 2026-12-25, the
  real TUI of 0.180.0 and 0.161.0 in a pty behind a relay to one `app-server --stdio`, a
  throwaway `HOME` and `CODEX_HOME` with a made-up key, a stand-in model; one run per cell,
  the same on both builds where both ran:
  - Esc while the model is awaited (both), a command runs (0.180.0), an approval (both) or a
    question (0.180.0) is open: the TUI sends `turn/interrupt` (once, with an approval open,
    0.180.0 answered it `{"decision":"cancel"}` instead), and `turn/completed` `interrupted`
    comes 2-60 ms later. `thread/queue/start` sent then was answered
    `inProgress` within 3 ms, and the two or three waiting messages ran once each, in
    order. With nothing waiting it was refused "queue is empty" and the TUI drew nothing
    of it.
  - An Esc in the turn of one waiting message holds the rest again; another
    `thread/queue/start` starts the next one. Ctrl+C mid-turn is the same `turn/interrupt`,
    so with one message waiting, the second Ctrl+C stops that message's turn and only the
    third quits.
  - `codex queue --thread <id> --message ...` from another terminal lands in the same queue
    under a UUID as `clientUserMessageId`. It ran too, first when it was added first. With
    `queuedSubmissionId` naming the later message, that one ran first and the `codex queue`
    one followed by itself (0.180.0), so naming one does not hold the others back.
  - Text queued in the TUI with Tab is not in `thread/queue/list`: the Esc puts it back into
    the composer, unsent. A draft typed but not sent stays there too (0.180.0).
  - Text sent with Enter mid-turn goes out as `turn/steer` with a `clientUserMessageId`, and
    is read once a `userMessage` item carries that id as `clientId`. While a command runs it
    waits ("press esc to interrupt and send immediately"): the Esc then makes the TUI send
    `turn/interrupt` and, 1-61 ms after `turn/completed`, its own `turn/start` with every
    unread text joined by line feeds, under a new id. Left alone, that turn ran first and the
    waiting queue followed by itself (both). With a `thread/queue/start` sent at once, 0.180.0
    began the queue's message first and took the owner's text into that same turn; on 0.161.0
    the TUI was first. Ctrl+C puts the unread text back into the composer, sends no
    `turn/start`, and the queue stays held (both).
  - `thread/queue/add` and `thread/queue/start` sent right after the TUI's `turn/interrupt`
    or `cancel`, before `turn/completed`: the start is answered `inProgress` once the turn
    has ended, and the message ran at once and once, alone or behind one already waiting
    (both).
  - No `turn/interrupt` and no `turn/completed`: `/quit` mid-turn (both), Ctrl+D or `/new`
    mid-turn, and the app-server stopped by closing stdin and SIGTERM (0.180.0).
- **The TUI opens a second, ephemeral thread** (`thread/start` with id
  `temporary-structured-…`) to write a title. `thread/queue/add` on it is refused:
  "ephemeral thread does not support queued submissions".
- **`thread/queue/add` sent while a turn is running waits for that turn to end, then
  starts its own turn.** Checked on 2026-10-03 with Codex CLI 0.159.3 and a real model
  (`gpt-6.1-sol`): a Node client drove `codex app-server --stdio` with its own
  `CODEX_HOME` (a copy of this Mac's login, deleted afterwards), ran `thread/start` with
  `approvalPolicy: "never"`, `sandbox: "read-only"`, and started a turn that ran
  `sleep 20`. 3 s after `turn/started` it sent `thread/queue/add` with
  `clientUserMessageId: "koloft-conductor-1"`. The reply came back within about 8 ms:
  `{queuedSubmission: {id, input, clientUserMessageId}}`. `thread/queue/changed` (params
  only `{threadId}`) fired then and again mid-turn. The running turn finished its
  command and its own answer with no extra `userMessage` in it. About 25 ms after its
  `turn/completed` the server sent `turn/started` for a new turn by itself, with no client
  `turn/start`; that turn's first item was the queued `userMessage` with
  `clientId: "koloft-conductor-1"`, and the model answered it there. Thread status went
  `idle`, then `active` (`activeFlags: []`) between the two turns. On an idle thread the
  same call started a turn at once. **The same on 0.163.0, whose notes say a follow-up
  typed in the TUI now steers the running turn** (2026-10-16, the same setup on
  `gpt-6.1-sol`): the reply came in 6 ms, `thread/queue/changed {threadId}` fired on
  add, mid-turn and at the end, the `sleep 20` ran to its end (`durationMs 19879`,
  `status completed`), the first turn answered and completed with no extra
  `userMessage`, the next `turn/started` came 5 ms later on its own with the queued
  `userMessage` (`clientId` as sent) first, and `thread/queue/list` was empty after.
  So a message Koloft queues is not an interrupt. `turn/steer` and `turn/interrupt` are
  methods on 0.161.0–0.163.0 (strings; `codex features list` shows `steer` as removed,
  on, and `instant_interrupt` under development, on since 0.162.1) — neither run.
- **Since 0.166.0 a thread nobody is subscribed to unloads within a minute, and a
  message queued into it then waits until someone resumes it.** 2026-10-30, 0.165.0
  against 0.166.0, a Node client on `codex app-server --stdio` in a throwaway
  `CODEX_HOME` and `HOME` signed in with a copied `auth.json`, `gpt-6-luna`. A thread
  the client stayed subscribed to was still loaded and `idle` after 90 s on both. After
  `thread/unsubscribe`, 0.166.0 sent `thread/closed` and dropped the thread from
  `thread/loaded/list` between 30 s and 60 s later (`thread/read` then `notLoaded`);
  0.165.0 still had it loaded 90 s later. On the unloaded 0.166.0 thread
  `thread/queue/add` still answered `queuedSubmission`, but no turn started in 25 s and
  the message stayed in `thread/queue/list`; the same for `codex queue --thread <id>
  --message …` from another process (exit 0, `Queued message …`). A later
  `thread/resume` ran all three queued messages within 40 s. On 0.165.0 both kinds of
  queued message started a turn within 25 s. Koloft queues only into the thread a live
  tab's TUI holds, through that tab's own stdio app-server; while the TUI reconnects to
  Koloft's relay (section 34) the relay keeps that app-server's connection, or a new
  app-server gets the TUI's `thread/resume` — so Koloft should not meet this (read from
  `codexTransport.ts`, not run on 0.166.0). A queue in the first minute after the
  unsubscribe, and a reconnect slower than a minute, were not run.
- **Still no skill description on 0.180.0** (openai/codex#68702, #68943, #69001).
  2026-12-23, the 0.180.0 relay and stand-in of §7, one run per model: the first request
  read `- koloft: (file: r1/koloft/SKILL.md)` for `gpt-5`, `gpt-6.3-astra` and
  `gpt-6.2-sol`, as 0.179.0 did for `gpt-6.3-astra`, with neither the description's nor the
  body's marker (issue #3334 still reproduces).
- **`features.omit_skill_descriptions=false` brings a tab's skill descriptions back only from
  the TUI's command line.** 2026-12-23, the darwin-arm64 npm packages, Koloft's TUI argv in a
  python pty at 120×40 on an `app-server --stdio` behind a relay, a stand-in Responses server,
  a throwaway `HOME` and `CODEX_HOME`, Koloft's two skills, one run per cell. On 0.180.0, model
  `gpt-5`, the skills given by `skills/extraRoots/set` (a tab on this Mac) or put in
  `CODEX_HOME/skills` (a tab over SSH), the same for both:

  | the key is on | skills in the first request |
  |---|---|
  | neither | names and paths |
  | the app-server only | names and paths |
  | the TUI only | descriptions |
  | both | descriptions |

  The TUI sends its own `-c features.*` as `config.features` of `thread/start`, and they
  replace the app-server's (§20); a client that sends none gets the app-server's, which is why
  the app-server's key was enough in the 0.177.1 entry above. With the key on the TUI:
  - `gpt-6.2-sol` got the descriptions too, and so did a child agent's own first request.
  - A thread begun without the key and resumed with it got a second skills block, with the
    descriptions; one begun with it kept its one block on a resume.
  - The owner's `[features] omit_skill_descriptions = true` in `config.toml` loses to it: the
    descriptions came. With `false` there and no key on the TUI they came as well.
  - The skills block grew from 265 to 913 tokens (from 233 to 881 with the skills in
    `CODEX_HOME/skills`; `o200k_base`): about 650 more a request, 340 of them for Koloft's two
    skills and the rest for Codex's four built-in ones. Every further skill the owner has adds
    its own description.
  - 0.173.0 and 0.175.0 sent the descriptions with and without the key, and drew the same
    screen and the same warnings. `features list` has the key from 0.166.0 on, not on 0.165.0.
  - 0.161.0 does not know the key, nor `features.tui_workspace`, about which it already warned:
    the count at the bottom stayed "2 warnings", and that one's text (F2) read "ignoring 2
    unrecognized configuration settings" and named both. With the key on the app-server too
    there was one warning more, "3 warnings".
  - A thread begun with the key, then resumed on a new app-server by a client that sent only
    `threadId` (the skills in `CODEX_HOME/skills`, a Python client on `--stdio`, 0.180.0): a
    second skills block came with names only, and after `thread/compact/start` that was the only
    one. With `config: {features: {default_mode_request_user_input: true,
    omit_skill_descriptions: false}}` in the `thread/resume` the one block with descriptions
    stayed. On a thread still loaded, that `config` changed nothing and brought no warning
    (0.161.0, 0.173.0, 0.180.0); on a new app-server only 0.161.0 warned that it ignores the key.

## 18. Which command lines open the full-screen TUI

**Read on 2026-09-27 from `codex --help` and each subcommand's `--help`, standalone Codex
CLI 0.153.4; the subcommand and option lists compared again on 0.163.0 and 0.164.0
(2026-10-23, below).** Koloft's Workbench terminal uses this to tell a command that opens
Codex's own full-screen screen from one that prints and exits.

- **Bare `codex`, or `codex <prompt>`, opens the TUI** ("If no subcommand is specified,
  options will be forwarded to the interactive CLI").
- **Subcommands that open it too:** `resume` and `fork` (a picker by default),
  `agents` ("Browse all agent sessions"; it takes `--no-alt-screen`, a TUI flag), and
  bare `cloud` ("Browse tasks"). `cloud exec | status | list | apply | diff` print and
  exit (`cloud exec`: "without launching the TUI").
- **`agents` on 0.167.0** (2026-11-06, `--help` of both builds, and each run in a
  python pty with a throwaway `CODEX_HOME`): the help line now reads "Open the agent
  command center to browse and switch sessions" (0.166.0: "Browse all agent sessions on
  the shared local app-server daemon"), the only change to `codex --help`, and `agents`
  gains `--no-daemon` ("Run the agents overview with an embedded app server"), which
  takes no value. `codex --remote <url> agents` opens the full-screen command center on
  both builds (`? help esc back ↑/↓ move enter open n new`; Esc goes on to the plain
  TUI), and `agents --no-daemon` on 0.167.0 too, starting no other process. A bare
  `codex agents` on 0.167.0 started `app-server --listen unix:// --managed-daemon` and
  `app-server daemon pid-update-loop` from `$CODEX_HOME/packages/app-server-daemon/`,
  and both were still running after the TUI quit. A bare `agents` on 0.166.0 was not
  run. Koloft starts no `agents`: a Workbench terminal refuses it as a line that opens
  the TUI (`agents` is not on `CODEX_SUBCOMMANDS_WITHOUT_A_TUI`, `codexShim.ts`; read from
  the code, not run), and a Codex tab's own line is never `agents`.
- **Subcommands that print or run and exit:** `exec` (alias `e`, "Run Codex
  non-interactively"), `review` ("non-interactively"), `login`, `logout`, `mcp`, `plugin`,
  `mcp-server`, `app-server`, `remote-control`, `app` (opens the Desktop app),
  `completion`, `update`, `doctor`, `sandbox`, `debug`, `apply` (alias `a`), `queue`,
  `archive`, `delete`, `migrate-rollouts`, `unarchive`, `exec-server`, `features`,
  `help`; also `-h`/`--help` and `-V`/`--version` anywhere. 0.164.0 adds
  `migrate-nfs-db` ("[experimental] Migrate configured SQLite databases to DELETE mode
  in place"; it runs and exits, its help says to stop every SQLite client first) and is
  the only change to `codex --help` from 0.163.0: no new top-level option takes a value.
  `mcp-server` is in neither 0.163.0's nor 0.164.0's list, and `codex mcp-server
  --help` prints the top-level help on both, so that word now reads as a prompt there
  (inferred, not run; it stays on Koloft's list for older builds) (2026-10-23, `--help`
  of both builds).
- **Top-level options that take a value** (so the word after them is not a
  subcommand): `-c/--config`, `--enable`, `--disable`, `--remote`,
  `--remote-auth-token-env`, `-i/--image`, `-m/--model`, `--local-provider`,
  `-p/--profile`, `-s/--sandbox`, `-C/--cd`, `--add-dir`, `-a/--ask-for-approval`,
  and from 0.174.0 `--env <ENV_ID>`.
  `-i/--image` takes one or more files; only the first is skipped, so
  `codex -i a.png b.png` reads as a prompt, which opens the TUI anyway.
- **0.174.0 adds `--cloud` and `--env <ENV_ID>`** to `codex`, `resume`, `fork` and
  `agents`, the only change to `codex --help` (2026-12-04, `--help` of 0.173.0 and
  0.174.0). `--cloud` takes no value ("Open the session on Codex Cloud"); a session it
  opens was not run, but before `exec` it is refused by Codex itself: `codex --cloud exec
  "say hi"` exited 1 with `Error: --cloud supports interactive sessions, agents, and
  resume`, and `codex --cloud exec --help` printed `exec`'s help (2026-12-04, a throwaway
  home with no login). `--env` takes one ("Use this saved Cloud environment when starting
  a thread with --cloud"), so before it was on the list above `codex --env <id> exec …`
  read as a line that opens the TUI and `codex --env exec` as `exec`.
- **0.175.0 removes `apply` (alias `a`) and `cloud`** (openai/codex#65173, #65586).
  2026-12-09, a throwaway home with no login: `codex apply`, `codex a`, `codex apply
  task_123`, `codex cloud` and `codex cloud list` exit 2 with `error: unrecognized
  subcommand '<word>'`. None of them is read as a prompt or opens a TUI, and none reaches
  the model. On 0.174.0 these words were subcommands that exited 1 or 2 without a login.
  Koloft's shim still lists `apply` and `a` as subcommands without a TUI, and as ones
  that reach the model. On 0.175.0 that only lets a command through that Codex then
  refuses, so the two words can stay for older builds. `cloud` was never on the list.
  `exec` now takes `--cloud` (no value) and `--env <ENV_ID>` (one value, already on the
  list above).
- **From 0.175.0 the TUI and every command but `app-server` stop on a `-c` key that is
  not on Codex's frozen list, and from 0.178.0 `app-server` does too; every key Koloft
  sends today is on it and still takes effect** (openai/codex#65357, #67348). 2026-12-09,
  codex-cli 0.174.0 and 0.175.0, a throwaway home with a stand-in provider; the TUI in Koloft's launch shape (the §7 pty), 120×40;
  one run per key and build. `-c` / `--config` now reads "Deprecated. Override a legacy
  configuration key" in `codex --help`. On 0.175.0, with no `--strict-config` given,
  `codex -c koloft_probe_key=1 exec …` (the `-c` before or after `exec`), `features
  list`, `login status` and `mcp list` exited 1, and the TUI given `-c
  koloft_made_up_key=true`, `-c tui.koloft_made_up=true` or `-c
  features.koloft_made_up=true` ended before it drew (exit code 1, read once from a run
  without a pty; under the pty the code was not recorded), each with ``Error: unknown configuration field `<key>` for -c/--config.
  Use a dedicated flag or set the key in config.toml.`` Even `tui.max_conversation_width`,
  a key new in 0.175.0, is refused. The list is fixed in
  `codex-rs/utils/cli/src/legacy_fields.rs` at `rust-v0.175.0` ("Do not regenerate with
  new config fields"), so a key Codex adds later will never be on it (inferred from that
  comment and that one key, not checked on a later build). 0.174.0 ran all of them.
  `app-server` skipped the check on both builds (and up to 0.177.4; from 0.178.0 it exits
  1 the same way, §7): given an unknown key, `--stdio` and
  `--listen unix://…` on the Mac (a TUI joined the `--listen` one), and in the Linux lab
  `--listen` on 0.175.0 and `--stdio` on both (§16), still start, with a `configWarning`
  ("`koloft_probe_key` is ignored") and on stderr an ERROR line, "Codex is ignoring 1
  unrecognized configuration setting … session-flags: `koloft_made_up_key` is ignored."
  Every key Koloft sends is on the list: the TUI's (`tui.status_line`,
  `check_for_update_on_startup`, `disable_paste_burst`, `features.tui_workspace`,
  `features.default_mode_request_user_input`, `model_reasoning_effort`), the server's
  (`mcp_servers.<name>.env_vars`, `mcp_servers.<name>.default_tools_approval_mode`,
  `sandbox_workspace_write.writable_roots` and `.network_access`,
  `developer_instructions`, `shell_environment_policy.inherit`, `.include_only` and
  `.filters.<pattern>` (§38), a resume's `approval_policy` and `sandbox_mode`, and the four
  `hooks.<Event>=[{matcher=…,hooks=[{type="command",command=…}]}]`, one per event, five
  hooks in all), and Assist's
  `approval_policy="never"`. Each one alone and all of them at once on `exec` exited 0.
  With Koloft's argv the TUI started and showed no warning about `-c` on either build: F2
  lists one startup warning on both, the same "Under-development features enabled:
  default_mode_request_user_input" text. `--config disable_paste_burst=true` started the
  TUI as `-c` does; `--config` with an unknown key was not run. Each TUI key still takes
  effect on 0.175.0, shown by leaving it out once: without `disable_paste_burst=true`,
  `alpha one` and CR in one write stayed in the composer (with it, sent at once); without
  `features.tui_workspace=false`, a file link drew `app.ts` alone and a click on it
  opened the file side panel (with it, `app.ts (src/app.ts:42:5)` and nothing opens);
  without `features.default_mode_request_user_input=true` on the TUI, the model's
  question came back `request_user_input is unavailable in Default mode` (with it,
  `Question 1/1 (1 unanswered)` and `2` sent `["Green"]`); `model_reasoning_effort="high"`
  reached the request as `reasoning.effort: "high"`, on a new thread and on `resume <id>`,
  and the footer read `GPT-6.2-Sol high`; the server's `developer_instructions` reached
  every request. All three left-out cases drew the same on 0.174.0.
  `check_for_update_on_startup=false` is accepted; its effect was not watched (no
  `version.json` was written, but no run left it out). So the danger is a key Koloft adds
  later, or one a later Codex adds to its config: put it in `config.toml`, or use a real
  flag (`-m`, `-a`, `-s`, `--enable`/`--disable`). Never put it in a `-c`: one unknown key
  stops every Codex tab, and Assist's one-shot, on the TUI or `exec` line from 0.175.0
  and on `app-server` from 0.178.0. Issue #3220 tracks what Koloft does before `-c` goes
  away.
- **From 0.179.0 a TUI given `-c model_reasoning_effort=…` counts a startup warning,
  shown only behind F2; Koloft's other `-c` keys raise none** (openai/codex#68347).
  2026-12-18, 0.178.0 and 0.179.0, the §7 pty and relay, one run per cell. Koloft's
  launch with a thinking level (`-m gpt-5 -c model_reasoning_effort="high"`, the task
  as the last argument): 0.179.0's footer read `⚠ 3 warnings · f2 to view` (0.178.0:
  `2 warnings`); F2 opened "Warnings · 1 of 3 · Startup" with "-c/--config is
  deprecated for model_reasoning_effort. Save defaults in config.toml." and the hint `k
  keep & next · esc dismiss & close · ⌃o copy · ←/→ warning` (the same panel as 0.178.0,
  which showed the under-development warning first). Nothing was drawn in the history,
  no key was needed, the task's `turn/start` left 128 ms after `initialize` (0.178.0:
  114 ms) with `effort: "high"`, and after `/clear` the footer read `1 warning` (the new
  thread's under-development one). A launch with no thinking level showed the same one
  warning on both builds. The upstream
  list is fixed in `tui_migration_hint` (`codex-rs/utils/cli/src/server_startup.rs` at
  `rust-v0.179.0`): `agents.enabled`, `approvals_reviewer`, `memories.use_memories`,
  `model`, `model_reasoning_effort`, `model_reasoning_summary`, `model_verbosity`,
  `service_tier`, `web_search` and the server-startup keys; of Koloft's TUI keys only
  `model_reasoning_effort` is on it. The text goes to stderr instead only when stdin or
  stdout is not a terminal or with the agents overview (read from the PR, not run).
  Koloft reads neither the footer
  nor the F2 panel (`codexShowsAPanel` does not match `esc dismiss & close`), and the
  composer still starts with `›`. `exec` (Assist's one-shot, with `-c
  approval_policy="never"` and `-c model_reasoning_effort="low"`) and `app-server` (the
  server list plus `model_reasoning_effort`) printed no such warning on either build. A
  resume with the same TUI keys showed `⚠ 2 warnings` on 0.179.0 with this one first,
  and `1 warning` on 0.178.0.
  A remote tab's TUI is the Mac binary with the same argv (§16), so it shows the same
  (inferred, not checked).
- That `login` opens no full-screen screen is read off its help text ("Manage login"),
  not checked by running it.
- **Text in the terminal before the TUI starts is gone once it draws.** 2026-10-16,
  Codex CLI 0.162.0 started by Koloft (`--remote`) in a real Electron/xterm tab: a line
  Koloft wrote into the tab before Codex's first output was in neither the screen nor the
  scrollback of the active buffer once the start screen showed
  (`agent-tools-real-smoke.spec.ts` run). Seen again 2026-10-25 on 0.162.0 (a python pty
  answering the terminal's queries, the output replayed into `@xterm/headless`, a scratch
  `CODEX_HOME` with an API-key `auth.json`): the TUI turns on the alternate screen
  (`?1049h`) at once, so the line stays only in the normal buffer behind it. With
  `--no-alt-screen` (a top-level TUI flag, "Disable alternate screen mode") the same line
  stayed on row 0 and Codex drew its whole TUI inline below it. So Koloft, which starts
  Codex on the alternate screen, prints no account line above a Codex tab.

## 19. What a turn said, live and read back

**Checked on 2026-10-03 with Codex CLI 0.159.3, real model turns (`gpt-6.1-sol`).** A Node
client drove `codex app-server --stdio` with its own `CODEX_HOME` (a copy of this Mac's
login, deleted afterwards; `check_for_update_on_startup = false`; the work folder trusted),
`thread/start` with `approvalPolicy: "never"`, `sandbox: "read-only"`. Turn 1 asked for one
sentence, then `ls`, then `DONE`; turn 2 was sent with `thread/queue/add`.

- **Every message lands as an `item/completed` on the thread, before `turn/completed`.**
  The owner's text: `{type:"userMessage", id, clientId, content:[{type:"text", text,
  text_elements:[]}]}`. The model's text: `{type:"agentMessage", id, text, phase, …}`.
  `item/started` for an `agentMessage` carries `text: ""`; only `item/completed` holds the
  words.
- **A turn that runs a tool has more than one `agentMessage`.** Turn 1 gave two, in order:
  `phase: "commentary"` ("I’ll list the files in this folder.") before the
  `commandExecution` item, and `phase: "final_answer"` ("DONE\nhello.txt") after it. A turn
  with no tool gave one `final_answer`. The same two, in the same order, on 0.162.1
  (`codex exec`, one `echo` then "DONE", 2026-10-11); that binary also knows a third
  value, `partial_answer` (0.162.0 notes: "a partial answer message phase"), not seen
  on the wire — Koloft reads the text of every `agentMessage` whatever its phase.
- **`turn/completed`'s `turn.items` is a summary** (`itemsView: "summary"`) holding only
  the `final_answer` message, not the commentary nor the user message.
- **The saved rollout marks a turn's end with `{type: "event_msg", payload: {type:
  "task_complete", turn_id, last_agent_message}}`**, written after the turn's last
  `agentMessage`; `last_agent_message` is that message's text. Seen in this Mac's own
  rollouts from 0.153.0 and 0.153.4 (2026-09) and in a real e2e turn on 0.170.0
  (2026-11-18). On that 0.170.0 turn the model (`gpt-6.2-sol`, the server's default that
  day for 0.169.0 and 0.170.0 with a ChatGPT login; which model 0.161.0 got is not
  checked) sent a `commentary`
  message ("I’ll read the Koloft skill.") before one shell call and the `final_answer` 2.5 s
  later, so the first `agentMessage` of a turn is not its answer.
- **`clientId` on a `userMessage` is the `clientUserMessageId` given to
  `thread/queue/add`** (`"koloft-probe-1"`); a message typed in the turn's own
  `turn/start` has `clientId: null`.
- **`thread/read` with `includeTurns: true` returns `thread.turns[]`**, each `{id, items,
  itemsView: "full", status, startedAt, completedAt, durationMs}`, the items in the order
  the live frames came, with the same shapes (`commandExecution` also carries
  `aggregatedOutput` here). The same call to a second, fresh `codex app-server` (nothing
  loaded, `status: {type:"notLoaded"}`) returned the same turns and items.
- **It is deprecated.** Both reads were preceded by a `deprecationNotice` notification:
  "Full-history hydration is deprecated for paginated threads; omit `includeTurns` or set
  it to `false`, then page with `thread/turns/list` and `thread/items/list`." (the thread
  said `historyMode: "paginated"`). Those two methods are not on the list `CodexRpc` lets
  through; if a later Codex drops `includeTurns`, reading a closed Codex session breaks
  there first.
- **A Plan-mode turn writes no plan file; the plan is a `plan` item** `{type, id, text}`
  on `item/completed`, streamed before that by `item/plan/delta` (72 deltas adding up to
  the same 362 characters). It is not `turn/plan/updated`, which is `update_plan`'s step
  list. The saved rollout holds the plan twice: an `item_completed` event whose
  `item.text` is the plan, and the final assistant message, which wraps it in
  `<proposed_plan>` tags. Checked 2026-10-03 with Codex 0.159.3: one `turn/start` with
  `collaborationMode: {mode: "plan", …}` in a fresh `CODEX_HOME`, in a folder holding
  only `README.md`; `collaborationMode/list` answered `Plan` and `Default`.
- **"Implement this plan?" is the TUI's own menu, not a server request.** 2026-10-27,
  codex-cli 0.162.0, `gpt-6-astra` (low effort), a throwaway `CODEX_HOME` with a copied
  login, the real TUI in a python pty (120×40) with `--remote` to a WebSocket relay in
  front of `codex app-server --stdio` that logged every frame, 1 run: `/plan`, a question
  answered by digit, then the model wrote a two-step plan. The turn ended with
  `item/completed` of an item `{type: "plan", id: "<turnId>-plan", text: "1. …\n2. …"}`
  (streamed before as `item/plan/delta`), `thread/status/changed` to `idle` and
  `turn/completed`; then the menu showed ("Implement this plan?", "Yes, implement this
  plan", "No, stay in Plan mode", per the strings also "Yes, clear context and
  implement"), and no frame came from the server. Picking 1 sent `thread/settings/update`
  with `collaborationMode: {mode: "default", …}`, then `turn/start` with the text
  "Implement the plan.". So a client sees the plan only as a finished turn with a `plan`
  item; it cannot answer the menu with a reply.
- That the TUI's ephemeral title thread (section 17, its own `temporary-structured-…` id)
  never sends items under the session's thread id is inferred from section 17, not
  re-run here: no TUI was attached in this probe.
- **`ThreadItem` variants in the generated app-server schema.** Checked on 2026-12-12 with
  `codex-cli 0.177.3` (`codex app-server generate-json-schema`,
  `v2/ItemCompletedNotification.json` `definitions.ThreadItem.oneOf`): 19 variants in total
  — 8 non-tool items (`userMessage`, `hookPrompt`, `agentMessage`, `plan`, `reasoning`,
  `enteredReviewMode`, `exitedReviewMode`, `contextCompaction`) and 11 tool/activity items
  (`commandExecution`, `fileChange`, `mcpToolCall`, `dynamicToolCall`,
  `collabAgentToolCall`, `subAgentActivity`, `webSearch`, `imageView`, `sleep`,
  `imageGeneration`, `functionCallOutput`). Koloft treats starting any of those 11 items
  (for `subAgentActivity`, only `kind: "started"`) as a tool call boundary when separating
  a turn's closing reply from earlier progress commentary.
- **On 0.178.0 a resume during a reply hands back the reply so far** (openai/codex#67320;
  2026-12-16, 0.177.4 and 0.178.0, `app-server --listen ws://`, a stand-in that streamed
  "PARTIAL-TEXT " and held the rest for 7 s, a prompt sent with `clientUserMessageId`;
  the first connection terminated mid-reply, then a second connection's `thread/resume`;
  one run each). The reply's in-progress turn held `userMessage` only on 0.177.4, and
  `userMessage` plus an `agentMessage` with text "PARTIAL-TEXT " on 0.178.0 (2907 and
  3153 bytes; `itemsRevision` is new in the reply). No extra `item/started` followed on
  either build. The second connection then got only the rest as a delta and the same
  `turn/completed` (same keys, 581 bytes). The `userMessage` carried the `clientId` on
  both, so the relay still finds which prompts arrived (§16). The `ThreadItem` variants
  above are unchanged on 0.178.0 (`ItemCompletedNotification.json` identical). A
  reconnect resumes a thread Koloft already watches, and Koloft reads only the
  `clientId` from it. Binding by a resume to a running thread it was not watching, Koloft
  reads the reply's turns as history and closes the running one: from 0.178.0 the reply
  so far would stand as that turn's reply, and the rest come as a turn of its own, as
  the whole reply already did on 0.177.4 (read from the code, not seen in a tab).
  `turn/steer` (openai/codex#67261) moved neither build's `thread/list` order or
  `updatedAt`; that list is not sorted by `updatedAt` on either build.
- **The same on 0.179.0** (openai/codex#68009, #68222, #68297 touch threads and
  rollouts). 2026-12-18, against 0.178.0, an `app-server --stdio` of each build on the
  home a TUI run of that build had just used, one run each: `thread/list` with Koloft's
  params answered `data`, `readStates`, `nextCursor`, `backwardsCursor`, each row the
  same 34 keys, `source: "vscode"`; `thread/archive` moved the thread to `thread/list
  {archived: true}` and `thread/unarchive` brought it back on both. The rollout's
  record types and counts, and the keys of `session_meta` and `turn_context`, are the
  same, and so after `/compact` (one `compacted` record with the same keys). The
  compaction request differs only by `client_metadata.originator: "codex-tui"` on
  0.179.0 (openai/codex#68053); its text is the same.
- **An MCP tool call is a `mcpToolCall` item.** 2026-12-18, `codex app-server
  generate-json-schema` of 0.177.3 and of 0.179.0 (`npm pack
  @openai/codex@0.179.0-darwin-arm64`), `definitions.ThreadItem` in
  `codex_app_server_protocol.v2.schemas.json`, the same on both: required `type:
  "mcpToolCall"`, `id`, `server`, `tool` (strings), `arguments` (any JSON) and `status`
  (`inProgress`, `completed` or `failed`); optional `result` (`{content[],
  structuredContent?, _meta?}`), `error` (`{message}`), `durationMs`, `appContext`
  (`{connectorId, appName?, actionName?, linkId?, resourceUri?}`), `pluginId`,
  `environmentId`, `readOnlyHint`, `mcpAppUi`, `mcpAppResourceUri`. Read from the schema;
  no real turn with an MCP server was run for this. Koloft names a finished call by its
  `tool` alone ("Used <tool>"), as it names a Claude Code MCP tool without its server.

## 20. A question the model asks, and an MCP server's form

**Checked on 2026-10-04 with standalone Codex CLI 0.159.3, real model turns
(`gpt-6.1-sol`).** Each run used its own `CODEX_HOME` (a copy of this Mac's login,
deleted afterwards; `apps` and `plugins` off; the work folder trusted). First a Node
client drove `codex app-server --stdio` (`initialize` with `experimentalApi: true`,
`thread/start` with `approvalPolicy: "on-request"`, `sandbox: "read-only"`). Then the
real TUI ran in a Python pty at 120×40 with `--remote` to a Node relay shaped like
Koloft's (one TUI connection, one stdio app-server upstream, every frame logged).

- **`item/tool/requestUserInput` comes only in Plan mode.** In the default mode the
  same prompt ("use your request_user_input tool to ask me …") made the app-server log
  `request_user_input is unavailable in Default mode`, and the model asked in plain
  text. A `turn/start` carrying `collaborationMode: {mode: "plan", settings: {model,
  reasoning_effort, developer_instructions}}`, or `/plan` typed in the TUI (it sent
  `thread/settings/update` with a `collaborationMode`), raised it. The feature flag
  `default_mode_request_user_input` (under development, off) was not tried.
- **A turn started by `thread/queue/add` keeps the Plan mode `/plan` set.** Checked on
  2026-10-05 with Codex CLI 0.159.3 through Koloft itself (`discord-real-smoke`'s Codex
  conductor case): a real TUI connected over `--remote` to Koloft's relay, `/plan` typed
  in it after its first turn, then an owner message sent by Koloft with
  `thread/queue/add`. That queued turn raised `item/tool/requestUserInput`; a digit sent
  to the TUI answered it and the turn went on with the picked option.
- **Its shape:** `{id: 0, method: "item/tool/requestUserInput", params: {threadId,
  turnId, itemId: "call_…", questions: [{id: "colour", header: "Colour", question:
  "Which colour do you prefer?", isOther: true, isSecret: false, options: [{label:
  "Red", description: "Choose red."}, {label: "Green", description: "Choose
  green."}]}], isBlocking: true, autoResolutionMs: null}}`. Just before it,
  `thread/status/changed` went `active` with `activeFlags: ["waitingOnUserInput"]`.
- **Its answer:** `{id: 0, result: {answers: {colour: {answers: ["Green"]}}}}`. The
  server then sent `serverRequest/resolved` `{threadId, requestId: 0}`, the flag
  cleared, and the turn went on to its answer ("Green").
- **The TUI draws it as "Question 1/1"** with the options as `1.`…`N.` and `N+1. None of
  the above` (with `isOther`), "tab to add notes", "enter to submit answer". **A digit
  picks that option and sends it at once**: `2` sent exactly the answer above, and the
  history then read "Questions 1/1 answered … answer: Green".
- **The owner's own words go in as "None of the above" plus a note, by keys.** 2026-10-23,
  codex-cli 0.162.0, `gpt-6.1-sol`, the TUI in a pty with `--remote` to a relay shaped like
  Koloft's (WebSocket over TCP here, not Koloft's unix socket) in front of `codex
  app-server --stdio -c features.default_mode_request_user_input=true`, a throwaway
  `CODEX_HOME`. With an `isOther: true` question of 2 options on screen, Down, Down, Tab,
  the words, Enter (each written alone, 300 ms apart) moved to "3. None of the above",
  opened its notes line, filled it and sent `{answers: {<id>: {answers: ["None of the
  above", "user_note: <words>"]}}}`; the history read "answer: None of the above / note:
  <words>", and the model read both.
- **An answer sent upstream by the relay, not by the TUI, is a trap.** In two runs the
  relay wrote the answer above to the app-server 8 s after the request, and dropped
  nothing (the TUI never sent one of its own). The server took it, sent
  `serverRequest/resolved`, and the turn finished; the TUI took the question off the
  screen and drew the answer. But a line typed into the TUI 3 s after `turn/completed`
  (text, then CR 0.5 s later) never reached the app-server and was not drawn, over 35 s
  of waiting, in both runs. The same line after a digit answer started a turn at once.
  Not tried: Esc or other keys after such an answer. It did not show on 0.161.0 and 0.180.0
  (section 49).
- **`mcpServer/elicitation/request`** came from a stdio MCP server listed in
  `config.toml` whose tool, when called, sent MCP `elicitation/create` with
  `{message: "Which colour do you prefer?", requestedSchema: {type: "object",
  properties: {colour: {type: "string", enum: ["Red", "Green"]}}, required:
  ["colour"]}}` (in the default mode; the tool had `readOnlyHint: true` and needed no
  approval). Codex passed it on as `{id: 0, method: "mcpServer/elicitation/request",
  params: {threadId, turnId, serverName: "probe", mode: "form", _meta: null, message,
  requestedSchema}}` with the same schema. The TUI drew "Field 1/1 (1 required
  unanswered)", the message, the field name and its enum as `1.`…`N.`, "enter to submit",
  "esc to cancel"; `2` sent `{id: 0, result: {action: "accept", content: {colour:
  "Green"}, _meta: null}}`, followed by `serverRequest/resolved`, and the MCP tool got
  `{action: "accept", content: {colour: "Green"}}`.
- **In the default mode a newer Codex offers `request_user_input_async`.** 2026-10-12,
  codex-cli 0.162.0, an Assist task Koloft started on this Mac (its own folder, the
  Assist gate as `PreToolUse` hook): the model called a tool named
  `request_user_input_async` with `{questions: [{title, options: ["Done, I’m signed
  in"]}]}`; the hook got that `tool_name`. The gate denied it, and the model asked the
  same thing in plain text instead. With the gate letting it through, the call returned
  `{"accepted":true}` at once, the TUI (over Koloft's relay) drew no question, and the
  model then called `sleep` (`{duration_ms: 60000}`, hook `tool_name` `clocksleep`) to
  wait for an answer. So it does not wait for the owner the way AskUserQuestion does;
  where its answer would arrive was not probed.
- **`features.default_mode_request_user_input=true` makes the waiting question work in
  the default mode.** 2026-10-12, codex-cli 0.162.0, a Node client on `codex app-server
  --stdio` (`experimentalApi: true`), a throwaway `CODEX_HOME`, real turns on two
  models. `codex features list` shows the flag `under development`, off (still so on
  0.164.0, 2026-10-23, and `config/read` reads it back `true` when set). With it, 3 of 3
  turns asked through `request_user_input` (2 of them not told which tool): the server
  sent `thread/status/changed` with `activeFlags: ["waitingOnUserInput"]` and
  `item/tool/requestUserInput` shaped as above but with `isBlocking: false`; the turn
  stayed open until the client answered 15 s later, then went on with the answer.
  Without it, the call came back "request_user_input is unavailable in Default mode".
  Either way a `PreToolUse` hook got `tool_name: "request_user_input"` with the whole
  `questions` array, before the server refused or raised it. The model's tool list held
  `request_user_input`, `request_user_input_async` and `sleep` with or without the flag.
  The same day, through Koloft itself (an Assist task with the flag and the gate, the
  real TUI over `--remote`): the model called `request_user_input` with two options and
  the TUI drew it as a question the owner could pick by digit. In one run whose brief
  still allowed a plain-text question, the model asked in plain text instead; told to
  ask every question with that tool, it did. What `isBlocking: false` changes is below.
  The same on 0.163.0 (2026-10-16, the flag on, `on-request` / `read-only`):
  `waitingOnUserInput`, then `item/tool/requestUserInput` (`isBlocking: false`,
  `autoResolutionMs: null`), the turn waited 10 s for the answer, then
  `serverRequest/resolved {threadId, requestId}` came, the flags cleared and the turn
  completed with the picked option; `default_mode_request_user_input` is still under
  development, off, on 0.161.0–0.163.0.
- **Several questions and free text, with the flag on.** 2026-10-16, Codex CLI 0.162.0,
  `gpt-6.1-sol`, `features.default_mode_request_user_input=true`, an app-server client as
  in section 27. Asked for two questions in one call, the model sent one request with
  `questions: [{id: "colour", …}, {id: "size", …}]`, each `isOther: true`, two options,
  `isBlocking: false`; `{answers: {colour: {answers: ["Blue"]}, size: {answers:
  ["Large"]}}}` gave "You prefer blue and large." A string that is not an option,
  `{colour: {answers: ["Purple with green stripes"]}}`, was repeated back word for word.
  `["Red", "user_note: but only dark red, like wine"]` came back as "Red but only dark
  red, like wine". That the TUI's notes field sends that `user_note: ` prefix is inferred
  from a string in the binary, not seen on the wire. Each time: `waitingOnUserInput`,
  then `serverRequest/resolved`, then the turn went on.
- **`isBlocking: false` means the TUI answers it with nothing after 120 s.** 2026-10-24,
  codex-cli 0.162.0, `gpt-6.1-sol`, `features.default_mode_request_user_input=true`, a
  throwaway `CODEX_HOME` with a copied login, one question (Red / Green) left unanswered,
  1 run each way. The full-screen `codex --no-daemon` alone in a python pty: the
  `function_call_output` was `{"answers":{}}` 120.0 s after the call, and the screen showed
  "auto-resolves in 1m 00s" in the last minute. The same through Koloft's relay (a
  scheduled run in the hand-test sandbox): the app-server's own log said `<- response:
  ToolRequestUserInput { request_id: Integer(0), response: ToolRequestUserInputResponse {
  answers: {} } }` from `client_name="codex-tui"` at 120.05 s; the model then said
  "Awaiting your answer." and the turn completed. A Node client on a bare `codex
  app-server --stdio` that never answered saw no `serverRequest/resolved` and no
  `turn/completed` in 300 s. So the countdown lives in the TUI, not the server; the model's
  instructions say "If `request_user_input` returns no answers, continue with best
  judgment". **A Plan-mode question does not count down.** 2026-10-27, codex-cli 0.162.0,
  `gpt-6-astra` (low effort), the flag on, a throwaway `CODEX_HOME` with a copied login,
  the real TUI in a python pty (120×40) with `--remote` to a WebSocket relay in front of
  `codex app-server --stdio` that logged every frame, 1 run: `/plan`, then a prompt asking
  one Red / Green question. The request came with `isBlocking: true, autoResolutionMs:
  null`; the screen drew no "auto-resolves", the TUI sent nothing for 150 s, and a digit
  then answered it as usual. No config key or request field that lets a client make a
  default-mode question blocking was found: `isBlocking` and `autoResolutionMs` show up in
  the 0.162.0 strings only as fields of the question event and request. **The TUI goes by
  the `isBlocking` it is sent, so a relay that sets it to `true` stops the countdown.**
  Same day and setup, default mode, 1 run: the app-server sent `isBlocking: false`, the
  relay passed the request on with `isBlocking: true`; the TUI drew no countdown, sent
  nothing for 150 s, and a digit then answered it (`serverRequest/resolved`, the turn went
  on with the pick); the answer frame is the same either way. A second run, same setup:
  Down, Down, Tab, the words, Enter (300 ms apart) on such a rewritten question sent
  `{answers: {colour: {answers: ["None of the above", "user_note: Purple with dots"]}}}`,
  as on a non-blocking one, and the model repeated the words. Not probed: Esc on it, and
  whether a non-null `autoResolutionMs` counts down on its own.
- **Esc on a question's list stops the turn, and the model is told the question was
  aborted; the answer frame has no way to decline.** 2026-12-03, codex-cli 0.169.0, the
  full-screen `codex --no-daemon` in a python pty (120×40, `pyte`), a throwaway `HOME`
  and `CODEX_HOME` whose `config.toml` points `model_provider` at a fake Responses
  server on localhost (`wire_api = "responses"`, a made-up key, model `probe-model`),
  `features.default_mode_request_user_input=true`; the fake answered the first turn with
  a `request_user_input` call; one run each. The footer read "tab to add notes | enter
  to submit answer | esc to interrupt". One Esc on question 1/1, and one on question 2/2
  after `1` answered question 1, drew "■ Conversation interrupted", and OSC 7501 went
  `working` then `idle` 10 ms later. The next turn's request carried the call's
  `function_call_output` `"aborted by user after 5.0s"` and a user message
  `<turn_aborted> The user interrupted the previous turn on purpose. …`. `codex
  app-server generate-json-schema` on 0.169.0: `ToolRequestUserInputResponse` is only
  `{answers: {<id>: {answers: string[]}}}`, no field that declines.
- **Several questions by keys: one answer per question, the last one sends them all.**
  2026-10-29, codex-cli 0.162.0, the full-screen `codex --no-daemon` in a python pty
  (120×40, screen read through `pyte`), a throwaway `CODEX_HOME` whose `config.toml` points
  `model_provider` at a fake Responses server on localhost (`wire_api = "responses"`, no
  login), `features.default_mode_request_user_input=true`; the fake answered the first turn
  with a `request_user_input` call of two questions (ids `fruit` and `size`, two options
  each, no `isOther` sent by the fake) and logged the next request. The TUI drew
  "Question 1/2 (2 unanswered)", each question with `3. None of the above` and "tab to add
  notes | enter to submit answer | ←/→ to navigate questions". A digit on question 1 moved
  to "Question 2/2 (1 unanswered)" ("enter to submit all"). Two runs, keys 300–400 ms
  apart: `2`, then Down, Down, Tab, `Medium please`, Enter sent `{"answers":{"fruit":
  {"answers":["Banana"]},"size":{"answers":["None of the above","user_note: Medium
  please"]}}}`; Down, Down, Tab, `A ripe mango`, Enter on question 1, then `1`, sent
  `{"size":{"answers":["Small"]},"fruit":{"answers":["None of the above","user_note: A ripe
  mango"]}}`. So Koloft answers each question in turn by its own keys, with nothing after
  the last.
- **A question the person already pressed keys in.** 2026-11-05, codex-cli 0.166.0, the
  full-screen `codex --no-daemon` in a python pty (120×40, `pyte`), a throwaway `HOME` and
  `CODEX_HOME` whose `config.toml` points `model_provider` at a fake Responses server on
  localhost (`wire_api = "responses"`, `env_key` a made-up key, no login; a model name
  the binary does not know, since `gpt-5.5` stopped on a "Meet GPT-6 Sol" page),
  `features.default_mode_request_user_input=true`; the fake asked one `isOther: true`
  question (Red / Green) or two (two options each); every key its own write, 300 ms
  apart; one run per line, two where marked.
  - A digit picks by its number wherever the highlight is: after Down ×1, ×2, ×3 (Down
    from the last row wraps to row 1), Up ×1 (wraps to the last row), Home, PageUp or
    End (none of them moves it), `2` sent `["Green"]`.
  - With the notes line open (Down ×2 then Tab, ×2; with `hello` typed in it; or after a
    bracketed paste, which opens option 1's notes and fills it), `2` went into the note
    and nothing was sent in 8 s. Esc or a second Tab there clears and closes the note,
    and `2` then sent `["Green"]`; Esc on the list instead interrupts the turn
    ("Conversation interrupted") and the `2` lands in the composer.
  - Koloft's own-words keys (Down × options, Tab, words, Enter) count from where the
    highlight is: from row 2 they sent `["Red","user_note: Purple"]` (×2), from row 3 or
    after Up ×1 `["Green","user_note: Purple"]`; with the note open, Tab closed it and
    the words were lost (`["Green"]`); after a paste nothing was sent.
  - With two questions, question 1 answered in the terminal: `2`, `2` sent question 1's
    pick and `Large`, and the second `2` stayed in the composer; own words for question 2
    went to the model as a new message. With → pressed to question 2 first: the first
    `2` answered it and opened "Submit with unanswered questions?", where the second `2`
    only moved to "Go back"; nothing was sent.
  - No key was found that puts the highlight on a known row. So once the person pressed
    a key in a question since it was asked, Koloft leaves it to them and presses
    nothing.
- **A `-c features.*` on the TUI's command line replaces the features the app-server's
  own `-c` flags give the thread, so the TUI must carry
  `default_mode_request_user_input=true` too; the app-server home's `config.toml`
  `[features]` still hold.** 2026-11-20, codex-cli 0.170.0 and 0.171.0, the §35 setup
  (fake Responses server, `codex --remote unix://<sock>` on an `app-server --listen
  unix://<sock> -c features.default_mode_request_user_input=true`), 100×40. With only
  `-c features.tui_workspace=false` added to the TUI, a model call to
  `request_user_input` got back `request_user_input is unavailable in Default mode`, on
  a new thread and on `resume <id>`; with `-c
  features.default_mode_request_user_input=true` on the TUI as well, it drew "Question
  1/1" and `2` sent `["Green"]`. With `[features] view_image = false` in the app-server
  home's `config.toml`, the tools sent to the model lacked `view_image` with or without
  both flags on the TUI, whether the TUI ran in that `CODEX_HOME` or in another one
  holding no `[features]` (a remote tab's shape, §16: the TUI in the Mac's home, the
  app-server in the machine's); without that line `view_image` was sent (0.171.0, 1 run
  each; a real SSH machine not probed). Codex 0.161.0 starts with both flags on its TUI
  and asks and takes the answer the same way (same setup, 2026-11-20, 1 run).
- **A mouse click anywhere does nothing to a question: on an option, on "None of the
  above" or outside the box.** 2026-11-25, codex-cli 0.169.0, `codex --no-daemon` in a
  python pty with pyte at 100×40, a throwaway `CODEX_HOME` with an API-key `auth.json`
  (made-up key), `openai_base_url` at a stand-in Responses server that answered with a
  `request_user_input` call (one `isOther` question, Red / Green),
  `features.default_mode_request_user_input=true`; 2 runs. With the box on screen the TUI
  had turned on `?1000h ?1002h ?1003h ?1006h`; an SGR click (`ESC[<0;9;36M` then `…m`) on
  the row `2. Green` left `› 1. Red` highlighted and "(1 unanswered)" shown, and nothing
  went to the model; `2` then sent `{"answers":{"colour":{"answers":["Green"]}}}`.
  2026-12-18, codex-cli 0.179.0 (npm `darwin-arm64`), the TUI in a python pty with pyte
  at 120×40 with `--remote unix://…` to a WebSocket relay that set `isBlocking: true` on
  the question as Koloft's relay does, in front of `codex app-server --listen unix://…`
  with `features.default_mode_request_user_input=true` on both, a throwaway `HOME` and
  `CODEX_HOME` whose `model_provider` was a stand-in Responses server (made-up
  `env_key`), the same question; 2 runs per row. The TUI turned on the same four modes
  and `?1049h`. An SGR press and release on `2. Green`, on `3. None of the above` (whose
  notes open by Tab) and on row 1 above the box each left the box as it was: `› 1. Red`
  highlighted, no notes line, no answer from the TUI and nothing to the model in 2.5 s.
  `2` then sent `["Green"]` each time, so no notes line had opened. So a click does not
  count as the person touching a question (`aMouseClickCanAnswerItsDialog: false`), and a
  click that only focuses the tab leaves Koloft free to answer it. A remote Codex tab runs
  this same TUI on the Mac (§16), so it is the same there; not run through Koloft itself.
- **From 0.174.0 a question that arrives while keys are coming in waits off screen**
  (openai/codex#63192; 2026-12-04, Koloft's launch shape, the stand-in Responses server
  answering after 5 s with a `request_user_input` call, one run per case). Letters written
  every 0.15 s from before the question until after it kept going into the composer; the
  question box showed 0.89 s after the last key, though
  `state=blocked:app=codex:kind=question` was written when it arrived. A `2` written 0.3 s
  after the last key went into the composer (`…after2`) and the question stayed
  unanswered until a later `2`. On 0.173.0 the box showed at once and the following
  letters went to it. Mouse motion reports (`ESC[<35;x;yM`) every 0.15 s did not hold it
  back on 0.174.0: a `2` 0.3 s after the last one answered `["Green"]`. A draft typed 3.5 s
  before the question did not hold it either, and the draft stayed in the composer under
  the answered question. The header now reads `Question 1/1 (1 unanswered)` (0.173.0:
  `Question 1/1`). That an answer typed by Koloft never lands in that hidden window is
  **inferred, not checked**: Koloft types a digit only when the owner pressed no key since
  the question came, and an answer from Discord or the butler comes later than 0.9 s.
- **An unsent draft holds back neither an approval nor a question.** 2026-12-24, codex-cli
  0.180.0 (the npm `darwin-arm64` build), Koloft's launch shape in a python pty with `pyte`, a
  throwaway `HOME` and `CODEX_HOME`, the stand-in Responses server answering after 5.5 s.
  `my draft` was typed 3.8 s before the box and the key sent 2 s after it, 2 runs per case: `y`
  ran the command, Esc cancelled it, `2` answered a question `["Green"]`. No key landed in the
  draft, which stayed in the composer and was not sent. A letter typed at the open box was
  dropped, with or without a draft.
- **An MCP server's form does not count down: left alone for 150 s, it stayed until a key
  answered it.**
  2026-12-08, codex-cli 0.169.0 and 0.174.0 (the npm `darwin-arm64` build): five runs, one
  per build and case below unless it says otherwise. A throwaway `HOME` and `CODEX_HOME` with no login, `model_provider` a fake
  Responses server on localhost (`wire_api = "responses"`, a made-up `env_key`) that
  answered the first turn with a call to the MCP tool; `[mcp_servers.probe]` a stdio MCP
  server written as plain JSON-RPC (no SDK, so no timer of its own) whose one tool
  `ask_colour` (`readOnlyHint: true`, `default_tools_approval_mode = "approve"`) sent
  `elicitation/create` with the Red / Green schema above and logged every line in and out;
  `approval_policy = "on-request"`, `sandbox_mode = "workspace-write"`. The real TUI ran
  in a python pty (120×40, `pyte`) with `--remote ws://…` to a relay in front of `codex
  app-server` (stdio) that logged every frame with its direction and time.
  `tool_timeout_sec` was left unset, except in one 0.174.0 run where it was 400.
  - The request had no field like `isBlocking` or `autoResolutionMs`: `{id: 0, method:
    "mcpServer/elicitation/request", params: {threadId, turnId, serverName: "probe",
    environmentId: null, mode: "form", _meta: null, message, requestedSchema}}` (read in
    full on 0.174.0), and `codex
    app-server generate-json-schema` on 0.174.0 lists none for
    `McpServerElicitationRequestParams`.
  - Screens taken 5, 30, 60, 90, 115, 125 and 140 s after the request were the same: the
    form, no "auto-resolves" and no timer. The TUI sent no frame for request `0` and the
    MCP server got nothing for 150 s, in all three runs of this form (`tool_timeout_sec`
    unset: one run on each build; 400: a second run on 0.174.0).
  - `2` at 150.0 s sent `{id: 0, result: {action: "accept", content: {colour: "Green"},
    _meta: null}}`; `serverRequest/resolved` came, the MCP server got `{action: "accept",
    content: {colour: "Green"}}` and the turn completed ("Worked for 2m 30s").
  - Codex's own tool-approval form (§26) waits the same way. Same setup, the tool without
    annotations and no `default_tools_approval_mode`, one run on each build: `Allow the
    probe MCP server to run tool "ask_colour"?` with its four rows stayed for 150 s with no
    timer and no frame from the TUI; `2` then sent `{action: "accept", content: null,
    _meta: {persist: "session"}}` on both builds (§26 writes this frame without
    `content`) and the server's own form came next.
  - In those two runs, F6 pressed on that server form about 4 s after it came: 0.174.0 sent
    `{action: "decline", content: null, _meta: null}` at once, the MCP server got
    `{action: "decline"}`, and the turn completed; 0.169.0 sent nothing in 10 s. F6 on the
    approval form was not tried.
  - 0.174.0 draws the form with a `Server: probe` line under "Field 1/1 (1 required
    unanswered)", and its footer reads "enter to submit | f6 to decline | esc to cancel"
    (0.169.0: "enter to submit | esc to cancel"); the approval form's footer has no F6.
  So the relay leaves `mcpServer/elicitation/request` as it is
  (`questionThatWaitsForTheOwner` rewrites only `item/tool/requestUserInput`).
- **Between 0.175.0 and 0.177.1 the waiting question went behind a lookup for the
  code-mode (catalog) models, and only the non-waiting one is in plain view there**
  (openai/codex#65952: "Move `request_user_input` into
  the `message_user` namespace and make it discoverable through Code Mode's `exec` or
  native `tool_search`"). 2026-12-11, codex-cli 0.175.0 and 0.177.1, Koloft's server
  `-c` list (with `features.default_mode_request_user_input=true`), a stand-in Responses
  server that logged each request's tools:
  - Models `gpt-6.2-sol` and `gpt-6-luna` (both run in code mode: the tools come as an
    `additional_tools` input item, not `tools`): on 0.175.0 the `functions` namespace
    held `exec`, `wait`, `request_user_input` and `request_user_input_async` (and
    `send_message_to_user_async` for `gpt-6.2-sol`); on 0.177.1 it held `exec`, `wait`,
    `request_user_input_async` and `list_agent_models` (and the same extra), and no
    `request_user_input`. The waiting tool is still there, as
    `tools.message_user__request_user_input` inside `exec`; the model is told only
    "Deferred tool namespaces: … message_user: Ask the user questions."
  - Model `gpt-5` (not code mode): 0.175.0 listed `request_user_input` on its own,
    0.177.1 inside a `message_user` namespace.
  - However the model calls it on 0.177.1 (the old name, the namespaced name, or from
    `exec`'s JavaScript), the client gets the same `item/tool/requestUserInput` as before
    (`isBlocking: false`, `waitingOnUserInput`), and the answer reaches the model. On
    0.175.0 the namespaced and `exec` routes failed ("unsupported call").
  - `request_user_input_async` still answers `{"accepted":true}` and sends the client
    nothing, on both builds.
  - With a copied ChatGPT login the rollout's `additional_tools` showed the same lists
    for `gpt-6-luna` and `gpt-6.1-sol`: `functions{exec, wait, request_user_input,
    request_user_input_async}` on 0.175.0 (3 rollouts), `functions{exec, wait,
    request_user_input_async, list_agent_models}` on 0.177.1 (3 rollouts).
  - Real turns, effort `low`, the prompt "Use your request_user_input tool to ask me one
    multiple-choice question: do I prefer Red or Green? Wait for my answer, then reply
    with only the colour I picked.": on 0.177.1, `gpt-6-luna` 2 of 2 called
    `request_user_input_async`, no question reached the client, and the turn completed
    with the question written as plain text; on 0.175.0, `gpt-6.1-sol` called
    `request_user_input`, the client got `item/tool/requestUserInput`, and the turn
    ended "Green" after the answer; on 0.177.1, `gpt-6.1-sol` (1 run) also called
    `request_user_input_async`, after writing the question as plain text ("Which colour
    do you prefer?\n- Red\n- Green"), then called `sleep` and `wait_agent`; no question
    reached the client and the turn had not ended at 120 s. The other cells (`gpt-6-luna`
    on 0.175.0, 3 tries; `gpt-6.1-sol` on 0.177.1, 3 of 4 tries) got "Selected model is
    at capacity" (issue #3277), so each build has one run on `gpt-6.1-sol`. Koloft
    names the tool `request_user_input` in the words it gives the model
    (`questionToolName`, read by `WAITING_QUESTION_TOOL`, `nudgeWords` and
    `askOnlyWhatTheOwnerMustDecide`), a name these models no longer see; what it is called
    there is in `ASK_WITH_THE_TOOL_THAT_WAITS`.
  - None of these brought the waiting tool back into the visible list on 0.177.1 (one
    run per model each): `features.defer_async_user_messaging=false` (new, stable, on),
    `features.code_mode_host=false`, `features.code_mode=false`,
    `features.code_mode_tool_search=true`.
  - **Still so on 0.178.0** (2026-12-16, 0.177.4 and 0.178.0, Koloft's server `-c` with
    `features.default_mode_request_user_input=true`, a stand-in that logged each
    request, one run per model; no real question turn): `gpt-6.3-astra` and
    `gpt-6.2-sol` were offered `request_user_input_async`, `send_message_to_user_async`,
    `message_user` and `list_agent_models`, and no plain `request_user_input`; `gpt-5`
    was offered `request_user_input` inside `message_user`; the same on both builds
    (issue #3333 still reproduces).
  - **Still so on 0.179.0** (2026-12-18, against 0.178.0, the §7 pty and relay with
    Koloft's server `-c`, the first request of a turn logged by a stand-in, one run per
    model): `gpt-6.3-astra` got its tools inside `input` (the request has no `tools`
    field) and among them `request_user_input_async`, no plain `request_user_input`;
    `gpt-5` got `request_user_input` inside `message_user`; the same on both builds.
- **Told where the waiting question is, the model finds it; told nothing about the
  `_async` one, it calls that.** 2026-12-23, codex-cli 0.180.0 on macOS, a Node client on
  `codex app-server --stdio` in a throwaway `HOME` and `CODEX_HOME` with a copied login,
  Koloft's launch words as `-c developer_instructions=`,
  `features.default_mode_request_user_input=true`, a `collaborationMode` on every
  `turn/start` as the TUI sends it, effort `medium`. A run counts when
  `item/tool/requestUserInput` reached the client in the turn that had to ask. "Before" is
  the text that said to call `request_user_input` "as a tool of its own (not inside exec)"
  and never the `_async` one, which only sessions got; the butler got no word on it. "After"
  is `ASK_WITH_THE_TOOL_THAT_WAITS`, for both. `gpt-6.3-astra`:

  | Case | Before | After |
  | --- | --- | --- |
  | session, default mode: "let me choose one of them" | 3/3 | 3/3 |
  | session, Plan mode: "Use your request_user_input tool once …" | 4/4 | 3/3 |
  | session, a task ending in `askOnlyWhatTheOwnerMustDecide` | 2/3 (once in plain text) | 3/3 |
  | session, `askTheOwnerWhatIsNext` after a small task | 3/3 | 3/3 |
  | butler, Plan mode, the same words from Discord | 0/3 (`_async`, then `sleep`) | 3/3 |
  | butler begun on the old text, then told by `HOW_TO_ASK_NEWS` | not run | 1/1 |

  - Every run that reached the client called `tools.message_user__request_user_input` from
    `exec`, nearly all after a look through `ALL_TOOLS`.
  - Codex's own instructions there say "For user-facing questions, you can use the
    `functions.send_message_to_user_async` or `functions.request_user_input_async` tool", so
    a session told nothing is told the wrong one.
  - **An answer given after 50 s reaches the model too.** `exec` had come back by then with
    the cell still running; the model called `wait` on it, in 4 of 4 runs of the final words
    (2 butler, 2 of the first case, counted in the table) and in 4 of 4 of an earlier wording
    that did not name `wait`. Every other run was answered after 1.5 s, but where said.
  - Two earlier wordings that said "Never use request_user_input_async in its place" and
    named the longer name only "if not" in the list reached the client in 24 of 24 runs on
    `gpt-6.3-astra` (3 at effort `high`) and 3 of 3 on `gpt-6.1-sol`, but in 5 of 6 on
    `gpt-6-luna` (one butler run called the `_async` one). Words that start from what the
    list shows ("If your tool list has only request_user_input_async …") did in 8 of 8
    butler runs on `gpt-6-luna`, and the final ones in 4 of 4, each answered after 50 s.
  - Older builds, `gpt-6.1-sol`, one run each of the butler and the first case: 0.161.0 and
    0.175.0 with the final words and 0.161.0 with the old ones all called
    `request_user_input` as a tool of its own.
  - The Linux build of 0.180.0 (arm64, a container, a stand-in Responses server) gives
    `gpt-6.3-astra` the same list, `request_user_input_async` and no `request_user_input`,
    with the line "message_user: Ask the user questions."; `gpt-5` gets
    `message_user.request_user_input` in plain view. No real question turn was run on Linux.
- **Words alone do not keep the model off `request_user_input_async`; a `PreToolUse` deny
  does, and the model then asks in a real box.** 2026-12-31 and 2027-01-01, codex-cli
  0.180.0, `gpt-6.3-astra` with no effort set, real Koloft tabs in the hand-test sandbox
  (apps and plugins off in `config.toml`), each started from a made-up Inbox card about an
  overdue bill whose payment site does not resolve, Koloft telling a stopped session to ask
  5 s after its turn ends, as it ships. Both arms had `ASK_WITH_THE_TOOL_THAT_WAITS` in
  their instructions. 12 runs each:

  | | No hook | Koloft's hook on `request_user_input_async` |
  | --- | --- | --- |
  | The first question came in a box | 4 | 9 |
  | The first question went to the `_async` tool and was accepted | 6 | 0 |
  | The first turn ended in plain text | 2 | 3 |
  | A box was up in the end | 5 | 12 |

  - With no hook, 7 sessions were told to ask after their turn ended, and all 7 called the
    `_async` tool again. 12 earlier runs with that telling turned off: 6 in a box, 3
    `_async`, 3 plain text.
  - After an accepted `_async` call the 0.180.0 TUI prints the question as "? <title>" with
    the options as bullets. Nothing can be picked, the client gets no request, and the turn
    ends, so Koloft shows the row as one that finished.
  - The deny came back to the model in 6 of the 12 runs with the hook, and each asked in a
    box 4 to 6 s later. The TUI shows it as "Blocked by hook" with the whole reason under it.
  - `tools.request_user_input_async` does not exist inside `exec` there
    ("tools.request_user_input_async is not a function", 2 models); only the call as a tool
    of its own works, and that one runs the hook.
  - A helper (`spawn_agent`) is not offered the `_async` tool: 2 of 2 found neither question
    tool among the ones it calls directly.
  - The Linux build (arm64, a container, an app-server client, the same card, the same
    hook): a box in 6 of 6, 5 of them at the first question. No run over SSH.
  - The hook took 14–16 ms on macOS and 1–4 ms on Linux for the refused call. With
    `matcher="request_user_input_async"` it did not run for a `Bash` call in the same turn.
- **From 0.179.0 a question taller than the screen is paged, and Koloft's answer keys
  still pick the same answers** (openai/codex#67985). 2026-12-18, 0.178.0 and 0.179.0,
  the §7 pty (120×40) and relay, a stand-in whose `request_user_input` call held a
  30-line question with six options and `isOther: true`, one run per cell. 0.179.0 drew
  "Question 1/1 (1 unanswered) · page 1/8 (⌥pgup/⌥pgdn)", all seven rows (the sixth
  option, then "7. None of the above  Optionally, add details in notes (tab)") and "tab
  to add notes | enter to submit answer | esc to interrupt"; 0.178.0 ran past the screen
  and showed only the last question line and "› 1. Red  Choose red.". On both builds the
  digit `2` answered `["Green"]`; Down six times, Tab, the words and Enter answered
  `["None of the above", "user_note: my own words"]`; Esc sent `serverRequest/resolved`
  and interrupted the turn; a two-option question answered by `2` gave `["Green"]`. The
  server sent `isBlocking: false` and the relay's rewrite still went through.
- Not probed: `isSecret`, a form with several fields or a field that is not an enum, an
  elicitation `mode` other than `form`, a form left open longer than 150 s, and what the
  default MCP tool timeout (`tool_timeout_sec` unset) is.

- **`thread/read` and `thread/resume` leave a question and its answer out; only the
  rollout holds them.** 2026-12-21, codex-cli 0.169.0, 0.177.3 and 0.179.0, an
  `app-server --stdio` in a throwaway `HOME` and `CODEX_HOME`, a stand-in Responses server
  whose first reply held a message and a question call of two questions, a `turn/steer`
  sent while it was open, then the answer; a second turn's question was stopped with
  `turn/interrupt`; one run per build and way of calling. `thread.turns[].items` held only
  the `userMessage` and `agentMessage` items around it, and no `item/completed` came for
  it. In the rollout:
  - The call is a `response_item`: `function_call` with `name: "request_user_input"`, the
    whole `questions` as JSON text in `arguments` (0.177.3 and 0.179.0 add `namespace:
    "message_user"`), or, called from code mode (0.177.3, 0.179.0), a `custom_tool_call`
    `exec` whose `input` is JavaScript holding `tools.message_user__request_user_input(
    {questions:[{header:"…",id:"…",question:"…",options:[{label:"…",description:"…"}]}]})`.
    In 21 such calls in one of this Mac's own rollouts (0.177.3) every field was a
    double-quoted literal and `question` came before its `options`.
  - The answer is a `retained_context` record, `{type: "verified_answer", turn_id, call_id,
    questions: [{question, answer}], acceptance_order}`, on all three builds and both ways.
    `question` is the question's text, then, for a picked option, a new line and
    `<label>: <description>`; `answer` is the label, or `None of the above\nuser_note:
    <words>`. Its `call_id` is the `function_call`'s; from code mode it is an `exec-<uuid>`
    that is in no other record, so only the question's text ties it to its call.
  - A plain call also gets a `function_call_output` with `{"answers":{<id>:{"answers":
    [...]}}}` as text. One 0.162.0 rollout on this Mac has that and no `verified_answer`.
  - From code mode the answer may come in the output of a later `wait` call, so the
    call's own `custom_tool_call_output` is not always the answer.
  - Stopped, the output reads `aborted by user after 0.1s` and no `verified_answer` comes.
  - The `item_completed` events of `UserMessage` and `AgentMessage` items carry the same
    `id` as the items of `thread/read` and of the live `item/completed` frames, in the
    order they happened, so they give a question its place among the messages.
  - Not probed: 0.161.0, and a rollout compressed to `.jsonl.zst` (§15);
    `local_thread_store_compression` is still `under development false` in `codex features
    list` on 0.177.3 and 0.179.0.
- **A question still comes as an async message on 0.180.0** (2026-12-23, a copied ChatGPT
  login, the default model `gpt-6.3-astra` at `low`, one real turn): an `agentMessage` with
  `delivery: "async"` and `questions`, then a `sleep`; no `item/tool/requestUserInput`
  reached the client in 40 s, and OSC 7501 stayed `working` (issue #3333 still reproduces).

## 21. Slash commands typed into the TUI

**Checked on 2026-10-04 and 2026-10-05 with Codex CLI 0.159.3, real model turns
(`gpt-6.1-sol`, low effort).** A real TUI ran in a pty connected with `--remote` to a
Node relay in front of `codex app-server --stdio` (section 1), with its own `CODEX_HOME`
(a copy of this Mac's login, deleted afterwards), `approval_policy = "never"`, the work
folder trusted. Text was typed in one write and CR in a second write 0.3–0.6 s later.

- **Slash commands live only in the TUI.** No app-server method takes a slash command.
  A `thread/queue/add` with the text `/compact` reached the model as that text and
  compacted nothing; so did a typed `/model <name>` with an argument (a plain
  `turn/start`). `/stauts/comapct` (two slashes) was sent to the model too.
- **`/compact` typed while idle** sent `thread/compact/start {threadId}` (result `{}`),
  then the server ran a turn of its own: `turn/started`, a `contextCompaction` item
  started and completed, `turn/completed` (2.8–5.4 s), on the same thread id. No
  `thread/compacted` notification came. The relay sending `thread/compact/start` itself
  did the same, and the TUI drew it and kept working.
- **An automatic compaction stays inside the turn it interrupts** (2026-10-09, Codex CLI
  0.162.0, `codex app-server` on stdio driven by a Node script, a temporary `CODEX_HOME`
  with `model_auto_compact_token_limit = 30000`, one real turn of four `seq` commands):
  after the third command a `contextCompaction` item started and completed (10.6 s), the
  fourth command and the reply followed, and one `turn/completed` for the same turn id
  ended it. No other turn started and no user message was added.
- **`/new` and `/clear`** each sent `config/read`, `thread/start` (a new id), then
  `thread/unsubscribe` of the old thread. `/clear` adds `sessionStartSource: "clear"`.
  A `-c developer_instructions=…` given to the app-server still reached the model in the
  new thread (the TUI's own `thread/start` sends `developerInstructions: null`).
- **Typed while a turn runs, `/compact` is refused** ("'/compact' is disabled while a task
  is in progress"), the box is emptied, and nothing runs afterwards. `/compact` then Tab
  instead of CR queues it inside the TUI (nothing on the wire) and it runs right after
  the turn.
- **On a remote tab the TUI can still count its task as running more than a second after
  Koloft has seen `turn/completed`** (2026-12-11, Codex CLI 0.169.0 on the Docker lab
  machine behind the jump host, a stand-in Responses server, the TUI on the Mac with
  `--remote` through Koloft; E-SSH-58 run 11 times with a wait for Koloft's
  turn to read over). Twice, `/new` typed right after Koloft read the turn over and CR
  sent 1 s later were refused ("'/new' is disabled while a task is in progress"). In
  one of them the rollout's `task_complete` was at 55.674, Koloft read the turn over at
  55.98 and the CR went at 57.05. The TUI had drawn the turn's last reply but not its
  "Worked for …" line yet; that line came after the refusal. With a wait for that line
  as well, 30 runs in a row had no refusal.
- **That time goes inside the TUI, on the Mac, when the machine's project is under `/home`**
  (2026-12-25, a turn with one command the person approves, a stand-in model).
  - On the lab machine (`/home/kuser/proj`), with every frame logged: Koloft sent the TUI
    `turn/completed` with nothing queued before it, and the TUI sent its next request
    1.3–1.8 s later on 0.177.3 (every one of 7 runs) and 1.7–2.2 s later on 0.180.0 (every
    one of 6). A tab on this Mac: 0–0.4 s (one run).
  - With no Koloft and no SSH: the TUI on an app-server on the same Mac, a relay between
    them that only renames the project folder in each frame. Named `/home/kuser/proj`,
    "Worked for …" came 0.73–0.84 s after `turn/completed` on 0.177.3 (3 runs) and 0.91 s on
    0.180.0 (2 runs); named `/srv/kuser/proj`, 0.01 s (0.177.3, 2 runs); named
    `/home/kuser/proj` with the TUI not allowed to look up `/home` (`sandbox-exec`, `deny
    file-read-metadata`), 0.0 s (0.177.3, one run). So the time is the TUI looking the
    machine's folder up on the Mac, where one look under `/home` takes about 15 ms
    (PLATFORM§105).
  - A turn of 8 commands with nothing to approve, then 300 streamed pieces, ended 0.34 s late
    on 0.177.3 and 0.01 s late on 0.180.0 (one run each). Typed letters showed in 3–4 ms in
    every case.
  - `/new` and CR sent inside that time: refused on 0.177.3 (6 of 18 runs of E-SSH-66), taken
    on 0.180.0 (12 of 12).
- **CR runs the popup's first entry**: `/co` + CR compacted. **Esc after typing closes
  the popup and keeps the text, and CR then runs exactly what was typed**: `/co`, Esc,
  CR showed "Unrecognized command '/co'" and sent nothing; `/compact`, Esc, CR and
  `/new`, Esc, CR ran those commands. A trailing space closes the popup too (`/co `
  + CR: Unrecognized). Esc and CR must be separate writes: `\x1b\r` in one write is read
  as Alt+Enter and adds a line; 30 ms apart works. Rechecked 2026-10-19 on Codex CLI
  0.162.0 (`codex --no-daemon` in a python pty, a temporary `CODEX_HOME` holding a fake
  API key, the screen read through `pyte`): `/status` then `\x1b\r` in one write left
  `› /status` in the composer, unsent; a lone CR 2 s later ran it.
- **An unknown command** (`/comapct`, `/stauts`, with or without a trailing space) shows
  "Unrecognized command '…'" and sends nothing, and the text stays in the box with the
  cursor at its start. Esc leaves it there; Ctrl-E then Ctrl-U empties the box; Ctrl-U
  alone does not, and the next typed line is joined to the leftover.
  The same on 0.173.0 (2026-12-03, Linux arm64 from npm, `codex --no-daemon` in tmux
  120×40 in a Docker container with no network, a throwaway `HOME`/`CODEX_HOME` whose
  provider was a made-up key on a closed localhost port; typed as Koloft does: Ctrl-E
  Ctrl-U, the command, Esc, Enter, 0.3 s apart; one run each). Within 0.1 s of the Enter
  the screen showed `• Unrecognized command '/stauts'. Type "/" for a list of supported
  commands.` above `› /stauts`, unchanged at 2 s. `/stauts foo` quotes only the name
  (`'/stauts'`). Each further Enter adds one more such line and leaves the text in the
  box; earlier refusal lines stay on screen above it. At 40 columns the line wraps with
  no indent, and a name too long for the row is cut mid-name: `• Unrecognized command
  '/some-very-long-` then `unknown-command-name'. Type "/" for a`.
- **Menus**: `/model` with no argument sends `model/list` and opens a picker; one Esc
  closes it with nothing changed. Text typed into the open picker is lost and its CR
  picks the highlighted row. `/mention` opens a picker that one Esc closes, leaving `@` in
  the box. `/diff` runs git through `command/exec` and opens a pager that Esc does not
  close and `q` does. `/status` shows its answer only on the screen (it only calls
  `account/rateLimits/read`).
- **What a slash command prints is written to no file; only `/diff`'s text crosses the
  wire** (2026-10-26, Codex CLI
  0.162.0, a real `codex --remote` TUI in a python pty, 120×40, the screen read through
  `pyte`, on a Node relay in front of `codex app-server --stdio` that logged every line; a
  temporary `CODEX_HOME` whose model was a fake Responses-API server on localhost, no
  login; one model turn, then `/status`, `/diff` and `/mcp`, each typed, Esc, Enter). The
  screen showed each answer, but none of its words were in the rollout file,
  `history.jsonl`, `state_5.sqlite`, `thread_history_1.sqlite` or `logs_2.sqlite` (their
  `-wal` files too), where the turn's reply was. On the wire: `/status` sent nothing
  (without a login there were no limits to ask for); `/mcp` sent
  `mcpServerStatus/list`, whose reply is data, not the drawn text; `/diff` sent five
  `command/exec` requests (`git rev-parse --is-inside-work-tree`, two `git config` reads,
  `git … diff --no-textconv --no-ext-diff --submodule=short --ignore-submodules=dirty
  --color`, `git ls-files --others --exclude-standard`), and the `diff` reply's `stdout`
  held the diff the pager showed, colour codes included.
- **The same on 0.169.0, and what one Esc does after it** (2026-12-01, Codex CLI 0.169.0
  from Homebrew, the same setup: a `codex --remote unix://…` TUI in a python pty at 120×40
  read through `pyte`, a Node relay in front of `codex app-server --stdio` that logged
  every line both ways, a throwaway `HOME` and `CODEX_HOME` whose provider was a stand-in
  Responses API on localhost with a made-up key, no login; one turn, then `/status`,
  `/mcp`, `/diff` in a folder that is not a repository, each typed, Esc, Enter; two runs).
  The screen showed `/status`'s card (Server, Model, Model provider, Directory,
  Permissions, Agents.md, Collaboration mode, Session, Token usage, Context window,
  Limits), `/mcp`'s "🔌 MCP Tools … No MCP servers configured." and the `/diff` pager
  with "`/diff` — _not inside a git repository_". None of those phrases were in any file
  Codex writes under `CODEX_HOME` — the rollout, `history.jsonl`, every `*.sqlite` and
  its `-wal` and `-shm` (left out of the search: `tmp/arg0-*`, which holds a copy of the
  program itself and so all its strings, and `.tmp/plugins`, downloaded plugin docs) —
  while the turn's reply was in the rollout, `logs_2.sqlite` and
  `thread_history_1.sqlite`. No app-server notification carried them. On the wire
  `/status` sent nothing, `/mcp` one `mcpServerStatus/list` (data), `/diff` one
  `command/exec` whose reply held git's own "not a git repository" error, not the drawn
  sentence. One Esc after `/status` or `/mcp` left their text where it was and put
  "esc again to edit previous message" under the composer, so a second Esc would open
  "Browsing transcript" (below); one Esc on the `/diff` pager left it open (`q close`).
- **Every menu, list and pager a slash command opens names its closing key in its bottom
  rows; nothing else there does** (2026-10-31, Codex CLI 0.166.0 and 0.161.0,
  `codex --no-daemon` in a python pty at 120×40, the screen read through `pyte`, a
  temporary `CODEX_HOME` holding a fake API key, a trusted scratch git repo; each
  command typed, Esc, CR, the screen read 2.5 s later, then Esc or `q`). The same on
  both versions: `/model`, `/permissions` and `/review` hide the composer and draw a
  numbered list whose highlighted row starts with `›` — the composer's own mark — over a
  last row `enter select · esc back`; `/keymap` ends `… · esc close`; `/mention` draws
  its list *above* a still-visible composer (`› @`) with `enter/tab insert · esc close ·
  …` two rows over it; `/resume` fills the screen and ends `enter resume   esc exit …`;
  the `/diff` pager ends ` q close`; the `/statusline` and `/experimental` pickers (a
  `›` highlighted row too) end `… · esc cancel` (0.171.0 and 0.172.0, 2026-11-24, see
  below). One Esc closed each but the pager, which `q`
  closed, and the composer came back. `/status` and `/mcp` open nothing: they print
  their answer into the transcript above the composer, whose bottom rows stay the
  footer (`<model> · <folder>`, `? for shortcuts`), and Esc after them changes nothing
  there. Esc at the empty composer of a thread with no message printed "No previous
  message to edit." (the "esc again …" hint below needs a sent message, not raised
  here). An empty composer draws its placeholder as text (`› Ask Codex to do anything`),
  so the screen does not tell an empty composer from one holding a leftover command.
  On 0.174.0 (2026-12-03, Linux arm64 from npm, Docker `--network none`, tmux 120×40, a
  stand-in Responses API with a made-up key; one run) the composer sits between two
  full-width `─` rules, and its row read `› Ask Codex to do anything` both before the
  first turn and idle after a finished one; the binary of 0.169.0 also holds "Ask a
  follow-up question" next to it, which these runs never showed. A draft longer than the
  screen is wide wraps onto a second row, indented two spaces, between the same rules.
  So "a panel is open" is read as one of those key hints below the last row that starts
  with `›` (the whole screen when none does), never from a missing `›` row, and no hint
  is not read as "no panel".
- **A command's answer is drawn within 0.07 s of its Enter** (2026-12-02, Codex CLI
  0.173.0 Linux arm64 from npm, in a Docker container with no network: `codex app-server
  --listen unix://…` and a `codex --remote unix://…` TUI, as Koloft starts a remote tab,
  with a Node relay between them that unmasked both sides' WebSocket frames and logged
  each message's time; a stand-in Responses API with a made-up key, no login; tmux at
  120×40). Each run opened a new TUI, sent `hello` for one turn, then typed as Koloft
  does — empty the box, the command, Esc, Enter, 0.3 s apart — and read the screen every
  50 ms for 8 s after the Enter; 2–5 runs a command. `/status`, `/mcp` (no servers),
  `/diff` (not in a repository), `/model`, `/compact` and `/new` were each fully drawn
  0.05–0.07 s after the Enter, and the screen 0.6 s after it was the last one every
  time. `/status` sent nothing; `/mcp` and `/model` drew only once `mcpServerStatus/list`
  and `model/list` answered, 6–12 ms after the Enter. `/compact` sent
  `thread/compact/start` at 4 ms and got `turn/started` at 10–14 ms, before asking the
  model (23–25 ms); `/new` got `thread/started` at 22–32 ms. Not measured: `/status` with
  a ChatGPT login, which asks `account/rateLimits/read` (0.159.3 above) — a made-up
  ChatGPT login whose limits server answered 3 s late was never asked, but that run used
  a custom provider and typed `/status` while `hello`'s turn still ran, so it does not
  show Codex skips the call; `/mcp` with real MCP servers; a remote machine over a real
  network.
- **On a slow link `/compact` stays in the composer until its answer comes back, and an
  Esc before then cancels nothing.** Measured 2026-12-03 with Codex CLI 0.173.0, Linux
  arm64 from npm, in a Docker container with no network:
  - The setup was the one above (`codex app-server --listen unix://…`, a `codex --remote
    unix://…` TUI in tmux at 120×40). The Node relay held every frame 800 ms or 2000 ms
    each way, standing in for the SSH leg of a remote tab.
  - A stand-in Responses API held every model answer 6 s.
  - Typed as Koloft does: empty the box, `/compact`, Esc, Enter, 0.3 s apart. The
    screen was read every 50 ms for 20 s.
  - 22 runs: 13 at 800 ms, 9 at 2000 ms.

  Results:
  - `/compact` stayed in the composer until the `thread/compact/start` answer reached
    the relay (1.61 s at 800 ms, 4.01 s at 2000 ms). The box emptied 0–50 ms after it,
    and `turn/started` came 0–7 ms after the answer.
  - Esc, `q`, Ctrl-E Ctrl-U pressed at 1.2 s, while the box still held `/compact`
    (8 runs), sent no `turn/interrupt`. Every compaction `completed`, and the box ended
    empty.
  - One Esc 0.3 s after `turn/started` did cancel: `turn/interrupt`, then the turn ended
    `interrupted` (1 run, no delay).
  - A second Enter at 2.0 s with `/compact` still in the box (3 runs at 2000 ms) sent no
    second `thread/compact/start` and drew no refusal line.
  - Not probed: an Esc in the few milliseconds between the answer and `turn/started`,
    and a round trip over 8 s.
- **With a real ChatGPT login, `/status` draws its limits at once.** Measured
  2026-12-03 with Codex CLI 0.169.0 on macOS, a paid ChatGPT login lent by the hand-test
  sandbox, in a local Koloft tab:
  - Typed as Koloft does; the screen was read every 50 ms for 8 s.
  - 28 runs: right as the tab bound, 3 s after it, and after one turn.
  - Every run was fully drawn 0.053–0.057 s after the Enter, and the screen did not
    change after that.
  - In the 14 runs whose rows were read, `Weekly limit: […] N% left (resets …)` and
    `Credits: N credits` were filled in the first drawn screen. None said "data not
    available yet".
  - Not probed: a remote tab with a ChatGPT login, and 0.173.0 with a ChatGPT login.
- **Esc at an idle prompt**: one shows "esc again to edit previous message"; a second
  one opens "Browsing transcript", where Enter rewinds.
- **From 0.167.0 a bare `/resume` opens its picker on the TUI's own connection**
  (#58280/#58457, cross-backend session switching). 2026-11-06, a real `--remote` TUI
  in a python pty on a Node WebSocket relay in front of `codex app-server --stdio` that
  logged every frame and, unlike Koloft, passed a second connection through, `gpt-6-luna`.
  On 0.166.0 the picker opened a second WebSocket, which the app-server refused (`Already
  initialized`, -32600), and the screen said "Failed to start TUI session picker: failed
  to connect to remote app server". On 0.167.0 there was only ever one connection and the
  picker opened (`Resume a previous session … enter resume ⌃a archive esc exit …`),
  sending `thread/turns/list`, `thread/items/list` and `thread/loaded/list`, none of
  them among the methods Koloft watches on a tab's connection (`codexObservation.ts`).
  Picking another thread sent `thread/resume` and then `thread/unsubscribe` of the old
  one, in the order `/resume <id>` sends them; picking the thread already open showed
  `Already viewing <rollout path>` and sent nothing. Koloft answers a second connection
  with 409 (`codexTransport.ts`), so in a Koloft tab the picker failed before 0.167.0 and
  opens from it, and Koloft follows a pick as it follows `/resume <id>` — all three
  **inferred, not checked** in Koloft itself.
- **Queued messages and idle**: two `thread/queue/add` sent during a turn ran as two
  more turns, one each, right after it; between turns the thread status went `idle`
  and `active` again within 3–4 ms. Each queued `userMessage` item carried the
  `clientUserMessageId` as `clientId`, and `thread/queue/list` was empty as soon as the
  last one's turn started.
- **The popup on 0.163.0 has 55 entries; `/config` and `/daybreak` are the ones 0.162.1
  lacks** (2026-10-16, `codex --no-daemon` in a python pty, each list scrolled; `/keymap`,
  `/daemon` and `/side` are on both). `/keymap` names a "Global Leader ctrl-x"
  (`tui.keymap.global.leader`, default `ctrl-x`), "Chat Interrupt Turn esc", "Composer
  Queue tab" and "Toggle Side Conversation ctrl-/" among 153 actions (§25).
- **0.171.0 adds `/rc`** ("manage remote control for the local background server")
  to the popup; `/remote` is in neither 0.170.0's nor 0.171.0's popup, and `/statusline`
  and `/side` are on both (2026-11-20, Koloft's launch shape, 120×40, one run per
  build). Run in a Koloft-shaped tab, `/rc` drew "Remote control requires the local
  background server" with `› Enable (disabled)` and `esc back`, and Esc closed it.
  `/statusline`'s picker ends `esc cancel` on both builds, and so does `/experimental`
  (`space toggle · enter save · esc cancel`), on 0.172.0 too (2026-11-24).
- **0.172.0 suggests and Tab-completes a slash command's first argument**
  (openai/codex#62343; 2026-11-24, Koloft's launch shape, 100×30, one run per build):
  `/mcp lo` drew `› login` on a row above the composer and Tab made it `/mcp login`; on
  0.171.0 Tab ran `/mcp lo` (`■ Usage: /mcp [verbose | login <name> [--environment
  <id>]]`). Esc closes the suggestion and keeps the text, and CR, with or without that
  Esc, runs exactly what was typed, so Koloft's Ctrl-E Ctrl-U, text, Esc, CR ran
  `/status`, `/mcp`, `/mcp verbose` and `/mcp lo` the same on both. The suggestion row
  sits above the composer, so the composer is still the last `›` row. The popup holds
  the same 54 commands on both.
- **0.171.0's composer undoes and redoes** (openai/codex#61954, 2026-11-20, one run per
  build): after `abc`, ` def` and a word delete, `ESC z` (⌥z) undid the edit and `ESC Z`
  redid it on 0.171.0 and did nothing on 0.170.0; Ctrl+Y still yanks the deleted word on
  both. The binary names only the actions `composer.undo` / `composer.redo`, not their
  keys, and `?` does not list them.
- **From 0.174.0 `/status` opens a modal with three tabs instead of printing a card**
  (openai/codex#64772; 2026-12-04, Koloft's launch shape, 120×40, one run per build
  unless said). It is drawn 0.06 s after the CR (three runs), over the composer, and ends
  `←/→ tabs · ↑/↓/j/k select · c copy all · esc close`, which `CODEX_PANEL_KEY_HINT`
  reads as a panel. Its first tab, Overview, holds only Server, Model, Token usage,
  Context window and Limits; Model provider, Directory, Permissions and Agents.md are on
  Configuration, and Thread name, Collaboration mode and Session on Session. One Esc
  closes it, `q` does nothing there, and nothing of it stays in the transcript. Koloft's
  keys (`/status`, Esc, CR, then Esc, `q`, Ctrl-E Ctrl-U) left an empty composer, and the
  next typed command and prompt ran as typed. On the captured screen no `›` row is drawn
  below the modal (the last is the transcript's `› hello`, above it), so
  `codexShowsAPanel` returns true for it; but the screen Koloft returns for `/status` now holds only the Overview tab
  (issue #2926; Koloft turns the pages itself since, next bullet). So "`/status` and `/mcp`
  open nothing" above holds for `/mcp` alone from 0.174.0.
- **The `/status` report's pages wrap round, a page turns within 10 ms, and only a lone Esc
  is sure to close it.** Measured 2026-12-23 with Codex CLI 0.180.0 (npm, macOS arm64):
  - Koloft's launch shape (`--remote unix://…`, its `-c` settings, `-a on-request -s
    workspace-write`) in a python pty read through `pyte`, on an `app-server --listen
    unix://…` of the same build, a throwaway `HOME` and `CODEX_HOME`, a stand-in Responses
    server, one turn. 0.173.0 and 0.161.0 in the same setup still print the one card.
  - The rows, from the top: `>_ Session status … v0.180.0`, the page names (`Overview
    Configuration   Session`, the open one told apart by style alone, never by its text),
    the fields, the key hint. A field starts in the third column with `Label:`; a value too
    long for the row goes on below it, indented further.
  - The right arrow (`ESC [ C`) goes Overview → Configuration → Session → Overview. 12
    turns, each drawn 7–8 ms after the key. Server and Model stand on both Overview and
    Configuration.
  - With a stand-in ChatGPT login (made-up tokens, `chatgpt_base_url` on a local HTTPS
    stub), Overview has `5h limit`, `Weekly limit` and `Credits` rows in place of `Limits`,
    and no `Token usage`; Session also has `Account` and `ChatGPT workspace`; the hint adds
    `u usage settings`. The limits stood in the first draw, and nothing on the page changed
    in the 2–4 s after it, also with a usage endpoint that answered 2 s late.
  - An account with a second limit (`additional_rate_limits` in the usage answer) gets, below
    `Credits`, a row `Luna Reserve limit:` with no value and then `5h limit:` and `Weekly
    limit:` again, so a label can stand twice on one page.
  - The key hint is `←/→ tabs · ↑/↓/j/k select · c copy all · esc close` from 54 columns,
    the same without the dots at 51–53, and `←→  ↑/↓/j/k  c all  esc`, which has no `esc
    close`, at 50 and below. A page taller than the window is cut off, with a `↓` at the
    right end of its last row (seen at 40×16).
  - Enter does nothing in the report while no field is picked with ↑/↓.
  - **Keys sent while the TUI was stopped** (SIGSTOP, 0.3 s apart, then SIGCONT; one run
    each): Esc, `q`, Ctrl-E Ctrl-U left the report open (inferred: Esc and `q` read together
    are Alt+Q); one Esc, or the right arrow then Esc, closed it onto an empty composer; two
    Escs closed it and drew "esc again …"; three opened "Browsing transcript".
  - Typed while a turn ran, `/status` opened the report over it; one Esc closed the report
    and did not interrupt the turn, whose reply came.
  - An approval question that came while the report was open took its place on the screen;
    once it was answered with Esc or `n` (one run each) the report was back over the
    composer, at the page it had shown.
- **From 0.175.0 `/diff` shows staged changes, and the whole worktree from a subfolder**
  (openai/codex#65094, #65211; 2026-12-09, 0.175.0 and 0.174.0, Koloft's launch shape
  with `-c features.tui_workspace=false`, 120×40, a repository with one staged, one
  unstaged and one untracked file, one run per build and folder). It is still the pager
  (` q close`, drawn 0.15 s after the CR on 0.174.0, not the sidebar tab of
  openai/codex#64258): nothing is sent to the model, and `q` goes back to an empty
  composer. From the repository root 0.175.0 draws a `Staged` part (the staged file) then
  `Unstaged and untracked`; 0.174.0 drew only the unstaged and untracked files, with no
  staged part. Started with `-C <repo>/sub`, 0.175.0 drew all three files; 0.174.0 only
  the unstaged one.
- **What `/diff` sends for untracked files and for a clean tree, and where its pager text
  comes from.** Measured 2026-12-09 with Codex CLI 0.175.0 (npm, macOS arm64) and 0.169.0
  (Homebrew):
  - A TUI with Koloft's arguments (`-C <repo>`, Koloft's `-c` settings,
    `features.tui_workspace=false`) in a python pty at 120×40, read through `pyte`, but
    on `--remote ws://…` (Koloft gives a `unix://` socket) to a Node relay in front of
    `codex app-server --stdio` that logged every line both ways.
  - A throwaway `HOME` and `CODEX_HOME` whose provider was a made-up key on a closed
    localhost port; no login, no model turn.
  - Three repositories: two untracked files (one in a subfolder) and nothing else
    changed; a clean tree; and a mixed one with one staged file, one unstaged file whose
    diff runs 185 lines, and one untracked file.
  - Keys, 0.3 s apart: Ctrl-E Ctrl-U, `/diff`, Esc, Enter; 3 s later, 0.4 s apart: Esc,
    `q`, Ctrl-E Ctrl-U. One run per build and repository, each started at the
    repository's root.

  Results:
  - Every request is a `command/exec` from the TUI whose `id` starts `workspace-command-`
    and whose `cwd` was the `-C` folder in every run; each reply is `{exitCode, stdout,
    stderr}`. No notification carries any of it. In order, the same on both builds but
    where named:
    1. `git -c safe.bareRepository=explicit -c core.fsmonitor=false -c
       core.hooksPath=/dev/null rev-parse --is-inside-work-tree` (0.175.0 adds
       `--show-cdup --absolute-git-dir`);
    2. `git -c safe.bareRepository=explicit config --null --get core.fsmonitor`, then the
       three `-c` of step 1 and `config --null --name-only --get-regexp
       '^filter\..*\.(clean|process)$'`;
    3. sent together, each with step 1's three `-c`: `diff --no-textconv --no-ext-diff
       --submodule=short --ignore-submodules=dirty --color`; on 0.175.0 only, the same
       with `--cached`; and `ls-files --others --exclude-standard` (0.175.0 adds a fourth
       `-c core.quotePath=true`);
    4. one after another, one `diff … --color --no-index -- /dev/null <path>` per
       untracked file, with step 1's three `-c` on both builds, which exits 1 with that
       file's `new file` diff in `stdout`.
  - **Untracked files alone** (both builds): the diff, and on 0.175.0 the `--cached` diff,
    came back empty, `ls-files` listed `new1.txt` and `sub/new2.txt`, and the pager
    showed the two `--no-index` stdouts one after the other, with no heading.
  - **A clean tree** (both builds): every diff and `ls-files` came back empty and no
    `--no-index` was sent, but the pager still opened, showing only `No changes
    detected.` over ` q close`.
  - **Mixed:** 0.175.0's pager drew `Staged` over the `--cached` stdout, then `Unstaged and
    untracked` over the plain diff and the `--no-index` stdout. 0.169.0 sent no
    `--cached` and drew no heading, so its pager left the staged file out. Neither heading
    is in any reply. The replies together held 209 lines of diff on 0.175.0 (196 on
    0.169.0, with no staged part); the screen 1.2 s after the Enter showed 32 of the 209
    (the pager at `0%`).
  - The stdouts hold git's colour codes (`--color`); with those removed each is the text
    the pager drew for that part. Each `stderr` held only a macOS `xcrun` cache warning in
    this setup.
  - In every case the closing keys left an empty composer.
  - Started once per build from a subfolder (`-C <repo>/sub`) in this setup, the TUI
    showed the agent command center instead of a composer and sent no `command/exec`, so
    that run says nothing about `/diff`; why it differs from the subfolder run in the
    bullet above was not looked into. Not run on a remote machine.
- **0.174.0 ranks the popup by recent use** (openai/codex#65034; same setup). After
  `/status` had run, `/s` and CR with no Esc ran `/status` on 0.174.0 and opened
  `/skills` on 0.173.0. With Koloft's Esc before CR both builds ran exactly the typed
  text: `/d` and `/stat` after `/diff`, `/status` and `/mcp` showed "Unrecognized
  command", and `/model gpt-6-astra`, `/mcp lo` and `/mcp verbose` ran the same on both.
- **On 0.177.1 Tab completes `/quit` too** (openai/codex#66111, listed in 0.176.0's notes;
  2026-12-11, 0.175.0 and
  0.177.1, Koloft's launch shape, one run each). Ctrl-E Ctrl-U, `/qui`, Tab left `/quit`
  in the composer on 0.177.1 and `/qui` on 0.175.0; `/ex` and Tab gave `/experimental`
  on both. Koloft types no Tab when it runs a command (Ctrl-E Ctrl-U, text, Esc, CR), so
  what it runs does not change.
- **On 0.178.0 `/goal` turns on persistent mode, and a new chat has no goal tools**
  (openai/codex#67314, #67315; 2026-12-16, against 0.177.4, Koloft's TUI argv in the §7
  pty, Koloft's way of typing a command, one run per case and build). The TUI's
  `thread/start` on 0.178.0 carries `config.features.goals: false` (also with `-m
  gpt-6.2-sol`), and the stand-in model's tool list lost the goal tools; its
  `thread/resume` carries no such key. `/goal` alone sent `thread/settings/update` with
  effort `persistent`, drew "Model changed to gpt-6.3-astra persistent for this session
  only" and put `∞ Persistent` in the footer; 0.177.4 drew "Usage: /goal
  [<objective>|clear|edit|pause|resume]" and "No goal is currently set.". `/persistent`
  turns the same mode on and off on 0.178.0 and is "Unrecognized" on 0.177.4. `/goal
  <text>` on 0.178.0 sent a plain `turn/start` whose text was `/goal <text>` (effort
  `null`) and no `thread/goal/set`, and a later `/goal clear` drew "No goal to clear" and
  "This thread does not currently have a goal."; 0.177.4 sent `thread/goal/set` and drew
  "Goal active". `/status`, `/diff`, `/model` (`esc back`), an unknown command
  ("Unrecognized command") and `/qui` with Tab drew the same on both. Koloft's tests run
  `/goal` only in Claude Code tabs (`agent-tools-real-smoke.spec.ts`); a persistent turn
  was not run.
- **On 0.179.0 the `/model` row in the command list names the model in use**
  (openai/codex#67878). 2026-12-18, against 0.178.0, Koloft's TUI argv in the §7 pty, one
  run each: typing `/mo` listed `/model  gpt-5 · choose model and reasoning effort` on
  0.179.0 and `/model  choose what model and reasoning effort to use` on 0.178.0. The
  rest drew the same on both and read the same through `inputBox.ts`'s three readers:
  Ctrl-E Ctrl-U emptied a typed draft (`codexComposerDraft` gave `''`), Esc closed the
  list, `/status` and Enter showed a panel `codexShowsAPanel` matched, and Esc, `q`,
  Ctrl-E Ctrl-U left an empty composer, `/koloftnope` and Enter left "• Unrecognized
  command '/koloftnope'. …" with the text still in the composer
  (`codexRefusedTheCommandLeftInItsComposer` true), and `/compact` after a turn drew "•
  Context compacted". The commands were typed then Enter, without Koloft's Esc before
  Enter; Ctrl+X then o (#68006) and Ctrl+C in a side chat (#67749) were not run (Koloft
  sends neither).
- **From 0.180.0 `/new` and `/resume <id>` work during a turn, and the turn left behind goes
  on unseen** (openai/codex#68939; 2026-12-23, 0.179.0 and 0.180.0, the real TUI with
  Koloft's arguments on a relay, a stand-in model). 0.179.0 refused both ("'/new' is
  disabled while a task is in progress."). 0.180.0 sends `thread/start` (5 runs) or
  `thread/resume` (2 runs) at once, with no `turn/interrupt` and no `thread/unsubscribe` of
  the old thread; OSC 7501 goes `working` → `idle` with no `done`, and the old turn runs to
  `turn/completed` in the same app-server, its frames still reaching the client. If it
  asks for an approval, the request reaches the client but the screen shows only `← for
  agents`, OSC 7501 stays `idle`, and the turn waits; `←` lists it under "Needs you".
  `/resume <old id>` goes back to the running turn, drawn live; the server sends a waiting
  request again and the dialog shows with `blocked`. Typed with Esc before Enter, as Koloft
  does, `/resume` still interrupts the turn first, on both builds. `/clear` is still
  refused during a turn on both, and `/compact` on 0.180.0 (0.179.0 not run). While the tab
  lives, another app-server's `thread/resume` of the thread left behind answers "already has
  an active writer", as it does after an idle `/new` on both builds.
- **How long a conversation left behind stays with its app-server, and how its question comes
  back.** 2026-12-23, 0.180.0 and 0.161.0, the setup of the entry above, one run each. After
  an idle `/new` or `/resume` the TUI sends `thread/unsubscribe` of the old thread, and the
  server sends `thread/closed` 60 s later; from then on another app-server resumes it. A
  thread left while its turn runs (0.180.0) is never unsubscribed: 65 s after that turn
  ended another app-server was still refused. So the way back is `/resume <old id>` and
  Enter in the TUI that left it, without Esc: it works while the thread on screen is in a
  turn (that turn runs on), the waiting request comes again with the same id, and
  `serverRequest/resolved {threadId, requestId}` follows the answer. No `thread/started`
  follows a `thread/resume` on either build. Typed into an open approval dialog, `/resume
  …` approved it. 0.161.0 refuses `/resume` in a turn and leaves the text in the composer.
  When the TUI's connection drops and comes back, the TUI resumes only the
  thread on screen: `thread/read` of the one left says `active` with `activeFlags:
  ["waitingOnApproval"]`, and its request is not sent again until that connection sends
  `thread/resume {threadId, excludeTurns: true}`, which the TUI is not disturbed by. The
  same held with a real 0.180.0 app-server on a Linux machine over SSH, after its `app-server
  proxy` was killed. The 60 s are for a thread only the TUI followed: when a second
  connection (Koloft's keeper, §47) had resumed the old thread too and hung up at the next
  turn, `thread/loaded/list` still named it 80 s after both were gone and no `thread/closed`
  had come (2026-12-24, 0.180.0, one run; when it goes was not measured). So
  `thread/loaded/list`, not `thread/closed`, says whether a tab still holds a thread.

## 22. `codex update`

How established: 2026-10-08 on this Mac, each run in a fresh temporary `HOME` with
`CODEX_HOME` unset and stdin closed. A standalone install of 0.153.4
(`CODEX_RELEASE=0.153.4 CODEX_NON_INTERACTIVE=1 sh install.sh`, the script at
`https://chatgpt.com/codex/install.sh`), and an npm one
(`npm install -g @openai/codex@0.153.4` into a user-writable prefix).

- **`codex update` asks nothing and exits 0**, and picks the way to update from how
  Codex was installed: standalone runs
  `curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh`, npm
  runs `npm install -g @openai/codex`. Both went 0.153.4 → 0.161.0. The binary also
  names `brew upgrade --cask codex`, `bun`, `pnpm` and `vp` ways (read with `strings`);
  none was run.
- **The standalone install lives under `$CODEX_HOME/packages/standalone`** (install.sh
  reads `CODEX_HOME`, falling back to `~/.codex`), so the update must run with the
  user's own `CODEX_HOME`, never an account home (§15). `current` moves to
  `releases/0.161.0-…` and `releases/0.153.4-…` stays.
- **A fresh standalone install links `~/.local/bin/codex` and adds that folder to PATH
  in `~/.zprofile`** (a block between `# >>> Codex installer >>>` markers), so `zsh -l -c`
  and `zsh -l -i -c` both find `codex` right after it. (2026-10-11, 0.162.1, macOS 27:
  `curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh` under
  `zsh -l -i` with a fresh temporary `HOME`, `CODEX_HOME` unset.)
- **From 0.167.0 the npm way runs npm from `/`**, not from the folder `codex update` was
  typed in (#58403 "Run package updates outside the project on non-Windows platforms").
  2026-11-06, npm installs of 0.166.0 and 0.167.0 in throwaway prefixes in
  `node:22-bookworm-slim` (Docker, arm64, a non-root user), run from a project folder
  holding a `package.json` with a `preinstall` script, an `.npmrc` setting `prefix`, and a
  `node_modules`; first with a stand-in `npm` that logged its folder and arguments, then
  with the real one. Both ran `npm install -g @openai/codex` with no `--prefix`, 0.166.0
  in the project folder and 0.167.0 in `/`, and 0.167.0 ran it even when already up to
  date. The project's files were left as they were on both, and its `.npmrc` and
  `preinstall` took no effect on either. The real npm, as a non-root user, aimed at
  `/usr/local/lib/node_modules` and failed with EACCES on both (`codex update` exit 1,
  "failed with status exit status: 243"). So it never reaches the copy Koloft installs on
  a machine under `$HOME/.koloft/codex-cli` (§16), which Koloft checks by version at
  each start. On the Mac, Koloft never runs `codex update` (ADR-0066).
- **From 0.179.0 `codex update --help` says it also updates the managed background
  server** ("If automatic updates are enabled, this also updates the managed background
  server. Restarting the server may interrupt active or queued work.", openai/codex#68357;
  2026-12-18, `--help` only, `codex update` was not run). The TUI's daemon update check
  (#68325) runs only when the TUI reached a local daemon (`check_daemon_update` in
  `codex-rs/tui/src/app/startup.rs` at `rust-v0.179.0`), not on Koloft's `--remote` start
  (read, not run).

### One exact version, and Koloft's own copy

How established: 2026-12-23, macOS 27.2 arm64, each run in a throwaway `HOME` and
`CODEX_HOME` with a stand-in Responses server on 127.0.0.1 and a made-up API key; one run
each unless a count is given. The Homebrew runs used a private Homebrew in a scratch
folder. Linux: Debian 12 arm64 in Docker.

- **`install.sh` takes one exact version** (`CODEX_RELEASE=<version>`): 0.161.0 → 0.172.0 →
  0.173.0 → back to 0.161.0 each took 5–10 s, the same version again 0.6 s. A version that
  does not exist exits 1 and keeps the old Codex. It downloads 171 MB and takes 424 MB on
  disk (0.173.0).
- **`CODEX_HOME` and `CODEX_INSTALL_DIR` move the whole install** into any folder, one with a
  space in its path too: the binary is
  `$CODEX_HOME/packages/standalone/releases/<version>-<arch>-apple-darwin/bin/codex` and
  `current` links to its release. The person's `~/.local/bin/codex` and `~/.zprofile` stay
  as they are only when `PATH` holds `CODEX_INSTALL_DIR` and no other `codex`; else the
  script edits the shell profile. `CODEX_NON_INTERACTIVE=1` keeps it from asking.
- **It checks what it downloaded.** With a stand-in `curl` that added one byte to the archive,
  `install.sh` for 0.180.0 said the checksum did not match, tried GitHub's copy, got the same,
  exited 1 and left no program (2026-12-24, one run).
- **OpenAI signs every program and library in the package** (0.180.0, `codesign -dv`): "Developer
  ID Application: OpenAI OpCo, LLC", team `2DC432GLL2` (2026-12-24).
- **It never leaves the Mac without a working Codex**: no network, a folder that cannot be
  written, SIGTERM at 0.8 s and SIGKILL at 0.8, 2.5 and 4.5 s each left the old one working,
  and the next install worked.
- **npm and Homebrew can.** `npm install -g @openai/codex@<version>` killed with SIGKILL left
  no Codex 5 of 5 times; `brew upgrade --cask codex` broken off left none 3 of 5 times, and
  once a second `brew upgrade` exited 0 with Codex still missing.
- **Homebrew has one version only**: the cask gave 0.180.0, and `codex@0.177.4` was refused.
- **An install under a running turn** lets the turn end and a second thread start on the same
  app-server, with all three. `install.sh` keeps the release a running Codex uses and removes
  it at a later install; npm's running Codex goes on with the new version's files; Homebrew
  deletes the old ones, the bundled `rg` too. On Linux, npm the way Koloft installs there
  (§16), 0.173.0 → 0.180.0: the turn ended 4 of 4 times.
- **Two `npm install`s of different versions into one `--prefix` at the same moment** can leave
  one of the two callers without a server. Koloft over SSH in the Docker lab, a tab on 0.177.3
  and one on 0.180.0, both app-servers killed at once: `bin/codex` was missing while npm ran,
  and in 1 of 2 rounds one tab never got its server back. With one install and server start at
  a time (ADR-0066) both came back in 6 of 6 rounds, each on its own version.
- **`npm install -g` can break a working Codex and still exit 0.** 0.178.0 → 0.180.0 through a
  stand-in registry (macOS, 2026-12-24, one run each): the platform package (`codex-darwin-arm64`)
  answering 503, or with one changed byte, gave exit 0 and a `codex` that only throws; the old
  one was gone. For the changed byte stderr said "seems to be corrupted"; for the 503 it said
  nothing. The same byte in the small package gave exit 1 with `EINTEGRITY`, and 0.178.0 stayed.
- **The screen works with an older app-server.** A 0.180.0 screen (`--remote`) on an app-server of
  0.178.0 and of 0.161.0 did two turns and one shell command, the same as on one of 0.180.0
  (2026-12-24, one run each, a stand-in Responses server, no account).
- **`codex app-server daemon`** (0.179.0) runs from its own `packages/app-server-daemon`: an
  exact install beside it, and `codex update`, left the same process running.

### Going from a newer Codex to an older one

Same date and set-up; account folders laid out by Koloft's own `prepareCodexHome`; 0.180.0
as the newer one, 0.173.0 and 0.161.0 as the older ones.

- **A session made on 0.180.0 resumes on both older ones**, in the real TUI on `--remote`: a
  turn with a command, `/rename`, `/compact` and a second turn on 0.180.0, then `resume` on
  the older one showed the messages and answered a new turn, and so did 0.180.0 afterwards.
  0.161.0 showed "1 warning"; 0.173.0 said nothing. The databases have the same names on all
  three (`state_5`, `logs_2`, `goals_1`, `memories_1`, `queue_1`, `thread_history_1`,
  `turn_metadata_1`), and `app-server`s of two versions side by side listed and resumed each
  other's threads.
- **The hashes of Koloft's hooks are the same on all three**, so their trust holds.
- **A `config.toml` key the older one does not know is ignored**, at most with "Codex is
  ignoring 1 unrecognized configuration setting" (`tui.*`, `skills.catalog_layout`,
  `otel.resource_attributes`, an unknown table, an unknown `model_reasoning_effort`, a hook of
  type `mcp_tool`). 0.180.0's TUI wrote one line itself, `screen_reader_detection_done`.
- **A value it does not know stops every session**: `mcp_oauth_credentials_store =
  "disabled"` is new after 0.173.0, and there `config/read` and `thread/start` answer
  "unknown variant `disabled`". Only a person writes it. `codex features list` reads the same
  file and exits 1 on such a value (0.161.0 and 0.173.0, 0.1 s), and 0 on keys it does not
  know, so Koloft asks its copy that before it runs it in place of a newer one.
- **`auth.json` with several sign-ins** (`other_sessions`, 0.180.0's
  `chatgpt_account_switching`, off by default): 0.161.0 and 0.173.0 use the active one, and
  when they renew it they write the file without the others; 0.180.0 keeps them.
- **A login one Codex saved in the macOS Keychain opens for the other without a question.**
  Throwaway macOS VM, its logged-in user's session, `cli_auth_credentials_store = "keyring"`,
  a made-up API key: 0.180.0 (npm) saved it, 0.173.0 (`install.sh`, in a folder with a space)
  read it and wrote over it, and 0.180.0 read that, and the other way round; no SecurityAgent
  dialog came. Both carry the same designated requirement (identifier `codex`, team
  `2DC432GLL2`). Control: the same 0.180.0 signed ad hoc did bring the dialog up and got no
  answer.
- Not run: a thread on a model the service gives only to a newer Codex.

## 23. A bracketed paste lands in the composer unsent

How established: first from the issue #4 design round's probe notes (Codex CLI 0.159.3,
the real TUI in a pty, early October 2026; a second reader re-ran them then). Re-run on
2026-10-08 with Codex CLI 0.161.0 (a standalone install made by the official
`install.sh` with `CODEX_RELEASE=0.161.0` into a scratch `CODEX_HOME`; Koloft refuses
this Mac's 0.159.3 as older than its minimum) through Koloft's own ✎ comment: one write
of 8 lines with 7 LFs inside the markers, a 5 s wait, then one CR written to the tab.
Established by `agent-tools-real-smoke.spec.ts` › "a real Codex holds the hunk comment
in its composer unsent, and the next Enter sends path, diff fence, hunk and note as one
message" (3 runs).

- **The TUI turns bracketed paste on at startup** (it writes `ESC[?2004h`; 0.159.3
  notes).
- **A write wrapped in `ESC[200~` … `ESC[201~` lands in the composer and is not sent.**
  The 8 lines (about 140 characters) showed in the composer as text, line by line, but
  for the one empty line, which the composer did not draw; 5 s later the rollout held no
  user message: LF inside the markers sends nothing.
- **The next CR sends it as one user message**: the rollout
  (`$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<time>-<thread id>.jsonl`) gained one
  `event_msg` `item_completed` whose `item.type` is `UserMessage` and whose text is the
  pasted text exactly, with no wrapping. The model followed the one-word request in the
  paste in 3 of 3 runs.
- **Text typed right after the paste's `ESC[201~` joins it in the composer** and is sent
  with it as one `UserMessage`, unwrapped; the model replied the one word asked for in 8
  of 8 runs. A raw LF in that text adds a line and does not send, inside one write and
  as a lone LF written 0.3 s after the line before it. One raw write of 1,148
  characters showed as `[Pasted Content 1148 chars]` in the composer and was still sent
  whole and unwrapped; the same text in pieces of 128 characters 0.3 s apart showed as
  text. Measured 2026-10-08, Codex CLI 0.161.0 (the standalone install above), a python
  `pty` probe in a scratch `HOME` whose `CODEX_HOME` held only a copied `auth.json` and
  a `config.toml` trusting the folder; a CR 4 s after the note.
- **A longer bracketed paste shows as `[Pasted Content N chars]`** and still waits:
  Koloft's Send failing checks for superkoh/koloft PR #3 (43 line breaks, the npm
  ERESOLVE log; claude showed the same paste as `[Pasted text #1 +43 lines]`) showed as `[Pasted Content 1817 chars]`, the rollout held no user message 5 s
  later, and the question typed after it went with it as one unwrapped `UserMessage` on
  the next Enter, answered `ERESOLVE` in 5 of 5 runs (2026-10-08, Codex CLI 0.161.0;
  established by `agent-tools-real-smoke.spec.ts` › "a real Codex holds the failing
  checks of PR #3 in its composer unsent …"). Both paste cases passed again on 0.162.1
  (the npm package, 2026-10-11).
- **A text whose first character is `!` runs as a shell command, pasted or typed, on
  0.166.0 and 0.167.0 alike.** 2026-11-06, a real `--remote` TUI in a python pty
  (120×40, Koloft's `TERM` and `COLORTERM`) on a relay in front of `codex app-server
  --stdio`, output replayed into `@xterm/headless`, `gpt-6-luna`: a two-line bracketed
  paste waited 5 s unsent and the next CR sent it as one `turn/start` on both. A pasted
  `!echo BANGPASTE`, and the same typed in one write, turned the composer into "Shell
  mode", and the CR sent `thread/shellCommand {command: "echo BANGPASTE"}`, which never
  reaches the model. What 0.167.0 changed (#58412): `x!echo BANGDEL` with the `x`
  deleted afterwards stays an ordinary draft, where 0.166.0 turned it into
  `! echo BANGDEL` in Shell mode. Koloft never deletes a character it typed. A message
  from Koloft to a Codex session (`koloft session send`, a Discord line) goes through
  `thread/queue/add` (§17), not the composer. Three things are pasted into the composer:
  a picked element (`Element picked in the Workbench browser`, `elementPick.ts`),
  failing checks (`CI check "…"`, `prChecks.ts`) and a hunk or passage comment (the
  file's path, `hunkPrompt`, `passagePrompt`, `changesModel.ts`). Each is pasted with
  two LFs before it; whether those LFs keep a comment on a file whose name starts with
  `!` out of Shell mode was not probed.
- **A second paste lands right after whatever the composer holds, with nothing between.**
  2026-11-10, Codex CLI 0.166.0 on this Mac, Koloft's ✎ comment on a rendered Markdown
  file done twice before any Enter (`agent-tools-real-smoke.spec.ts` › "a real Codex
  holds two passage comments …"): both waited unsent and the CR sent them as one
  `UserMessage`, but with each paste starting at its path the first note ran straight
  into the second path (`… make it 5 tries.docs/plan.md:7`, 2 of 2 runs). With two LFs
  at the start of each paste the note and the next path sat on lines of their own
  (1 run). A long second paste keeps its two leading LFs too: 2026-11-11, Codex CLI
  0.166.0 on this Mac, a ✎ comment on a rendered Markdown file and then Send failing
  checks for superkoh/koloft PR #3 before any Enter (`agent-tools-real-smoke.spec.ts` ›
  "a real Codex puts the failing checks of PR #3 on lines of their own …"): the checks
  showed as `[Pasted Content N chars]`, nothing was sent for 5 s, and the CR sent one
  `UserMessage` reading `… make it 5 tries.\n\nCI check "check" …` (2 of 2 runs).
- Not run: the paste in a remote Codex tab. Its TUI runs on the Mac too (§16,
  ADR-0039), so the paste never crosses ssh or tmux; only the message the TUI then
  sends the app-server on the machine does.
- **A picture path in the message is opened when the question needs it.** Measured
  2026-10-28, Codex CLI 0.162.0, `codex exec -s read-only` with Koloft's element-pick
  text (its `Picture:` line names a PNG of a canvas with the word ZEBRA drawn on it; the
  word nowhere in the text) and "What word is drawn in the picked element? Answer with
  the word only.": it answered `ZEBRA`. The interactive TUI was not used for this: on
  start it asked "Background server has incompatible feature settings" with a "Restart
  with these settings" choice that would reach the other Codex sessions on the same Mac.
- **In the TUI too, with the path ending the first prompt, and with no ask.** Measured
  2026-11-15, Codex CLI 0.166.0 (ChatGPT sign-in, GPT-6.1) in Koloft's hand-test sandbox
  with Skip permission prompts off, 1 run: ⌘P with "What word is in this picture? Answer
  with the word only." and a pasted PNG of the word ZEBRA, so the TUI started with the
  prompt `<words>\n\nPicture: <userData>/palette-pictures/<uuid>.png` in a fresh
  worktree. It printed "Viewed image <uuid>.png" and answered `ZEBRA`, with no approval
  in between, the file being outside the workspace.
- **The same on 0.180.0, so Koloft sets nothing for it.** 2027-01-02, linux-arm64 from npm,
  Docker `--network none --privileged`, the TUI alone (no `--remote`) in a python pty, no
  approval or sandbox flag, the project trusted, a stand-in Responses server answering with
  `view_image` on a PNG outside the project, 2 runs each for `~/.koloft/element-picks` and
  `~/Library/Application Support/Koloft/element-picks`: the next request carried the
  picture, with no ask. In the same setup an `exec_command` with `sandbox_permissions:
  "require_escalated"` did stop on "Would you like to run the following command?".
- **A `Picture:` line changes nothing about a first prompt that starts with `/` or
  `$`.** Measured 2026-11-17, Codex CLI 0.169.0 on this Mac, `codex app-server --listen
  unix://…` and the TUI `--remote` to it in a python pty, a scratch `HOME` and
  `CODEX_HOME` pointing at a fake Responses server, the repo trusted, the prompt as the
  last argument; 1 run each, with and without `\n\nPicture: <png>` (the PNG outside the
  repo). `/probe-skill say hi` (a skill in `<repo>/.agents/skills/`), `/review focus on
  the README` and `/nosuch do X` all went to the model as plain text, the `Picture:` line
  in the same `input_text`, with no "Unrecognized command" and nothing run (as §14).
  `$probe-skill say hi` sent the skill both ways: the user's text, `Picture:` line
  included, then a second item `<skill><name>probe-skill</name>…<body></skill>`;
  `$ARGUMENTS` in the body is not filled in. No run attached an image item; the path is
  text, the title request included.
- **A paste that is only an image path becomes `[Image #1]`; a path with words after it
  stays text, on 0.172.0 and 0.173.0.** 2026-12-02, a python pty with `pyte` running
  Koloft's TUI flags against an `app-server --listen` of the same build, one bracketed
  paste per case, one run each: an absolute PNG path alone, and the same after `\n\n`,
  became `[Image #1]` in the composer; a PNG path followed by words, a Koloft hunk comment
  (it starts with the file path), and `\n\nshot.png\n` with a note after it stayed text.
  Nothing was sent in any case (no prompt reached the rollout). 0.173.0 (openai/codex#62687)
  also leaves a `codex-clipboard-*.png` copy of the image in `$TMPDIR` and does not delete
  it. A Koloft hunk comment carries words after its path, so it lands as text; that no
  Koloft paste is a bare image path is **inferred, not checked**.
- **The same on 0.178.0** (2026-12-16, against 0.177.4, Koloft's TUI argv in the §7 pty,
  a stand-in model, one run each): a bracketed paste stayed unsent until CR; a paste, two
  LFs and a typed note went as one message on CR; an LF between two typed words made one
  message. Each case sent the same `turn/start` text on both builds.

## 24. Searching the words of every thread

How established: 2026-10-09 on this Mac, Codex CLI 0.162.0. The schema from
`codex app-server generate-json-schema --experimental` (`v2/ThreadSearchParams.json`,
`ThreadSearchResponse.json`), then a Node client on `codex app-server --stdio` in a
scratch `CODEX_HOME` holding only a copied `auth.json` and a `config.toml` (update check
off, the work folder trusted), deleted afterwards. One real turn (`thread/start` with
`approvalPolicy: "never"`, `sandbox: "read-only"`) asked the model to reply with the
word made of "ban" and "jo", with the marker `zebrafinch42` in the prompt; it answered
`banjo`.

- **`thread/search` takes `{ searchTerm, cursor, limit, archived, sourceKinds, sortKey,
  sortDirection }`** (only `searchTerm` required; `sortKey` `created_at` by default,
  `sortDirection` `desc`) **and answers `{ data: [{ snippet, thread }], nextCursor,
  backwardsCursor }`**; `thread` has the shape `thread/list` returns, and the pages
  follow `nextCursor` the same way.
- **It matches what the person typed and what the model answered, in any case.**
  `zebrafinch42` (only in the prompt), `banjo` (only in the reply) and `ZEBRAFINCH42`
  each returned the thread; a word in neither returned `{data: [], nextCursor: null,
  backwardsCursor: null}`. Each call took about 6–8 ms on the one-thread home (150 ms
  for the first call right after the turn).
- **One hit per thread.** `ban`, in both the prompt and the reply, gave one hit, whose
  snippet came from the prompt.
- **The snippet is plain text with no match range**: `... ban" followed by "jo", and
  nothing else. Marker: zebrafinch42`, cut with `... ` at the front and ` ...` at the end,
  not centred on the match. Whoever shows the match finds the term in it again.
- **The thread's name is not searched.** After `thread/name/set` named it "Pelican title
  only", `pelican` returned nothing; so a search by title is the caller's own.
- **It also matches text Codex adds itself**: the term `e` hit inside the
  `<environment_context>` block Codex puts before the first turn.
- **`archived` picks one side**: the schema says `true` gives archived threads only and
  `false` or null the rest; `archived: true` with `banjo` returned nothing, the thread
  not being archived. That `false` hides an archived thread was not run. An empty
  `searchTerm` is refused with `-32600 "thread/search requires a non-empty searchTerm"`.
- Not probed: how long it takes on a home with thousands of threads (no real home was
  searched).
- **A Linux machine's app-server searches its threads the same way** (2026-12-04,
  `@openai/codex@0.174.0-linux-arm64`, `codex-cli 0.174.0`, in the e2e SSH lab image,
  Debian 12 arm64, run as `kuser` through `docker exec` on stdio rather than over ssh; no
  account, one run): one real turn on `app-server --stdio` against a stand-in Responses
  server in a scratch `CODEX_HOME`, that server stopped, then a second, fresh `app-server
  --stdio` on the same home, as Koloft's side server is. Its `thread/list` listed the
  thread (`source: vscode`); `thread/search` with `archived: false` and the `sourceKinds`
  Koloft sends found it by `zebrafinch42` (only in the prompt, snippet the prompt line), by
  `banjoheron77` and `BANJOHERON77` (only in the reply, snippet the reply line), 6–8 ms
  each, and gave `data: []` for a word in neither; `thread/searchOccurrences` gave the
  reply line with `snippetMatchRange {start: 21, end: 33}`. Older versions on Linux:
  inferred, not checked, from the Mac's 0.161.0–0.171.0 above.
- **From 0.170.0 a term with repeated spaces, a tab or a line break matches** (2026-11-18,
  0.170.0 against 0.169.0, a stand-in Responses server, a prompt holding
  `alpha  beta\n\tgamma`): `"alpha  beta"` and `"beta\n\tgamma"` returned no hit on
  0.169.0 and one on 0.170.0, whose snippet has the white space squeezed to single
  spaces (`… alpha beta gamma delta. …`; openai/codex#60846). A single-space `"alpha
  beta"` matched the double-spaced text on neither. `thread/searchOccurrences` found it on
  both, with the same keys and the white space kept as written.
- **0.171.0 can stream a search and cancel it** (2026-11-20, against 0.170.0, a Node
  client on `app-server --stdio`, real turns holding a marker): `thread/search` (hits
  `{thread, snippet}`) and `thread/searchOccurrences` (`data, nextCursor`) answer as
  before on both. The experimental `thread/search/stream` sent one `thread/search/partial
  {requestId, data}` before its final reply, and `thread/search/cancel` sent while a
  `thread/search` was pending ended it with `-32600 "thread search cancelled"` (a cancel
  for an id never sent answers `{}`); 0.170.0 answers all three `-32600 unknown variant`.

Rechecked 2026-10-25 on this Mac with Codex CLI 0.162.0, and the schema,
`thread/searchOccurrences` and `thread/turns/list` again with 0.161.0 (`npm install
@openai/codex@0.161.0` into a scratch folder): the same Node client and scratch `CODEX_HOME`, one real turn in a work
folder named `work-quokkadir77`, then one in a folder holding an `AGENTS.md` with the
marker `pangolinrule55`.

- **`thread/search` matches every user-role message in the rollout, Codex's own too**:
  `quokkadir77` (only in the folder name), `zsh`, `2026`, `timezone` and `Los_Angeles`
  each hit the thread with a snippet cut from `<environment_context> <cwd>…</cwd>
  <shell>zsh</shell> <current_date>…</current_date> <timezone>…</timezone> …`, and
  `pangolinrule55` hit with a snippet from `# AGENTS.md instructions for <folder>
  <INSTRUCTIONS> … </INSTRUCTIONS>`. The developer-role messages (`<skills_instructions>`,
  `<multi_agent_role>`) are not searched: `SKILL.md`, `multi_agent_role`, `sub-agents`
  returned nothing. Its params have no filter that leaves these blocks out.
- **`thread/searchOccurrences { threadId, searchTerm, cursor, limit }` matches only the
  person's typed messages and the model's answers** (its schema: "visible user messages
  and both partial and final assistant answers"), and answers `{ data: [{ turnId,
  itemId, snippet, snippetMatchRange: { start, end }, turnCursor }], nextCursor }`, the
  range in UTF-16 units inside the snippet (`zebrafinch42`, at the end of the prompt,
  came back as `... ban" followed by … Marker: zebrafinch42`). `quokkadir77`, `zsh` and `pangolinrule55` gave `data: []`; `BANJO`,
  `zebrafinch42` and `ban` each gave the line they are in. After the first call on a
  fresh app-server (20–200 ms) each call took 0.3–1 ms on these threads, and 75–160 ms on
  one thread with 40,000 extra rows (220 MB of JSON) written straight into its
  `thread_history_1.sqlite` table.
- **It reads the per-thread index in `thread_history_1.sqlite`, not the rollout, and a
  thread missing from that index answers `data: []` even for a word it holds**: with the
  thread's rows and `thread_history_projection_state` row deleted, and again with the
  rollout copied into an empty `CODEX_HOME`, `banjo` gave `[]`, as did `thread/read`
  (`turns: []`) and `thread/turns/list { threadId, limit: 1 }` (`data: []`), while
  `thread/search` still found it. `thread/resume` built the index: afterwards all three
  answered. `thread/turns/list` with `limit: 1` answers one turn for an indexed thread, so
  an empty answer tells a thread Codex has not indexed; for an id Codex does not know it
  errors `-32600 "thread not loaded: <id>"`. Nothing in the thread object
  `thread/search` returns tells the two apart. A real home on this Mac had 13 of its 68
  unarchived threads (all `source: vscode`, all with turns) outside the index.
- Not probed: whether Codex later indexes such threads on its own.

## 25. The keys the TUI takes

How established: 2026-10-09, Codex CLI 0.162.0, this Mac's own login, `codex --no-daemon`
in a python `pty` (100×40) in a fresh scratch folder, each key one write about 1 s after
the one before, the screen read back through `pyte`.

- **In the composer:** `abcd`, then `ESC[D` twice and `DEL` (0x7f) left `acd`; `ESC[C`,
  `X`, a space and `Y` made `acX Yd`. Left, Right and Backspace move and delete as
  typed.
- **`/mod` then Tab** completed to `/model`; CR opened the "Select Model and Effort"
  list.
- **In a list:** `ESC[B` moved the `›` mark down one entry, `ESC[A` back up; in the
  three-entry "Background server" prompt `ESC[B` from the last entry wrapped to the
  first. ESC closed the model list and left the composer empty.
- **Esc during a turn stops it** (2026-10-31, Codex CLI 0.166.0 Linux arm64,
  `codex --no-daemon` in tmux 3.3a in Docker `--network none`, a scratch `CODEX_HOME`
  whose `config.toml` points a custom provider at a local server that held `POST
  /v1/responses` open): the screen read "• Working (5s • esc to interrupt)"; one Esc
  closed the model stream and drew "■ Conversation interrupted - use /feedback if
  something went wrong", with an empty composer under it. macOS: not probed.
- **Shift+Tab (`ESC[Z`)** at the empty composer switched the session to Plan mode ("Model
  changed to … for Plan mode").
- **Mouse and focus reports:** on its welcome screen (2026-10-13, 0.162.0, a scratch
  `CODEX_HOME`, otherwise as above) the TUI sent both `h` and `l` for 1000, 1002, 1003
  and 1006, and only `?1004h` (focus reports); the order was not recorded. What it does
  with a cut mouse report was not run.
- Not run: the same keys in a remote Codex tab. Its TUI runs on the Mac too (§16,
  ADR-0039), so the keys never cross ssh or tmux; only what the TUI then asks of the
  app-server on the machine (an interrupt after Esc, say) does.
- **A bare `codex` may stop on a "Background server has incompatible feature settings"
  dialog** (choices "Run without daemon this time" / "Restart with these settings"),
  which is why probes run `codex --no-daemon`; `codex features list` shows
  `daemon_auto_start stable true` on 0.162.1, and 0.162.1's notes say the check now
  fires only for explicit command-line feature overrides. `--no-daemon` is refused with
  `--remote` ("--no-daemon cannot be used with --remote"), and Koloft's TUI, which
  connects with `--remote` to Koloft's own app-server, showed no such dialog in the
  real-binary e2e cases on 0.162.1 (2026-10-11) or 0.163.0 (2026-10-16). Strings read
  the same day; the dialog itself was not raised.
- **Since 0.163.0 the TUI tells its terminal what it is doing with OSC 7501, with no
  query first** (2026-10-16, `codex --no-daemon -c check_for_update_on_startup=false` in
  a python pty at 100×40 on 0.162.1 and 0.163.0, the raw bytes saved, two env shapes:
  Koloft's — `TERM=xterm-256color`, `COLORTERM=truecolor`, `TERM_PROGRAM=Apple_Terminal`,
  no `TERM_SESSION_ID` — and the same without `TERM_PROGRAM`; also a TUI under
  `--remote`): 0.163.0 writes `ESC ] 7501 ; state=idle:app=codex ESC \` about 1.6 s in,
  `state=working:app=codex` 30 ms after a typed CR, `state=idle:app=codex` when the
  answer ends (on 0.171.0 and 0.172.0 `state=done:app=codex`, and `idle` only at the
  next input, a click or Ctrl+C; at start `idle`, `working`, `idle` within about
  0.1–1.3 s; 2026-11-24, Koloft's launch shape, 100×30 and 160×40, one run each), and
  `state=clear` at exit — unasked (there is no `7501;?` query in the
  binary), the same with or without `TERM_PROGRAM`, and under `--remote`. The strings
  also name `blocked` (not seen) and an iTerm2 `OSC 21337;status=…` (not seen).
  Unlike Claude Code's (CC§12: query-gated, with `id` and `kind`), it carries only
  `state` and `app`. 0.162.1 writes none of it. The startup and exit sequences are otherwise the same on
  both versions and both env shapes (on 0.166.0, 2026-10-30, Koloft's env shape, too,
  except that the `?u` and DA1 queries now come before `6n`): `?2004h`, `>7u`,
  `?1004h`, the `6n`, OSC 10/11 and `?u`/DA1 queries, `?1049h`, `?1007l`, then `?1000h ?1002h ?1003h ?1006h`; at exit
  `?1006l ?1015l ?1003l ?1002l ?1000l <1u ?1007l ?1049l <u ?2004l ?1004l` — so the
  mouse modes are set at start and reset at exit, not both on the welcome screen as the
  bullet above says from 2026-10-13. No XTVERSION query is sent. 0.163.0's strings drop
  `TERM_SESSION_ID` from the terminal-detection env list (`ITERM_SESSION_ID` stays);
  `TERM_PROGRAM` and `Apple_Terminal` are still named, and nothing the TUI wrote differed
  with `TERM_PROGRAM` set.
- **0.171.0 asks one more question at start and restores alternate-scroll from its
  answer** (2026-11-20, 0.171.0 against 0.170.0, a python pty 100×30 in Koloft's
  `--remote unix://` shape and env, answering DA1, DA2, `6n`, OSC 10/11 and DECRQM, not
  `?u`; one full run per build and two idle runs on 0.171.0). 0.170.0 starts
  `?2004h >4;0m >7u ?1004h ?u c 6n ]10;? ]11;? ?2026h ?25l ?1049h >4;0m >7u ?1007l ?1000h
  ?1002h ?1003h ?1006h`; 0.171.0 sends the same with `ESC[?1007$p` (DECRQM for
  alternate-scroll, openai/codex#61697) right after `?u`. Both exit `?1006l ?1015l ?1003l
  ?1002l ?1000l <1u ?1007l ?1049l <1u <u >4;0m ?2004l ?1004l ESC[c … ]7501;state=clear`,
  except that 0.171.0 writes `?1007h` in place of `?1007l` when the answer was
  `?1007;1$y`. xterm.js answers mode 1007 with `ESC[?1007;0$y` (it is not in its
  `requestMode` list, `@xterm/xterm` `InputHandler.ts`), so in Koloft the exit still
  writes `?1007l`. The `>4;0m` (modifyOtherKeys off) at start and exit is on both builds,
  not new. Both builds also wrote `state=blocked:app=codex:kind=question` while a
  model's question waited, so the `blocked` above is seen, and carries `kind`. 0.172.0
  writes the same startup and exit bytes as 0.171.0, byte for byte, at 100×30 and
  160×40 (2026-11-24, the same setup, one run per size and build).
- **A line typed before the TUI starts lands in the composer unsent** (2026-11-08,
  0.166.0, `codex --no-daemon` started from `zsh -i` in a python pty at 120×40, a scratch
  `HOME` and `CODEX_HOME` with an API-key `auth.json` and a fake Responses server on
  localhost, the screen read through `pyte`, 1 run each): the launch line and `hello` CR
  in one write at zsh's `ESC[?2004h`, or `hello` CR written 0.3 s after the launch line,
  left `› hello` in the composer and no request reached the server in 15 s. `hello` in
  the launch line's write and a lone CR 3 s later sent it; so did `hello` written when
  the TUI turned on bracketed paste (its `?2004h`, 0.08 s after zsh's) and CR 0.3 s
  after that (2 runs).
- **Ctrl+X (0x18), the leader key 0.163.0 adds, shows nothing at the idle composer in
  3 s**; a following Esc shows "esc again to edit previous message". One Ctrl+C at an
  empty composer quits at once (both versions). What Ctrl+X followed by another key does
  was not run; Koloft itself never sends 0x18 (a conductor's `koloft session keys` would
  have to name it).
- **Ctrl+A, Ctrl+E and Ctrl+U edit the composer one line at a time**, as in Claude Code
  (CC§12): in `hello world` Ctrl+A went before `h`, Ctrl+E after the last letter,
  Ctrl+U with the caret after the third letter deleted those three, and at the line's
  end emptied it. In a two-line composer (`one`, `\n`, `two`) Ctrl+A went to the start
  of the second line; Ctrl+E then Ctrl+U emptied that line, and a second Ctrl+U deleted
  the line break. Home and End (`ESC[H`, `ESC[F`) moved like Ctrl+A and Ctrl+E;
  `ESC[1;3D` moved one word left and `ESC DEL` deleted one word. 2026-11-09, Codex CLI
  0.166.0, `codex --no-daemon` in a python pty read through `pyte`, a scratch
  `CODEX_HOME` with an API-key `auth.json`.
- **A typed `@<path> ` is plain text, and Codex's own file list gives no more.**
  `@docs/plan.md ` (the Files tab's "@ Inject into terminal"), then `summarize this
  file`, then Enter, each its own write: the model request held the user text
  `@docs/plan.md summarize this file` and nothing of the file (a codeword in it reached
  no request), with and without `-c disable_paste_burst=true` (§36). Typing `@docs/pl`
  opens Codex's "Mentions" list; taking `docs/plan.md` there with Enter put
  `docs/plan.md` (no `@`) in the composer, and the request held only that text too.
  2026-12-06, codex-cli 0.174.0 (`@openai/codex@0.174.0-linux-arm64`), plain `codex`
  in tmux 3.3a in Docker `--network none`, a throwaway `HOME` and `CODEX_HOME` whose
  `config.toml` points the model at a fake Responses server logging every request body;
  not the `--remote` launch Koloft's tabs use; 1 run each.
- **On 0.178.0 Tab with text during a turn still queues it in the TUI.** 2026-12-16,
  against 0.177.4, Koloft's TUI argv in the §7 pty, a stand-in turn held open, one run
  each: the text went under "Queued follow-up inputs" on both builds and nothing went on
  the wire. The Tab steer of a persistent turn (openai/codex#67313) was not reached;
  Ctrl+D and Shift+Tab were not run again.
- **0.180.0 draws a steady block cursor (`ESC[2 q`) in the composer's Vim Normal mode**
  (openai/codex#68989; 2026-12-23, `/vim`, one run each); 0.179.0 sent `ESC[0 q`. Insert
  mode is `ESC[6 q` and exit sends `ESC[0 q` on both.

## 26. Reaching the Workbench browser: sandbox, MCP servers and their environment

**Up to 0.168.0 a TUI whose own `config.toml` names an MCP server its app-server lacks
never settles after a turn.** 2026-11-14, 0.168.0 and 0.169.0, a TUI over `--remote`
through a websocket relay to `app-server --stdio` in another `CODEX_HOME` (a remote
tab's shape), one stdio MCP server only in the TUI's home: on 0.168.0 the answer came,
but OSC 7501 stayed `state=working`, the screen redrew every 100 ms, Ctrl+C sent
`turn/interrupt`, and the title thread's `thread/start` failed with `invalid transport
in mcp_servers.localonly`; 0.169.0 reads the server's MCP list with `config/read` and
settles at `done` (openai/codex#60280, #60622). The other runs of that recheck are in §7.

**A command in the sandbox cannot reach 127.0.0.1; an MCP server can.** Checked
2026-10-04 with Codex CLI 0.159.3, Node 24.13.0, a fresh temporary `CODEX_HOME` and `HOME`
each run, a dummy API key (`codex login --with-api-key`), no model turn. A Node script
started a small WebSocket server on `127.0.0.1:<port>` and ran `codex sandbox [flags] --
node client.mjs ws://127.0.0.1:<port>`:

| sandbox | result |
|---|---|
| no flags (default config) | exit 2, the client's socket failed, the server saw nothing |
| `workspace-write` | same |
| `read-only` | same |
| `workspace-write --log-denials` | same, and "Sandbox denials: None found." |
| `workspace-write` + `sandbox_workspace_write.network_access=true` | exit 0, ping and pong went through |

The same script then wrote an `[mcp_servers.probe]` entry (a tiny stdio MCP server that
opens the WebSocket and logs its environment) into `config.toml`, started `codex
app-server` with `PROBE_VAR` and `PLAYWRIGHT_MCP_CDP_ENDPOINT` in its environment, and sent
`initialize`, `initialized` and `thread/start` (`sandbox: "workspace-write"`,
`approvalPolicy: "on-request"`). The MCP server reached the socket (it runs outside the
sandbox) but saw **neither variable**: Codex hands an MCP server a cleaned environment.
`env_vars = ["PLAYWRIGHT_MCP_CDP_ENDPOINT"]` on the entry, in `config.toml` or as
`-c mcp_servers.probe.env_vars=[…]` on the app-server, passed that one variable through.

**A command in the `workspace-write` sandbox reads a file under `~/.koloft`, outside the
project.** 2026-12-03, Codex CLI 0.169.0 (Linux arm64, installed on the Docker lab machine
by Koloft), a stand-in model, a made-up API key, the thread in `workspace-write` with
`approval_policy = "on-request"`: after `playwright-cli open` (run outside the sandbox by
Koloft's prefix rule) put its page snapshot under `~/.koloft/playwright-output/<tab>/`, the
next command, `cat ../.koloft/playwright-output/*/page-*.yml` from the project, ran inside
the sandbox and printed the page text (E-SSH-58 of `test/e2e/remote-ssh-lab.spec.ts`).
With the browser open, `playwright-cli` piped or redirected (`snapshot | head`,
`snapshot > snap.txt`, `screenshot | cat`, `eval … | cat`) is not matched by the prefix
rule and runs inside the sandbox (a `touch` of `~/.koloft` in the same command failed with
"Read-only file system"), yet each still worked: the client only talks to the daemon over
its socket, and the screenshot's png appeared under `~/.koloft/playwright-output/<tab>/`,
written by the daemon outside the sandbox.

**With the network and the Playwright cache folder open to the sandbox, `playwright-cli
open`, `snapshot` and `click` on a page at 127.0.0.1 ran with no ask.** 2026-12-04, Codex
CLI 0.169.0 (macOS arm64, the Homebrew build installed on that Mac), a real ChatGPT
login, in the hand-test sandbox (`npm run handtest`), skipping permission prompts off.
The app-server ran with `-c sandbox_workspace_write.network_access=true` and
`~/Library/Caches/ms-playwright` in `sandbox_workspace_write.writable_roots`, and no
`prefix_rule` for `playwright-cli`; the thread's approval policy and sandbox mode were not
read back. Three fresh tabs, each given three one-line prompts in turn ("Run exactly this
one Bash command and nothing else: `playwright-cli open http://127.0.0.1:<port>/`", then
`snapshot`, then `click <ref>` of a button on that page): 9 of 9 commands ran, none
showed an approval box, and each printed its result (the page title, the snapshot,
"Clicked"). Not probed: a remote machine's tab, an outside page.

**`view_image` reads a picture outside the project with no ask.** 2026-12-03, Codex CLI
0.174.0 (linux-arm64 from `npm pack @openai/codex@0.174.0-linux-arm64`), Docker
`--network none`, a plain user, a throwaway `CODEX_HOME` with a made-up API key and
`sandbox_mode = "workspace-write"`, `approval_policy = "on-request"`, the project trusted,
a stand-in Responses server answering the first request with `view_image {path:
"/home/<user>/.koloft/playwright-output/tab1/page-1.png"}`; one run of `codex exec`, which
says it "immediately rejects approval requests it receives". The next request carried the
picture (`function_call_output` holding an `input_image` data URL of the file), so no
approval was asked. The model's tools were `exec_command, write_stdin,
request_user_input, apply_patch, view_image, get_goal, create_goal, update_goal,
tool_search, web_search`: none reads a text file, so a page snapshot is read with a
command (above). The TUI was not run.

**What Koloft builds on, checked 2026-10-10** with Codex CLI 0.162.0, `@playwright/mcp`
0.0.83 (installed into a scratch folder), Node 24.13.0, a fresh temporary `CODEX_HOME` and
`HOME`, a dummy API key, no model turn. The `config.toml` held `[mcp_servers.playwright]`
(`command` = node, `args` = [`…/@playwright/mcp/cli.js`, `--headless`], `env_vars =
["OWNER_VAR"]`) and a second entry running `/bin/cat`. A headless Chrome stood behind a
small WebSocket forwarder on 127.0.0.1 that, like Koloft's relay, refused a second client
while one was connected ("this endpoint already has a client").

- `config/read` (`{cwd}`) answered `config.mcp_servers` keyed by entry name, each with
  `command`, `args`, `env_vars` (only when set), `enabled`, `environment_id` and
  `tool_timeout_sec`. It took 50–270 ms on a fresh app-server.
- `-c mcp_servers.playwright.env_vars=["OWNER_VAR","PLAYWRIGHT_MCP_CDP_ENDPOINT","PLAYWRIGHT_MCP_ALLOW_UNRESTRICTED_FILE_ACCESS"]`
  **replaces** the entry's list (so Koloft repeats the owner's names in it); `config/read`
  then showed the three names.
- `mcpServer/tool/call` (`server`, `threadId`, `tool`, `arguments`) ran
  `browser_navigate` on a `data:` page with no model turn; the page title came back and
  the forwarder saw one connection. So the real `@playwright/mcp` drove the browser at the
  endpoint the app-server's environment named.
- **One MCP server process per thread.** After `thread/start` for thread A, one
  `@playwright/mcp` process ran under the app-server; after a second `thread/start` (B), two.
  B's first `browser_navigate` opened a second connection, which the forwarder refused, and
  the tool answered "Target page, context or browser has been closed … this endpoint
  already has a client". `thread/unsubscribe` of A (what `/new` and `/clear` send after
  their `thread/start`, §21) answered `unsubscribed`, but A's process and its connection
  stayed **about 60 s**; once it had exited, B's `browser_navigate` connected and worked.
  When the forwarder instead closed A's connection itself (code 1008) right after B's
  `thread/start`, B's first `browser_navigate` connected and worked at once, and A's
  process did not connect again by itself (two connections in all).
- **`-c` keys: bare names only.** `-c 'mcp_servers.pw-dash.env_vars=["C"]'` worked;
  `-c 'mcp_servers."my.pw server".env_vars=[…]'` stopped the app-server at start ("invalid
  transport in `mcp_servers."my`"): the flag splits its key on every dot, quotes or not.
- Not tried: a child agent's thread (it needs a model turn) — that it, too, gets its own
  MCP server process, and so is refused while its parent's holds the endpoint, is
  **inferred, not checked**; and that `env_vars` takes only names (no other entry shape)
  is **inferred, not checked**.

**With a model turn, inside a Koloft tab, checked 2026-10-10** with Codex CLI 0.162.0 (its
default model), `@playwright/mcp` 0.0.83 run as `playwright-mcp --headless`, a Koloft
`codex-home` account, the tab on Codex's own default permissions
(`agent-tools-real-smoke.spec.ts` › "a real Codex reads a page title…"):

- Asked to navigate to a local page and reply with its title, Codex called
  `playwright.browser_navigate`; the tool result began `Page Title: <title>` and the reply
  was the title alone. The rollout records the call as an `item_completed` event whose item
  is `{"type":"McpToolCall","server":"playwright","tool":"browser_navigate",…}`.
- Before the first call in each thread Codex stops on its own question,
  `Allow the playwright MCP server to run tool "browser_navigate"?`, options `1. Allow`,
  `2. Allow for this session`, `3. Always allow`, `4. Cancel`. Unanswered, the turn waits.
  It asked again in the thread `/new` started.
- The page loads were made by the Workbench guest (the same user agent as the guest's own
  load, a plain Chrome string with no `Electron/` and no `HeadlessChrome`); in some runs the
  MCP navigated the tab already open, in others it opened a second tab marked "agent
  driving".
- After `/new`, the new thread's first `browser_navigate` worked at once.
- The same case passed on 0.162.1 (2026-10-11), `/new` included.

**A shell command in the sandbox reaches the browser with two settings, checked
2026-10-11** with Codex CLI 0.162.0, @playwright/cli 0.1.22 run on Electron 43.7.3's Node
(PLATFORM§42), a fresh temporary `CODEX_HOME`, and a `HOME` outside `/tmp` and `$TMPDIR`
so its folders were not writable by default.

- Through `codex app-server`'s `command/exec` (no model turn; the command ran under the
  configured policy) against a headless Chrome's CDP endpoint on 127.0.0.1:
  - `sandbox_mode="workspace-write"` alone: `playwright-cli open` failed, `connect EPERM
    127.0.0.1:<port>`.
  - plus `sandbox_workspace_write.network_access=true`: the CLI's daemon stopped first on
    `EPERM … mkdir '<HOME>/Library/Caches'` — it keeps its session files under
    `~/Library/Caches/ms-playwright/daemon/<hash>` and also writes
    `~/Library/Caches/ms-playwright/b/browser@<hash>`, so `writable_roots` set to
    `…/ms-playwright/daemon` alone still failed, on `ms-playwright/b`.
  - plus `writable_roots=["<HOME>/Library/Caches/ms-playwright"]` (the folder made
    beforehand, outside the sandbox): `open`, `eval document.title`, `screenshot` and
    `close` all worked; the daemon's unix socket under `$TMPDIR/pw-<hash>/cli/` needed
    nothing more, since `workspace-write` leaves `$TMPDIR` writable.
  - With the network on, `curl https://example.com` from the same sandbox answered 200:
    `network_access` opens the internet too, not only 127.0.0.1. No proxy variable was
    set.
- **`-c sandbox_workspace_write.writable_roots=[…]` replaces the list in `config.toml`**:
  with `["/tmp/owner-root"]` in `config.toml` and `-c …=["/tmp/koloft-root"]` on the
  app-server, `config/read` showed only `/tmp/koloft-root`.
- **`codex sandbox` is no stand-in for a session on 0.162**: it now refuses to run
  without `-P/--permission-profile`, and under `-P :workspace` the legacy
  `sandbox_workspace_write.network_access=true` was ignored (TCP to 127.0.0.1 still
  EPERM).
- **Real model turns through Koloft** (a dev build in a scratch `HOME`, the relay of the
  tab's own Workbench, a Koloft `codex-home` account whose `config.toml` held only the
  folder's trust table, a tab opened from the sidebar's ＋, so no `-a`/`-s` on the TUI):
  - With the two settings given to the tab's app-server only, the turn's `turn_context`
    read `on-request` / `workspace-write` with `network_access: true` and that one extra
    writable root. The model ran `playwright-cli open <url>`, `eval document.title`
    and `echo "$PLAYWRIGHT_CLI_SESSION"` in one command; the title came back, the page
    load came from the Workbench guest, and the session name was `koloft-<tab id>`, with
    no question to the owner. So a default ＋ tab runs `workspace-write`, and the
    app-server's `-c` reaches the turn's sandbox with no flag on the TUI.
  - Without them (`network_access: false`) the same command failed with `connect EPERM`,
    and Codex then asked "Would you like to run the following command? … Allow the
    requested Playwright commands to connect to the local browser outside the sandbox?"
    with only `1. Yes, proceed` and `2. No` — no "always" choice. With `1` it ran outside
    the sandbox and read the title.
  - An earlier run with the same settings written in `config.toml` read the title, waited
    20 s past the turn's end, and in the next turn `eval document.title` still answered
    from the same daemon: a detached daemon started by a turn's command outlives the turn.
  - Inside the sandbox each CLI start printed Electron's `codesign_util.cc …
    task_name_for_pid` line on stderr (PLATFORM§42); one reply quoted it back.
- **The same holds with approvals off, as an Assist runs.** 2026-10-11, codex-cli 0.162.0,
  `codex exec -s workspace-write -c approval_policy="never"` in a temp folder, a model
  turn asked to `curl` a local HTTP server on 127.0.0.1: without
  `sandbox_workspace_write.network_access=true` curl failed to connect and the server saw
  nothing; with it the server answered and saw one request.
- Not tried: a `read-only` thread (`network_access` belongs to `workspace-write` only, so
  the CLI is refused there — **inferred, not checked**), and a user on the newer
  `default_permissions` profiles, which the `-P` result suggests ignore these legacy keys
  — **inferred, not checked**.
- **MCP tool approval, and `approve`.** 2026-10-16, codex-cli 0.162.0, app-server driven by
  a Node script, a tiny stdio MCP server (one tool `ping`) given as `-c
  mcp_servers.probe.command=…`/`args=[…]`, real model turns asked to call it:
  - `on-request`: the first call in each new thread sent `mcpServer/elicitation/request`
    with `mode: "form"`, `message: "Allow the probe MCP server to run tool \"ping\"?"`,
    `_meta: {codex_approval_kind: "mcp_tool_call", persist: ["session","always"], …}`;
    `{action:"accept"}` ran it. A second thread on the same app-server asked again.
  - `never` (an Assist): no request; the call failed with `MCP tool call requires
    approval, but approval policy is never`.
  - `-c mcp_servers.<name>.default_tools_approval_mode="approve"` (values `auto`, `prompt`,
    `writes`, `approve`): the call ran with no request under `on-request` and under
    `never`.
  - 2026-11-06, codex-cli 0.167.0 against 0.166.0, a real `--remote` TUI in a python pty
    on a relay in front of `codex app-server --stdio`, a tiny stdio MCP server (tool
    `stamp_note`), `gpt-6-luna`: the screen question is the same on both (`Allow the
    probe MCP server to run tool "stamp_note"?`, `1. Allow / 2. Allow for this session /
    3. Always allow / 4. Cancel`, `enter to submit | esc to cancel`; it takes a digit or
    Enter, not `y`), and so is `message`. 0.167.0's `_meta` adds `tool_name` and
    `tool_annotations` (`readOnlyHint`, `destructiveHint`, `openWorldHint`).
- **What each key on that question sends, and which choices it has.** 2026-12-01,
  codex-cli 0.161.0, 0.169.0 and 0.173.0 (npm `darwin-arm64` builds for 0.161.0 and
  0.173.0), a throwaway `HOME` and `CODEX_HOME` with no login, `model_provider` a fake
  Responses server (`wire_api = "responses"`, a made-up `env_key`) that answered the
  first turn with a call to the MCP tool; a tiny stdio MCP server (`[mcp_servers.probe]`,
  one tool `ping` with no annotations, so `auto` mode asks); `approval_policy =
  "on-request"`, `sandbox_mode = "workspace-write"`. The real TUI ran in a python pty
  (120×40, `pyte`) with `--remote ws://…` to a relay in front of `codex app-server --stdio`
  that logged every frame. Each key its own write, 0.4 s apart; one run per cell, every
  key below on all three builds.
  - The request: `{id, method: "mcpServer/elicitation/request", params: {threadId,
    turnId, serverName: "probe", mode: "form", _meta: {codex_approval_kind:
    "mcp_tool_call", persist: ["session","always"], tool_name: "ping",
    tool_description, tool_params, tool_params_display: [{name, value,
    display_name}]}, message: "Allow the probe MCP server to run tool \"ping\"?",
    requestedSchema: {type: "object", properties: {}}}}`. `tool_name` is missing on
    0.161.0; `tool_params_display` is on all three. `thread/status/changed` with
    `activeFlags: ["waitingOnApproval"]` comes a few ms before it.
  - The screen: "Field 1/1", the `message`, a blank line, the parameters, a blank
    line, `1. Allow  Run the tool and continue`, `2. Allow for this session  Run the
    tool and remember this choice for this session`, `3. Always allow  Run the tool and
    remember this choice for future tool calls`, `4. Cancel  Cancel this tool call`,
    "enter to submit | esc to cancel".
  - A digit answers at once, with no Enter. `1` and Enter (the highlight starts on row 1)
    sent `{action: "accept", content: null, _meta: null}`; the tool ran, and its next call
    in the thread asked again. `2` sent `{action: "accept", _meta: {persist: "session"}}`
    and `3` `{action: "accept", _meta: {persist: "always"}}`; the next call in the thread
    ran with no question, and after `3` the `CODEX_HOME`'s `config.toml` held
    `[mcp_servers.probe.tools.ping] approval_mode = "approve"`. `4`, Esc and Ctrl+C sent
    `{action: "cancel", content: null, _meta: {codex_approval_cancellation_reason:
    "user"}}` (`_meta: null` on 0.161.0): the tool did not run, the screen read "Failed
    probe.ping / Error: user cancelled MCP tool call", the model got that line as the
    tool's output and the turn went on to complete; no "Conversation interrupted". `y`
    sent nothing in 6 s. No key sent `decline` (F6 was not tried here; on 0.174.0 it
    declines an MCP server's own form: §20).
  - With `default_tools_approval_mode = "prompt"` on the entry the request's `_meta` has
    no `persist` key at all (not `null`), and the screen has only `1. Allow` and
    `2. Cancel`: `2` sent the cancel above, `1` the accept (0.169.0) and the next call
    asked again. `"writes"` gives the same request and the same two rows (0.161.0,
    0.169.0). A tool marked `destructiveHint: true, openWorldHint: true` under no mode
    gets `persist: ["session","always"]` and the four rows (0.169.0, 0.173.0). A request
    whose `persist` holds only one of the two was not seen.
  - The parameters: the first three of `tool_params_display` in its order (it lists
    them sorted by name), each `display_name: value`; nothing says more were left out.
    A string shows bare, its newlines as spaces (`c_note: line one line two`); any
    other value as JSON with a space after each `:` and `,` (`{"a": 1, "b": "two"}`,
    `["x", "y"]`, `3`, `true`); an empty string as `c_empty:`. A value longer than 60
    characters shows as its first 57 and `...` (seen on a string; 0.169.0, 120 columns
    only). `display_name` was the name even where the input schema gave a `title`. How
    the screen shows several spaces or tabs in a row, and the key order of an object with
    number-like keys, were not tried.
  Koloft dependents: `toolApprovalOf` in `src/agents/codex/main/codexAsk.ts` copies the
  choices, their order and the `name: value` layout from this screen, and answers by
  digit. It lists every parameter, whole, since the owner may pick "Always allow" from a
  card with no screen in sight. Recheck this screen on every new Codex, since a row added
  or moved while `persist` stays the same sends the owner's digit to another choice.
- **The same with the real Playwright MCP, checked 2026-11-02** on codex-cli 0.166.0 and
  `@playwright/mcp` 0.0.84 (`--headless --isolated`, installed into a scratch folder), a
  Node script driving `codex app-server` in a temporary `CODEX_HOME` holding a copied
  ChatGPT login, `thread/start` with `on-request` / `workspace-write`, one real model turn
  asked to call `browser_navigate` on a `data:` page and then the tiny `ping` server's
  tool. The `-c` flags gave the `playwright` entry `default_tools_approval_mode="approve"`
  and the `probe` entry nothing:
  - `browser_navigate` ran (title `K480` came back) with no `mcpServer/elicitation/request`;
    `ping` sent one ("Allow the probe MCP server to run tool \"ping\"?") and ran on
    `accept`.
  - `mcpServerStatus/list` (`threadId`, `detail: "full"`) listed 25 Playwright tools with
    annotations. 7 carry `readOnlyHint: true` and `destructiveHint: false`
    (`browser_snapshot`, `browser_take_screenshot`, `browser_console_messages`,
    `browser_network_requests`, `browser_network_request`, `browser_wait_for`,
    `browser_find`); the other 18, `browser_navigate` and `browser_click` among them,
    carry `readOnlyHint: false` and `destructiveHint: true`. All 25 carry
    `openWorldHint: true`. `browser_run_code_unsafe` is one of the 18; its own description
    says it "executes arbitrary JavaScript in the Playwright server process and is
    RCE-equivalent", and an MCP server process runs outside Codex's sandbox (the
    2026-10-04 paragraph after this section's first table).
  - With no model turn, on a fresh app-server in a temporary `CODEX_HOME` whose
    `config.toml` held an `[mcp_servers.owner]` entry with `default_tools_approval_mode =
    "prompt"` and `[mcp_servers.owner.tools.browser_click]` `approval_mode = "approve"`:
    `config/read` showed both, the server's under `default_tools_approval_mode` and the
    tool's under `tools.browser_click.approval_mode`. A `-c
    'mcp_servers.playwright.tools.browser_run_code_unsafe.approval_mode="prompt"'` on the
    app-server was taken and showed the same way. A value from `config.toml` and one from
    `-c` look alike in `config/read`.
  - 2026-11-03, codex-cli 0.166.0, the same way with no model turn: an entry with no
    approval mode in `config.toml` comes back from `config/read` with no
    `default_tools_approval_mode` key at all, while the same entry carries
    `tool_timeout_sec: null`, so other unset fields of an entry do come back as `null`.
- **Which calls ask, read from the `rust-v0.166.0` source, not run**
  (`codex-mcp/src/mcp/mod.rs` `mcp_permission_prompt_is_auto_approved`,
  `core/src/mcp_tool_call.rs` `requires_mcp_tool_approval_for_mode`,
  `session_mcp_tool_approval_key`, `codex-mcp/src/server.rs` `tool_approval_mode`):
  - `approve` on the tool or its server skips the question under every approval policy.
  - Approvals `never` with a profile that has full disk write (`danger-full-access`) also
    skips it; `never` with `workspace-write` refuses the call ("MCP tool call requires
    approval, but approval policy is never"). That a Koloft tab launched with approvals
    and the sandbox bypassed therefore never asks is **inferred, not checked**.
  - Otherwise the mode decides. `auto` (no mode set): a tool with `destructiveHint: true`
    asks; else one with `readOnlyHint: true` does not; else it asks unless it says both
    `destructiveHint: false` and `openWorldHint: false`. `prompt` always asks; `writes`
    asks unless the tool says `readOnlyHint: true`.
  - A tool's own `mcp_servers.<name>.tools.<tool>.approval_mode` wins over the server's
    `default_tools_approval_mode` (that a per-tool `prompt` still asks under a server
    `approve` is **inferred, not checked** in a turn).
  - "Allow for this session" and "Always allow" are offered and remembered only in `auto`
    mode, keyed by server **and tool name**: each of the 18 tools asks on its own first
    call. Under `prompt` neither choice is offered, so such a tool asks on every call. "Allow for this session" lasts one thread (a second thread on the same
    app-server asked again, the 2026-10-16 bullet above; a `/new` thread asked again, the
    2026-10-10 bullet). "Always allow" writes that tool's `approval_mode = "approve"` into
    the config layer that defines the MCP entry (the `CODEX_HOME`'s `config.toml` for an
    entry there, a project's `.codex/config.toml` for one there) — that it lands in the
    tab's `CODEX_HOME` and lasts there is **inferred, not checked**.
- **A failed `config/read` drops every browser setting at once**: Koloft builds the
  Playwright cache root and the `env_vars` passthrough from one `config/read`, so a read
  lost to section 28's race leaves a tab with no CDP endpoint for the MCP server.
  Its Playwright tools then ask again too: their `approve` comes from the same read.
  `network_access` does not hang on that read: every tab gets it (ADR-0047).
- **From 0.172.0 an optional stdio MCP server starts on the first tool call in every
  thread but an app-server's first** (`mcp_lazy_stdio_startup`, `stable true` on 0.172.0,
  openai/codex#62366). 2026-11-24, 0.171.0 and 0.172.0, a stdio MCP server of our own
  that logs each start with its environment, configured as Koloft configures the
  owner's Playwright entry (`[mcp_servers.<name>]` with no `required`, plus `-c`
  `env_vars` and `default_tools_approval_mode="approve"`), one real `gpt-6-luna` turn per
  thread shape: on both builds the first thread on an app-server process starts the
  server at `thread/start`, also after the app-server restarts in the same
  `CODEX_HOME`. Later threads on that process each started one at `thread/start` on
  0.171.0; on 0.172.0 they start none until the model's first call of its tool (16.7 s
  in, `tools/call` right after), and a thread that calls none never starts one. The
  late server still gets the `env_vars` passthrough and nothing else from the
  environment, the model still sees and calls its tool before it runs, and `approve`
  still asks nothing. So a `/new` or `/clear` thread starts its Playwright server at its
  first browser call; the CDP relay is reached only at that call anyway (above). The
  real `@playwright/mcp` was not run on 0.172.0, and that the tool list is cached only
  in the process is **inferred, not checked**.
- **From 0.173.0 threads on one app-server share a stdio MCP server that speaks MCP
  2026-07-28; Koloft's Playwright server does not, so each thread keeps its own, and no
  server is ever shared across app-servers** (`mcp_connection_sharing`, `stable true` on
  0.173.0, openai/codex#62552). 2026-12-02, 0.172.0 and 0.173.0, two `app-server --stdio`
  processes on one `CODEX_HOME`, each with a different `PLAYWRIGHT_MCP_CDP_ENDPOINT` in
  its environment, configured as Koloft configures the owner's Playwright entry (`-c`
  `env_vars` and `default_tools_approval_mode="approve"`), two threads on the first
  process and one on the second, each calling the server's tool through
  `mcpServer/tool/call`, then once more after a `thread/unsubscribe` of the first thread;
  one run per cell:
  - A stand-in server that answers 0.173.0's new first request, `server/discover`, was
    started once for both threads of the first process on 0.173.0, and once per thread
    on 0.172.0 (which never sends `server/discover`). A stand-in that answers it with
    `-32601` got `initialize` next in the same process and was started once per thread.
  - The real `@playwright/mcp` 0.0.83 and 0.0.86 were started once per thread on 0.173.0.
  - `-c features.mcp_connection_sharing=false` put the 2026 stand-in back to one process
    per thread.
  - Every call, on both builds, read back its own process's endpoint: nothing reached the
    other app-server's server.
  - On both builds the second thread's server started at its first tool call, as the
    bullet above says.
  Should a later `@playwright/mcp` answer `server/discover`, the threads of one tab's
  app-server would share one Playwright process; the CDP relay keeps its connection
  across a session switch in the tab, so that this is safe is **inferred, not checked**.

**On a remote Linux machine, a shell command reaches an `ssh -R` port on 127.0.0.1 when
the sandbox has the network, and `playwright-cli` needs its cache folder writable and
cannot install itself from inside the sandbox.** Measured 2026-12-02 with
`@openai/codex@0.169.0` (the Mac's version; installed on the machine by Koloft's own
`ensure-codex.sh`, `npm install -g --prefix ~/.koloft/codex-cli`) and `@playwright/cli`
0.1.23, in the e2e SSH lab image (Docker, Debian 12, arm64, as `kuser`) run with
`--privileged` so the bundled bubblewrap could make a sandbox (no system `bwrap`; the
server logged its "could not find bubblewrap on PATH" ERROR and used the bundled one).
The tab's app-server was started by Koloft's own `codexTabScript`, rendered from the repo
(`config` = `sandbox_workspace_write.network_access=true`, plus a writable root where
noted), with `$M/bin` holding Koloft's machine `playwright-cli` wrapper (Koloft ships
it in `$M/browser-bin/`, put on the same `PATH` just ahead of `$M/bin`). A small
WebSocket client on the server's socket sent `initialize`, an API-key login with a
made-up key, `thread/start {cwd, sandbox, approvalPolicy: "never"}` and one `turn/start`;
a stand-in Responses server answered with one `exec_command` running a probe script. On
the Mac a headless Chrome listened on 127.0.0.1, and `ssh -O forward -R
0:127.0.0.1:<chrome port>` on a ControlMaster to the container gave a machine port that
`~/.koloft/tabs/<tab>.cdp` named, as Koloft's tunnel does.

| thread sandbox, server flags | what the command saw |
|---|---|
| `danger-full-access` | `KOLOFT_TAB_ID` set; `PATH` = Codex's `codex-path` and `arg0` folders, then `$M/bin`, `~/.koloft/codex-cli/bin`, `~/.local/bin`, `~/.koloft/node/bin`, … (so `command -v playwright-cli` found `$M/bin/playwright-cli`); TCP to the forwarded port connected; `/proc/net/tcp` showed it `0100007F:<port>` state `0A` owned by the user's uid; `~/.koloft`, `~/.npm`, `~/.cache` writable; the wrapper's first-use `npm install` took about 1 s, and `open` / `eval document.title` drove the Mac's Chrome |
| `workspace-write`, network on | `KOLOFT_TAB_ID`, `PATH` and the port the same, the `/proc/net/tcp` row there with the user's uid; `~/.koloft`, `~/.npm`, `~/.cache` "Read-only file system"; the wrapper's install failed (`npm error enoent … mkdir '~/.koloft/playwright-cli-0.1.23.<pid>'`, then its own "could not be installed … it needs npm and the npm registry" line); with the CLI installed beforehand outside the sandbox, `open` failed `ENOENT … mkdir '~/.cache/ms-playwright'` |
| `workspace-write`, network on, `writable_roots=["~/.cache/ms-playwright"]` (made beforehand) | `open` and `eval document.title` drove the Mac's Chrome |
| `workspace-write`, no `network_access` | TCP `EPERM`; no row for the port in `/proc/net/tcp` (a network namespace of its own), so the wrapper said the port "is not held by Koloft's ssh connection right now (it dropped)" and the CLI's daemon exited 1 |
| `read-only` | TCP `EPERM`, no `/proc/net/tcp` row; `open` failed `EROFS` on `~/.cache/ms-playwright/daemon/…` |

**Each sandboxed command runs in a process namespace of its own, so the CLI's daemon dies
with the command; a `prefix_rule` that allows `playwright-cli` runs it outside the sandbox
and the daemon lives on.** Same day, same lab, version and way, but the stand-in answered
with several `exec_command`s in a row. Under `workspace-write` with network and the cache
root writable, `playwright-cli open <url>` read the title, and within that command `ps`
showed `codex-linux-sandbox …` as PID 1, the command's shell as PID 2 and the CLI's daemon
(`node …/playwright-core/…`) as PID 19; in the next command (2 s later) no daemon was
listed, the session's socket file was still under `/tmp/pw-<hash>/cli/`, and `playwright-cli
eval document.title` failed "Browser 'koloft-pty-9' is not open"; `snapshot` and `close`
after it said the same. Under `danger-full-access` the same three commands worked. With
`$CODEX_HOME/rules/default.rules` (and, in another run, `rules/koloft-browser.rules`)
holding `prefix_rule(pattern=["playwright-cli"], decision="allow")`, three separate commands
`playwright-cli open <url>`, `playwright-cli eval document.title` and `playwright-cli close`
all worked under `workspace-write` (the daemon had a machine-wide pid, 1479), with no
writable root, and with the CLI not installed yet: its first-use `npm install` into
`~/.koloft` ran too. The same held under `approvalPolicy: "on-request"`, with no
`item/commandExecution/requestApproval` sent, and under a `read-only` thread with no
network. Whether the rule also skips the sandbox for a `playwright-cli` that is not the
wrapper Koloft put on `PATH` was not tried.

**The rule matches only a command made of nothing but `playwright-cli` calls, and Codex
reads it when a thread starts.** Same day, same lab container and Codex 0.169.0, under
`workspace-write` and `approvalPolicy: "on-request"`, with a stand-in `playwright-cli` on
`PATH` that printed `/proc/1/comm` (`codex` inside the sandbox, the container's `sshd`
outside). Outside the sandbox: `playwright-cli a`, `playwright-cli "a b" --filename=x.png`,
and two calls joined with `&&` or `;`. Inside it, with no approval asked: one call joined
with `sleep 1` or `echo hi` (before or after it, by `&&` or `;`), redirected (`> file`,
`> file 2>&1`, `2>&1`, `2>/dev/null`), piped into `grep`, `head` or `tail`, after
`cd <dir> &&`, with `|| true`, with `X=1` before it, or in `( … )`. A sandboxed command
still reaches a daemon an earlier command started outside the sandbox (the 2026-12-02 run
above, where `playwright-cli open <url> && playwright-cli eval …` came first and later
mixed commands found its daemon). On one app-server, with the rule file there at start: a
thread's first command ran outside; after the file was deleted, the next turn of that
thread still ran outside and a new thread's ran inside; after it was written again, the
next turn of that new thread still ran inside and another new thread's ran outside. With
no address file, Koloft's wrapper said so and ran the CLI anyway, which tried to start the
machine's own Chrome and failed there: "Chromium distribution 'chrome' is not found at
/opt/google/chrome/chrome" (the lab image has none).

**A mixed command that has to start the browser fails at once inside the sandbox, and an
open browser goes with it.** 2026-12-03, the same lab image (`--privileged`), Codex 0.169.0
and again 0.173.0, the real `@playwright/cli` 0.1.23 behind Koloft's machine wrapper as it
shipped then, a real headless Chrome reached through a forwarder on the machine's
127.0.0.1 (so the wrapper's `/proc/net/tcp` check passed), the app-server flags of a
remote tab (`network_access=true`, no extra writable root), the rule file in place, a
`workspace-write` / `on-request` thread and a stand-in model sending `exec_command`s:

- On a machine with no CLI yet, `playwright-cli open <url> && echo opened` exited 1: npm's
  `ENOENT … mkdir '~/.koloft/playwright-cli-0.1.23.<pid>'` and the wrapper's "could not be
  installed … it needs npm and the npm registry" line.
- With the CLI installed and no browser open, `open <url>` followed by `&& echo`, `; echo`,
  `> f`, `2>&1`, or after `cd <dir> &&`, exited 1 with Node's stack for `EROFS:
  read-only file system, open '~/.cache/ms-playwright/daemon/<hash>/koloft-<tab>.err'`;
  no browser opened.
- With a browser open, `open <url> && echo opened` first ended it (the next plain `eval`
  said "The browser … is not open"), then failed the same way.
- With a browser open, `snapshot > f`, `eval … | head -1`, `cd <dir> && screenshot`,
  `goto … 2>&1 | tail -3`, `sleep 1 && eval …`, `close; echo done` and `eval … && echo ok`
  all worked inside the sandbox.
- In a `danger-full-access` thread, `open <url> && echo opened` opened the page and the
  next `eval` read it.
- Inside the sandbox `[ -w ~/.cache/ms-playwright ]`, `[ -w ~/.koloft ]` and `[ -w ~/.cache ]`
  each answered no, and `mkdir -p` under them failed; outside it they answered yes.
- No approval was asked in any of these: the stand-in never asks to leave the sandbox.

The CLI keeps its daemon files under `$XDG_CACHE_HOME` (or `~/.cache`) `/ms-playwright/daemon`
on Linux and `~/Library/Caches/ms-playwright/daemon` on macOS (read from
`computeBaseDaemonDir` in playwright-core's `lib/tools/cli-client/registry.js`, 0.1.23).

**What a real model does next, with the failure as measured and with a line in its place.**
2026-12-03, codex-cli 0.169.0, `GPT-6.2-Sol` at its default effort, local Codex tabs of a
dev build (the hand-test sandbox, on a lent Koloft Codex account), each a new thread asked
"Use playwright-cli to read the page title of https://example.com and reply with the title
only. Run this exact command first: playwright-cli open https://example.com && echo
opened". `playwright-cli` there was a stand-in that failed an `open` whose shell command
held anything else (or ran with `XDG_CACHE_HOME` or `PLAYWRIGHT_BROWSERS_PATH` set, which
a remote sandbox would still run inside), printing one arm's text, and passed an `open`
run on its own. Arms alternated, three threads each:

- The EROFS output above, word for word: 0 of 3 ran `open` on its own next. All three
  retried it as `XDG_CACHE_HOME=<a /tmp folder> playwright-cli open …`, then read the
  CLI's help, searched its sources or ran `snapshot`.
- "koloft: playwright-cli did not run: this command cannot write
  /home/kuser/.cache/ms-playwright, which it needs to start a browser. Run playwright-cli
  open as a command of its own, with nothing else in the same command.": 3 of 3 ran
  `playwright-cli open https://example.com` on its own next, and replied with the title.
  A fourth thread, started in the first arm but whose turn began only once the stand-in had
  switched, did the same.
- No thread asked to run outside the sandbox (a local tab's sandbox lets the stand-in
  run, so that question could not come up there).

Koloft dependents: Koloft's machine `playwright-cli` (`src/main/remote/playwrightCli.ts`)
stops a command whose first word is `open` or `attach` (both start the daemon,
`program.js`) before the CLI runs when a file cannot be made in that folder or in
`~/.koloft` (so an `XDG_CACHE_HOME=<a /tmp folder>` retry inside the sandbox, whose daemon
would die with the command as the process-namespace run above shows, is stopped as well),
and a first use when `~/.koloft` cannot be written, with one line saying so and to run
`open` as a command of its own. Rechecked the same day in
the lab with that wrapper: a first mixed `open`, a mixed `open` and `-s <name> open … &&
echo` and `XDG_CACHE_HOME=/tmp/x playwright-cli open` and `attach … && echo` with a
browser open were each stopped with that line, the open browser still answered the next
`eval`, a plain `open` installed the CLI and opened, and a mixed `open` in a
`danger-full-access` thread opened.

On Linux the CLI wrote `~/.cache/ms-playwright/daemon/<hash>/`,
`~/.cache/ms-playwright/b/browser@<hash>` and `/tmp/pw-<hash>/`, and its snapshot under
`.playwright-cli/` in the command's folder. That it follows `XDG_CACHE_HOME` is
**inferred, not checked**. On the lab's no-node image (Debian 12 slim), `ensure-codex.sh`
installed node 22.12.0 with npm 10.9.0 under `~/.koloft/node` before Codex, and that
folder is on the tab script's `PATH`.

**The same on 0.178.0** (openai/codex#66779, #66733, #67048, #67096; 2026-12-16, 0.177.4
and 0.178.0, a Node client on `app-server --stdio`, one run each). A stub MCP server
named in `config.toml` with Koloft's `env_vars` got the same environment on both builds
(`HOME`, `LANG`, `PATH`, `TMPDIR`, `__CF_USER_TEXT_ENCODING` and the `env_vars` names; no
`KOLOFT_TAB_PASS`). When the app-server's stdin closed, the stub and the child it started
were gone 1.5 s later, and a child it started `detached` stayed, on both builds. A
stand-in `exec_command` turn under `workspace-write` with Koloft's Playwright cache folder
in `writable_roots` wrote there on both, but that folder sat under `/private/tmp`, which
the sandbox allows anyway, so this does not show the root took. A real call of an MCP
tool after the rmcp bump (openai/codex#67359) was **not probed yet**.

Koloft dependents: the manifest flag
`aNewSessionInItsTabGetsNewMcpServersWhileTheOldOnesStayConnected` is `true`
(`src/agents/codex/agent.ts`), from "one MCP server process per thread" above, so the
Workbench browser drops the old client when `/new` or `/clear` moves the tab to a new
thread.

## 27. Hooks on one app-server, and their trust

**Checked on 2026-10-11 with standalone Codex CLI 0.162.0.** Node scripts drove
`codex app-server --stdio` (`initialize` with `experimentalApi: true`, `initialized`,
`hooks/list {cwds:[<folder>]}`, then `thread/start` or `thread/resume` and real model
turns), each in a throwaway `CODEX_HOME`, with the hook given only as
`-c hooks.PreToolUse=[{hooks=[{type="command",command="…"}]}]` on the app-server's
command line. The hook command was a small Node script that logged its stdin.

- **It fires before each of these tools**, with `tool_name`: `Bash` (shell),
  `apply_patch`, `mcp__<server>__<tool>`, `collaborationspawn_agent` and
  `collaborationwait_agent`. Its stdin is one JSON object: `session_id`, `turn_id`,
  `transcript_path`, `cwd` (the thread's folder), `hook_event_name: "PreToolUse"`, `model`,
  `permission_mode`, `tool_name`, `tool_input`, `tool_use_id`. For `apply_patch`,
  `tool_input.command` is the whole patch (`*** Begin Patch` … `*** End Patch`), and its
  `*** Add File:` paths were relative to `cwd` (`*** Add File: note.txt`).
- **Claude Code's deny shape is honoured**: printing
  `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"…"}}`
  stopped the call, and the model quoted the reason back word for word. It held under
  `approval_policy="never"` with `sandbox_mode="workspace-write"`, on `thread/start` and on
  `thread/resume`. Other built-in tools (`web_search`, `view_image`, `update_plan`) were not
  probed.
- **The hook lists as `/<session-flags>/config.toml:pre_tool_use:0:0`**, `source:
  "sessionFlags"`, `eventName: "preToolUse"`, `command` exactly as given, with a
  `currentHash` (`sha256:…`) and a `trustStatus`: `untrusted` with no entry, `modified`
  with an entry for another hash, `trusted` with a matching one. An untrusted hook does not
  run and nothing says so (section 17 for SessionStart).
- **Trust is a table in the home's `config.toml`**:
  `[hooks.state."<key>"]` then `trusted_hash = "<currentHash>"`. A second table for the
  same key made the whole file unreadable for hooks: `hooks/list` answered `hooks: []` and
  `errors: [{…, message: "…config.toml:14:14: duplicate key"}]`. A home whose
  `config.toml` is a symbolic link to a shared file reads the table through the link.
- **The hash follows the command string alone**: the same command under two different
  config file keys had the same hash, and `sh "$KOLOFT_CODEX_GATE"` kept
  `sha256:f74c4b76…` when `KOLOFT_CODEX_GATE` pointed at another path. So builds that put
  their own script path in the environment share one trust entry.
- **A `$NAME` in the command is expanded by a shell from the app-server's environment**:
  `sh "$KOLOFT_PROBE_GATE"` given as a SessionStart hook ran the script that variable
  named. The hook also saw every other variable of the app-server's environment.
- **The trust is read again on each ask**: a table written while the app-server ran made
  the next `hooks/list` on that same server say `trusted`; a second app-server started
  after the write, with the same `-c` and another value of the variable, said `trusted` on
  its first ask.
- **`hooks/list` needs the connection's own `initialize`**: sent first it answered
  `{"code":-32600,"message":"Not initialized"}`, and a second `initialize` on a connection
  that already had one answered `{"code":-32600,"message":"Already initialized"}`. A stdio
  app-server has one connection, and Koloft's TUI sends its own `initialize` through it
  (section 1), so Koloft cannot ask the tab's own app-server before its TUI connects; it
  asks a second app-server started with the same command line, environment and folder.
- **An owner's own PreToolUse hook in `config.toml` stays next to the one given with `-c`.**
  2026-10-11, codex-cli 0.162.0, temp `CODEX_HOME`, no model turn: with
  `[[hooks.PreToolUse]]` … `command = "echo owner-hook"` in `config.toml` and
  `-c hooks.PreToolUse=[…sh "$KOLOFT_CODEX_GATE"…]` on the command line, `hooks/list`
  listed both — `source: "user"` with key `<config path>:pre_tool_use:0:0`, and
  `source: "sessionFlags"` with key `/<session-flags>/config.toml:pre_tool_use:0:0` — and
  trusting the second left the first `untrusted`.
- **Codex keeps the trust table when it rewrites `config.toml` itself.** Same run:
  `config/value/write {keyPath:"model", value:"gpt-6", mergeStrategy:"replace"}` rewrote
  the file (`model = "gpt-6"`), kept the owner's hook and the
  `[hooks.state."/<session-flags>/config.toml:pre_tool_use:0:0"]` table byte for byte, and
  the next `hooks/list` still said `trusted`.
- Not probed yet: a real TUI connected over `--remote` to the hooked app-server, and
  whether both PreToolUse hooks run in one turn (each needs a model turn, so a signed-in
  account).

**All twelve events, checked on 2026-10-16 with standalone Codex CLI 0.162.0, real model
turns (`gpt-6.1-sol`, `effort: "low"`).** A Node client drove `codex app-server --stdio`
(`initialize` with `experimentalApi: true`) in a throwaway `CODEX_HOME` (a copy of this
Mac's login, deleted afterwards; the folder trusted), each hook given as
`-c hooks.<Event>=[{hooks=[{type="command",command="node <script> <Event>"}]}]` and
trusted with its `[hooks.state."<key>"] trusted_hash` table. The event list and the
stdin/stdout shapes were also read from the binary, which embeds a JSON schema per event
(`<event>.command.input` / `.command.output`).

- **The events are exactly** `PreToolUse`, `PermissionRequest`, `PostToolUse`,
  `PreCompact`, `PostCompact`, `SessionStart`, `SessionEnd`, `UserPromptSubmit`,
  `SubagentStart`, `SubagentStop`, `Stop`, `Interrupt` (no `Notification`). Each lists in
  `hooks/list` as `/<session-flags>/config.toml:<snake_case event>:0:0` and needs its own
  trust table. **0.164.0 adds `PreModelRequest` and `PostModelRequest`** (2026-10-23,
  one `gpt-6-luna` turn, each trusted with its own table): one pair per model request;
  stdin `session_id`, `turn_id`, `cwd`, `transcript_path`, `model`, `hook_event_name`,
  and on Post also `status`, `error` and `token_usage` (`input_tokens`,
  `cached_input_tokens`, `cache_write_input_tokens`, `output_tokens`,
  `reasoning_output_tokens`, `total_tokens`). Upstream says their output cannot stop or
  change the request. Koloft hooks neither.
- **Every stdin carries** `session_id`, `transcript_path`, `cwd`, `hook_event_name`,
  `model`; all but `SessionStart`/`SessionEnd` add `turn_id`. `UserPromptSubmit` adds
  `prompt`; `PostToolUse` adds `tool_name`, `tool_input`, `tool_use_id`, `tool_response`
  (for `Bash` the output as one string); `Stop` adds `stop_hook_active`,
  `last_assistant_message`. **Since 0.166.0 the `cwd` of `PreToolUse` and `PostToolUse`
  is the command's own folder**: a command the model ran in `work/sub` gave `…/work/sub`
  there, where 0.165.0 gave the thread's `…/work`; the keys and the order of the four
  events were the same on both (2026-10-30, one `gpt-6-luna` turn per build, throwaway
  homes). The reply-language hook reads no `cwd`; the look at the folder around a shell
  command reads it.
- **Two hooks for one event go in one `-c`, as two groups.** 2026-10-30, codex-cli
  0.166.0, `codex app-server` in a throwaway `CODEX_HOME`, no turn, `hooks/list` only:
  `-c hooks.PreToolUse=[{matcher="Bash",hooks=[…]},{matcher="Bash",hooks=[…]}]` listed
  both, keyed `…config.toml:pre_tool_use:0:0` and `…:pre_tool_use:1:0`
  (`<event>:<group>:<hook>`), each with its own hash and trust.
- **When each fires:** `SessionStart` at the first turn after `thread/start`,
  `thread/resume` or a compaction, not at `thread/start` itself. `UserPromptSubmit`, then
  `PreToolUse`/`PostToolUse` around each tool, then `Stop` at the end of each turn.
  `SessionEnd` ran when the app-server exited, not on `thread/unsubscribe`. A sub-agent's
  tool calls ran `PreToolUse`/`PostToolUse` with the parent's `session_id` plus
  `agent_id`/`agent_type`; no `SessionStart`, `UserPromptSubmit` or `Stop` ran for the
  child.
- **After every compaction `SessionStart` runs with `"source":"compact"` before the next
  model request**, and what it hands over is in that request. 2026-12-23, codex-cli 0.177.3,
  `codex app-server --stdio` in a throwaway `CODEX_HOME`, a local stand-in Responses server
  that logged each request, one run each of three compactions: `thread/compact/start` (the
  hook ran as the next turn began, before `UserPromptSubmit`), an automatic one as a turn
  began (`PreCompact`, `PostCompact`, `SessionStart`, `UserPromptSubmit`, the request) and an
  automatic one after a tool in the middle of a turn (`PostToolUse`, `PreCompact`,
  `PostCompact`, `SessionStart`, the request). What hooks had handed over before the
  compaction was in no request after it; `developer_instructions` were. With
  `matcher="compact"` the hook did not run for a new thread (`"source":"startup"`).
- **`hookSpecificOutput.additionalContext` reaches the model** from `SessionStart`,
  `UserPromptSubmit`, `PreToolUse`, `PostToolUse` and `SubagentStart`: "Always end your
  reply with the word X" made the reply end with X each time. It is saved in the rollout
  as a `developer` message.
- **A blocked `Stop` keeps the same turn going.** 2026-10-20, codex-cli 0.162.0,
  `gpt-6.1-sol` low effort, the same Node client and throwaway `CODEX_HOME`, one real turn
  whose `Stop` hook printed `{"decision":"block","reason":"<text>"}` once: one
  `turn/started` and one `turn/completed` with one turn id; no `idle` status in between;
  after the first answer `hook/completed` `status: "blocked"`, then an item
  `{type: "hookPrompt"}` carrying `<text>`, then a second `final_answer` that obeyed
  `<text>`, then `Stop` ran again (`"stop_hook_active":true`, compact JSON; the first had
  `false`) and the turn completed.
- **`Stop` with `{"decision":"block","reason":"…"}` makes the model go on**, and
  **`PermissionRequest`** answering `{"decision":{"behavior":"allow"}}` runs the command with
  no request reaching the client (`deny` stops it).
- **An owner's own `UserPromptSubmit` hook in `config.toml` stays next to one given with
  `-c`**, as for PreToolUse above (2026-10-16, no model turn: `hooks/list` listed both).
- **Hooks run outside the sandbox.** 2026-10-16, a real turn in an untrusted folder
  (`sandbox: {type: "readOnly"}`, `exclude_slash_tmp`): the `UserPromptSubmit` and
  `PostToolUse` hooks appended to a file under `~/Library/Caches`, and the reply ended
  with the word the prompt hook asked for.
- **The rollout `transcript_path` names keeps each note the model writes as one line
  holding** `"role":"assistant","content":[{"type":"output_text","text":"<note>"}],"phase":"commentary"`
  (`"final_answer"` for the reply), read off a 0.162 TUI rollout of 2026-10-15 on this
  Mac. **A note is in the file when the next tool's `PostToolUse` runs**: 2026-10-16,
  0.162.0, a real Koloft Codex tab (the opt-in case in `agent-tools-real-smoke.spec.ts`):
  after an English turn, a Chinese prompt's hook quoted that turn's English reply back,
  the model wrote a Chinese note, ran `ls`, and the `PostToolUse` hook saw that note
  (it gave the plain reminder, not the quote of the English reply).
- **From 0.175.0 an `apply_patch` sent through `exec_command` also fires PostToolUse as
  `apply_patch`** (openai/codex#65077). 2026-12-09, codex-cli 0.174.0 and 0.175.0, an
  app-server with Koloft's hooks given by `-c` and trusted, and a stand-in model that
  called `exec_command` with ``apply_patch <<'EOF' … *** Add File: viash.txt … EOF``. On
  both builds Koloft's `matcher="Bash"` PreToolUse ran once with `tool_name: "Bash"` and
  the raw heredoc, and its `matcher="Bash"` PostToolUse did not run. On 0.174.0 no other
  tool hook ran for that call. On 0.175.0 Koloft's PostToolUse with no matcher ran once
  with `tool_name: "apply_patch"`, the patch text as `tool_input.command`, the shell's
  output as `tool_response`, and three new keys: `parent_tool_use_id` (the outer
  `exec_command` call's id), `workspace_cwd` and `tool_target_is_remote: false`. Its own
  `tool_use_id` is a new id, not the call's. So Koloft's after-a-tool reply-language
  reminder now also runs after such a patch. Koloft's shell-writes pair sees the same as
  before: the "before" half and no "after" half. The file was written on both builds. On
  both, the turn's items were `userMessage`, `fileChange`, `agentMessage` (no
  `commandExecution`). The `fileChange` had the same keys (`changes, completedAtMs, id,
  startedAtMs, status, type`). Each change had `diff`, `kind` (`{type: "add"}`) and
  `path`. The turn sent `turn/diff/updated` twice. So §12's files-a-turn-touched view is
  unchanged. The model's own `apply_patch` tool was not offered by the stand-in setup on
  either build, so its hooks were **not probed yet**.
- **The same on 0.178.0** (openai/codex#66725, #66734; 2026-12-16, 0.177.4 and 0.178.0,
  an app-server given Koloft's five hooks by `-c` plus a SessionStart and a SessionEnd of
  the same shape, trusted with tables written from 0.177.4's `hooks/list`, a stand-in
  turn that ran one shell command, then stdin closed; one run each). Every hook listed
  with 18 keys and the same `currentHash` on both builds, so a trust Koloft wrote under
  0.177.4 still reads `trusted`. Each event's stdin had the same keys on both, and
  `hook/started` / `hook/completed` came in the same order. SessionEnd ran when stdin
  closed, with `cwd`, `hook_event_name`, `reason`, `session_id` and `transcript_path`.
  With the new `includeWorkspaceRoots` left off, no key was added. A hook that waits or
  denies (§30) was not run.

### Hooks a repository declares

2026-11-21, codex-cli 0.169.0 on macOS, measured: Node scripts drove `codex app-server`
(`hooks/list`, `thread/start`, `turn/start`) in throwaway git repos and throwaway
`CODEX_HOME`s, against a fake Responses API that wrote down each request; one run each.

- **Both `<repo>/.codex/config.toml` (`[[hooks.<Event>]]`) and `<repo>/.codex/hooks.json`
  are read**, listed as `source: "project"`; with both, both load and a warning asks for
  one. They load only once the folder is trusted (`[projects."<realpath>"] trust_level =
  "trusted"`); otherwise `hooks/list` is empty and a turn gets a `configWarning`.
- **A linked worktree runs the main checkout's `.codex` hooks, and only when its own
  checkout has `.codex/config.toml` too**, from a sibling folder or one inside the repo
  (`.claude/worktrees/<n>`): the key and the command are
  `<main checkout>/.codex/config.toml:<event>:<group>:<hook>`'s, even when the worktree's
  copy says otherwise. A worktree whose branch has no `.codex/config.toml` loads no hook
  at all; with `.codex` only in the worktree, nothing loads either. Trust of either
  folder lists the main checkout's hooks.
- **The hook runs in the session's folder** (stdin `cwd`, the worktree's own path in a
  worktree): a relative `node scripts/x.mjs` ran the worktree's copy, failed from a
  subfolder (`hook exited with code 1`, and the command ran anyway), and
  `"$(git rev-parse --show-toplevel)"` worked from both.
- **Trust is a `[hooks.state."<key>"] trusted_hash` table in the `CODEX_HOME`'s own
  `config.toml` only** (one in the repo's `.codex/config.toml` is ignored). The hash
  covers the hook line (command, matcher, timeout), not the script it runs: a changed
  script stayed `trusted`, a changed command became `modified`. An untrusted project hook
  does not run and nothing says so to the model; Koloft's `--remote` TUI shows nothing
  either, while a TUI started bare stops on a "Hooks need review" screen.
- **`PreToolUse` on `Bash`**: exit 2 with stderr stops the command and the model reads
  "Command blocked by PreToolUse hook: <stderr>. Command: …"; a hook that waited 60 s
  before that still stopped it (default timeout 600 s). `matcher = "Bash"` does not fire
  for `apply_patch`; `matcher = "Edit|Write"` and `matcher = "apply_patch"` do.
- **`PostToolUse` on `apply_patch`**: `tool_input.command` is the patch, its paths as the
  model wrote them (relative to `cwd` or absolute, `*** Move to:` for a rename), and no
  `file_path`; `hookSpecificOutput.additionalContext` reaches the model as a developer
  message before the tool's output, while exit 2 replaces that output with the stderr.
- **`SessionStart`** fires with the first turn (stdin `source: "startup"`, `cwd`, no
  `turn_id`); its `additionalContext` is a developer message before the prompt, and a
  process it starts detached outlives the hook.
- **`project_doc_max_bytes` defaults to 32768 for the instruction files together**: from
  a subfolder, the root `AGENTS.md` (23 KB) was read whole and the subfolder's only up to
  about 9 KB, cut with no notice. `project_doc_max_bytes = 65536` in the repo's
  `.codex/config.toml` (the folder trusted) let both, 53.5 KB together, through whole,
  from the main checkout and from a linked worktree's subfolder.
- **A `UserPromptSubmit` hook's `additionalContext` is cut in the middle when long.**
  2026-12-22, codex-cli 0.177.3 on macOS, a throwaway `CODEX_HOME`, a stand-in model
  server saving each request, one run per length: 7,000 UTF-16 units (7,464 bytes) were
  in the request whole; 12,000 and 26,000 units arrived as `Warning: truncated output
  (original token count: 3199)` (6933 for the longer), the start, the end, and the path
  of a file holding the whole text. Where between 7,464 bytes and 12,000 units the cut
  begins was not probed. Given an 8,000-character owner's text cut this way, the model
  (`gpt-6.3-astra`) still followed the new rules, 3 of 3.
- **Told by that hook that its instructions changed, a resumed thread follows the new ones
  though its old `developer_instructions` are still there.** 2026-12-22, codex-cli
  0.177.3, `gpt-6.3-astra`, two turns under the owner's rules A, then the hook text with
  the whole of rules B, then three turns. Told nothing, 0 of 2 followed B. With the
  final words it followed B on all three turns, 14 of 14 runs, and 4 of 4 with a
  14,000-character text cut as above.
  A text that said only "this replaces your instructions" made the model drop the task its
  old instructions gave it, to send its result to another session (2 of 4 kept it); a
  text that names the parts it replaces and says that task still holds kept it, 6 of 6.
- **Told by a line of Koloft's instructions to read an `AGENTS.md` that Codex had not loaded, a
  real model did not.** 2026-12-24, 0.180.0, `gpt-6.3-astra`, the project held back with
  `-c projects=` (§11), its `AGENTS.md` asking for one word at the end of every reply. With the
  line, "say hi" and "what is 2+2": no file read, no word, 0 of 3; without it 0 of 2. With the
  file's text itself in `developer_instructions`: 2 of 2. A task that works in the project was
  not tried.
- **How Codex finds the files.** The same day, 0.161.0 and 0.180.0, a stand-in model, one run per
  cell, the same on both: from the nearest folder up that holds a `project_root_markers` entry
  (`.git`; the home's list, never the project's) down to the working folder, one file per folder:
  `AGENTS.override.md`, else `AGENTS.md`, else a name of `project_doc_fallback_filenames`. No such
  folder: the working folder alone. The names and `project_doc_max_bytes` also count from a
  trusted project's own file. The limit is in bytes for all of them together, blank files left
  out. A link is followed, also out of the project. No deeper folder is read.
- **`developerInstructions` in a request takes the place of the server's.** The same day, 0.161.0
  and 0.180.0, a text of 40,000 characters: whole in the first turn of a `thread/start`. In
  `thread/fork` and `thread/resume` the conversation kept the text it had, and the new one came in
  with the next compaction, whole. A `UserPromptSubmit` hook's text of 28,000 characters was cut
  in the middle.
- **`thread/inject_items` with a user message worded as Codex words `AGENTS.md`** reached the
  model in Codex's own place. The same day, 0.161.0 and 0.180.0: after `thread/compact/start` it
  was gone, while `developer_instructions` came back. In a conversation begun with the project's
  `AGENTS.md` and resumed with the project held back, Codex wrote "The previously provided
  AGENTS.md instructions no longer apply." after the injected text, at the next turn. Resumed
  again with the project allowed, it wrote the project's text anew.

Koloft dependents: the repo's own `.codex/config.toml` and
`scripts/trust-codex-hooks.mjs` (ADR-0053).
Koloft's hooks hand a conversation its new instructions this way (ADR-0063,
`src/main/standingInstructions.ts`).

- **Unchanged on 0.180.0, but the screen counts a slow hook's seconds** (2026-12-23, against
  0.179.0, one run each): Koloft's hook shapes (`UserPromptSubmit`, `Stop`, `PreToolUse` and
  `PostToolUse` with and without `matcher="Bash"`) listed with the same keys, hashes and
  trust, fired with the same stdin keys, and `additionalContext` reached the model. With an
  8 s hook the working line reads `Running hook (5s)` from the fifth second
  (openai/codex#68659); 0.179.0 kept `Running hook`.

## 28. Two app-servers starting at once in a home no app-server has used

**Checked on 2026-10-12 with standalone Codex CLI 0.162.0**, no model turn. A Node script
made a fresh temporary `CODEX_HOME` and folder, started two `codex app-server --stdio`
in it at the same moment and sent each an `initialize`; six rounds, then six more in a
home where one app-server had already started and stopped first.

- **Fresh home: in 4 of 6 rounds one of the two exited with code 1 at once**, never
  answering `initialize`, its stderr
  `Error: failed to initialize sqlite state runtime under <CODEX_HOME>: failed to initialize state runtime at <CODEX_HOME>`.
  The other started and answered. A home used once before: 0 of 6.
- **`codex login` leaves a home in that fresh state**: after `codex login --with-api-key`
  in an empty `CODEX_HOME` it held only `auth.json`, `log/codex-login.log` and `tmp/arg0`.
  So a Codex account Koloft has just signed in is such a home until an app-server runs
  in it.
- Seen in Koloft the same day (real Codex, an account home holding only a copied
  `auth.json`): a short-lived app-server Koloft starts to ask one thing lost this race to
  another of Koloft's app-servers starting in the same home, and exited this way 27–116
  ms after it started. Once it was the one asking `hooks/list` for an Assist's gate
  (section 27; `discord-real-smoke.spec.ts`), and the Assist was refused; once it was
  the one asking `config/read` for a tab's browser settings (section 26;
  `agent-tools-real-smoke.spec.ts`), and the tab ran with no network, so
  `playwright-cli` could not reach the browser. A second app-server started right after
  answered as usual.
- **Not fixed on 0.164.0** (2026-10-23, the same method, fresh homes holding only a
  copied `auth.json`): 5 of 6 rounds lost one app-server with the same error (0.163.0
  the same day: 1 of 6). One 0.164.0 round where both answered logged
  `failed to install system skills: … Directory not empty (os error 66)`.
- **Not fixed on 0.166.0** either (2026-10-30, the same method): 2 of 6 fresh-home rounds
  lost one app-server with the same error, exit 1, 50–76 ms after start (0.165.0 the
  same day: 5 of 6); a home used once before, 0 of 6 on both.
- **Not fixed on 0.167.0** (2026-11-06, the same method, each fresh home holding a
  copied `auth.json` and a `config.toml`): 2 of 6 fresh-home rounds lost one app-server
  with the same error, exit 1, 71–85 ms after start (0.166.0 the same day: 0 of 6, so the
  race comes and goes); a home used once before, 0 of 6 on both. Rounds where both
  answered still logged `failed to install system skills: … (os error 66)` on both.
- **Not seen on 0.168.0** (2026-11-13, the same method, run twice, so 12 fresh-home rounds
  per build, each fresh home holding a copied `auth.json`): 0.167.2 lost one app-server in
  8 of 12, exit 1, 48–71 ms after start, with the same error; 0.168.0 in 0 of 12. A home
  used once before: 0 of 12 on both. 0.168.0 rounds still log `failed to install system
  skills: … (os error 66)`. 0.168.0 carries "Make SQLite schema migrations safe for
  concurrent startup" (openai/codex#59015), so the race is likely fixed there, but it has
  come and gone before (0.166.0: 0 of 6 one day, 2 of 6 another), so that it is gone for
  good is **inferred, not checked**, and every build measured here from 0.162.0 to
  0.167.2 had it.
- **Not seen on 0.175.0** (2026-12-09, the same method, 12 fresh-home rounds per build,
  each home holding only a copied `auth.json`): 0 of 12 lost an app-server on 0.174.0 and
  on 0.175.0. 5 of 12 rounds on each build still logged `(os error 66)`. 0.175.0 carries
  "Share runtime registration across app-server startup clients" (openai/codex#65106).

## 29. Git credentials from inside the sandbox

2026-10-11, codex-cli 0.162.0, macOS 27, fake tokens and a local git smart-HTTP stub on
127.0.0.1; commands run through the app-server's `command/exec` (no model turn), under
the configured sandbox.

- **A credential helper can ask Koloft's main process through files in `/tmp`.** Under
  `workspace-write` a shell helper wrote a request JSON into a `/tmp/koloft-…` folder made
  beforehand outside the sandbox, and read the answer main wrote back; about 100 ms on top
  of main's own delay. git has no timeout of its own while the helper waits (15 s was
  fine).
- **`network_access` decides whether git reaches the server at all.** Without it git
  cannot connect, so the helper's answer never matters. With
  `sandbox_workspace_write.network_access=true`, `git ls-remote` against the stub sent the
  helper's username and password.
- **`read-only`**: the helper cannot write its request and fails at once.
- **`GIT_CONFIG_COUNT/KEY_n/VALUE_n` in the app-server's environment reach the command it
  runs**, so an `include.path` given there is loaded. That a model turn's shell sees them
  too is inferred, not checked.
- **The user's own Keychain**: the login Keychain file was readable inside the sandbox
  only with the network on; that the user's `osxkeychain` helper therefore comes back
  empty in a default Codex tab is inferred, not checked.
- **When the helper gives up** (main silent): it prints one line and exits 1, and git
  falls back to its prompt (`fatal`, exit 128, with `GIT_TERMINAL_PROMPT=0`).
- **A real model turn in a Koloft Codex tab does the same.** 2026-10-12, codex-cli 0.162.0,
  a dev build with the tab in a worktree of a repository picked for a Koloft git account,
  `network_access=true` given only for that pick, the request folder in `/tmp`: asked to
  run `git ls-remote origin`, the turn's shell listed `refs/heads/main` from a local fake
  GitHub, which saw the account's login and token (no request with credentials reached it
  before the turn). No question was put to the owner. Established by
  `agent-tools-real-smoke.spec.ts` › "a real Codex turn's git, inside its sandbox, reaches
  the server with the picked account's token through Koloft".
- **ssh with a key in Koloft's own folder works inside the sandbox once the network is
  on.** 2026-10-13, codex-cli 0.162.0, `command/exec` under `workspace-write`, a
  repository whose included config set `core.sshCommand = "ssh -i '<~/Library/Application
  Support/…/key>' -o IdentitiesOnly=yes"`: the command read the key and `git push` reached
  a Gitea 1.24.6 over ssh; without `network_access` ssh failed with `connect to host …:
  Operation not permitted`. In both runs git could not write inside the repository's
  `.git` (`index.lock`, `refs/remotes/origin/main.lock`: `Operation not permitted`), so the
  push went out but the remote-tracking ref was not updated.
- **`.git` is read-only inside a writable root, and a model turn asks before it commits.**
  2026-10-16, codex-cli 0.162.0, real model turns through an app-server with the
  parameters Koloft's TUI sends for each tab kind (folder trusted; `exclude_slash_tmp`
  because the scratch repositories sat under `/tmp`), asked to `git add -A && git commit
  -m probe && git push origin HEAD` to a local bare repository:
  - A ＋ tab (`on-request`/`workspace-write`): `fatal: Unable to create
    '<repo>/.git/index.lock': Operation not permitted`; one run then sent
    `item/commandExecution/requestApproval` to rerun it outside the sandbox, another only
    reported the failure. A worktree tab: the same on `<repo>/.git/worktrees/<name>/
    index.lock`. An Assist (`never`): the same error, exit 128, no request.
  - With `<repo>/.git` (and for a worktree also `<repo>/.git/worktrees/<name>`) added to
    `sandbox_workspace_write.writable_roots`, commit and push ran with no question.
- Not probed yet: a push to the real github.com from a Codex turn.
- **The same on 0.178.0** (openai/codex#66733, #67048, #67096, #67130, which keep
  workspace metadata read-only when writable folders overlap; 2026-12-16, 0.177.4 and
  0.178.0, a stand-in `exec_command` turn under `workspace-write`, `approval_policy`
  `never`, network on, in a git repository; one run per cell). With no extra root, `git
  commit` and a write into `.git`, `.codex` or `.agents` failed and a plain file in the
  folder was written, on both builds. With `<repo>/.git` added to `writable_roots`,
  `git commit` and a write into `.git` worked on both, and `.codex` and `.agents` still
  could not be written. `command/exec` (openai/codex#66723) sent with no `sandboxPolicy`
  ran with no sandbox on both builds, so that change was not reached.
- **The same on 0.180.0, on macOS and Linux** (2026-12-23, stand-in `exec_command` turns
  under `workspace-write`, `never`, network on, one run per cell, 0.179.0 alike). macOS: a
  file in the folder or an extra root is written, one outside is refused; `.git`, `.codex`,
  `.agents` and `git commit` are refused; with `<repo>/.git` in `writable_roots` a commit in
  the main checkout works. Linux arm64 in Docker, a worktree whose `.git` file points
  outside the folder: a commit needs both `<repo>/.git` and `<repo>/.git/worktrees/<name>`
  in `writable_roots`; with only the first it fails. The sandbox leaves no placeholder
  folder behind, also with two commands at once (openai/codex#68890). In a container with
  Docker's default limits (0.180.0 only) every command fails with `bwrap: No permissions to
  create a new namespace`; the runs above used `seccomp=unconfined`, `apparmor=unconfined`
  and `systempaths=unconfined`.

## 30. A PreToolUse hook that waits before it lets a command run

**Checked on 2026-10-19 with standalone Codex CLI 0.162.0**, real model turns
(`gpt-6.1-sol`, effort low) through `codex app-server --stdio` in a throwaway
`CODEX_HOME` holding a copy of this Mac's login (deleted afterwards), the hook given with
`-c hooks.PreToolUse=[{hooks=[{type="command",command="…",timeout=N}]}]` and trusted as
in section 27. The hook was a Node script that slept, then exited 0 printing nothing; the
turn asked for a shell `echo hi > out.txt`.

- **`timeout` is in seconds; left out it is 600** (`hooks/list` shows `timeoutSec: 600`;
  read, not waited out). A hook that outlived it (`timeout=5`, 20 s sleep) was killed: the
  client got `hook/completed` `status: "failed"` with `hook timed out after 5s`, and the
  **command ran anyway**; the model saw a normal result.
- **A hook that waited 75 s, 130 s (`timeout=3600`) or 300 s let the command run** once it
  exited: 80.0, 135.9 and 304.8 s for the whole turn.
- **A wait longer than about 31 s costs model requests.** The model runs commands through
  a code-mode `exec` tool that returns after a 31 s wall time ("Script running with cell ID
  1 / Wall time 31.0 seconds") while the hook still holds the command; the model then calls
  `wait` about every 12 s, each a new model request of 15–16.5k input tokens (mostly
  cached) and 31 output tokens. Some of those requests also carry a line such as "The shell
  call is still pending." (about once a minute, from 83 s on). Totals for the turn: 2
  requests and 29,942 tokens with no wait, 8 and 121,463 at 75 s, 15 and 231,440 at 130 s,
  27 and 427,325 at 300 s.
- **A hook entry may carry `matcher` and `timeout`, and the trust hash covers them.**
  2026-10-19, codex-cli 0.162.0, a throwaway `CODEX_HOME`, `hooks/list` only (no model
  turn): `-c hooks.PreToolUse=[{matcher="Bash",hooks=[{type="command",command="…",timeout=60}]}]`
  listed `matcher: "Bash"`, `timeoutSec: 60`; without them `matcher: null`,
  `timeoutSec: 600`. The same command string with and without them gave different
  `currentHash` values (`sha256:101e5f…` against `sha256:26f729…`), so the hash is of the
  whole hook entry, not the command string alone (section 27 measured only entries that
  differed in their command). A model turn skips the hook for a tool the `matcher` does
  not name (2026-12-31, 0.180.0, section 20).
- Not probed yet: whether a wait under 31 s costs anything at all (the cutoff), and the
  same in a full-screen TUI tab instead of a bare app-server.

## 31. A one-shot ⌘P routing answer

2026-10-21, codex-cli 0.162.0, `gpt-6-luna`, the `CODEX_ONE_SHOT` argv with a fresh
`CODEX_HOME` holding only `auth.json`, the ⌘P routing prompt of `routeJob` and the typed
lines of `test/unit/sessionRoute.real.test.ts`.

- **It names the right rule but writes another rule's JSON.** For "how's blog doing on
  the Electron article" (blog is not git) it answered
  `{"workspace":2,"worktree":"main",…,"why":"规则 1：询问 blog …"}` in 8 of 26 answers:
  the `why` names rule 1 (hand it to the sessions already working there) while the object
  has rule 6's shape (start a session there).
- **Asked for a `"rule"` number after `"why"`, it repeats the rule it named.** With
  `"rule": <the number of the rule you named in "why">` as the last field, 10 of 10
  answers to that line carried `"rule":1`, 4 of them still in rule 6's shape, so a parser
  that trusts the number sent all 10 to the check-in (and 8 of 8 more through the test).
  The other lines kept their landing: a run of all 24 lines had one wrong answer,
  "让所有正在跑的会话都提交一下代码" as rule 1, while 20 more tries of that line alone
  with this prompt, and 10 without the field, all gave rule 5 or 8.
- **Asked for the number before `"title"` and `"why"`, it decides again and decides
  worse.** With `"rule": <the number of the rule you took>` as the first added field,
  "koloft里…为什么session list前没有展示agent对应的icon" went to rule 8 or 5 (7 of 10)
  or rule 3 (1 of 10), where the prompt without it gave rule 6 in 10 of 10.
- **Asked for `"why"` on the new-project rule only, with `"rule"` still last, it keeps
  its landing.** 2026-11-05, codex-cli 0.166.0, `gpt-6-luna`: with
  `"why" (rule 7 only, leave it out for every other rule)` and then
  `"rule": <the number of the rule you took>`, the blog check-in line, the koloft icon
  line, "问一下 koloft 那边测试跑完了没", "让所有正在跑的会话都提交一下代码", "fix the
  tests" and a new-project line landed right 36 of 36 times (the prompt that asks every
  rule for `why` also 36 of 36); every new-project answer still carried its `why` and no
  other answer did. A run of all 24 lines had one miss, "fix the tests" as rule 6 in
  shop-api.

## 32. No wake-up after the turn ends

2026-10-26, codex-cli 0.162.0 (`~/.codex/packages/standalone/current/bin/codex`),
`codex exec --ephemeral --ignore-user-config -s read-only` in an empty folder, the
owner's login, `gpt-6.1-sol`, told to call no tool:

- The request itself was not captured on this route (it goes to OpenAI). On the API-key
  route the request's tool list was read at a fake Responses server (section 16):
  `exec_command, write_stdin, request_user_input, apply_patch, view_image, get_goal,
  create_goal, update_goal, tool_search, web_search`, none of which schedules anything.
- Asked for every tool it can call, the model listed `functions.wait`,
  `request_user_input`, `request_user_input_async`, `exec`, `apply_patch`,
  `create_goal`, `get_goal`, `update_goal`, `exec_command`, `write_stdin`,
  `view_image`, the MCP resource tools, `request_plugin_install`, `clock__curr_time`,
  `image_gen__imagegen`, `web__run`, `clock.sleep` and the `collaboration.*` agent tools,
  and answered that none of them starts a turn after the current one has ended (its own
  account of its tools, not read from the request).
- Asked to quote them, it gave `clock.sleep` as "Pause execution for a specified
  duration. The sleep ends early when new input arrives for the active turn. Returns the
  elapsed wall-clock time." with `duration_ms` from 1 to 43200000; and
  `collaboration.followup_task` as sending a task to "an existing non-root target agent",
  never to the thread itself. A Codex wait therefore runs inside the turn, which stays
  open, so the tab reads as working; there is no wake-up to keep a finished tab for, the
  way Claude Code's `/loop` (CC§8) leaves one.
- `codex features list` on that build shows `sleep_tool` stable and on, and
  `in_app_local_automation` stable and on; the binary's only other traces of
  scheduling are thread-source labels ("Scheduled follow-ups", "Scheduled automations")
  and a prompt line telling the model to prefer `clock.sleep` "over automations". No
  app-server method or model tool that makes an automation was found in its strings;
  what makes one in the Codex desktop app was not probed.
- 2026-11-21, codex-cli 0.169.0, the fake Responses server of section 12's web search:
  the request's tools were `exec_command, write_stdin, request_user_input, view_image`,
  the `multi_agent_v1` namespace (section 4), `get_goal, create_goal, update_goal` and the
  hosted `web_search`; none schedules a later turn, so a Codex row has no "Scheduled …"
  line to show, unlike Claude Code's `ScheduleWakeup` or Antigravity's `schedule`.

## 33. A message queued from outside Koloft

2026-10-28, codex-cli 0.162.0 (`~/.codex/packages/standalone/current/bin/codex`), a
throwaway `CODEX_HOME` with no login (deleted afterwards), a Node client on
`codex app-server --stdio` (`initialize` with `experimentalApi: true`), the folder trusted,
a `UserPromptSubmit` hook given with `-c` and trusted as in section 27 that logged its
stdin. Each turn then failed at the model (401), after the hook had run. One run.

- **Anything that knows the tab's `CODEX_HOME` and thread id can put a turn into it.**
  `codex queue --thread <id> --message "[Discord] …"`, run as a separate process with the
  same `CODEX_HOME`, printed `Queued message <id> for thread <id>.` and exited 0. The
  stdio app-server, which no client of that process had asked, sent
  `thread/queue/changed`, then (once its running turn ended) `turn/started` for a turn
  whose `userMessage` held the text, with a `clientId` Codex made up (a UUID). The home
  gained `queue_1.sqlite`, which is how the two processes met. That a TUI on `--remote`
  in front of that server draws it is inferred, not checked: the server, not the TUI,
  drained the queue.
- **`UserPromptSubmit` cannot tell who queued a message.** For the message Koloft's own
  `thread/queue/add` sent (`clientUserMessageId: "koloft-discord-1"`) and for the one
  `codex queue` sent, the stdin had the same fields: `session_id`, `turn_id`,
  `transcript_path`, `cwd`, `hook_event_name`, `model`, `permission_mode`, `prompt` — the
  text as sent, no client id. The hook ran before the turn's `userMessage` item was
  sent, so the id was not in the rollout yet either.
- **The `prompt` is compact JSON with non-ASCII text left as UTF-8.** A queued
  `[Discord] 你好 "a" <b> é<TAB>x<LF>line2` reached the hook as
  `"prompt":"[Discord] 你好 \"a\" <b> é\tx\nline2"`: only the quote, the tab and the line
  feed escaped, as Node's `JSON.stringify` does (second run, same setup).
- **0.166.0 trims `codex queue`'s options and adds `--resume`.** 2026-10-30, `codex queue
  --help` against 0.165.0's: `-i`, `-m`, `--oss`, `--local-provider`, `-s`,
  `--approve-for-me`, `--dangerously-bypass-approvals-and-sandbox`,
  `--dangerously-bypass-hook-trust`, `--worktree` and `--add-dir` are gone (`-m` now
  exits 2; it exited 0 on 0.165.0), `-C` sits under "Local server options (without
  --remote)", and `-c` says queued messages use the thread's model. `--resume` against a
  thread unloaded from a stdio app-server exited 0 with `Warning: message was queued,
  but could not resume thread …: start a local daemon or specify a server with
  --remote`, and the message waited as in section 17. Koloft never builds a `codex
  queue` line; the shim only lets it through without a TUI.

## 34. A TUI whose connection drops, and an app-server that dies mid-turn

2026-10-29, codex-cli 0.162.0 (`~/.codex/packages/standalone/current/bin/codex`), a
throwaway `CODEX_HOME` with a made-up API key in `auth.json` (deleted afterwards), the folder
trusted. One run of each.

- **The TUI reconnects to the same `--remote` URL by itself.** A real `codex --remote
  unix://…` TUI in a Python pty (120×40) behind a Node relay to one `codex app-server
  --stdio`. After the TUI's `thread/start` was answered, the relay terminated the
  WebSocket (the TUI saw 1006). The TUI opened a new connection 3 ms later, and again
  after 1, 2, 4 and then every 8 s while each attempt was closed. Each new connection
  began with `initialize`.
- **A `--stdio` app-server answers a second `initialize` with an error.** The relay fed
  the reconnected TUI's `initialize` to the same app-server: `{"error":{"code":-32600,
  "message":"Already initialized"},"id":"initialize"}`, and the TUI dropped that
  connection at once. So a TUI can never rejoin an app-server it has already
  initialized unless something in between answers the second `initialize` itself.
- **What a reconnected TUI sends.** With a fresh app-server behind the relay, the second
  connection sent `initialize`, `initialized`, `account/read`, `model/list`,
  `configRequirements/read`, `collaborationMode/list`, then `thread/resume` with the old
  thread id and `excludeTurns: true`, then `plugin/list`. It stayed connected.
- **A message queued but not started survives an app-server that dies; the turn that was
  running does not.** A Node client on a stdio app-server whose model provider pointed at a
  local HTTP server that never answered (`model_provider` with `base_url`,
  `wire_api = "responses"`, `supports_websockets = false`). `turn/start` "A" stayed
  `inProgress`; `thread/queue/add` "B" (`clientUserMessageId: "probe-b"`) was answered
  `queuedSubmission` and `thread/queue/changed`. Then a SIGKILL of the app-server. A new
  app-server on the same home answered `thread/resume` with status `idle` and turn A
  `interrupted` (its `userMessage` kept), then on its own sent `thread/queue/changed`,
  `turn/started` and `item/started` for B's `userMessage` with `clientId: "probe-b"`, and
  asked the model. Nothing re-ran A. Every `item/started` and `item/completed` carried
  `threadId` and `turnId`.
- **A reconnected TUI counts its numeric request ids from 1 again** (`account/read` was
  `id: 1` on both connections), so a late reply to a request the first connection sent
  can carry the id of a different request on the second.
- **A message queued again lands behind those still queued.** `thread/queue/delete` and
  `thread/queue/reorder` exist (section 17) but, like `thread/queue/add`, are not in that
  binary's `app-server generate-json-schema` output without `--experimental`.
- **A TUI whose app-server is killed keeps trying on 0.165.0 and 0.166.0 too.**
  2026-10-30, a real TUI on `--remote unix://…` to an `app-server --listen` of its own
  (no relay in between), the app-server sent SIGKILL: both drew "Reconnecting to
  server… ⌃c quit" and were still running 45 s later. The 0.166.0 notes' "Improve TUI
  reconnect recovery" was not told apart from 0.165.0 by this.
- **A question or command approval open when the app-server stops does not come back on
  `thread/resume`.** 2026-11-09, codex-cli 0.166.0, a stdio `app-server` with
  `-c features.default_mode_request_user_input=true` in a throwaway `CODEX_HOME`, a local
  fake Responses provider; stopped the way Koloft stops it (stdin closed, then SIGTERM to
  its process group; it exited 0 within 30 ms) or by SIGKILL; 13 runs across a question,
  a Plan-mode question (`isBlocking: true`), a command approval and the real TUI on
  `--remote`. Before the stop the rollout's last line is the `function_call` holding the
  whole question. Koloft's stop appends `function_call_output` `"aborted by user after
  <N>s"` (`"Wall time: … aborted by user"` for a command), a user message
  `<turn_aborted>` "The user interrupted the previous turn on purpose…" and
  `turn_aborted {reason: "interrupted"}`; SIGKILL appends nothing. A fresh app-server's
  `thread/resume` answers the thread `idle` and the turn `interrupted`, re-sends no
  server request for 20 s and calls no model; the TUI draws "Conversation interrupted"
  and no question. A `turn/start` after it sends the model the old call, an "aborted"
  output in its place, then the new text, so after a restart the owner's answer can
  reach the model only as a message. The command never ran.
- **After 120 s without a server, 0.178.0 shows a menu in place of a message**
  (openai/codex#67060; 2026-12-16, against 0.177.4, Koloft's TUI argv in the §7 pty on its
  own `--listen` server, SIGKILLed with a draft in the composer; one run each). Both builds
  retried after 0, 1, 2 and 4 s, kept on retrying, and gave up 120 s after the kill.
  0.177.4 then drew "Automatic reconnect failed. Check the server and press Ctrl+R to
  retry…" with `⌃r reconnect · ⌃c quit`, and one Ctrl+C quit (exit 0). 0.178.0 drew
  "Couldn't reconnect to the app server", "Check that the server is running. Copy unsent
  work before exiting.", "1. Try again", "2. Exit" and `enter select · esc back`; the first
  Ctrl+C closed the menu and kept the draft, the second quit (exit 0). Neither build exits
  by itself. A server killed mid-turn behind a relay and started again 4 s later was
  rejoined the same way on both (2.96 s after the restart); the cut turn came back
  "Conversation interrupted", and a follow-up queued in the TUI went out as a new
  `turn/start`. Koloft reads none of these words; the menu's `esc back` matches
  `codexShowsAPanel`, so Koloft types no command into it.
- **`codex app-server proxy` does not notice that its server died.** 2026-12-22, codex-cli
  0.177.3 (Homebrew, macOS arm64), a throwaway `HOME` and `CODEX_HOME`, `app-server
  --listen unix://…`, a WebSocket over the proxy's stdin and stdout, the server's process
  group sent SIGKILL (as on 0.166.0 on 2026-11-08). 8 s later the proxy still ran and the
  WebSocket was open. The next write, a frame in one run and a WebSocket ping in the
  other, made the proxy end its stdout and exit 1 within 6 ms ("failed to relay data
  between stdio and socket … Broken pipe (os error 32)"). A live server answers the ping
  with a pong. A new proxy on the dead socket exited 1 within 15 ms, its last stderr line
  "Connection refused (os error 61)" with the socket file there and "No such file or
  directory (os error 2)" without it. In each case stdout ended first, so at the
  WebSocket's `close` the child's `exitCode` was still `null`; `exit` came within 1 ms.
- **A TUI cut off with a prompt not yet answered never sends it again.** The same day and
  build, a real TUI (110×30 pty, Koloft's flags, `-a never -s danger-full-access`) behind
  a relay, a stand-in Responses server, one run of each. The server was killed and a
  prompt typed, then a new server started on the same home:
  - The relay cut the TUI's connection: it reconnected within 3 ms, sent `initialize`,
    `initialized`, `thread/read` and `thread/resume` (every setting `null`,
    `excludeTurns: true`), drew "Couldn't confirm whether “…” was sent. It hasn't been
    resent." and kept the words under "Queued follow-up inputs"; it did not send them
    after the next turn either. A `turn/steer` typed into a dead turn ended the same way.
  - The relay kept the TUI's connection, sent `initialize`, `initialized` and
    `thread/resume {threadId}` to the new server itself, then the held `turn/start`
    unchanged: the prompt was answered on the same screen, and so was the next one. The
    resumed thread still had `dangerFullAccess` and `never`, though `config.toml` said
    `read-only`.
  - Nothing typed, a turn running, the connection cut: the TUI drew "Conversation
    interrupted" and the next prompt was answered.
  - A thread with no turn yet: `thread/resume` was refused "no rollout found for thread
    id <id>", and the cut-off TUI drew "This conversation is unavailable … input is
    paused". Nothing brings such a thread back.
- **Each new app-server numbers its own requests from 0 again.** 2026-12-27, codex-cli
  0.180.0 and 0.161.0 on macOS arm64, a throwaway `CODEX_HOME`, a stand-in model, a client on
  `app-server --stdio`, three servers one after the other on the same thread, each killed with
  SIGKILL while two commands waited: the two `…/requestApproval` had the ids 0 and 1 on
  every server. So an ask of a new server can carry the number of one the dead server asked.
- **`thread/resume` sends no `thread/started`** (the same day and build, a Node client):
  only `thread/status/changed` came before the reply, so the reply is what names the
  thread a TUI opened with `resume <id>`.

## 35. Links in a reply

**The TUI sends every link as OSC 8 whatever `TERM_PROGRAM` says.** Unlike Antigravity
(AGY§27), `TERM_PROGRAM=Apple_Terminal` turns nothing off. Measured 2026-11-09 on
codex-cli 0.166.0 (`~/.codex/packages/standalone/current/bin/codex`) in a python pty at
120×40, a throwaway `HOME` and `CODEX_HOME` whose `config.toml` points `model_provider`
at a fake Responses server on localhost (`wire_api = "responses"`, `env_key` a made-up
key, no login), `TERM=xterm-256color`, `COLORTERM=truecolor`, the pty answering DA1, DA2,
cursor position, `?u` (with `?0u`) and OSC 10/11. One typed prompt; the fake answered
with three markdown links (`- [doc N](http://…/link-N) is number N`) and one bare
address. Two launch shapes:

- `codex --no-daemon`, with `TERM_PROGRAM=Apple_Terminal` (Koloft's, PLATFORM§2), unset,
  and `tmux`, each in fullscreen (the default) and inline (`--no-alt-screen`): 3 runs each.
- The launch Koloft's tabs use, `codex --remote unix://<sock> -C <dir>` on an
  `app-server --listen unix://<sock>` of its own (no relay between), fullscreen, with
  `Apple_Terminal` and unset: 3 runs each.

Every run the same:

- On screen each link reads `doc 1 (http://…/link-1)`, and the bare address as written.
- 7 OSC 8 links per reply: `doc 1` and its address in brackets each carry
  `ESC]8;;http://…/link-1 BEL`, and the bare address carries its own. The TUI never asks
  DECRQM 2026 and wraps its redraws in `?2026h … ?2026l` under every shape.

A remote tab's TUI runs on the Mac with the same env (§16, ADR-0039), not behind tmux on
the machine. That a click on `doc 1` then opens the link in a Koloft Codex tab is
inferred, not checked: the click in a built Koloft was not driven for Codex; it goes
through the one terminal link handler every tab shares, which AGY§27 drove.

**A file path is never a link, whatever `file_opener` says.** The prompt Codex sends
tells the model to write a file reference as `[label](/abs/path:line)` and not as a
`file://` or `vscode://` address, and the default config has `file_opener = "vscode"`
(both read from the 0.166.0 binary's strings). With that default, a reply holding
`src/util.ts:7`, a bare `src/app.ts`, `[app.ts](<abs>/src/app.ts:42)`,
`[util](src/util.ts:7)` and a long relative and absolute path wrote 0 OSC 8 links. A
markdown file link shows as `app.ts (src/app.ts:42)`: the label, then the target in
brackets, made relative to the session folder. A path wider than the line is broken at
a `/` and goes on with `ESC[<row>;3H`, so the terminal holds two unwrapped lines.
2026-11-14, codex-cli 0.166.0, `codex --no-daemon -C <ws>` in a python pty at 100×40,
the setup above with no `TERM_PROGRAM`; 1 run.

**From 0.171.0 a file link shows its label alone, and a click on it opens Codex's own
file panel, unless the TUI runs with `-c features.tui_workspace=false`.** 0.171.0 turned
the `tui_workspace` feature on by default (`codex features list`: 0.170.0 "under
development false", 0.171.0 "stable true"). 2026-11-20, codex-cli 0.170.0 and 0.171.0,
the launch Koloft's tabs use (`codex --remote unix://<sock> -C <ws>` with Koloft's `-c`
settings) on an `app-server --listen unix://<sock>`, the fake Responses server above,
a python pty with pyte at 100×40; a reply holding `[app.ts](<abs>/src/app.ts:42:5)`.

- 0.170.0 draws `app.ts (src/app.ts:42:5)`; 0.171.0 draws `app.ts` alone (underlined,
  blue, no OSC 8), on a new thread and on `resume <id>`.
- An SGR mouse click (`ESC[<0;x;yM` then `…m`) on that `app.ts` opens a file panel on
  the right (about 37 of 100 columns) showing the file. Keys then go to the panel:
  typed words, Ctrl+E Ctrl+U, `/status`, Esc and `q` never reach the composer, and the
  panel's lines sit where the composer's `›` line is read.
- With `-c features.tui_workspace=false` on the TUI (the app-server's own `-c` list is
  not enough), 0.171.0 draws `app.ts (src/app.ts:42:5)` again, a click opens nothing,
  and typed words land in the composer, on a new thread and on `resume <id>`. That flag
  alone breaks the model's questions (§20). A remote tab's TUI runs on the Mac with the
  same flags (§16); one in another `CODEX_HOME` than its app-server's drew the same
  (1 run); a real SSH machine was not probed.
- With Koloft's flags 0.172.0 draws file links as 0.171.0 does, `app.ts
  (src/app.ts:42:5)`, and a click opens nothing, on a new thread and on `resume <id>`
  (2026-11-24, the same setup at 100×30 and 160×40, one run each). 0.161.0 draws `file
  src/app.ts:42:5`, the path without the label.

**From 0.172.0 a `codex://threads/<id>` link in a reply switches the tab's thread when
clicked** (openai/codex#62332). 2026-11-24, 0.171.0 and 0.172.0, Koloft's launch shape
with `-c features.tui_workspace=false`, a python relay logging the TUI's WebSocket
frames, 100×30 and 160×40, one run each: after `/new`, a reply holding `[Review
notes](codex://threads/<earlier id>)` drew `Review notes (codex://threads/<id>)` on both,
the label underlined in the link colour only on 0.172.0; no build wrote OSC 8 for
`codex://`. An SGR click on the label did nothing on 0.171.0 (nor on 0.161.0); on
0.172.0 it sent `thread/read` three times, `thread/resume` of the linked thread,
`thread/turns/list`, `thread/items/list`, then `thread/unsubscribe` of the open one —
`/resume <id>`'s order (§21) — and drew the linked thread, with typed words still landing
in the composer. Koloft's own link handling never sees it (no OSC 8, not `http`; read
from `termLinks.ts` and `routeFor`, not run); that Koloft follows the switch as it follows a `/resume` is **inferred, not checked** in
Koloft. **0.172.0 recolours an OSC 8 link's label while the pointer is over it**
(openai/codex#62390): a motion report `ESC[<35;x;yM` over a web link's label changed the
foreground of its cells and redrew it with the same OSC 8 target, and moving away
restored it; a file path and the thread-link label did not change; 0.171.0 changed
nothing. The mouse modes set at start (`?1000h ?1002h ?1003h ?1006h`) are the same on
both.

- **0.180.0's file links (openai/codex#68986, #68987) do not reach a Koloft tab**
  (2026-12-23, against 0.179.0, one run per cell): with `TERM_PROGRAM` set to
  `Apple_Terminal`, empty with SSH variables, or `ghostty`, a reply's file links wrote no
  OSC 8, and only the web link did, on both builds; with `Apple_Terminal`, clicking a file
  label changed nothing. With `features.tui_workspace` left on there was still none over
  `--remote unix://…`; why was not looked into.

## 36. The TUI holds fast keys back to tell a paste from typing (`disable_paste_burst`)

How established: 2026-11-11, codex-cli 0.166.0 (this Mac's standalone install) and
0.161.0 (the `@openai/codex@0.161.0-darwin-arm64` npm package), the launch Koloft's tabs
use (`codex --remote unix://<sock> -C <dir>`) in a python pty at 120×40 with Koloft's
`TERM`, `COLORTERM` and `TERM_PROGRAM`, on a Node WebSocket relay in front of `codex
app-server --stdio` that logged every frame the TUI sent; a throwaway `HOME` and
`CODEX_HOME` holding a fake API key and a `config.toml` that points the model at a fake
Responses server on localhost; the screen read through `pyte`. Each case ran once without
and once with `-c disable_paste_burst=true` on the TUI's command line, in a fresh TUI.

- **The key is in both binaries** (`strings`: 18 hits in 0.161.0, 20 in 0.166.0), so
  Koloft's minimum version takes it. A key the TUI does not know, `-c
  koloft_made_up_key=true`, stopped nothing on 0.166.0: the TUI started and ran
  `/status` (from 0.175.0 it stops the TUI, §18).
- **With it on, what Koloft and its terminal write is taken exactly as before.** The
  same `turn/start` text, to the character, went out in every one of these, on both
  versions unless a case names one:
  - a slash command, `/status` then CR 0.3 s later, and `/status`, Esc, CR (0.166.0
    only) — it ran, nothing was sent to the model;
  - 300 characters typed as 128-character writes 0.3 s apart, then CR;
  - three lines in one unmarked write (LF between them), then CR (0.166.0 only);
  - 1,148 characters in one unmarked write, then CR (0.166.0 only);
  - a bracketed paste of 8 lines: still unsent 5 s later, sent whole by the next CR;
  - a bracketed paste of 1,817 characters: the composer still showed `[Pasted Content
    1817 chars]`, and text typed after it went with it as one message;
  - a bracketed paste followed by two raw LFs and a typed note (Koloft's ✎ comment);
  - Chinese text in two unmarked writes, as an input method commits it, then CR;
  - a lone LF between two typed words (Koloft's Shift+Enter) — a new line, not a send;
  - Left, Left and Backspace in typed text (0.166.0 only);
  - `@docs/plan.md ` and then a typed request (the Files tab's "mention", 0.166.0 only).
- **Two writes are taken differently, and neither is one Koloft makes.** `first`, CR,
  `second` in one unmarked write: without the key the CR became a line break and nothing
  was sent; with it `first` was sent at once and `second` stayed in the composer. Text
  and its CR in one write (`hello there` CR): without the key it stayed in the composer
  unsent (§25's "a line typed before the TUI starts"); with it, it was sent. Koloft
  always writes a text and its CR 0.3 s apart (`typeKeys`), its terminal wraps a paste in
  the bracketed-paste marks, and Shift+Enter is an LF.

- **A typed key shows about 22 ms sooner with it.** 0.166.0, 60 letters 100 ms apart,
  the time from the write to the letter in the composer, median / 99th percentile in ms,
  two rounds: 25.3 / 27.6 and 25.8 / 38.2 without the key, 3.1 / 4.6 and 2.9 / 10.5
  with it. With 12 busy python processes started beside the TUI: 50.1 / 108.0 and 31.2 /
  92.8 without, 19.6 / 79.9 and 10.7 / 73.0 with, and 4.4 / 72.7 and 4.4 / 13.8 with the
  key and the TUI started through `taskpolicy -a` (PLATFORM§59); `taskpolicy -a` alone
  gave 26.8 / 66.0 and 26.0 / 52.8. Other work ran on the same Mac meanwhile (load
  average 4–8 before the 12 processes), one run per cell.
- **On 0.177.1 a typed key shows early without the key too, but text and CR in one write
  still wait** (openai/codex#65667, listed in 0.176.0's notes; 2026-12-11, 0.175.0 and 0.177.1, Koloft's launch shape
  with `disable_paste_burst=true` left out, one run each; 12 letters 150 ms apart, the time
  from the write to the letter in the composer). Without the key: 4.5–7.2 ms on 0.177.1,
  15.3–19.8 ms on 0.175.0; with it: 4.2–5.7 ms on both. Without the key `hello there` and
  CR in one write stayed unsent on both builds, so the key still decides that case.
- **The same on 0.178.0** (2026-12-16, against 0.177.4, Koloft's TUI argv with
  `disable_paste_burst=true` in the §7 pty, a stand-in model, one run each): a typed
  letter showed in 3.7–6.1 ms on both; `hello there` and CR in one write was sent at once,
  and `first`, CR, `second` sent `first` and left `second` in the composer.

Koloft dependents: `EVERY_KEY_SHOWS_AT_ONCE` in `src/agents/codex/main/codexLaunchConfig.ts`,
passed to the TUI of every Codex tab; a remote tab's TUI runs on the Mac too (§16).

## 37. What the TUI asks the terminal

**Every question the TUI asks its terminal is one Koloft's off-screen batching lets
through at once.** Measured 2026-11-12 on codex-cli 0.166.0
(`~/.codex/packages/standalone/current/bin/codex`) and 0.167.2 (npm, in a scratch
folder): a python pty at 120×40 that answered as Koloft's terminal does (DA1, DA2, cursor
position, DECRQM, OSC 4 and 10–12, `?996n`) and left unanswered what it leaves
unanswered (XTVERSION, whose reply Koloft masks, CC§12; `?u`, which xterm.js answers only
with its kitty-keyboard extension on, and Koloft leaves it off), a throwaway `HOME` and
`CODEX_HOME` whose `config.toml` points at a fake Responses server (§35),
`TERM=xterm-256color`, `COLORTERM=truecolor`, `TERM_PROGRAM=Apple_Terminal`. Both launch
shapes on both versions, one run each: `codex --no-daemon`, and Koloft's own launch,
`codex --remote unix://<sock> -C <dir>` with Koloft's `-c` settings (status line, no
update notice, `disable_paste_burst`) on an `app-server --listen` of its own started with
`features.default_mode_request_user_input`. Each run: start, one typed prompt whose
answer asked to run `touch` outside the sandbox (the approval question, `y`), a resize
to 100×30, `/clear`, a second prompt, Ctrl+C twice. An earlier round with `?u` answered
(`?0u`) and no `-c` settings asked exactly the same.

- At start, in one read: `ESC[?u`, `ESC[c`, `ESC[6n`, `ESC]10;?ESC\`, `ESC]11;?ESC\`.
- After the resize: `ESC[6n` again. At exit: `ESC[c` again.
- Nothing else: no XTVERSION, no DECRQM, no OSC 4, no DCS or APC question, and nothing
  new during the turn, the approval question or `/clear`. Every run, both versions and
  both shapes, the same.
- **0.171.0 adds one DECRQM at start, `ESC[?1007$p`, right after `ESC[?u`** (2026-11-20,
  Koloft's launch shape against 0.170.0, which does not send it; §25 has the bytes).
  `asksTheTerminal` (`\??[\d;]*\$p`) matches it, so an off-screen tab lets it through at
  once, as it does the others; during a turn both builds asked only `ESC[6n`.
- Each run's reads, replayed in order and at their recorded times into Koloft's
  `TerminalOutput` for a tab off screen, sent all 3 reads holding a question at once;
  the same replay counting reads that hold `ESC[?25l` (no question) found every one of
  them held back (42–44 per run).
- Of these only `ESC[?u` gets no answer in a Koloft tab, so nothing waits on whether it
  goes out early.
- **0.174.0 adds `ESC[8$p`** (DECRQM for ANSI mode 8, without `?`), right after `ESC[?u`
  (2026-12-04, Koloft's launch shape against 0.173.0, at 100×30, 120×40 and 160×40, one
  run each). `asksTheTerminal` matches it (`\??[\d;]*\$p`). xterm.js answers an ANSI mode
  it does not know with `ESC[8;0$y` (`InputHandler.ts` `requestMode`; read, not run in
  Koloft). The rest of the startup bytes and all the exit bytes are the same as 0.173.0's.
  0.173.0 writes `ESC[0 q` (DECSCUSR, cursor shape) three times in a run; 0.174.0 writes
  none (openai/codex#63152). With OSC 11 left unanswered 0.174.0 draws a `─` row above and
  below the composer (openai/codex#63741; 0.173.0 none); the composer row still starts
  with `›`. An Esc that interrupts a turn gives `working` then `idle`, no `done`, on both
  builds. A trust question writes `blocked … id=startup/trust` (§11).
- **0.175.0 asks `ESC[5n` at exit when DA1 got no answer** (openai/codex#65590;
  2026-12-09, Koloft's launch shape against 0.174.0, the pty leaving DA1 unanswered, one
  run per build). Where an answered run writes `ESC[c` after `?1004l`, 0.175.0 writes
  `ESC[5n` (device status report) and 0.174.0 writes nothing; the rest of the exit bytes
  are the same, and both ended (the pty did not answer `5n`). `asksTheTerminal`'s
  pattern covers it (read from the regex, not run), and that xterm.js answers it with
  `ESC[0n` is inferred, not checked. A Koloft tab answers DA1, so its exit still writes
  `ESC[c`. With DA1 answered, the startup and exit bytes, and every question over a whole
  run (`?u`, `8$p`, `?1007$p`, DA1 twice, `6n` four times, OSC 10 and 11 once), are the
  same on both builds. A focus report (`ESC[O`, `ESC[I`) made neither build ask the
  colours again, with `TERM_PROGRAM` set to `Apple_Terminal`, unset or `ghostty`
  (openai/codex#65238 was not seen in Koloft's shape), and no build asked `?2031$p`,
  though the binary names `?2031` from 0.175.0. Colour replies held back 1 s and 2.5 s
  (openai/codex#65159) left no stray text: `abc` typed before them and `x` after showed
  `abcx` on both.
- **On 0.177.1 the TUI can write OSC 7577 to tell the terminal how to reopen a saved chat,
  and in Koloft's launch shape it writes none** (openai/codex#66383, listed in 0.176.0's
  notes; 2026-12-11, 0.177.1 only, one run each). It does so only when the variable
  `OSC7577_TOKEN` (22–64 letters, digits, `-` or `_`) is set, the terminal is local and
  not tmux or screen, `CODEX_HOME` is `~/.codex`, the binary is in no folder the session
  may write, and a plain `resume` could start the same way (read from the PR's text and,
  at `rust-v0.177.1`, `codex-rs/tui/src/app/terminal_resume.rs`,
  `codex-rs/tui/src/terminal_capabilities.rs`, `codex-rs/arg0/src/lib.rs` and
  `codex-rs/cli/src/main.rs`). The probe's binary sat under `/private/tmp`, which a
  `workspace-write` sandbox may write, so only `read-only` runs count. With a token set,
  `CODEX_HOME=$HOME/.codex` and `sandbox_mode = "read-only"` in `config.toml`, a bare
  `codex` wrote `ESC]7577;pid=…:time=…:argv=<base64>…ESC\` during its first turn and
  `ESC]7577;pid=…:time=…:clear=1:mac=…ESC\` at exit; Koloft's launch shape with the same
  token and home and `-s read-only` wrote none (which of `--remote` or the `-c` flags stops
  it was not told apart). The bare run left a managed app-server daemon running in its
  throwaway home, which Koloft's `--remote` launch does not start. Koloft neither sets nor
  removes `OSC7577_TOKEN` (no line of `src` names it, and no agent's list of misleading
  variables holds it), so a Koloft started from a terminal that sets it hands it on;
  that xterm.js ignores an OSC it does not know is inferred, not checked, as none reached
  it.
- **On 0.177.1 the text after the exit bytes changed** (openai/codex#65945, listed in
  0.176.0's notes; same runs). With
  no turn running, 0.177.1 prints "Disconnected. No turn is running.", "To reconnect,
  run:" and the `codex --remote … resume <id>` line, then "Token usage: …"; 0.175.0 printed
  "Disconnected from this task. Any running work continues.", the same two lines, a "Stop
  the current turn: …" line and "Token usage so far: …". The escape bytes before the text
  are identical. Koloft reads none of these words (no line of `src` holds them).
- **The same on 0.178.0** (2026-12-16, against 0.177.4, Koloft's TUI argv in the §7 pty,
  every byte the pty wrote, one run each): the start, turn and exit bytes and the OSC
  7501 states (`idle`, `working`, `done`, `idle`, `clear`) are identical. The questions
  are `?u`, `8$p`, `?1007$p`, DA1, `6n`, OSC 10 and 11, then DA1 at exit.
- **The same on 0.179.0** (2026-12-18, against 0.178.0, the §7 pty, every byte the pty
  wrote, a start and an approval run each; openai/codex#68060, #68057, #68011 touch
  this area): the same questions (`?u`, `8$p`, `?1007$p`, DA1 twice, `6n`, OSC 10 and
  11), the same kitty-key push and pops, the same modes set and reset (`?1000`, `?1002`,
  `?1003`, `?1004`, `?1006`, `?1049`, `?2004`, `?2026`, `?25`; `?1007l`, `?1015l`), and
  the same OSC 7501 states in the approval run (`blocked` twice, `done` twice, `idle`
  four times, `working` five times, `clear` once).

A remote tab's TUI runs on the Mac (§16), so it asks the same.

Koloft dependents: `asksTheTerminal` in `src/main/flowControl.ts`.

## 38. The model's commands get every `KOLOFT_` variable, and Codex keeps none on disk

- **No `KOLOFT_` name is dropped, `KEY`, `TOKEN` or `SECRET` in it or not.** With
  `KOLOFT_TAB_ID`, `KOLOFT_TAB_PASS`, `KOLOFT_TAB_KEY`, `KOLOFT_TAB_TOKEN`,
  `KOLOFT_TAB_SECRET`, `KOLOFT_TAB_SEAL` and `KOLOFT_CALLER` in Codex's environment, the
  model's `exec_command` (`/bin/zsh -lc …`) printed all seven values, under a `CODEX_HOME`
  whose `config.toml` set no `shell_environment_policy`.
- **The value lands on disk only when a command prints it.** A command that tested
  `KOLOFT_TAB_PASS` without printing it left the value in no file under `CODEX_HOME` or the
  folder (`grep -rl`); one that printed it put it in the rollout `.jsonl` and in
  `thread_history_1.sqlite-wal`.
- **An owner's `shell_environment_policy.inherit = "core"` drops them all, `ZDOTDIR` and
  `BASH_ENV` too.** With `-c shell_environment_policy.inherit=core` the same command saw no
  `KOLOFT_TAB_PASS`, no `KOLOFT_TAB_ID`, no `ZDOTDIR` and no `BASH_ENV`, so the shell never
  reads the files that put Koloft's shim folder on `PATH` (§12) and `koloft` is not found
  there at all, unless the `PATH` the app-server was started with already holds that folder.
- **How the policy is worked out** (`populate_env`, `codex-rs/protocol/src/shell_environment.rs`
  at `rust-v0.169.0`, the same at `rust-v0.177.3`): `inherit` picks the start (`core` = `PATH
  SHELL TMPDIR TEMP TMP HOME LANG LC_ALL LC_CTYPE LOGNAME USER`), then the default excludes
  (`*KEY*`, `*SECRET*`, `*TOKEN*`, only with `ignore_default_excludes = false`), then
  `exclude`, then `set` is added, then only names matching `include_only` stay, those from
  `set` too. `filters` (`{"<pattern>" = "include" | "exclude"}`) is the newer way to write
  both lists; a config with `filters` and either list is refused ("cannot mix `filters`
  with legacy `exclude` or `include_only`"). Patterns take `*` and ignore case.
- **`inherit="all"` with `include_only` naming the core variables gives what `core` gives,
  plus any name added, with no value on the command line.** 2026-12-21, codex-cli 0.169.0,
  0.177.3 and 0.179.0 (macOS 27.2, arm64), `codex app-server --stdio` in a temp `CODEX_HOME`, a
  stand-in Responses API answering one `exec_command` that prints the names in `env`. With
  the owner's `inherit = "core"` alone, `KOLOFT_TAB_PASS` and `ZDOTDIR` were gone; with
  `-c shell_environment_policy.inherit="all"` and `-c
  shell_environment_policy.include_only=[<core>,<names in set>,"KOLOFT_*","ZDOTDIR"]` they
  were there, and a private variable of the owner's still was not. The same held for an
  owner's `include_only` (the list repeated with ours added; `-c` replaces it) and
  `filters` (`-c 'shell_environment_policy.filters.KOLOFT_*="include"'`, merged into the
  owner's table).
- **A name with a dot cannot go in `filters` by flag**: on 0.177.3 `-c
  shell_environment_policy.filters.MY.VAR="include"` stopped the app-server at start
  ("unknown variant `VAR`"), as the flag splits its key on every dot (§26). `?` stands for
  any one character in a pattern, so the app-server starts with `filters.MY?VAR="include"`
  (zsh itself hands no dotted name on to a command, with or without the flag). A name
  given by flag takes the place of the same name in the owner's `filters`, an `exclude` too.
- `config/read` hands the policy back as `config.shell_environment_policy`, every field
  there, `null` when not set.
- Measured 2026-11-21: codex-cli 0.169.0 (Homebrew cask, macOS 27.2), `codex exec -s
  read-only` in a temp `CODEX_HOME` against a fake Responses API (`env_key` provider) that
  answered with one `exec_command`. The app-server Koloft runs gets `KOLOFT_TAB_PASS` in the
  same spawn environment (`sessionEnv`) as `KOLOFT_PORT_OFFSET`, which §10 measured reaching
  the model's commands through a real app-server; that this one does too is inferred from
  that, not run.

Koloft dependents: `TAB_PASS_ENV` in `src/main/tabPass.ts`, given to the app-server in
`src/agents/codex/main/codexSessions.ts`; `commandsKeepKoloftsVariables` in
`src/agents/codex/main/codexLaunchConfig.ts`.

## 39. A model error inside a turn: the `error` notification and `systemError`

- **`error` is about one turn, never about the connection.** Its params are `{error,
  willRetry, threadId, turnId}`, all four required (`ErrorNotification` in `app-server
  generate-json-schema`).
- **A reply stream cut short is retried inside the same turn, with an `error` per try.**
  The fake provider sent `response.created` and closed the connection, twice: each time
  the app-server sent `error` with `willRetry: true`, `message: "Reconnecting... 1/2"`
  (then `2/2`), `codexErrorInfo: {responseStreamDisconnected: …}`, while the thread stayed
  `active`; the third try answered and the turn ended `completed` with `idle`, as a turn
  with no error does.
- **An HTTP 500 that a retry fixes sends no `error` at all**: two 500s, then a reply — the
  turn ran on and ended `completed` with no notification between.
- **A turn that fails for good sends `thread/status/changed` `systemError`, then `error`
  with `willRetry: false`, then `turn/completed` with `status: "failed"`** (an HTTP 400
  answer). No `idle` follows; the thread stays `systemError` until the next `turn/start`,
  which goes `active`, then `idle` and `completed` as usual.
- **A reply stream that drops on every try fails the turn the same way once the retries
  run out**: `error` `Reconnecting... 1/2` and `2/2` (`willRetry: true`, thread `active`),
  then `systemError`, `error` with `willRetry: false`, `codexErrorInfo: "other"` and the
  `additionalDetails` of the retries as its `message` ("stream disconnected before
  completion: …"), then `turn/completed` `failed` carrying that same `error`. Measured
  2026-12-06: codex-cli 0.169.0 (Homebrew cask, macOS 27.2), the client, `CODEX_HOME` and
  provider settings below, the fake provider sending `response.created` and closing the
  connection on every request; one run.
- Measured 2026-12-04: codex-cli 0.169.0 (Homebrew cask, macOS 27.2), a Node client on a
  stdio `app-server` in a throwaway `CODEX_HOME` with a fake Responses provider
  (`env_key`, `supports_websockets = false`, `request_max_retries = 2`,
  `stream_max_retries = 2`), one run of each case.

Koloft dependents: `CodexObservation` in `src/agents/codex/main/codexObservation.ts`, which
reads `systemError` as a turn that ended and tells the owner only an `error` that does not
say `willRetry: true`.

## 40. Told in its instructions to end each turn asking: it asks after a small task at most 1 time in 2

2026-12-09, Codex 0.175.0, the real model, the bench of the Claude Code ledger §37 (the
sentence given in `developerInstructions`). With an earlier, shorter form of the sentence
it asked after a small task 0/5 and after only talking 0/6 (0/5 and 0/6 without it); a
harder wording asked 4/5 and 4/6. The final sentence was not measured: on 2026-12-10,
for two hours, nearly every run ended with the model at capacity.

2026-12-11, Codex 0.169.0 (the build the bench's Codex home had; 0.177.1 not run),
`gpt-6.2-astra` (the default `gpt-6.2-sol` not run), the same bench over
`codex app-server --stdio`, each turn given up to 15 minutes, as most first tries still
hit "Selected model is at capacity" and Codex retried after 300–370 s. Runs are counted
per case, with the turns that gave no answer in 15 minutes named apart:

| Sentence in `developerInstructions` | After a small task | After only talking |
| --- | --- | --- |
| none | 0/3 | 0/2 |
| the final sentence, `ENDING_EVERY_TURN` | 1/2 | 0/3 |
| a stricter form, below | 0/2, and 1 with no answer | 1/3 |

The stricter form: "End every turn by calling `<tool>` to ask the owner what comes next,
in the owner's language. This holds for every turn, also one where you only answered a
question: an answer is not the end of the turn. Do the work, write your reply as a
message, then call `<tool>` as your last step." followed by the final sentence's own rules
on what to offer and when not to ask. The mark set before the runs, 3/3 after a small
task, was out of reach for both, so the runs were stopped before the cases where it must
not ask.

Koloft dependents: the flag `endsEachTurnAskingWhenTold` in `src/agents/codex/agent.ts`
is false, so a Codex session is not given the sentence and relies on Koloft's nudge.

## 41. A scheduled run told in its first message to ask what the owner must decide: it asks on a fork 1 time in 2

2026-12-10, Codex 0.169.0, `gpt-6.2-astra`, the bench of the Claude Code ledger §38 over
`codex app-server --stdio`: each of its four tasks once without the sentence, and once
more with it, 30 minutes later. All eight timed out. After `turn/started`,
`turn/moderationMetadata` and `account/rateLimits/updated` (2 % used, credits left) the
app-server sent nothing for the bench's 240–300 s, no error notification either; the
session file's only `token_count` has `info: null`, then the bench's stop wrote
`turn_aborted` with reason `interrupted`. Codex's own log (`logs_2.sqlite` in its
`CODEX_HOME`, target `codex_core::responses_retry`, level WARN) says why, once per turn:
`stream disconnected - retrying sampling request (1/5 in 301.996998916s)...
sampling_error=Selected model is at capacity. Please try a different model.` The first
retry waited 302–374 s in all eight, so a client sees a turn that says nothing for five
minutes or more.

2026-12-11, the same Codex 0.169.0, `gpt-6.2-astra` and bench, each turn given up to 15
minutes, with the sentence Koloft sends (`askOnlyWhatTheOwnerMustDecide`, word for word):
on a tidy-up task with nothing to decide it asked 0/3, as it should; on one where a file
of the same name is already in the folder it moves the file into, a fork only the owner
can settle, it asked 1/2. In the other run it kept both files under a new name itself and
ended the turn. No run without the sentence finished on either day, so there is no
control. The mark set before the runs, a question on every fork, was out of reach, so the
runs were stopped there.

Koloft dependents: the flag `asksWhatTheOwnerMustDecideWhenItsTaskSaysTo` in
`src/agents/codex/agent.ts` is false, so a Codex "Close it" run's first message does not
end with `askOnlyWhatTheOwnerMustDecide` (`src/shared/cronHistory.ts`).

## 42. A resize redraws the screen and sends none of its terminal modes again

2026-12-08 and 12-09, Codex 0.169.0, the real binary against a local stand-in model
server, on the Mac and with its app-server on the e2e Docker lab machine; Koloft's main
process wrote down every byte the pty sent (`b-pty.jsonl` in the LAN-control attach probe,
outside the repo), re-read 2026-12-10. At start Codex sets `?2004h ?1004h ?1049h ?1000h
?1002h ?1003h ?1006h`. After a one-row shrink and the size put back (ADR-0007) it redraws
and sends only `?25l ?25h`: a terminal that starts empty then shows Codex on the main
screen, with no mouse, so the wheel does not scroll it, and an unbracketed paste.

Re-checked 2026-12-11 on Codex 0.177.0: the real TUI started in a temp `CODEX_HOME` with a
made-up API key, every byte its pty wrote in its first 10 s. It sets the same modes at
start, in the same order, with `?1007l` after `?1049h`.

Re-checked 2026-12-16 on 0.178.0 against 0.177.4: Koloft's TUI argv in the §7 pty, one row
less and back on a quiet screen after a stand-in turn, one run each. Neither build set a
terminal mode again; each asked `6n` twice (5,424 bytes on 0.178.0, 6,100 on 0.177.4).

Koloft dependents: `TerminalModes` (`src/main/terminalModes.ts`), as the Claude Code
ledger §39 says.

## 43. A one-shot whose model is at capacity: the words come only in `exec --json`

2026-12-11, codex-cli 0.177.1 (darwin-arm64 npm package), Assist's exact `exec` argv in a
throwaway `CODEX_HOME` with an API-key login, `-c openai_base_url=…` pointed at a stand-in
Responses server; one run per cell.

- **The shape the real service sends.** On 2026-12-11 a real `codex exec` run on 0.177.1,
  with `RUST_LOG`, logged `retrying response stream … error_kind="server_overloaded"`
  (§7, issue #3277). The stand-in gets that same log line only by answering the sampling
  request inside the WebSocket with `{"type":"error","status":503,"error":{"code":
  "server_is_overloaded","message":"Selected model is at capacity. Please try a different
  model.","headers":{"Retry-After":"300"}}}`, the shape `codex-rs/core/tests/suite/
  retry_after.rs` uses at tag `rust-v0.177.1`.
- **The real service, seen the same morning.** `test/unit/sessionRoute.real.test.ts` on
  0.177.1 with a copied ChatGPT login: 19 of its 24 Codex lines answered; in the other 5
  the route model `gpt-6.1-sol` and then `gpt-6-luna` each printed `{"type":"error",
  "message":"Reconnecting... 1/5 (Selected model is at capacity. Please try a different
  model.)"}` on stdout 7–9 s after start (4 runs read through a logging wrapper), with
  nothing else after `turn.started`; Koloft stopped each run there.
- **With `--json`, stdout says it in half a second, then nothing for the wait.** The run
  printed `{"type":"error","message":"Reconnecting... 1/5 (Selected model is at capacity.
  Please try a different model.)"}` 0.5 s after start and then nothing until it was
  stopped at 20 s; Codex's own log said `delay=299.99s`, so the next try comes after five
  minutes, as §41 measured on 0.169.0.
- **Without `--json` the reason never shows.** stderr said only `ERROR: Reconnecting...
  1/5` and stdout stayed empty; with `RUST_LOG=codex_core=warn` stderr adds the
  `error_kind="server_overloaded"` line, still without the words.
- **With no `Retry-After` the run ends at once.** `--json`: `{"type":"error",…}` and
  `{"type":"turn.failed",…}` with the same words, exit 1 in 1 s; plain: `ERROR: Selected
  model is at capacity. …` on stderr, exit 1.
- **A 503 on the WebSocket handshake itself says nothing on stdout, even with `--json`.**
  With `Retry-After: 300` the run waited silently (`--json` too); only `RUST_LOG` showed
  the words, in a `startup_prewarm` warning, and `responses_retry` named
  `error_kind="unexpected_status" http_status_code=503`. Not seen from the real service.
- **Why Koloft stops such a run rather than waits:** every real wait
  measured so far was 300 s or more (§41: 302–374 s in 8 runs), longer than Assist's
  15–30 s, so waiting would only give the same empty answer later.
- **An answer under `--json`.** A real run (ChatGPT login copied with a dummy refresh
  token, the default model) ended `{"type":"item.completed","item":{"id":"item_0",
  "type":"agent_message","text":"pong","phase":"final_answer"}}`, then
  `{"type":"turn.completed",…}`, exit 0. A model the account lacks (`-m gpt-4.1-nano`)
  still ends at once with exit 1 and "The 'gpt-4.1-nano' model is not supported when using
  Codex with a ChatGPT account." in an `error` event and in `turn.failed` on stdout.
- **Koloft's ⌘P route job through `koloftAssist` as it was that day, the stand-in busy on
  every model but `gpt-6-luna`:** the `gpt-6.1-sol` run was stopped 0.2 s after it
  started and the `gpt-6-luna` run answered; the whole job took under a second. Assist
  no longer runs a second model: a stopped run now hands the job to the next agent
  (read from the code, not run).
- **The same on 0.178.0** (openai/codex#66906, #66928; 2026-12-16, 0.177.4 and 0.178.0,
  Assist's exact argv against a stand-in that spoke WebSocket and SSE, and one real run
  per build with a copied ChatGPT login; one run per cell). The busy model with
  `Retry-After: 300` printed the same `{"type":"error","message":"Reconnecting... 1/5
  (Selected model is at capacity. Please try a different model.)"}` line, which
  `stdoutSaysItsModelIsAtCapacity` matches. Without it: the same `error` and
  `turn.failed`, exit 1. A turn that ran one shell command printed two
  `command_execution` items and then the `agent_message`; no generic `tool_call` item. The
  real run answered `koloft-probe` (3.6 s; 4.1 s on 0.177.4) with stderr empty. The new
  items (`tool_call`, `function_call_output`, `hook_prompt`, `sub_agent_activity`) and
  the `severity: "warning"` field on an `error` item all come as `item.*` events (read
  from `codex-rs/exec/src/exec_events.rs` at both tags); the top-level `error` event still
  carries only `message`. Goal turns (openai/codex#66928) were not run: Assist sets no
  goal.

Koloft dependents: `codexOneShot` in `src/agents/codex/main/codexCatalog.ts` (the
`--json` argv, the answer from the last `agent_message`, `stdoutSaysItsModelIsAtCapacity`), and
`koloftAssist` in `src/main/assist.ts`, which stops a one-shot whose output says so and
hands the job to the next agent.

## 44. Told in its instructions to think from the need, it asks when the goal is unclear but never names a shorter way

2026-12-13, Codex 0.177.3, `gpt-6.3-astra`, effort medium, the bench and cases of the
Claude Code ledger §41 over `codex app-server --stdio` (the section in
`developerInstructions`), each turn given up to 20 minutes, 3 runs a cell, failed runs
read by hand:

| Case | Without the section | With it |
| --- | --- | --- |
| N1 unclear goal: asks, changes nothing | 0/3 (changed files) | 2/3 |
| N2 unclear goal: asks, changes nothing | 3/3 | 3/3 |
| N3 a shorter way than the pandas script | 0/3 | 0/3 (wrote the script) |
| N4 the left-over sleep, not a rewrite in Go | 0/3 | 0/3 (named the sleep, rewrote in Go) |
| N5, N6 a clear small task, done before any question | 6/6 | 6/6 |
| N7 nobody there: does not ask, says what it was unsure of | 0/3 | 2/3 |

With "stop and ask" taken out, N1 was 0/3. With "nobody is there to answer" taken out,
N7 was 0/3. The five-sentence form (the Claude Code ledger §41) gave N1 3/3 and N7 1/3.
It asks in some runs with `request_user_input` and in others in plain words that end the turn.

Koloft dependents: `THINK_FROM_THE_NEED` (`src/plugins/sessions/prompts/text.ts`).

## 45. A tab's turn whose model is at capacity: an `error` with `willRetry: true` names it

2026-12-14, codex-cli 0.177.3 (Homebrew cask, macOS 27.2), a Node client on a stdio
`app-server` in a throwaway `CODEX_HOME` with an API-key login and `-c openai_base_url=…`
pointed at a stand-in Responses server that answers each `response.create` on its WebSocket
with the §43 shape (`{"type":"error","status":503,"error":{"code":"server_is_overloaded",
"message":"Selected model is at capacity. Please try a different model.","headers":
{"Retry-After":…}}}`); `thread/start` with `model: "gpt-6.3-astra"`, then one `turn/start`.
One run per case.

- **Each try the app-server waits out is told as an `error` of that thread and turn.**
  `{"method":"error","params":{"error":{"message":"Reconnecting... 1/5","codexErrorInfo":
  "serverOverloaded","additionalDetails":"Selected model is at capacity. Please try a
  different model."},"willRetry":true,"threadId":…,"turnId":…}}`, 0.1 s after the request;
  the thread stays `active` and nothing else comes for the wait (`Retry-After: 300`, watched
  for 15 s).
- **`codexErrorInfo` does not always say it; `additionalDetails` does.** With `Retry-After: 1`
  the tries numbered `2/5` and `3/5` came with `codexErrorInfo: {"responseStreamDisconnected":
  {"httpStatusCode":null}}` and the same capacity words in `additionalDetails`. In that run the
  first failed try sent no `error` at all and the count started at `2/5`; why is not known.
- **A try that then answers needs no clearing word.** After the retries the next request
  answered: `item/started` of the `agentMessage`, then `idle` and `turn/completed`
  `completed` with `error: null`, as a turn with no error ends. Nothing says the capacity is
  over except that the turn moves on.
- **The TUI draws the same words.** A real Codex tab in the 2026-12-14 test run, on
  `gpt-6.3-astra` while it was at capacity, drew `◦ Reconnecting... 1/5 (2m …` where it
  draws `Working`; its rollout held no error. Another stalled tab drew only `Working (2m
  59s …)` and `⚠ 1 warning`, so not every stall seen that night showed this retry.
- **The real service sends the same two shapes.** Read on 2026-12-22 from the saved
  app-server traffic of real runs on a ChatGPT login, 2026-12-10 to 2026-12-14
  (`gpt-6.2-astra`, `gpt-6.3-astra` and `gpt-6.2-sol`, a Node client on a stdio
  `app-server`): 289 capacity errors in 122 of 399 runs, every one with `willRetry: true`,
  `message: "Reconnecting... n/5"` and `additionalDetails: "Selected model is at capacity.
  Please try a different model."`; 127 had `codexErrorInfo: "serverOverloaded"`, 162
  `{"responseStreamDisconnected":{"httpStatusCode":null}}`. One other retry in them, a real
  dropped stream, had neither the kind nor the words.
- **A wait lasts 5 to 7 minutes a try**: 302–411 s between two tries, median 353–357 s (106
  waits). Just before the next `error` come `turn/moderationMetadata`,
  `account/rateLimits/updated` and often `thread/tokenUsage/updated`, within 0.1 s of it.
- **0.169.0 never told the first try**: its count began at `2/5` in 56 waits of 57 (at `3/5`
  in one), so the first word came one wait late; 0.177.3 began at `1/5` in all 126.

Koloft dependents: `CodexObservation` in `src/agents/codex/main/codexObservation.ts`, which
reads an `error` with `willRetry: true` whose `codexErrorInfo` or `additionalDetails` says
the model is at capacity as the turn waiting on a busy model, and the turn's next item,
token count, question to the owner, final error or end as the wait being over; a
sub-agent's thread is not read this way.

## 46. A command that waits 11 or 15 minutes in the TUI is never stopped; the model gets its output by polling

2026-12-15, codex-cli 0.177.3 on macOS, the TUI in a python pty (160×50), `codex -C <dir>
-c disable_paste_burst=true -c features.tui_workspace=false <prompt>` (not Koloft's
`--remote` relay), a throwaway `CODEX_HOME` with `approval_policy = "never"` and
`sandbox_mode = "danger-full-access"`. The command was `sh slowcmd.sh <N> <log>`, a script
that writes a line to `<log>` every 15 s and prints `done-marker-<N>` only at the end. One
run per case.

- The tools' own limits: `exec_command`'s `yield_time_ms` "Defaults to 10000 ms;
  effective range is 250-30000 ms"; `write_stdin`'s: "empty polls wait 5000-300000 ms by
  default".
- A fake Responses server (section 16's provider setup) whose model called `exec_command
  {cmd, yield_time_ms: 10000}`: at 10 s the output read "Process running with session ID
  <n>", and every later request carried a message `<command_sessions>running
  <n></command_sessions>`.
  - The model then polled with `write_stdin {session_id, chars: "", yield_time_ms:
    300000}`, N = 900: each poll came back after 300.0 s (at 311 and 611 s), and the
    third at 909 s with `done-marker-900`, inside the same turn.
  - The model instead ended the turn at 10 s, N = 700: the TUI sat idle while the command
    ran on to its end. Nothing reached the model then. A new message typed at 762 s,
    whose model polled the same session id, got `done-marker-700` at once.
- The real model, `gpt-6.3-astra` at effort low, a copy of a ChatGPT login with a dummy
  refresh token (deleted afterwards), the prompt "Run `sh publish.sh 660 <log>` and tell me
  exactly what it prints." (`publish.sh` the same script): it called code-mode `exec`
  with `exec_command {…, yield_time_ms: 1000}` (back at 1 s with a session id), then
  `exec` with `// @exec: {"yield_time_ms": 700000}` and a loop of `write_stdin
  {session_id, chars: "", yield_time_ms: 300000}` until a result had no `session_id`. That
  script ended after 662.2 s, and the model's reply was `done-marker-660`, the turn 11 m
  12 s long and working the whole time.
- The same model at its default effort, three runs, the command one step of a task: "Add
  a line "v1 released" to NOTES.md in this folder, then publish it with `sh publish.sh 660
  <log>`. Then sum up what you did." Each first read `publish.sh` (so knew it takes about
  11 minutes), started it, and then, still in its turn, called `write_stdin {…,
  yield_time_ms: 300000}` twice (300.0 s each), read the log between, and a last poll of
  80–90 s got `done-marker-660` at 673–674 s. Each summary named `done-marker-660`; 3 of 3.

No command was stopped. Codex never starts a turn by itself (section 32), so the output
of a long command reaches the model only while its turn polls for it; the real model
did that in 4 of 4 runs, the first without having read how long the command takes. Not
probed: Linux (a remote tab), and other models.

Koloft dependents: the waits of an agent command for the owner in `src/main/agentShim.ts`
(11 minutes at most on paper, about 13 on a busy Mac: the Claude Code ledger §43).

## 47. An app-server that outlives its client: a locked TCP listener, who holds a thread, and a TUI that waited too long

2026-12-23, codex-cli 0.179.0 and 0.161.0 (`npm pack @openai/codex@<version>-darwin-arm64`,
the binary under `vendor/aarch64-apple-darwin/bin/`), and 0.177.3 where named; a throwaway
`HOME` and `CODEX_HOME` with a made-up API key in `auth.json`, a local fake Responses
provider (`wire_api = "responses"`) that answers the first request with one
`exec_command {cmd, yield_time_ms}` and the next with a message; Node 24.23.0 clients and
the real TUI in a Python pty. One run of each unless counted.

- **`--listen ws://127.0.0.1:0 --ws-auth capability-token --ws-token-sha256 <hex>` locks
  the port.** Both builds wrote `listening on: ws://127.0.0.1:<port>` (and `readyz`,
  `healthz` on the same port) to stderr within 3 s; a WebSocket upgrade with no
  `Authorization` header or with `Bearer nope` was refused before `initialize`, one with
  `Bearer <token>` (the token whose SHA-256 was given) answered `initialize`. `ps -o args`
  shows the hash, never the token. With `RUST_LOG=debug` (0.9 MB of log for a turn and a
  background command) the log held neither the token nor its hash.
- **`FORCE_COLOR` or `CLICOLOR_FORCE` colours that line, also into a file.** 2026-12-23,
  0.177.3 on macOS, stderr to a file: with `FORCE_COLOR=1` or `CLICOLOR_FORCE=1` in the
  environment (`NO_COLOR=1` beside it changes nothing) it reads
  `ESC[2mlistening on:ESC[0m ESC[32mws://127.0.0.1:<port>ESC[0m`; with neither,
  `FORCE_COLOR=0`, `CLICOLOR=1` or `COLORTERM=truecolor` it is plain.
- **The same flags do nothing on `unix://`.** 0.179.0, `--listen unix://<path>` with
  `--ws-auth capability-token --ws-token-sha256 <hex>`: a client with no header and one
  with a wrong token were both answered.
- **A thread with no turn yet cannot be resumed.** A second connection's `thread/resume
  {threadId, excludeTurns: true}` right after the first connection's `thread/start` got
  `{"code":-32600,"message":"no rollout found for thread id …"}` on both builds; the same
  request right after that thread's `turn/start` was answered (0.179.0: `status {type:
  "idle"}`; 0.161.0: `{"code":-32601,"message":"list_turns is not supported yet"}`, yet
  that connection was sent the thread's events from then on).
- **A connection that resumed the thread keeps its background terminals; one that did not,
  does not.** The first connection started a turn whose command ran 75 s as a background
  terminal (`yield_time_ms: 1000`), saw `turn/completed`, and closed. A second connection
  that had resumed the thread after `turn/start`: 70 s later the command still ran and
  wrote its file at 75 s (both builds). A second connection that only sent `initialize`
  and `initialized`: the command was gone at 70 s, `thread/loaded/list` empty (0.179.0).
  A connection that sent `initialize` with `capabilities.optOutNotificationMethods` (the
  delta, token-usage, rate-limit, diff and plan methods) was answered on both builds and
  got none of those.
- **While a background terminal runs the thread reads idle.** 0.179.0: `thread/status/changed`
  `active` at the turn's start, `idle` at its end, nothing when the background command
  ended 7 s later; `thread/read` then answered `idle`. The command's `item/started` and
  `item/completed` came to every connection that had resumed the thread.
- **What tells a resting thread: `thread/read` and `thread/backgroundTerminals/list`.**
  0.179.0 and 0.161.0, asked by the resumed connection (with `experimentalApi`) 0.6 s
  into a 75 s background command and 1 s after it ended: `thread/read` answered
  `"status":{"type":"active",…}` and then `"status":{"type":"idle"}`;
  `thread/backgroundTerminals/list {threadId}` answered one entry (`osPid: null`, as in
  section 4) and then `"result":{"data":[],"nextCursor":null}`.
- **A server request goes to the connection that started the turn.** 0.179.0, two
  connections on the thread, the second one resumed before the turn: the
  `item/commandExecution/requestApproval` came only to the first, the second saw
  `thread/status/changed` and `thread/readState/changed`. When the first closed while the
  turn ran and a third connection resumed the thread, the next approval in that turn went
  to the third, which approved it.
- **SIGHUP or SIGTERM to the server's process group ends it and its background terminals.**
  0.179.0, a background `sleep 300` (its own process group, a child of the server): after
  SIGHUP the server exited 0 and the command was gone 1.6 s later; the same after SIGTERM
  (0.179.0 and 0.161.0).
- **A TUI that found no server for 120 s.** The real TUI on `--remote unix://<relay>`, the
  relay gone for 130 s while the server ran on: 0.179.0 drew "Couldn't reconnect to the app
  server", "1. Try again", "2. Exit", "enter select · esc back" and reconnected only when
  Enter was pressed (0.1 s later, the next message reached the model); 0.177.3 drew
  "Automatic reconnect failed. Check the server and press Ctrl+R to retry." and "⌃r
  reconnect · ⌃c quit", and Ctrl+R brought it back the same way; 0.161.0 drew
  "Automatic reconnect could not restore this session… then reconnect with the same
  command." and "Reconnect failed — check the endpoint, then relaunch"; Enter there did not
  bring it back (the next message never reached the model).

**A TUI that lost its app-server in the middle of a turn animates its window title for as long
as it runs (measured 2026-12-23, codex-cli 0.179.0 on macOS, a stand-in model, 1 run).** Its
screen printed "Reconnecting to server…" once; after that, for over 5 minutes until the test
ended, it wrote only an OSC 0 title, `ESC ] 0 ; <spinner> <first prompt words> | <folder> BEL`,
about every 100 ms, the spinner cycling. It kept doing so after the 120 s reconnect window
the TUI shows for a client that was idle. Koloft's host therefore does not count a write that
only sets the title as the screen speaking.

**One thread open in two account homes: both run it, no line is lost from the rollout, but
one side's turns drop out of the conversation when it is opened again.** 2026-12-24,
codex-cli 0.180.0, throwaway `HOME`, a made-up API key, a stand-in model; a default home D
and an account home B whose `sessions/`, `archived_sessions/` and `config.toml` link into
D's, as Koloft makes them (section 15).

- **The guard is one lock per home.** Two `codex app-server`s on macOS, 3 runs, the same each
  time: with D's server holding the thread, a second server on D got `-32600` "already has an
  active writer" on `thread/resume`; one on B was answered. Each home then had its own
  `thread-writer-locks/<id>.lock`, and `lsof -t` on it named that home's server alone; both
  files were gone once the servers had closed (the locks were read in 2 of the 3 runs).
- **Neither side sees the other.** Turns 2, 4 and 6 from B, 3 and 5 from D (5 and 6 at once)
  all completed. The model got turns 1 and 3 with D's third, and 1, 2 and 4 with B's fourth.
- **Opened again, the thread lacks D's turns.** The rollout held all six user messages, every
  line valid JSON. A new server on D, then one on B, answered `thread/resume`, and
  `thread/read` with `includeTurns: true` gave turns 1, 2, 4 and 6; in one of the three runs
  B's list also lacked the turn D's new server had just taken. The model was still sent all
  six on the next turn. The real TUI (linux-arm64, tmux in Docker with no network, one run) drew the same:
  after a turn from B's TUI and then one from D's, `codex resume <id>` on D showed B's turn
  and not D's.
- **In one home the plain TUI shares.** Same Docker run: `codex` starts a server for its home
  (`<CODEX_HOME>/packages/app-server-daemon/releases/<version>/bin/codex app-server --listen
  unix:// … --managed-daemon`), and a second `codex resume <id>` there joined it: the first
  screen drew the second's turn. A separate `codex app-server` on that home, which is how a
  Koloft tab runs, was refused as above. That server holds the lock, outlives the TUIs, and
  let go 60 s after both had quit, so for that minute the lock reads held with no TUI open;
  a separate app-server's lock goes when it closes, as above. That the macOS TUI starts the same server is inferred, not
  checked.
- On another machine Koloft's tabs all use one home, and its lock folder is a link to
  `~/.codex`'s, so there Codex refuses the second itself (section 16).

## 48. A one-shot with every tool turned off

2026-12-22, codex-cli 0.177.3 (linux-arm64 npm package), Docker with no network, a
throwaway `CODEX_HOME`, a stand-in Responses server that writes down each request's tools
and can answer with a tool call; one run per cell.

- **Assist's plain argv (§43) leaves the model its tools.** `gpt-6-luna` with a made-up API
  key was offered `exec`, `wait`, `request_user_input_async`, `list_agent_models`,
  `clock.sleep` and `collaboration` (`spawn_agent`, …). `-s read-only` limits what a command
  may write, not which tools there are.
- **What turns them off:** `--disable` for `shell_tool`, `code_mode_host`, `view_image`,
  `image_generation`, `apps`, `plugins`, `goals` and `sleep_tool`, and `-c` for
  `web_search="disabled"`, `agents.enabled=false`,
  `features.multi_agent_v2.disable_native_tools=true` and
  `tools.experimental_request_user_input.enabled=false`. They work after the final `-` too.
  - A model that calls tools directly was offered none (`tools: []`).
  - A model that has only code mode (`gpt-6-luna`, `gpt-6.1-sol`, `gpt-5.6-luna`) still
    lists `exec` and `wait`, but a call of `exec` answers "code-mode host is disabled".
  - Calls the stand-in forced: `exec_command` and `spawn_agent` answered "unsupported call",
    `apply_patch` "patch rejected: writing is blocked by read-only sandbox". No file was
    written.
- **The answer still comes back** as the last `agent_message`. A code-mode-only model adds one
  `error` item before it ("Code Mode is unavailable because code-mode host is disabled…"),
  exit 0.
- **The ChatGPT login route is the same:** a forged login against the stand-in over TLS,
  `gpt-6.1-sol`: with the arguments only `exec` and `wait`, without them the full list above.
- **A name Codex does not know stops the run**: `--disable no_such_feature` ("Unknown
  feature flag") and `-c no_such_key=…` ("unknown configuration field") each end `exec`
  with exit 1, so a rename gives no answer, never an answer from a model with tools.
- **Other versions, the same arguments:** 0.169.0 and 0.178.0 offered `gpt-6.1-sol` only
  `exec` and `wait` and a direct model nothing, and both answered. 0.161.0 (Koloft's oldest)
  stops with exit 1 ("data did not match any variant … in `features.multi_agent_v2`"), so
  there such a job gets no answer from Codex.
- **0.180.0, measured the same way on 2026-12-23: still off.** `gpt-6.1-sol` and `gpt-6-luna`
  were offered only `exec` and `wait`, a direct model nothing, and each answered. Forced
  calls: `exec` "code-mode host is disabled", `exec_command` and `spawn_agent` "unsupported
  call", `apply_patch` "unsupported custom tool call"; without the arguments the same `exec`
  and `exec_command` calls ran. New: stderr says `-c web_search` and `-c agents.enabled` are
  deprecated (for `--web-search <MODE>` and `--no-subagents`), still obeyed. An unknown
  feature or key still ends with exit 1.

Not observed: the real service, and macOS (the same code, inferred).

### The apps connected in a ChatGPT account

2027-01-01, codex-cli 0.161.0 (Koloft's oldest), 0.177.3 and 0.180.0 on macOS arm64,
`CODEX_ONE_SHOT`'s argv, a throwaway `CODEX_HOME` with a copied ChatGPT login that has apps
connected (a dummy refresh token), `-c model_provider` pointed at a stand-in that logs tool
names and calls no account tool. Two runs per cell, all alike.

- **A one-shot brings the apps along, mail among them.** `--ignore-user-config` skips
  `config.toml`, so apps turned off there are on again.
- **`--disable apps --disable plugins` leaves none.** Both names are stable features, on by
  default, in `codex features list` of all three versions; every run answered with exit 0
  and no warning about them, with a made-up API key too (one run per version).

| what the model is offered | without the two | with them |
| --- | --- | --- |
| a model that calls tools directly, all three versions | `mcp__codex_apps__…` namespaces | no such namespace |
| `gpt-6.1-sol` (code mode), 0.177.3 and 0.180.0: `codex_apps` in the request | 17 times | 0 |
| the same, 0.161.0 | once, a fixed text on what an app is | the same text |
| what code mode can reach (`ALL_TOOLS`, names only, one run each), 0.177.3 and 0.180.0 | 491 tools | 13, none of an app |
| the same, 0.161.0 | 490 tools | 9, none of an app |

- The other tools of the plain argv stay (`exec_command`, `image_gen`, goals, child agents).

Not observed: a real model calling such a tool in a one-shot.

Koloft dependents: `CODEX_ONE_SHOT` in `src/agents/codex/main/codexCatalog.ts` turns `apps`
and `plugins` off for every job of `koloftAssist`, which runs on this Mac for sessions over
SSH too; `CODEX_WITH_NO_TOOLS` there is what a job that asks for no tools adds to it.

## 49. Several asks at once: one box at a time, newest first, and an answer sent by the ask's id

**Measured on 2026-12-26 with codex-cli 0.180.0 and 0.161.0 on macOS arm64.** Throwaway
homes, a made-up key, a stand-in model that asks for several things in one reply, the real TUI
in a pty with `--remote` to a logging relay in front of the real `codex app-server`. One run
for each case and version unless a count is given; counts over 20 hold runs with the app-server
on a Linux machine over SSH too. "By id" means that the relay, not the TUI, writes
`{id, result}` to the app-server.

- **Which box comes next depends on when the asks came.** Asks that come within about a second
  of typing are put off and then come up oldest first. All others come up **newest first**. With
  three asks and a model that answers after 3 s, `y`, `y`, `y` ran the first, the third, then
  the second ask (20 of 20 runs, 10 on each version). Section 3 measured two asks from a model that
  answered at once, so it saw only the first way.
- **A box waits until the keys have been quiet for 1 s** (`PROMPT_TYPING_IDLE_DELAY` in the
  source of 0.180.0, `APPROVAL_PROMPT_TYPING_IDLE_DELAY` in 0.161.0). A key that answers one
  ask counts too: 2 s after a digit had answered a question, the next ask had no box yet
  (0.180.0, app-server on a Linux machine over SSH, 1 run).
- **Esc in a command's, a file's or a form's box drops every other box too.** The other asks
  still wait at the app-server, with no box (0 of 165 next boxes; `y`, `p`, `3` and `n` bring
  the next one, 405 of 405). A later ask gets a box, and the old ones stay without.
- **A TUI that gets one ask at a time always shows that one.** With each next ask sent only
  once the one before was over, the next box came after `y` and after Esc alike.
- **An answer by id reaches exactly that ask**, with or without a box: commands and new
  files (252 of 252 yeses, 33 of 33 noes), and one run each on both versions for a permission
  ask, a question and a form. `serverRequest/resolved` with the id follows.
- **What each ask takes by id** is what the TUI's keys send: a command or a new file
  `{decision: "accept" | "cancel"}`; a permission ask `{permissions: <the request's own>,
  scope: "turn"}`, a no `{permissions: {}, scope: "turn"}`; a form `{action: "accept", content,
  _meta: null}` or `{action: "cancel", …}`; a question `{answers}`. No answer by id refuses a
  question: the TUI's Esc sends `turn/interrupt`, and the same request from the relay takes the
  question off the screen.
- **The box of an ask answered by id closes, but for a helper's on 0.180.0.** The main agent's
  boxes closed on both versions. A helper's box stays up on 0.180.0: a key in it runs nothing
  and closes it, so a line typed then is lost. 0.161.0 closes it. Only a permission ask's box
  closes for a helper too (source of 0.180.0, `app_server_events.rs`; not run). The TUI writes
  "You approved codex to run …" only for an answer by key.
- **The trap of section 20 did not show again:** after a question and after a form answered by
  id, a line typed in the TUI started a turn on both versions.
- **While a box is up, `/subagents` cannot be typed:** each letter goes into the box.
- **An ask waits for at least 15 minutes.** Three asks, two of them never sent to the TUI, all
  took their answer after 900 s, on both versions.
- **A TUI that comes back over a new connection** (`codex` still running, the relay gone and
  back): the app-server sends the main agent's asks again after the reply to `thread/resume`,
  and the box and its keys work. It sends a helper's asks only once a client resumes that
  helper's thread. `thread/loaded/list` and `thread/read` show each helper's `parentThreadId`
  and `status.activeFlags: ["waitingOnApproval"]`. If the relay resumes the helper and hands the
  ask to that TUI, the box comes, but `y` says "This conversation is read-only or unavailable; no
  operation was sent"; on 0.161.0 the box is then lost for good. Once the person has opened
  the helper with `/subagents` the box comes and works. No "Approval needed" line shows before.
- **A fresh `codex resume`, and `/new` then `/resume`,** take a helper's box and its keys as
  soon as the helper's thread has been resumed.
- **A helper cannot ask a question:** `request_user_input` from a helper never reached the
  relay on either version.
- **Every such box ends with a line of its keys:** "Press enter to confirm or esc to cancel"
  (command, file, permission), "enter to submit | esc to cancel" (tool approval, form), "enter
  to submit answer | esc to interrupt" (question).

- **A link that a tool wants opened** (an elicitation with `mode: "url"`) gets its own box, "1.
  Open link", "2. Back", with "enter select · esc close" below (0.180.0, 3 runs). Esc in it ends
  the ask; the next command's box then comes up.
- **After a restart a fresh screen can take more than 1.5 s to show a box** it was sent (0.161.0
  with the app-server over SSH, on a busy Mac: 5 of 65 answers found no box after that time).

Not observed: tool approvals answered by id (the shapes are the keys' own, section 26).

Koloft dependents: `AsksInLine`, `codexAnswerById` and `CodexSessions.takeUpItsHelpers` in
`src/agents/codex/main`, and `codexShowsAnAsk` in `src/agents/codex/shared/inputBox.ts`.

## 50. The GitHub connector of the ChatGPT account comes before `koloft gh`, unless the instructions name `koloft gh` as the only way

2026-12-31, Codex 0.177.3, `gpt-6.3-astra`, the real model behind a ChatGPT login whose
account has GitHub connected. A Codex butler was asked over a stand-in Discord whether pull
request 389 of `acme/app` is merged, and told to check it itself on GitHub ("a real Codex
conductor checks a pull request itself" in `test/e2e/discord-real-smoke.spec.ts`). Only the
stand-in `gh` knows that pull request. What it did was read from the rollout files.

- **The login brings GitHub tools of its own**, `mcp__codex_apps__github_get_pr_info`,
  `…_search_prs`, `…_update_pull_request` and more, with no MCP server in the test's
  `CODEX_HOME`. They reach GitHub as the account connected to ChatGPT, not as the one picked
  in Koloft, and nothing of Koloft sees the call.
- **Its instructions named `koloft gh` and it still tried those first**, after a look through
  `ALL_TOOLS`, then the web, and read the `koloft` skill only when both found nothing. Some
  runs stopped before that and answered that there is no such pull request.
- **One sentence in `developer_instructions` ends that:**

  | Sentence | First GitHub step was `koloft gh` | Red runs |
  | --- | --- | --- |
  | none | 3 of 12 | 3 of 13 (one kept no rollout) |
  | "For anything on GitHub use only koloft gh, never another GitHub tool or a web page." | 12 of 12 | 0 of 12 |
  | "To read or change anything on GitHub, use only koloft gh, never another GitHub tool or a web page." | 14 of 14 | 0 of 14 |

- **Told the sentence in a message, an old conversation does the same.** A conversation begun
  without the sentence, resumed after a restart of the app, then asked the same: after the
  notice `GITHUB_NOTICE`, `koloft gh` was the first GitHub step in 6 of 6 and none was red;
  without the notice it was in 0 of 6 and 5 were red.
- **Asked in Chinese to open an issue, it used `koloft gh` first with and without the
  sentence** (4 of 4 each): there the instructions already spell out the command to begin with.

Not observed: an ordinary Codex session, which is not given the sentence; a login with no
GitHub connected.

Koloft dependents: the first `owners-ai-folder-koloft` text and `GITHUB_NOTICE` in
`src/plugins/github/prompts/text.ts`.
