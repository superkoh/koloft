# 0062 A remote tab's Playwright MCP reaches the Workbench browser through a relay on the machine

**Constraint**: the owner's Playwright MCP server reads `PLAYWRIGHT_MCP_CDP_ENDPOINT` once,
when Claude Code starts it, and keeps that address for its whole life (PLATFORM§17). On a
machine reached over ssh the Workbench browser's address changes on purpose: each new ssh
connection gets a new port, since asking for the old number can land on another account's
program, and each tab a new secret, since the old one may have been read off that port
(PLATFORM§33). A remote tab lives in tmux through all of that, and the first address is not
there yet when it starts.
**Decision**: while browser control is on, a remote Claude Code tab starts a small Node
program next to `claude`. It listens on a 127.0.0.1 port of its own with a random key of
its own, and `claude` gets that address in its environment only: never on a command line,
in a file or in a log. For every new connection it reads the tab's current address file,
checks that the port is held by this user, as the machine's `playwright-cli` does (and like
it cannot on a Mac, which has no `/proc/net/tcp`), and passes the bytes on. When the file
changes or goes (ssh came back, browser control was turned off) it drops the open
connections, so the MCP server connects again by itself. It ends with the tab's tmux pane. The key sits in the address's query, the part Playwright
leaves out of its error texts. A tab that takes over a tmux session writes its id next to
the id that started it, and the relay and `playwright-cli` read the address of that tab,
because the programs in that session still know only the first id.
**Rejected**: a link from the first id's address file to the new one's — Koloft writes both
files, so a link left behind pointed a tab at another tab's browser. A fixed port and a
fixed secret for the forward itself — any account on the machine could take the port while
ssh is away and read the secret off the next connection.
Handing the address over at launch — dead after the first reconnect or Koloft restart.
Changing the owner's MCP entry on the machine, or putting an `npx` of Koloft's in front of
theirs — Koloft writes nothing into the owner's files there, and an entry can start the
server in any way.
**Cost taken**: one more Node process for each remote Claude Code tab, also when the owner
has no Playwright MCP there, as on this Mac the address is handed over without looking.
While browser control is on, the owner's server never starts a browser of its own on the
machine any more: with Koloft closed, or a machine whose sshd refuses port forwarding, its
tools fail and say why. While the Mac sleeps and ssh has not noticed, a call only ends at
Playwright's own limit of 30 to 60 seconds, with no reason given (PLATFORM§17). A remote Codex or Antigravity tab gets none of this
yet (GitHub issue #3113).
