# 0068 A project's settings that let Codex do more wait for the owner's yes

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
Codex is told that the project's `AGENTS.md` was not loaded and to read it first, as held-back
projects lose it with the rest. The account's limits are named in a held start, or a folder
marked untrusted would ask about every command; in a folder Codex never trusted they are not,
until the person answers.
A tab with "Skip permission prompts" on is left alone: there is no limit to loosen.
**Rejected**: Turning off single settings with `-c` — a rules file has no switch, and lists of
the project come back merged. Rewriting the trust in the person's `config.toml` — it is their
file, and every other Codex on the Mac reads it. Waiting with the start until the person
answers — a scheduled run or an agent's session would stand still with nobody there. An answer
per setting — Codex cannot load half a folder. Asking about the whole folder each time a file in
it changes — a new model name would ask, and people would stop reading the question.
