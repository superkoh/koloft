# Security

Koloft holds the sign-ins of the agents it runs — Claude Code tokens and keys, Codex
logins, Antigravity sign-ins and keys — hands them to processes it starts, and runs a
browser you are signed into. Please report anything that looks wrong
privately, before it goes anywhere public.

## Reporting a problem

Use GitHub's private reporting form: **[Security ▸ Report a
vulnerability](https://github.com/superkoh/koloft/security/advisories/new)**. It opens a
thread only you and the maintainers can read. Please do not open a public issue for a
security problem.

Include what you can — the version (`Koloft ▸ About`, or the dmg name), what you did,
what happened, and what you expected instead. A small reproduction is worth more than a
long description.

This is a one-person project, so expect a first reply within about a week. If a report
holds up, the fix ships in the next release and the advisory is published with it.

Only the **latest release** is supported. There are no backports to older versions.

## Where the sensitive parts are

If you want to look for problems, these are the places worth reading. Each line says
what the code actually does, not what it promises.

| Area | Where | What it does |
| --- | --- | --- |
| Account tokens | `src/main/accounts.ts`, `src/main/sealedSecrets.ts` | Claude Code tokens and keys, an Antigravity account's API key, connector credentials and the Discord bot token are encrypted with Electron's `safeStorage` and kept as one file each (mode `0600`) in `sealed-secrets` under Koloft's app data. The key that decrypts them is in the macOS Keychain. An older Koloft kept each secret in the Keychain itself: every start moves those over, and one whose move fails stays there and is used from there. Never written to `settings.json`. |
| Git accounts | `src/main/gitAccountService.ts`, `src/main/gitCredentialManager.ts`, `src/main/remote/gitAccounts.ts` | For this Mac, a pasted token, or one from a one-time code, is encrypted like the account tokens above; a sign-in on the site is kept in the macOS Keychain by Git Credential Manager. An account for another machine is kept on that machine, not encrypted, in files only your user there can read, under `~/.koloft/git-accounts`. |
| Codex logins | `src/agents/codex/main/codexAccounts.ts` | Each Codex account is a folder (mode `0700`) under Koloft's app data, used as `CODEX_HOME`; `codex login` writes that account's login file there, on disk, not in the Keychain. |
| Antigravity sign-ins | `src/agents/agy/main/agyAccounts.ts` | Each Antigravity account is a folder (mode `0700`) under Koloft's app data, given to `agy` as `--gemini_dir`. Koloft starts `agy` with `WSL_INTEROP` set, which makes it keep that account's Google sign-in in a token file in that folder, on disk, instead of in the Keychain. A background `agy` run (reading usage, for one) works on a copy of that file (mode `0600`) in a temporary folder, removed when the run ends. |
| Credential injection | `src/agents/claude/main/claudeShim.ts`, `src/agents/codex/main/codexShim.ts`, `src/agents/agy/main/agyShim.ts`, `src/agents/kit/main/toolTerminalShim.ts`, `src/main/pickRequests.ts` | Each launch gets only the picked account. On this Mac, a Claude Code session starts through a `claude` shim early on its `PATH`, which gets the account's token or key from Koloft in a file (mode `0600`) that it reads and deletes, and adds it to that one launch; a Codex session gets the account's folder as `CODEX_HOME`; an Antigravity session gets it as `--gemini_dir`, plus the key as `GEMINI_API_KEY` for an API-key account. Every Antigravity launch also gets a random token for `agy`'s own local API. When that `agy` is 1.5.10 or newer — on this Mac, or on a remote Linux or macOS machine — it goes in as the environment variable `ANTIGRAVITY_SERVER_CSRF_TOKEN`, which other users on that computer cannot read (root can). Otherwise it goes on the command line as `--csrf_token`, so the process list shows it to every user there: with an `agy` older than 1.5.10, or one whose version Koloft could not read. In a Workbench terminal on this Mac, a `claude`, `codex` or `agy` command that reaches the model goes through these shims too, which pick an account the same way (an Antigravity key comes in such a file too). A Workbench terminal on a remote machine picks no account: there the command uses whatever sign-in that machine has. Remote session tabs: see Remote workspaces. |
| Local file serving | `src/main/index.ts` (the `koloft-file` handler) | Serves `koloft-file://` to Koloft's own window and its previews. It reads whatever path it is asked for, on this Mac or, over `ssh`, on a machine that has a workspace in Koloft; there is no workspace fence. A machine with no workspace here gets no `ssh`. The in-app browser's web tabs get 403 for that scheme. |
| In-app browser | `src/main/browserSecurity.ts`, `src/plugins/workbench/main/pageRules.ts`, `src/plugins/workbench/main/sitePermissions.ts`, `src/plugins/workbench/main/extensionManager.ts` | Page permissions, navigation rules, guest `<webview>` attach checks, Chrome extension loading. |
| Agent browser control | `src/plugins/browser-control/main/cdpRelay.ts` | A Chrome DevTools endpoint on `127.0.0.1`, on an OS-assigned port. Each session tab, whatever its agent, gets its own 16-byte random path on it; a Workbench terminal is handed none. On this Mac each tab's address is also in a file under Koloft's app data, written with the default file mode, so any program you run can read it. A tab on a remote machine reaches it through an `ssh` reverse forward to that machine's `127.0.0.1` (loopback only while that machine's `sshd` keeps its default `GatewayPorts no`), with the tab's address in a mode `0600` file under `~/.koloft/tabs` there. Settings ▸ Plugins ▸ Browser control turns it off. |
| Remote workspaces (alpha) | `src/main/remote/` | `ssh` and `rsync` to a machine you name. For Claude Code and Antigravity, credentials go over as a `<tab>.env` file written mode `0600`. The remote start line reads it and deletes it, writes it again just before it starts `tmux`, and the program's own start inside `tmux` sources it and deletes it, so it touches the remote disk for those moments. A start that finds a `tmux` session of that name already running deletes it before attaching, as nothing there will read it. If a start stops between the two, the file stays until a later start on that machine finds it over 60 minutes old with no tab using it, and deletes it. An Antigravity Google sign-in then stays on the machine: the start line writes it to a token file (mode `0600`) in that account's folder under `~/.koloft/agy`, where it is kept for the next start. Codex gets the login over the connection to its app-server on the machine, which keeps it in memory only. |
| Scheduled jobs | `src/plugins/scheduled-tasks/main/cronRunner.ts` | Starts sessions on a timer. The first message ends up as an argument of the agent's own program, so the process list shows it: after `--` for Claude Code (the `claude` shim gets it as an environment variable and passes it on), the last argument for Codex, after `-i` for Antigravity. That is on this Mac, or on the machine for a remote Claude Code or Antigravity tab; a remote Codex tab's program runs on this Mac. (Measured on Linux for all three agents, before any turn ran; after a turn, and on macOS, inferred, not checked.) For a remote Claude Code or Antigravity tab the message is also written into the tab's start script, `<tab>.sh`, kept in Koloft's app data here and under `~/.koloft/tabs` on the machine until the tab's files are cleaned up. For Antigravity, a first message that starts with `/` is typed into the session instead, once it is ready. If Koloft quit in the middle of a run, the reopened session gets one message from Koloft to carry on. |

## Known, and accepted

**`adm-zip` — [GHSA-xcpc-8h2w-3j85](https://github.com/advisories/GHSA-xcpc-8h2w-3j85),
high.** A crafted ZIP makes it allocate 4 GB, which is a denial of service, not code
execution. It reaches Koloft through `electron-chrome-web-store`, which uses it in
exactly one place: unpacking a downloaded Chrome extension. So triggering it means
installing an extension whose package was built to do this — you have to go and get it.

There is no fixed release of `adm-zip` to move to, and forcing a major-version override
onto a package Koloft does not call itself would change the extension-install path, which
has no automated coverage. So this one stays, knowingly. Dependabot will keep reporting
it; this paragraph is the answer.

## Deliberately not security boundaries

Reports about these will be closed as working-as-intended:

- **A Workbench terminal tab refuses to run an interactive agent** (`claude`, `codex`
  or `agy`). That is product
  routing so sessions stay bound to their tab, not a sandbox. Ways around it are not
  treated as vulnerabilities.
- **An agent driving the in-app browser sees the pages you are signed into.** That is
  the feature. The switch in Settings ▸ Plugins ▸ Browser control is the control.
- **A `file://` page open in the in-app browser can read any local file** with `fetch`,
  XHR or an iframe, outside its own folder too. Koloft ships Electron's default
  `GrantFileProtocolExtraPrivileges` fuse on, and keeps it that way on purpose.
- **Settings ▸ Accounts ▸ Skip permission prompts** starts sessions with each agent's own
  flag for this (its `flagsThatSkipItsPermissionPrompts`): `--dangerously-skip-permissions`
  for Claude Code and Antigravity, `-a never -s danger-full-access` for Codex. That is what
  the switch is for, and it does what its name says. It never overrides a permission flag
  or mode you picked yourself.

## Scope

This is about Koloft itself. Problems in Claude Code, in Codex, in Antigravity, in
Electron, or in a Chrome
extension you installed belong to those projects — though if Koloft uses one of them in
a way that makes the problem worse, that part is ours and worth reporting.
