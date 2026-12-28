# 0069 A project's settings that let Codex do more wait for the owner's yes

**Constraint**: Codex loads a project's `.codex` folder whole or not at all, by whether the
folder is trusted (CODEX§11). One switch turns on its rules files, the programs of its MCP
servers, its writable folders and its limits, and with them its model and its `AGENTS.md`.
Koloft trusts folders by itself (a new worktree, ADR-0026), and people trusted theirs long
before the project brought such settings, so a pull alone could let a cloned repository run
commands unasked.
**Decision**: the owner chose to be asked, once per project. While a project brings a setting
that lets Codex do more and nobody has said yes to it, Koloft starts Codex with that folder,
and every folder above it, marked untrusted for this start only (`-c projects=`): it beats the
saved trust and writes nothing. The person sees each such setting and says yes or no to all of
them; the answer is kept per project as a hash of each setting, so only a new or changed one is
asked about again. A setting that is not on the short list of harmless ones counts as letting
Codex do more: a new Codex may add a key Koloft does not know. An MCP server counts even when
its tools still ask, as its program starts outside the sandbox. Nobody there to answer: the work
goes on without the settings, never with them. Only a person answers, in Koloft's window or on
Discord; no command of an agent reaches the question.
The hold covers a conversation, not a server: a tab stays open for days, and `/new` there loads
the folder afresh. So Koloft's relay looks again before each `thread/start`, `thread/resume` and
`thread/fork`, and puts the same mark into that one request when something new has come in. When
Koloft cannot read the settings, it holds the folder back and says so.
A held-back project loses its `AGENTS.md` with the rest, so Koloft reads it as Codex would and
hands the text over with its own instructions, marked as the project's words, with no say over
approvals. An `AGENTS.md` that is a link out of the project is left out: a clone must not put a
private file into the prompt. The text goes in the request that opens each conversation, never
in the server's launch text, so a tab held back halfway gets it too. Codex shows it at once in a
new conversation, but in a forked or resumed one only after a compaction (CODEX§27), so there the
hooks of ADR-0063 say it as well.
A tab that started held back stays so until it starts again, also after a yes: its server still
marks the folder untrusted.
The account's limits are named in a held start, or a folder marked untrusted would ask about
every command; in a folder Codex never trusted they are not, until the person answers.
A tab with "Skip permission prompts" on is left alone: there is no limit to loosen.
**Rejected**: Turning off single settings with `-c` — a rules file has no switch, and lists of
the project come back merged. Rewriting the trust in the person's `config.toml` — it is their
file, and every other Codex on the Mac reads it. Waiting with the start until the person
answers — a scheduled run or an agent's session would stand still with nobody there. An answer
per setting — Codex cannot load half a folder. Asking about the whole folder each time a file in
it changes — a new model name would ask, and people would stop reading the question. Telling
Codex to read `AGENTS.md` itself — a real model did not (CODEX§27). `thread/inject_items`, which
puts text where Codex puts `AGENTS.md` — a compaction drops it, and in a conversation opened again
Codex says right after it that such text no longer applies (CODEX§27).
