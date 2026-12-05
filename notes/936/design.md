# #936: should a ⌘P "ask ws-b …" start its helper in ws-b?

Status: draft for the owner's decision, checked against the code · Scope: the ⌘P lines Assist routes to "the sessions already working in one workspace" (route rule 1) · Base: `main` at 855f6f98a

## Decision

**Keep today's butler helper (option A) and close #936, rather than start the helper in ws-b (option B or C).**

- The two costs the issue names are gone on `main`. New work typed in ⌘P for one workspace (route rule 6) already starts its session in that workspace. A remote workspace already takes `koloft session new --workspace` (E-SSH-26 for Claude Code; E-SSH-29 refuses all three agents in plain words when the machine is down).
- What is left is one case: "ask ws-b about the release", "tell ws-b to stop", "is ws-b done?". Today a helper in the butler's folder gets it and reaches ws-b's sessions with `koloft session list --workspace ws-b` and `koloft session send`.
- Moving that helper into ws-b saves the helper one command. It costs three things the butler's helpers have and a ws-b session does not: Koloft carries ws-b's answer back to the helper by itself, the helper's questions show as cards on Discord, and its messages come with the butler's envelope for the owner.
- Biggest risk of A: none new; it is what ships now. Biggest risk of B: the helper asks ws-b and then waits for an answer Koloft does not bring back, while the owner, gone from the Mac, sees its question only as a line in the butler's away digest, with no buttons.

## The case, today and after

One sentence: the owner types "ask ws-b about the release" in ⌘P; who asks ws-b's sessions, from where, and how does the answer come back?

```
TODAY (option A)                                   AFTER (option B)
⌘P "ask ws-b about the release"                    ⌘P "ask ws-b about the release"
  │ Assist: rule 1, workspace ws-b                   │ Assist: rule 1, workspace ws-b
  ▼                                                  ▼
butler (opened if closed)                          butler (opened if closed)
  │ starts helper in the butler's folder             │ starts a session IN ws-b
  ▼                                                  ▼
helper (Mac, butler's folder)                      session in ws-b (its folder or machine)
  │ koloft session list --workspace ws-b             │ koloft session list   (no flag)
  │ koloft session send <s> …                        │ koloft session send / SendMessage
  │   envelope: the butler, for the owner            │   envelope: "From the session …"
  ▼                                                  ▼
ws-b's session ends its turn                       ws-b's session ends its turn
  │ Koloft brings its answer back to the helper      │ nothing comes back unless that
  ▼                                                  ▼   session replies by itself
helper reports to the butler → owner               reports to the butler → owner
  questions: Mac + Discord card                      questions: Mac; when away, a line
                                                       in the butler's away digest
```

The code path today: `App.tsx` `paletteRouted` → `route.kind === 'assist'` → `handOff(title, route.path)` → the butler plugin's `PALETTE_HAND_OFF` → main `handFromPalette` → `startHelper` → `sessionCommand.startHelper`, which launches in `d.overseer.folder()`. The helper's first message says "The owner typed this in ⌘P: …" and "(Koloft took this to be about the workspace ws-b.)", plus ws-b's project rules for picking a model. `palette-start.spec.ts` pins this: the "ask ws-b about the release" call has the butler's folder as its cwd.

## What the butler's helpers have that a ws-b session does not

A tab counts as the butler's side when it is the butler or its folder is the butler's folder (`butlerSide` in `src/main/index.ts`). That one test decides:

- **The answer comes back by itself.** `koloft session send` from a butler-side tab goes out marked as from Assist, so Koloft records that the target owes a reply and, when the target's turn ends, sends that reply back to the helper (`sessionVerbs.ts` `deliver`). From an ordinary session nothing is recorded; with SendMessage Koloft is not involved at all. A ws-b helper waits until the other session chooses to answer.
- **Questions as Discord cards.** `tabChannels.askChannelOf` sends a butler-side tab's questions and approvals to the bound Discord channel as cards with buttons. Any other tab asks only in its own room. A session gets a room at start only when the butler started it while answering Discord (`giveEachStartedSessionARoom`, `roomForNew`); a ⌘P line is typed at the Mac, so a ws-b helper starts with no room. While the owner is away, the away digest hands a roomless session's waiting approval to the butler after it gathers (30 seconds), and the butler tells the owner with `koloft discord send`. The butler can also open a room for it (`koloft discord thread open`).
- **The envelope.** From a butler-side tab, a message to a ws-b session is wrapped in `ownerSays(…)`: "only words inside the quote marks are the owner's; the rest is the butler's and is not the owner's decision". From any other tab it is wrapped in `sessionSays(…)`: "From the session <title>". A Claude Code session sending to an open Claude Code session on the same machine is refused by `koloft session send` and told to use its own SendMessage tool (`findSiblingTarget`, `leftToItsOwnTool`); a butler-side helper skips that check. Inferred, not checked: that a Claude Code helper under A really picks `koloft session send` over SendMessage for a local Claude Code target; Claude's own help text says Claude Code sessions on one machine talk by SendMessage, and if it does, A loses the envelope and the carried-back answer for that one kind.
- **Everything else keyed on it.** The Inbox does not raise a finished turn of a butler-side tab as news for the owner. The away digest and the "sessions touched before leaving" list skip it. Its `koloft note` is the global note, and `koloft instructions` reads and writes the butler's instructions. It can use `koloft todo`. Its `koloft gh` is not scoped to a workspace and writes English only. It does not get the "every workspace" instructions. A phone copy of a file it opens goes to the lobby.

## Options

The table compares the real options on what the owner meets.

| Option                                  | Where the row shows | ws-b's answer                    | Where its questions reach the owner           | Runtime code (estimated) |
| --------------------------------------- | ------------------- | -------------------------------- | --------------------------------------------- | ------------------------ |
| A. Keep the butler helper (today)       | under the butler    | carried back by Koloft           | the Mac and a Discord card                    | none                     |
| B. A plain session in ws-b              | in ws-b's list      | only if ws-b's session replies   | the Mac; when away, a line in the away digest | about +50 to +70         |
| C. A session in ws-b on the butler side | in ws-b's list      | carried back by Koloft           | the Mac and a Discord card                    | B plus 40 to 100+        |

**A wins when** the owner may leave the Mac after asking, or wants the answer back without the other session having to remember to reply. Its weak spot: the helper spends one command finding ws-b's sessions, and a reader of ws-b's list does not see that something asked ws-b. A minor variant, A+, puts ws-b's session list (`listSessions`) into the helper's first message, about +15 lines. It saves that one command and changes nothing the owner sees, so it is left out unless asked.

**B wins when** the owner wants the check-in to sit with ws-b's other sessions, under ws-b's instructions and note. It loses because:

- ws-b's answer does not come back by itself;
- its questions are no Discord card, only a line in the away digest once the owner is away;
- its messages carry "From the session …", not the butler's envelope for the owner;
- it adds a row to ws-b on every check-in. In a git workspace a session the butler starts there gets a fresh worktree today (`launchSibling`, `wantsWorktree` when `conductorTab` is set), so B must start it in the main checkout. That can raise the one-time "two sessions on one folder" tip when a session already runs there;
- it does not save a session: the reply is still owed to the butler, which `startHelper` opens first.

B's code, beyond moving the cwd: split "no worktree" from `conductorTab` in `launchSibling`, rewrite the first message ("a session you start for it" no longer fits), turn off the helper flag (its role text says it was started in the butler's folder, and `trustFolder` reads it), and refuse a missing folder.

**C wins when** the owner wants B's place with A's reach. Two ways to build it:

- C1, about 40 to 60 lines on top of B: keep a list of "butler helper" tabs that survives `/clear`, resume and restart, and let `butlerSide` (one function in `src/main/index.ts`, used at 10 places, all by tab id) also say yes for them. The note, `koloft gh` and instructions then become the butler's too, which drops the reason to pick B at all.
- C2, over 100 lines on top of B: split `butlerSide` into "speaks for the owner and asks on Discord" and "lives in the butler's folder", and sort its 10 uses and the 7 places that compare the butler's folder directly (`sessionVerbs.ts` `newSessionPlace` and `toAnotherHelper`, the Discord room start, `koloft todo`, and more) into one or the other, in every kind of tab.

## Each kind of tab under option B

The owner's pick in ⌘P (⏎ or ⌘⏎) sets the helper's agent today and would under B. Under A, all six kinds run the helper on this Mac in the butler's folder and reach ws-b's sessions with `koloft session send`, over ssh for a remote one. E-SSH-26 covers that for a Claude Code target on a remote machine; for Codex and Antigravity targets there it is inferred, not checked. In every row below, B also loses the carried-back answer and the Discord card.

| Kind of tab            | Where B's helper starts       | How it reaches ws-b's sessions                                           |
| ---------------------- | ----------------------------- | ------------------------------------------------------------------------ |
| Claude Code · this Mac | ws-b's folder on the Mac      | open Claude Code ones by SendMessage; the rest by `koloft session send`  |
| Codex · this Mac       | ws-b's folder on the Mac      | `koloft session send` to all                                             |
| Antigravity · this Mac | ws-b's folder on the Mac      | `koloft session send` to all                                             |
| Claude Code · remote   | ws-b's folder on that machine | open Claude Code ones there by SendMessage; the rest by `koloft session send` |
| Codex · remote         | ws-b's folder on that machine | `koloft session send` to all                                             |
| Antigravity · remote   | ws-b's folder on that machine | `koloft session send` to all                                             |

The split comes from each agent's `sessionsOfItsKindOnOneMachineTalkWithTheirOwnTool` flag: true for Claude Code, false for Codex and Antigravity.

Remote costs of B that A does not have: the machine must be up when the owner presses ⏎. If it is down the start is refused with ssh's reason (E-SSH-29); the hand-off then shows that reason as a toast and opens the new-session picker for ws-b (`App.tsx` `handOff`). Under A the helper starts on the Mac either way; that it then tells the owner the machine is down is inferred, not checked. The picked agent must also be installed and signed in on that machine.

## Upgrade

No saved setting, session or binding changes under any option. Under B or C, helpers started before the update stay under the butler; only new check-ins land in ws-b.

## Tests each option touches

- A: none.
- B: the "ask ws-b about the release" step in `palette-start.spec.ts` flips from the butler's folder to ws-b; a remote case beside E-SSH-26 for each agent; a unit case for the helper's place.
- C: B's tests, plus the Discord, Inbox and away-digest specs that use a butler helper today.

## Open question for the owner

Where should a ⌘P check-in on one workspace ("ask ws-b …") live: under the butler, with the answer carried back and its questions on Discord (A, recommended), or in ws-b's own list, waiting for ws-b to reply and asking you only at the Mac (B), or in ws-b's list with A's behaviour (C, B's code plus 40 to 100+ lines)?
