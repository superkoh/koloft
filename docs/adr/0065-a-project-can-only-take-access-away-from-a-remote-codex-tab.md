# 0065 A project can only take access away from a remote Codex tab, never give more than the account

**Constraint**: Codex lets a trusted project's own `.codex/config.toml` beat the account's
`sandbox_mode` and `approval_policy` both ways: a read-only account got full access and
`never` in a project that asked for them (CODEX§11). On a remote tab the account's
`config.toml` is on the Mac and the project's on the machine, so Codex there sees only the
project's, and Koloft has to settle the two itself.
**Decision**: the owner chose that the stricter of the two counts, for each key by itself:
the smaller sandbox, and the approval value that asks the person more often. When the
account sets nothing for a key, the project's value counts in full, once the machine trusts
the folder. A project not trusted yet can still take access away, so the tab in which the
person says yes already keeps to it. Koloft passes the result as `-s` and `-a` on every
supported Codex. A value no flag takes cannot be compared: the account's is passed when only
the project's is such a value, the strictest one when the account's is. When only the
project sets the key, the flag is left out and Codex reads the project's file. A project's
`default_permissions` counts as the sandbox it names, and one the person wrote themselves as
such a value. An account
limited by a `default_permissions` of its own making, which no flag takes, counts as
`workspace-write` next to a project's sandbox. When one file of the account sets both keys,
`default_permissions` counts, as in Codex, and of two files the nearer one (CODEX§11). A
`sandbox_mode` beside a profile of the person's own making can only make that
`workspace-write` smaller, never bigger. An account that cannot be read counts as `workspace-write` and
`on-request`, never as one that sets nothing. The machine user's own `~/.codex` is no
project, though Codex lists it as one in their home folder. A permission
the person picks in Koloft beats both. A tab on this Mac still follows Codex's own rule for
these two keys.
Who answers when Codex asks (`approvals_reviewer`) is settled the same way, for a tab on
this Mac too, but a key the person set nowhere counts as `user`: a project can make the
person be asked, and never put a model in their place by it. The person's own word is the
account's, or else what their own config on the machine says; when that machine's config
cannot be read, a project's `user` may be hidden, so the person is asked. Koloft always
names the result to Codex's server, and to its screen in a new tab: before 0.179 the screen
reads the project's file itself and names what it says. A resumed conversation keeps the one
it was made with, and Codex takes no such setting on a resume's screen, so there before
0.179 a `/new` in a tab on this Mac starts as the project says, and Koloft sets it back at
once, as below. This is about that one key: other files and keys of a trusted project can
still let a command through unasked (CODEX§11).
Codex takes no flags on a remote resume, and from 0.180 its `/new` there names no permission,
so Koloft's relay writes the same result into a `thread/start` that names none, and who
answers too: a server still running on the machine keeps the `-c` it was started with. One
the person picked in the tab is named, and stays.
In a tab that opened an old conversation, on this Mac or on a machine, a `/new` is a new
conversation, not more of the old one: the owner chose that it gets what a tab opened at
that moment would get. So Koloft reads "Skip permission prompts" again at each `/new` there
and names the result, and the old conversation keeps its own. It has to name it even when
the switch is off: the server was started with what the old conversation had, and would hand
that on. What the person picked with `/permissions` in the tab beats all of this, also while
the project is held back (ADR-0069); a conversation that asks nothing only because of such a
pick is not saved as one opened with the switch on, so its project is held back again when it
is opened from its row. A `/resume` in the tab goes by what that conversation
had, and a `/fork` by the one it came from. Koloft names those limits again when a
conversation it started there is opened or forked: the server can otherwise give it what the
old one had (CODEX§11).
A conversation made before Koloft always named who approves can hold a model nobody chose:
Codex put one there by itself from 0.180.0 on, and a trusted project's file could on every
version (CODEX§11). Nothing in the conversation says whether that or the person did it. The
owner chose that it goes back to the person, and that whoever had picked "Approve for me"
there picks it once more. So the first time such a conversation is opened while the person's
own word is `user`, Koloft sets it to `user`; a project's word does not count for this. It
keeps a list of the conversations it has settled, on this Mac, and never changes one of
those again: a model found there later is the person's pick. A new conversation is settled
from the start when the screen names in it what the person just picked in that tab, or when
it is forked from a settled one. A model the screen names with no pick in that tab is the
project's: before 0.179 a `/new` in a resumed tab does that. The same holds in a tab that
stayed open through an update of Koloft, whose server an older Koloft started without naming
anyone.
**Rejected**: Naming the person in every `thread/resume` — Codex ignores it while a turn
runs, and it would undo a pick each time. Telling an old conversation by the time of its
last turn — a pick made there before the next turn would be undone. A project deciding who
answers when the account is silent, as it does for the other two keys — a cloned repository
could then turn the question off, and nobody would see that it had. Codex's own rule, the
project always wins — trusting a folder, which Koloft also does by itself for a new worktree
(ADR-0026), would then lift a read-only account to full access on that machine with nobody
asked. Giving a `/new` in a resumed tab what the old conversation had — a session opened
once with prompts skipped would then hand that on to every new conversation in its tab, long
after the person had switched it off. Leaving the flag out for a key the project set, so that Codex reads the file — before
0.179 Codex's screen then sends its own answer for a folder the Mac does not trust,
read-only, and a later `/new` can fall back to the machine's own setting, which may give
more than the account. Passing them as `-c` to the app-server of a resumed tab — it also
changes the resumed conversation, which has to keep what it had.
