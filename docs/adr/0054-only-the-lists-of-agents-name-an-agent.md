# 0054 Only the lists of agents name an agent, and the order of the list is data

**Constraint**: the owner decided (issue #2410) that Koloft's features never ask which
agent a session runs. Each agent's own ways live in its own folder, and the work is done
when deleting one agent's folder and its lines in the lists needs no logic change in any
other file under `src/`. Old scheduled tasks and old session ids were saved when Claude
Code was the only agent, so they name no agent; the owner decided they stay Claude Code's
and are never handed to another agent.
**Decision**: an agent is a folder `src/agents/<id>/`. Its `agent.ts` is its manifest,
typed by `src/core/agent/manifest.ts`. Parts that several agents share go in
`src/agents/kit/`, which names no agent. Outside an agent's own folder only the lists of
agents may name an agent: `src/agents/list.ts` (the manifests), `src/agents/starts.ts` (each
agent's main-process code), `src/agents/uis.ts` (each agent's UI parts) and the worker's
list below. A line elsewhere that still names an agent is listed in
`scripts/agent-words-allowed.json`, each with its reason: a value on disk below, or an
open issue it waits for, where making it name no agent would change what a user sees or
gets. The rest of the app
reads agents through `src/core/agent/registry.ts`, which imports the list, so the window
has the manifests at build time and never asks the main process for them.

A fourth list, `src/agents/usageWorkerScans.ts`, is for the usage worker thread alone: it
imports each agent's `main/usageWorkerScan.ts` (how one usage file becomes records, and
that agent's price list) and holds nothing else. The worker cannot take the agents'
main-process side: measured on a build, a worker that reached the agents
through their main-process entry loaded 722 kB, with `electron` and `node-pty`, and took
134 ms to its first result, against 40 kB and 19 ms with the small list. One worker per
agent kept the size but doubled the time to the first result (35 ms, three threads at
once); handing the worker what Antigravity's database holds would read that database on
the main thread, and `node:sqlite` reads only synchronously.

A value an agent's code saved on the owner's disk keeps its name, even where common code
types it: the usage cache's `claudeCalls` field is read only by Claude Code's code, and
renaming it would make every owner's usage files be read again. The same holds for the
`fable` fields of a saved account, the `claude` tab kind of the first layout file format
(written when Claude Code was the only agent), and `.claude/worktrees`, the folder every
agent's worktrees live in.

The agent id type is derived from the list. A manifest is written
`as const satisfies AgentManifest` and never annotated with the type, which would widen
its id to `string`; and the manifest type never mentions the agent id type, which would
make the type depend on itself. So removing an entry makes every place that still names
that agent fail the typecheck.

The order of the list is data. Every list of agents that a user or an agent reads — a
menu, or "Claude, Codex or Antigravity" in a sentence or a prompt — follows it. So
removing or moving an entry changes text that the other agents' readers see; that is
expected, not a regression.

The two defaults are set in `list.ts` and nowhere else. The agent picked on first open is
one registered manifest, and can be changed. The owner of old data that names no agent is
a plain fixed string, not taken from the list.
**Rejected**: agents registering themselves at run time — the id type could not come from
the list, and the window would have to ask the main process for what it can bundle.
Taking the owner of old data from the list ("the first one", or the first-open pick) —
reordering the list or changing the pick would silently hand old scheduled tasks and old
sessions to another agent. Sorting names by an order kept outside the list, so that text
stays the same after an agent is removed — that is a second place that names every agent.
Making agents plugins — a plugin is a feature that can be turned off as a whole, while
every plugin has to deal with agents (sessions, accounts, launch), and the plugin manifest
has no place for those.
