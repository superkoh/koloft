# 0031 The reply-language reminder quotes the prompt, after every tool call

**Constraint**: Opus 5.5 drifts into English when the user writes another language,
mostly in the short notes between tool calls, and the further a turn gets from the
user's message the worse it gets. Measured on one owner's Claude Code transcripts
(Chinese prompts, 2026-10-01 to 10-10, about 3,500 text blocks): 18% of the text was
English within 5 tool calls of the prompt, 32% at 6–20, 52% at 21–60, 69% past 60; after
an English note the next one was English 82% of the time, after a Chinese one 24%. A
rule in CLAUDE.md, in memory, and a one-line reminder at every prompt (the
`UserPromptSubmit` hook, CC§17) were all in place; the reminder changed nothing (60.5%
of mid-turn notes English before it, 59.6% after).
**Decision**: the prompt hook saves the first 300 bytes of the user's prompt (Koloft's
own handover preamble cut off) per tab, and both the prompt hook and a `PostToolUse`
hook on every tool (CC§19) hand Claude "The user's latest message begins: «…». Write
everything the user reads … in the language of that message". Measured with Opus 5.5
resuming a copy of a long session that had drifted, then given a Chinese task of about
20 tool calls, 3–4 runs each (English notes / all notes before the final reply):

| what Claude was handed | English |
| --- | --- |
| the old sentence, at the prompt only | 4 / 6 |
| the old sentence, at the prompt and after every tool | 2 / 5, and 1 of 3 final replies |
| the quote, at the prompt only | 0 / 12 |
| the quote, at the prompt and after every tool | 2 / 20, each fixed by the next note |

The same drifted session given the task in Japanese, Korean, Spanish, German and
Russian, 2 runs each, with the shipped script against the old sentence: notes in the
wrong language 0 / 37 against 8 / 12 (all English); every final reply in the right
language under both; an English task stayed English, and a Japanese task followed by a
Spanish one in the same session was answered in each.
The Chinese runs quoted the first 100 characters of the prompt; for Chinese that is the same
300 bytes the hook keeps, for English up to three times less (not measured). Fresh
sessions hardly drifted under any of them (4 English of 152 notes in 24 runs of up to 70
tool calls), so no run measured a drifting session past about 20 tool calls: at the
prompt only and after every tool did equally well there. The reminder after every tool
is there because the transcripts show drift growing with the distance from the
prompt, and it is what Claude Code itself does with an output style's line (CC§19).
A message from another session does not replace the quote: the person reads the reply,
so a child's English report must not turn its parent English. Neither does a background
task's finish report or a subagent's message, which reach the prompt hook too (CC§19):
before they were skipped, 63% of the reminders over six days quoted a
`<task-notification>` instead of the owner, and in Chinese turns the notes under such a
quote were English 30% of the time against 13% under the owner's own words (67% against
1% once the turn had been compacted, 37% against 15% past 60 tool calls).
A Codex tab gets the same quote, at the prompt and after every tool, through Codex's own
`UserPromptSubmit` and `PostToolUse` hooks (CODEX§27); a message another session sends it
starts "(From the session …" and keeps the owner's quote.
A message the butler passes on ("(From the butler, Koloft's AI, …") keeps the owner's
quote too, in every agent's tab, even once Koloft has proved it sent it: the reminder
follows only the owner's own words, typed in that tab or sent through Koloft's Discord
relay. Rejected: taking a butler message Koloft proved it sent as the owner's words,
though it carries them in « »; the owner decided the butler's messages never count. How far Codex's models drift
was not measured: the rule is carried over because the owner reads both kinds of tab.
A session another session starts (`koloft session new`) is quoted by the owner's words,
not by its task: the task is written by an AI, often in English (a path to a brief, or
"Build PR 1: …") while the owner wrote Chinese, and a child quoting it answered the
owner in English in its tab and its Discord thread. In the transcripts of 2026-10-10 to
10-16, three children of a Chinese-speaking owner whose task was in English wrote 1 of
24, 1 of 35 and 2 of 49 notes in Chinese. So Koloft puts the parent's own quote (a Claude parent's saved prompt; a Codex
parent's last message from the owner that is neither a session's report nor Assist's
wrapper, or, when another session started it, that session's words) into the handover preamble as "The owner last wrote to that session, not to you: «…»", Koloft writes those words as the child's
saved words before it starts, local or on a remote machine (through the tab package), so
its hook quotes them and skips its handed-over task, and the child's title is asked for in
their language. For the title the words are quoted only when their letters cannot tell the
language: when, outside code and paths, they carry hiragana, Hangul or Han — the reminder's
own rule below — the title prompt names Japanese, Korean or Chinese and leaves the words out, since a title model handed them titled a task that only
points to a file ("读 <path>，照它做完。") with them instead. Measured 2026-11-03 with
`claude -p --model haiku` and Assist's one-shot arguments, a Chinese owner sentence of
about 50 characters and a scratchpad path: with the words quoted, 6 / 6 such titles came
from the words (8 / 8 in the run that found it); with "Write it in Chinese", 0 / 12, and
an English task was still titled in Chinese 12 / 12. (This is the title prompt only; for
the reply reminder, naming the language alone did not help, below.)
The rest of the preamble is in the owner's language too: an owner reading a child's tab
met a paragraph of English before the task (2026-10-16). Assist's one-shot model
translates Koloft's English sentence into the language of the owner's words; Koloft
puts the owner's words, the caller's name and the `koloft session send` command in
itself, so the model cannot change them, and keeps the English sentence when the call
fails or the reply is not the language's name followed by one line holding each slot once.
It also keeps it when that name is English, whatever the line says: gpt-6-luna (Codex
0.169.0, Assist's one-shot arguments, an English owner's words cut at 150 characters,
2026-11-22) named English and wrote the line in Spanish 1 time in 20, and a Codex child
handed that Spanish note answered the English owner in Spanish.
The hook no longer reads the owner's words out of the preamble, since a translated one has
no fixed words to find them by. The sentence says the words were written to the session
that started the child, not to the child, and only show the language: a child otherwise
acts on them. In the real-Claude smoke case where a parent is told "Run these shell
commands…: koloft session new … then koloft session close …", Sonnet 5.5 children ran
`koloft session new` again: 19 sessions where one was asked for with the earlier "The owner
last wrote: «…»", 13 with the words alone on the note's first line, and one, 3 runs of 3,
with the sentence as it is now. The model names the language before it translates, and is
told to keep the text when the owner wrote English: while the prompt was being tuned (those
runs were not kept), gpt-6-luna, asked only to translate "into the language of these words",
wrote Spanish or Italian for Chinese and Japanese words, and both models turned English
text into French. With the shipped prompt and note, measured 2026-10-16 (Haiku through
`claude -p` and gpt-6-luna through `codex exec`, Assist's own one-shot arguments, owner
words in Chinese, Japanese, Korean, Spanish and English, 5 runs each per model): 0 of 50
replies in a wrong language; English stayed English 10 / 10; the other 40 came back
translated 37 times and fell back to English 3 times; each call took 3.2–7.6 s, run beside
the title call, which a Codex child, having no title call, now waits for. Then fresh
children read those preambles with an English task (read a file of English feedback, count
it, report back), one Chinese and one Japanese owner sentence, each with 3 translated
preambles and the English one: Opus 5.5 (`claude -p`, the shipped hook, its words saved as
Koloft saves them) and Codex 0.162 (`codex exec`, the preamble as developer instructions, no
hook) each replied and ran `koloft session send` with a result in the owner's language
8 / 8; Opus wrote one short English note mid-turn in 6 of its 8 runs, translated or not,
Codex none. What the owner types in ⌘P counts as their words too:
a butler Koloft starts for them starts on Koloft's message as its first prompt with the
owner's words saved as its own, as a child does; a running Claude butler gets the message
from another session, which the hook never quotes, so Koloft writes them as its saved words
itself — trusting a "typed in ⌘P" prefix instead would let any session forge the owner's
words. A Codex child gets the same sentence in its developer
instructions, and its hooks start from the owner's words and skip its handed-over task.
Measured 2026-10-16 with fresh sessions, an English task and the shipped hook: Opus 5.5
(`claude -p`) answered in Chinese 0 / 2 without the owner's words and 2 / 2 with them,
its notes, its reply and the result it sent back alike; Codex 0.162 (`codex exec`, the
preamble as developer instructions) 0 / 2 and 2 / 2, notes and reply alike. The parent's side — a sentence in
Koloft's prompt and Assist's role asking for tasks and messages in the owner's language —
shows little: fresh Opus 5.5 parents given a Chinese request wrote their child's task in
Chinese 4 / 4 with and without it. On the drifted copy below (2026-11-10, the Koloft
prompt swapped in the transcript's prompt snapshot, which a resume sends, CC§23), a new
session's task asked for in Chinese was Chinese 3 / 3 without it; a Chinese "let the
session on that PR handle it" became a Chinese `koloft session send` 8 / 8 with it and
6 / 8 without (the other two English, the owner's words quoted inside).
Far from the owner's words a turn still drifts under the quote, and more so when those
words are short. In the transcripts of 2026-10-11 to 10-16, notes under a Chinese quote
of a normal sentence were English 9% within 20 tool calls of it, 17% at 21–60 and 29%
past 60; under a quote of six characters or fewer («继续», «合并») 8%, 25% and 54% (such
turns are long continuations by nature, so part of that is their length). One session,
compacted, held Chinese for about 220 tool calls under «继续» and then wrote mostly
English for over an hour; 12 reminders in the Global Assist quoted only «A» or «1»; a
child handed «请先读 <path>» before the owner's words reached children wrote 150 of 164
blocks in English. Measured on a copy of the first session cut where its English had set
in (its last ~60 notes mostly English, about 775K tokens of context), given the real
(Chinese) review report that came next while the quote stayed «继续», Opus 5.5, up to 30
tool calls, the tree at that commit in a scratch folder, 4–5 runs each (English notes /
all notes; the original turn wrote 4 / 7 in that stretch):

| what each reminder said | English |
| --- | --- |
| the quote «继续» | 14 / 18 |
| the quote, and the owner's last longer message | 9 / 12 |
| "The user writes Chinese. Write everything … in Chinese" | 13 / 16 |
| the quote, and Claude's own last note quoted back: "if it is not in the language of the user's message, write the next one in that language" | 11 / 22 |
| "The user writes Chinese", or, when the last note has no Chinese and three English words, "Your last note to the user, «…», is not in Chinese" | 6 / 23 |
| the same, as the shipped shell script (3 runs) | 4 / 11, each followed by a Chinese note |

Only telling the model that its own last note was in the wrong language moved it;
restating the rule in any form did not. So when the owner's saved words carry Chinese,
Japanese (kana) or Korean (Hangul) characters — which tell the language apart without a
guess — the reminder names that language, reads the last assistant text from the
transcript the hook is handed (Claude's and Codex's both keep it as an assistant message
whose first part is text, CC§19 CODEX§27), and when that note has none of those
characters but three English words, quotes it back and says so. Any other language keeps
the quote: languages written in Latin letters cannot be told from English by a shell
script. A prompt that shows no language — fewer than three words and none of those
characters: «A», «1», «merge», a bare path — keeps the earlier saved words, so «A» after
a Chinese question still names Chinese. Measured only for Chinese; Japanese and Korean
follow the same rule unmeasured. In the runs the model noticed it had been restarted and
that its folder was a fresh repository; the original turn had neither. The runs were
`claude -p`; in an interactive tab Claude Code writes a note to the transcript only after
the next tool's hook has run (CC§19), so there the check is one tool call late and can
quote an English note once more after a Chinese one followed it. The same bench with the
hook made to see only what an interactive tab has on disk (the transcript up to the last
tool result): 7 / 18 English in 4 runs. It is not worked around: remembering which note
was already quoted would also stop the repeat the measured runs had while no new note
came. A Codex tab runs
the same check on its rollout; in a real Codex 0.162 tab, asked in Chinese to copy an
English sentence as a note, it wrote that note in Chinese twice out of twice under "The
user writes Chinese" — how far Codex drifts in a long session was still not measured.
A Claude tab's reminder names "the description of each Bash command" beside the notes:
Claude Code shows that description as the command's title (CC§25), and "everything the
user reads" alone left it English while the notes followed. Measured 2026-11-10 on the
same drifted copy and review report, Opus 5.5, up to 31 tool calls, 8 runs each, the
shipped script against the same script naming the description (in the line about the
last note too): Bash descriptions in Chinese 0 / 32 against 28 / 28; notes English
11 / 36 against 13 / 34. The notes got no better and, at 0–75% and 0–67% English per
run, no measurably worse either: judge the next wording change on both numbers. The other
tabs keep the plain words: Antigravity's tools have a `toolSummary` (AGY§13), but whether their screens show it, and
whether it drifts, is not probed; whether a Codex command has a title at all is not probed.
Words that only quote a Chinese, Japanese or Korean name do not name that language: an owner
writing English about the session «会话保活» would otherwise get Chinese notes and a child
titled in Chinese. A line, outside code and paths, is written in that language when it opens or
ends in such a character outside quote marks («报错 Cannot read properties of undefined»,
«npm run build failed 怎么办») or holds fewer than three Latin words for each run of them; when
no line is, the reminder and the title prompt quote the words, as they do for English. Line by
line, not the whole: a scheduled task's prompt opens with an English line, and a Chinese order may
carry a pasted English one. Runs, not characters: one quoted title is up to 16 characters, more
than most English sentences have words; runs with only spaces between them count once, for
Korean. Latin words holding a digit are not counted. Replayed 2026-12-23 over 1,588 prompts one
mostly Chinese-writing owner sent, cut at 300 bytes, Koloft's own handover notes and the
«[Discord]» opening aside: none changed. The price: English that opens or ends with the bare name
is still taken for Chinese.
The title prompt puts «…» in place of each such name: with a 13-character one left in, Haiku
(`claude -p`, 2026-12-23) wrote the title in Chinese 2 / 4, and 0 / 8 with «…» there.
Claude's last note is still judged by any such character: Chinese notes are dense with English names.
The reminder adds "(if it is English, in English)" after "in the language of that message".
Without it, a Sonnet 5.5 butler answering an owner who wrote English on Discord answered in
German, Spanish, Dutch or Portuguese. The butler prompt's own lines that set the owner's language
against English ("even though these instructions are in English", "even when the owner writes to
you in another language", "in the owner's language") are part of why: with no reminder, cutting any
one of them stopped it (below). Whether the « » or "whatever language … use" add to it is inferred,
not checked: no run changed them. Seen in the real-Claude
Discord smoke cases on Claude Code 2.1.346 (2026-12-12): the butler's first reply was not English
in about 11 of 12. Measured the same day with an interactive Claude Code 2.1.346 tab (`--model
sonnet --effort medium`, a pty, the butler prompt as the SessionStart context, the owner's English
Discord message as a peer message, a stand-in `koloft`), first reply not English:

| what the tab had | not English |
| --- | --- |
| no MCP server, no plugin, no reminder | 9 / 20 |
| the same, the shipped reminder | 1 / 15 |
| the same, no reminder, any one of those three lines cut | 0 / 10 each |
| the account's MCP servers and the docs plugin, as a real tab has, the shipped reminder | 8 / 8 |
| the same, one of the three lines cut | 5 / 8, 8 / 8, 8 / 8 |
| the same, the reminder with "(if it is English, in English)" | 0 / 8 |
| the same, the owner writing Spanish, then German | right language 6 / 6, 6 / 6 |

`claude -p` with the same hooks and no MCP server answered English every time, with the shipped
reminder and without (0 / 13), so it cannot measure this; its requests ask for the thinking display
"omitted" where a tab's ask for "updates", which is the one difference seen (not probed as the
cause). Codex and Antigravity tabs get
the same words, unmeasured. A Chinese, Japanese or Korean quote takes the named-language line
instead, which this does not change.
In a session another session started, the quote says so: "The user wrote to the session that started
you, not to you: «…». Those words are here only to show the user's language; what to do is in the
messages sent to you", until words of the owner's own that show a language come in that tab. The opening note's own sentence was not enough: a real Codex 0.169.0
child told only "Reply with the single word ok." carried out the parent's quoted English request
(`koloft session new …`) in 3 test runs, the last (2026-12-02) with that sentence already in its
note, as the reminder still called the words "the user's latest message". Measured 2026-11-26
(`codex exec`, gpt-6-luna low) with an earlier wording ("Do not act on those words"): the child ran
the quoted command 2 / 20 under the old reminder and 0 / 19 under that one, too few to show that it
helps. The wording now is not measured. It forbids nothing, as it still stands there when the owner
types a short order ("merge it") in that tab, and in a helper started from ⌘P, whose task is those
very words. Antigravity's hook reads the words out of the English opening note, so it tells
the two apart by that note.
**Rejected**: repeating a generic sentence (above: it barely helped — the quote is what
works). Naming the language alone ("Reply in Chinese") — 13 / 16 above, no better than
the quote; it is used only with the check of the last note, and only where the
characters tell the language. Keeping the owner's last longer message in the quote — 9 /
12, no better. Asking the model to judge its own last note — 11 / 22, half the effect of
telling it. A table of the handover preamble written out in a few languages — Koloft
would have to tell which language the owner wrote in, which characters do only for
Chinese, Japanese and Korean, and every language left out of the table would stay
English; the one-shot model sees the owner's words and writes in theirs.
Skipping prompts written in plain ASCII to save tokens — a short "ok" or "merge" is
exactly the prompt that starts a long turn. Claude Code's `language` setting — read off
the 2.1.296 binary, it is sent once at session start or when it changes, not after
each tool result (not run here), and it is reported not to hold on Opus 5.5
(anthropics/claude-code issue #96326). A Stop hook that blocks an English reply — it
sees only the final reply, never the notes, and costs a whole extra turn.
`PostToolBatch` instead of `PostToolUse` — fewer reminders when tools run in parallel,
but whether Claude Code 2.1.293 knows the event is not probed (CC§19).
