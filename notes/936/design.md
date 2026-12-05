# #936: should a ⌘P "ask ws-b …" start its helper in ws-b?

Status: draft for the owner's decision · Scope: the ⌘P lines Assist routes to "the sessions already working in one workspace" (route rule 1) · Base: `main` at 855f6f98a

## Decision

**Keep today's butler helper (option A) and close #936, rather than start the helper in ws-b (option B or C).**

- The two costs the issue names are gone on `main`. New work typed in ⌘P for one workspace (route rule 6) already starts its session in that workspace. A remote workspace already takes `koloft session new --workspace` (E-SSH-26, E-SSH-29 in `remote-ssh-lab.spec.ts`).
- What is left is one case: "ask ws-b about the release", "tell ws-b to stop", "is ws-b done?". Today a helper in the butler's folder gets it and reaches ws-b's sessions with `koloft session list --workspace ws-b` and `koloft session send`.
- Moving that helper into ws-b saves the helper one command. It costs the owner two things the butler's helpers have and a ws-b session does not: its questions reach Discord, and what it tells ws-b's sessions arrives as the owner's request, not as "a message from another session".
- Biggest risk of A: none new; it is what ships now. Biggest risk of B: a check-in asked at the Mac, then the owner walks away; the helper's question then waits at the Mac with no Discord card.

## The case, today and after

One sentence: the owner types "ask ws-b about the release" in ⌘P; who asks ws-b's sessions, from where, and how does the answer come back?

```
TODAY (option A)                                   AFTER (option B)
⌘P "ask ws-b about the release"                    ⌘P "ask ws-b about the release"
  │ Assist: rule 1, workspace ws-b                   │ Assist: rule 1, workspace ws-b
  ▼                                                  ▼
butler (opened if closed)                          new session IN ws-b
  │ starts helper in the butler's folder             │ (ws-b's own folder or machine)
  ▼                                                  │
helper (Mac, butler's folder)                        │
  │ koloft session list --workspace ws-b             │ koloft session list   (no flag)
  │ koloft session send <s> …  (signed: the          │ koloft session send / SendMessage
  │   butler, for the owner)                         │   (signed: "From the session …")
  ▼                                                  ▼
ws-b's sessions answer the helper                  ws-b's sessions answer it
  │ helper reports to the butler                     │ reports to the butler (if B keeps
  ▼                                                  ▼   the reply owed to it)
owner: butler tab; Discord lobby when away         owner: butler tab; its questions only
                                                     at the Mac (no Discord room)
```

The code path today: `App.tsx` `paletteRouted` → `route.kind === 'assist'` → `handOff(title, route.path)` → the butler plugin's `PALETTE_HAND_OFF` → main `handFromPalette` → `startHelper` → `sessionCommand.startHelper`, which launches in `d.overseer.folder()`. The helper's first message says "The owner typed this in ⌘P: …" and "(Koloft took this to be about the workspace ws-b.)", plus ws-b's project rules for picking a model. `palette-start.spec.ts` pins this: the "ask ws-b about the release" call has the butler's folder as its cwd.

## What the butler's helpers have that a ws-b session does not

A tab counts as the butler's side when it is the butler or its folder is the butler's folder (`butlerSide` in `src/main/index.ts`). That one test decides:

- **Questions on Discord.** `tabChannels.askChannelOf` sends a butler-side tab's questions and approvals to the bound Discord channel. Any other tab asks only in its own room. A session gets a room at start only when the butler started it while answering Discord (`giveEachStartedSessionARoom`, `roomForNew`). A ⌘P line is typed at the Mac, so a ws-b helper would have no room.
- **Whose voice.** `koloft session send` from a butler-side tab goes out as `ownerSays(…)`: "the butler, for the owner". From any other tab it goes out as `sessionSays(…)`: "From the session <title>". A Claude Code session sending to another Claude Code session on the same machine is refused by `koloft session send` and told to use its own SendMessage tool (`findSiblingTarget`, `leftToItsOwnTool`), so that message is a plain peer message.
- **Everything else keyed on it.** The Inbox does not raise a finished turn of a butler-side tab as news for the owner, the away digest skips it, its `koloft note` is the global note, `koloft gh` is not scoped to a workspace, and a phone copy of a file it opens goes to the lobby.

## Options

The table compares the real options on what the owner meets.

| Option | Where the row shows | Where its questions reach the owner | Signed as, to ws-b's sessions | Runtime code (estimated) |
|---|---|---|---|---|
| A. Keep the butler helper (today) | under the butler | the Mac and the Discord channel | the butler, for the owner | none |
| B. A plain session in ws-b | in ws-b's list | the Mac only | "From the session …"; Claude-to-Claude by SendMessage | about +40/−5 |
| C. A session in ws-b that keeps the butler's side | in ws-b's list | the Mac and the Discord channel | the butler, for the owner | about +150, in about 12 `butlerSide` call sites |

**A wins when** the owner may leave the Mac after asking, or the message must carry the owner's weight ("stop that", "drop the release"). Its weak spot: the helper spends one command finding ws-b's sessions, and a reader of ws-b's list does not see that something asked ws-b. A minor variant, A+, puts ws-b's session list into the helper's first message (about +15 lines). It saves that one command and changes nothing the owner sees, so it is left out unless asked.

**B wins when** the owner wants the check-in to sit with ws-b's other sessions, under ws-b's instructions and note. It loses because:

- its questions never reach Discord;
- its words reach ws-b's sessions as a peer's, not the owner's;
- it adds a row to ws-b on every check-in. In a git workspace, a session the butler starts there gets a fresh worktree today (`launchSibling`, `wantsWorktree` when `conductorTab` is set), so B must start it in the main checkout instead. That raises the "two sessions on one folder" tip there;
- it does not save a session: the reply is still owed to the butler, which `startHelper` opens first. Dropping the butler from the path sends the reply to the Inbox instead, and the Discord gap grows.

**C wins when** the owner wants B's place with A's reach. It loses on size and reach: `butlerSide` is keyed on the folder, and C needs it keyed on the tab instead. That touches the Discord rooms and phone copies, the Inbox, the away digest, the note scope, `koloft gh`, `newSessionPlace` and the `toAnotherHelper` rule, in every kind of tab.

## Each kind of tab under option B

The owner's pick in ⌘P (⏎ or ⌘⏎) sets the helper's agent today and would under B. Under A, all six kinds below run the helper on this Mac in the butler's folder, reach ws-b's sessions with `koloft session send` (over ssh to a remote one, E-SSH-26), sign as the butler, and ask on the Mac and in the Discord channel.

| Kind of tab | Where B's helper starts | How it reaches ws-b's sessions | Discord |
|---|---|---|---|
| Claude Code · this Mac | ws-b's folder on the Mac | Claude Code ones by SendMessage; Codex and Antigravity ones by `koloft session send` | no room, Mac only |
| Codex · this Mac | ws-b's folder on the Mac | `koloft session send` to all | no room, Mac only |
| Antigravity · this Mac | ws-b's folder on the Mac | `koloft session send` to all | no room, Mac only |
| Claude Code · remote | ws-b's folder on that machine | Claude Code ones there by SendMessage; the rest by `koloft session send` | no room, Mac only |
| Codex · remote | ws-b's folder on that machine | `koloft session send` to all | no room, Mac only |
| Antigravity · remote | ws-b's folder on that machine | `koloft session send` to all | no room, Mac only |

Remote costs of B that A does not have: the machine must be up and reachable when the owner presses ⏎, or the start is refused with ssh's reason (E-SSH-29) and nobody answers the owner. Today the helper on the Mac still answers and says the machine is down. The picked agent must also be installed and signed in on that machine.

## Upgrade

No saved setting, session or binding changes under any option. Under B or C, helpers started before the update stay under the butler; only new check-ins land in ws-b.

## Tests each option touches

- A: none.
- B: the "ask ws-b about the release" step in `palette-start.spec.ts` flips from the butler's folder to ws-b; a remote case beside E-SSH-26 for each agent; a unit case for the helper's place.
- C: B's tests, plus the Discord, Inbox and away-digest specs that use a butler helper today.

## Open question for the owner

Where should a ⌘P check-in on one workspace ("ask ws-b …") live: under the butler, asking you on Discord too (A, recommended), or in ws-b's own list, asking you only at the Mac (B), or in ws-b's list but still asking on Discord (C, about four times B's code)?
