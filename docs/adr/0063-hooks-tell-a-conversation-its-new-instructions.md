# 0063 A session's hooks compare what its conversation was told with what stands now, and say it once when they differ

**Constraint**: a conversation opened again keeps the instructions it began with: Claude
Code and Codex rebuild the old ones from what they saved, and Antigravity's stand in the
conversation itself (CC§23, CODEX§17, AGY§17). No launch option replaces them, only a compaction does.
A session that ran on without Koloft (ADR-0062), in another machine's tmux, or on a Codex server kept there
(ADR-0039), has no new launch at all,
and its compaction even brings back what its process was started with.
**Decision**: Koloft leaves two files under the tab the agent was started under:
`.launched`, the version its process was started with and the conversation it opened again,
and `.standing`, the version that stands now with the words that say so. Who joins an agent that still runs renews only `.standing`, under the tab
that started it: `.launched` stays what the agent really has. The version is a
hash of Koloft's prompt and the owner's instructions. The agent's own hooks, at a prompt or after
a tool, compare `.standing` with the version noted for that conversation in
`standing-told/<conversation id>`, beside the hook folder of the machine the agent runs on, and
hand the model the new text only when they differ. A compaction sets the note back to
`.launched`. A conversation with no note was told `.launched`, unless it is the one the tab
opened again, or an older one opened with `/resume` inside the tab: nobody knows what that one
was told, so it is told once. Claude Code's start hook says it is a resume; in Codex and Antigravity
an earlier reply in its transcript does, and a fork is left out, as it carries what its parent was told.
Of several hooks that run at once, the one that makes the `.telling` folder does the telling. The whole text goes last in what a hook hands over: past the
length one hook may hand over, the end is what Claude Code cuts, and the short reminders must stay.
A note not touched for 90 days goes, which costs one more telling.
**Rejected**: Koloft keeping the notes and leaving a message for the hooks to take: it cannot see a
delivery on another machine, so a tab closed before its first prompt would lose the change or
repeat it. Compacting after every resume: it throws away the talk. Editing the agent's saved
conversation: it is the agent's file. Sending only the part that changed: the whole text is under what
one hook may hand over (CC§19, CODEX§27) for all but very long owner's instructions, and one text needs
one note. The `.notice` file: the notice about other sessions' files overwrites and drops it.
**Not told**: a butler and a guided connector setup, which have a role or a text of their own
(a setup opened again is told Koloft's part, never the owner's). A rewind past the turn that
carried the new text loses it until the next change or compaction: no hook fires on a rewind.
The owner's edit reaches an open session at its next reopening, not at once.
