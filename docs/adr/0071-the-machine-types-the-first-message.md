# 0071 On another machine, the machine itself types a session's first message

**Constraint**: everyone with an account on a Linux machine can read every process's command
line, so a first message given as a launch argument is open to all of them for as long as the
session lives. Claude Code and Antigravity take a first message from an argument or from their
input box, and from nowhere else that keeps the session interactive.
**Decision**: over SSH the message travels as files only the user can read, next to the tab's
start script. That script waits beside the agent for its own sign that the input box is there
(its first `idle` on OSC 7501, or Claude Code's SessionStart hook), which comes only after the
questions of a first start (trust, sign-in), then types the files through `tmux load-buffer` and
`paste-buffer`, removes them and presses Enter. tmux is given file names, never the words.
Claude Code gets small pieces that it takes as typing: it marks one long paste as words that
may not be the user's. Until its first turn begins, a message from another session and a command
Koloft would type wait. A key the user presses in those first seconds lands in the same box.
A tab on this Mac still passes the message as an argument, and so does Codex, whose window
program runs on this Mac for a remote tab too.
**Rejected**: Koloft types it from this Mac, as it does for a local Antigravity command — what
is written while the connection is dying is lost, and nothing tells Koloft whether to type it
again. An environment variable or a wrapper that reads a file — both end in the agent's own
arguments. Handing it over from the SessionStart hook — Claude Code ignores a first message from
there in its window (CC§18). The SessionStart hook as the only sign — a company's managed
settings can turn hooks off, and the message would never be typed.
