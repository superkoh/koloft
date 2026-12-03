# 0055 A remote Codex tab's playwright-cli runs outside Codex's sandbox, without asking

**Constraint**: on a Linux machine each command Codex runs in its sandbox gets a process
namespace of its own, and every process left in it dies when the command ends, so the
daemon `playwright-cli open` starts is gone before the next command; inside the sandbox
the CLI also cannot install itself under `~/.koloft` or write its cache (CODEX§26). A
remote Codex tab on Codex's default `workspace-write` could therefore never drive the
Workbench browser past one command.
**Decision**: the owner chose that while browser control is on, Koloft's own Codex home on
the machine holds the rule `prefix_rule(pattern=["playwright-cli"], decision="allow")` in
`rules/koloft-browser.rules`, so a command made only of `playwright-cli` calls runs outside
the sandbox, with no question to the owner, under every sandbox mode and approval policy;
a tab started while browser control is off removes the file. Whatever playwright-cli can
do then happens outside the sandbox unasked: `run-code` runs Playwright code in its own
Node process, and Koloft's wrapper turns on unrestricted file access, so a screenshot or
an upload may reach any path. This is the same trade ADR-0048 made for the Playwright MCP
tools of a Codex tab on this Mac, `browser_run_code_unsafe` included. The owner's own
`~/.codex` on the machine is not touched.
**Rejected**: no rule — only a tab with the sandbox off could use the browser, so a default
remote Codex tab still could not. Leaving it to the model to ask for each command to run
outside the sandbox — Codex offers only "yes" or "no" there, no "always" (CODEX§26), so the
owner would answer every browser command.
