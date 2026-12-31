import { A_CLOSE_IS_ANSWERED_WITHIN_MS } from '@core/command'
import type { TextBlock } from '@core/plugin'
import {
  BACKEND_LABEL,
  SESSION_BACKENDS,
  kindsOf,
  talksWithItsOwnTool,
  whenAny
} from '@shared/sessionBackend'
import { listsModels } from '@shared/sessionPicks'
import { agentManifest } from '@core/agent/registry'
import { OWNER_QUOTE_MARKS } from '@core/ownerWords'
import { EVERY_KIND } from '../prompts/text'

const ALL_KINDS = kindsOf(SESSION_BACKENDS, 'and')
const KINDS_WITH_A_MESSAGE_TOOL_OF_THEIR_OWN = kindsOf(
  SESSION_BACKENDS.filter(talksWithItsOwnTool),
  'or'
)
const KINDS_WITHOUT_ONE = kindsOf(
  SESSION_BACKENDS.filter((b) => !talksWithItsOwnTool(b)),
  'or'
)
const KINDS_THAT_MIGHT_NOT_TAKE_A_MESSAGE_WHILE_THEIR_TURN_RUNS = kindsOf(
  SESSION_BACKENDS.filter((b) => agentManifest(b).flags.mightNotTakeAMessageWhileItsTurnRuns),
  'or'
)
const KINDS_WHOSE_MODELS_KOLOFT_LISTS = kindsOf(SESSION_BACKENDS.filter(listsModels), 'or')
const BACKEND_CHOICE = SESSION_BACKENDS.join('|')
const OWN_KIND = SESSION_BACKENDS.map((b) => `${BACKEND_LABEL[b]} starts ${BACKEND_LABEL[b]}`).join(
  ', '
)

const SESSIONS = `SESSIONS

A workspace is a folder in Koloft's sidebar. Where a command takes --workspace, give its folder name or its full path; leave it out to mean this session's workspace.

A session's name often has spaces: put it in quotes, like "Fix docs links". If you forget, Koloft still finds it: where a command takes only a name, all the words are the name; where a message or keys come after the name, the name is the first words that make up a session's name. If two sessions' names could both fit, nothing is done and you are asked for the id.

koloft session list [--workspace <workspace>]
    List every session the workspace shows in Koloft's sidebar: first the open ones, with name and state (working, asking the owner a question, finished its turn, or idle), the id of each one you reach with "koloft session send", and the path of its transcript, the file that holds its whole conversation, every turn and tool call, from its first turn on: a file you can read where you run, or machine:path for one only on a machine you reach with ssh; then the rest: closed, asleep (its tab is kept but its agent is stopped; its line says if it still asks the owner a question) or ended unexpectedly (its agent was killed or crashed; its line says how to resume it), with the machine each runs on, when it was last active and its id. A session started with "koloft session new" says who started it: "started by: you", or the name of the session that did.

koloft session read <id or name> [--last <number>]
    Print what was said in a session's last turns (1 if you leave out --last, at most 20): in the order it was said: the owner's messages, messages from other sessions and from Koloft, each question the session asked in a question box with its options and the owner's answer, and the session's replies. Works for ${ALL_KINDS} sessions, open or closed.
    Example: koloft session read "Fix docs links" --last 3

koloft workspace list
    List the workspaces in Koloft's sidebar, with each one's path and how many of its sessions are open.

koloft instructions [--workspace <workspace> | --every-workspace]
koloft instructions add [--workspace <workspace> | --every-workspace] -- "<one sentence>"
koloft instructions set [--workspace <workspace> | --every-workspace] -- "<the whole new text>"
    Read the owner's instructions for this workspace (text the owner writes that every session started in it, or in another copy of the same repository, gets last in its prompt), or propose a sentence to add or a whole new text. Propose only when the owner plainly asks you to remember something. Koloft shows the change to the owner in this session's tab and changes nothing until the owner agrees; the command waits for the answer (up to 9 minutes, so give your shell its longest timeout for it) and says whether it was changed. Sessions started afterwards follow the new text; a running session keeps what it started with. Of the workspaces' own, a session reads and changes only its own workspace's.
    With --every-workspace: the instructions the sessions of every workspace get before their own workspace's; any session may read them and propose a change.
    Example: koloft instructions add -- "Run npm test before you say a change is done."

koloft session new [--name <name>] [--workspace <workspace>] [-w <worktree name>] [--backend ${BACKEND_CHOICE}] [--model <model>] [--effort <effort>] -- "<first message>"
    Leave out --model and --effort unless the owner named a model or effort for this session, in a message, the instructions or the project's files: Koloft then starts it on the owner's default for that workspace. ${whenAny(KINDS_WHOSE_MODELS_KOLOFT_LISTS, (kinds) => `A ${kinds} model may be named by its family, and Koloft starts the newest version of it the account has; a full model id starts that very model. `)}When no account can run the model or effort, nothing starts and Koloft says why: tell the owner, and do not pick another yourself.
    Start a sibling session of your own kind (${OWN_KIND}) unless --backend picks another, and print the name to reach it by. The session's name is also the title the owner sees in Koloft{{koloft-help-session-title}}: leave --name out and Koloft makes a short title from the first message, or give a short phrase in the owner's language. It starts in this workspace, on the same machine as you, or in the one --workspace names, which may be on another machine (SSH). Unless you are the owner's butler or talk to it with your own message tool (see below), you also get its tab id; its session id shows in "koloft session list" once it starts, and "koloft session send" takes either. -w starts it in a new git worktree of its own (a separate copy of the repository), never in one that already exists: a name already taken gets -2, -3 and so on. The new session is told to report back to you; if it ends its first turn without doing so, Koloft hands its reply to you as a message from it. If it ends unexpectedly, Koloft tells you, with the command that resumes it.{{koloft-help-session-new-examples}}

How to talk to a session you started:{{koloft-help-own-message-tool}}
    Any other pair (a ${KINDS_WITHOUT_ONE} session${whenAny(KINDS_WITH_A_MESSAGE_TOOL_OF_THEIR_OWN, (kinds) => `, or a ${kinds} session talking to one`)}): use "koloft session send".

koloft session send <id or name> "<message>"
    Send a message to any session in any workspace: ${EVERY_KIND}{{koloft-help-send-but-own-message-tool}}. A closed one is resumed first${whenAny(KINDS_THAT_MIGHT_NOT_TAKE_A_MESSAGE_WHILE_THEIR_TURN_RUNS, (kinds) => `, and ${kinds} sessions only get it once their turn has ended`)}; then you are told "Will deliver when … is ready." at once, and if it never gets there you hear "[Koloft] Could not deliver to …" later.
    Report back to the session that started you, with the id it gave you. If it is not running, Koloft starts it again first.
    Example: koloft session send 0199c3f2-7a41-7c30-9e55-1d2b8f6a0c11 "Tell me what you found."

koloft session command <id or name | me> /<command> [arguments]
    Run one slash command (like /compact or /clear) in any session, or in yourself with "me". Koloft waits until that session is idle with no question showing, types the command, and hands you what it printed as a message from Koloft. The command line itself only tells you it was handed over. After /clear{{koloft-help-new-conversation-also}}, the session gets a new id: reach it by its name, or run koloft session list again. A command that opens a menu is closed with Esc, so give the command its arguments{{koloft-help-command-arguments-example}}.
    Example: koloft session command fix-login /compact keep the test plan

koloft session screen <id or name | me>
    Print what an open session's terminal shows right now: a question, a menu, a list of options, an error. When the session waits for an answer, it also prints what is asked and the command to answer it. Use it to see what a session is waiting on, or when the owner asks what a command showed that Koloft could only see on the screen.
    Example: koloft session screen "Fix docs links"

koloft session keys <id or name> <key>...
    Press keys in an open session, in order, as the owner would at the Mac. With screen, this lets you do anything the owner could do in that session: pick an option, answer every part of a question with several parts, move through a menu, approve, refuse or cancel. Key names: Enter, Esc, Tab, Shift-Tab, Up, Down, Left, Right, Space, Backspace. Any other word is typed as it is; put text with spaces in quotes. After pressing keys, run screen to see what changed.
    Example: koloft session keys fix-login 2
    Example: koloft session keys fix-login Down Down Enter
    Example: koloft session keys fix-login 3 "use the blue one" Enter

koloft session answer <id or name> --ask <code> <option number | yes | no | your own words>
    Answer the question or approval a session is showing right now. A number picks that option of a question; yes or no approves or refuses. Other words are your own answer to a question that takes one; a question that does not refuses them. To an approval or a plan, other words are a no with that reason (for an approval: what to do instead; for a plan: what to change). A question of several parts takes one line per part, all in one quoted argument (in a shell: "$(printf '2\\n1, 3')"), and a part that takes several options takes their numbers split by commas. Each question has a code of its own, printed with it by screen and by read; an answer counts only for the question its code belongs to. Without that code nothing is answered, and you are shown what is asked now, with its code: read it before you answer. Only answer the way the owner told you.
    Example: koloft session answer "Fix docs links" --ask k7qd 2

koloft session resume <id or name> [-- "<message>"]
    Resume a closed or sleeping session, and if you like send it a first message. A question it was asking the owner is asked again only once the owner opens its tab.
    Example: koloft session resume "Fix docs links" -- "Carry on with the tests."

koloft session stop <id or name>
    Close a session's tab. The session stays in the list and can be resumed.
    Example: koloft session stop "Fix docs links"

koloft session close [<id or name>]
    Close a session for good: Koloft ends it, closes its tab and takes it off the sidebar list. If it runs in its own git worktree, Koloft also deletes that worktree and its branches. With no id or name it closes the session you run it in; run that as your very last step, only when the owner asked for it. With an id or name it closes a session started with "koloft session new" by you, or by a session you started, and so on down (open, or already ended), once you have its result; or, when the owner asks, any other session, on this computer or another machine, open or ended (an open one is ended first, so do not stop it yourself). Do not resume a session to ask it to close itself. If anything in the worktree is not committed, or a commit is on no other branch and no remote branch, nothing is closed and Koloft lists what is left. Closing another session answers once it is really closed, or says why it is not and ends with an error; if that takes longer than ${A_CLOSE_IS_ANSWERED_WITHIN_MS / 1000} seconds, it says so and Koloft sends you a message with the end of it. Koloft has no merge button: to bring a worktree session's work into the main checkout, commit it in the worktree, merge its branch in the main checkout, then close. From inside the worktree, git aimed at the main checkout may be refused{{koloft-help-git-at-the-main-checkout-refused-by}}: then start a session in the main checkout with koloft session new -- "<task>" (from a worktree session, without -w it starts there), ask it to merge the branch, and close it once it reports the merge done.
    Example: koloft session close "Fix docs links"`

// CC§3 CODEX§12 AGY§25
const KOLOFT_HELP = `koloft lets you ask Koloft, the app this session runs in, to do things for its owner (the person you work for). Run it in your shell. Each command prints its answer; exit code 0 means it worked.

RULES

1. Once you start a session, keep it under your control: remember its name, and give it work and collect its results by messaging it. When you no longer need it, tell the owner.{{koloft-help-rule-open}}{{koloft-help-rule-cron}}{{koloft-help-rule-note}}{{koloft-help-workbench}}{{koloft-help-cron}}

${SESSIONS}{{koloft-help-inbox}}{{koloft-help-passwords}}{{koloft-help-chat}}{{koloft-help-github}}{{koloft-help-web-pages}}{{koloft-help-remote-web-tabs}}`

const KOLOFT_SKILL =
  "Use the koloft command to ask Koloft, the app this session runs in, to {{koloft-skill-workbench}}{{koloft-skill-cron}}list, start, message, run slash commands in, see the screen of, press keys in, answer, resume and stop sessions, read what a session said, close this session and its worktree for good, read or change the owner's instructions for this workspace{{koloft-skill-or-list}}.{{koloft-skill-web-pages}} Read this before running any koloft{{koloft-skill-web-pages-command}} command."

const KOLOFT_HELP_INBOX = `

INBOX

The Inbox is the owner's list of things outside open sessions that need their attention, a page in Koloft. A session's own questions, approvals and unexpected stops stay on its sidebar row — do not post an Inbox card for those. Post a card only when something needs follow-up outside this session (for example, a finished report or pull request with buttons that start a new session to act on it). Cards stay in the Inbox after your session closes, and sessions in the same workspace (across worktrees) share one key namespace while different workspaces stay isolated. Every button on a card starts a new session with the task you give (with the owner's own words between ${OWNER_QUOTE_MARKS}) and moves the card straight to Done.

koloft inbox post <key> -- '<card JSON>'
    Post a card, or replace an open card with that key in this workspace (alias: add). Once a card has been closed or dismissed, posting the same key again is a no-op — use a new key for a new update. Fields: title (one line, required); level (high, normal or low: high only when something is blocked until the owner acts, low for news); status (a few words); blocks, a list of: {"type":"text","text":"…"}, {"type":"quote","who":"…","text":"…"}, {"type":"facts","items":[{"text":"…","tone":"good|bad"}]}, {"type":"chain","steps":[{"text":"…"}]}, {"type":"choice","id":"…","questions":[{"id":"…","text":"…","multi":false,"ownAnswer":true,"options":[{"id":"…","label":"…"}]}]}, {"type":"input","id":"…","placeholder":"…","required":false}; actions, buttons, each {"id":"…","label":"…","style":"main|normal","takes":["<block id>"],"run":{"type":"new-session","task":"<what the new session is told; {answer:<block id>} puts in what the owner picked or wrote>"}} (workspace defaults to this session's workspace); links: {"label":"…","to":{"type":"browser","url":"https://…"}} or {"type":"session","session":"<id>"} or {"type":"settings","pane":"accounts"}. Text is the owner's language.
    Example: koloft inbox post pr-812 -- '{"title":"Pull request 812 is ready to merge","level":"normal","blocks":[{"type":"facts","items":[{"text":"checks pass","tone":"good"}]}],"actions":[{"id":"merge","label":"Merge it","style":"main","run":{"type":"new-session","task":"Merge pull request 812."}}],"links":[{"label":"Pull request","to":{"type":"browser","url":"https://github.com/o/r/pull/812"}}]}'

koloft inbox close <key> [-- "<status>"]
    Withdraw an open card in this workspace to Done (for example, when the matter was settled elsewhere).
    Example: koloft inbox close pr-812 -- "Merged"

koloft inbox delete <key>
    Delete a card and its dedup record in this workspace, when it was posted by mistake.

koloft inbox list [needs-you|closed]
    List this workspace's cards.`

export const TEXT: readonly TextBlock[] = [
  { slot: 'koloft-help', text: KOLOFT_HELP },
  {
    slot: 'koloft-help-command',
    text: `koloft help
    Show this guide.

`
  },
  { slot: 'koloft-help-inbox', text: KOLOFT_HELP_INBOX },
  { slot: 'koloft-skill', text: KOLOFT_SKILL }
]
