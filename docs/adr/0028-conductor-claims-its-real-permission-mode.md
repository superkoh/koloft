# 0028 A conductor's message to another session claims the conductor's real permission mode

**Constraint**: a message written to a Claude session's messaging socket says which
permission class sent it (`from-mode="bypass"` or `"prompting"`, CC§13). A receiver whose
class differs holds the message behind a "Held message from another session" dialog
instead of acting on it. Claude does not check the claim: anything on this Mac that can
reach the socket may say what it likes.
**Decision**: Koloft claims the class the sender really runs in — `bypass` only when
Koloft itself launched that sender with permission checks skipped (a Claude session with
`--dangerously-skip-permissions`, a Codex session with approvals and the sandbox off),
`prompting` otherwise. This holds for a conductor and for a session reporting back to
the session that started it. A mismatch is held, the way two Claude sessions messaging
each other are held. So that a session's report back is not held, a session that
`koloft session new` starts is launched with its starter's own class (the owner's choice
for the starter), whether the starter is a conductor or not: a Codex session started by a
bypass Claude conductor runs with approvals and the sandbox off. A job the owner hands to
the butler from the Mac (⌘P, setting up Discord) is the exception: its helper follows the
owner's own setting, as they may have just chosen to be asked. A butler that still skips
asks is then held when it writes to that helper, which is what the hold is for.
**Rejected**: always claiming `bypass` so every message is delivered. It would let a
conductor that asks before each command push work into a session that never asks, which
is the escalation Claude's hold exists to stop.

## The owner's Discord messages to a Claude Assist

**Decision**: the Discord relay hands an owner message to a Claude Assist on the Assist's
own message socket (not typed into its input box, where it would be sent together with
whatever the owner is typing at the Mac), and claims the Assist's own class. That is not
the rejected "always claim bypass": the sender is the owner, not another session, so no
session pushes work into one that asks more than it does.
**Trade-off**: the owner can switch the Assist's mode mid-session (Shift+Tab), and then
the claimed class no longer matches and the message would be held. So the Assist's
settings take `crossSessionInbound: "accept"` (CC§13), which removes the hold for the
Assist alone: any local session's message reaches it whatever class it claims. This is
acceptable because every session may already press keys in any other session with
`koloft session keys`, so the hold would stop nothing a session could not do anyway.
**Spoof check, and its limit**: the Assist's role tells it a message starting with
`[Discord]` is the owner's own words, and Koloft's other openings tell a session who a
message comes from: `(From Koloft:)`, `(From the session "…"` and the butler's `(From the
butler, Koloft's AI, …`. Only Koloft writes those at the start of a message (a session's
own `koloft session send` is always wrapped as "From the session …"), so before Koloft
hands over a message it began with one of them, it notes it for that tab, and the tab's
`UserPromptSubmit` hook flags a prompt that begins with one and was not noted. Words a
session wrote that Koloft only passes on as they are (the text of an Inbox card button)
are never noted, so a card cannot pass as Koloft. A Claude tab gets the id of Koloft's
line noted in `<tab>.discord-ids`, and an id counts only inside Koloft's own envelope,
whose one attribute is `from-mode`. The opening is looked for right after the
`<cross-session-message …>` envelope, whatever attributes it carries, so a `SendMessage`
from another session (`from="uds:…"`, CC§13) is flagged even when it copies a noted id
(Koloft's ids are counters, easy to guess), and so is an opening typed into the tab with
no envelope (`koloft session keys` can type into any tab), as Koloft never types one into
Claude — the owner pasting such a line in is flagged too, the price of catching keys. The one exception is the fixed line a butler started fresh for a helper gets as
its first prompt (`A_HELPER_HAS_IT`): it is handed at launch, before the tab exists to
note it under, and it asks nothing, so a copy of it gains a forger nothing. Those files are readable by any program the same user
runs, so the check only catches a session that writes such an opening by accident or
because some text told it to; a program set on pretending to be the owner or the butler
can read the file and copy a line, and nothing stops it.

**Codex, by the words instead of an id**: a message reaches it as plain
text (queued for Codex), with no id its hook can see (CODEX§33), while
another program can reach it the same way — `codex queue` for Codex (CODEX§33). So Koloft writes the words of each such message
it hands to a Codex tab to `<tab>.discord-said`, and the hook flags a prompt
with one of those openings whose words are not there. The
words are compared with every JSON escape and every ASCII sign and space taken out, so a
later CLI that escapes a sign Node does not cannot turn the owner's words into a flag
(today Codex escapes as Node does: CODEX§33). The hook cannot tell typed text from
a message, so an opening typed into a Codex tab is flagged too. For a tab on another
machine Koloft writes the id or the words into that machine's hook folder over ssh before
it hands the message over, which the remote Claude and Codex hooks read. When that
note cannot be written the message is not sent and its sender is told, rather than sent
and flagged as forged.
A message can still wait in Codex's queue when its tab ends, and the words file ends with
the tab. So before Koloft opens that session again it reads the queue and notes the words
for the new tab. It knows its own by the id it queued them with: `koloft-…`, while words
it only passed on get `passed-on-…` and are not noted (`codex queue` has no option for an
id). They are noted before Codex starts, not once the session is open: a queue that is
not held runs its first message as soon as the thread is resumed (CODEX§17).
When the queue cannot be read, Koloft does not start a held one: its messages wait for
the next one sent.
Claude loses its queue when it stops (CC§13), so Koloft reads what it had not read from
the transcript and writes the same lines to its socket again, with the class each sender
claimed the first time. The ids of those lines are noted for the new tab by the same two
prefixes.
A line whose class is no longer the session's is not written: Claude would hold it, and a
held line leaves no record, so one the owner refused would come back at every resume. Its
sender is told instead.
**Rejected**: doing the same when Koloft takes back a Claude that ran on. It would finish
a hand-over cut by Koloft's own end, but it would also put a message lost days ago into a
session that has long gone on.
**Rejected**: writing again what another Claude sent with SendMessage. When the receiver
stops in the usual way, Claude tells the sender to treat it as unsent (CC§13), so the work
would be done twice. When both stop together, or the receiver is killed, Claude tells
nobody, so once the receiver is open again Koloft tells the sender, in its own words
(`(From Koloft:) `), that the message was never read, and the sender decides whether to
send it again: only the sender knows whether it still matters or has gone out since. It is
told even when Claude told it already, as nothing Koloft can read says so.
A sender that is closed is told when it is next opened; Koloft does not open it for this.
When Koloft cannot say for sure who sent it, or cannot reach who did (the butler, a
conversation Koloft no longer keeps), it tells the owner and no session.
**Limit**: Koloft up to v0.86.0 gave words it only passed on `koloft-…` too, so on
the first opening after an update such words count as Koloft's own. Not trusting those
ids would flag every real message that waited through the update.
The two files keep the names they had when only `[Discord]` was checked: a remote tab
that outlived a Koloft upgrade still runs the hook of the machine package it started
with, which reads those names.
**Antigravity has no check**: its hooks have no prompt event (AGY§12), and a check from
`PreInvocation`, which sees `lastUserInput`, is not probed yet. It has no tool of its own
for messaging another session, but another program can still reach it: by typing
(`koloft session keys`), and through its local API with the token Koloft puts on agy's
command line, which `ps` shows (AGY§16, measured on a Linux machine; on the Mac not
probed yet).
**Rejected**: putting Claude's `(Koloft message <id>)` line at the end of the Codex
text too, so every backend checks an id. The model, Koloft's own transcript reading
(the owner's words handed to a helper, a session's last prompt) and the owner would all
see that line, and each reader would need it cut off; the words file changes nothing
anyone sees.

## A message from an Inbox card button

**Decision**: when the owner presses a card button that sends a message to the card's own
Claude session (Send on a "waits for you" card, or any card action whose `session` is
the card's), the message claims that session's own class, read once Koloft has the tab
— after waking it, when it was closed — as the Discord relay does. The words are the
owner's answers inside text written by Koloft or by that same session, so no session
pushes work into another one, and this is not the rejected "always claim bypass". A card
a session posted counts as its own only while its `session` is still the poster:
`koloft inbox add` sets it to the caller, but `koloft inbox update` may move it onto
another session, and that card then claims `prompting` like any other. Claiming
`prompting` for every card held each such message to a bypass session behind the dialog,
and the owner had to press Deliver in the session's own tab, so the Inbox saved them
nothing.
**Rejected**: claiming the receiver's class for every card button. A card action may name
another session and carry text the posting session wrote; claiming the receiver's class
there would let a session that asks before each command push its text into one that never
asks, the moment the owner presses a harmless-looking label. Such a message claims
`prompting`, and a bypass receiver holds it.
**Limit**: the class is the one the session was launched with. A session the owner
switched to another mode mid-session (Shift+Tab) still holds the message: only the Assist
takes `crossSessionInbound: "accept"`.
