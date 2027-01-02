# Antigravity CLI contract ledger

Measured facts about Google's Antigravity CLI (`agy`) that Koloft depends on and that
**reading Koloft's own code cannot reveal**. Claude Code, Codex and the
platforms have their own ledgers. Each entry says how it was established; a disproven
entry is corrected in place, never kept for history. Code cites a section with an
`// AGY§N` marker.

**How everything here was established, unless a bullet says otherwise**: agy 1.3.6,
the Linux arm64 build from the official installer, in Debian bookworm Docker
containers (no D-Bus, mostly `--network none`, sometimes behind a logging HTTPS proxy),
October 2026. The command line, storage, hooks, keys, local API, title slot, `-p`
output and account-folder links were then measured again on agy 1.4.0 (build
`1.4.0-5281842794987520`, Linux arm64) and none had changed. The macOS facts come from
a throwaway macOS 27 virtual machine (tart, no screen) running agy 1.3.6, started
inside the desktop login session so the Keychain works. A bullet measured only on
1.4.0 or only on macOS says so. Stand-ins, none needing a Google account:

- a **fake Gemini server**: `"modelProvider":"gemini"` in `settings.json`, a made-up
  `GEMINI_API_KEY`, and `GOOGLE_GEMINI_BASE_URL` pointing at a local server that
  answers the one call agy makes (§2), and can make agy call its tools;
- a **fake Google sign-in**: Google's OAuth and Code Assist endpoints faked behind a
  local CA (`SSL_CERT_FILE`) and an HTTPS proxy that logged every request and the
  Bearer token it carried;
- a **fake update manifest** serving a "newer" version;
- a **terminal**: a pty driver that answers the TUI's queries (DA1, DA2, DECRQM, OSC
  11, OSC 7501, XTVERSION, cursor position), or tmux 3.3a where a bullet names it.

Nothing ran against Google's real servers, except the one `agy update` §3 names, which
only downloaded the public release.

## §1 The command line

- `agy` starts the TUI (text user interface). `agy --version` prints only the version
  (`1.3.6`, `1.4.0`); `agy version` exits 2. `--version` and `--help` create no files.
- `-c` / `--continue` resumes the conversation saved for this folder (§8,
  `cache/last_conversations.json`). `--conversation=<id>` resumes by id. With an unknown
  id the TUI says `conversation "<id>" not found` and starts a new conversation; `-p`
  prints that as an error and exits 1 without asking the model (1.6.6 and 1.6.7, macOS
  and Linux arm64, 2026-12-31, 2 runs each).
- Other flags: `--mode accept-edits|auto|plan`, `--dangerously-skip-permissions`,
  `--sandbox`, `--model`, `--effort`, `--add-dir`, `--agent`, `-i`, `-p`,
  `--output-format`, `--input-format`, `--print-timeout`, `--json-schema`. `-p` with
  `-i` exits 2.
- Subcommands (`agy --help`, the same list on 1.6.4 to 1.6.7, macOS, and on 1.6.6 and
  1.6.7, Linux; 1.4 to 1.6.3 not checked): `acp`, `agent`/`agents`, `agentview`, `changelog`,
  `conversations`, `help`, `install`, `login`, `logout`, `mcp`, `mic-serve`, `models`,
  `plugin`/`plugins`, `remote-control`, `server`, `update`, `usage`. 1.3.6 (Linux,
  2026-10-17) had no `acp`, `agentview`, `conversations`, `login`, `logout`, `server` or
  `usage`; none of its subcommands opened the TUI.
- **`agy agentview` opens the TUI**, as `agy` alone does: both sent OSC 7501, `?1049h`
  and `?2004h`. The other six new ones sent none of the three: `login` prints a web
  address and waits for a pasted code (the container had no browser), `login --status`
  exits 1; `logout` exits 0 (`Not currently signed in.`); `conversations` prints its
  help, `conversations list` exits 0; `server status` exits 0 (`Status: inactive`),
  `server` and `server run` print the sign-in address; `usage` exits 1; `acp` waits on
  standard input. Measured 2026-12-30, agy 1.6.6 linux-arm64, Docker with no network,
  signed out, a python pty, one run each, watched for 8 s. Signed in: not probed.
- **`agy acp` calls the model, on the account `--gemini_dir` names.** `agy
  --gemini_dir=<dir> acp`, driven over its JSON-RPC (`initialize`, `session/new`,
  `session/prompt`), sent the fake Gemini server the prompt with the key it was given and
  made nothing under `HOME`. `acp --login` signs in, then exits (its `--help`; not run).
  The word after `-p` is the prompt even when it names a subcommand: `agy -p usage` and
  `agy -p login` each got the model's answer. `server run` on the API-key route exits:
  `shared CLI server requires saved CLI credentials (not signed in; …)`; `usage`
  there exits 2, `not available with a Gemini API key`. Measured 2026-12-30, agy 1.6.6
  linux-arm64 (sha512 checked), Docker with no network, one run each.
- **A TUI ended by a signal exits 0, as if the person had quit.** Sent to an idle TUI on a
  Mac: SIGTERM exits 0 after about 60 ms, SIGHUP 0 after 75–140 ms, SIGINT 0 after 22 ms
  (it prints `CLI error: program was killed…`); only SIGKILL shows as the signal. What it
  prints on SIGTERM and SIGHUP is byte for byte what `/exit` prints. The person's own ways
  out are as quick: from the last key, `/exit` 84 ms, Ctrl+C twice 79 ms, Ctrl+D twice
  82 ms, each with code 0; the folder trust question takes 2 s after Esc (§5). So an exit
  with code 0 and no key in the seconds before it came from outside. Measured 2026-12-30,
  agy 1.6.6 darwin-arm64, a python pty, the fake Gemini server, one or two runs each.
  While the model's answer was still awaited:
  `/exit` 74 ms, Ctrl+D twice 75 ms and SIGTERM 57 ms, each with code 0; Ctrl+C twice only
  stopped the turn.
- Flags that take a value: `--add-dir`, `--agent`, `--conversation` (`-r` and `--resume`
  too), `--effort`, `--hub-port`, `-i`/`--prompt-interactive`, `--input-format`,
  `--json-schema`, `--log-file`, `--mode`, `--model`, `--output-format`,
  `--print-timeout`, `--project`, `--settings`; `-p`/`--print`/`--prompt` run one prompt
  without the TUI. Flags parse Go-style, so `--flag=value` works too.
- Before `models`, `agents` or `agent`, a `-p <text>`, `-i <text>`, `--input-format
  stream-json` or `--json-schema` exits 2 since 1.6.7; 1.6.6 ran the prompt or dropped the
  flag. `--gemini_dir`, `--csrf_token`, `--log-file`, `--model` and `--conversation`
  may stand there on both (macOS and Linux arm64, 2026-12-31, 2 runs each).
- Hidden flags, missing from `--help` but working: `--gemini_dir=<absolute path>`
  (§4) and `--csrf_token=<value>` (§16). `--app_data_dir` exists too: an absolute path
  fails with "must not be absolute", a relative one lands under the gemini dir.
  `--server_port`, `--language_server_port`, `--lsp_port`, `--http_server_port` and
  `--port` are unknown flags (agy prints its help).
- A first message at launch (1.4.0): `-i "<text>"` and `--prompt-interactive "<text>"`
  send it at once and stay interactive (SessionStart, PreInvocation, PostInvocation,
  Stop fire as for a typed message; 7501 `idle` comes 30–50 ms before `working`).
  `agy "<text>"` exits 2: `Error: unexpected argument "<text>". Prompts are read only
  from -p/--print, -i/--prompt-interactive, or stdin…`.
- The `-i` text is in the process's command line: `ps -eww` and `/proc/<pid>/cmdline`
  both showed `agy --gemini_dir=… -i <text>` for the whole 8 s watched (2026-12-03,
  agy 1.5.10 and 1.5.13 linux-arm64, Docker, no network, a scratch `HOME`, signed out,
  so no turn ran). It is still there after the turn (1.6.6 and 1.6.7, `ps -A -ww`, macOS
  and Linux arm64, 2026-12-31, one run each).
- No flag or environment variable adds a system prompt. `ANTIGRAVITY_CONVERSATION_ID`
  set at launch is ignored: there is no way to choose a new conversation's id.
- `/exit` prints `Resume with -c (or command below):` and `agy --conversation=<id>`,
  then exits 0.
- **Every way a person quits exits 0**: `/exit`, `/quit`, Ctrl+C twice and Ctrl+D twice
  at the prompt (the first press shows "press ctrl+c again to exit"; Ctrl+C was pressed
  0.3 s and 0.8 s apart, Ctrl+D 0.3 s apart). Measured 2026-10-29, agy 1.3.6 on Linux in Docker, a python pty
  answering the terminal's queries, the API-key route with the folder trusted (§5).
  The same on macOS: all five exited 0, 3 of 3 runs each (2026-11-09, the manifest's
  1.5.3 darwin arm64 build, sha512 checked, in a throwaway macOS 26.6.2 tart VM with no
  screen, the API-key route against a fake Gemini server with `--gemini_dir`, the folder
  trusted and onboarding seeded, a python pty answering the terminal's queries, each quit
  sent 10 s after launch at the prompt, the code read by `waitpid`).
- `AGY_CLI_NONINTERACTIVE_HEADLESS=1` or `AGY_CLI_INTERACTIVE_HEADLESS=1` without a
  terminal exits at once with `could not open TTY`.
- `agy changelog` downloads the list from
  `raw.githubusercontent.com/google-antigravity/antigravity-cli/…/CHANGELOG.md`;
  offline, the 1.4.0 binary shows its built-in copy, whose newest entry is 1.3.6.

## §2 What agy sends the model

- On the API-key route the only call is `POST
  /v1beta/models/<model>:streamGenerateContent?alt=sse`, with headers
  `x-goog-api-key` and `user-agent: google-genai-sdk/1.75.0 gl-go/…`. No model-list or
  token-count calls.
- One Server-Sent Event is a whole answer:
  `data: {"candidates":[{"content":{"role":"model","parts":[…]},"finishReason":"STOP"}],"usageMetadata":{…}}`.
  A `functionCall` part makes agy run a tool.
- Each new conversation makes two calls: `gemini-3.1-flash-lite-preview` gets the
  first prompt with no tools, and its answer becomes the title (§8);
  `gemini-3.1-pro-preview` does the turn with 13 tools (§13), a `systemInstruction`
  and `thinkingBudget:1024`. `-p` runs did the same on 1.3.6.
- **On 1.5.16 a `-p` run makes only the turn call.** The TUI still makes both (the
  title call with no tools, then the turn call, which now carries 15 tools); `agy -p
  "<text>"` sent `gemini-3.1-pro-preview` one request and no title request, also in
  the 3 s after it exited 0 (3 of 3 runs, each in a new `--gemini_dir` folder).
  2026-11-24, agy 1.5.16 linux-arm64 from the manifest (sha512 checked), in the e2e SSH
  lab image (Docker, Debian 12.15, plain user), API-key route on a fake Gemini server on
  that machine that logged each request's model and tool count.
- The user's words arrive wrapped:
  `<USER_REQUEST>\n…\n</USER_REQUEST>\n<ADDITIONAL_METADATA>…local time…</ADDITIONAL_METADATA>`.
  The first turn also carries a `<USER_SETTINGS_CHANGE>` block.
- **Since 1.6.5 earlier thinking goes back to the model with or without a signature.**
  2026-12-29, 1.6.5 against 1.6.4, Linux arm64, `-p` then `--conversation`, the API-key
  route, one run per case. With a signature on the thought or on the answer both send the
  `thought` part; with none, or one only on a tool call, 1.6.5 sends it and 1.6.4 does not.
  The transcript's keys are the same.
- These files reach `systemInstruction` as `<RULE[user_global]>` or `<RULE[<path>]>`
  blocks: `~/.gemini/GEMINI.md`, `~/.gemini/config/AGENTS.md`,
  `~/.gemini/config/GEMINI.md`, `<workspace>/AGENTS.md`, `<workspace>/GEMINI.md`.

## §3 Install, version and self-update

- The installer (`curl -fsSL https://antigravity.google/cli/install.sh | bash`) reads
  `https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/<platform>.json`
  (`{version, url, sha512}`), downloads a tarball from
  `storage.googleapis.com/antigravity-public/antigravity-cli/<ver>-<build>/…`, checks
  its sha512, unpacks it in `~/.cache/antigravity/staging` (left empty), copies the
  binary to `~/.local/bin/agy` (or `--dir`), then runs `agy install`. It installs the
  current release (1.4.0 on macOS in October 2026, 1.5.29 on 2026-12-11). If `~/.local/bin/agy` already exists it
  exits 0 and does nothing.
- The binary is one 207 MB file, no launcher script (Linux 1.3.6). On 1.5.16 the
  arm64 tarball, `…/linux-arm/cli_linux_arm64.tar.gz`, is 93 MB (92,724,848 bytes) and
  holds one file, `antigravity`, of 258 MB (257,774,256 bytes). The Linux manifests are
  `linux_arm64.json` and `linux_amd64.json` (its tarball is `…/linux-x64/cli_linux_x64.tar.gz`);
  `linux_x64.json` is a 404 (read 2026-11-24 from a Docker container).
- **The e2e SSH lab image takes the installer once curl is there.** The image
  (`test/e2e/fixtures/sshd.Dockerfile`: Debian 12.15 on `node:22-bookworm-slim`, tmux
  3.3a, python3 3.11) has no curl, wget or sudo, and the installer stops without curl
  or wget; it also uses `tar` and `sha512sum`, which the image has. With curl added by
  apt, the installer run by a plain user with a `.bashrc` and a `.profile` took 6 s,
  exited 0, put 1.5.16 at `~/.local/bin/agy` and appended its `PATH` line to both
  files; `agy --version` then printed `1.5.16` (2026-11-24, Docker on an arm64 Mac,
  network on, one run).
- `agy install` (flags `--dir`, `--skip-path`, `--skip-aliases`) appends
  `# Added by Antigravity CLI installer` and `export PATH="$HOME/.local/bin:$PATH"`
  (on 1.5.29 macOS the line holds the home folder spelled out, not `$HOME`)
  only to shell start-up files that already exist: `.bashrc` and `.profile` for a bash
  user, `.zshrc` and `.zprofile` for a zsh user who had both. A second run adds
  nothing. With none of them it writes nothing, exits 0 and prints an
  `echo 'export PATH=…' >> ~/.zshrc` hint; `.zshenv` is never written, so `zsh -c`
  never finds `agy`.
- macOS, a fresh zsh user after the installer (1.4.0): no start-up file was written,
  and `command -v agy` failed in `zsh -l -c`, `zsh -l -i -c`, `zsh -c`, `zsh -i -c`
  and `bash -l -c`. `/etc/paths` has no `~/.local/bin`.
- Every launch spawns a background updater ("Spawned background update process")
  unless the last check was under 15 minutes ago, kept in
  `<appDataDir>/last_check.timestamp`, so a new data folder checks again on its first
  launch. On 1.5.16 it is a process of its own, seen in `ps` beside the TUI as
  `<path>/agy --bg-updater --app_data_dir=antigravity-cli --gemini_dir=<dir>`: it
  carries the TUI's `--gemini_dir` but not its `--csrf_token` (2026-11-24, linux-arm64
  just put in by the installer, a Koloft remote tab on the e2e SSH lab machine, one
  sighting a few seconds after launch; how long it lives was not measured).
- An update replaces the binary in place at the path that was run, as a new file; the
  old one stays beside it as `<name>.<unixnanos>.old` (still there after the next
  start). `<appDataDir>/updater/update_status.json` says
  `{"success":true,"message":"Update successful, restart CLI to use"}`.
  `agy update` prints `Checking for updates… Found new version… Update successful!
  Please restart agy.` and exits 0.
- `agy update` on 1.3.6 at `~/.local/bin/agy`, run by its name from `PATH` as a plain
  user, with the network on (2026-10-26, Linux arm64 Docker): it fetched the current
  release, 1.4.7, in about 3 seconds, asked for no password and read nothing from
  stdin; the next `agy --version` printed `1.4.7`. `AGY_CLI_DISABLE_AUTO_UPDATE=true`
  does not stop it: the same run with it set updated just the same. The same binary in a folder the
  user cannot write (`/usr/local/bin`, owned by another user) printed `Error: directory
  /usr/local/bin is not fully accessible (readable: true, writable: false)`, exited 1
  and stayed 1.3.6.
- The installer takes only `-d`/`--dir`: no flag or variable picks a version, it
  always installs what the manifest names (read 2026-10-26); an exact version is on
  GitHub (§43). Run as a plain user while
  an unwritable `/usr/local/bin/agy` 1.3.6 was on `PATH`, it put 1.4.7 at
  `~/.local/bin/agy` and exited 0 (same container, same day).
- Only `AGY_CLI_DISABLE_AUTO_UPDATE=true` turns it off (log: `Auto-update disabled via
  environment variable`). `1`, `TRUE`, `True`, `yes` and `on` do not. No
  `settings.json` key does. Which values count changes between versions: 1.5.32 takes only
  `true`; 1.6.4 also takes `1`, `TRUE`, `True` and `on`. `t`, `y`, `yes`, `0`, `false`, an empty
  one and none leave updates on in both. (2026-12-31, linux-arm64 in Docker, `models` with a
  fresh `--gemini_dir` and no network, one run each.)
- **The switch in a machine's shell profile, in a Koloft tab over SSH.** 2026-12-31, real ssh to
  a throwaway Debian 12 container, the person's own 1.6.4 at `~/.local/bin/agy`, 1.6.7 the
  newest, the API-key route with a made-up key, 14 to 40 s a tab. `ssh host command` reads neither
  `~/.zshrc`, `~/.profile` nor what follows the "not interactive" line of Debian's `~/.bashrc`, so:

  | In the profile there | agy in the person's own terminal | tab without the switch handed over | tab with it |
  | --- | --- | --- | --- |
  | `true`, zsh | stayed 1.6.4 | became 1.6.7 | stayed 1.6.4 |
  | `true`, bash, fish and sh | not run | became 1.6.7 | stayed 1.6.4 |
  | `1`, `TRUE`, bash | not run | not run | stayed 1.6.4 |
  | `false`, empty, bash | not run | not run | became 1.6.7 |
  | none, zsh | became 1.6.7 | became 1.6.7 | became 1.6.7 |

  A switch in a file that every shell reads (`~/.zshenv`, fish's `config.fish`) reaches the tab
  without Koloft. The tmux server there keeps it from its own start, so once it is taken out of
  such a file, new tabs still have it until that server has ended.
- Two data folders updating the same binary at once: both downloaded, one reported
  success and the other `{"success":false,"message":"Update failed, please install
  from website"}`; the binary was whole and ran, and both runs exited 0.
- **The same on 1.5.x, macOS.** 2026-12-11, darwin arm64 on macOS 27.2, each run in
  its own scratch `HOME` with `PATH` cut to `<home>/.local/bin` and the system folders,
  stdin closed, network on, one run each:
  - the installer, read before it ran, took the manifest's 1.5.29 (build
    `1.5.29-4984632496750592`, `…/darwin-arm/cli_mac_arm64.tar.gz`), checked its
    sha512 with `shasum -a 512`, put a 275,538,896-byte `~/.local/bin/agy` in 4.6 s,
    left `~/.cache/antigravity/staging` empty, wrote the two lines to the `.zshrc` and
    `.zprofile` that were there, and exited 0; run again it printed `Notice: 'agy' is
    already installed at …` and exited 0, and a second `agy install` added nothing;
  - the installer for a zsh user with no start-up file at all wrote none and exited 0,
    and printed no `echo 'export PATH=…'` hint; `command -v agy` then failed in
    `zsh -l -c`, `zsh -l -i -c`, `zsh -c`, `zsh -i -c` and `bash -l -c`, as on 1.4.0;
  - `agy --version` printed only `1.5.29`; `agy version` exited 2 (`Error: unexpected
    argument "version".`);
  - 1.5.24 (build `1.5.24-5270640559783936`, the darwin tarball, its sha512 not
    checked as the manifest names only the current release) at `~/.local/bin/agy`:
    `agy update`, run by its name from `PATH`, printed `Checking for updates… (current
    version 1.5.24)` through `Update successful! Please restart agy.` in 2.5 s, exited
    0 and asked nothing; the next `--version` printed `1.5.29`, the old binary stayed as
    `agy.<unixnanos>.old`, and `~/.gemini/antigravity-cli/updater/update_status.json`
    held the success line above. With `AGY_CLI_DISABLE_AUTO_UPDATE=true` it updated
    just the same;
  - 1.5.24 in a folder of the user's own set to mode 555: `agy update` printed
    `Error: directory <folder> is not fully accessible (readable: true, writable:
    false)`, exited 1 and stayed 1.5.24.
  - not probed on 1.5.x: the 15-minute gap between background checks (the
    `--bg-updater` process itself was seen on 1.5.16, above), and two data folders
    updating at once.

## §4 Where agy keeps its data and what moves it

- The gemini dir is `~/.gemini`. agy's own folder is `<geminiDir>/antigravity-cli`:
  `settings.json`, `antigravity-oauth-token` (§6), `conversation_summaries.db`,
  `conversations/<id>.db`, `brain/<id>/`, `annotations/<id>.pbtxt`, `presence/`,
  `history.jsonl`, `cache/` (`onboarding.json`, `last_conversations.json`,
  `default_project_id.txt`), `log/cli-<ts>.log` (one per launch; `cli.log` links to
  the newest), `updater/`, `installation_id`, `jetski_state.pbtxt`, `implicit/`, and,
  from the first model turn, `bin/` and `builtin/skills/`. Shared config sits in
  `<geminiDir>/config/`: `config.json`, `mcp_config.json`, `hooks.json`,
  `projects/default-cli-project.json`, `.migrated`, rules, `GEMINI.md`. The desktop
  app's conversations are read from `<geminiDir>/antigravity/conversations` (§23).
- `--gemini_dir=<absolute path>` moves all of it; with it the home folder was never
  even created.
  `HOME` moves all of it too. The only file still under the home folder is
  `$XDG_CONFIG_HOME/antigravity/plugin-secrets.json` (else
  `~/.config/antigravity/…`).
- These move nothing (each compared against a clean home): `XDG_DATA_HOME`,
  `XDG_CACHE_HOME`, `XDG_STATE_HOME`, `ANTIGRAVITY_GEMINI_DIR`,
  `ANTIGRAVITY_APP_DATA_DIR`, `JETSKI_APP_DATA_DIR`,
  `ANTIGRAVITY_EXECUTABLE_DATA_DIR`, `ANTIGRAVITY_CONFIG_REL_DIR`. `AGY_ACCOUNT`
  picks a plugin account (such as `gh`) for a sandboxed command, not agy's own
  sign-in (from `strings` on the binary only).
- Two `--gemini_dir` folders under one home, signed in with two accounts, ran at the
  same time and each sent its own Bearer token (Linux, file storage).
- `settings.json`: agy rewrites it whenever it is not in agy's own form (keys sorted,
  2-space indent, mode 0600). Kept: the keys agy writes itself, `showFeedbackSurvey`,
  `contextWindow`; dropped: `enableTelemetry`. It reads the file again just before
  writing, so a `trustedWorkspaces` entry another program added meanwhile is kept. The
  rewrite is a rename: a symlinked `settings.json` becomes a plain file and its target
  is left as it was. A symlink to a file already in agy's form survived. `agy mcp add`
  replaces a symlinked `config/mcp_config.json` the same way.
- **A folder sharing another folder's conversations.** In a `--gemini_dir` folder
  whose `antigravity-cli/{conversations, brain, annotations, presence,
  conversation_summaries.db}`, `config/{GEMINI.md, AGENTS.md, config.json,
  mcp_config.json, rules, plugins, projects}` and `cache/last_conversations.json` were
  symlinks into `~/.gemini`:
  - the `/resume` picker listed conversations made in the other folder and in
    `~/.gemini`, `--conversation=<their id>` resumed them with history and title, and
    the resuming folder's own `hooks.json` ran;
  - every link survived many runs, `/clear`s and parallel runs, except
    `cache/last_conversations.json`, which became a plain file after the first run, so
    `-c` is per folder;
  - agy wrote its own plain files into the folder (`settings.json`,
    `cache/onboarding.json`, `history.jsonl`, `installation_id`,
    `jetski_state.pbtxt`, `implicit/`, `log/`, `cli.log`, `bin/`, `builtin/`,
    `config/.migrated`);
  - the summaries db's `-wal` and `-shm` sit beside the real file, not the link, and
    are folded back in at exit;
  - two folders running 5 turns each at once (a write and a `/clear` per turn): all
    turns done, no lock or corruption errors in the logs, `pragma integrity_check` ok
    on every db.
- **Links whose targets do not exist yet** (1.4.0, an owner with no `~/.gemini`): with
  none of the targets made, the first message fails ("create projects dir …: file
  exists", then "Failed to send message: no active conversation", `-p` too), agy logs
  `mkdir … file exists` for `conversations`, `brain` and `config/projects`, and
  replaces the `conversation_summaries.db` link with a plain file in the folder ("corrupt_on_open,
  recreating"); agy never creates `~/.gemini`. With the target folders
  `antigravity-cli/{conversations,brain,annotations,presence}` and
  `config/{projects,rules,plugins}` made beforehand and no files, everything works: the
  db is created through its link (WAL files beside the real file), `mcp_config.json`
  is created empty through its link, dangling `GEMINI.md`, `AGENTS.md`, `config.json`
  links log nothing, and every link survives. With only `conversations`, `brain` and
  `config/projects` made, turns run but no presence lock is taken and the title is not
  saved (`mkdir annotations: file exists`).
- **"Invalid Project" banner.** Every conversation's project id is
  `default-cli-project`, kept in `config/projects/default-cli-project.json`
  (`{"id":"default-cli-project","name":"CLI Project","projectResources":{}}`). A
  folder that never started a fresh conversation does not have that file (a resume
  never makes it), and resuming another folder's conversation there shows "⚠ Invalid
  Project ⎿ The project associated with this conversation is no longer valid. Use
  /fork to continue in a new project." The turn still works. It goes away once the
  folder has started one fresh conversation, or when `config/projects` is a symlink to
  `~/.gemini/config/projects`; copying `cache/default_project_id.txt` alone does not
  help. Two folders sharing `config/projects`, 3 turns and a `/new` each at once: the
  file and both links unchanged, no errors.

## §5 First run: sign-in, onboarding, trust

- Without `modelProvider`, a folder with no token shows "Welcome to the Antigravity
  CLI. You are currently not signed in." with "1. Google OAuth / 2. Use a Google Cloud
  project"; 7501 (§10) sends `blocked:kind=auth`, msg "Sign in required". A
  `GEMINI_API_KEY` is ignored without `modelProvider`.
- The Google sign-in order in a fresh folder: sign-in choice → URL and a "paste the
  authorization code" field → colour scheme ("Welcome to Antigravity CLI! Choose your
  color scheme") → Terms of Service & Data Use, with "Interactions data" ticked → "Do
  you trust the contents of this project?" → the prompt, the banner showing
  `<email> (Free)`.
- With `"modelProvider":"gemini"` and a key, the same minus sign-in. The colour and
  Terms screens send 7501 `blocked:kind=question`, msg "Finish setup"; Enter passes
  the colour screen, Down, Right, Enter picks [Done] on Terms. The trust screen ("> Yes,
  I trust this folder / No, exit") sends `blocked:kind=permission`, msg "Trust this
  folder?".
- Answers are saved as `cache/onboarding.json`
  (`{"consumerOnboardingComplete":true,"enterpriseOnboardingComplete":false,"onboardingComplete":true}`)
  and `settings.json` `"trustedWorkspaces":["<path>"]`. Without `onboarding.json`,
  agy writes an all-false one at start.
- What a folder needs before launch to skip the screens (API-key route):

  | Written before launch | First screen |
  |---|---|
  | `settings.json` `{modelProvider}`, with or without `trustedWorkspaces` | colour scheme |
  | `{modelProvider}` + `onboarding.json` | trust |
  | `{modelProvider, trustedWorkspaces}` + `onboarding.json` | the prompt |

  `onboarding.json` holding only `{"onboardingComplete":true}`, or only
  `{"consumerOnboardingComplete":true}`, is enough. On the Google route the token
  replaces `modelProvider` (§6).
- Trust is keyed by the folder path as given in `PWD`, not its real path: a symlinked
  folder is saved as the link path.
- Trust does not reach down into subfolders: with `trustedWorkspaces` `["/home/u/ws"]`,
  agy in `/home/u/ws` opens on the prompt, while in `/home/u/ws/.claude/worktrees/wt` it
  asks "Do you trust the contents of this project?" just as in an unrelated folder, and
  `trustedWorkspaces` is unchanged after. None of the flags in §1 trusts a folder for one
  run. (1.4.12 Linux arm64 from the manifest, sha512 checked, Docker, tmux, API-key route
  with `onboarding.json`, 2026-11-03.) The same on 1.5.16, in a Koloft remote tab on the
  e2e SSH lab machine (2026-11-24, linux-arm64 from the installer, tmux 3.3a, API-key
  route): with only the project in the account folder's `trustedWorkspaces`, agy started
  in `<project>/.claude/worktrees/<name>` stopped on "Accessing workspace: <that folder>
  / Do you trust the contents of this project?"; with that folder listed too it opened on
  the prompt (one run each). 1.5.20 draws the same question: "Accessing workspace:", the
  folder, "Do you trust the contents of this project?", "Antigravity CLI requires
  permission to read, edit, and execute files here.", "> Yes, I trust this folder / No,
  exit" (2026-11-29, linux-arm64 from the manifest, sha512 checked, Docker with no
  network, tmux 120×40, API-key route with `onboarding.json`, a fresh one-commit repo,
  one run).
- **Resuming behind a first-run screen** (1.4.7, Linux arm64, Docker, tmux, fake
  Gemini server, 2026-10-24): `--conversation=<id>` with the folder missing from
  `trustedWorkspaces` shows the same trust screen, but the title script already runs
  with `conversation_id` = that id (and `conversation_title`), `agent_state`
  `initializing`, about 0.3 s after launch, while the question is still up; the
  first run, at once, carries `""` and `authenticating`. So which conversation the
  process holds is known before the answer. "No, exit" then exits and records no
  trust (exit code 0, about 0.3 s after Enter, or 2 s after Esc; it leaves its own
  screen, so nothing of it stays on the terminal — agy 1.4.7 on Linux in Docker,
  2026-10-26); "Yes" opens the history. The id arrives at the same 0.3 s on the colour
  screen (no `onboarding.json`; `initializing`), on the sign-in screen (no
  `modelProvider`, no token; still `authenticating`), with `-c` on the trust screen,
  and with the folder trusted. An id with no stored conversation keeps
  `conversation_id` `""` (§1: a new conversation, no id before the first prompt).
  macOS: not probed.
- **Resuming from another account folder** (1.3.6, Linux arm64, Docker, no network,
  tmux, fake Gemini server, 2026-11-15): two `--gemini_dir` folders linked into one
  `~/.gemini` as in §4, each with `onboarding.json` and `modelProvider`; only folder A
  trusts the workspace. A conversation started on A resumed with
  `--conversation=<id>` on A opens on its history; on B it stops on "Do you trust the
  contents of this project?" and B's `trustedWorkspaces` stays empty; with the
  workspace written into B's `settings.json` first, B opens on the history. Trust lives
  only in each folder's own `settings.json`, never with the shared conversation.
  macOS: not probed.
- `-p` needs neither onboarding nor trust, and records no trust.
- `/add-dir <dir>` prints "Added <dir> to workspace" with no trust question and does
  not add it to `trustedWorkspaces`.

## §6 Credentials

- Google sign-in sends the browser to `accounts.google.com/o/oauth2/auth` with PKCE
  and `redirect_uri=https://antigravity.google/oauth-callback`: no localhost callback,
  so pasting the code works from any machine. The TUI shows the URL and a paste field,
  and tries to open the browser (macOS: runs `open <url>` from `PATH`). While signing
  in on macOS agy listened on two 127.0.0.1 ports. Whether the callback page hands the
  code back by itself: not probed (needs real Google).
- After the code: `POST oauth2.googleapis.com/token`, then
  `www.googleapis.com/oauth2/v2/userinfo` and
  `daily-cloudcode-pa.googleapis.com/v1internal:{loadCodeAssist, fetchUserInfo,
  fetchAvailableModels, retrieveUserQuotaSummary, listExperiments,
  fetchAdminControls, setUserSettings}`.
- The token is `{"token":{access_token, token_type, refresh_token, expiry},
  "auth_method":"consumer", "id_token":…}`.
- **Linux**: kept in `<appDataDir>/antigravity-oauth-token`, mode 0600, whenever agy
  logs `Using file-based token storage because …`: `SSH session detected`
  (`SSH_CONNECTION`, `SSH_TTY` or `SSH_CLIENT` set; this wins over the next ones),
  `container environment detected`, or `no D-Bus session bus detected`. The binary
  also names WSL, Termux and a recent keyring timeout. A Linux desktop with a D-Bus
  keyring: not probed.
- **macOS**: kept in the login Keychain as **one item per macOS user**, service
  `gemini`, account `antigravity`, value `go-keyring-base64:` + the JSON above, whatever
  `--gemini_dir` says; no token file is written (log: `keyringAuth: loaded token`,
  `ChainedAuth: authenticated via keyring`). So a new folder opens already signed in
  as the last account, two folders send the same token, a running agy keeps its token
  in memory and, when it expires, refreshes it and writes it back over another
  folder's sign-in, and `/logout` in any folder deletes the item for every folder (no
  confirmation, no revoke request). `container=docker`, Termux or Android variables
  and an empty `DBUS_SESSION_BUS_ADDRESS` all still use the Keychain. §7 covers the
  variables that switch it to a file.
- `/logout` with file storage deletes that folder's token file only, sends no revoke
  request and returns to the sign-in screen. `-p /logout` exits 2.
- **Moving a sign-in.** Copying only `antigravity-oauth-token` into another folder
  under another home with the SSH variables set signed `-p` in there at once (one
  container, a second home standing in for a second machine). The TUI then still shows
  the colour, Terms and trust screens; with `cache/onboarding.json` and
  `trustedWorkspaces` copied too it opens on the prompt. When the copy's `expiry`
  passes, agy refreshes with the copied `refresh_token` and writes only the copy; it
  keeps the same `refresh_token` unless the server sends a new one, which it then
  saves. The original folder refreshing later with the same `refresh_token` also
  worked (fake server). Real Google (2026-10-18, agy 1.4.2, one Google AI Ultra
  account signed in on macOS, its token file copied to a Linux machine over SSH, both
  agy running): each side refreshed on its own when the hour ran out (both files then
  held a new `expiry`, an hour on), and both kept answering turns after it; the Mac
  account's `/usage` probe still read signed in.
- No token with `-p`: since 1.6.6 it exits 1 in 0.1 to 0.2 s whatever stdin is, with
  `Error: authentication required. Run '<name> login' or '<name>' to log in, then retry.`
  on stderr. Up to 1.6.5, with stdin a terminal or `/dev/null` it prints the URL, waits
  60 s, then exits 1; with stdin a pipe it exits 1 at once with `… Run 'agy' to log in,
  then retry.` (2026-12-30, 1.6.5 and 1.6.6, Linux arm64, Docker `--network none`, `-p hi`
  and `-p /usage`, 3 runs each). Koloft dependent: its usage probe closes a pipe.
- **API-key route**: `settings.json` `"modelProvider":"gemini"` plus `GEMINI_API_KEY`
  (and optionally `GOOGLE_GEMINI_BASE_URL`). With `modelProvider` but no key, the TUI
  and `-p` print `modelProvider is set to "gemini" in settings.json, but the
  GEMINI_API_KEY environment variable is not set. …` and exit 1 before any 7501
  output.
- A rejected key (fake `400 API_KEY_INVALID`): `-p` exits 3 with `error: agent
  executor error: … API key not valid …` and an `AGY_ERROR:` line (§22) on stderr; the
  TUI starts normally and shows `⚠ agent executor error: … Error ID: …` at the first
  turn.
- `AGY_ADC_AUTH=1` uses `GOOGLE_APPLICATION_CREDENTIALS`; a missing or bad file only
  logs `adcAuth: failed …`, then `-p` says `authentication required` (exit 1). A
  working ADC: not probed.
- **`AGY_ADC_AUTH=1` replaces every other sign-in, the API-key route too.** Measured
  2026-11-29 on 1.5.10 (linux-arm64, Docker, scratch `HOME`, `modelProvider: "gemini"`,
  a made-up `GEMINI_API_KEY`, `GOOGLE_GEMINI_BASE_URL` at a local stand-in): without it
  `-p` and the TUI both reached the stand-in and answered; with `AGY_ADC_AUTH=1`, alone
  or with a bad `GOOGLE_APPLICATION_CREDENTIALS`, `-p` exited 1 (`Error: authentication
  required. Run 'agy' to log in.`) and the TUI opened on "You are currently not signed
  in. No authentication methods available. ADC authentication failed … 3. Or unset
  AGY_ADC_AUTH env var to use other sign in methods.", and neither sent a request.
  `GOOGLE_APPLICATION_CREDENTIALS` alone changed nothing, and neither did Gemini CLI's
  switches, each set beside the key on `-p`: `GOOGLE_API_KEY`,
  `GOOGLE_GENAI_USE_VERTEXAI=true`, `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION`,
  `GOOGLE_GENAI_USE_GCA=true` and `GEMINI_MODEL` all left the request on the same
  model, path and `x-goog-api-key`. None of this was probed on macOS.
- `GEMINI_API_KEY` and every other launch variable are visible to hooks (§12) and to
  commands the model runs (§25).

## §7 Storing the sign-in per folder on macOS

- (macOS) Any one of `SSH_CONNECTION`, `SSH_TTY` or `SSH_CLIENT` makes agy keep the
  token in `<gemini_dir>/antigravity-cli/antigravity-oauth-token` (0600) instead of
  the Keychain (log: `… because SSH session detected`); so does `WSL_DISTRO_NAME`
  (`… because WSL environment detected`). No flag in `--help` or `--helpfull` does.
- With it, two folders hold two sign-ins and run at the same time each with its own
  token; `/logout` in one deletes only that folder's file; the Keychain item is not
  touched.
- The variable must be set at every launch: a folder that has a token file, started
  without it, uses the Keychain item instead.
- `WSL_INTEROP` (any non-empty value) does the same (log: `… because WSL environment
  detected`), on 1.3.6 and 1.4.0. An empty value (`SSH_CONNECTION=`,
  `WSL_DISTRO_NAME=`) counts as not set.
- Where each variable is read (disassembly of both versions, then checked by running):
  the storage choice reads `SSH_TTY`, `SSH_CLIENT`, `SSH_CONNECTION`,
  `WSL_DISTRO_NAME`, `WSL_INTEROP`; sign-in reads the three SSH variables and, with any
  one set, does not open the browser (it shows the URL and the paste field only); copy
  reads `SSH_CONNECTION` only and with it skips `pbcopy` and sends only OSC 52, so the
  Mac clipboard is not changed unless the terminal acts on OSC 52 (the binary also
  holds the tmux passthrough wrapper `Ptmux;` next to `]52;c;`, `strings`, 2026-11-05);
  agy's terminal detection (`ssh=` in its log) reads the
  three SSH variables; usage reports to Google read all five (they then say "SSH" or
  "WSL"). With `WSL_DISTRO_NAME` or `WSL_INTEROP`, sign-in, copy, copy-on-select,
  image paste and the escape codes agy sends were the same as with no variable. The
  binary contains no `clip.exe`, `wslpath`, `powershell.exe` or `xclip`.
- Commands the model runs inherit the variable. Under each of the five, a model-run
  script doing git commit, push to a `file://` repo, `git credential fill` through a
  `GIT_CONFIG_COUNT` helper, `gh auth status`, `open https://…`, `pbcopy`/`pbpaste`,
  `ssh-add -l`, an `osascript` notification, node/npm, Python `webbrowser` and a
  request-file/reply-file script behaved exactly as with no variable (whole-output
  diffs differ only in the variable). No agy flag or setting strips variables from
  model commands.
- Storage choice and terminal detection read the variables once at start; the browser
  decision at every sign-in; copy at every copy.
- The Keychain item's value, decoded, is the token file's JSON: written unchanged to
  `<gemini_dir>/antigravity-cli/antigravity-oauth-token` and launched with
  `WSL_INTEROP`, agy used that account. With the variable set and no file, agy ignores
  the Keychain and asks to sign in.

## §8 Storage: the conversation list and transcripts

- **`antigravity-cli/conversation_summaries.db`** (SQLite, WAL) has one row per
  conversation: `conversation_id`, `title`, `preview`, `step_count`,
  `last_modified_time`, `last_user_input_time` (text datetimes), `workspace_uris` (a
  JSON list of `file://` URIs), `status`, `not_fully_idle`, `killed`, `source`,
  `project_id`, `app_data_dir`, `agent_name`, `parent_conversation_id`,
  `nesting_depth`, `group_id`, `raw_summary` (protobuf).
  1.6.4 added `non_top_level`, `pinned`, `coordinator`, `has_waiting_steps` and
  `spawner_conversation_id`. `non_top_level` is 1 for a conversation started by `-p` until
  it takes a turn in the TUI, then 0, also after a later `-p` (1.6.5, Linux arm64,
  2026-12-29); only opening it changes nothing, nor does a turn sent with
  `SendUserCascadeMessage` (1.6.6, Linux arm64, 2026-12-30, 2 runs).
  - **`showHeadlessSessions` hides the ones still at 1 from `/resume`, by the
    `settings.json` of the folder agy runs on.** `/config` "Show Headless Sessions" off
    writes `false`; on again takes the key out. Two folders sharing one list of
    conversations (§4), `false` in one of them only: that one's `/resume` left the run out,
    the other's showed it, whichever of the two it was. 1.6.6, Linux arm64, Docker
    `--network none`, tmux, a stand-in model server, 2026-12-30, 1 run each. 1.6.3's db has
    no such column.

    Koloft dependent: `hidesScriptedRuns` in `src/agents/agy/main/agyAccounts.ts`. Koloft
    has one list for `~/.gemini` and every account folder, and copies the keys of
    `~/.gemini` over each account's at a launch, so that file decides when it has the key;
    else `false` in the folder of any account Koloft still has does, unless it is only such
    a copy. One opened in a Koloft tab stays in the sidebar until it is closed there.
  - (1.4.0, `.schema`) Every column but `conversation_id` and `raw_summary` is `NOT
    NULL`; text columns default to `""`, so a top-level row's
    `parent_conversation_id` is `''`, never NULL. `last_modified_time` and
    `last_user_input_time` are text in UTC with `+00:00` whatever `TZ` says, with up
    to 9 decimals and trailing zeros dropped (`2026-10-16 08:04:16.1661826+00:00`);
    "never" is `0001-01-01 00:00:00+00:00`. A subagent row has `agent_name` `self`, a
    `''` title and `last_user_input_time` "never"; an unused `/new` row has
    `step_count` 0 and "never" times. The row appears at the first message
    (`RUNNING`, steps 0, both times "never") and gets its real values when the turn
    ends.
  - The row appears 0.4–0.6 s after Enter, with the made-up title (measured against the
    fake Gemini server on 1.3.6). Against real Google servers (measured 2026-11-19, agy
    1.5.13 on macOS, two live sessions checked via `cli-*.log`, `annotations/*.pbtxt`
    timestamps and `conversation_summaries.db`), the title call can land past 1 s
    (1.0–1.4 s after the first message), and `annotations/<id>.pbtxt` (UTF-8
    `title:"…"`) can hold the title while `conversation_summaries.db` still shows
    `step_count` 0. `/rename` updates `title`. A `/new` that is never used stays as a
    row with `step_count` 0.
  - The row can stay at `step_count` 0, an empty `title` and "never" times for good,
    however many turns the conversation has (2026-11-20, agy 1.5.13 on macOS, the
    owner's own `~/.gemini`, read with a script): 3 of the 4 top-level rows at 0 had
    a transcript of 155–365 lines, one of them a Koloft tab's with its title only in
    `annotations/<id>.pbtxt`; the 4th, with no transcript, was the only one never
    used. The `cli-*.log` of that tab's launches shows the first message and later
    turns, and no line about its summary. So `step_count` 0 does not tell an unused
    conversation; a transcript with something in it does.
  - `status` (`CASCADE_RUN_STATUS_IDLE` / `RUNNING`) does not tell whether a process
    is live: a finished `-p` leaves `IDLE`, opening the `/resume` picker sets every
    row not live to `""`, an open ask reads `RUNNING` with `not_fully_idle=1`, a
    background command `IDLE` with `not_fully_idle=1`.
  - Another process can read it, and a live conversation's db, mid-turn
    (`sqlite3 -readonly`, Node `node:sqlite` with `readOnly:true`).
  - A `-p` run's row has the run's cwd in `workspace_uris`.
  - A row whose `conversations/<id>.db` is gone is deleted at the next start, a `-p` one
    too: a row with steps since 1.5.32, one with `step_count` 0 since 1.6.4. Kept: a row
    less than about 2 minutes old (75 s kept, 150 s gone), one with steps but no times, and
    any whose `.db` is there, so an unused `/new` stays. 1.5.31 and older deleted none.
    2026-12-29, macOS 1.4.7 to 1.6.5 and Linux 1.6.4 and 1.6.5, rows aged by rewriting
    their times. So the row alone does not say the conversation is still there; its `.db`
    does, unless its title file is broken (`annotations/<id>.pbtxt`, below).
    `-p --conversation <id>` of one that is not there exits 1 (§1).
  - **`agy conversations clean` never takes a conversation a running agy holds** (its lock,
    §9), by filter or by id, however long it was idle; nor, since 1.6.7, one whose row says
    `RUNNING` with no agy left, nor by a filter one whose files changed in the last 10
    minutes. It leaves `brain/<id>/` behind; the row, the `.db`, the title file and the lock
    go. The row can come back when another agy renamed it just before. 1.6.6 and 1.6.7, macOS
    and Linux arm64, also from an account folder of links (§4), 2026-12-31, 1 to 3 runs each.
- **`conversations/<id>.db`** (about 450 KB): tables `steps(idx, step_type, status,
  step_payload, …)`, `trajectory_meta`, `gen_metadata`, `executor_metadata`,
  `parent_references`, `trajectory_metadata_blob`, `battle_mode_infos`. Payloads are
  protobuf. Step types seen: 14 user input, 15 reply, 90, 101.
- **`brain/<id>/.system_generated/logs/transcript.jsonl`**, one line per step:
  `{step_index, source: USER_EXPLICIT|MODEL|SYSTEM, type: USER_INPUT|PLANNER_RESPONSE|GENERIC|CHECKPOINT|ERROR_MESSAGE,
  status: DONE|ERROR|INVALID|RUNNING, created_at, content, tool_calls:[{name,args}],
  input_tokens, output_tokens, cache_read_tokens, error}`.
  - The user's words are `USER_INPUT.content`, still wrapped as in §2; the reply is
    `PLANNER_RESPONSE.content`; tool results are `GENERIC.content`. Tokens are on
    `PLANNER_RESPONSE` lines.
  - An apostrophe in `content` is written as the plain character, never as its
    six-character JSON escape (backslash, `u0027`). Read 2026-11-25 from real
    `transcript_full.jsonl` files on the Mac (agy 1.5.17 installed then; the version
    that wrote them, 2026-11-18 and 11-22, not recorded): a `USER_INPUT` line holding
    `<USER_REQUEST>\nDo two things. … from this repository's .agents/skills`, and a
    tool result holding `"(From the butler, Koloft's AI, for your owner."`. Koloft
    dependent: the hook's list of openings that are not the owner's words (§12) matches
    the butler's opening, `Koloft's` included, by its raw text.
  - Characters past ASCII are written as raw UTF-8 too, never as `\u` escapes: agy
    1.5.10 (Linux arm64 in Docker, `--network none`, `agy -p` with a prompt holding
    `«先把侧栏修好»`, `中文` and `’`; the model call failed, the `USER_INPUT` line was
    written before it, 2026-11-29) wrote all three as typed in `transcript.jsonl` and
    `transcript_full.jsonl`. Koloft dependent: the hook finds the owner's words an English
    handover holds by the raw `«` `»` around them (§12).
  - What the token fields hold (2026-10-19, agy 1.3.6, `agy -p` against a fake model
    server, two calls checked against what it sent): `input_tokens =
    promptTokenCount − cachedContentTokenCount` (cached already taken out, unlike
    CODEX§13), `output_tokens = candidatesTokenCount + thoughtsTokenCount`,
    `cache_read_tokens = cachedContentTokenCount`. Up to 1.4.7 no line names the
    model; on 1.5.14 to 1.6.5 a `PLANNER_RESPONSE` has `model` (`gemini-4-neon-high`)
    (2026-12-29). What the server answered is in `conversations/<id>.db`, table `gen_metadata`,
    one protobuf row per call in `PLANNER_RESPONSE` order (not keyed by
    `step_index`), `modelVersion` at field path `[1, 19]`; `executor_metadata` holds
    the configured model at `[10, 1, 28]`. The title call leaves no `PLANNER_RESPONSE`
    line and no `gen_metadata` row.
  - `replace_file_content` results hold a unified diff:
    `[diff_block_start]\n@@ -1,5 +1,6 @@\n-l1\n+X1\n l3\n…[diff_block_end]`, with up to
    3 unchanged lines around the change, so added and removed lines can be counted.
    `write_to_file` gives only `Created file file:///<path> with requested content.…`,
    no counts, whether it creates, overwrites or appends.
  - `created_at` is UTC RFC 3339 in whole seconds (`2026-10-16T08:04:11Z`); times
    written inside `content` are local with an offset. A `PLANNER_RESPONSE` that
    ends a turn has `content` and no `tool_calls`. A subagent's transcript starts
    with a `SYSTEM_MESSAGE` step and has no `USER_INPUT`.
  - Tool args are JSON-encoded strings here (`"Overwrite":"true"`); in
    `transcript_full.jsonl`, the path hooks receive, they are typed
    (`"Overwrite":true`). Both are also kept in `logs/chunks/{transcript,
    transcript_full}/00000000.jsonl`.
  - **Each file write stays in the transcript with its path and its outcome, and a
    resume keeps every earlier line**, so the files a conversation wrote can be read
    back when it is resumed. Measured 2026-12-07, agy 1.5.24 Linux arm64 in Docker
    (`--network none`, plain user), `agy -p … --dangerously-skip-permissions` against a
    fake Gemini server whose model called `write_file`, `edit_file` (once on a file
    that is there, once on one that is not), `write_file` with a relative `Path`, and
    one response holding two calls; then `agy -c -p` on the same conversation; one run:
    - The `PLANNER_RESPONSE` line holds `tool_calls:[{name, args}]` with every arg value
      JSON-encoded again: `"Path":"\"/home/u/proj/a.txt\""`,
      `"Content":"\"one\\ntwo\\n\""`.
    - Each call gets one `GENERIC` line right after it, in call order, also for two
      calls in one response. A call that worked is `status: "DONE"`; one that failed is
      `"ERROR"` with an `error` field (a missing file, a relative `Path`: "must be an
      absolute path"), and one with bad args is `"INVALID"`. `write_file`'s result
      reads only `Created file.`, with no path; `edit_file`'s reads `Made 1 replacement
      in <path> starting at line 2 (+2/-1 lines).`.
    - `-c` appended to the same `transcript.jsonl`: steps 0–11 stayed as they were, and
      the resumed turn went on from `step_index` 12, with a `SYSTEM_MESSAGE` step ("All
      your subagents and background tasks have been stopped due to server restart")
      before its reply.
    - 1.5.24's `PLANNER_RESPONSE` lines also carry `model` (`"gemini-3.1-pro-low"`), and
      so do 1.5.10's (§21, "Where the version is").
    - The TUI writes the same lines (same day and build, the TUI in tmux 160×50 in its
      default mode, a `PreToolUse` and `PostToolUse` hook logging every input; one
      run): a `write_file` the owner allowed with `1` on "Allow creation of this
      file?" has its one `GENERIC` line `DONE`, written once after the answer
      ("Completed At" 8 s after "Created At"), never `RUNNING` first; one declined with
      Esc is `"CANCELED"`, content "Step was canceled", with a `PreToolUse` and no
      `PostToolUse`. After `/exit`, `agy --conversation=<id>` (the way Koloft resumes)
      appended steps 7–11 to the same file and left steps 0–6 byte for byte.
    - **A hook's `stepIdx` is the `step_index` of the call's `GENERIC` result line**,
      not of its `PLANNER_RESPONSE`: the three writes above had `PreToolUse` and
      `PostToolUse` `stepIdx` 2, 6 and 10, their results' lines 2, 6 and 10.
    - Not probed: an in-TUI `/resume`, a call cut off by a crash, the older
      `write_to_file` / `replace_file_content` names, macOS.

    Koloft dependent: a resumed tab lists the files its conversation wrote before from
    these lines, pairing each call with its result by position (a response with fewer
    result lines than calls pairs none) and counting only `DONE`. A write is counted once by its result's `step_index`, whether the
    transcript or the live `PostToolUse` hook brings it first. A file a shell command
    wrote is known only from the hook's `wrote` field (§12), which the transcript does
    not hold, so it is not read back.
  - `!cmd` (a shell command the user types) and slash commands other than `/compact`
    are not recorded.
  - Lines are only ever appended, each written once (2026-11-10, agy 1.5.0, 46 real
    transcripts up to 3.47 MB read with a script): `step_index` rises on every line,
    no index appears twice, the 47 steps left `"status":"RUNNING"` are never
    followed by a later copy, and every file ends with a newline. So a reader may keep
    its byte offset between turns and read only what was added.
- Other files under `brain/<id>/`: `.system_generated/steps/<stepIndex>/output.txt`
  (each command's output), `.system_generated/tasks/task-N.log` (background
  commands), empty `.user_uploaded/` and `scratch/`, and artifacts (§19).
- **When files appear.** A fresh launch writes nothing until the first prompt; then
  the `.db`, the presence lock (§9) and the transcript appear within 0.05 s of Enter.
  Any slash command, `/clear` and `/new` create the conversation at once.
- `cache/last_conversations.json` = `{"<cwd>":"<id>"}`, updated at the first prompt
  and on resume; it is what `-c` reads. `annotations/<id>.pbtxt` holds one line,
  `title:"…"`, and once a person has typed in the TUI also `last_user_view_time:{…}` and
  `marked_as_unread:false`, which can be there before any title.
  `cache/conversation_metadata.json` is written when the `/resume` picker opens.
- **With a broken `annotations/<id>.pbtxt` the conversation does not resume.** 2026-12-30,
  1.6.5 and 1.6.6, the API-key route against a fake server, the file overwritten by hand
  with 24 null bytes or cut to `title:"MODEL MA`; macOS arm64 3 runs per case, Linux arm64
  1, a whole file as the control.
  - `--conversation=<id>` and `-c` say `conversation "<id>" not found` and start a new one,
    on both, though the `.db` is there. A turn in an agy that has it open empties the `title`
    of its row.
  - A rename (the local API of §16, or `/rename`) mends the file since 1.6.6, and adds
    `sensitivity_level:SENSITIVITY_LEVEL_REDACTED` to it; after one sent through another,
    idle agy the conversation resumes. 1.6.5 answers `500 failed to unmarshal annotations`
    and changes nothing.
  - 1.6.6's notes name an unclean shutdown as a cause. Not seen: one that broke by itself.
- Editing `annotations/<id>.pbtxt` with agy stopped: the next TUI's `/resume` showed
  the new title, but `conversation_summaries.db` kept the old one.
- `history.jsonl` logs typed prompts and slash commands:
  `{"display":"/model","timestamp":…,"workspace":"/home/u/proj","conversationId":"…","type":"slash_command"}`
  (prompts have no `type`). Messages sent through the local API (§16) are not logged.
- Every `-p` run leaves a conversation: 7–8 new files, about 460 KB (the
  conversation db, 4 transcripts, the pbtxt, an `implicit/<uuid>.pb`, the presence
  lock), plus changes to `last_conversations.json`, `onboarding.json`, the summaries
  db and `jetbox_summaries_proto.pb`. No flag avoids it.

## §9 Which conversation a process holds

- `presence/<id>.lock` (empty, 0600) is held with `flock` LOCK_EX by the process that
  has the conversation open (`/proc/locks`: `FLOCK ADVISORY WRITE`). The file stays
  after exit, unlocked, so a non-blocking `flock` try tells whether it is live. It
  holds no pid or path. Subagent conversations get none.
- (1.4.0) The holder keeps the lock file open: `lsof <lock>` (also through a symlinked
  folder, and when the holder is an agy using the default `~/.gemini`) lists the agy
  pid with a `W` lock; `lsof -t` exits 0 when held, 1 when free; `fuser` too. After
  `/exit` nothing holds it. The **second** process to open a conversation shows "⚠
  Conversation already open" but never opens or locks the file, not even after the
  first quits; so a held lock means a live agy has it, a free one does not prove none
  has. An outside process taking the lock (`flock -x`) made an agy opening that
  conversation show the same banner. macOS `lsof` flags: not probed.
- `/clear`, `/new`, in-TUI `/resume` and `/fork` keep the process and swap the lock:
  the old one is released and the new id's lock taken at once. `-c` and
  `--conversation` take the resumed id's lock at start, before any prompt.
- `ANTIGRAVITY_CONVERSATION_ID=<current id>` is in hook commands' and model commands'
  environment (a subagent's hooks get the child's id); not in `!cmd`.
- The status-line and title JSON `conversation_id` (§11):

  | Case | `conversation_id` |
  |---|---|
  | Fresh launch, before the first prompt | `""` |
  | `/clear`, `/new`, `/fork`, in-TUI `/resume` pick | the new id, at once |
  | While the `/resume` picker is open | briefly `""` |
  | `--conversation=<id>` or `-c` launch | that id, at once |
  | During and after a subagent | the parent's id |

- **A conversation id is a lower-case UUID** (8-4-4-4-12 hex). Counted 2026-11-18 on
  agy 1.5.11 in one account folder used since 1.4.0: all 215 folder names under
  `brain/` and every `<id>.db` and `<id>.pb` under `conversations/` have that shape.

Koloft dependents: `agyLogLine` drops a title or hook line that names any other id (a
title line may name `""`): such a line was not written for agy. On 2026-11-18 a unit
test run inside an agy tab ran Koloft's title script with the tab's own env, and so
wrote `{"conversation_id":"abc-123"}` into the live tab's log.

## §10 Status: OSC 7501

- agy speaks the terminal "program status" protocol, OSC 7501, as Claude Code
  does. At start it writes `ESC ] 7501 ; ? BEL` and sends states only after the exact
  answer `ESC ] 7501 ; ? : states=idle,working,done,blocked,error :
  kinds=permission,question,auth ESC \`.
- `AGY_CLI_OSC7501=on`: no query, states sent without an answer. `=off`: no 7501
  output at all, even with the query answered. `1`, `0`, `true`, `false`, `force`
  behave like unset. `AGY_CLI_OSC7501_MESSAGES=brief` (measured on 1.4.0) replaces
  messages with fixed text: "Task complete", "Approve RunCommand" (no command),
  "Answer question", "Agent stopped with an error"; `0` and `false` change nothing.
- Frame: `ESC ] 7501 ; state=<state>[:kind=<kind>]:app=antigravity[:msg=<base64
  UTF-8>] BEL`.
- At start: with the variable unset and the query answered the first state is
  `idle`; with `=on` it is `idle`, or on a slower start one state before it, up to 0.3 s
  long: `blocked:kind=auth` "Sign in required" up to 1.6.4, `working` since 1.6.5. Not
  signed in: `blocked:kind=auth`, on 1.6.5 sometimes after a `working`. 2026-12-29, the
  API-key route, 24 starts of each version (fresh, resumed, `-i`): on Linux arm64 in Docker
  `idle` alone at full speed, and the state before it with 0.3 of a CPU; on macOS it came
  in 5 of 24.

  | When | State | `msg` |
  |---|---|---|
  | Enter | `working` | none, or the conversation title (seen after a resume) |
  | Turn ends | `done` | the reply text; "Task complete" after `/compact` or a cancel (§16) |
  | First key after `done` | `idle` | — |
  | Command ask | `blocked:kind=permission` | "Approve RunCommand: <cmd…>", cut near 100 characters |
  | File create / edit ask | `blocked:kind=permission` | "Approve WriteToFile: Write: <path>", "Approve ReplaceFileContent: Write: <path>" |
  | MCP tool ask (§26) | `blocked:kind=permission` | "Approve McpTool: <server>/<tool>", no arguments |
  | Plan waiting for review (§19) | `blocked:kind=permission` | "Approve plan" |
  | Model question | `blocked:kind=question` | the question |
  | No sign-in | `blocked:kind=auth` | "Sign in required" |
  | Failed turn (§22) | `error` | the error text |
  | Ask declined with Esc or a digit | `idle`, no `done`; after a digit often one frame before it (below) | — |

- **After a digit that says no, a `working` often comes 5 to 32 ms before the `idle`.**
  2026-12-31, 1.6.6 and 1.6.7 alike, the API-key route against a fake server: in 42 of 60
  answers on macOS arm64 on each version, in 20 and 25 of 80 on Linux arm64 (Docker). On
  Linux three of the 160 had a `done` there instead, its `msg` the words the model said before
  the ask. After Esc: `idle` alone (24 runs). No `Stop` hook in any.
- The `idle` waiting for the first key after `done` is dropped once the next turn
  starts without a key (a message sent through the API, §16): a key pressed during
  that turn sends no `idle`. (agy 1.5.10, Linux arm64, Docker with no network, a python
  pty answering the terminal's queries, `AGY_CLI_OSC7501=on`, fake Gemini server,
  2026-11-20, 1 run.)
- **Since 1.6.2 the commands of one reply all wait for a yes at the same time; the screen
  shows one box after the other.** Up to 1.6.1 agy asked for them one at a time (next
  bullet). 2026-12-25, agy 1.6.4, 1.6.2, 1.6.1 and 1.4.0 (macOS arm64 from the manifest),
  the API-key route, a stand-in Gemini server whose first reply held two to four calls, a
  fresh `--gemini_dir` with onboarding and trust seeded, a python pty with pyte that
  answers the terminal's queries, hooks and a title script appending what they get to one
  file, `GetCascadeTrajectory` (§16) read beside the screen.

  | One reply holds | 1.6.2 and 1.6.4 | 1.4.0 and 1.6.1 |
  |---|---|---|
  | several `run_command`, or commands and `read_file` outside the folder | every step `WAITING` together | the first `WAITING`, the others `PENDING` until it is done |
  | a `write_file` or an `ask_question` among them | it and what comes after it stay `PENDING` until the ones before are done | the same |

  - **Which one the box shows.** Each later box is the step of the lowest index among those
    already waiting when the one before left; when none was, the one that began to wait
    first after that (the `WAITING` entry in its
    `metadata.internalMetadata.statusTransitions`). The first box is the step that began to
    wait first, unless others began within about 2 ms: then it can be any of them, and nothing
    in the API tells which. macOS, 1.6.4 and 1.6.2, two to four asks: right for 152 of 152
    boxes. Linux arm64, 1.6.4, Docker, `PreToolUse` hooks that take 120 ms, four commands in
    one reply, 80 runs, 2026-12-25: right for all 240 later boxes and for 53 of 80 first
    ones. In the other 27 the step in the box had begun to wait 0.18 to 1.85 ms after the
    first; it was the lowest step in 16.
  - **What the box draws** (1.6.4): the last `─` line across the screen, `Requesting
    permission for:`, the command indented by three spaces and wrapped (of more than four
    lines of its own, a line break at the end counted, only the first four, then `⋯ (6 lines
    hidden)`; one hidden line is `(1 lines hidden)`; how it wraps does not count), `Run this
    command?`, `> 1. Yes, run command`; for a read `Read: <path>`, `Reason: outside
    workspace`, `Allow access to this file?`, `> 1. Yes, allow access`. So with several steps
    waiting the screen tells which one is asked, also over SSH, where no 7501 frame comes.
  - **Since 1.6.7 the box shows a tab as `\t` and other control or invisible characters the
    same way** (line breaks stay line breaks, CRLF is one); 1.6.6 drew the tab as spaces.
    Escaped are control characters, format characters (U+00AD, U+200B, U+FEFF), U+2028, U+2029
    and U+FFFD: `\t`, `\r`, below U+0080 `\x07`, above it `\u200b`, above U+FFFF `\U000e0001`.
    A no-break space, a full-width space and an emoji are not, and a typed backslash and `t`
    look the same as a tab. The words around the command are unchanged. 2026-12-31, Linux
    arm64, Docker, `PreToolUse` hooks of 120 ms, three commands in one reply.
    Koloft dependent: `drawnInTheBox` in `src/agents/agy/main/agyApi.ts` looks for the API's
    text of each ask in the box.
  - **The `PreToolUse` hooks fire in any order around the first box**, so the last hook does
    not name it. A command's `PostToolUse` fires once it has run, which can be long after the
    next box came.
  - After `1`, 7501 sends `blocked` for the next box at once, sometimes after a `working`,
    and for two commands that are the same sometimes nothing. The title script gets a new
    line at each change of box. After `4`: that step `ERROR`, all others `CANCELED`, `idle`.
  - An answer by step through the local API (§16) reaches exactly that step, whichever box
    shows. When it is the one in the box, the box goes and the next one shows by itself, and
    after the last one it closes; a step that is not in the box leaves the box as it is. A no
    that way ends that step alone, and the turn goes on.
  - Up to 1.6.6 the `msg` of a `blocked` frame has the command's line breaks and runs of
    spaces as one space, so it does not tell two such commands apart. 1.6.7 keeps the spaces
    and writes a line break as `\n` (backslash, n), a tab as `\t`, others as `\r`, `\x1b`,
    `\x07`, `\u200b`, `\u202e`, `\ufffd`; a file path the same way. A question's `msg` loses
    its invisible characters instead. The hooks and the local API (§16) hold the raw text on
    both, and the title script gets no command at all. 2026-12-31, macOS and Linux arm64.
  - **MCP tool calls are asked one after the other**, in 1.6.4 and 1.6.1 alike: the first
    step `WAITING`, the other tool call and a command behind it `PENDING` until it is done
    (macOS, 2026-12-25, the setup above with one stdio MCP server). The waiting step's
    `metadata.toolCall.argumentsJson` holds the whole call, `{ServerName, ToolName,
    Arguments}`, as it does a command's.
- **A subagent's ask says so in `blocked`, not what it asks.** The frame reads
  `blocked:kind=permission` "Approve subagent action", and the ask is in a panel of its own
  ("ctrl+k approve"). The step waits in the subagent's own conversation: an answer with that
  conversation's id as `cascadeId` ran its command. While the main agent asks as well, the
  box is the main agent's. agy 1.6.4 and 1.6.1, 2026-12-25, the setup above; 1.6.6 and 1.6.7
  the same (macOS and Linux arm64, 3 runs each, 2026-12-31). One answer runs the command
  once, also with Ctrl+K or `1` pressed two or three times, or an API answer beside it. An API
  no sent right behind a Ctrl+K can return `200 {}` though the command ran (1.6.6 in 1 of 6
  runs, 1.6.7 in 3 of 6).
  Ctrl+K approves it while its card shows. With `/diff` over the card 1.6.4 still ran the
  unseen command; 1.6.5 does nothing until the view is closed (2026-12-29, Linux arm64,
  Docker, 1 run each; `/artifact`, the subagent view and an expanded approval not probed).
- **Up to 1.6.1, two commands the model calls in one reply are asked one after the other,
  and with no hook the second `blocked` follows the first with nothing between.** 2026-12-05, agy
  1.5.25 (Linux arm64 from the manifest, sha512 checked), Docker `--network none`, tmux
  160×50, a fresh `--gemini_dir` with onboarding and trust seeded, `AGY_CLI_OSC7501=on`, a
  fake Gemini server whose first reply held two `run_command` calls (`touch a.txt`,
  `touch b.txt`), `1` pressed on each ask, the frames read through `tmux pipe-pane`. With
  no hooks (2 runs): `blocked` "Approve Bash: touch a.txt", then, once that was answered,
  `blocked` "Approve Bash: touch b.txt" with no frame between, then `working`, `done`.
  With `PreInvocation`, `PreToolUse`, `PostToolUse` and `Stop` hooks set (3 runs): agy ran
  the two calls in turn, each with its own `PreToolUse` just before its ask and
  `PostToolUse` after it ran, and sent `working` 19–51 ms before the second `blocked`
  (just before the first call's `PostToolUse`). macOS: not probed.
- **A reply given while a command still runs in the background ends no turn on 7501, and
  agy carrying on once that command ends starts none.** The model ran `sleep 8` with
  `WaitMsBeforeAsync: 500` (it went to the background), then answered with text: the
  screen showed the reply and the stream sent `IDLE` with `fullyIdle` omitted (§16), but
  7501 sent nothing. When the command ended, agy took its result as a new model call and
  ran three more `run_command` steps on its own: the stream sent `IDLE` with an empty
  `backgroundTasksUpdate`, then `RUNNING`; 7501 still sent nothing, no `working`. Only
  when that run ended did 7501 send one `done`, holding the last reply. Hooks: `Stop`
  (`fullyIdle: false`) after the first reply, `PreInvocation` before each of agy's own
  calls, `Stop` (`fullyIdle: true`) at the end. 2026-12-04, agy 1.5.24 (3 runs) and
  1.5.10 (1 run), Linux arm64, Docker `--network none`, tmux, `AGY_CLI_OSC7501=on`, a fake
  Gemini server, `--dangerously-skip-permissions`, the frames read through `tmux
  pipe-pane`. macOS: not probed. Koloft dependent: a local tab shows working again on the
  stream's `RUNNING` after the bare `IDLE` that ended its turn, while 7501 has sent nothing
  since. A turn agy starts by itself once a subagent reports back was seen to send
  `working` then `done` (agy 1.5.10, 2026-11-20, the setup of the bullet above); not probed
  again, and the same note's claim for a finished background command did not hold here.
  `!cmd` sends no `working`. No OSC 9, OSC 777 or bare BEL was seen; no OSC 0/2
  unless a title script is set (§11).
- **The turn's reply is in the transcript before `done` arrives (Linux build).**
  2026-11-25, agy 1.5.10, Linux arm64, Docker `--network none`, the API-key route against
  a fake Gemini server, onboarding and trust seeded (§5), a python pty answering the
  terminal's queries, `AGY_CLI_OSC7501=on`. The driver typed a line, then Enter; it
  timestamped every `state=done` frame it read from the pty and polled
  `transcript.jsonl` (§8) every ~3 ms for the `PLANNER_RESPONSE` line holding the reply.

  | Batch | Model delay | Reply size | Turns | Reply line seen, relative to `done` |
  |---|---|---|---|---|
  | 1 | 300 ms | 31 chars | 5 | −9.5 … −20.4 ms |
  | 2 | 0 ms | 31 chars | 10 | −0.9 … −20.5 ms |
  | 3 | 500 ms | ~30 KB | 4 | −9.1 … −21.3 ms |

  In all 19 turns the reply line was on disk before `done`; the narrowest gap was 0.9 ms.
  So Koloft reads an Antigravity turn's reply from the transcript at `done` without
  waiting for it. A remote tab runs this Linux build. Not measured: a turn that ends after
  tool calls, a real Google model.
- **At `done` the transcript holds all of the turn and nothing of the next one (macOS
  build).** 2026-12-30, agy 1.6.6, macOS arm64, `sandbox-exec` with only localhost open, the
  API-key route against a fake Gemini server (answers after 500 ms), a python pty,
  `AGY_CLI_OSC7501=on`, the transcript polled every ~1 ms; two runs, 14 `done` frames. The
  next line was typed with its Enter about 30 ms or 330 ms after `done`:
  - the reply line was on disk 4.8 … 16.0 ms before `done`;
  - the next `USER_INPUT` line came only after that Enter, −4.4 … +6.1 ms from its `working`
    (+34 and +36 ms for the first prompt of a launch). So a `working` that has arrived does
    not mean its prompt is in the transcript yet;
  - a line typed and sent while a turn ran went into the same run: its `USER_INPUT` came
    15 … 19 ms after the first reply, with one `done` at the end of both and no `done` or
    `working` between them (1.5.10 on Linux sent both, §16).

  Koloft dependent: at `done` a local tab notes how long the transcript is and reads no
  further, so a turn that begins during that read is left for its own `done`.

## §11 Status line and window title scripts

- `/statusline <path>` saves `"statusLine":{"type":"command","command":"<path>"}`.
  The title needs a hand-written `"title":{"type":"command","command":"<path>"}`;
  without it `/title on` says "No title command configured in settings.json. Please
  add a "title" block." Each works alone, and both run when both are set.
- (1.4.0) Both run under `sh -c` with agy's launch environment (PATH included). Two
  agy processes at once on one `--gemini_dir` (one `settings.json`), launched with
  different values of one variable: every run of each process's scripts saw only its
  own value. `session_id` always equals `conversation_id` (both `""` before the first
  message); there is no separate per-process id.
- Both scripts get the same JSON on stdin: `cwd`, `session_id`, `conversation_id`
  (§9), `transcript_path`, `model{id, display_name, effort}`,
  `workspace{current_dir, project_dir}`, `version`, `context_window{total_input_tokens,
  total_output_tokens, context_window_size, used_percentage, remaining_percentage,
  current_usage{input_tokens, output_tokens, cache_creation_input_tokens,
  cache_read_input_tokens}}`, `exceeds_200k_tokens`, `product:"antigravity"`,
  `agent_state`, `sandbox{enabled}`, `terminal_width`, `subagents` (once one ran),
  `conversation_title`, `tool_confirmation_pending` (seen on macOS), and `task_count`
  (1.4.7, while background tasks run, §13).
  - `agent_state`: `authenticating` (start), `initializing` (1.4.7, a resumed
    conversation still on the colour or trust screen, §5), `idle`, `working`, `tool_use` (an ask
    is open), `reviewing` (once any artifact exists in `brain/<id>/`, even with
    `RequestFeedback: false`, `agent_state` stays `reviewing` instead of `idle` between
    turns, §19; measured 2026-11-18, agy 1.5.11 macOS).
  - `subagents` (measured 2026-11-18, agy 1.5.11 macOS, a `/teamwork` run of 45
    descendants across depths 1–3): lists every descendant in the tree as
    `{name, role, model, status}` (no `conversation_id`). `status` is `"running"` while
    a descendant is in a turn or waiting on its own children, and `"completed"` once its
    turn ends; completed entries stay in the list for the rest of the session, and when
    an internal orchestrator passes no short `Role`, `role` holds the full multi-kilobyte
    `Prompt` (reaching ~184 KB per title input at 45 descendants).
  - **`tool_confirmation_pending` is `true` only for a permission ask; a model question
    (`ask_question`) sends `tool_use` without it.** The order for a question: hook
    `PreToolUse` (`toolCall.name` `ask_question`), then title `tool_use` with no
    `tool_confirmation_pending`, while the screen shows "Question 1/1: …"; after the
    answer, `working` and `PostToolUse`. For a `run_command` ask: `PreToolUse`, then
    `tool_use` with `tool_confirmation_pending:true` (twice). Measured 2026-12-04 on agy
    1.5.10 (Docker `koloft-probe-muse-agy`, `--network none`, tmux, a fake Gemini server
    answering `ask_question` then `run_command`, a title script and PreToolUse/PostToolUse
    hooks appending their stdin to one file, 1 run) and, for the question, on 1.5.24 (a
    Koloft remote tab on the e2e SSH lab machine, agy from Google's installer, the tab's
    mirrored log, 4 runs). So this is not a change between versions: a question never
    carried the flag.
  - **While only a subagent asks, `tool_confirmation_pending` is `true` with `agent_state`
    `working` or `idle`, not `tool_use`** (1.6.4 and 1.6.1, 2026-12-25, the setup of §10's
    bullet on several commands).
  - `conversation_title` was `null` until `/rename` or a resume pick, even after the
    summaries row had its made-up title. **On 1.5.28 it carries the made-up title too**,
    from the first input after the title call lands (still `working` in the first turn),
    and a `/rename` typed later just changes it: the two look the same, in the input and
    in `annotations/<id>.pbtxt` (2026-12-10, agy 1.5.28 from Google's installer on the
    e2e SSH lab's Linux machine, fake Gemini server, a Koloft remote tab's mirrored log,
    2 runs, one with a `/rename` typed after the first turn). Koloft dependent: while a
    name given at launch is still waiting, a first title agy reports in its turn (`working`
    or `tool_use`, or the input that ends it) is taken as the one it made up, and the
    chase at the turn's end renames it to that name; a first title reported while idle
    (a `/rename`, a resume pick) or any later change is the owner's.
  - `transcript_path` is the transcript itself, `<geminiDir>/antigravity-cli/brain/<id>/
    .system_generated/logs/transcript.jsonl` (1.6.6 and 1.6.7, macOS and Linux arm64,
    2026-12-31, 2 runs each); on 1.3.6 it named a folder beside `antigravity-cli` that
    holds none.
  - There is no cost key on the API-key route (1.3.6 and 1.4.0). In `context_window`,
    input = prompt − cached tokens, output = answer + thinking tokens;
    `context_window_size` is 1048576.
  - **On the API-key route (Linux build) there is no prompt-cache key: nothing says
    whether the cache is warm or when it expires.** The only cache facts are the token
    counts in `context_window.current_usage` (`cache_read_input_tokens` took the server's
    `cachedContentTokenCount`, 8000; `cache_creation_input_tokens` stayed 0); no
    `prompt_cache` object, no expiry time, no TTL (time to live) key. 2026-12-08, agy
    1.5.26 (build `1.5.26-5842117080252416`, Linux arm64 from the manifest, sha512
    checked), Docker `koloft-probe-muse-agy` `--network none`, tmux, a fake Gemini server
    whose every answer reported `cachedContentTokenCount` 8000 of 9000 prompt tokens; one
    script set as both status line and title logged all 19 inputs over launch and two
    turns (7 carrying the 8000), 1 run.
    Not probed: the Google sign-in route; the macOS build.
  - The first two inputs at launch (`authenticating`) carry `"model":null` (1.4.0).
  - Since 1.6.4 `model.id` is the model's id; before, it was the label, which
    `model.display_name` still is (macOS, 1.6.3 and 1.6.4, 2026-12-28).
- The scripts run at start and on each state change only: none in 25 s idle, 5 in a
  12 s turn.
- **Once the folder agy runs in is removed, the scripts still run, inside the removed
  folder.** 2026-11-22, agy 1.5.10 Linux arm64 (`koloft-probe-muse-agy`), Docker
  `--network none`, tmux, a fake Gemini server, a status script logging `pwd -P` and its
  stdin: after the folder was removed and a prompt sent, three more runs came, each with
  `pwd -P` printing nothing, and `cwd` and `workspace.current_dir` / `project_dir` still
  naming the removed folder. macOS: not probed.
- Status line: its stdout lines (several lines and ANSI colour work) replace agy's
  own line; with `"stack_with_default":true` agy's line (`? for shortcuts … Gemini 3.1
  Pro · low`) comes first and the script's lines below. A script exiting non-zero
  prints "⚠ Statusline Error ⎿ command failed: exit status 1 …" into the conversation
  area; ccstatusline exits 1 on the `"model":null` inputs ("Invalid status JSON
  format"), so it does this once per launch (1.4.0). ccstatusline also rewrites its
  `--config` file.
- Title: stdout goes out as `OSC 2;<text> BEL`, only when the text changed. Empty
  output, or a non-zero exit with no output, sends an empty `OSC 2`; `/exit` sends an
  empty `OSC 2`.
- **`terminalTitle` in `settings.json`** is a list of `status`, `session` and `project`,
  giving `🟢 <name> · <folder>`, with a spinner while working. Another name, or a plain
  string, opens Settings Error (1.6.3 too, which otherwise ignores the key). A `title`
  command wins over it. `/title off` stops that command, empties the title and writes
  `"enabled": false`; `terminalTitle` does not take over, and `/title on` restores it.
  2026-12-29, 1.6.5, Linux arm64 in tmux. Koloft dependent: a tab's settings keep the
  owner's `terminalTitle` and write `title` anew at every launch, which clears
  `"enabled": false`.
- Since 1.6.5 `model.quota_bucket` names the bucket the model draws on, once a quota is
  loaded (§23). The API-key route has no quota, so no such key.

## §12 Hooks

- Files: `<geminiDir>/config/hooks.json` (run with cwd `<geminiDir>/config`) and
  `<workspace>/.agents/hooks.json` (cwd `<workspace>/.agents`), both, in no fixed
  order. No per-launch flag; `--gemini_dir` or `HOME` picks the user file.
- Format: `{"<hookName>": {"<Event>": […], "enabled"?: bool}}`. Plain events take a
  list of `{"type":"command"?, "command", "timeout"?}`; `PreToolUse` and
  `PostToolUse` take `[{"matcher":"*", "hooks":[…]}]`.
  **One bad top-level value drops the whole file**, every good entry in it too. Only agy's
  log says so ("failed to parse hooks.json", "loaded 0 named hooks").
  - The value counts, not its name: a list or a string, as `entries`, `inherits`, `exclude`
    and `$schema` usually hold, drops the file; a hook object under one of these names runs,
    and `null` is harmless.
  - Inside an entry, also one with `enabled: false`, these drop the file: an `enabled` that
    is no boolean; a known event that is no list; a hook without `command`; `command` beside
    `prompt` or `model`; a `timeout` not written as a plain int32 (`5.0`, `1e2`); a `matcher`
    that is no string. Unknown events and fields take any value, `null` means not set, and
    key names ignore case (of two spellings the last non-null one wins).
  - A bad `.agents/hooks.json` in the folder does not stop the user file's hooks (1.6.6 and
    1.6.7, macOS, 1 run each). Up to 1.6.6 agy still ran the files a user file's `entries`
    list names; 1.6.7 does not.
  - 207 shapes, `-p`, the same answer on 1.4.0 and 1.5.32 (Linux arm64, 1 run), 1.6.6 and
    1.6.7 (macOS arm64 2 runs, Linux arm64 1 run), 2026-12-31.
- Commands run under `sh -c` with agy's whole environment plus
  `ANTIGRAVITY_CONVERSATION_ID`; not `ANTIGRAVITY_LS_ADDRESS` or
  `ANTIGRAVITY_CSRF_TOKEN`.
- stdin is camelCase JSON: `conversationId`, `workspacePaths`, `transcriptPath` (→
  `transcript_full.jsonl`), `artifactDirectoryPath`, `modelName`
  (`gemini-3.1-pro-low`), plus `cwd`, `hookEventName`, `lastUserInput` (1.5.11 macOS,
  2026-11-18; child and grandchild hooks carry that child's own `conversationId` and
  omit `parentConversationId`, `rootConversationId` and `agentName` at runtime; a main
  conversation's hooks carry `rootConversationId`, equal to `conversationId`, on 1.6.6 and
  1.6.7, 2026-12-31), plus per event:

  | Event | Fires | Extra fields |
  |---|---|---|
  | `SessionStart` | first prompt of a new conversation, after `/clear` or `/new`, and for each subagent; never on `-c`, `--conversation`, in-TUI `/resume` or `/fork` | none (no `source`, no parent id) |
  | `PreInvocation` / `PostInvocation` | around every model call | `invocationNum`, `initialNumSteps` |
  | `PreToolUse` | before the tool runs. With one ask at a time, before its ask; since 1.6.2 the hooks of one reply's calls fire in any order around the first box (§10) | `toolCall{id, name, args}`, `stepIdx` |
  | `PostToolUse` | after the tool really ran (not when denied); for a background command, when it ends | `toolCall`, `stepIdx`, `error:""`, `result` (what the model reads, `Command exited with code 0.…`; seen on 1.6.6 and 1.6.7); no diff |
  | `Stop` | end of the agent loop | `executionNum`, `continuationActive` (1.6.6 and 1.6.7), `terminationReason` (`NO_TOOL_CALL`, `TERMINAL_CUSTOM_HOOK` after `/compact`, `ERROR`), `fullyIdle` (false while a subagent runs), `error` |

- `artifactDirectoryPath` is a plain absolute path on the machine agy runs on,
  `<geminiDir>/antigravity-cli/brain/<conversationId>` (no `file://`), in every event
  from the first `SessionStart` on (2026-10-29, agy 1.4.7 Linux in Docker,
  `--gemini_dir=/work/g`, a fake Gemini server, three turns in tmux; no subagent ran, so
  a subagent's hooks are **not probed yet**). That folder holds
  the conversation's artifacts and its `scratch/` (§8, §19); 1.3.6's system prompt tells
  the model to put scratch scripts and files in `{{ArtifactDirectoryPath}}/scratch/`,
  "They will be persisted" (not rechecked on 1.4).
- **What a `PostToolUse` hook sees of a `run_command`.** 1.4.7 Linux arm64 in Docker,
  fake Gemini server, `-p` then `-c -p`, `--dangerously-skip-permissions`, hook entry
  `/bin/sh <file>` (dash), 2026-10-25: stdin is one compact line holding
  `"toolCall":{"args":{"CommandLine":"<cmd>","WaitMsBeforeAsync":…,"toolSummary":…},"name":"run_command"}`
  and also `lastUserInput`, the prompt as typed, so words the user wrote show up in
  every tool event of that turn. Inside `CommandLine`, `<`, `>` and `&` arrive as
  JSON `\u` escapes (`\u` then `003c`, `003e`, `0026`), so `&&` never shows as such,
  and quotes as `\"`; spaces stay as they are. The hook's
  `$HOME` was the one agy was launched with (a file the hook touched under it changed).
  The same run of the macOS build (1.4.7 darwin_arm64, macOS 26.6.2, a throwaway tart
  VM, `/bin/sh` being bash there) gave the same stdin and the same `$HOME`.
- `PermissionRequest`, `Notification`, `UserPromptSubmit` and `SessionEnd` in either
  `hooks.json` are ignored and never fire (again on 1.6.7, macOS and Linux, 2026-12-31).
  **No hook tells that agy waits for the user, or for what**: an
  ask shows as the 7501 `blocked` frame (§10), `tool_use` in §11, a `WAITING` step in the
  local API (§16), and `RUNNING` in the summaries db. Since 1.6.2 the hooks of other calls
  of the same reply can fire while one waits (§10), so the last `PreToolUse` is not the ask.
  `ask_question` fires Pre/PostToolUse; `!cmd` fires nothing.
- When a subagent's `SessionStart` runs there is no summaries row yet for it (nor for
  a new parent), so nothing in the hook tells a child from a parent.
- `PreToolUse` stdout:
  - empty → normal;
  - `{}`, or JSON with no `decision` → as if empty since 1.5.30; up to 1.5.29 it denied
    (2026-12-29, macOS arm64, `-p`, 1.4.7 to 1.6.5; 1.6.5 also on Linux arm64 and in the
    TUI, both hook files);
  - `{"decision":"deny","reason":"<r>"}` → deny, the model reads `Encountered error in
    tool execution: tool call denied by pre-tool hook: <r>`; this holds under
    `--dangerously-skip-permissions` too, in the TUI and in `-p` (which still ends
    `SUCCESS`, exit 0). Since 1.6.5 an empty reason reads `no reason provided by hook
    "jsonhook__<hookName>_PreToolUse_0_0"` (macOS, Linux, 2026-12-29);
  - text that is not JSON, an unknown `decision`, exit 1 or 2, a timeout → as if empty since
    1.5.25; up to 1.5.24 the tool did not run (same runs). Only `{"decision":"deny"}` with
    exit 0 stops a tool, so a guard that breaks lets everything through;
  - `{"decision":"allow"}`, with or without `permissionOverrides` → the ask still
    appears; `"ask"` → as if no answer; `"force_ask"` → an ask even for `view_file`,
    with a `Reason: <reason>` line. On `ask_question`, 1.6.3 dropped the question after the
    yes; 1.6.4 shows it (macOS, 2026-12-28).
- **A plugin's `UserPromptSubmit` hook fires and can refuse a message.** Its `plugin.json`
  and `hooks.json` name the agent-plugins.org 1.1.0 `$schema`; `command` is a bare program
  name or a `./` path. 2026-12-29, 1.6.5, macOS and Linux, an account and a project plugin;
  1.5.30 did not fire it (the notes say since 1.6.1). It runs before `SessionStart`, on
  every message; stdin `{hook_event_name, session_id, cwd, prompt}`.
  `{"additional_context":"…"}` adds a system message to the request.
  `{"decision":"deny","reason":"…"}`: no model call, no `SessionStart` or `Stop`; the TUI
  shows "Send Message Error" but 7501 sends `done` "Task complete"; `-p` exits 1. Bad
  output, exit 2 or 30 s without an answer let the message through.
- Adding words for the model:
  - `SessionStart` printing `{"injectSteps":[{"systemMessage":{"systemMessage":"…"}}]}`
    adds a user-role content after the first prompt: "The following is a
    <SYSTEM_MESSAGE> not actually sent by the user… injected by a SessionStart
    hook:\n…". It is stored once in the transcript and sent in every later request,
    also after a `--conversation` or `-c` resume and in a `/fork`, until a compaction
    (§17). On 1.3.6 300 KB arrived whole. On 1.5.14 (Linux, 2026-11-21, once) a
    1,262,401-byte text reached the model as 49,178 bytes ending in
    `\n<truncated 1213433 bytes>`: 49,152 bytes of the wrapped message and that 26-byte
    note, the same cut 1.5.30 makes (the remote bullet below).
  - **On a remote tab it arrives whole, and a resume keeps the first text.** 2026-11-17,
    agy 1.5.10 (manifest build, sha512 checked) in the e2e SSH lab image (Docker, Debian
    12, arm64), a stand-in Gemini server on the API-key route. The tab was started the
    way Koloft starts a remote one: its own `agyTab` (with `sessionStartOutput(text)` as
    `start`), `mergedAgySettings`, `mergedAgyHooks` and the machine package's
    `agy-hook.sh`, rendered from this repo and run as `ssh -tt <lab> 'sh
    "$HOME/.koloft/tabs/<tab>.sh" start 120 40'` from the Mac; the packages went in with
    `docker cp` rather than Koloft's tar push, and the key, the server's address and `-i
    <prompt>` were added by hand. Each tab was ended by killing its tmux server. A text of `koloftPrompt('agy')`, a blank
    line and a 7,232-byte block holding newlines, tabs, `'`, `"`, backticks, `$HOME`,
    `$(whoami)`, `\`, `%s`, `!!`, Chinese and an emoji (10,852 bytes) was in the
    `gemini-3.1-pro-preview` request as one exact string (SHA-256 matched). A tab started
    with a text holding `OLDTEXT-A1`, then started again with `--conversation=<its id>`
    and a text holding `NEWTEXT-B2`: the resumed request carried both turns and
    `OLDTEXT-A1`, never `NEWTEXT-B2`, and its hook log had no `SessionStart`.
  - **A text of about 24 KB arrives whole on a remote tab too.** 2026-11-20, agy 1.5.10,
    the same lab, rendering and stand-in. The text was `koloftPrompt('agy')`, then two
    blocks of 9,845 and 9,844 bytes, each at the 10,000-byte limit as Koloft counts it,
    made of lines holding Chinese, `$HOME`, backticks, `{{x}}`, `'`, `"`, `%s`, `!!`,
    `$(id)`, curly quotes and an emoji (23,797 bytes in all). The `gemini-3.1-pro-preview`
    request held it as one exact string, 2 of 2 runs, each on a new tab.
  - **A remote tab's text of 48,781 bytes arrives whole; agy cuts the wrapped message at
    49,152 bytes.** 2026-12-14, agy 1.5.30 (manifest build, sha512 checked) in the e2e SSH
    lab image (Docker, Debian 12, arm64), a stand-in Gemini server in the container on the
    API-key route. The tab was Koloft's own `agyTab` with `sessionStartOutput(text)` as
    `start`, `mergedAgySettings` and `mergedAgyHooks`, and the machine package from
    `machinePackageFiles`, all rendered from this repo, copied in with `docker cp` and run
    as `ssh -tt <lab> 'sh "$HOME/.koloft/tabs/<tab>.sh" start 120 40'` from the Mac, with
    `-i <prompt>` added; each tab ended by killing its tmux server. The text was
    `koloftPrompt('agy')`, then `everyWorkspacePart` and `workspaceInstructionsPart` each
    around a block of lines holding Chinese, `$HOME`, backticks, `{{x}}`, `'`, `"`, `%s`,
    `!!`, `$(id)`, `\`, curly quotes and an emoji. The hook's text reaches the model as one
    message: a 226-byte head ("The following is a <SYSTEM_MESSAGE> … injected by a
    SessionStart hook:\n"), the text, and `\n</SYSTEM_MESSAGE>`. At 48,781 bytes of text it
    was whole, 3 of 3 runs. At 51,781 bytes the message stopped at exactly 49,152 bytes
    (48,926 bytes of the text, a plain prefix of it), then `\n<truncated 2873 bytes>`, and
    the turn still ran: the same cut 3 of 3 runs. So 49,152 less the 244 bytes around it,
    48,908 bytes, should be the most that arrives whole with its closing tag (worked out,
    not run at that size).
  - `PreInvocation` printing `{"injectSteps":[{"ephemeralMessage":"…"}]}` adds it as
    the last user content of that one request; copies do not pile up.
  - **What a `PreInvocation` hook can read of the model's earlier words.** 1.4.7 Linux
    arm64 in Docker, fake Gemini server answering text plus a `run_command` and then
    text, `-p` and two `-c -p` turns, `--dangerously-skip-permissions`, 2026-10-24:
    before every model call `transcript_full.jsonl` already holds every earlier step,
    the last call's `PLANNER_RESPONSE` too, so the words the model wrote beside a tool
    call are there before the call after that tool. That line reads
    `{"step_index":…,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","created_at":…,"input_tokens":…,"cache_read_tokens":…,"output_tokens":…,"content":"<text>","tool_calls":[…]}`,
    in that order, with no `{` before `content`. stdin also carries `lastUserInput`, the
    prompt as typed, unwrapped. After a tool call the ephemeral message reaches the
    model appended to that call's `functionResponse.output` after a blank line, not as a
    content of its own. A hook entry `/bin/sh <file>` runs under dash there (Debian
    12). The same run of the macOS build (1.4.7 darwin_arm64, macOS 26.6.2, a throwaway
    tart VM) gave the same line shape, order and timing and the same texts at the
    fake server; its transcript also saves each injected message as a step
    `{"source":"SYSTEM_SDK","type":"EPHEMERAL_MESSAGE"}` (the Linux transcript was not
    looked at for this).
- **A `PreToolUse` hook gets about 30 s unless its entry sets `timeout` (seconds). One that
  runs out denied the tool up to 1.5.24, and lets it run since 1.5.25.** 2026-12-29: 1.6.5
  (macOS, Linux) cut a 75 s hook with no `timeout` at 30.0 s and ran the command; 1.5.24
  (macOS) did not run it; the hook's child was dead on both. 1.4.2 Linux arm64 in
  Docker, fake model, `-p …
  --dangerously-skip-permissions --output-format json`, a hook that slept then exited 0
  printing nothing before a `run_command`, 2026-10-19: a 75 s sleep with no `timeout` and a
  20 s sleep with `"timeout": 5` were cut at ~30 s and ~5 s, the command did not run, and
  the model read `Encountered error in tool execution: JSON hook
  "jsonhook__wait_PreToolUse_0_0" failed: command failed: signal: killed` (`-p` still exit
  0). The hook's own `node` process lived on after that kill and wrote its "released"
  line later. A 130 s sleep with `"timeout": 3600` let the command run (130 s). No model
  request was made while a hook held.

- **A `Stop` hook printing `{"decision":"block","reason":"<text>"}` (or `"decision":
  "continue"`) keeps the turn going with `<text>`.** 2026-10-20, agy 1.4.3 Linux arm64
  (manifest build, sha512 checked) in Docker, fake Gemini server, `-p "say hi"
  --dangerously-skip-permissions --output-format json`, the hook acting once: the server
  got one more request whose last user content was `<SYSTEM_MESSAGE>\nStop hook blocked
  termination: <text>\n</SYSTEM_MESSAGE>`; PreInvocation and PostInvocation fired again,
  then Stop again (`executionNum` 1, `terminationReason` `NO_TOOL_CALL`); `num_turns`
  stayed 1. The text is kept in the transcript. A hook that always blocks gets 10
  continuations; the 11th block is ignored. `injectSteps` from a `Stop` hook is dropped
  (`unknown field "injectSteps"` in agy's log). Not run in the TUI.

### A repository's own `.agents/hooks.json`

2026-11-21, agy 1.5.14 on macOS, measured: `--gemini_dir` at a throwaway folder, an API-key
login against a fake Gemini server that kept every request, `-p … --dangerously-skip-permissions`
and the TUI in a pty, a throwaway git repo with a linked worktree.

- **Each checkout runs its own file**: a linked worktree (a sibling, or one inside the
  repo at `.claude/worktrees/<n>`) ran only its own `.agents/hooks.json`, never the main
  checkout's; started in `repo/scripts`, the repo root's file ran.
- **No separate trust for hooks**: with `trustedWorkspaces: []` the `-p` run ran them; in
  the TUI nothing ran before the folder-trust question was answered (SessionStart waits
  for the first prompt anyway). A worktree of a trusted repo asked that question again.
- **The hook runs in `<checkout>/.agents`**, so `node ../scripts/x.mjs` runs that
  checkout's copy. Its stdin's `cwd` and `workspacePaths` are where agy started — a
  subfolder when started in one — and it carries `conversationId` and
  `artifactDirectoryPath` (that conversation's own folder under `brain/`).
- **`PreToolUse` on `run_command`** (`toolCall.args.CommandLine`): no output lets it run;
  `{"decision":"deny","reason":"…"}` stops it and the model reads "tool call denied by
  pre-tool hook: <reason>"; `{"decision":"allow"}` does not skip the ask. `"timeout"` is
  in seconds, 30 when absent, and with `timeout: 120` a 70 s hook let the command run. `{}`,
  exit 1 or 2 and a hook past its timeout stopped it here; newer versions let it run (the
  stdout list above).
- **`PostToolUse` could not reach the model**, until it could replace the tool's result:
  `{"overwriteResult":"<text>"}` is what the model reads on 1.6.5, and did nothing on 1.5.14
  (macOS, 2026-12-29). On 1.5.14 `injectSteps`, `decision`, plain text and
  exit 2 with stderr all left the request unchanged. A `PreInvocation` hook that prints
  `{"injectSteps":[{"ephemeralMessage":"…"}]}` puts the text into the next request only
  (not the ones after, nor a `-c` continuation), next to Koloft's own `PreInvocation`
  text. `matcher: "write_file|edit_file"` fires on those two tools (`args.Path`) and not
  on `run_command`.
- **A process the `SessionStart` hook starts detached** lives on after the hook (3 ms)
  and after agy exits.

Koloft dependents: the repo's own `.agents/hooks.json` (ADR-0053).

## §13 Tools

- Up to agy 1.4.2 the model gets 13 tools: `view_file`, `run_command`, `manage_task`,
  `send_message`, `schedule`, `invoke_subagent`, `define_subagent`,
  `manage_subagents`, `write_to_file`, `replace_file_content`, `read_url_content`,
  `search_web`, `ask_question`. Every one requires `toolSummary` and `toolAction`.
- `write_to_file {TargetFile (absolute), CodeContent, Overwrite, Description,
  ArtifactMetadata?}`; `replace_file_content {TargetFile, TargetContent,
  ReplacementContent, StartLine, EndLine, AllowMultiple, Instruction, Description}`;
  `run_command {CommandLine, Cwd, WaitMsBeforeAsync}`; `invoke_subagent
  {Subagents:[{TypeName:"self"|"research", Role, Prompt, Model?}]}` (no `TypeName`
  gives an INVALID step); `ask_question {questions:[{question, options[],
  is_multi_select}]}`, answered to the model as `A1: <option>`.
- **On agy 1.4.7 the file tools are `write_file` and `edit_file`, and `view_file` /
  `read_url_content` are gone.** 2026-10-28, agy 1.4.7 Linux arm64 in Docker with no
  network, a fake Gemini server (API-key route, `modelProvider: "gemini"`), the TUI in
  tmux with `--dangerously-skip-permissions`, every hook logged: the request's tool list
  was `read_file, run_command, manage_task, send_message, schedule, invoke_subagent,
  define_subagent, manage_subagents, write_file, edit_file, search_web, ask_question`.
  `write_file {Path, Content, Overwrite?, Append?, ArtifactMetadata?}`; `edit_file {Path,
  Target, Replacement}`; a call with `TargetFile` / `CodeContent` failed validation
  ("missing properties 'Path', 'Content'"). PreToolUse and PostToolUse carry
  `toolCall.name` `write_file` / `edit_file` with those `args`. `edit_file`'s result
  reads "Made 1 replacement in <path> starting at line 2 (+1/-1 lines)." with no
  unified diff.
- **On the API-key route `write_to_file` and `replace_file_content` are gone since agy
  1.4.3, whichever Gemini model runs.** 2026-12-31, macOS arm64 builds from the GitHub
  releases, a throwaway home, `agy -p --dangerously-skip-permissions` against a fake
  Gemini server (API-key route) that called `replace_file_content` on a file; one run per
  cell:

  | agy | file tools offered | the forced `replace_file_content` |
  |---|---|---|
  | 1.4.0, 1.4.2 | `write_to_file`, `replace_file_content` | edits the file |
  | 1.4.3, 1.4.4, 1.4.7, 1.5.0, 1.6.4, 1.6.7 | `write_file`, `edit_file` | `unknown tool: "replace_file_content"`, file unchanged |

  Those runs used each version's default model. 1.4.3 and 1.6.7 answered the same with
  `--model` `gemini-4-argon-high`, `gemini-3.8-flash-low`, `gemini-3.6-flash-low` and
  `gemini-3.1-pro-low`, and 1.6.7 with `gemini-4-neon-high`. Not probed: 1.4.1, the
  Google sign-in route, a model that is not Gemini.

  Koloft dependents: `replace_file_content` is the one file tool whose arguments
  Koloft does not count lines from, so each such edit makes `lastDiffFor` read the whole
  transcript. On made-up transcripts (same day, median of 25 reads) that took 1.4 ms for
  1 MB, 4.1 ms for 3.47 MB and 25.6 ms for 25 MB. That only 1.4.0 to 1.4.2 reach it on
  every route and model is inferred, not checked. Before `lastDiffFor` goes, raise
  `MIN_AGY_VERSION` to 1.4.3 or later and check a Google sign-in and a Claude model.
- A command that outlives `WaitMsBeforeAsync` returns "running as a background task
  with task id: <conv>/task-N … logs at file://…/brain/<id>/.system_generated/tasks/task-N.log".
  `manage_task` handles these background tasks (`Action: "list" | "kill" | "status" | "send_input"`,
  `TaskId?`, `Input?`); it is not a to-do list.
- **A `run_command` waits at most 10 s, then runs on as a background task for at least 11
  minutes.** 2026-11-19, agy 1.5.10 Linux arm64 in Docker (`--network none`), `agy -p
  --dangerously-skip-permissions` against a fake Gemini server whose model called
  `run_command {CommandLine: "sleep 660; echo done-after-660", WaitMsBeforeAsync: 10000}`,
  `ps` read every 15 s; one run. `WaitMsBeforeAsync` is required (a call without it
  fails validation: "missing property 'WaitMsBeforeAsync'"), and the tool's description
  bounds it to "500 to 10000". At 10 s the model got the background-task answer above;
  the command ran its full 660 s, and at 660 s agy sent the model a new request whose
  last part was a `<SYSTEM_MESSAGE>` "[Message] … sender=<conv>/task-2 …" (as §13's
  `schedule` firings do). `-p` stayed up the whole time, printing "root agent idle;
  waiting for 1 background task(s) to finish". The TUI, and a task of 15 minutes: §41.
- **`run_command` takes an optional `NotificationTimeoutSeconds`: one early wake while the
  command still runs.** 2026-12-29, agy 1.6.5 Linux arm64, Docker `--network none`, the TUI
  with `--dangerously-skip-permissions`, a fake Gemini server, `WaitMsBeforeAsync: 1000`, 1
  run each. Set to 8 (a 25 s command) and 60 (660 s): that long after the command went to
  the background agy started a turn on a `<SYSTEM_MESSAGE>` from `<conv>/task-2`,
  "Background command is still running after 8s: <command>": `PreInvocation`
  (`invocationNum` 0), `PostInvocation`, `Stop` with `fullyIdle:false`, no 7501 frame (it
  stays `working`), title `working` then `idle` with `task_count:1`. It came once; the end
  woke the model as usual. A command that ended before its timeout: no early wake. Not set
  (25 s, 660 s): no request before the end. 1.6.3 did the same with 8. Not probed: with
  `IsDaemon`, during a running turn, macOS.
- **Subagents nest 5 deep since 1.6.4; before that 10.** 2026-12-29, agy 1.6.5 Linux arm64,
  Docker `--network none`, the TUI, a fake Gemini server calling `invoke_subagent` at every
  level, 1 run: `nesting_depth` 1 to 5 started; the call from depth 5 gave the model
  "Encountered error in tool execution: maximum subagent nesting depth (5) exceeded", and
  its `PostToolUse` the same words in `error`. 1.6.3 the same way: 10; that it changed in
  1.6.4 is from the notes. macOS, `--remote-agent`: not probed.
- **Subagents, `/teamwork` and `swarm` (measured 2026-11-18, agy 1.5.11 on macOS, a real
  `/teamwork` TUI run and a `-p --input-format stream-json` `swarm` run against a fake
  Gemini server):**
  - `invoke_subagent` takes flat `{TypeName, Role, Prompt, Model?, Workspace?}`;
    `manage_subagents` takes `{Action: "list" | "kill" | "kill_all", ConversationIds?}`;
    `send_message` takes `{Recipient, Message}`.
  - Each subagent is a child conversation in `conversation_summaries.db` with
    `parent_conversation_id` set to its caller's `conversation_id`, `nesting_depth` 1, 2,
    …, and `agent_name` set to `TypeName` (`"self"`, `"teamwork"`,
    `"teamwork_interviewer"`, `"teamwork_orchestrator"`, …); a killed child sets
    `killed: 1`. When a parked child is woken later by `send_message`, it runs
    `PreInvocation` … `Stop` with no second `SessionStart`.
  - `swarm {action: "add", name, brief, n?, tasks?}` spawns child conversation(s)
    (`<name>`, or `<name>-1`..`<name>-<k>`) whose `SessionStart` fires at once, with
    `parent_conversation_id` = the coordinator's `conversation_id` and `agent_name` =
    the member name in `conversation_summaries.db`, and writes
    `brain/<coordinatorId>/.system_generated/swarm/{swarm.json, members.json, board.jsonl}`.
    A worker parks by calling `swarm_wait`, which returns at once and ends its turn with
    `Stop {fullyIdle: true}`; `@<name>` or `@all` in `post_message` wakes it on a new
    `PreInvocation`; `swarm {action: "kill", name}` ends it.
  - **A subagent next to a background command.** 2026-12-11, agy 1.5.29 linux-arm64 (from
    the manifest, sha512 checked), Docker `--network none`, the TUI in tmux with
    `--dangerously-skip-permissions`, a fake Gemini server whose first reply held
    `invoke_subagent {TypeName:"self", Role, Prompt}` and `run_command {CommandLine:"sleep
    <n>", WaitMsBeforeAsync:500}`, every hook and title input logged, `ListBackgroundTasks`
    and the summaries db read every 2 s; 2 runs, the subagent ending first and the command
    ending first.
    - `invoke_subagent` returns at once: its `PostToolUse` came 0.05–0.2 s after its
      `PreToolUse`, then the child's `SessionStart` (the child's own id), then the
      command's `PreToolUse`. The child's hooks carry its own id, and its `Stop` says
      `fullyIdle: true` even while the parent's command still runs.
    - The parent's `Stop` says `fullyIdle: false` while either one runs, also in the turn
      agy starts by itself when the first of them ends; it says `true` once both have.
    - `task_count` and `ListBackgroundTasks` count the command only, never the subagent.
      The title input's `subagents` holds `{name:"self", role:<the Prompt>, status}`: the
      `Prompt`, not the `Role`, is its `role`; in a run the same day, of the same build and setup, with one
      `invoke_subagent` (`Role: "probe helper"`, a longer `Prompt`) and no command, the
      first title input's `role` was the `Role`, and from about 0.3 s later on the
      `Prompt`. `status` went `running` → `completed`, but
      one title input still saying `running` came 0.3 s after the child's `Stop` in both
      runs, and `completed` only 0.3 s after that.
- **`schedule` and what the hooks see of it.** 1.4.7 Linux arm64 in Docker with no
  network, fake Gemini server, the TUI in tmux, every hook logged, 2026-10-26. The
  tool is `schedule {Prompt, DurationSeconds | CronExpression, IsDaemon?,
  MaxIterations?, ExactTiming?, TimerCondition?}`: a one-shot timer or a cron, run as a
  background task whose id is `<conversation id>/task-<stepIdx of the call>`. The call
  returns at once ("Tool is running as a background task with task id: …"); the footer
  shows "1 task(s)" and a line "● [time] 25s timer running".
  - `PreToolUse` carries `toolCall {name:"schedule", args}` and `stepIdx`.
    `PostToolUse` for it comes only when the task ends: a timer when it fires, a cron
    after its last firing (`MaxIterations`), with the same `stepIdx`.
  - Each firing starts a turn by itself: `PreInvocation` (`invocationNum` 0), one model
    request whose last content is a `<SYSTEM_MESSAGE>` "[Message] … sender=<task id>
    priority=MESSAGE_PRIORITY_HIGH content=<Prompt>", then `Stop`. No `SessionStart`.
  - While a timer or a plain cron waits, every `Stop` says `fullyIdle:false` (a 25 s
    timer; a `* * * * *` cron with `MaxIterations` 2, both firings); the `Stop` after
    the last firing says `true`. A cron with `IsDaemon:true` gives `fullyIdle:true` on
    every `Stop`, the one that set it up included, while it keeps firing every minute.
  - `manage_task {Action:"kill", TaskId:"<task id>"}` cancels it ("Task … cancelled."):
    `Pre`/`PostToolUse` fire for `manage_task` with `error:""`; no `PostToolUse` for
    the `schedule` ever comes. The short id `task-2`, sent from the conversation that
    set it, cancels it the same way. A malformed id fails with a non-empty `error`.
    After `/clear`, `task-2` sent from the new conversation came back to the model as
    "Tool execution was canceled", with a `PreToolUse` and no `PostToolUse`.
  - A `CronExpression` agy cannot read ("not a cron") fails at once: `PostToolUse` for
    the `schedule` comes right after its `PreToolUse`, with `error` "invalid
    CronExpression …".
  - After `/clear` the screen and footer show no task, yet a daemon cron and a 45 s
    one-shot timer both went on to fire a turn in the old conversation, their hooks
    (the timer's `PostToolUse` too) carrying the old conversation id.
  - **A turn the old conversation runs after `/clear` reaches the hooks only: no title
    script run, no OSC 7501 frame, nothing on screen.** 2026-12-08, agy 1.5.10 Linux
    arm64, Docker `--network none`, the TUI in tmux with `--dangerously-skip-permissions`,
    a fake Gemini server, every hook and every title-script input logged with a
    timestamp. The model set the schedule, then `/clear`, then a typed prompt in the new
    conversation. 3 runs: a 40 s timer twice, an `IsDaemon` `* * * * *` cron with
    `MaxIterations` 2 once.
    - Title script (3 runs): it ran with the old id up to `/clear`, then only with the new
      id (idle at `/clear`, then around the new prompt). No firing in the old
      conversation (the timer's `PostToolUse`, `PreInvocation`, one model request, `Stop`;
      the cron's two `PreInvocation` … `Stop`, all carrying the old id) came with a
      title-script run, so a title script that renames the tmux session to
      `k-<conversation id>` (as Koloft's does) left it named after the new conversation
      through every firing.
    - OSC 7501 (1 run, a timer, `AGY_CLI_OSC7501=on`, frames read through `tmux pipe-pane
      -O`): no frame came for the firing; the last frame stayed the new conversation's
      `done`. The turn that set the schedule sent `working` and no `done` (its `Stop` said
      `fullyIdle:false`, §10).
    - Screen (the 2 timer runs, read after the firing): only the new conversation.
    - On this build `schedule` refuses `toolSummary` ("additional properties
      'toolSummary' not allowed").
    - Not probed: the status-line script; 7501 and the screen for the cron; a firing
      whose turn asks for a permission; the macOS build.
  - A message the user typed did not cancel a timer set with `TimerCondition:"any"`:
    the `Stop` after it still said `fullyIdle:false`.
  - It lives in the process: killed and resumed with `-c`, agy showed the conversation
    but nothing fired in the next 150 s and the footer listed no task.
  - The Connect API's `ListBackgroundTasks {cascadeId}` lists it while it waits
    (`toolName:"schedule"`, `description:"Timer: 25s, Prompt: …"`) and returns `{}` once
    it has ended.
  - Not probed: a `TimerCondition` timer cancelled by a subagent's or a task's message;
    cancelling a task from the TUI's `/tasks`; the macOS build.
- **Daemon commands, and no Monitor.** 1.4.7 Linux arm64 in Docker with no network, a
  fake Gemini server, the TUI in tmux with `--dangerously-skip-permissions`, every hook
  logged, `ps` and `ListBackgroundTasks` read every few seconds, 2026-10-28.
  - The tool list that build sent was `read_file`, `run_command`, `manage_task`,
    `send_message`, `schedule`, `invoke_subagent`, `define_subagent`,
    `manage_subagents`, `write_file`, `edit_file`, `search_web`, `ask_question`.
    `run_command` takes `{CommandLine, WaitMsBeforeAsync, toolSummary, IsDaemon?}`;
    `IsDaemon` is described as "long-running support processes that are meant to keep
    running in the background indefinitely … (e.g., dev servers, file watchers,
    tunnels)". Its description also says a backgrounded command notifies the model
    when it finishes. No tool streams a running command's output to the model or wakes
    it on a line of output, the way Claude Code's Monitor does (CC§8); `schedule`'s
    `TimerCondition` only cancels a timer early when a message arrives.
  - `python3 -m http.server` with `IsDaemon:true`: `PreToolUse` carries the args
    as sent (`"IsDaemon":true`, typed), the command is a direct child of agy, the
    turn's `Stop` says `fullyIdle:true`, the footer shows "1 task(s) · /tasks" and a
    line "● [time] <command> running", and `ListBackgroundTasks {cascadeId}` answers
    `{tasks:[{conversationId, task:{taskId:"<conversation id>/task-<stepIdx>",
    toolName:"run_command", toolSummary, description:"<command>", startTime,
    stepIndex, logUri, isDaemon:true}}]}` (a plain backgrounded command: the same
    without `isDaemon`; no task: `{}`). No hook comes while it runs.
  - The same with no `IsDaemon` (`sleep 25`): `Stop` says `fullyIdle:false`; when it
    ends, `PostToolUse` with the same `stepIdx`, then a turn agy starts by itself on a
    `<SYSTEM_MESSAGE>` "Task id … finished with result", then `Stop` with
    `fullyIdle:true`. A daemon that exits by itself (`sleep 10` with `IsDaemon:true`)
    gives the same `PostToolUse` and the same turn.
  - `manage_task {Action:"kill", TaskId}` on a daemon: `Pre`/`PostToolUse` for
    `manage_task` with `error:""`, the process gone, `ListBackgroundTasks` empty; no
    `PostToolUse` for the `run_command`. Without `toolSummary` the call is valid; with
    it, it fails tool validation and no hook fires.
  - `/tasks` opens a list ("Agent Backgrounded", the command and "running"; keys
    "enter View output  k Kill Task  x Remove Task From List", lowercase since 1.6.7). `k`
    killed the daemon:
    the process was gone and `ListBackgroundTasks` empty within 3 s, and no hook came
    in the next 30 s, nor with the next turn.
    The state stream (§16) told of it within 10 ms: `IDLE`, `fullyIdle:true`,
    `"backgroundTasksUpdate": {}`, and a list asked for the moment that message came was
    already `{}`, 30 of 30 (agy 1.6.7, Linux arm64, Docker `--network none`, a fake Gemini
    server, 2027-01-01, 8 runs, one of them without `IsDaemon`).
  - From outside agy, one background command stops with the Connect API's
    `CancelCascadeSteps {cascadeId, stepIndices: [<the task's stepIndex>]}`, which
    answered `{}`: that command's process was gone, a second background command kept
    running and stayed in `ListBackgroundTasks`, the status line went `state=done` then
    idle, and the model got no request (no new turn). A `kill -TERM -<pgid>` of the
    command's own process group (its `bash -c` leads a session of its own; the group of
    its parent is agy's, and killing that ends agy) does the same: process gone,
    `ListBackgroundTasks` `{}`, no request. 2026-12-10, agy 1.5.27 on macOS, a fake Gemini
    server (`GEMINI_API_KEY`, `GOOGLE_GEMINI_BASE_URL`), `WSL_INTEROP=koloft`, `run_command`
    with `sleep 902` and `sleep 903`; 1 run each. The same on agy 1.5.28 linux-arm64 in
    the e2e Docker ssh lab image (no network, agy in `tmux -L koloft`, the token on its
    command line): the script Koloft runs over SSH (`agyApiCmd(…, 'cancel-step')`, built
    from the source) exited 0, `sleep 902` was gone, `sleep 903` ran on and stayed listed,
    no model request; 2 runs. Not probed: whether a `PostToolUse` follows the cancel.
  - After `/clear` the footer showed no task while the daemon kept running, and
    `ListBackgroundTasks` with the old conversation id still listed it. Ending agy
    (Ctrl+C twice) ended it.
  - The status line and title scripts (§11) get `task_count`, the conversation's
    background tasks, left out when there are none. With a daemon started: `working`
    without it, `working` with `task_count:1`, then `idle` with it. A `k` in `/tasks`
    ran the scripts again 0.3 s later, `idle` with no `task_count`. Koloft dependent: a
    remote tab whose `task_count` falls below the tasks it shows asks
    `ListBackgroundTasks` over SSH which one ended.
  - Without `--dangerously-skip-permissions` the daemon's `PreToolUse` comes before
    the ask (`tool_use`, `tool_confirmation_pending:true`). Declined with `4`: the next
    title input is `idle` with no `task_count`, and no other hook comes (no
    `PostToolUse`, no `Stop`). Allowed with `1`: `working` with no `task_count`, then
    `Stop`, then `idle` with `task_count:1`; the count came only after the turn ended.
- **A plain backgrounded command stays open past its turn, with no sign of life on the
  hooks, and the model can kill it.** Measured 2026-12-10, agy 1.5.28 (linux-arm64),
  Docker `--network none`, the TUI in tmux, a fake Gemini server that asked for two
  `run_command` calls with `WaitMsBeforeAsync: 1000` and no `IsDaemon`
  (`until [ -f /tmp/never.flag ]; do sleep 15; done` and `while true; do echo tick;
  sleep 20; done`) and ended its turn; 1 short run (60 s) and 1 long run (35 min, `ps`
  and the task logs read every 5 min).
  - Each runs as `bash -c <command>`, a direct child of agy, and outlives the turn: both
    were alive at 35 min (`ps` pcpu 0.0 each), `Stop` says `fullyIdle:false` and the
    status line's `task_count` is 2. A new plain turn after 35 min left both running.
  - A later turn that only answers with text says agy is not fully idle either. With one
    plain `while` command running, a turn sent with `SendUserCascadeMessage` and then a
    typed one each ended with `Stop` `fullyIdle:false` and the stream's `IDLE` with
    `fullyIdle` omitted (§16), `ListBackgroundTasks` still listing the command; `Stop` said
    `true` only after the command ended and agy's own turn on it was over. 2026-12-22, agy
    1.5.10 linux-arm64, Docker `--network none`, tmux, a fake Gemini server, 1 run.
  - Nothing on the hooks tells a quiet command from a printing one: no hook came in the
    35 min. The printing one grows its `brain/<conv>/.system_generated/tasks/task-N.log`
    (642 bytes at 35 min); the quiet one's stays 0 bytes. The status line script ran
    every 20 s the whole time, the tick's own period; whether a print starts it was not
    probed.
  - `manage_task {Action:"kill", TaskId:"<conv>/task-N"}` on the plain command: its
    process was gone and `task_count` dropped to 1; `Pre`/`PostToolUse` for
    `manage_task`, no `PostToolUse` for the `run_command`.
- **Plain background commands, one after another, and a decline between them.** 1.4.7
  Linux arm64 in Docker with no network, a fake Gemini server, the TUI in tmux in the
  default approval mode (every command asked, `1` to allow, `4` to decline), every hook
  and every title-script input logged, `ps` and `ListBackgroundTasks` read every 10 s,
  2026-10-29.
  - `run_command {CommandLine:"sleep 45; echo P-DONE", WaitMsBeforeAsync:500}` and, a
    turn later, a `sleep 70` one: each turn's `Stop` says `fullyIdle:false`, then the
    title input is `idle` with `task_count:1`, then `task_count:2`.
    `ListBackgroundTasks` lists both (`toolName:"run_command"`, `description` the
    command line as sent, `stepIndex` the `PreToolUse`'s `stepIdx`). When the first
    ends: its `PostToolUse` (same `stepIdx`), the title scripts run again with
    `task_count:1`, and the list holds only the second; when that ends, a title input
    with no `task_count` and `{}`.
  - A command that finishes inside `WaitMsBeforeAsync` (`echo fast-one`) gets its
    `PostToolUse` before the turn's `Stop` (`fullyIdle:true`) and never shows in
    `ListBackgroundTasks` or `task_count`.
  - In every turn, after an allowed command's `PreToolUse` comes a `PreInvocation`
    with `invocationNum` 1 (the model reading the result) before the `Stop`; each new
    turn, typed or started by agy itself, opens with `invocationNum` 0. A declined
    command (`echo declined-one`) gets its `PreToolUse` and nothing after it in that
    turn: no `PreInvocation`, no `PostToolUse` ever, no `Stop`, and it is in neither
    `task_count` (still 2) nor `ListBackgroundTasks`.
  - With nothing declined, a plain command ending starts a turn by itself
    (`PreInvocation` `invocationNum` 0, `Stop` `fullyIdle:true`), as with
    `--dangerously-skip-permissions`. When the last thing in the conversation was a
    declined command ("Interrupted · What should Antigravity CLI do instead?"), the two
    commands ending started no turn: their `PostToolUse` and the title scripts came, no
    model request and no `Stop` in the next 40 s. A decline followed by a typed prompt
    that ran a command left that next command's ending its turn as usual.
- **In one reply, a background task followed by a declined command shows only in
  `task_count`.** Measured 2026-12-11, agy 1.5.29 linux-arm64 (from the manifest, sha512
  checked), Docker `--network none`, the TUI in tmux in the default approval mode, a fake
  Gemini server, every hook and title input logged, `ListBackgroundTasks` read every 2 s.
  - A reply holding `run_command sleep 60` then `run_command echo …` (`WaitMsBeforeAsync:
    500` each), `1` on the first ask and `4` on the second (1 run): the sleep went to the
    background, then the echo's `PreToolUse` and ask came. After the decline nothing came on
    the hooks: no `PreInvocation`, no `Stop`, no `PostToolUse` for the echo. The title
    inputs: `tool_use` with no `task_count` (the first ask), `working`, `tool_use` with
    `task_count:1` (the second ask), `working` with it, `idle` with it;
    `ListBackgroundTasks` listed the sleep. When the sleep ended: its `PostToolUse`, one
    title input still saying `task_count:1`, then one without it; no turn started.
  - A reply holding `schedule {DurationSeconds: 50}` then a `run_command`, `4` on the
    command (1 run): the timer was not asked; the title inputs said `tool_use`, `working`
    and `idle`, each with `task_count:1`, and nothing came on the hooks after the decline.
    When the timer fired: its `PostToolUse`, one title input still saying `task_count:1`,
    then one without it; no turn started.
  - `task_count` counts the conversation's own commands and timers, not its subagents'
    commands: with a timer set by the parent and a `sleep` run by its subagent both
    running, the parent's title input said `task_count:1`, while `ListBackgroundTasks
    {cascadeId: <parent>}` listed both, the sleep under the subagent's `conversationId`
    (1 run).
  - Esc right after a command goes to the background comes too late to cut its turn
    short: after `1` on a `run_command` with `WaitMsBeforeAsync: 500`, the
    `PreInvocation` with `invocationNum` 1 came about 10 ms after the command went to the
    background, before an Esc 0.6 s or 1.6 s after the `1` (2 runs). An Esc inside a
    3000 ms `WaitMsBeforeAsync` killed the command: no process, no `task_count`, no
    `PostToolUse`, no `Stop` (1 run).
- **In one reply, a background command followed by a question: the question opens while the
  command runs, and no hook between them says the command ran.** Measured 2026-12-28, agy
  1.5.10 linux-arm64, Docker `--network none`, the TUI in tmux with
  `--dangerously-skip-permissions`, a stand-in Gemini server whose first reply held
  `run_command {CommandLine: "perl -e 'sleep 30'", WaitMsBeforeAsync: 500}` and
  `ask_question`, every hook logged; 1 run. The command's `PreToolUse`, 0.5 s later the
  question's `PreToolUse` and "Question 1/1" on screen, `ps` still showing the command; no
  `PreInvocation` between them. When the command ended, its `PostToolUse`, the question still
  open. A second run the same day read `ListBackgroundTasks` every 100 ms: it listed the
  command from its start to its end, all of it under the question. With a `PreToolUse` hook
  that answered `{"decision":"deny"}` to the command (1 run), the question opened all the
  same, no `PostToolUse` came for the command and the list stayed `{}`. So the hooks do not
  tell a running command from a refused one there, and the list does. Koloft dependent: a tab
  left with a question goes to sleep only when nothing runs behind it.
- **A picture path in the prompt is opened and read as a picture.** Measured 2026-11-14,
  agy 1.5.9 on macOS with a real signed-in account (a copy of the sign-in file in a
  `--gemini_dir` of its own, `WSL_INTEROP=koloft`), `agy -p … --output-format json`, 1 run
  each. The prompt was "What word is in this picture? Answer with the word only." then a
  blank line and `Picture: <path>` naming a PNG with the word ZEBRA drawn on it (the
  word nowhere in the text or the file name). With the PNG inside the folder agy ran
  in, the answer was `ZEBRA`. With the PNG outside it, `-p` produced no answer and
  listed `denied_actions: [{action: "read_file"}]`: the outside-workspace ask of §26,
  which headless mode cannot show. Not run: the same in the TUI, where that ask shows.
- **A `/<skill>` first line pasted with a `Picture:` line still sends the skill, and
  the line goes with the words in one turn.** Measured 2026-11-17, agy 1.5.10 (build
  `5253791805734912`, `linux_arm64.json`), Docker `--network none`, a fake Gemini
  server, bare `agy` in a pty, the text written as one bracketed paste plus `\r` on the
  first OSC 7501 `idle` frame (as §31). With and without `\n\nPicture: <png>` (the PNG
  outside the workspace): `/probe-skill say hi` (in `<ws>/.agents/skills/`; 3 runs with
  the picture, plus 1 inside tmux 3.3a on the title script's first `idle`) and the
  built-in `/antigravity-guide …` sent `<USER_REQUEST>` holding the words and the
  `Picture:` line, and the `<SKILL>` block in the same user part; `$ARGUMENTS` stays as
  written. `/nosuch do X` went as plain text, the `Picture:` line in `<USER_REQUEST>`. No
  request held `inlineData`, `fileData` or `image/png`.
- **`CancelCascadeSteps` stops a daemon command and a subagent's command too, sent with the
  task's own conversation id** (a plain command of the conversation itself: "Daemon
  commands, and no Monitor" above). Measured 2026-12-11, agy 1.5.29 linux-arm64 (from the
  manifest, sha512 checked), the e2e Docker ssh lab image with `--network none`, agy in
  `tmux -L koloft` with `--csrf_token` and `--dangerously-skip-permissions`, a fake Gemini
  server whose first reply held `run_command` `perl -e 'sleep 901'` and `perl -e 'fork;
  sleep 902'` with `IsDaemon: true`, a plain `perl -e 'sleep 903'`, and `invoke_subagent
  {TypeName:"self", Role, Prompt}`, the subagent's first reply a plain `perl -e 'sleep 911'`
  and a daemon `perl -e 'fork; sleep 912'`; `WaitMsBeforeAsync: 1000` each; 3 runs (the
  first without the subagent).
  - `ListBackgroundTasks` answered the same five tasks for the parent's id and for the
    subagent's: the subagent's as `taskId` `<subagent id>/task-N` with its own
    `conversationId`, and its step numbers 2 and 3 the same as two of the parent's. The
    subagent itself is not a task (as in the subagent bullet above); its commands are.
  - `CancelCascadeSteps {cascadeId: <the task's conversationId>, stepIndices: [N]}` stopped
    each one, both straight to the local port and through the script Koloft runs over SSH
    (`agyApiCmd(…, 'cancel-step')`, built from the source, exit 0), each way on each of
    the three across the runs: the parent's daemon (3 runs), the subagent's plain command
    and the subagent's daemon (2 runs each). The process was gone 4 s later (both
    processes of a `fork`, stopped through the local port; not tried through the script),
    it left `ListBackgroundTasks`, every other command ran on, agy stayed up, and the fake
    server got no request from either conversation. The parent's plain command was left
    running each time.
  - `invoke_subagent` with a `toolSummary` failed validation ("additional properties
    'toolSummary' not allowed").
  - Not probed: a daemon or a subagent's command on the macOS build (a plain command
    there: "Daemon commands, and no Monitor" above), a step of an old conversation after
    `/clear`, and whether a `PostToolUse` follows.

## §14 Asks in the terminal and the keys that answer them

- **Since 1.6.7 the hint line under a box is lowercase** ("↑/↓ navigate · tab amend", "enter
  select · esc skip", "enter submit all", "esc disabled during file edits …"); the quotes
  below are older. Titles, questions, rows, their numbers and what each digit, Esc and Tab
  does are those of 1.6.6 for a command, a create, an edit and a read in and outside the
  folder, an MCP tool and a question. 2026-12-31, macOS and Linux arm64, 1 run per key and
  system. An ask whose scope hides rows was not produced.
- File create: a diff, then "Allow creation of this file? > 1. Yes, allow creation 2.
  No, deny creation". File edit: "Accept this file edit? 1. Yes, accept this change 2.
  No, reject this change", with "shift+tab to auto-approve file edits". `1` applies;
  `2` rejects (file untouched, transcript ERROR "user denied permission for
  write_file(…)", "Interrupted", turn ends, 7501 `idle`).
- Command: "Run this command?" — 1. Yes, run command / 2. Yes, and always allow in
  this conversation (prefix) / 3. Yes, and always allow (Persist to settings.json) /
  4. No, cancel. Enter or `1` runs it. `4` declines ("User declined the tool call",
  transcript GENERIC ERROR "permission check failed for command … user denied
  permission"). Esc declines with no error step. Both show "Interrupted · What should
  Antigravity CLI do instead?", end the turn and send 7501 `idle` with no `done`.
- Question: "Question 1/1: <q>", the options plus "Write-in…". A digit picks that
  option at once; ↑/↓ then Enter picks too.
- **Own words and several questions by keys.** 1.4.7 Linux arm64 in Docker with no
  network, a fake Gemini server answering with an `ask_question` call, the TUI in tmux
  160×50, keys by `tmux send-keys`, the model's next request read for the tool result,
  2026-10-29. The digit of "Write-in..." (`N+1`) opens "Your answer:" ("enter Submit · esc
  Back"); the words, then Enter, send it: the model got `A1: A ripe mango, please`. The
  same `3`, words and Enter sent in one burst worked too. With two questions the box reads
  "Question 1/2" ("→ Next · enter Select"); a digit, or a write-in and its Enter, moves to
  "Question 2/2" ("← Back · enter Submit All"), and the digit or write-in there sends both:
  `A1: Banana\nA2: Medium, please`, and `A1: A ripe mango\nA2: Large`. A question with
  `is_multi_select: true` draws its options as `[ ] Apple` with "space Toggle · enter
  Submit", and `GetCascadeTrajectory` gives it `"isMultiSelect": true` (a single-pick
  question has no such key).
- **A question that takes several picks: digits tick, Enter sends.** agy 1.5.1 (sha256
  `d2b02615…9565`, the binary of the bullets below), Docker `--network none`
  (`agy-a-img`, tmux 3.3a, 160×50), a fake Gemini server answering with `ask_question`
  (`is_multi_select: true`, options Apple / Banana / Cherry), keys by `tmux send-keys`
  300 ms apart from 1.2 s after `blocked`, the tool result read from the model's next
  request, 2026-11-06; two runs per line unless marked. The box reads `1. [ ] Apple` …
  `4. Write-in...` and "↑/↓ Navigate · space Toggle · enter Submit · esc Skip"; a ticked
  row shows `[x]`. A digit moves to that row and toggles it, and sends nothing (the step
  stayed waiting 8 s); Enter sends. `1`, `3`, Enter and `3`, `1`, Enter both sent `A1:
  Apple, Cherry` (option order); Space, Down, Down, Space, Enter the same; `1`, `1`, Enter
  or Enter alone sent `A1: ` (empty); a digit above the options did nothing. Write-in:
  `4` (or Enter on its row) opens "Your answer:" under the list with the ticks kept, and
  Enter there sends at once on the last question (on question 1 of 2 it moves to question
  2): `4`, `A ripe mango`, Enter sent `A1: A ripe mango`; ticks first, then the write-in,
  `A1: Apple, A ripe mango`. With two questions and the
  several-pick one first, its footer says "enter Submit" but Enter goes to "Question
  2/2", whose digit then sends both: `1`, `3`, Enter, `2` sent `A1: Apple, Cherry\nA2:
  Medium`; with it second, `2`, then its ticks and Enter, sent `A1: Medium\nA2: Apple,
  Cherry`. Keys in one `send-keys` burst (`1 3 Enter`) were all taken. Through the
  Connect API (§16), `responses: [{question, selectedOptionIds: ["1","3"]}]` sent `A1:
  Apple, Cherry`, and the two questions' responses in one call sent both; `200 {}` each
  time. An option whose own text holds a comma runs into the next one (`Red, dark` and
  `Blue` sent `A1: Red, dark, Blue`).
- **No key unticks a several-pick question's options at once, so keys cannot redo an
  answer whose ticks went in but were not sent; the Connect API can.** agy 1.5.8 (build
  `1.5.8-4602374149505024`, Linux arm64 from the manifest, sha512 checked), Docker
  `--network none` (`agy-a-img`, tmux 3.3a, 160×50), a fresh `--gemini_dir`, a fake
  Gemini server answering with `ask_question` (`is_multi_select: true`, Apple / Banana
  / Cherry), keys by `tmux send-keys` 300 ms apart from 1.5 s after `blocked`,
  2026-11-13; one run per line. With Apple and Cherry ticked, Ctrl+U, Backspace,
  Delete, Tab, ←, →, Home, `0` and Ctrl+A changed nothing; `4` opened "Your answer:"
  with the ticks kept and Esc went back to the list with them still kept; `1` unticked
  Apple only and Enter then sent `A1: Cherry`. The options have no "none" row that
  unticks the rest, and Esc on the list skips the question. With
  the same two ticked on screen, `HandleCascadeUserInteraction` with `selectedOptionIds:
  ["2"]` sent `A1: Banana`.
- **`--dangerously-skip-permissions` does not answer a question.** agy 1.4.12 (build
  `1.4.12-4768735748292608`, Linux arm64 from the manifest, sha512 checked) in Docker with
  no network, tmux 160×50, a fresh `--gemini_dir` with onboarding and trust seeded, a fake
  Gemini server answering with `ask_question {questions:[{question, options:["Apple",
  "Banana"], is_multi_select:false}]}`, 2026-11-03. With the flag (its log line
  "--dangerously-skip-permissions: auto-approving all tool permissions") and without it,
  2 of 2 runs each drew "Question 1/1: Which fruit do you want?" with "3. Write-in..." and
  "↑/↓ Navigate · enter Select · esc Skip", sent no model request for 12 s, and after `2`
  gave the model `Created At: …\nCompleted At: …\nA1: Banana`. With `AGY_CLI_OSC7501=on`,
  `tmux pipe-pane` saw `idle`, `working`, `blocked:kind=question` (msg the base64
  question), `done`. In 1.4.12 `ask_question`'s schema is only `questions[{question,
  options (2 or more strings), is_multi_select?}]` with `additionalProperties: false`: no
  `toolSummary` or `toolAction`.

- **An answer taken shows as the 7501 frame leaving `blocked`.** agy 1.5.1 (build
  `1.5.1-4523430503120896`, Linux arm64 from the manifest, sha512 checked) in Docker
  `--network none` (`agy-a-img`, tmux 3.3a, 160×50), a fresh `--gemini_dir` per run with
  `modelProvider: "gemini"`, the folder trusted and onboarding seeded, a fake Gemini
  server answering a `run_command` or `ask_question` call, `AGY_CLI_OSC7501=on`, frames
  read through `tmux pipe-pane` with a time stamp, keys by `tmux send-keys`, 2026-11-05.
  The `blocked` frame and the ask's text always came in the same read. `1` on a command
  ask or a digit on a question, sent 0, 100, 300 or 2500 ms after `blocked` (22 runs):
  the model got the tool result 4–22 ms after the key, and the next frame came 14–25 ms
  after it — `working`, or `done` with no `working` when the model answered within about
  20 ms; `working` came at the key even for a command that ran 4 s. `4` gave `idle` 20–25
  ms after the key, with no `done` (4 runs). Through the Connect API (§16),
  `HandleCascadeUserInteraction` returned `200 {}` in about 1 ms and `working` followed
  2–4 ms later (6 runs). A key sent 50–64 ms before `blocked`, before the ask was drawn,
  was not taken (6 runs): no frame for 60 s, and the digit was left unsent in the input
  box under the ask. On 1.5.1 the opening `blocked:kind=auth` frame of §10 did not come;
  the first frame was `idle`. Not probed: the file-deny key `2`; macOS.
- **The same question asked again right after an answer comes as a new `blocked`, unless
  the model asks again within milliseconds.** agy 1.5.3 (build `1.5.3-6604829099950080`,
  Linux arm64 from the manifest, sha512 checked) and 1.3.6 (the image's), the setup of the
  bullet above, 2026-11-08: the fake answered the first question's result with the very
  same `ask_question` (1.3.6 needs `toolSummary` and `toolAction` in it), and `2` answered
  each question 2.5 s after its frame. With the fake answering after 100 ms (3 runs) or
  1.5 s (2 runs) on 1.5.3, and at once on 1.3.6 (2 runs): `working` 11–23 ms after the
  key, then `blocked:kind=question` again when the second question came (17 ms – 1.5 s
  later), then `working`, `done`. With the fake answering at once on 1.5.3 (the result
  reached it 7–9 ms after the key; 3 runs) no frame came at all: the screen drew the
  second question under the first one's `blocked`, so a watcher of the frames cannot
  tell it from the first.

- **A question the person already pressed keys in.** agy 1.5.1 (the binary of the bullet
  above, sha256 `d2b02615…9565`, copied into `agy-a-img`), the same setup, a fresh
  `--gemini_dir` per run, one question (Apple / Banana) or two (fruit, size), keys by
  `tmux send-keys` 300 ms apart, a paste by `load-buffer` + `paste-buffer -p`,
  2026-11-05; one run per line, two where marked.
  - A digit picks by its number wherever the highlight is: after Down ×1, ×2 (on
    "Write-in..."), ×3 (it stops there), Up ×1 (it stops on row 1), Home or PageUp
    (neither moves it), or a paste (the text is dropped), `2` sent `A1: Banana`, and
    `3`, `Purple`, Enter sent `A1: Purple`.
  - With "Your answer:" open (Enter on Write-in, ×2; with `hello` typed, ×2), `2` was
    typed into it and nothing was sent, the frame staying `blocked`; `3`, `Purple`,
    Enter sent `A1: 3Purple` / `A1: hello3Purple`.
  - With two questions, question 1 answered in the terminal: `2`, `2` sent `A1: Apple\nA2:
    Medium`, the second `2` left in the input box; with → pressed to question 2 (×2):
    `A1: User Skipped\nA2: Medium`.
  - Keys that undo this: Esc in "Your answer:" goes back to the list (empty or not; the
    text is gone when it is opened again), while Esc on the list skips the question
    (`A1: User Skipped`); Ctrl+U empties the box and does nothing on the list; ← on an
    option row goes back one question, keeping its pick, and does nothing on question 1
    or inside the box. Ctrl+U, `N+1`, Ctrl+U, Esc, then ← once per later question
    brought back question 1's list from every state tried (15 runs, each answered as
    asked) — but only when every question has the same number of options, since a digit
    above `N+1` opens nothing and the Esc then skips. Koloft does the same as for Codex
    instead: once the person pressed a key in a question since it was asked, it
    leaves it to them and presses nothing.
  - The Connect API (§16) answers over whatever the person did on screen. agy 1.5.23
    (build `1.5.23-4790387785728000`, Linux arm64 from the manifest), Docker `--network
    none` (`koloft-probe-muse-agy`, tmux, 160×50), a fresh `--gemini_dir`, a fake Gemini
    server, keys by `tmux send-keys`, `HandleCascadeUserInteraction` 1.5 s after the
    keys, 2026-12-03; one run each. Two questions, `1` (Apple) pressed so the box showed
    "Question 2/2": `selectedOptionIds: ["2"]` for both sent `A1: Banana\nA2: Large`,
    and `cancelled: true` sent the `user cancelled ask_question` error of §16. One
    question, `3` and `mango` typed into "Your answer:" and not sent: `["2"]` sent `A1:
    Banana`. Each time `200 {}`, the box closed with "Answered from another device.",
    and nothing the person pressed reached the model. So Koloft leaves a question the
    person pressed a key in alone on this route too.
- **Esc skips one question at a time; skipping the last sends them all as skipped, and
  the turn goes on.** agy 1.5.23 (build `1.5.23-4790387785728000`, Linux arm64 from the
  manifest, sha512 checked), Docker `--network none` (`koloft-probe-muse-agy`, tmux,
  160×50, a plain user), a fresh `--gemini_dir` with onboarding and trust seeded, a
  fake Gemini server answering with `ask_question`, keys by `tmux send-keys`,
  2026-12-03; one run each. One question: one Esc drew `(skipped)`, and the model got
  `A1: User Skipped` 60 ms later and answered. Two questions: the first Esc moved to
  "Question 2/2" and sent nothing; the second sent `A1: User Skipped\nA2: User Skipped`.
  - **What a skipped or cancelled `ask_question` writes to the transcript, hooks, 7501
    and the local API** (2026-12-11, agy 1.5.29 darwin arm64 on macOS, a fresh
    `--gemini_dir` with `WSL_INTEROP=1`, `AGY_CLI_OSC7501=on`, a python pty against a
    fake Gemini server, one run each):
    - Skipping every question with Esc (single-select, multi-select, or two questions
      skipped in turn) writes the `GENERIC` result step as `status: "DONE"` with
      `content` `"Created At: …\nCompleted At: …\nA1: User Skipped"` (or `A1: User
      Skipped\nA2: User Skipped`), fires `PostToolUse` with `error: ""` and `result`
      holding the same `A1: …` text, sends 7501 `working` then `done`, and ends with a
      normal `Stop` (`terminationReason: "NO_TOOL_CALL"`). `GetCascadeTrajectory` marks
      each skipped question with `"skipped": true` (whereas typing `"User Skipped"` into
      "Your answer:" records `"writeInResponse": "User Skipped"` while writing the same
      `A1: User Skipped` line to the transcript and `PostToolUse.result`).
    - Skipping only one of two questions writes `A1: Apple\nA2: User Skipped` or
      `A1: User Skipped\nA2: Large`; pressing Esc inside "Your answer:" and then picking
      an option writes `A1: Banana`; submitting an empty write-in or an unticked
      multi-select writes `A1: `.
    - Cancelling via `HandleCascadeUserInteraction` (`askQuestion: { cancelled: true }`)
      writes the `GENERIC` step as `status: "ERROR"`, `error: "user cancelled
      ask_question"`, `content` ending in `"Encountered error in step execution: user
      cancelled ask_question"`, fires `PostToolUse` with `error: "user cancelled
      ask_question"` and `result: ""`, and the model still answers and finishes with
      7501 `done` and `Stop` (`NO_TOOL_CALL`).
    - Koloft dependent: `TranscriptFollower` marks a turn `cutShort: 'interrupted'` when
      its last `ask_question` result either is `ERROR` with `"user cancelled
      ask_question"` or is `DONE` with every `A<n>:` line equal to `User Skipped`, so
      both local and remote Antigravity tabs stop nudging until the owner speaks again.
    - **A question open for more than about 10 s gets a `Duration:` line too, skipped or
      answered.** agy 1.6.4 (build `1.6.4-4620199824064512`, Linux arm64 from the
      manifest, sha512 checked), Docker `--network none` (`koloft-probe-muse-agy`, tmux
      160×50), a fresh `--gemini_dir` with onboarding and trust seeded, a fake Gemini
      server, keys by `tmux send-keys`, 2026-12-27, one run each. Esc on one question
      open 11 s wrote `Created At: …\nCompleted At: …\nDuration: 11s\nA1: User Skipped`;
      two questions skipped the same `Duration: 11s\nA1: User Skipped\nA2: User Skipped`;
      open 76 s `Duration: 1m16s`; `1` pressed at 11 s `Duration: 11s\nA1: Apple`. Open 1,
      2, 3, 4, 5, 7 and 9 s: no such line. Between 9 and 11 s: not probed.
- **In the transcript a question's `args.questions` is JSON text, not a list.** 2026-12-21,
  169 `ask_question` calls in this Mac's own transcripts: `tool_calls[].args` is
  `{"questions": "[{\"question\":…,\"options\":[…],\"is_multi_select\":…}]"}` in every one.
  The `GENERIC` steps after it come one per call, in the order of
  the calls; an answered one is `DONE` with `Created At:`, `Completed At:` and sometimes a
  `Duration:` line above `A1: <answer>`, one closed unanswered is `CANCELED` or `ERROR`.
- **A question or command ask open when agy is killed does not come back on
  `--conversation`.** agy 1.5.3 (build `1.5.3-6604829099950080`, Linux arm64) and 1.3.6,
  Docker with no network, tmux 3.3a, a fresh `--gemini_dir`, a fake Gemini server, `AGY_CLI_OSC7501=on`,
  `--csrf_token`, 2026-11-09; 7 runs (question with SIGHUP ×4, with SIGKILL ×2, a
  `run_command` ask with SIGHUP ×1). On SIGHUP agy cancels the step itself (an `idle`
  frame, exit 0, the step `status 6` = CANCELED in `conversations/<id>.db`); on SIGKILL
  the step stays waiting on disk and the resume cancels it. After `--conversation=<id>`
  no box draws, the only frame is `idle`, no model request goes out in 20 s, the screen
  shows `● AskQuestion(<question>)` / `⎿  Interrupted · What should Antigravity CLI do
  instead?`, `GetCascadeTrajectory` (§16) shows the step `CORTEX_STEP_STATUS_CANCELED`,
  and `HandleCascadeUserInteraction` on it answers `500 "input not registered for step
  <n>"` (1.6.7 answers a step not waiting with 400, §16). The next typed line
  reaches the model after a `functionResponse` whose error is `Tool execution was canceled`
  (in `output` on 1.3.6), followed by a system notice that "All your
  subagents and background tasks have been stopped due to server restart". A canceled
  command never ran.
- **A mouse click anywhere does nothing to a question, and a question left alone does
  not end by itself.** agy 1.5.10 (Linux arm64, the `koloft-probe-muse-agy` image),
  Docker `--network none`, the API-key route with onboarding and trust seeded, a fake
  Gemini server answering with `ask_question {questions:[{question, options:["Apple",
  "Banana"], is_multi_select:false}]}`, the TUI in a python pty with pyte at 120×40
  answering its terminal queries, 2026-11-25; one run each. In the default inline mode
  agy turned on no mouse mode, so a terminal sends it no click; in `altScreenMode:
  "always"` it turned on `?1003h` and `?1006h` (1.4.2 turned on 1002 and 1006, §27). In
  both, an SGR click (`ESC[<0;7;19M` then `…m`) on the row `2. Banana` left the box as it
  was and sent the model nothing; `2` then sent `A1: Banana`. In the inline mode the box
  left alone for 150 s stayed on screen, 7501 stayed `blocked:kind=question`, and no
  request reached the model.
  - 2026-12-18, agy 1.6.0 (build `1.6.0-6289397793030144`, the Linux arm64 and macOS
    arm64 builds from the manifest, sha512 checked), `altScreenMode: "always"` as
    Koloft writes it, a fresh `--gemini_dir` with onboarding and trust seeded, the
    API-key route against a stand-in Gemini server answering with `ask_question` (Apple
    / Banana), the TUI in a python pty with pyte at 120×40 answering its queries; Linux
    in Docker `--network none` (2 runs per row), macOS on the Mac with `WSL_INTEROP` set
    (1 run per row). agy turned on `?1002h ?1003h ?1006h` and `?1049h`. An SGR press and
    release (on macOS after a motion report `ESC[<35;…M` at the same cell, as xterm
    sends with 1003 on; on Linux without one) on `2. Banana`, on `3. Write-in...` and on row 1 above
    the box each left `> 1. Apple` highlighted, opened no "Your answer:", sent no 7501
    frame and nothing to the model in 2.5 s; `2` then sent `A1: Banana` each time, so no
    answer box had opened. On a several-pick question (`is_multi_select: true`), a click
    on the `[ ]` of `2. [ ] Banana` ticked nothing: `2` then ticked it and Enter sent
    `A1: Banana` (1 run per build, after a motion report).
  - The same through tmux as a remote tab runs it (Linux in Docker, `tmux -L koloft -u
    -f` Koloft's `TMUX_CONF` with `mouse off`, 1 run per row on the option and the
    Write-in rows): tmux passed the pane's mouse modes out and the click in (a pane
    program logged `ESC[<0;10;5M ESC[<0;10;5m` as sent); agy left the box as it was and
    sent the model nothing, and `2` then sent `A1: Banana`.
    The SSH hop between Koloft and that tmux was not run.
  Since 1.6.4 a click picks the answer (§43), so a click counts as the person touching an
  Antigravity question (`aMouseClickCanAnswerItsDialog: true`).
- **A no can carry the person's words: `userDenyInstruction`.** agy 1.5.24 (build
  `1.5.24-5270640559783936`, Linux arm64 from the manifest, sha512 checked), Docker
  `--network none` (`koloft-probe-muse-agy`, a plain user, tmux 160×50), a fresh
  `--gemini_dir` with onboarding and trust seeded, a fake Gemini server calling
  `run_command {CommandLine: "touch x.txt"}` or `write_file` and logging every request,
  `AGY_CLI_OSC7501=on`, the ask answered 1.5 s after it showed, 2026-12-04.
  `HandleCascadeUserInteraction` (§16) with `permission: {allow: false,
  userDenyInstruction: "use pnpm instead"}` → `200 {}`; the model got, 4–6 ms later,
  `…user denied permission to run command:\ntouch x.txt\nThe following instruction was
  provided by the user as an alternative: use pnpm instead` in place of the usual "Do not
  attempt to circumvent this denial…" line (3 runs), and for a file to create `…user
  denied permission for write_file(<path>). The following instruction was provided by the
  user as an alternative: use pnpm instead` (2 runs). Nothing ran or was written; the turn
  went on to the model's answer and one `done`. A read outside the workspace (`read_file`,
  ask `Approve ReadFile: Read: <path>`) and an edit inside it (`edit_file`, ask `Approve
  Edit: Write: <path>`) ended the same way, the denial for `read_file(<path>)` or
  `write_file(<path>)` followed by the same sentence, `working` 4–7 ms and `done` 24–25 ms
  after the call, the file not read to the model and not changed (1 run each, same setup,
  the fake server calling `read_file {Path}` or `edit_file {Path, Target, Replacement}`).
  The field is in the binary as
  `user_deny_instruction,json=userDenyInstruction` on `PermissionInteraction`, beside
  `editedTarget` (not probed).
- **A plain API no (`allow: false`) does not end the turn; a key or a cancel does.** Same
  setup. `allow: false` on a command: `working` 3–6 ms later, and the model got the
  denial at once and answered it; a line sent 0.3 s or 2 s after (typed + Enter or
  `SendUserCascadeMessage`) waited until that answer and went as the next request, with
  one `done` at the end (4 runs, the fake holding its answer 5 s). `4`: `idle` 21–26 ms
  later, no `done`, no model request; Esc: `idle` 71–80 ms later. A line typed + Enter or
  sent by the API 0.3 s or 2 s after either reached the model 19–28 ms after the Enter or
  send (10 runs), after a `functionResponse` of `Encountered error in tool execution:
  permission check failed for command "touch x.txt": user denied permission to run
  command:\ntouch x.txt\nDo not attempt to circumvent this denial…` (`4`, 5 of 6 runs; 1
  got `Tool execution was canceled` though the screen said "User declined the tool call")
  or `Tool execution was canceled` (Esc, 5 of 5), then `<USER_REQUEST>\nuse pnpm
  instead\n</USER_REQUEST>`. `CancelCascadeInvocation` on the open ask did what Esc does
  (`idle` 20–24 ms, step CANCELED, 3 runs).
- **1.5.24 names its asks differently, and Tab on a command ask is a yes.** Same setup.
  The 7501 msg of a command ask is `Approve Bash: <cmd>` and of a file to create inside
  the workspace `Approve Edit: Write: <path>` (tool `write_file`); the command box's
  footer reads "↑/↓ Navigate · tab Amend · ctrl+g edit/expand command". Tab turns row 1
  into "Yes, and tell Antigravity CLI what to do next" with a box under it; words and
  Enter ran the command and then sent the words as the next message (1 run). Letters
  typed into the open command ask (`use pnpm`) did nothing: the box stayed, no request in
  8 s, nothing ran (1 run). The create box offers only `1. Yes, allow creation` and `2.
  No, deny creation`: `4` did nothing, and `use pnpm instead` then Enter created the file
  (Enter takes the highlighted "Yes"; 1 run); Esc declined it (1 run).
- **On 1.5.24 a file to create and a file to edit send the same 7501 msg, and their no
  keys differ; only the hook's tool tells them apart.** agy 1.5.24 (build
  `1.5.24-5270640559783936`, the binary above), Docker `--network none`
  (`koloft-probe-muse-agy`, a plain user, tmux 160×50), a fresh `--gemini_dir` per run
  with onboarding and trust seeded and a `PreToolUse` hook logging its `toolCall.name`
  and a time stamp, a fake Gemini server making one tool call, `AGY_CLI_OSC7501=on`,
  the key sent 1.5 s after `blocked`, 2026-12-04; 24 runs, 9 of them with the hook. In
  those 9 the files were read afterwards (none created, none changed), and
  `settings.json` never gained `allowNonWorkspaceAccess`.

  | ask | 7501 msg | hook `toolCall.name` | the box | what declines | does nothing |
  |---|---|---|---|---|---|
  | create a file inside the workspace | `Approve Edit: Write: <path>` | `write_file` | 1 Yes / 2 No, deny creation | `2`, Esc | — |
  | create a file outside it | `Approve Edit: Write: <path>` | `write_file` | 1 Yes / 2 Yes, and always allow non-workspace access / 3 No, deny creation | `3`, Esc | — |
  | edit a file, inside or outside | `Approve Edit: Write: <path>` | `edit_file` | 1 Yes, accept / 2 No, reject | `2` | Esc ("Esc disabled during file edits"), `4` |
  | read a file outside it | `Approve ReadFile: Read: <path>` | `read_file` | 1 Yes / 2 Yes, and always allow… / 3 No, deny access | `3`, Esc | `4` |
  | run a command | `Approve Bash: <cmd>` | `run_command` | as on 1.5.5 | `4` | — |

  The hook ran 6–22 ms before the `blocked` frame each time. The waiting step's
  `requestedInteraction.permission.resource.action` was `write_file` for the edit too, so
  `GetCascadeTrajectory` does not tell them apart either. A digit's no left the step
  `CANCELED` or `ERROR`, Esc `CANCELED`; each gave `idle` 21–76 ms after the key.
- **A plan reject with words goes as one message.** `SendUserCascadeMessage` of
  `[Rejected] implementation_plan.md\nuse pnpm instead` reached the model as
  `<USER_REQUEST>\n[Rejected] implementation_plan.md\nuse pnpm instead\n</USER_REQUEST>`
  (1 run, 1.5.24). The plan-review state itself was not reached in this run.
- **An unsent draft does not hold a box back, and `y` answers nothing.** 2026-12-24, agy 1.5.10
  and 1.6.4 linux-arm64 in Docker with no network, a stand-in Gemini server answering after
  5.5 s, `altScreenMode: "always"`, a python pty with `pyte` (8 of the 1.6.4 runs in tmux).
  `my draft` was typed 3.8 s before the box and the key sent 2 s after it, 2 to 9 runs per case
  and version: on a command box `1` ran it, `4` declined and Esc interrupted; on a question `2`
  answered. No key landed in the draft, which was in the input box again afterwards and was not
  sent. A letter typed at the open box was dropped. `y` on a command box did nothing, with or
  without a draft (14 runs), and `1` then still answered. macOS was not run.
- **On 1.6.5 the keys above still hold** for a command, an edit and a create. Esc at a
  command box with a `/` or `@` menu or `!` mode behind it ends the turn. With
  `"editorMode": "vim"` the amend box takes typed words. 2026-12-29, Linux arm64, Docker, 1
  run each.

## §15 Typing into it

- A bracketed paste lands in the input box unsent; Enter sends it. Plain text then CR
  sends too.
- A bracketed paste loses its trailing line feeds as it lands in the box, before any
  send: `src/change-1.ts\n```diff\n…\n```\n\n` pasted, `keep the old name` typed 0.3 s
  later and CR 0.3 s after that sent `…```keep the old name`, and the box showed the
  typed text on the ``` line. Line feeds typed as plain keys right after the paste, in
  the paste's own write or 0.3 s later, stay: the same paste without its `\n\n`, then
  `\n\n`, then the text and CR sent `…```\n\nkeep the old name`, also inside tmux 3.3a
  with Koloft's `TMUX_CONF`. At the send agy drops the whole prompt's leading
  whitespace and its trailing line feeds, so line feeds with nothing typed after them
  are lost either way. `\r\n` or a lone `\r` inside a paste becomes `\n` and sends
  nothing early; a 60-line paste shows as `[Pasted text #1 +60 lines]` and is sent
  whole; a paste with no Enter after it sent nothing in 3 s. (agy 1.5.3, build
  `1.5.3-6604829099950080`, Linux arm64 from the manifest, Docker `--network none`,
  API-key route against a fake Gemini server, a python pty answering the TUI's queries,
  2026-11-08; 1 run each.)
- A bracketed paste keeps the line feeds it starts with, and lands right after whatever
  the box holds. `NOTE typed first.` typed, then one write of a paste: with no line
  feed first the box showed `NOTE typed first.PASTED one`; with `\n\n` as the paste's
  first characters it showed the note, an empty line, then the pasted lines; `\n\n`
  typed as plain keys in the same write just before the paste's start mark showed the
  same. Into an empty box both forms showed two empty lines above the pasted text.
  1.3.6 drops a paste's trailing line feeds as 1.5.3 does: a paste starting and ending
  with `\n\n`, then ` TYPED-AFTER` typed, showed the typed text on the last pasted
  line, while `\n\n` typed after the paste's end mark kept it two lines lower.
  What the box showed, not what a send carried. (agy 1.3.6, Linux arm64, Docker
  `--network none`, inside tmux 3.3a, each write sent with `tmux send-keys -H` and the
  box read with `capture-pane`, 2026-11-11; 1 run each. Not run on 1.5.3.)
- **`@<path> ` written in one go stays plain text: agy reads it as words, not as a
  mentioned file.** `@docs/plan.md ` in one write, then `summarize this file` and a CR,
  each its own write: the input box showed the line with no popup, one CR sent it, and
  the turn held `<USER_REQUEST>\n@docs/plan.md summarize this file\n</USER_REQUEST>` with
  nothing more. The file's text was in no request (a codeword in it never reached the
  fake server). agy has its own mention: a lone `@` opens a list ("conversation:",
  then files and folders of the workspace, "enter Select · tab Complete"), typing
  filters it, and a space closes it, keeping what was typed. Only a row taken with Enter
  becomes a mention: `@docs/pl`, Enter, then the words and a CR sent `@[docs/plan.md]
  summarize this file`, with `The user has mentioned some items in the form @[ITEM]. …
  @[docs/plan.md] is a [File]:\n/home/u/proj/docs/plan.md` added to
  `<ADDITIONAL_METADATA>` — the full path, still not the file's text. Typing
  `@[docs/plan.md] ` by hand sent it as plain text with no such lines. Tab on `@docs/pl`
  only completed the box to `@docs/plan.md`, with no space after it, and that too went
  as plain text. `@docs/plan.md` and CR in one write sent `@docs/plan.md` alone at once,
  as plain text, so an Enter meant to take the list's row sends the half-written
  message when the list is not up. `@nosuch/file.md ` showed no list. 2026-12-06, agy
  1.5.25 (build `1.5.25-4542227695927296`, Linux arm64 from the manifest, sha512
  checked), Docker `--network none`, tmux 3.3a, keys sent with `send-keys`, the API-key
  route against a fake Gemini server logging every request body; 1 run each. macOS: not
  probed.
- During a turn, paste plus Enter queues it ("▸ queued msg", footer "press ↑ to edit
  queued messages", up to 1.6.6 "Press up to …"); it runs right after the turn (`done`,
  then `working`).
- **In Vim mode with `Insert First` off or unset, Enter no longer sends some commands since
  1.6.7**: `/plan`, `/goal`, `/browser`, `/swarm`, `/btw` and `/schedule`, each with words
  behind it, get a new line and stay in the box in Insert mode. One Esc with Ctrl+E Ctrl+U
  does not empty that box, and a command typed next lands on the line below and is not run.
  1.6.6 sends them. Still sent on 1.6.7: `/compact`, `/learn` and `/grill-me` with words, a
  skill, `/model`, `/effort`, `/rename`, `/clear`, a pasted message, and a first message
  given with `-i`. The default editor and `Insert First` on: all sent. Once an empty line is
  behind the command, Enter does not send `/clear` or `/rename plum` either.
  - Two ways send all of these in the default editor and in Vim, on both versions: Esc,
    then Enter 0.3 s later, or alt+m (`ESC m`) in place of the Enter; `/plan` also inside
    tmux with Koloft's `TMUX_CONF`. Words that are no command, typed as plain keys with
    `Insert First` off, are sent by none: Normal mode takes the letters as commands.
  - The gap between Esc and Enter counts: at 20 ms or less agy reads alt+Enter and adds a
    line, at 50 ms either happens, from 100 ms on the text is sent (default editor and Vim,
    macOS 1 run, Linux 2 runs a case).
  - A refused command (`/stauts`) stays in the box in Vim, also with `Insert First` on: Esc
    then Ctrl+E Ctrl+U does not empty it, and the next command is sent glued to it. Esc, then
    `i` with Ctrl+E Ctrl+U in one write, empties it in Vim and in the default editor (macOS 1
    run, Linux 2 runs a case).
  - While a turn runs, Enter and alt+m queue the text. Esc then Enter stops the turn in the
    default editor, then sends; with the completion menu open the Esc closes only the menu.
    In Vim Insert mode the Esc only leaves that mode; in Normal mode it stops the turn.
  2026-12-31, 1.6.6 and 1.6.7, `altScreenMode: always`, the API-key route against a fake
  server: macOS arm64, 1-2 runs a case; Linux arm64, direct and in tmux, 1 run a case.
- A bare line feed (`\n`, Ctrl+J) is a new line in the input box, not an Enter:
  `first line`, LF, `second line` (one write each, 0.3 s apart) showed as two lines
  in the box and the fake Gemini server got no call in the next 2 s; a CR then sent
  them as one prompt, `<USER_REQUEST>\nfirst line\nsecond line\n</USER_REQUEST>`.
- Esc during a turn stops it: with the model's answer held back, the footer read "esc to
  cancel"; one Esc turned the turn into "⎿ Interrupted · What should Antigravity CLI do
  instead?" and an empty prompt, and the answer that came 25 s later drew nothing.
  Both measured 2026-10-31, agy 1.4.12, Linux arm64, Docker `--network none`, tmux 3.3a,
  the API-key route against a fake Gemini server. macOS: not probed.
- **Ctrl+A, Ctrl+E and Ctrl+U edit the line the caret is on, on macOS as on Linux, but do
  nothing in Vim Normal mode.** In `hello world` Ctrl+A went before `h`, Ctrl+E after the
  last letter, Ctrl+U deleted what was left of the caret and at the line's end emptied the
  line. In a two-line box (`one two`, LF, `three four`) each did the same to the line the
  caret was on, first or second, and left the other alone. Ctrl+U at the start of the
  second line deleted the line break.
  - The same in the default editor and in Vim Insert mode, `Insert First` on or off.
  - In Vim Normal mode none of the three moved the caret or changed the text, and neither
    did Home (`ESC[H`) nor End (`ESC[F`); `0` and `$` moved the caret, and after an `i` the
    Ctrl keys worked again.
  2027-01-01, agy 1.6.4 (the GitHub release's arm64 builds, sha256 checked): a throwaway
  macOS 27.2 tart VM, 2 runs a case, and Linux in Docker `--network none`, 3 runs a case,
  each in a node-pty read by `@xterm/headless`, no tmux, the API-key route against a fake
  Gemini server, `altScreenMode: always`, the default editor also inline; the caret
  checked by typing an `X` after the key. (Home, End, `0`, `$` and `i`: 1 run on
  macOS, 2 on Linux.)
  1.3.6 in tmux 3.3a (Linux, default editor, 2026-11-09) did the same on one line and on
  the second of two.
- **A paste right after the first `idle` is taken, and Enter 0.3 s later sends it, unless it
  ends in something Enter acts on.** 2027-01-01, agy 1.6.4 linux-arm64, Docker
  `--network none`, tmux 3.3a, API-key route against a fake Gemini server, one run per case:
  one bracketed paste with `tmux load-buffer` and `paste-buffer -p -r`, as soon as the OSC
  7501 status first said `idle`. Several lines with an indented tab, 260 lines of Chinese and
  English, `/probe one two`, `!touch …` and a lone `?` each went as one message. A last `\`, a
  last `@wor` with a folder `world` there (Enter picked `@world/`) and `/hel` (Enter made it
  `/help`) stayed in the box. With one trailing space, which the transcript does not hold, the first two were sent as written and
  the third answered `Unknown command: /hel`; `/help` still opened the help. A U+202E or a
  U+200B held nothing back. In a folder not yet trusted the first `idle` came after the
  question was answered. Another user reading every `/proc/<pid>/cmdline` in a loop never met
  the message (30,856 rounds over 6 sessions).

## §16 The local Connect API

- agy runs a local server speaking Connect over HTTP/1.1: `POST
  http://localhost:<port>/exa.language_server_pb.LanguageServerService/<Method>`,
  `content-type: application/json`, header `x-codeium-csrf-token: <token>`, JSON body.
  Streams use `application/connect+json`, each message after a 5-byte length header.
  No token → `401 … missing CSRF token`, a wrong one → `… invalid CSRF token`.
- Launching with the hidden `--csrf_token=<value>` makes that value work. agy also
  makes its own random token, which it hands only to model commands
  (`ANTIGRAVITY_LS_ADDRESS`, `ANTIGRAVITY_CSRF_TOKEN`, §25); neither is in agy's own,
  a hook's or a title script's environment, or in any file.
- **The token without the command line: `ANTIGRAVITY_SERVER_CSRF_TOKEN`.** An agy TUI
  started with no `--csrf_token` and `ANTIGRAVITY_SERVER_CSRF_TOKEN=<value>` exported
  takes that value: `GetStatus` with it → 200, with none → `missing CSRF token`, with
  another → `invalid CSRF token`, the same as the flag. The value is then in no process's
  command line. A second user on the machine (`nobody`) gets `Permission denied` on
  `/proc/<agy pid>/environ` (mode `0400`, owned by agy's user), and finds the value in
  neither `ps -A -ww -o args=` nor `ps e -A -ww -o args=` (0 lines each), where the
  flag's value is in the first. Other ways measured: `ANTIGRAVITY_CSRF_TOKEN` at launch is
  not taken (1.5.23; the API answers `invalid CSRF token` to it); one line on a piped
  stdin, with no flag and no variable, is not taken either (1.5.10; agy's TUI reads its
  terminal there anyway). The variable was run on both versions, the second-user check
  on 1.5.23.
  The binary also names `resolveStdinSecrets` and `readHostTokensFromReader`; what turns
  them on was not probed. No flag or variable naming a token file was found in its
  strings; not probed further. Not probed: agy 1.4.0 to 1.5.9 (no older build could be
  fetched: the manifest gives only the newest, `agy update` takes no version, the bucket
  refuses an anonymous listing). A model command inherits it: a `run_command` of `env | grep -c
  ANTIGRAVITY_SERVER_CSRF_TOKEN=` printed 1, beside agy's own `ANTIGRAVITY_CSRF_TOKEN`
  and `ANTIGRAVITY_LS_ADDRESS`, which every model command gets anyway (§25; 1.5.23,
  `--dangerously-skip-permissions`, a fake Gemini server answering with that command).
  Hooks get agy's whole environment (§12), so the variable too (inferred, not checked).
  With the network on, no `--bg-updater` came up within 18 s of start either. Started under a python
  `pty.spawn` parent (as the status relay starts it) with the variable exported, the
  variable was in the environment of that parent and of agy alone, agy the parent's
  child and the one with listening sockets, at 2, 8 and 20 s after start (1.5.23, no
  `--bg-updater` seen with the network off). 2026-12-03, agy
  1.5.23 and 1.5.10, Linux arm64, Docker, tmux 3.3a, the API-key route with a made-up
  key and the model address pointed at a closed port, onboarding and trust seeded, an
  idle TUI. Koloft dependent: a remote tab whose agy the start's `ensure.sh` measured at
  1.5.10 or newer, and a tab on this Mac whose agy Koloft found at 1.5.10 or newer, hand
  agy the variable in place of the flag; the send and rename script on a machine reads it
  back from the topmost process holding it under the tab's tmux pane, the status relay
  left out, from `/proc/<pid>/environ`, or from `ps eww -o args= -p <pid>` where that
  cannot be read.
- **macOS takes the variable too, and only its own user (and root) can read it back.**
  agy 1.5.24 (build `1.5.24-5270640559783936`, darwin arm64 from the manifest, sha512
  checked), a throwaway macOS 27.2 tart VM with no screen, an idle TUI under `expect`
  answering the terminal queries, the API-key route with the model address on a closed
  port, onboarding and trust seeded, no `--csrf_token`, `ANTIGRAVITY_SERVER_CSRF_TOKEN`
  exported, a fresh token each run, 2026-12-04, 3 runs, all alike. The pid from `pgrep -f`
  on its `--gemini_dir`, its two ports from `lsof -nP -a -p <pid> -iTCP -sTCP:LISTEN`:
  `GetStatus` with the token → `200 {}` on the plain one, with none → `missing CSRF
  token`, with another → `invalid CSRF token`; the other port answers "Client sent an
  HTTP request to an HTTPS server". Where the token showed (lines holding it):

  | Read by | `ps -A -ww -o args=` | `ps eww -p <pid>` | `ps e -A -ww -o args=` |
  |---|---|---|---|
  | agy's own user | 0 | 1 (`ps -E -ww -p <pid>` too) | 1 |
  | `nobody` | 0 | 0 (prints the command line alone, no error) | 0 |
  | a second login user made with `sysadminctl -addUser` | 0 | 0 | 0 |
  | root (`sudo`) | — | 1 (`launchctl procinfo <pid>` too) | — |

  No file under the account folder held it. With `--csrf_token=<value>` in its place, the
  value was in `ps -A -ww -o args=` for agy's own user, `nobody` and the second user alike
  (2 lines: agy and the `expect` that started it). Not probed on macOS: whether a model
  command or a hook gets the variable.
- **A client that went away can come back to a running agy on macOS.** agy 1.6.1 in a pty
  whose owner outlived the client, a fake Gemini server, a macOS 27.2 tart VM, 2026-12-21:
  the port (`lsof`) and token (`ps eww`) were found again and unchanged, in each of four states
  (turn done, turn working, waiting for approval, waiting for an answer); the approval and the
  answer given after coming back took effect, and the next message was answered.
- **A Koloft remote tab on macOS, in tmux, with the token in the environment** (agy 1.5.24
  as above, tmux 3.8 built from source, the same VM, the tab package Koloft's own code
  wrote run as `tmux -L koloft new-session -d -s <name> 'sh <tab>.sh run'`, a fake Gemini
  server answering text, `agy.version` written as the start's `ensure.sh` writes it,
  python3 without `pty` so no status relay, 2026-12-04, 3 runs, all alike). The pane runs
  `sh <tab>.sh run`, agy its child with no `--csrf_token`; `ps -A -ww -o args=` held the
  token for no user, and `ps e -A -ww -o args=` once for agy's own user and never for
  `nobody` or the second user. Koloft's send and rename script, run over that user's
  shell, found agy under the pane, read the token from `ps eww` and exited 0 each time: the
  sent text reached the model, the new title was in the conversation's annotations. With
  no `agy.version` the same start put `--csrf_token=<value>` on agy's command line, which
  `nobody` and the second user both saw.
- The port is random. Started with `ANTIGRAVITY_SERVER_CSRF_TOKEN`, agy 1.6.6 and 1.6.7
  listen on one localhost port, plain HTTP (macOS and Linux arm64, 2026-12-31, 2 runs each);
  older ones listened on two, that and an HTTPS one ("Client sent an HTTP request to an
  HTTPS server"), told apart only by
  trying. Find them from the pid: `/proc/<pid>/fd` against `/proc/net/tcp` on Linux,
  `lsof -nP -a -p <pid> -iTCP -sTCP:LISTEN` on macOS, where both were listening within
  0.15 s of start. The same calls work on macOS (`GetStatus`,
  `SendUserCascadeMessage`).
- An idle TUI with no prompt sent (no conversation made) serves the API and renamed a
  stored conversation it did not hold: one process, about 263 MB resident, 13 threads, ~1.2% CPU.
  `-p` with `--csrf_token` serves it during its turn but leaves a conversation behind.
- `SendUserCascadeMessage {"cascadeId","items":[{"text":"…"}],"cascadeConfig":{…}}` →
  `200 {}`: the TUI shows the message and runs a full turn (7501 `working`, `done`;
  transcript `USER_INPUT`/`USER_EXPLICIT`). Sent during a turn it queues. Without
  `cascadeConfig` the turn failed: "failed to construct executor: plan model not
  specified" (7501 `error`); on 1.6.6 and 1.6.7 it runs, in a conversation that already had
  a turn (macOS, 2026-12-31, 2 runs each). With only
  `{"plannerConfig":{"planModel":"MODEL_PLACEHOLDER_M36"}}`
  (the value is in `GetCascadeTrajectory`, first user step,
  `userInput.userConfig.plannerConfig.planModel`), `write_to_file` ran **with no ask**
  in default mode while `run_command` still asked; with the conversation's full
  `cascadeConfig` copied from that step, both asked.
- `GetCascadeTrajectory {"cascadeId"}` (~130 KB) returns every step; one waiting for
  the user has status `CORTEX_STEP_STATUS_WAITING` and `requestedInteraction`:
  - command: `{"permission":{"resource":{"action":"command","target":"<cmd>"},"persistSuggestionType":…,"suggestedPersistPattern":…,"triggerSource":{"type":"TYPE_DEFAULT_GRANT","detail":"command(*)"},"shellName":"bash"}}`;
  - file create / edit: `{"permission":{"resource":{"action":"write_file","target":"<path>"},"actionDescription":…,"triggerSource":{"type":"TYPE_DEFAULT_GRANT","detail":"write_file(/)"}}}`;
  - question (step `CORTEX_STEP_TYPE_ASK_QUESTION`):
    `{"askQuestion":{"questions":[{"question":"…","options":[{"id":"1","text":"Apple"},…]}]}}`.
  Steps also carry `metadata.modelUsage` (model, input, output, thinking, response,
  cache-read tokens) and the context estimate
  (`generatorMetadata[].chatModel.chatStartMetadata.contextWindowMetadata`).
- `HandleCascadeUserInteraction {"cascadeId","interaction":{"trajectoryId","stepIndex",…}}`:

  | `interaction` | Result |
  |---|---|
  | `"permission":{"allow":true}` | the ask closes, the command runs or the file is written, the turn goes on |
  | `"permission":{"allow":false}` on a command | not run |
  | `"permission":{"allow":false}` on a file | step ERROR, file untouched, the model goes on to `done` (key `2` ends the turn instead) |
  | `"runCommand":{"confirm":true,…}` | the ask closes but the command does **not** run |
  | `"askQuestion":{"responses":[{"question":"…","selectedOptionIds":["2"]}]}` | the model gets `A1: Banana` |
  | `"askQuestion":{"responses":[{"question":"…","writeInResponse":"A ripe mango, please"}]}` | the model gets `A1: A ripe mango, please` (1.4.7, 2026-10-29; the field is `write_in_response` on `AskQuestionEntry` in the binary's strings) |
  | two `responses`, one `selectedOptionIds`, one `writeInResponse`, for a call of two questions | the model gets `A1: A ripe mango\nA2: Large` (same day) |
  | `"askQuestion":{"cancelled":true}` | the question closes, of one question or two: the step goes `CORTEX_STEP_STATUS_ERROR`, the screen reads "❌ AskQuestion cancelled by user" and "Answered from another device.", and the model at once gets the function response `{"error": "Encountered error in tool execution: user cancelled ask_question"}` and the turn goes on (1.5.23, 2026-12-03, the setup of AGY§14's Esc bullet) |
  | a step not waiting | `500 "input not registered for step <n>"`; since 1.6.7 400 `failed_precondition`, the same words (a second answer to one step, 2026-12-31, macOS and Linux, 6 runs each) |

  The TUI shows "Answered from another device." With several steps waiting (since 1.6.2,
  §10) each is answered by its own `stepIndex`, in any order.
- `UpdateConversationAnnotations {"cascadeId","annotations":{"title":"…"},"mergeAnnotations":true}`
  renames: the summaries `title`, the pbtxt and `/resume` change at once (on 1.5.24 the
  summaries `title` about 5 s later, see "Renaming over ssh" below), also when
  sent to an idle agy for a conversation another process or nobody holds. A running
  agy in another process keeps the old `conversation_title` for its own scripts.
  `-p "/rename x"` is refused (exit 2, "print mode has no conversation manager").
  - **A rename that lands while agy saves its own title is kept since 1.6.6; 1.6.5 answers
    `200 {}` and loses it**, a typed `/rename` too. Shown only by holding agy at its read of
    the old title (the pbtxt swapped for a named pipe): 1.6.5 lost all, 1.6.6 none (macOS
    arm64 6 runs, Linux arm64 5, each way of renaming). At its natural speed neither lost one
    in 230 API renames sent 10 ms before to 40 ms after the title answer, nor in 5 sent while
    it was held back 4 s (macOS). 2026-12-30, the API-key route against a fake server.
- `StreamAgentStateUpdates {"conversationId"}` (stream, measured 2026-11-18, agy 1.5.11
  macOS against a fake Gemini server with live `run_command` and `schedule` tasks and
  with a waiting permission prompt):
  each message wraps `{"update": {…}}`: a full snapshot, then an update per step with
  `status`/`executorLoopStatus` (`CASCADE_RUN_STATUS_IDLE`, `RUNNING`, `CANCELING` —
  while a permission prompt waits on the user, `status` and `executorLoopStatus` stay
  `CASCADE_RUN_STATUS_RUNNING` and `executableStatus` is `CASCADE_RUN_STATUS_IDLE`),
  `mainTrajectoryUpdate.stepsUpdate` (new steps whole, waiting asks included),
  `backgroundTasksUpdate` (`{indices, backgroundTasks: [{taskSnapshot, step, taskDetails}],
  totalLength}` — carries both `run_command` and `schedule` tasks, with `isDaemon: true`
  when `IsDaemon: true` and omitted when `false`; when the last background task ends,
  agy sends `"backgroundTasksUpdate": {}` with `totalLength` and `backgroundTasks`
  omitted), `turnsUpdate`, `activeHook`;
  protojson omits `fullyIdle` when `false` and sends `"fullyIdle": true` when `true`.
  A reply given while a background command runs sends `IDLE` with `fullyIdle` omitted;
  when the command ends and agy carries on by itself, `IDLE` with `"backgroundTasksUpdate":
  {}`, then `RUNNING`, with no 7501 frame at either (§10).
  Between a turn and the next one (agy 1.5.10, Linux arm64, Docker with no network, a
  python pty answering the terminal's queries, `AGY_CLI_OSC7501=on`, fake Gemini
  server, 2026-11-20, 1 run of each):
  - a line typed and sent during a 10 s turn waits as "queued msg"; when the turn
    ends the stream sends `IDLE` with `fullyIdle: true` (twice), then 7501 `done`, then
    about 200 ms later the stream's `RUNNING` and 7501 `working` for the queued line.
    The pty and the stream are two channels, so a reader can get that `IDLE` after
    the next `working`;
  - a `SendUserCascadeMessage` sent 2 s into a 10 s turn is taken into the same run:
    the stream stays `RUNNING` until both are answered, with one 7501 `done` (the
    second reply's text) and no `done`/`working` between them.
  `ListBackgroundTasks {"cascadeId"}` returns `{tasks: [{conversationId, task}]}` with
  the same `taskSnapshot` fields for both `run_command` and `schedule`, or `{}` when
  none are running.
- `CancelCascadeInvocation {cascadeId}` stops the turn: screen "⎿ Interrupted · What
  should Antigravity CLI do instead?", 7501 `done` "Task complete" then `idle`, only
  the `USER_INPUT` line in the transcript.
- `WaitForConversationFullyIdle {conversationId}` (`cascadeId` gives 400) returns when
  the turn ends.
- `ForkConversation` (§18). `GetConversationMetadata` gives workspaces, `createdAt`,
  `rootConversationId`, `numSteps`. `GetArtifactSnapshots` (§19).
- `GetAllCascadeTrajectories` lists only conversations the answering process has
  loaded (4 of 8 rows), not the stored list.
- `GetSlashCommands` (needs the full `cascadeConfig`) lists only the commands the
  model sees: goal, compact, schedule, browser, plan, grill-me, learn,
  agy-customizations, antigravity-guide. No method returns a slash command's screen
  output. On the API-key route `RetrieveUserQuotaSummary` → `{"response":{}}`,
  `GetUserStatus` → `{"userStatus":{}}`, `GetModelStatuses` → `{}`;
  `GetAvailableModels` and `GetCascadeModelConfigData` list models without prices;
  `GetCommandModelConfigs` and `GetUserSettings` → 501; `SendAllQueuedMessages` →
  500 `deprecated`.
- The method list (347 names) is the same in 1.3.6 and 1.4.0.
- **From another process on the same machine** (1.4.10, Linux arm64, Docker with no
  network, tmux 3.3a, fake Gemini server, 2026-10-29; the second process was a
  `docker exec`, standing in for a non-tty `ssh host cmd`): agy started in tmux with
  `--csrf_token` serves the API to any process there. The agy pid is in the tree under
  `tmux list-panes -F '#{pane_pid}'`, its token in its own `ps -A -ww -o args=`, its
  ports from `/proc/<pid>/fd` against `/proc/net/tcp` (the image has no `lsof`); the
  whole lookup took about 1 ms. `GetCascadeTrajectory` then `SendUserCascadeMessage`
  with the last `userConfig`: on an idle agy the turn ran at once; sent 2 s into a
  12 s turn it got `200 {}` at once, the screen showed no "queued msg" line, and it ran
  as its own turn right after (its model call came as the first one's 12 s answer
  ended). Text typed into the
  input box and not yet sent ("owner half typed") stayed there, untouched and unsent,
  through both turns.
- **A message sent during a turn is stored as its own turn's words, unchanged.** agy
  1.5.10 (Linux arm64, Docker, `--network none`, tmux, fake Gemini server whose answer
  took 12 s, API-key route, 2026-12-01): a first prompt typed in, then, while it ran,
  `SendUserCascadeMessage` with the last `userConfig` and a text of three lines (the
  butler's opening, a line with two leading spaces, `«中文»` and `it's`, a blank line,
  a last line) → `200 {}`. `transcript.jsonl` then held `USER_INPUT` (first prompt),
  `PLANNER_RESPONSE`, and a second `USER_INPUT` whose `<USER_REQUEST>` body, trimmed,
  equalled the sent text byte for byte; the second model call came after the first
  answer. Koloft dependent: the butler's owed reply from an Antigravity tab is paid only
  by a turn whose words hold the text it sent.
- **A message sent through the API during a turn stays unread after an Esc, until the next
  prompt.** 2026-12-25, agy 1.6.4 (build `1.6.4-4620199824064512`, from the manifest, sha512
  checked) and 1.5.10, Linux arm64, Docker `--network none`, tmux, a fake Gemini server, 1 run
  per case and version. Two `SendUserCascadeMessage` 0.4 s apart while the first model call was
  held back, or while a `run_command` approval was open, then one Esc: "Interrupted", no model
  call in the next 8 s and neither message on the screen. The next prompt typed made one model
  call with both messages before it, and the screen then drew all three.
- **An empty `SendUserCascadeMessage` with `continueExecution: true` runs what an Esc left
  unread; with nothing unread it runs a turn again.** 2026-12-25, agy 1.6.4 and 1.5.10 as above
  and 1.4.0 (build `1.4.0-5281842794987520`, its sha512 not checked, as the manifest names only
  the newest), Linux arm64, Docker `--network none`, tmux, a fake Gemini server logging every
  request; 1 run per case and version. Body: `{"cascadeId", "items": [], "cascadeConfig",
  "continueExecution": true}`, the config as for any send (above).
  - Two messages sent mid-turn, one Esc while the model was awaited, while a `run_command`
    approval was open (three versions), or while a command ran (1.6.4, 1.4.0), then the call
    about 0.1 s later: one model call with both messages in order and no added user line, both
    drawn on the screen, 7501 `working`, `done`. An Esc in that turn, with a third message sent
    meanwhile, and the call again: one model call with the third.
  - With nothing unread after an Esc, the call made agy ask the model again for the turn just
    stopped (`items: []` without the flag did too, 1.6.4). After a turn that ended by itself it
    ran one more, with the user text `Continue`. Mid-turn, or before the Esc had taken effect,
    it did nothing: `200` on 1.6.4, `500 "cannot queue empty user input step"` on 1.4.0.
  - So a call that comes late, after the owner's next prompt took the unread message along, does
    nothing while that turn runs, but runs one turn too many once it has ended or was stopped
    with Esc (1.6.4, 1.4.0).
  - What tells them apart: `GetCascadeTrajectory` answers `status` `CASCADE_RUN_STATUS_IDLE` and
    its last `trajectory.executorMetadatas[].terminationReason` is
    `EXECUTOR_TERMINATION_REASON_USER_CANCELED` (Esc, a no by key `4`, and
    `CancelCascadeInvocation`; `…_NO_TOOL_CALL` after a turn that ended by itself). Each unread
    message has a file named by its id in `brain/<id>/.system_generated/messages/undelivered/`,
    gone once read, and `messages/<message id>.json` with `recipient` (the conversation) and
    `sender`: `user` for one sent this way, the `senderId` for one sent with `SendAgentMessage`.
  - `idle` on 7501 can come before agy has settled. `GetCascadeTrajectory` asked the moment the
    frame was read still said `CASCADE_RUN_STATUS_CANCELING`, with the `terminationReason`
    already there, in 6 of 60 on 1.6.4 and 2 of 54 on 1.4.0 (eight containers at once), and
    `IDLE` at most 55 ms after the frame. Asked first 0.1 s after the frame, and again while
    `CANCELING`, 144 of 144 Escs with a message waiting ran it once and 72 of 72 without one ran
    nothing (both versions, model awaited and approval open).
  - 1.4.0 sometimes sends `done` ("Task complete") and then `idle` after an Esc, where 1.6.4
    sent `idle` alone; the `terminationReason` is the same.
  - A no by key `2` or Esc on a file to create, or by `2` on an edit, is `USER_CANCELED` too
    (1.6.4, 1.4.0, `toolPermission: "strict"`).
  - An Esc on a running command that ignores `TERM`, `INT` and `HUP`: `IDLE` 0.09 s later
    (1.6.4, 1.4.0). An Esc in a turn that has itself written an artifact: `USER_CANCELED`, but
    7501 says `blocked` "Approve plan" and the title script `reviewing`, no `idle`; with an
    artifact of an earlier turn both say `idle` (both versions).
  - Two calls 0.5 s apart ran the message once.
  - A no through `HandleCascadeUserInteraction` (`allow: false`, with or without
    `userDenyInstruction`, or a question `cancelled`) stops no turn: the same turn reads the
    waiting messages. Neither does an Esc on a lone question.
  - A line the owner typed and sent with Enter mid-turn waits in the TUI, not in that folder: the
    Esc puts it back in the input box, unsent, and the call runs only the API's messages. A
    draft stays in the box.
  - With one message waiting, the second Ctrl+C stops the turn the call started, so quitting
    takes one more Ctrl+C. `/exit` and Ctrl+D ran nothing. An agy ended before the message was
    read still has it unread after `--conversation=<id>`, with no `terminationReason`, and runs
    it with the next prompt.
  - A line the owner sent with alt+m behind a message from the API, then an Esc: agy puts the
    line back in the box but drops the first unread message, the API's, from its queue and from
    `undelivered/`, not the line. This happens without the call; the call then runs the line,
    a copy of which stays in the box (1.6.4, 1.4.0).
  - `SignalExecutableIdle` and `WarmUpAgentProcess` answered `200` and ran nothing;
    `continueAfterInjection` is refused as no longer supported (1.6.4).
  - Not probed: agy on macOS.
- **What the owner half typed: typing a message takes it along, the API never does.**
  agy 1.5.25 (build `1.5.25-4542227695927296`, Linux arm64 from the manifest, sha512
  checked), Docker `--network none`, tmux 3.3a, the API-key route against a fake Gemini
  server logging every request body, 2026-12-07; 1 run each, the API cases (idle and mid-turn)
  run again on 1.5.10 alike. `OWNER HALF` typed into the box with no Enter, agy idle:
  - Koloft's way of typing (a bracketed paste of `\n\n[Discord] HELLO-A`, a lone CR 300 ms
    later) sent one prompt, `OWNER HALF\n\n[Discord] HELLO-A`, and emptied the box.
  - `SendUserCascadeMessage` with `[Discord] HELLO-B` ran a turn on `[Discord] HELLO-B`
    alone; `OWNER HALF` was in no request and stayed in the box, unsent. The same sent 2 s
    into a 10 s turn, and `OWNER HALF` typed during that turn, also left it there.
  - Two messages sent 0.5 s apart through the API while the first prompt's turn ran were
    two `USER_INPUT` steps, answered by one model call after the first answer (contents
    `user, model, user, user`), with one 7501 `done`. The same two typed Koloft's way 1.3 s
    apart showed as two "▸" queued lines but went as one `USER_INPUT`, `MSG-1\nMSG-2`.
  Koloft dependent: a message handed to an Antigravity tab (a Discord message, Koloft's
  notice to the butler) goes through the API once the tab has a conversation, and is typed
  only before that or when the API does not take it.
- **After `/clear`, the old conversation still takes a send, out of sight.** Same build and
  setup, title and status-line scripts logging their stdin, 2026-12-07, 1 run each. After
  the first turn, `/clear` and Enter: both scripts ran at about +20 ms and +320 ms with the
  old `conversation_id`, then at about +330 ms with the new one (never `""`); the new
  conversation's `.db` was there at once, and `GetCascadeTrajectory` on it gave 0 steps and
  no `userConfig`. `SendUserCascadeMessage` to the old id with its `userConfig` → `200 {}`:
  the model got the old history plus the text, the old transcript gained the turn, and the
  screen, 7501 and the scripts showed nothing. Sent instead to the new id (with the old
  `userConfig`), it ran on screen as the new conversation's first turn, `working` then
  `done`. Koloft dependent: a tab moves to the new id at the first script run that names it,
  and until then a message Koloft sends through the API lands in the old conversation; the
  new one has no `userConfig`, so its first message is typed.
- **Renaming over ssh works the same way.** The same lookup, then
  `UpdateConversationAnnotations` with the title, sent from the Mac through one
  `ssh host node …` call after the first turn ended, on the agy Google's installer put on
  the Docker lab's Linux machine (agy 1.5.18, 2026-11-25, fake Gemini server, API-key
  route, tmux 3.3a, 2 runs): the conversation's `annotations/*.pbtxt` held the new title at once and
  `conversation_summaries.db` within 30 s (until then only its `-wal` had it); the title
  the model gave was in neither by then. Koloft's listing of that machine then read the new
  title, and kept it after Koloft's tab closed and after Koloft started again.
  On agy 1.5.24 (2026-12-04, the same lab and route, 4 runs, both stores read with
  `node:sqlite` `readOnly` before and after the tab closed) the summaries `title` lags:
  the pbtxt held the new title at once, but a read of the db (its `-wal` included) half a
  second before the tab closed still gave the model's title with `step_count` 0; the new
  title landed about 5 s after the rename, with agy still running, or when the tab's close
  ended agy, whichever came first. Koloft dependent: once the rename lands, Koloft reads the
  machine's title again each second, for up to 30 s, until it is the new one, then lists
  the machine again;
  a listing done only at the rename or at the close kept the model's title on the closed row.

## §17 Compaction

- `/compact` runs as a turn: a `USER_INPUT` step `/compact` at the start, one model
  call, then a step `{"source":"SYSTEM","type":"CHECKPOINT","content":"# Resuming from a
  compaction\n…"}` at the end. Screen: "Compacting conversation… (1s · esc to
  cancel)", then "N steps summarized · context 100 → ~17.0k (10 summary) · took 6s".
  7501 `working`, then `done` "Task complete"; `agent_state` stays `working`. Hooks:
  `PreInvocation`, then `Stop` with `TERMINAL_CUSTOM_HOOK`; no `SessionStart`. The same
  on 1.6.6. `/compact <words>` goes on to one more model call after the `CHECKPOINT`: a
  `PLANNER_RESPONSE` follows, `Stop` says `NO_TOOL_CALL`, and `done` holds the reply (1.6.5
  and 1.6.6; 2026-12-30, macOS arm64 3 runs each, Linux arm64 1).
- Automatic compaction starts from agy's own token estimate (status line
  `total_input_tokens`) passing `checkpointConfig.maxTokenLimit` (256000); a large
  `promptTokenCount` from the model did nothing. The screen shows only "Working...";
  7501, hooks and `Stop` (`NO_TOOL_CALL`) look like a normal turn; the transcript gets
  `USER_INPUT`, `CHECKPOINT`, `PLANNER_RESPONSE`.
  On 1.5.24 (2026-12-04, Linux arm64, Docker, a fake Gemini server answering
  `run_command` after `run_command` in one turn) no compaction came: requests grew to
  1.77 MB over 160 calls (each output 14,000 `a`), to 1.70 MB over 150 calls (10 KB of
  random base64 each), and to 1.42 MB with the server reporting `promptTokenCount` as a
  third of the request's bytes; 1 run each. What starts it there: not probed.
- The only live sign of either: in `StreamAgentStateUpdates`, `activeHook
  {HOOK_TYPE_PRE_INVOCATION, hookName:"context_summary"}` stays on for the whole
  compaction (seconds); on a normal turn it lasts under 1 ms. `GetCascadeTrajectory`
  has no compaction field.
- `AGY_CLI_AUTO_COMPACT_OVERRIDE` with `zzz`, `1000`, `1k`, `1%`, `5000`, `50%`
  changed nothing. `settings.json` `contextWindow` `"200k"` or `200000` is kept but
  changes neither limit.
- **A compaction drops the words a `SessionStart` hook injected (§12), and nothing brings
  them back on its own.** 2026-11-21, agy 1.5.14 Linux arm64 (manifest build, sha512
  checked) in Docker, `--network none`, the TUI in tmux, a stand-in Gemini server that
  saved each request, answered the summary call with a fixed summary and other calls
  with a numbered reply. The hook printed `sessionStartOutput(text)` with a codeword in
  it. The first request after `/compact` held exactly two user contents, a
  `<CONTEXT_SUMMARY>` (the user's requests, among them each bare `/compact` up to 1.6.5
  and none since 1.6.6, the summary, the transcript paths) and the
  new `<USER_REQUEST>`; the codeword was in no content and not in `systemInstruction`,
  in this and every later request, with or without a `--conversation` resume first (2
  runs each). The compaction request itself held the injected text and asks the model
  to keep "standing rules … from user instructions"; only the transcript file keeps the
  step. No `SessionStart` fires on the resume or the compaction, so a newer text the
  relaunch had never arrived either.
- **A `systemMessage` step a `PreInvocation` hook prints is kept like a `SessionStart`
  one.** Same build and set-up. Printed once after a compaction, it is stored once (a
  `{"source":"SYSTEM_SDK","type":"SYSTEM_MESSAGE"}` step whose content says "injected by
  a PreInvocation hook:") and sent once in every later request (`contents[2]`, after the
  summary), also after a `run_command` and after a `--conversation` resume. Printed on
  every call, the copies pile up, one more each call. One `injectSteps` array holding a
  `systemMessage` and an `ephemeralMessage` makes both arrive in the same request.
  - The hook rendered from `AGY_HOOK_SCRIPT` and installed as Koloft installs it, with
    texts of 24,000 characters (about 28.9 KB) holding newlines, tabs, quotes,
    backticks, `$HOME`, `$(whoami)`, `\`, `%s`, `!!`, `{{x}}`, Chinese and an emoji, 2
    runs each: before a compaction the text was in each request once (the `SessionStart`
    copy); after it, every request held the text once, as one exact string — the first
    launch's without a resume, the relaunch's when the compaction came after a
    `--conversation` resume, still the same one after a second resume. A second
    `/compact` dropped the older copy and the hook put it back once. A `/fork` after a
    compaction carried the copy: the fork's own `transcript_full.jsonl` starts at the
    fork and holds no `CHECKPOINT`, and no `SessionStart` fires for it.
  - **Automatic compaction leaves one model call without them.** Reached when one turn's
    `run_command` outputs (each cut by agy to about 14 KB) brought a request to about
    1.03 MB, at the 69th call; one run held 16 automatic compactions. Each wrote the same
    `CHECKPOINT` step, but inside a model call, after Koloft's `PreInvocation` for that
    call had run: the summary request went out, the `CHECKPOINT` was written, and that
    call's own request followed with only the `<CONTEXT_SUMMARY>` — no start text and no
    `ephemeralMessage` (16 of 16). No hook fired in between. The next call's
    `PreInvocation` saw the step and put the text back once; none of the 1,056 later
    requests held it twice. A 1.26 MB injected text or a 1 MB pasted prompt did not get
    there (the first arrived cut, the second was never sent).
  - The Mac build was not run.
- **Told by a `PreInvocation` `systemMessage` that its instructions changed, the model
  follows the new ones though the old `SessionStart` text is still in the conversation.**
  2026-12-22, agy 1.6.2 on macOS, a real Google sign-in and the account's default model,
  two turns under the owner's rules A, then the message with the whole of rules B, then
  three turns. Told nothing, 0 of 2 followed B. With the final words it
  followed B on all three turns, 14 of 14 runs.

## §18 Fork

- `/fork` in the TUI prints "Forked conversation. To go back, use: /resume <old
  id>": a new id in the same process, the lock and `conversation_id` follow at once
  (§9), no hook fires. The new summaries row has an empty title, no
  `parent_conversation_id`, the full step count, and no pbtxt; its `transcript.jsonl`
  holds only the steps written after the fork.
- `ForkConversation {"sourceCascadeId","forkAtStepIndex"}` → `{newCascadeId,
  forkedAtStepIndex, newProjectId}`; the title is copied, no parent id, the TUI stays
  where it was. Forking at a user-message step (0) is refused.
- **What tells a `/fork` copy from a `/clear` one when the tab moves to it.** 2026-11-15,
  agy 1.5.7 (Linux arm64, from the manifest) in Docker with no network, the TUI in a
  python pty, a fake Gemini server; two turns, then `/fork`, one more turn, then
  `/clear`, the files read every 50 ms. The new id's presence lock (§9) was taken 98 ms
  after Enter on `/fork` and 86 ms after Enter on `/clear`, and at that moment:

  | | `/fork` | `/clear` |
  |---|---|---|
  | `conversations/<new>.db` `steps` | the copied 4 | 0 |
  | `conversations/<new>.db` `parent_references` | 1 row, a protobuf whose field 6 is the old conversation id | none |
  | last `history.jsonl` line | `{"display":"/fork","conversationId":"<old id>","type":"slash_command"}` | the same with `/clear` |
  | summaries row (§8) | none yet; later an empty title, the copied `step_count` (4), `parent_conversation_id` `''` | none yet; later `step_count` 0, times "never" |
  | `transcript.jsonl`, pbtxt | none | none |

  The old conversation kept its row, `.db` and transcript unchanged. After one more turn
  the copy's transcript held only that turn's two steps and its `.db` 6. So the copy's
  own `.db` names its parent from the first moment; the summaries row never does.

## §19 Artifacts and plan approval

- `write_to_file` with `ArtifactMetadata` makes `brain/<id>/<name>.md` and
  `<name>.md.metadata.json` (`{summary, updatedAt, userFacing[, requestFeedback]}`).
  The footer shows "1 artifact · /artifact to review" and `agent_state` becomes
  `reviewing`. `GetArtifactSnapshots {cascadeId}` returns each one's name, URI,
  metadata and content.
- With `RequestFeedback: true` (`implementation_plan.md`) the turn ends normally but
  the last 7501 frame is `blocked:kind=permission` "Approve plan" (no `done`). It is
  not a waiting step: no `requestedInteraction`, and no API method reviews it.
  `/artifact` shows "Action required (1 left)" with keys `y` approve, `n` reject,
  shift+a approve all, `p` preview, Esc; `y` sends a new user turn "[Approved]
  implementation_plan.md", `n` "[Rejected] …". Any new message, also one sent with
  `SendUserCascadeMessage`, clears the review state.
- When the "Approve plan" frame arrives, the plan is already on disk: `brain/<id>/`
  holds `<name>.md` with the whole plan and `<name>.md.metadata.json` with
  `requestFeedback: true`, so the plan's name is the sidecar's name less
  `.metadata.json` (2026-11-06, 1.3.6 Linux arm64 in Docker, fake Gemini server; the
  directory listed at the frame). 1.3.6's `write_to_file` refuses `ArtifactType` in
  `ArtifactMetadata` and needs `UserFacing` and `toolAction`.
- `/plan` goes to the model as text. Plan mode is a separate switch (`--mode plan`,
  Agent Mode in `/config`).

## §20 Headless: `-p`

- Exit codes: 0 success or a tool denied by the
  permission rules; 1 start-up failures (sign-in, bad model or effort, bad
  `--json-schema`, bad stream input, no API key); 2 usage errors, `-p` with `-i`, a
  CLI-only command in stream input; 3 a model or agent error or a
  `--print-timeout` expiry, with an `AGY_ERROR:` line (§22). A negative `--print-timeout`
  exits 2 since 1.6.6; 1.6.5 ignored it (2026-12-30, Linux arm64, 2 runs each).
- `--output-format json`: `{conversation_id, status:"SUCCESS"|"ERROR", response,
  duration_seconds, num_turns, usage{input_tokens, output_tokens, thinking_tokens,
  cache_read_tokens, total_tokens}}`, plus `error`, `finished_reason`
  (`error` or `print_timeout`, on failures), `denied_actions[{action, display_name}]`,
  `json_schema`, `structured_output`, `command` when they apply. A run refused before the
  conversation loads (`--conversation <id>` with `-p /logout`, `/rename`, `/clear` or
  `/usage`) carries that `conversation_id` since 1.6.6 and `""` on 1.6.5.
- `--output-format stream-json`: `{"event":"init","conversation_id","init":{cwd,
  agent?, tools[], permission_mode, json_schema?}}`; `{"event":"step_update","step_update":{conversation_id,
  step_index, state:"ACTIVE"|"DONE"|"ERROR", step_type
  (user_input|agent_response|tool|finish|error_message), text_delta?, tool_name?,
  tool_info{name, parameters, error?}?, duration_seconds?, usage?}}`; a last
  `{"event":"result","result":{…as json…}}`; a slash command sends
  `{"event":"command_result","command":{name, data}}` first. `init.tools` names
  `read_file`, `write_file` and `edit_file` since 1.6.6; 1.6.5 named `view_file`,
  `write_to_file` and `replace_file_content` there, though the model got the new names. On
  both it leaves out `swarm` and `update_steps`, which the model does get.
- Stdin: piped stdin without `-p` is the prompt. `--input-format stream-json` (with
  `--output-format stream-json`, no `-p`) reads lines
  `{"event":"user","message":{"role":"user","content":"…"}}`, one `result` per turn,
  all in one conversation; other events are skipped with a warning.
- `--conversation <id>` and `-c` continue that conversation, with the agent it was made
  with: an `--agent` beside it is ignored. 1.6.7 says so on stderr and names the saved one in
  `init.agent`; 1.6.6 was silent, named the ignored one, and exited 1 for an unknown one
  (macOS and Linux arm64, 2026-12-31, 2 runs each).
- A tool the rules deny (`view_file` outside the workspace) is listed in
  `denied_actions` with a stderr hint ("Add an allow-rule under permissions.allow …
  or --dangerously-skip-permissions"), exit 0.
- `--print-timeout 2s` on a slow turn (1.6.5 and 1.6.3, Linux arm64, 2026-12-29): exit 3,
  `status:"ERROR"`, `finished_reason:"print_timeout"`, the text so far in `response`, and
  an `AGY_ERROR:` line with `DEADLINE_EXCEEDED`. `duration_seconds` was 2.05 with no reply
  but 0.013 when a first step had finished, so it is not the waiting time.
- `--json-schema` (inline or a file; root `"type":"object"`; needs json or
  stream-json output) is not sent as `responseSchema`: agy adds a `finish` tool with
  the schema's fields. A `finish` call fills `structured_output`; without one agy
  nudges the model up to 3 times, then returns `SUCCESS` with the texts joined and no
  `structured_output`.
- A trivial run takes about 100–200 ms against a fast fake with the updater off; the
  first launch in a fresh folder about 760 ms.
- **SIGTERM during a `-p` turn.** agy 1.5.10 (Linux arm64, Docker with no network, a
  temp HOME, the API-key route against a fake server that never answers), 2026-11-25,
  3 runs: `/proc/<pid>/status` shows SIGTERM caught; a SIGTERM while the model request
  hangs ends it in 26–48 ms with `error: interrupted` on stderr, exit 1. Each run was
  one process (no `--bg-updater` beside it), and a `--gemini_dir` removed 1 s after the
  exit was not made again. The same exit and words in 23–37 ms on 1.6.6 and 1.6.7, macOS
  and Linux arm64 (2026-12-31, 3 runs each; the folder was not looked at again).

## §21 Models and effort

- API-key route: `agy models` prints 11 `id\tlabel` rows with no network call:
  `gemini-3.8-flash-{high,medium,low}`, `gemini-3.7-flash-…`, `gemini-3.6-flash-…`,
  `gemini-3.1-pro-{high,low}`. The default is `gemini-3.1-pro-low`, requested as
  `gemini-3.1-pro-preview`, shown "Gemini 3.1 Pro (Low)". `agy models
  --output-format json` exits 1.
- `--model` takes an id with effort (`gemini-3.8-flash-high` → URL
  `gemini-3.8-flash`) or a base name (`gemini-3.1-pro`); an unknown name exits 1 and
  lists the models.
- `--effort low|medium|high|xhigh|max`, but each model allows fewer (3.1 Pro: low and
  high; `xhigh` exits 1). It becomes `thinkingBudget`: low 1024 (Pro) / 1000 (Flash),
  high −1.
- 1.4.7 (2026-10-26, Linux arm64 in Docker, `--network none`, fake Gemini server, one
  `agy -p` per model and effort, exit code and request read): `agy models` adds
  `gemini-4-argon-{high,medium,low}` (14 rows, the rest as above). Every model refuses
  `xhigh` and `max` before any request, exit 1, `error: invalid model selection
  (--model "<m>" --effort "<e>"): <base> has no "<e>" effort (available: …)`.
  `gemini-3.1-pro` (also the default, `--model` left out) takes low and high, not
  medium; `gemini-4-argon`, `gemini-3.8-flash` and `gemini-3.6-flash` take low, medium
  and high. `gemini-3.7-flash` was not run; that it takes the three its `agy models`
  ids name, as every model run did, is inferred, not checked. Argon sends `thinkingLevel` (`LOW`/`MEDIUM`/`HIGH`, `MEDIUM` with no
  `--effort`) instead of `thinkingBudget`; Flash with no `--effort` is medium (4000).
  An id that names its effort (`gemini-3.1-pro-high`, `gemini-4-argon-low`) runs with
  no `--effort` or the same one, and exits 1 on any other: `--model <id> conflicts with
  --effort=<e>`.
- On the Google route the list comes from `fetchAvailableModels`; an empty answer
  gives `no model configuration is available for this account`.
- **`agy models` on a real Google account** (2026-11-12, agy on macOS, a copy of a
  signed-in token file in a throwaway `--gemini_dir`, `WSL_INTEROP` set): exit 0, the
  same `id\tlabel` rows, then a blank line and `Fetching available models...` on stdout.
  16 rows: `gemini-4-carbon-{medium,high,low}`, `gemini-4-argon-{medium,high,low}`,
  `gemini-3.8-flash-{high,medium,low}`, `claude-opus-5-5-{low,medium,high}`,
  `claude-sonnet-5-5-{low,medium,high}`, `gpt-oss-120b-medium`; no `gemini-3.1-pro`.
  The list is the account's: Carbon was not open to every account that day. Koloft
  reads it to turn a family name (`flash`, `neon`, `argon`, `carbon`) into the newest id the
  account has. `--model gemini-4-carbon --effort high -p "Reply with exactly: OK"` on
  that account exited 0 with `OK` (24 thinking tokens).
- **Gemini 4 Neon** (2026-11-19, agy 1.5.13 on macOS, the same copied-token route):
  `agy models` prints 27 rows: `gemini-4-neon-{high,xhigh,medium,low}` first, then
  Carbon, Argon (still listed), `gemini-4-hydrogen-{high,xhigh,medium,low}`, three
  `gemini-pro-orchestrator`, `-neon`, `-argon` rows with no effort in the id (so
  `agyListedModels` skips them), 3.8 Flash, the Claude rows and `gpt-oss-120b-medium`.
  `--model gemini-4-neon --effort xhigh -p "Reply with exactly: OK"` exited 0 with `OK`
  in 2.9 s (22 thinking tokens), and with no `--effort` in 5.8 s; `--effort max` exited 1 before any request: `gemini-4-neon
  has no "max" effort (available: low, medium, high, xhigh)`. Hydrogen's efforts are read
  off its ids only, not run. That an account without Neon lists Argon, as this one
  still did that day, is inferred, not checked: Carbon was not open to every account
  (above). Argon has since left the list (the 1.5.21 entry below).
- **How long `agy models` takes** (2026-11-20, agy 1.5.13 on macOS, the same copied-token
  route, four runs one after another): 1.3 to 1.5 s each, exit 0, the same 27 rows. So
  Koloft reads every account's list at once and waits at most 5 s before a launch, and an
  Assist job goes by the lists Koloft last read, waiting only for an account it has not
  read since it started.
- `/model`, Down, Esc leaves the model unchanged.

- **`-p` on a real Google account, by model and effort** (2026-11-11, agy 1.5.6 on
  macOS, the token file of one signed-in account copied into a throwaway `--gemini_dir`,
  `WSL_INTEROP` set, `--output-format json`). Every `-p` reads about 8.7K input tokens
  before the prompt. A short naming prompt, one at a time, three runs each (seconds): no
  `--model` 10.1 / 11.2 / 11.8 (178–243 thinking tokens), `gemini-3.8-flash` `low` 4.1 /
  4.5 / 5.8 (0), `gemini-4-argon` `low` 6.7 / 7.5 / 13.0 (0). On the owner's 86
  hand-labelled end-of-turn replies (judged by a job Assist no longer has, three runs each,
  four at a time, 60 s allowed): no `--model` 82 / 83 / 84 right, no reply that asks the
  owner read as news, mean 18.8 s, 25–29 of 65 calls over 15 s and 6–7 more over 60 s;
  `gemini-4-argon` `medium` 84 / 83 / 83 right, 2–3 asks read as news (two of them in
  every run), mean 10.3 s, 2–8 calls over 15 s; `gemini-3.8-flash` `medium` 81 / 80 / 81
  right, 1–2 asks read as news, mean 9.4 s, 5–7 over 15 s. So within Assist's 15 s the
  default model answered about half the time (the 1.5.21 entry below says what Assist
  runs on now).
- `-p --conversation <id> --model gemini-3.8-flash --effort low` continued a
  conversation a default-model `-p` had started in the same folder: `num_turns` 2, and
  the answer named the earlier turn's word (same day and build). Which model the second
  turn ran on is not in the JSON; it took 3.9 s against the first turn's 9.7 s.
- **A resume with no `--model` does not keep the conversation's model.** 2026-12-21, agy
  1.6.1 on macOS, a throwaway `--gemini_dir`, the API-key route on a fake Gemini server
  that logged each call's model, one run per case: a conversation started `-p --model
  gemini-3.8-flash` ran `gemini-3.8-flash`; `--conversation=<id>` with no `--model` ran
  `gemini-3.1-pro-preview`, what a fresh start with no `--model` ran, with `-p` and in the
  TUI alike. So a resumed tab never stays on an old version because its conversation did.
  Not run on a Google account.
- **It drops the effort too, and `/model` changes the account's default.** 2026-12-21, the
  same build and setup, `-p` and the TUI in a python pty, one run per case. Started `--model
  gemini-3.8-flash --effort high`, a bare resume ran the default model at low, and a resume
  with `--model gemini-3.8-flash` alone ran medium, that model's default. Started with only
  `--effort high`, a bare resume ran low. A pick in `/model` writes its label to that
  `--gemini_dir`'s `settings.json` (`"model": "Gemini 3.7 Flash (High)"`); from then on every
  start and resume with no `--model` ran it, and with the key deleted the same conversation
  resumed on the default again (this build; a 1.5.27 run on the Google route saw no effect,
  §23).
- **What the title script's `model` says as it changes** (same day and build): `id` and
  `display_name` are the label (`Gemini 3.7 Flash (High)`), and the input after a `/model`
  pick has the new one before any message is sent. The first inputs of a launch may have no
  `effort`; on a real Google account (a copied token file, three TUI starts, no message
  sent) a start with `"model": "Gemini 4 Neon (Low)"` in `settings.json` gave that label
  without `effort`, then `Gemini Neon (Low)` with `effort: "low"` for the same model once
  the account's list was in. So a change counts only between inputs that have `effort`,
  compared by family and effort.
- **Where the version is when the label has none.** 2026-12-21, agy 1.6.1 (the
  manifest's Linux arm64 build, sha512 checked) and 1.5.10, Docker `--network none`, the
  Google route against a stand-in Google server with a made-up token, whose
  `fetchAvailableModels` gave the id `gemini-4-neon-low` the `displayName` `Gemini Neon
  (Low)`; one `-p` run and one TUI run with a `/model gemini-3.8-flash-high` between two
  turns, on each version, all alike. `agy models` printed `gemini-4-neon-low\tGemini Neon
  (Low)`. The title script's `model` had `Gemini Neon (Low)` as `id` and `display_name`,
  and nothing in its input named the version. Each `PLANNER_RESPONSE` line of
  `transcript.jsonl` had the id of the model that call was sent to: `"model":
  "gemini-4-neon-low"` before the pick, `"gemini-3.8-flash-high"` after it, the earlier
  line unchanged. In `conversations/<id>.db`, `executor_metadata` had the same ids, and
  `gen_metadata` `[1, 19]` whatever `modelVersion` the server answered with (measured on
  1.6.1). On a real Google account the lines carry the versioned id too: 492 of 492 in 83
  transcripts of throwaway account folders (2026-11-21, 1.5.13) read
  `gemini-4-neon-medium`. 1.3.6 had no `model` there (§8); 1.4.0 to 1.5.9 were not
  probed. Not probed: a real account that shows `Gemini Neon` after a turn has run (its
  id is `gemini-4-neon`, as `--model gemini-4-neon` started it, so the line is expected to
  say so). Koloft dependent: a tab's cost prices each call by its line's `model`, and only
  a line without one by the label.
- **Turn judgement on Neon** (2026-11-19, agy 1.5.13, same bench and route, three runs
  each, four at a time): `gemini-4-argon` `medium` 83 / 82 / 82 right, 3 asks read as
  news, mean 8.2 s, 0–2 of 65 calls over 15 s, one-tap replies on 27–28 of 33 asks;
  `gemini-4-neon` `medium` 81 / 82 / 83, 1–3 asks read as news, mean 14.3 s, 25–27
  over 15 s (about 1,000 thinking tokens a call); `gemini-4-neon` `low` 81 / 80 / 82,
  2–3 asks read as news, mean 9.6 s, 2–4 over 15 s, one-tap replies on 22–24.
- **Argon and Flash gone from a signed-in account; Hydrogen runs Assist** (2026-12-01,
  agy 1.5.21 on macOS, which had updated itself that night; the same copied-token route
  and account). `agy models` prints 20 rows: `gemini-4-neon-{high,xhigh,medium,low}`,
  `gemini-4-carbon-{medium,high,low}`, `gemini-4-hydrogen-{high,xhigh,medium,low}`,
  `gemini-pro-orchestrator-neon`, `gemini-pro-orchestrator` ("Orchestrator (Carbon)"),
  `gemini-pro-orchestrator-argon`, `claude-opus-5-5-{low,medium,high}`,
  `claude-sonnet-5-5-{low,medium,high}`; no `gemini-4-argon`, no `gemini-3.8-flash`, no
  `gemini-3.1-pro`, no `gpt-oss-120b-medium`. `--model gemini-4-argon`,
  `gemini-3.8-flash` and `gemini-3.1-pro` each exit 1 before any request
  (`gpt-oss-120b` was not run): with `--effort`, `error: invalid model selection (--model "<m>" --effort
  "<e>"): --effort is not supported for model "<m>"` (2.6 s for Flash at `low`, 7.0 s for
  Argon at `medium`); without, the same `error: invalid model selection (--model "<m>"
  --effort "")` start, then `model <m> is not recognized as a known model or custom model
  in settings` and the list of labels (2.0–2.4 s). On the API-key route (a
  throwaway `--gemini_dir` holding `{"modelProvider":"gemini"}`, a made-up
  `GEMINI_API_KEY`, no network) the same 1.5.21 binary still lists 25 rows: Neon, Carbon,
  Hydrogen, Argon, 3.8 / 3.7 / 3.6 Flash and 3.1 Pro. So Argon, Flash and 3.1 Pro left
  the list the Google account is served, not the binary. Whether an older binary signed in to the same
  account still gets them: not probed (no older binary on that Mac). That Hydrogen is on
  every signed-in account, as Argon was taken to be, is inferred from its being on both
  routes, not checked on a second account.
  `-p "Reply with the single word OK."`: `gemini-4-hydrogen` `low` 4.5 s (0 thinking
  tokens), `gemini-4-neon` `low` 5.6 s, no `--model` 6.4 s. Koloft's 24 ⌘P route lines
  (`test/unit/sessionRoute.real.test.ts`, one at a time, Assist's 15 s): `gemini-3.8-flash`
  `low` as shipped, 12 of 24 with no answer (the refusal, then the run with no `--model`,
  outlast 15 s); `gemini-4-hydrogen` `low` 24 / 24, 151 s in all; `gemini-4-neon` `low`
  22 / 24, 218 s, two over 15 s; `gemini-4-carbon` `low` 22 / 24, 234 s, two over 15 s. The
  turn judgement bench above (three runs, four at a time): `gemini-4-hydrogen` `low`
  82 / 82 / 84 right, 1 / 1 / 0 asks read as news, mean 5.3 s, none over 15 s, one-tap
  replies on 23–24 of 35–36 asks; `gemini-4-hydrogen` `medium` 81 / 81 / 80, no ask read
  as news but 5–6 news read as asks, mean 8.1 s, 0–1 over 15 s. So every Assist job runs
  on `gemini-4-hydrogen` at `low`. A session or a saved pick that names a model no
  account has does not start on another one; Koloft says why. With none of Hydrogen
  `low`'s calls on either bench over 15 s on 1.5.21, an agy one-shot waits 15 s once,
  with no second run beside it, unlike Codex's (CODEX§15). Not run again on a later
  build.
- **The model names a signed-in account records, and their prices** (2026-12-09, read
  only from the `conversations/<id>.db` files one Mac's agy wrote from 2026-10-19 to
  2026-12-09, agy 1.5.27 installed that day). The per-call `modelVersion` (§8) is not
  always the configured id with its effort cut off: configured `gemini-4-argon-high` →
  calls `gemini-4-argon-d` (756 calls, 2026-10-25 to 11-06), `gemini-4-argon-low` and
  `-medium` → `gemini-4-argon` (125); `gemini-4-hydrogen-tiered-high` →
  `gemini-4-hydrogen-tiered-high` (7,804, 2026-11-18 to 11-19); `gemini-3.8-flash-tiered`
  → `gemini-3.8-flash-tiered` (947, 2026-11-04 to 11-05); `gemini-4-carbon-high` and
  `-medium` → `gemini-4-carbon` (2,108); `gemini-4-neon-high` → `gemini-4-neon` (1,253);
  `claude-opus-5-5-high` → `claude-opus-5-5-high` (108). So a price is looked up with
  `-tiered` and `-d` cut off as well as the effort. Google's Gemini API price page
  (aistudio.google.com/docs/pricing, read that day, Standard paid tier, USD per 1M
  tokens, input / cached input / output, no prompt-size tiers): Carbon 4 / 0.20 / 20,
  Neon 3 / 0.15 / 15, Hydrogen 1.50 / 0.075 / 7.50, Argon 4 / 0.20 / 20 (marked
  deprecated: from 2026-12-15 requests to it route to Carbon at Carbon rates). Its models
  page gives Carbon, Neon and Hydrogen a 1M-token context window, and Argon's own page
  1,048,576 tokens. 3.8 and 3.6 Flash
  read 0.75 / 0.075 / 3.75 through 2026-12-31 and 1.50 / 0.15 / 7.50 from 2027-01-01;
  3.7 Flash and the `gemini-pro-orchestrator` ids have no row there.
- **Gemini Helium has no version in its id, and what the listed models cost** (2026-12-21,
  agy 1.6.1 on macOS, the copied-token route of the 2026-11-12 entry, one `agy models`
  run and no model call: exit 0 in 2.4 s, `Fetching available models...` on stderr). 23
  rows: `gemini-4-neon-{high,xhigh,medium,low}`, `gemini-4-carbon-{medium,high,low}`,
  `gemini-helium-{high,xhigh,medium,low}`, `gemini-4-hydrogen-{high,xhigh,medium,low}`,
  `gemini-pro-orchestrator-neon` ("Orchestrator (Neon)"), `gemini-pro-orchestrator`
  ("Orchestrator (Carbon)"), `claude-opus-5-5-{low,medium,high}`,
  `claude-sonnet-5-5-{low,medium,high}`. Every Gemini label now has no version (`Gemini
  Neon (High)`, `Gemini Helium (High)`); Claude's keep theirs (`Claude Opus 5.5 (High)`).
  Google's price page (aistudio.google.com/docs/pricing, read that day, Standard paid
  tier, USD per 1M tokens, input / cached input / output): `gemini-helium` 1.50 / 0.075 /
  7.50, no prompt-size tiers and no end date; Carbon, Neon and Hydrogen as on 2026-12-09;
  Argon has no row any more, and neither do the `gemini-pro-orchestrator` ids. Helium's
  own page (aistudio.google.com/docs/models/gemini-helium) names one id, `gemini-helium`,
  and a context window of 1,048,576 tokens. A box at the top of the price page says that
  from 2027-01-12 cache writes on all Gemini 4 models cost 1.25 times the input price; no
  agy record Koloft reads holds a cache-write count (§8). Anthropic's price page
  (platform.claude.com/docs/en/about-claude/pricing, read the same day, input / cache read
  / output, no long-context price): Opus 5.5 4 / 0.20 / 20, Sonnet 5.5 2 / 0.10 / 10. agy
  records a Claude call under its id with the effort (`claude-opus-5-5-high`, the
  2026-12-09 entry), so that is priced with the effort cut off too. Inferred, not checked,
  as no Helium or Sonnet session was run: that a Helium call is recorded as
  `gemini-helium`, alone or with an ending the other Gemini models have had (an effort,
  `-tiered`, `-d`), and a Sonnet one as `claude-sonnet-5-5-<effort>`.
- **3.8 and 3.6 Flash cost twice as much from 2027-01-01, in no named time zone**
  (2026-12-22, the same price page read again, Standard paid tier, USD per 1M tokens, input
  / cached input / output). Both rows still read 0.75 / 0.075 / 3.75 "through December 31,
  2026" and 1.50 / 0.15 / 7.50 "starting January 1, 2027". The page does not say in which
  time zone the day starts.

## §22 Errors and retries

| Model server answer | Retries | 7501 | Screen |
|---|---|---|---|
| 500 | none | `error` ~0.12 s after `working` | `⚠ agent executor error: … Error 500 … Error ID: …`, then a survey `[1] Good [2] Fine [3] Bad [0] Skip` |
| Broken stream | none | `error` ~0.11 s after `working` | the parse error |
| 429 | 8 tries (gaps 4–27 s) | `working` throughout ("Loading..."), `error` at ~140 s | the 429 text |
| Stream cut off | 9 tries | `working`, `error` at ~152 s | "There was a network issue connecting to the server, please try again." |
| Refused for the location (since 1.6.6) | none | `error` at once | "This feature is not available in your location." |
| Blocked by the safety filters | 5 tries, no pause | `error` ~0.1 s after `working` | 1.6.7 "The response was blocked by content safety filters."; 1.6.6 the raw error |

- `Stop` hook: `terminationReason:"ERROR"`, `error:"generating and executing: …"`.
  The stream ends IDLE with `EXECUTOR_TERMINATION_REASON_ERROR`, after one
  `CORTEX_STEP_TYPE_ERROR_MESSAGE` step per try.
- Transcript: 500 and broken streams leave only a gap in step numbers; each retried
  try writes an `ERROR_MESSAGE` line, `error:"API error (attempt N): …"`.
- **A model that is busy (503) is retried like a 429, and each failed try is in the
  transcript at once.** 2026-12-28, agy 1.6.4, 1.5.10 and 1.4.0 Linux arm64, Docker
  `--network none`, the TUI in a python pty answering its terminal queries, `-i 'say hi'`,
  a stand-in server that failed the first tries and then answered; the API-key route, and
  the Google route (a made-up CA, the hosts pointed at the stand-in, a token file). The
  transcript was read every 0.1 s. One run per case.
  - The `ERROR_MESSAGE` line came within 0.1 s of the failed request, not after the turn;
    7501 stayed `working`, with no frame of its own for a try. The screen reads "Model
    unavailable (attempt 1/9), retrying in 2s" for a 503 and a 429 alike.
  - A 503 that never ended (Google route, 1.6.4) got 9 tries, 4.0, 6.6, 13.4, 23.8, 27.9,
    21.4, 26.0 and 26.9 s apart, then 7501 `error` at once; the ninth wrote no line.
  - What `error` holds after `API error (attempt N): `:

    | Answer | API-key route | Google route |
    |---|---|---|
    | 503 | `Error 503, Message: The model is overloaded. …, Status: UNAVAILABLE, Details: []` | 1.6.4 `transport error (Unavailable, HTTP 503): …: UNAVAILABLE (code 503): …`; 1.5.10 and 1.4.0 `UNAVAILABLE (code 503): …` |
    | 429 | `Error 429, Message: …, Status: RESOURCE_EXHAUSTED, Details: […]` | 1.6.4 `transport error (ResourceExhausted, HTTP 429): …: RESOURCE_EXHAUSTED (code 429): …` |
    | connection dropped before an answer | `doRequest: error sending request: Post "…": EOF` | 1.6.4 `request failed: Post "…": EOF` |

    1.6.4 adds `error_code` to the line (503, 429; 2 for the dropped connection); 1.5.10
    and 1.4.0 do not write it.
  - A 429 does not say whose limit it is: "Resource has been exhausted (e.g. check
    quota)" and "You exceeded your current quota" are retried alike.
  - A 503 or 429 whose `details` say `MODEL_CAPACITY_EXHAUSTED` is not retried: 7501
    `error` 0.02 s after the request, on 1.6.4 "Our servers are experiencing high traffic
    right now, please try again in a minute." So does a 500, and a stream cut in the middle
    of its first line.
  - Nothing is written when a try gets through: with an answer streamed over 12 s (1.6.4)
    the words were on screen from the first second, and the `PLANNER_RESPONSE` line came
    when the answer was complete. The local API does say it: `StreamAgentStateUpdates`
    (§16) sent the step `CORTEX_STEP_TYPE_PLANNER_RESPONSE`, `CORTEX_STEP_STATUS_GENERATING`
    with the first word, and nothing like it while the server had not answered yet (1.6.4
    with every answer held for 3 s; 1.6.4 and 1.4.0 with none held).
  - Not probed: what Google's own server sends when a model is busy, and macOS.

  Koloft dependent: `AgyBusyModel` in `src/agents/agy/main/agyBusyModel.ts` reads a 503
  line as the turn waiting on a model at capacity, and as the wait being over: the next
  other line, the turn's end, 40 s with no line and, on this Mac, a step that generates. A
  remote tab has no stream, so a long answer keeps the busy line up to those 40 s.
- **A thrown-away half reply stays in the transcript.** When an answer is cut part way and
  tried again, the half is a `PLANNER_RESPONSE` with `status:"ERROR"` and its text, then
  comes an `ERROR_MESSAGE` (1.5.14 to 1.6.5; 1.4.7 wrote the half as `DONE`). A reply stopped
  with Esc is also `ERROR`, with no `ERROR_MESSAGE` after it. Since 1.6.5 the `msg` of
  `done` leaves the half out: when the retry comes back blank it is the earlier reply or
  "Task complete", where 1.6.4 sent the half. An unrecovered error still sends `error`. A
  blank reply is asked again without a pause, and with no limit seen (587 requests in 260
  s). 2026-12-29, macOS and Linux arm64, the API-key route against a fake server.
- **A model refused for the location.** 2026-12-30, 1.6.6 against 1.6.5, Linux arm64,
  Docker `--network none`, the API-key route against a fake server, 3 runs unless said.
  - A 400 with Google's words ("User location is not supported for the API use."), before
    the answer or in the middle of it: one request on both. 1.6.5 shows the raw error, 1.6.6
    the sentence in the table; another 400 is shown raw on both.
  - A 503 or 429 (429: 1 run) whose `details` hold an `ErrorInfo` with `reason:
    LOCATION_NOT_ELIGIBLE`: 1.6.6 stops after one request, 1.6.5 retries. With only the
    words and no reason, both retry (1 run).
  - On 1.6.6 the `Stop` hook's `error` still holds the raw text while the `msg` of 7501
    `error` holds the sentence. The transcript gets no `ERROR_MESSAGE` line; an answer cut in
    the middle leaves its `PLANNER_RESPONSE` with `status:"ERROR"`. `-p` exits 3 with the
    sentence in `error`, the raw text in `short_error` and `retryable:false`.
  - Koloft dependent: a tab shows the hook's text before the `msg`, so it shows the raw one.
  - An ordinary 503 and 429 are still retried on 1.6.6, each failed try with its
    `ERROR_MESSAGE` line in the form above (the first two tries, 3 runs).
  - Not probed: what Google's own server sends, and macOS.
- **An answer the safety filters block.** 2026-12-31, 1.6.6 and 1.6.7, macOS arm64 (1 run)
  and Linux arm64 (2 runs), the API-key route against a fake server that sent `finishReason`
  `SAFETY`, `PROHIBITED_CONTENT` or `RECITATION`, or `promptFeedback.blockReason`.
  - Each blocked try is a `PLANNER_RESPONSE` with `status:"ERROR"` and any words it had, then
    an `ERROR_MESSAGE` with no attempt number that also goes to the model ("Please provide a
    response that complies with content policies, …"). The fifth ends the turn, with no
    `ERROR_MESSAGE`. When a later try is answered the turn ends as usual.
  - The `msg` of 7501 `error` holds the words of the table. The `Stop` hook's `error` is raw on
    both: "generating and executing: A response attempt was blocked by content safety filters",
    then "Output retries exhausted after 4 attempts" on a second line.
  - `-p` exits 3; on 1.6.7 `error` is the sentence, `short_error` the raw text.
  - Koloft dependent: a tab shows the hook's text before the `msg`, so it shows the raw one.
- `-p`: exit 3, `status:"ERROR"` with `error`, and on stderr `AGY_ERROR:
  {"short_error","status","error_code","code_kind","retryable","error_id"}`.

## §23 Slash commands and their output

- TUI slash commands (`/model`, `/usage`, `/help`, `/config`, …) are not in the
  transcript; they are logged in `history.jsonl` (§8). Their output exists only on
  screen: `/usage` "Models & Quota" (on the API-key route it kept spinning on "Loading quota
  summary..."; 1.6.6 and 1.6.7 answer "⎿ Not available with a Gemini API key; see …" at
  once); `/model` a picker with an effort slider; `/help` the version, the
  sign-in kind ("Gemini API key"), workspace, project config path, log path,
  conversation id. Esc closes `/usage` quietly and prints "⎿ Exited /<cmd> command"
  for `/model`, `/help`, `/config`; 7501 does not change. Rechecked 2026-12-01 on agy
  1.5.21 (the manifest's Linux arm64 build, sha512 checked, Docker with no network, tmux
  120×40, the API-key route against a stand-in Gemini server; `/help` typed, Esc, Enter
  in a conversation that had one turn): its card (version, sign-in kind, workspace,
  project config, log file, conversation id, "Quick Reference") was on screen, and its
  phrases "Quick Reference" and "understands your codebase" were in no file under
  `conversations/`, `brain/` or `log/` of the `--gemini_dir` folder (only in agy's own
  `builtin/skills/agy-customizations/SKILL.md`), while an MCP tool's reply from the same
  conversations was in `conversations/<id>.db` and the `brain/<id>/` transcripts.
- `-p` runs these without a model call or a conversation (output as text, or as
  `command.data` in json): `/help` (`commands[]`), `/config` (`config{…}`, 46 keys on 1.6.6
  and 1.6.7:
  agentMode, agentViewGrouping (new in 1.6.6), agentViewOnStart,
  allowNonWorkspaceAccess, altScreenMode,
  artifactReviewPolicy, bots, clearScrollbackOnResize, colorScheme, copyOnSelect,
  customModelsConfig, darkColorScheme, disableSlashCommands, editor, editorMode,
  enableTerminalSandbox, gcp, hideActiveItems, historySize, lightColorScheme, model,
  modelProvider, notifications, orchestrator, permissions, pickerGrouping,
  queuedMessages, runningLightSpeed, sandboxProxy, seasonalThemesOff,
  seasonalThemesOptIn, sharedServer, showFeedbackSurvey, showHeadlessSessions,
  showThinking, showTips, statusLine, terminalTitle, title, toolPermission,
  trustedWorkspaces, usageIndicators, useG1Credits, useTerminalCursor, verbosity,
  vimInsertFirst),
  `/model` (`{id, label, effort, is_default}`), `/effort` (`{adjustable, current,
  available[]}`), `/credits` (`{remaining_credits}`; exit 2 on the API-key route),
  `/hooks`, `/permissions`
  (`scope: project|shared|global`), `/skills`, and `/usage` = `/quota`. `-p /login`
  goes to the model as text; `-p /logout` and `-p /rename` exit 2.
- `/usage` on the Google route reads `retrieveUserQuotaSummary {"project":…}` and
  prints `{description, groups[{name, description, buckets[{id, name, description,
  remaining_fraction, reset_time}]}]}` (text: `group\tbucket\t42%\t<UTC reset>`), and
  `remaining_amount` in place of `remaining_fraction` when the server sent no
  `remainingFraction`. Measured against a server answer made up from the binary's field
  names (the real message also has `remainingAmount`, `window`, `disabled`). An empty
  answer and the API-key route: "when there is little or nothing to list" below.
- `/usage` on a real Google account on the Google AI Ultra plan (2026-10-18, agy 1.4.2,
  macOS, a fresh sign-in): two groups, "Gemini Models" and "Claude and GPT models", each with buckets
  `{id, name, window, remaining_fraction, reset_time}`: `gemini-weekly` /
  `3p-weekly` named "Weekly Limit Remaining", `window:"weekly"`, and `gemini-5h` /
  `3p-5h` named "Five Hour Limit Remaining", `window:"5h"`; `remaining_fraction` 1
  (what is left, not what is used), `reset_time` an ISO UTC time (7 days and 5 hours
  after the sign-in). No `description`, `remainingAmount` or `disabled` on a bucket.
- **Which group a model draws on, and which model a tab with no `--model` runs.** agy
  1.5.27 (the manifest's Linux arm64 build, sha512 checked), Docker `--network none`,
  tmux, the Google route against a stand-in Google server (a made-up CA in
  `SSL_CERT_FILE`, the hosts pointed at it, a token file, `WSL_INTEROP` set),
  2026-12-09, one run each:
  - The binary's own messages: a quota summary group has only a display name and its
    buckets; a bucket has `bucketId`, `displayName`, `window`, `remainingFraction`,
    `remainingAmount`, `disabled`, `resetTime`; the summary also has
    `modelAvailabilities` (model → `state` OPERATIONAL / HIGH_TRAFFIC / CONGESTED and
    `explanation`) and `bankedResets`. `fetchAvailableModels` gives each model its own
    `quotaInfo{remainingFraction, resetTime}` and
    `beyondModelInfo{modelId, quotaBucketTeam, quotaBucketName}`.
  - What agy prints of them: `-p /usage --output-format json` gives each bucket's `id`
    (the server's `bucketId`) beside the group `name`; `modelAvailabilities` is not
    printed. `agy models` prints only `id\tlabel`, with no model's `quotaInfo`. The
    status line and title scripts' input (§11) gains `email` and `quota`, every bucket
    keyed by its id (`{remaining_fraction, reset_time, reset_in_seconds}`), the same
    under a Gemini and a Claude `--model`. So up to 1.6.4 no output of agy ties a model
    to a bucket: which bucket a model draws on is the server's, per model.
  - With no `--model`, `-p /model` and the status line name the first id of the
    server's `agentModelSorts`, whatever `defaultAgentModelId` says (a Gemini or a
    Claude id put first each came out first); `agy models` lists in the same order. A
    `model` key in `settings.json` showed in `-p /config` but did not change `-p
    /model`. On the real account (§21) every `agy models` list began with a Gemini id.
  - **On a real account the names hold: Gemini on `gemini-…`, Claude on `3p-…`.** Since
    1.6.5 the scripts' input (§11) has `model.quota_bucket`, the key in `quota` of the
    tightest bucket the selected model draws on. 2026-12-30, agy 1.6.6 on macOS arm64, a
    copy of a signed-in account's token file in a folder of its own, `WSL_INTEROP` set, a
    title script keeping only `model` and the keys of `quota`, one short turn per model:

    | `--model` | `model.quota_bucket` | keys of `quota` |
    |---|---|---|
    | `gemini-4-hydrogen-low` | `gemini-5h` | `3p-5h`, `3p-weekly`, `gemini-5h`, `gemini-weekly` |
    | `claude-sonnet-5-5-low` | `3p-weekly` | the same four |

    It comes with `quota`, a moment after the first `idle` input that names the model and
    before any turn, and stayed the same through the turn. Not run: a `gpt-*` id.

    Koloft dependent: `quotaAModelDrawsOn` in `src/agents/agy/main/agyAccounts.ts` still
    goes by the name, as it picks the account before any session runs.
- **`-p /usage --output-format json` when there is little or nothing to list.** agy
  1.5.22 (the manifest's Linux arm64 build, sha512 checked) and 1.5.10, both the same
  unless said, Docker `--network none`, a scratch `HOME`, `--gemini_dir` and
  `WSL_INTEROP` set, stdin closed, 2026-12-02:
  - API-key route (`modelProvider: "gemini"`, a made-up `GEMINI_API_KEY`), no network
    call: 1.5.22 exits 2 with `"status":"ERROR"` and `/usage failed: not available
    with a Gemini API key; see https://aistudio.google.com/usage for the key's usage`;
    1.5.10 exited 0 with `command.data` `{"groups":[]}`. The same folder with no key:
    exit 1 and the `modelProvider is set …` line (§6).
  - Google route (a token file, the fake Google sign-in): agy calls `loadCodeAssist`,
    then `retrieveUserQuotaSummary {"project":…}`. A server answer `{}` prints
    `{"groups":[]}`, exit 0. A bucket with `"remainingFraction":0` prints
    `"remaining_fraction":0`. A bucket with no `remainingFraction` prints
    `"remaining_amount":0` and no `remaining_fraction`, exit 0.
  - A `GEMINI_API_KEY` in the environment with no `modelProvider` in `settings.json`
    and a token file stays on the Google route.
  - Whether real Google ever answers a signed-in account with no groups, or leaves out
    `remainingFraction` on a bucket that is used up: not probed (needs a real account
    with none, or one used up).
- **The input box on screen.** 1.4.12 Linux arm64 from the manifest (sha512 checked),
  Docker `--network none`, tmux 3.3a 120×40, the API-key route against a fake Gemini
  server, keys by `tmux send-keys`, screen by `capture-pane`, 2026-11-01. The box is a
  full-width `─` rule, one row starting `>`, and a second full-width rule; empty, that
  row is a bare `>` (no hint text). Typed but not sent, the row reads `> /usage`, and the
  completion menu draws *below* the lower rule, its first row again `> /usage  View model
  quota usage`, then `↑/↓ navigate · enter select · tab complete` (up to 1.6.6 with
  capitals: `Navigate`, `Select`, `Complete`) and `esc to cancel`.
  Earlier turns above the box are split by a shorter rule (60 `─`). One Esc closes only
  the menu and leaves `> /usage` in the box; Ctrl+E then Ctrl+U (`\x05\x15`, one write)
  empties it to a bare `>`, and on an empty box changes nothing. Enter, with or without
  the menu, runs it and leaves a bare `>` with the output under the box. So the last two
  rules hold the draft, and a command whose Enter did not land is still there. macOS:
  not probed.
- **What a command draws comes with the emptied box, or at most a moment later, also as
  the first thing a fresh agy gets** (agy 1.5.10 Linux arm64, Docker `--network none`,
  tmux 120×40, the API-key route with nothing behind it, 2026-12-26; a new agy per run,
  the command then Enter 0.05–0.3 s apart, the screen read as fast as `capture-pane`
  answers). With a whole CPU, `/model`, `/tasks`, `/new` and `/clear` were drawn 2–17 ms
  after the Enter (one run each). No row repeats the command: the box row goes from
  `> /model` to a bare `>`. `/new` and `/clear` leave the screen as it was before typing.
  - Held to 0.15 of a CPU, `/model`'s panel ("Switch Model") was drawn within 0.31 s in
    30 of 30 runs; in some, one frame about 0.1 s long had the bare `>` and no panel yet
    (its last row already read `esc to cancel`). `/usage` had such a frame once, 2 ms.
  - Held to 0.03–0.1 of a CPU, where agy itself took 2–17 s to start, the box filled
    letter by letter after the Enter, and the panel came up to 2.2 s after it (75 runs;
    1.2 s after the Enter 70 showed the panel, 3 still had `/model` in the box and 2 a
    bare `>` with no panel).
- **An unknown command is shown in the box row, and its text stays in the box** (agy
  1.5.10 Linux arm64, Docker `--network none`, tmux 120×40, the API-key route against a
  stand-in Gemini server, 2026-12-03; two runs). `/stauts` then Enter drew
  `> Unknown command: /stauts` between the two rules within 0.3 s, the same at 2 s; a
  second Enter changed nothing, and the model got no call. A typed `x` then showed
  `> /stautsx` with the completion menu's "No matches", so the command was still in
  the box. `/stauts foo` (one run) was not refused: the box emptied and it went to the
  model as a prompt (a `streamGenerateContent` call).
- **A command typed after words already in the box joins them, and Enter sends the whole
  line to the model** (agy 1.5.24 Linux arm64 from the manifest, sha512 checked, Docker
  `--network none`, tmux 120×40, the API-key route against a stand-in Gemini server,
  2026-12-03; keys as Koloft sends them, `/help` then Enter; one run each). With `hello`
  in the box the row read `> hello/help` and the Enter sent `hello/help` to the model as
  a prompt; `hello there ` sent `hello there /help`. With an empty box `/help` made no
  model call. Idle after a finished turn the box row is a bare `>`. A draft longer than
  the screen is wide wraps onto a second row between the same two rules, indented two
  spaces.
- **Esc while a turn runs and unsent words are in the box: in the default editor the turn
  stops and the words stay; in Vim the turn goes on.** 2027-01-01, agy 1.6.7 on macOS arm64,
  a python pty 120×40, `altScreenMode: always`, the API-key route against a stand-in model
  that answers after 6 s, `/plan one` and `/plan two`, each as text, Esc, Enter 0.3 s apart,
  2 runs a case. The default editor, Vim, and Vim with `Insert First` on were each run with
  the second command typed 2 s into the first one's turn, and right behind its Enter.
  - Default editor, both timings: the Esc gave `idle` 53-68 ms later and "⎿ Interrupted ·
    What should Antigravity CLI do instead?"; the box still read `> /plan two`, and the Enter
    sent it. So the first command got no answer, and the second ran.
  - Both kinds of Vim, both timings: no `idle`; the second command waited for the first one's
    turn, and both were answered. The Esc only leaves Insert mode (§15).
  - Without the Esc, in the default editor (2 runs), the second command was queued and both
    were answered.
  - `working` on 7501 came 14-36 ms after the Enter that started the turn. Over SSH Koloft
    reads it later: 0.4-0.7 s with the stand-in agy and ssh of the e2e tests (2026-12-31), and
    for a Claude Code tab that rests Koloft asks the machine only every 5 s.

  Koloft dependent: `aTurnMayBeAboutToStart` in `src/plugins/sessions/main/slashCommands.ts`.
- Desktop-app conversations in `<geminiDir>/antigravity/conversations` show only in
  the `/resume` picker's "Other" tab (also through a symlinked folder), titled by
  their first message; Enter asks "Import this conversation? (y/n)". A real desktop
  db was not tried (a copied CLI db failed to import).

## §24 One conversation in two processes

- The second process to open a conversation (two folders sharing the store, §4, or
  the user's own agy) shows "⚠ Conversation already open ⎿ When you opened this
  conversation it was already open in another CLI instance on this machine. Sending
  messages from both may cause conflicts. Use /fork to continue here separately." The
  first gets no sign: no screen change, no 7501, no hook, no stream message. Only the
  first holds the presence lock (§9).
- Both can run turns, but the transcript gets duplicate step numbers and the
  conversation db keeps only the last writer's steps: the other side's turns are lost
  (`step_count` went 5 → 4). `pragma integrity_check` stays ok and nothing is logged.
  While the second side runs a turn, the summaries row's `step_count` and
  `last_modified_time` change.
- **The same on 1.6.4.** 2026-12-24, linux-arm64 from the manifest (sha512 checked), Docker
  with no network, tmux 3.3a, a fake Gemini server, one run: the first agy took turns 1, 3
  and 5, a second one opened with `--conversation=<id>` took 2 and 4. The second showed the
  banner; the first showed nothing. After turn 3 the db held turns 1 and 3, after turn 4 it
  held 1, 3 and 4, after turn 5 it held 1, 3 and 5. Opened again after both had quit, the
  conversation drew and sent the model 1, 3 and 5: the second side's turns were gone from
  it, left only in `transcript.jsonl`. `flock -n` on the presence lock failed while the
  first ran, and passed once it had quit. Koloft asks that lock before a resume, on this Mac
  (`heldElsewhere`) and on another machine (`agyHeldCmd`), and refuses.

## §25 Shell commands the model runs

- `run_command` runs as a child of agy: `bash -c <cmd>` on Linux, `$SHELL -c` on
  macOS (`zsh -c` there).
- `PATH` is agy's own with `<geminiDir>/antigravity-cli/bin` put first, so a folder
  prepended at launch comes second (Linux and macOS). The launch environment is kept
  (`TMPDIR` and any added variable), plus `TERM=dumb`, `PAGER=cat`, `GIT_PAGER=cat`,
  `GIT_EDITOR=false`, `HGEDITOR`, `JJ_EDITOR`, `JJ_PAGER`, `ANTIGRAVITY_AGENT=1`,
  `ANTIGRAVITY_CONVERSATION_ID`, `ANTIGRAVITY_TRAJECTORY_ID`,
  `ANTIGRAVITY_PROJECT_ID`, `ANTIGRAVITY_SOURCE_METADATA` (JSON with
  `conversationId`, `stepIndex`, `toolCall`), `ANTIGRAVITY_LS_ADDRESS=localhost:<port>`,
  `ANTIGRAVITY_CSRF_TOKEN`, `ANTIGRAVITY_APP_DATA_DIR`, `ANTIGRAVITY_AGENTAPI_EXE`.
- **A program that detaches from a `run_command` keeps `ANTIGRAVITY_CONVERSATION_ID`
  after agy ends.** 2026-12-02, agy 1.5.10 Linux arm64, Docker with no network, a fake
  Gemini server answering one `run_command` that double-forks, calls `setsid` and execs a
  sleeping program, `-p --dangerously-skip-permissions --output-format json`: once agy had
  exited (no agy process left), the program was running with ppid 1, and its
  `/proc/<pid>/environ` and `ps eww` held `ANTIGRAVITY_CONVERSATION_ID=<the
  conversation_id the JSON printed>`, `ANTIGRAVITY_TRAJECTORY_ID`, `ANTIGRAVITY_AGENT=1` and
  the launch environment's `KOLOFT_TAB_ID`. macOS: not probed, as no macOS virtual machine
  was at hand and agy is not run on a working Mac. That it is the same there is inferred,
  not checked: agy itself adds the variable to the command's environment, and on macOS
  `ps eww` shows the environment of a program that is not Apple's own (PLATFORM§3).
- `!cmd` runs `/bin/bash -c` with the TUI's own environment: `PATH` unchanged, no
  `ANTIGRAVITY_*`.
  Since 1.6.5 it has no terminal: it leads a session of its own, stdin is `/dev/null`,
  stdout and stderr are pipes, and opening `/dev/tty` fails ("No such device or address";
  macOS "Device not configured"). On 1.6.4 `/dev/tty` opened. 2026-12-29, Linux arm64 in
  Docker and macOS arm64 (the file descriptors read on Linux only), 1 run each.
- Without `--sandbox`, commands could write `/tmp`, `$TMPDIR`, the workspace and the
  home folder, run scripts anywhere, and reach unix sockets and 127.0.0.1 (macOS; on
  Linux, writing outside the workspace and reaching 127.0.0.1 were checked).
- `--sandbox` on macOS (seatbelt, `/usr/bin/sandbox-exec` with a built-in `(deny
  default)` profile): writes to `/tmp` and `$TMPDIR` work, reading workspace files
  works; writing the workspace or the home folder, reading outside the workspace,
  running a script outside the workspace (exit 126), `/bin/ps`, unix sockets and
  127.0.0.1 TCP are all refused. The model is told it can ask again with
  `BypassSandbox`.
- `--sandbox` in Docker: every command failed (`fork/exec /usr/local/bin/agy:
  operation not permitted`, or with a privileged container `connecting to sandbox
  server: … connection reset by peer`). A Linux machine outside Docker: not probed.
- **Every `run_command` gets a pty of its own.** 2026-11-05, agy 1.5.1 Linux arm64
  (manifest build, sha512 checked), Docker with no network, a non-root user with a
  password and sudo 1.9.13p3, a fake Gemini server answering one `run_command`, Koloft's
  sudo wrapper first on `PATH`; the TUI under a python pty and inside tmux 160×50, each
  with no flag (the command approved with `1`) and with `--dangerously-skip-permissions`:
  in all four, `bash -c` led a new session whose stdin, stdout and stderr were `pts/1`
  (`ps` stat `Ss+`) while agy held `pts/0`, `(exec </dev/tty)` succeeded, and the real
  sudo printed `[sudo] password for u:` into that pty. The TUI showed only "Running
  command..."; the prompt reached the model's tool result and the task log
  `<gemini_dir>/antigravity-cli/brain/<id>/.system_generated/tasks/task-N.log`. About
  10 s in (with `WaitMsBeforeAsync` 30000) the command became a background task, and when
  it ended agy sent the model a `<SYSTEM_MESSAGE>` with its exit and output. So a `/dev/tty`
  that opens inside agy's command is never the owner's terminal. macOS arm64, 1.6.4 and
  1.6.5, 2026-12-29: also a pty of its own, and `/dev/tty` opens (1 run each).
- **`run_command` does not read the user's rc files: a program only `~/.zshrc` puts on
  PATH is not found.** 2026-11-15, agy 1.5.7 and 1.5.9 Linux arm64 (1.5.7 from the
  manifest; it updated itself to 1.5.9 in the container), Docker (Debian bookworm, zsh
  5.9), a user whose login shell is zsh and whose `~/.zshrc` puts `~/rc-only/bin` first,
  agy started directly in a python pty with `--dangerously-skip-permissions`,
  `SHELL=/bin/zsh` and the PATH a remote tab's script builds (PLATFORM§33), a fake Gemini
  server answering one `run_command` `command -v rconly-tool`: not found on both, the
  command's PATH agy's own with only `<geminiDir>/antigravity-cli/bin` in front. With the
  user's `zsh -lic` PATH appended to agy's own, 1.5.9 found it.
- **On a machine Koloft reaches over ssh, a `run_command` runs Koloft's machine
  `playwright-cli` and drives a browser through an `ssh -R` port on 127.0.0.1, and
  what it starts outlives the command.** 2026-12-02, agy 1.5.22 Linux arm64 (installed by
  Koloft's own `ensure.sh agy`, which also put the official Node 22.12.0 with its `npm`
  at `~/.koloft/node`), the e2e SSH lab's no-node image in Docker with network, user
  `kuser`; Koloft's tab script for an agy tab run as `sh <tab>.sh run` in tmux 160×50
  (its status relay too), `--dangerously-skip-permissions`, the API-key route against a
  stand-in Gemini server answering with `run_command`s; Koloft's machine `playwright-cli`
  in `$M/bin/`, a folder the tab script puts first on PATH (Koloft now ships it in
  `$M/browser-bin/`, which the tab script puts in front of `$M/bin/`; the e2e case E-SSH-A16 of
  `test/e2e/agy-ssh-lab.spec.ts` runs that layout); an `ssh -O forward -R
  0:127.0.0.1:<port>` on an ssh master into the same
  container, to a headless Chromium's CDP port, its address in `~/.koloft/tabs/<tab>.cdp`.
  The command saw `KOLOFT_TAB_ID`, a PATH of agy's own bin, then the tab script's `$M/bin/`,
  then `~/.local/bin` and `~/.koloft/node/bin`, and found `playwright-cli`, `node` and
  `npm` there. The first `playwright-cli open` fetched `@playwright/cli` with that npm in
  about 1 s and opened the page in the Chromium through the forwarded port (its daemon,
  `cliDaemon.js`, held a connection to it); the command ended inside agy's 10 s wait, so
  the model got the output at once. That daemon leads a session of its own (parent 1, no
  terminal), so it outlived the command's pty: the next two `playwright-cli` commands in
  that turn (`eval`, `snapshot`), and one in the next turn, used the same page. With the
  forward cancelled, the next command printed the wrapper's "not held by Koloft's ssh
  connection" line and still ran, over the daemon's connection already open. A first
  fetch longer than 10 s was not run; any command that long becomes a background task
  whose exit and output agy sends the model when it ends (the pty bullet above).

## §26 Approval modes

- Default: file writes and commands ask. `--mode accept-edits`: writes are approved
  ("Accept-edits mode: file edits auto-approved"), commands still ask. `--mode plan`:
  banner "Plan mode: research & plan only", prompts sent as `/plan …`; the fake
  model's write and command still asked and ran once approved. `--mode auto`: no
  banner and both still asked on the API-key route.
  `--dangerously-skip-permissions`: no asks, also with `--sandbox`.
- **What `accept-edits` lets through, and a folder opened through a symlink.** 2026-12-30,
  1.6.5 and 1.6.6, Linux arm64 (Docker, the TUI and `-p`, 2 runs each) and macOS arm64 (1
  run each), the API-key route against a fake server.
  - A write or edit inside the folder runs with no ask, `.agents/hooks.json` too. Still
    asked: `.git/hooks/pre-commit`, `.env`, a write outside, a write through a link in the
    folder that leads out, and a command. 1.6.7 the same (2026-12-31, Linux arm64, 2 runs).
  - With `command(echo)` allowed, `echo hi` runs but `echo hi > <file>` asks, in the folder
    too, in the default mode, `accept-edits` and `--mode auto` (which is the default mode on
    this route): 1.6.6 and 1.6.7, macOS (1 run) and Linux arm64 (2 runs), 2026-12-31. The
    real Auto mode, which 1.6.7's notes change, needs a Google sign-in: not probed.
  - With the folder opened through a symlink, 1.6.5 took everything in it for outside and
    asked ("Reason: outside workspace"); 1.6.6 does as in a folder opened plainly. In the
    default mode both ask for all of it, 1.6.6 without that reason or the "always allow
    non-workspace access" row.
  - In this mode an edit of a file outside shows 1 Yes / 2 Yes, and always allow
    non-workspace access / 3 No, on both. The tables here and in §14 are the default mode.
  - `mkdir made` and `touch made` in the folder ask like any other command ("Run this
    command?") and make nothing until answered, while `write_file` there runs with no ask
    (1.6.6, Linux arm64, Docker `--network none`, the TUI, 2 runs each, 2026-12-30). In
    `-p` both come back as `denied_actions: [{"action":"command"}]`, 1 run each. Controls:
    in the default mode the same `write_file` asks; with `--dangerously-skip-permissions`
    the same `touch` runs.

    Koloft dependent: the flag `asksBeforeEvenAPlainCommandWhenItMayEditFiles` in
    `src/agents/agy/agent.ts`; the Scheduled jobs form and the `koloft cron` help say it.
- (1.4.2, build `1.4.2-4835981233356800`, Linux arm64, Docker, fake Gemini server,
  tmux, 2026-10-18) `--dangerously-skip-permissions` alone, with no
  `allowNonWorkspaceAccess` key, asked nothing: a file created and edited under
  `$HOME` outside the workspace, `/etc/hostname` read, and `run_command` all ran, and
  no banner showed. Without it, an outside write asks with "Reason: outside workspace"
  and a second option "Yes, and always allow non-workspace access" (which writes
  `"allowNonWorkspaceAccess": true`); an outside read asks "Allow access to this
  file?". `/tmp` counts as inside: writing and reading there asked nothing.
- **`read_file` outside the workspace asks, and the ask names the read** (1.5.3, build
  `1.5.3-6604829099950080`, Linux arm64 from the manifest, sha512 checked, Docker
  `--network none`, default mode, `--gemini_dir` with `modelProvider` and the folder
  trusted, the TUI in a python3 pty answering the terminal and 7501 queries, a fake
  Gemini server calling `read_file {Path: "<home>/outside.txt"}`, 2026-11-09, 2 runs).
  7501 `blocked:kind=permission` with msg "Approve ReadFile: Read: <path>"; the screen
  "File access … Read: <path> / Reason: outside workspace / Allow access to this file?
  > 1. Yes, allow access / 2. Yes, and always allow non-workspace access / 3. No, deny
  access". `GetCascadeTrajectory`'s waiting step: `requestedInteraction: {permission:
  {resource: {action: "read_file", target: "<path>"}, actionDescription: "Analyzing
  outside.txt", triggerSource: {type: "TYPE_DEFAULT_FALLBACK"}}}`. Esc left it (`idle`);
  `4` changed nothing in the 3 s watched, the box still up. The tool list was §13's
  1.4.7 one; `read_file {Path, StartLine?, EndLine?, ByteOffset?}` refuses any other
  property ("additional properties 'toolSummary' not allowed").
- **Which key says no depends on the box, and `2` on a file to create outside the
  workspace allows it for good.** agy 1.5.5 (the manifest's Linux arm64 build, sha512
  matched), 1.5.3 (build `1.5.3-6604829099950080`) and 1.4.2 (build
  `1.4.2-4835981233356800`; both from the same bucket path, their sha512 not checked, the
  manifest naming only the newest), Docker `--network none`, default mode, a fresh
  `--gemini_dir` per run with the folder trusted, the TUI in a python3 pty answering the
  terminal and 7501 queries, a fake Gemini server making one tool call, the key sent 1.5
  s after `blocked`, 2026-11-11; one run per cell, the three versions agreeing wherever
  more than one ran (1.4.2 with its own `write_to_file`, `replace_file_content` and
  `view_file {AbsolutePath, toolSummary, toolAction}`).

  | ask, its 7501 msg | the box | `2` | `3` | `4` | Esc |
  |---|---|---|---|---|---|
  | create or overwrite a file outside the workspace, "Approve WriteFile: Write: <path>" ("WriteToFile" on 1.4.2) | 1 Yes / 2 Yes, and always allow non-workspace access / 3 No, deny creation | **writes the file and saves `"allowNonWorkspaceAccess": true`** | declines | nothing | declines |
  | create or overwrite a file inside it, same msg | 1 Yes / 2 No, deny creation | declines | nothing | — | declines |
  | edit a file, inside or outside, "Approve EditFile: Write: <path>" ("ReplaceFileContent" on 1.4.2) | 1 Yes, accept / 2 No, reject | declines | nothing | — | nothing: "Esc disabled during file edits — press 1 to accept or 2 to reject." |
  | read a file outside it, "Approve ReadFile: Read: <path>" ("ViewFile" on 1.4.2) | 1 Yes / 2 Yes, and always allow non-workspace access / 3 No, deny access | not pressed | declines | nothing | declines |
  | run a command, "Approve RunCommand: <cmd>" | 1 Yes / 2, 3 Yes, and always allow… / 4 No, cancel | not pressed | not pressed | declines | declines |
  | call an MCP tool, "Approve McpTool: <server>/<tool>" (1.5.24, the bullet "What an MCP tool ask shows" below) | 1 Yes / 2, 3 Yes, and always allow… / 4–6 No… | not pressed | not pressed | declines | declines |

  A digit's "declines" leaves the step `ERROR` and the screen "User declined the tool
  call"; Esc leaves it `CANCELED` with only "Interrupted · What should Antigravity CLI do
  instead?". Either way the turn ends on `idle` and no model request follows. Down five
  times then Enter is no way to reach the last row: on the command box it ran the command
  (the highlight wraps). Through the Connect API (§16) `permission: {allow: false}` on
  the waiting step declined an outside create, an outside edit and an outside read, and
  `{allow: true}` let the read through (`200 {}` each; the model got "user denied
  permission for read_file(<path>)" or the file's lines; nothing saved to
  `settings.json`): the create and the read's no on 1.5.3 and 1.5.5, the edit on 1.5.5,
  the read's yes on 1.5.3. So the key that says no differs per box (`2` only for an edit,
  Esc for a file to create or read, `4` for a command, but `2` with `toolPermission:
  "strict"`, whose command box has only Yes and No, 1.6.6 and 1.6.7); Koloft answers through
  the Connect API and presses none of them.
- (1.4.2, same setup) `/config` rows and what they write to `settings.json`; picking
  the default removes the key. Agent Mode `default` / `accept-edits` / `plan`
  (`agentMode`; no `auto` in the list). Tool Permission `request-review` (default) /
  `proceed-in-sandbox` / `always-proceed` / `strict` (`toolPermission`).
  Non-Workspace Access off / on (`allowNonWorkspaceAccess: true`). Sandbox Mode
  (`enableTerminalSandbox: true`). Artifact Review (`artifactReviewPolicy`).
  `toolPermission: "always-proceed"` alone, without the flag, also asked nothing, for
  file writes outside the workspace too.
- (1.4.2, same setup) `"agentMode": "auto"` in `settings.json` or `--mode auto` on the
  API-key route: no banner, no warning, every ask as in default; the log says `auto
  mode is unavailable, falling back to default`.
- **Allow rules** (1.4.7, build `1.4.7-5900205422411776`, Linux arm64 from the
  manifest, sha512 checked, Docker, tmux, fake Gemini server, default mode,
  2026-10-24). On `koloft open x` the ask reads "2. Yes, and always allow in this
  conversation for commands that start with 'koloft' / 3. Yes, and always allow for
  commands that start with 'koloft' (Persist to settings.json)"; `3` writes
  `"permissions":{"allow":["command(koloft)"]}` into the `--gemini_dir` folder's
  `antigravity-cli/settings.json`. With `"permissions":{"allow":["command(git
  status)","command(koloft)"]}` written there before launch, `koloft open x` and
  `koloft session send <id> "hello there, run the tests"` ran with no ask, and agy kept
  both rules when it rewrote the file. Still asked: `ls /`, `koloft open x && ls /`
  (the ask names `ls`), `koloft open x; touch …` (names `touch`), `koloft open $(touch
  …)`, `koloftx open x`, `koloft open x | sh`, and `/work/bin/koloft open x` (the rule
  matches the command's first word as typed, not the binary it finds). The macOS
  build (1.4.7 darwin arm64, sha512 checked, a throwaway tart VM with no screen, run
  under `expect` answering the terminal queries, same fake server and
  `WSL_INTEROP`) did the same: asked with no rule; with the rule, `koloft open x` and
  `koloft session send abc "hello there"` ran with no ask, while `pwd` and `koloft
  open x; touch …` asked.
- **Saving an always-allow rule keeps the file's other keys, one agy does not know too**
  (1.5.25, Linux arm64 as Koloft's installer fetched it, Docker, tmux, the fake Gemini
  server's `run_command: touch plum-first`, default mode with Koloft's skip-asks setting
  off, a remote tab whose `--gemini_dir` settings Koloft had just written with
  `"koloftProbeUnknownKey": true` beside `permissions.allow`, 2026-12-06, one run). `3`
  ("… (Persist to settings.json)") ran the command and appended `"command(touch)"` to
  `permissions.allow`; the unknown key, `title`, `statusLine`, `trustedWorkspaces` and the
  rules already there stayed, the keys no longer sorted. With the setting on (Koloft's
  default, `--dangerously-skip-permissions`), `echo …` and `touch …` ran with no ask.
- **MCP tool calls** (1.4.12 and 1.5.0, the manifest's Linux arm64 builds, sha512
  checked, Docker, tmux, fake Gemini server, `--gemini_dir`, 2026-11-04; two stdio MCP
  servers `playwright` and `probe` in
  `config/mcp_config.json`, each with a tool `browser_navigate` marked
  `destructiveHint: true`, `browser_snapshot` marked `readOnlyHint: true` and `ping`
  with no hints). The model gets them through one lazy tool, `call_mcp_tool
  {ServerName, ToolName, Arguments}`; the system prompt lists each server's tools. In
  the default mode every call asked, the read-only one too: "<server>/<tool> Allow
  calling this tool? 1. Yes, allow tool call / 2. Yes, and always allow tool
  '<server>/<tool>' in this conversation / 3. … (Persist to settings.json) / 4–6 No …".
  It asked again for the same tool on its second call, after `/clear` and after a
  restart. `2` kept that tool from asking for the rest of the conversation only; `3`
  wrote `"permissions":{"allow":["mcp(playwright/browser_navigate)"]}` into the
  `--gemini_dir` folder's `antigravity-cli/settings.json`, and that tool no longer
  asked after `/clear` or a restart. `"mcp(playwright/*)"` written there before launch
  let every `playwright` tool run with no ask, after `/clear` and a restart too, while
  `probe/ping` still asked; `"mcp(playwright)"` did nothing.
  `--dangerously-skip-permissions` asked nothing. The macOS build (1.5.0 darwin arm64,
  sha512 checked, a throwaway macOS 26.6 tart VM with no screen, run under `expect`
  answering the terminal queries, the same fake server and MCP servers, `WSL_INTEROP`)
  did the same: with no rule `browser_navigate` asked on both of its calls in one
  conversation and `browser_snapshot` and `probe/ping` asked too; with
  `mcp(playwright/*)` only `probe/ping` asked; with the flag nothing asked.
- **What an MCP tool ask shows, and what answers it** (1.5.24, build
  `1.5.24-5270640559783936`, Linux arm64 from the manifest, sha512 checked, Docker
  `--network none`, a plain user, default mode, `--gemini_dir` with `modelProvider`,
  `onboarding.json` and the folder trusted, one stdio MCP server `probe` with a tool `ping
  {url, count}` and no rule, a fake Gemini server answering the prompt with `call_mcp_tool
  {ServerName: "probe", ToolName: "ping", Arguments: {url, count}}`, PreToolUse,
  PostToolUse and Stop hooks appending their stdin to a file, the TUI in a python3 pty
  answering the terminal and 7501 queries, `--csrf_token`, 2026-12-04, one run per way of
  answering). Only the PreToolUse hook carries the arguments: its `toolCall` is `{name:
  "call_mcp_tool", args: {ServerName, ToolName, Arguments: {…}}}`. The 7501 frame is
  `blocked:kind=permission` with msg "Approve McpTool: probe/ping"; the box reads "MCP /
  probe/ping / Allow calling this tool? 1. Yes, allow tool call / 2. Yes, and always allow
  tool 'probe/ping' in this conversation / 3. … (Persist to settings.json) / 4. No, deny tool
  call / 5. No, and always deny tool 'probe/ping' in this conversation / 6. … (Persist to
  settings.json)"; `GetCascadeTrajectory`'s waiting step has `requestedInteraction:
  {permission: {resource: {action: "mcp", target: "probe/ping"}, triggerSource: {type:
  "TYPE_DEFAULT_FALLBACK"}}}`, no arguments. `1`: the server got `tools/call`, the model got
  `{output: "pong"}`, PostToolUse fired. `4`: "User declined the tool call", 7501 `idle`
  with no `done`, no `tools/call`, no model request, no PostToolUse. Esc: "Interrupted",
  `idle`, nothing sent. Through the Connect API, `HandleCascadeUserInteraction` with
  `permission: {allow: true}` on that step: `200 {}`, the screen "Answered from another
  device.", the server got `tools/call` and the turn went on to `done`; `{allow: false}`:
  `200 {}`, no `tools/call`, and the model got "permission check failed for mcp
  \"probe/ping\": user denied permission for mcp(probe/ping)" and replied, the turn ending
  on `done`. `2`, `3`, `5` and `6` were not pressed; the macOS build and a tab on a machine
  were not probed.
- **A page snapshot outside the workspace: the read asks, a `read_file(<folder>)` rule
  stops it, and `~` and `/**` in the rule do not** (1.5.24, build
  `1.5.24-5270640559783936`, Linux arm64 from the manifest, sha512 checked, Docker
  `--network none`, a plain user, `onboarding.json` and the folder trusted, a fake Gemini
  server calling `read_file {Path: "/home/<user>/.koloft/playwright-output/tab1/page-1.yml"}`,
  the TUI in tmux read with `capture-pane` and `-p --output-format json`, 2026-12-03, one
  run per case). In the default mode and with `--mode=accept-edits` it asked ("File access
  / Read: <path> / Reason: outside workspace / Allow access to this file? 1. Yes, allow
  access / 2. Yes, and always allow non-workspace access / 3. No, deny access"; `-p`:
  `denied_actions: [{action: "read_file"}]` and "Add an allow-rule under
  permissions.allow in settings.json (e.g. read_file(<target>))"). With `settings.json`
  `permissions.allow` `["read_file(/home/<user>/.koloft/playwright-output)"]` — the folder
  above the file's own — the read ran with no ask, TUI and `-p`.
  `read_file(/home/<user>/.koloft/playwright-output/**)` and
  `read_file(~/.koloft/playwright-output)` still asked. `--add-dir=<that folder>` also
  read with no ask. `/tmp/koloft-playwright/<tab>/page-1.yml` read with no ask and no rule
  (`/tmp` counts as inside, above).
- **On macOS a read under `$TMPDIR` asks, and only a rule naming the real path stops it**
  (1.5.24, build `1.5.24-5270640559783936`, darwin arm64 from the manifest, sha512
  checked, a throwaway macOS 27.2 tart VM with no screen, the TUI under `expect` answering
  the terminal queries, `-p --output-format json` beside it, `--gemini_dir` with
  `modelProvider`, `onboarding.json` and the folder trusted, `WSL_INTEROP`, a fake Gemini
  server calling `read_file {Path: "$TMPDIR/koloft-playwright/x/page-1.yml"}` with
  `$TMPDIR` = `/var/folders/…/T/`, 2026-12-04). With no rule, the default mode and
  `--mode=accept-edits` asked 3 times of 3 each, naming the file by its real path ("Read:
  /private/var/folders/…/T/koloft-playwright/x/page-1.yml / Reason: outside workspace /
  Allow access to this file?"); `-p` gave `denied_actions: [{action: "read_file"}]` in
  both. `read_file(/var/folders/…/T/koloft-playwright)`, the path as `$TMPDIR` and
  Node's `os.tmpdir()` give it, changed nothing: 3 of 3 asked in each mode, `-p` denied.
  `read_file(/private/var/folders/…/T/koloft-playwright)` — Node's
  `fs.realpathSync(os.tmpdir())` plus the folder — read with no ask, 3 of 3 in each mode
  and in `-p` in each mode, the model getting the file's line, though it named the file
  by its `/var/…` path. The same held with the whole `settings.json` Koloft's
  `mergedAgySettings` writes for a local tab (`command(koloft)` beside it).
- **A `read_file(<folder>)` rule for Koloft's picture folders reads a pasted or picked
  picture with no ask, a space or brackets in the path included** (1.6.7 from its GitHub
  release, 2027-01-02, a fresh home per case, the TUI in a python pty, a fake Gemini server
  calling `read_file` on a PNG; Linux arm64 in Docker `--network none`, 2 runs per case, the
  same both times, and darwin arm64 in a throwaway macOS 27.2 VM, 1 run per case). With no
  rule, the default mode and `--mode=accept-edits` asked ("File access / Read: <path> /
  Reason: outside workspace"). With `read_file(<HOME>/Library/Application
  Support/Koloft/element-picks)`, the same with `koloft (dev)/palette-pictures`, and on Linux
  `read_file(<HOME>/.koloft/element-picks)`, the model got the picture as `inlineData` in both
  modes, also when the folder was first made after agy started. With the rule, a PNG one
  level up and a `write_file` into the folder still asked. With the home reached through a
  link and the file named by its real path, a rule by the link and one by the real path both
  worked, on macOS too (on 1.5.24 only the real path did, above). Koloft dependents:
  `foldersToReadWithoutAsking` in `agySessions.ts`.
- **`playwright-cli open …` asks like any command** (same setup, the fake server's
  `run_command`, only `command(koloft)` allowed, default mode): "Requesting permission
  for: playwright-cli open https://example.com / Run this command? 1. Yes, run command /
  2. Yes, and always allow in this conversation for commands that start with
  'playwright-cli' / 3. … (Persist to settings.json) / 4. No, cancel".

## §27 Terminal modes

- At start agy asks DECRQM 2026/2027, `OSC 11;?` and `?u`; up to 1.5.7 also `CSI >q`
  (XTVERSION) and DA1, which 1.6.6 and 1.6.7 never send. It turns on `?2004h` (bracketed
  paste), `>4;2m` (modifyOtherKeys), a kitty keyboard push `>5u`, `?2026` synchronized
  output around every frame (only when DECRQM 2026 is answered yes; unanswered, as in tmux,
  none: §29), `?2027h` (not when 2027 is answered unknown), and `0 q`; on exit `?2004l`,
  `>4m`, `6n`, `<1u` and `0 q`. No mouse modes (1000/1002/1003/1006) and no focus events
  (1004) in the default inline mode. 1.6.6 and 1.6.7 send the same (macOS and Linux arm64,
  2026-12-31, 2 runs per mode, a pty that knows 2026 and not 2027).
- Inline, a start that shows "Signing in..." first has a brief `?1049h … ?1049l`
  alternate-screen flash, a second kitty push and a second `?u`: 8 of 40 starts on 1.6.6,
  10 of 40 on 1.6.7 (macOS, 2026-12-31). It is timing, not XTVERSION, which is not asked.
- Rendering Mode in `/config`: "native terminal (inline)" (the default) or "no
  flickering (altscreen)", which writes `"altScreenMode": "always"`; picking inline
  removes the key (macOS 1.4.2, the owner's account folder after picking it, and
  Linux 1.4.2 in Docker, 2026-10-18). The switch takes effect at once.
- (Linux 1.4.2, Docker, tmux 120×40, 2026-10-18) `"altScreenMode": "always"` written
  by hand before launch starts agy in the alternate screen (`?1049h`) with mouse modes
  `?1002h` and `?1006h` (not 1000 or 1003; 1.6.6 and 1.6.7 also send `?1003h`, before the
  `?1002h`, and `?1004h` for focus, and turn all four off on exit); agy keeps the key when
  it rewrites the file. On a fresh conversation the prompt box sits right under the
  banner and
  reaches the bottom rows once the transcript fills the screen. On exit the screen
  holds only the "Resume with -c" lines.
- In the default inline mode, with onboarding done, a line printed before agy starts
  stays on row 0 above its banner, directly and inside a tmux pane; the first-run colour
  picker, by contrast, opened on the alternate screen (seen on 1.3.6). (Linux 1.4.7 from the manifest,
  sha512 checked, Docker, API-key route, a python pty answering the queries, output
  replayed into `@xterm/headless`, 2026-10-25).
- `TERM_PROGRAM=Apple_Terminal` turns off both synchronized output and OSC 8 links.
  With it agy never asks DECRQM 2026 and sends no `?2026h` and no `ESC]8;;<uri>` link;
  a markdown link `[doc 7](http://…/link-7)` shows as `doc 7 http://…/link-7` and only
  the address is plain text a terminal may linkify. With the variable unset it asks,
  wraps redraws in `?2026h … ?2026l` and sends every link as OSC 8: the same
  `doc 7 http://…/link-7` on screen, with `doc 7` and each address carrying the link. In fullscreen
  (`"altScreenMode": "always"`), 30 wheel notches up and 30 down over a 160-line reply
  gave 49 redraws: 0 of 49 framed under `Apple_Terminal`, 49 of 49 unset (54–55 frames
  in the whole run); in the default inline mode the run had 5–6 frames. Links in the
  run: 0 against 426 (fullscreen) and 480–537 (inline). `TERM_PROGRAM=tmux` acts
  like unset (asks, 49 of 49 framed, 426 links), so only `Apple_Terminal` turns them
  off; inside a real tmux what reaches the outer terminal also depends on tmux
  answering DECRQM 2026 (§29). (macOS arm64 1.5.2 at
  `~/.local/bin/agy`, 2026-11-08: a python pty answering DA1, DA2, DECRQM, cursor
  position and OSC 10–12 as Koloft's xterm does, a temp `HOME`, a made-up
  `GEMINI_API_KEY`, the fake Gemini server, `WSL_INTEROP` set; 3 runs each, every run
  the same.) The same binary in a Koloft tab (a built Koloft, e2e home, WebGL
  renderer, counted in xterm's parser, 3 runs each, every run the same): with
  `Apple_Terminal` 0 frames and 0 links while the wheel scrolled, and a click on
  `doc 152` opened nothing; without it 49 of 49 redraws framed, 370 OSC 8 links, and the
  click opened `/link-152` in the Workbench. The links about double what the scroll
  sends (20.5 KB to 44.3 KB for the 60 notches); the 49 paints stayed 49.
- **A file path is a link only inside a markdown link, and then its address is the bare
  path.** With `TERM_PROGRAM` unset, a reply holding `src/util.ts:7`, a bare
  `src/app.ts`, `[app.ts](<abs>/src/app.ts:42)`, `[util](src/util.ts:7)` and a long
  relative and absolute path wrote OSC 8 links only for the two markdown links, with the
  target as written for the address (`<abs>/src/app.ts:42`, `src/util.ts:7`: no
  `file://`, the `:line` kept). Each shows as its bold label, a space and its underlined
  target, both carrying the link; `[util](src/util.ts:7)` showed as
  `util /src/util.ts:7`, a `/` added on screen but not in the address. agy breaks a long
  line itself with `\r\n` and a two-space indent, after a space or a `-`, so the terminal
  holds two unwrapped lines. 2026-11-14, agy 1.3.6 (`agy-a-img`, Linux, no network),
  the fake Gemini server above, a python pty at 100×40 answering its queries; 2 runs,
  the same.

## §28 Telemetry

- On every route and with every opt-out tried agy tried to reach
  `play.googleapis.com/log` (Clearcut; 2 POSTs per `-p` run, with the Bearer token
  when signed in) and `antigravity-unleash.goog/api/client/{register, features,
  metrics}` (feature flags, at start and every 60 s). Offline it only logs an error.
- `UNLEASH_URL=<other url>` stops all `antigravity-unleash.goog` requests. Nothing
  found stops `play.googleapis.com`: not `enableTelemetry` in `settings.json`
  (dropped on rewrite), `showFeedbackSurvey:false`, `config/config.json
  {"telemetryEnabled":false}`, or the `/config` "Enable Telemetry" toggle (shows `off`
  by default, writes nothing on the API-key route).
- The onboarding "Interactions data" box is an account setting: Done sends `POST
  …/v1internal:setUserSettings` with `{"userSettings":{"telemetryEnabled":true}}`, or
  `{}` when unticked. Nothing is saved locally; on the API-key route it leaves no trace.

## §29 tmux and SSH

- Inside tmux 3.3a, with nothing between tmux and agy that answers its `7501;?` query
  (a relay that does passes the frames on: next bullet), no 7501 reaches the outer
  terminal, also with
  `AGY_CLI_OSC7501=on` and `allow-passthrough on`. With `=on` agy still writes the
  frames into the pane, where `tmux pipe-pane` captures them; without it the pane gets
  none.
- **Inside tmux 3.3a agy frames nothing, because tmux never answers its DECRQM 2026.**
  agy asks `ESC[?2026$p` (and 2027) in the pane as outside it, gets no answer, and then
  writes no `?2026h` at all: 0 frames, and all 57 redraws of a scroll drawn outside
  one, 4 of 4 runs (outside tmux, answered `;2$y`: 64 frames, 0 of 57 outside, 2 of 2
  runs). Wrapped by hand, for the probe, in Koloft's status relay (`STATUS_RELAY_PY`,
  which answers yes when tmux does not and carries each frame past tmux, PLATFORM§35)
  agy got `?2026;2$y`, wrote 63–64 frames,
  and the outer terminal got every one of them, with 0 of 57 redraws drawn outside a
  frame (4 of 4 runs). The relay also answers the `7501;?` query, so agy then sent
  `idle`, `working`, `done` and `idle` frames, which the relay passed on. agy sent 0
  OSC 8 links inside tmux with or without the relay (813 outside it); what turns them
  off there was not probed. 2026-11-08, agy
  1.5.3 linux-arm64 from the manifest, Docker (Debian 12, tmux 3.3a, Koloft's
  tmux.conf, no network), `altScreenMode: always`, a fake Gemini server streaming a
  160-line answer with links, then 60 wheel notches; a python pty answering like
  xterm.js as the outer terminal, agy's own bytes logged by a pty between it and tmux.
  The pane's `TERM_PROGRAM` read `tmux`. tmux 3.4 and 3.5a were not run.
- In tmux the TUI works (sign-in, onboarding, prompts), the status-line script
  renders, hooks run, and the title reaches `#{pane_title}` (with `set-titles on`
  tmux sends OSC 0 out).
- Over SSH: the SSH variables switch the token to a file (§6, §7) and sign-in works by
  pasting the code, with no browser on that machine.
- (1.4.0, a Koloft-style tab: real OpenSSH 10.3p1 into a Debian 12 sshd container,
  tmux 3.3a, Node 22.12.0 at `~/.koloft/node`, the fake Gemini server on that machine)
  A `--gemini_dir` folder holding `settings.json` (`modelProvider`, `trustedWorkspaces`
  with the folder, a `title` command) and `cache/onboarding.json`, with
  `GEMINI_API_KEY` from a sourced env file, opens straight on the prompt. agy rewrites
  `settings.json` in its own form and keeps the `title` block.
- **1.5.16 started by Koloft itself on a machine that had no agy.** A Koloft remote
  tab (OpenSSH through a jump host into the e2e SSH lab container, Koloft's own tab
  script, `ensure.sh`, tmux 3.3a and status relay; curl added to the machine first):
  the installer ran inside the tab and agy opened straight on the prompt with no Google
  account. `GEMINI_API_KEY` came from the tab's sourced env file; `GOOGLE_GEMINI_BASE_URL`
  came from `/etc/environment`, which sshd's `pam_env` gives every login and which
  reached agy through tmux, and pointed at a fake Gemini server on that machine. One
  typed prompt made the two calls of §2, both with the key in `x-goog-api-key`; the
  model's title reached the title script; the text of Koloft's SessionStart hook and of
  its per-prompt hook landed in the transcript as a `SYSTEM_MESSAGE` and an
  `EPHEMERAL_MESSAGE` step before the `PLANNER_RESPONSE`. With the tab's tmux session
  killed, the agy that carried `--csrf_token` and its relay were gone (the updater of
  §3 was not looked at), and the key was in no file under `~/.koloft` or `~/.gemini`. 2026-11-24, agy 1.5.16 linux-arm64, Docker on an arm64 Mac, network on;
  it is the case E-SSH-A6 of `test/e2e/agy-ssh-lab.spec.ts`.
- Inside that tab `SSH_CONNECTION`, `SSH_TTY` and `SSH_CLIENT` reach agy; its log says
  "Using file-based token storage because SSH session detected". A non-tty `ssh host
  cmd` gives "no D-Bus session bus detected" instead — a token file either way.
- The title script and the hooks inherit the launch environment (`KOLOFT_TAB_ID`,
  `TMUX`, `TMUX_PANE`); the title script runs in the workspace, the hooks in
  `<gemini_dir>/config`. `tmux rename-session -t "$TMUX_PANE" k-<id>` from the title
  script works at the first prompt and after `/clear`.
- Over one prompt the order is: title `authenticating` twice and `idle` twice (no id),
  hook SessionStart, PreInvocation, Stop, then the first title line carrying the
  conversation id. A turn of about 50 ms never shows the title `working` state; a 4 s
  one does. An ask: PreToolUse (the whole `toolCall`), then title `tool_use` with
  `tool_confirmation_pending:true`; after `1`: title `working`, PostToolUse,
  PreInvocation, Stop, `idle`.
- **A declined ask tells the title script `idle` and fires no hook.** Esc or `4` on a
  command ask ("Interrupted · What should Antigravity CLI do instead?", and with `4`
  also "User declined the tool call"): the title script got `agent_state` `idle` with
  the conversation id and no `tool_confirmation_pending`, 55–64 ms after Esc; after `4`
  it first got the same `tool_use` line again (6–7 ms) and `idle` about 0.3 s after the
  key. A second `idle` followed 0.3 s later after Esc. In the next 8 s no hook fired (no
  PostToolUse, PostInvocation or Stop) and agy made no model call. The 7501 frames read
  `blocked` then `idle`, no `done`, as in §10. 2026-11-09, agy 1.5.3 linux-arm64 from
  the manifest (sha512 checked), Docker (`agy-a-img`: Debian 12, tmux 3.3a, no network,
  plain user), API-key route on a fake Gemini server answering with a `run_command`, a
  title script and every hook appending their stdin to a file, keys by `tmux send-keys`
  2.5 s after the ask; 2 of 2 runs for each key. Not run over ssh; the title script and
  hooks run inside agy, so ssh should not change what they get (inferred, not checked).
- **Esc in the middle of a turn ends it the same way.** Same setup, the fake server
  holding its answer 15 s, Esc 3 s after the prompt while the title said `working`: the
  title script got `idle` 58–59 ms later and again 0.3 s after that; no hook in the next
  20 s (no PostInvocation, no Stop); the 7501 frames read `working` then `idle`, no
  `done`; the screen said "Interrupted · What should Antigravity CLI do instead?". On a
  prompt the title script also gets an `idle` line 55–60 ms before the PreInvocation
  hook runs; both are separate processes, so in a log both append to, the two may land
  in either order (inferred, not checked). 2 of 2 runs.
- Keys typed into the Mac side of `ssh -tt` answer a command ask (`1`) and a question
  (`2` picked option 2); so does `tmux send-keys`.
- `node --no-warnings --experimental-sqlite` (22.12.0) run over ssh reads the shared
  `conversation_summaries.db` read-only while agy is idle, waits on an ask, or is
  mid-turn; `workspace_uris` hold the remote folder.
- `--conversation=<id>` in a tmux session named `k-<id>` shows the history; its first
  title line already carries the id. Two tabs in one account folder hold their own
  `presence/<id>.lock` (FLOCK WRITE in `/proc/locks`); `flock -n <lock> true` exits 1
  while a conversation is open and 0 once it is free.
- **Started again with `--conversation=<id>` in tmux, agy tells the title script it is
  idle once, and then nothing until someone types.** Its title script got one
  `authenticating` input with `conversation_id` `""` at about 0.09 s, then one input with
  the id and `agent_state` `idle` (and the conversation's title) at about 0.4 s, then
  nothing for 20–22 s of no typing; no hook fired and agy sent the model nothing. That one
  line is the only sign that the conversation is open and waiting. A first launch, for
  comparison, sent `authenticating` twice and `idle` three times with no id, then
  SessionStart, PreInvocation, PostInvocation and Stop, and only then the id with `idle`.
  2026-11-08, agy 1.5.3 linux-arm64 from the manifest, Docker (Debian 12, tmux 3.3a
  default config, no network, plain user), API-key route on a fake Gemini server, a
  title script appending its stdin to a file; 2 of 2 runs.
- `/exit` ends the tmux session and `ssh -tt` returns 0; no hook fires at exit. A
  dropped ssh client leaves tmux detached with agy running and the lock held;
  `tmux attach -d -t k-<id>` over a new `ssh -tt` redraws it and keys work.
- With nothing between tmux and agy, no OSC 7501 and no OSC 0/2 reach the Mac side
  through tmux (`set-titles` off); the title script's output lands in `#{pane_title}`.
  Behind the status relay 7501 frames do reach it (above), unless agy runs with
  `AGY_CLI_OSC7501=off` (§10).
- **With `AGY_CLI_OSC7501=off` agy still frames its redraws behind the relay, and sends
  no 7501.** Koloft's own remote tab script for agy (relay, `=off`) in tmux 3.3a: 65–67
  `?2026h` frames reached the outer terminal, 0 of 57 scroll redraws drew anything
  outside a frame, and 0 7501 frames came out (3 of 3 runs); with python3 made to fail,
  so agy ran without the relay, 0 frames and 57 of 57 redraws outside one. With the
  relay its process (whose command line carries agy's `--csrf_token` too) sat between
  the pane and agy; in all 4 runs Koloft's send script, with the real `ps`, found agy and
  `SendUserCascadeMessage` reached the model (§16). 2026-11-10, agy 1.5.4 linux-arm64
  from the manifest (sha512 checked), Docker (`agy-a-img`: Debian 12, tmux 3.3a, no
  network, plain user), API-key route on the fake Gemini server above, the same outer
  python pty, 160-line answer and 60 wheel notches.
- `rsync -a -m --inplace --delete` with includes `/*/`, `/*/.system_generated/`,
  `/*/.system_generated/logs/` and `/*/.system_generated/logs/transcript.jsonl` pulls
  just the per-conversation transcripts out of `brain/`.
- A copied token file in a folder without `modelProvider`, run over ssh: agy loads it
  ("authenticated via keyring") and calls Google with it. What Google does with one
  `refresh_token` used from two machines: not probed (no real account).
- The slim lab image has no `jq`, `python`, `xz` or `gawk`: scripts that run there are
  `sh` with `sed` and `printf`.
- **With tmux's `alternate-screen` off, agy runs inline despite `altScreenMode: "always"`**
  (1.6.5; 1.6.3 still asked for the alternate screen). Koloft's `TMUX_CONF` leaves it on,
  and there 1.6.5 is full screen, with and without the status relay. 2026-12-29, Linux
  arm64, Docker, tmux 3.3a, 120×40, 1 run each, no outer client attached, not over ssh.

## §30 MCP servers, everywhere and in one project

2026-10-23, agy 1.3.6, Docker, `agy --gemini_dir=<dir> mcp add …`, then `agy -p` against a
fake Gemini server with MCP servers that logged their start.

- **`agy mcp add`** (no scope flag) writes only `<geminiDir>/config/mcp_config.json`:
  `{"mcpServers":{"<name>":{"command","args":[…],"env":{…},"disabled":false}}}` (an HTTP
  one has `serverUrl` and `headers`); `agy mcp disable` sets `"disabled": true`. `agy mcp
  list` shows only that file.
- **Refused addresses and tools** (2026-12-29, agy 1.6.5, 1.6.4 and 1.6.3, Linux arm64,
  `-p`, one run each). Loaded on all: stdio with and without `env`; `serverUrl` or `url`
  with `127.0.0.1`, `localhost` or `LOCALHOST` and a port, a query, a trailing slash,
  `headers`. From 1.6.4 an address with a user and password or a non-ASCII host is not
  loaded (1.6.3 loaded both); one with an empty port loaded on none. `agy mcp list` still
  shows them as enabled, password included. A tool whose `required` names a missing field
  is dropped alone from 1.6.4, unless `additionalProperties` is true.
- **Several agy starting at once** (2026-12-29, Linux arm64, `-p`, one account folder, three
  servers of 60 tools with 1,200-character descriptions). On 1.6.4, 8 at once with a warm
  cache lost a server's instructions or sent whole schemas in 30 of 32 turns, 2 at once in
  4 of 16. The schemas used up the budget of §31, and each of those turns left out a skill
  named `koloft`. 1.6.3: 32 of 32 and 3 of 16, but the skill stayed. With one server of 20
  short tools, 4 at once, 1.6.4 did it in 5 of 24 turns and kept the skill. 1.6.5: 0 of 116
  over all cases. One after another: 0 of 12 on each. The TUI: not probed.
- **`agy-node`** as a server's command: 1.6.5 falls back to `node` on `PATH`; 1.6.4 and
  1.6.3 do not start the server. With both on `PATH`, `agy-node` runs.
- **One project:** `<workspace>/.agents/mcp_config.json` (same shape) and
  `<workspace>/.agents/plugins/<p>/mcp_config.json` (named `<p>_<server>`) were loaded in
  folder A and not in folder B; `<A>/.gemini/mcp_config.json`, `<A>/.gemini/settings.json`
  and `<A>/.mcp.json` were not. In `-p` this held with A out of `trustedWorkspaces`. On
  1.5.25 a plugin folder needs a `plugin.json` too (next bullet).
- **Plugins' MCP servers.** 2026-12-05, agy 1.5.25 (the manifest's `linux_arm64.json`,
  sha512 checked), Docker `--network none`, a non-root user, `--gemini_dir=<gd>`, `agy -p
  hi` against a stand-in Gemini server, every server a Node script that logged its start
  and named its one tool after itself; read from the request's `<mcp_servers>` block, 8
  runs. A plugin is a folder `<p>/` holding `plugin.json` and `mcp_config.json` (same
  shape as above). Loaded from `<workspace>/.agents/plugins/`, `<workspace>/.agent/plugins/`,
  `<workspace>/_agents/plugins/` and `<gd>/config/plugins/` (where `agy plugin install
  <dir>` copies one; `agy plugin list` shows only these). Not loaded: the same folders
  without `plugin.json` (with `plugin.json.disabled` instead, or with neither), a
  plugin in `.agents/plugins/` of a folder above the workspace inside its repository,
  `<gd>/antigravity-cli/plugins/`, `<gd>/plugins/`, `~/.agents/plugins/` and
  `~/.gemini/{config,antigravity-cli}/plugins/`, `~/.gemini/plugins/` (with `--gemini_dir`
  elsewhere). Each server is named `<p>_<server>`, `<p>` being the folder's name — not
  `plugin.json`'s `name` — with every character other than a letter, digit, `-` or `_`
  made `_` (`My-Plug.x` → `My-Plug_x`, `a b` → `a_b`, `x@y+z` → `x_y_z`, `émoji` →
  `_moji`); the server's own name is kept as written. Plugins in all three workspace
  folders and `<gd>/config/plugins/` load together. A server with `"disabled": true` in
  a plugin file was still started, but listed with no tools, so the model has nothing of
  it to call. `agy plugin list` names an own plugin by its folder too (folder
  `tracker-v2`, `plugin.json` `name` `tracker`: listed as `tracker-v2`, and `agy plugin
  disable tracker` answered `plugin "tracker" not found or invalid`). `agy plugin disable
  <folder>` wrote `{"plugins":{"<folder>":{"enabled":false}}}` to
  `<gd>/config/config.json` (adding `"enabled": true` for every other plugin, a built-in
  `swarm` among them), after which `plugin list` said `"enabled": false` and its servers
  were neither started nor listed; a workspace plugin cannot be disabled so (`plugin
  "pws" not found or invalid`). **One plugin name loads once**, the name made from the
  folder as above: an own plugin beat a workspace one of the same name — own `my_tasks`
  beat workspace `my.tasks` too — and still hid it once switched off, so neither
  started; in the workspace `.agent/plugins/` beat `.agents/plugins/` and
  `_agents/plugins/`, and `.agents/plugins/` beat `_agents/plugins/`. An own folder
  without `plugin.json` hid nothing. `🔧tools` became `_tools` (one `_` for the emoji).
  A workspace plugin folder that is a link to a folder outside the workspace was not
  loaded; one linking to a folder inside the workspace was, and so were links in
  `<gd>/config/plugins/` to a folder outside `<gd>` and to one inside it. With
  `--gemini_dir` an account folder whose `config/plugins` and
  `config/config.json` link to another `<gd>`'s (as Koloft sets one up, §4), the linked
  plugins loaded, and `agy plugin disable` replaced the `config.json` link with a plain
  file holding the switch, leaving the linked-to file as it was. 1.6.7 (GitHub release,
  Linux arm64, 2027-01-01, Docker `--network none`, 1 to 2 runs) still replaces the link.
  The command, on `enable` too, writes only the named plugin's entry and keeps every other
  entry and key as the linked-to file had them (keys sorted, 2-space indent, mode 0600);
  `agy plugin list`, `install` and `uninstall` left `config.json` alone, and with a
  linked-to file that is not JSON `disable` failed (`failed to parse user config`) and kept
  the link. The TUI replaces the link as soon as it starts, with a copy that has `"enabled":
  true` added for every plugin with no entry, `swarm` among them, and its `/plugin` panel
  (Space on a plugin) writes the switch there; once the link was put back under a running
  TUI, the panel showed the linked-to file's switches and the next Space replaced the link
  again, with no entries added. `/mcp` ▸ Disable replaced a linked `mcp_config.json` the same
  way, with `"disabled": true` in the server's entry. On 1.6.5,
  1.6.4 and 1.6.3 (Linux, 2026-12-29) own plugins also loaded when `plugin.json` is a link,
  even one leading outside the plugin folder, with `config/plugins` itself a link or not. In
  a workspace a `plugin.json` link loaded only when it stayed inside the workspace. macOS
  1.6.3 and 1.6.4 loaded own plugins through both kinds of link (seen by their hooks; where
  the `plugin.json` link led was not recorded). Not probed: an untrusted workspace, `agy
  plugin install` from a marketplace (only a local folder was installed).
- **Which folders' `.agents/mcp_config.json`:** the workspace's and every folder above it
  up to the nearest one holding `.git` (a folder, or the file of a linked worktree), that
  one included; outside any repository only the workspace's own. A linked worktree did not
  reach its main checkout, nor a repository inside another the outer one. Measured
  2026-10-28, agy 1.4.9 (the manifest's `linux_arm64.json`), Docker, `agy -p` against a
  fake Gemini server, MCP servers that logged their start.
- **A stdio MCP server gets agy's whole environment.** 1.4.12 and 1.5.0, the runs of
  §26's MCP bullet: a server that wrote its environment to a file saw the variables
  agy was started with, `PLAYWRIGHT_MCP_CDP_ENDPOINT`, `KOLOFT_TAB_ID` and
  `GEMINI_API_KEY` among them, with nothing in the entry's `env`; the same after
  `/clear`, in `--dangerously-skip-permissions`, and on the macOS build in the tart VM.
- **A stdio MCP server lives on through `/clear` and `/new`.** 2026-12-01, agy 1.5.21 (the
  manifest's Linux arm64 build, sha512 checked), the e2e SSH lab image in Docker with no
  network, a non-root user, tmux 120×40, `--gemini_dir`, the API-key route against a
  stand-in Gemini server that answers the prompt `callping` with `call_mcp_tool
  {ServerName: "probe", ToolName: "ping", Arguments: {}}`; `config/mcp_config.json` naming
  one stdio server `probe` (a small Node script that logs its pid, every JSON-RPC line,
  stdin end, each signal and its exit, and on its first `tools/call` opens a TCP
  connection to a local listener that takes one client and refuses a second, as Koloft's
  browser relay does), `"permissions":{"allow":["mcp(probe/*)"]}` in the folder's
  `antigravity-cli/settings.json`. The server started with agy (before any prompt) and
  answered `server/discover`, `initialize`, `tools/list`. Two rounds in one agy — the
  prompt, `/clear`, the prompt; then the prompt, `/new`, the prompt — with the process
  list read every 10 s for 90 s after each: one `probe` process all along, it answered all four calls (same pid, its one
  connection to the listener still open), it got no signal and no stdin end, and no
  second one started — while `conversations/` gained a new `<id>.db` at each `/clear` and
  `/new` (a new presence lock was seen after `/clear`; after `/new` only the db was
  looked at). macOS: not probed.

Koloft dependents: `koloft todo`'s list of MCP servers, plugins' included
(`src/agents/agy/main/agyCatalog.ts`); plugin
switches made in a local tab, brought to the owner's `config.json` when an account's folder is
next set up (`src/agents/agy/main/agyAccounts.ts`); the
Workbench browser's address in agy's environment (`src/agents/agy/main/agySessions.ts`); the allow
rule for the owner's Playwright entries (`src/agents/agy/main/agyAccounts.ts`); the manifest flag
`aNewSessionInItsTabGetsNewMcpServersWhileTheOldOnesStayConnected`, `false`
(`src/agents/agy/agent.ts`), so the Workbench browser keeps its client when a new
conversation takes over the tab.

## §31 Skills

2026-10-27, agy 1.4.8 (build `5447777392656384`, the manifest's `linux_arm64.json`),
Docker `--network none`, fake Gemini server, `--gemini_dir=<gd>`, a test skill
`<name>/SKILL.md` (frontmatter `name`, `description`; a codeword in the body) put in one
folder at a time. `agy --gemini_dir=<gd> -p /skills --output-format json` lists them
with no model call (`command.data.skills[{name, description, path, builtin,
model_invocable}]`); `agy -p "hi"` showed what the model gets.

- **Loaded from** `<gd>/config/skills/`, `<gd>/antigravity-cli/skills/`,
  `<gd>/skills/` and `<workspace>/.agents/skills/` (also `_agents/skills`,
  `.agent/skills`). Not from `<workspace>/.gemini/skills/`, `~/.agents/skills/`, or
  `~/.gemini/config/skills` when `--gemini_dir` points elsewhere.
  `<gd>/antigravity-cli/builtin/skills/` is wiped and rebuilt at start. No flag or
  environment variable adds a folder; a `skills.json` (`{"entries":[{"path":…}]}`) in
  `<gd>/config/` can name one.
- **The model gets a list**, in the system instruction's `<skills>` block, one line each:
  `- <name> (<absolute path to SKILL.md>): <description>`, with "If a skill seems
  relevant to your current task, you MUST read its `SKILL.md`". The body is not sent;
  the model reads the file with `read_file`, and did, in `<gd>/config/skills/`,
  `<gd>/antigravity-cli/skills/` and `<workspace>/.agents/skills/`. A user typing
  `/<name>` gets the body sent inline.
- **A symlinked skill is listed but cannot be read**: a linked skill folder, a linked
  `skills` folder and a linked `SKILL.md` were all listed, and every `read_file` of one
  was refused in `-p` ("a tool required the "read_file" permission that headless mode
  cannot prompt for, so it was auto-denied") — agy checks where the link points, and
  that was outside `<gd>` and the workspace. A real file inside
  `<gd>/antigravity-cli/skills/` was read. `<gd>/skills/` and a `skills.json` folder
  outside `<gd>` were refused the same way.
- agy's own changelog says `agy plugin validate` warns when a skill's body is over 24
  KB; what agy itself does with a longer one was not probed.
- The macOS build 1.4.8 (same build number, `darwin_arm64.json`) in a tart VM on
  macOS 26.6.2, same day and method: `-p /skills` listed
  `<gd>/antigravity-cli/skills/koloft/SKILL.md`, the request's `<skills>` block held
  its line, and `read_file` of it succeeded.
- Not probed: what the interactive TUI does where `-p` refused a read.
- **A first prompt given with `-i` is plain text: a leading `/<name>` does not send the
  skill.** 2026-11-08, agy 1.5.3 (build `6604829099950080`, `linux_arm64.json`), the same
  Docker, fake Gemini server and `--gemini_dir` method, the TUI in tmux; a skill in
  `<gd>/config/skills/<folder>/` whose frontmatter `name` differs from its folder, and one
  in `<workspace>/.agents/skills/`, each body holding a codeword. Typed in the TUI, and as
  `-p "/<name> say hi"` (or `-p "/<name>"`), the user turn carried `/<name> is a [Slash
  Command]: <SKILL>The user has explicitly invoked the (<name>) skill … Here are its
  contents: <body></SKILL>`. As `-i "/<name> say hi"` (3 runs) the turn held only
  `<USER_REQUEST>/<name> say hi</USER_REQUEST>`, and `-i "/skills"` went to the model as
  text too; typing `/<name> …` in that same TUI afterwards sent the body. `/<folder>`,
  `$<name>`, `@<name>` and a `/<name>` in mid-sentence sent no body on any path; the
  slash popup lists the frontmatter `name`. Workflow and command files —
  `<workspace>/{.agents,.agent,_agents}/workflows/*.md`,
  `<gd>/config/{global_workflows,workflows}/*.md`, `.gemini/commands/*.toml` in the
  workspace, `<gd>` and the home — were not listed by `-p /skills` or `/help`, and
  `/<name>` of each sent nothing (agy's own `migrate-workflows` skill calls them
  deprecated).
- **A `/<name>` line sends the skill's body when it is typed after agy is ready, and
  only as plain text when it is given with `-i`.** 2026-11-09, agy 1.5.3 linux-arm64,
  Docker (`--network none`), agy in tmux 3.3a, a fake Gemini server logging each
  request, a skill `zebra-skill` in `<gd>/config/skills/` whose body holds a codeword.
  Typed into the input box as `/zebra-skill do X` and Enter, the request's user turn held
  `/zebra-skill is a [Slash Command]: <SKILL>The user has explicitly invoked the
  (zebra-skill) skill … Here are its contents: <body></SKILL>` in each way it was sent:
  key by key then Enter (1 run), one bracketed paste with `\r` 2 s after the first
  `idle` (1 run), the same text and `\r` with no paste markers (1 run), the paste with
  `\r` at once on the first OSC 7501 `idle` frame (3 runs) and at once on the first
  title-script input with `agent_state` `idle` (2 runs). Started with
  `-i "/zebra-skill do X"` (2 runs) the turn held only
  `<USER_REQUEST>/zebra-skill do X</USER_REQUEST>`, no body. At start the title script
  got `authenticating` twice, then `idle` with `conversation_id` `""` about 0.3 s later,
  before anything was typed; with `-i` it got no `idle` before the turn. In a folder not
  yet trusted agy showed its trust question, sent the 7501 frame
  `blocked:kind=permission` ("Trust this folder?") and the title `initializing`, and no
  `idle` while the question was up; Enter there picks "Yes, I trust this folder". A line
  written before agy started was echoed by the tty and lost. Pasted with `\r` the same way
  (1 run each): `/tmp/notes.txt summarize this` and `/nosuch do X` went to the model as
  plain text, with no error; `/zebra-skill` alone, with a second skill `zebra-skill-pro`
  installed, sent `zebra-skill`'s body and not the other's; a three-line paste whose
  first line was `/zebra-skill do X` sent all three lines and the body.
- **Each of the three project folders runs a skill by `/<name>`, and only by the `name`
  in its file.** 2026-11-11, agy 1.5.5 (build `6740358537805824`, `linux_arm64.json`),
  Docker (`--network none`), a fake Gemini server logging each request, each skill's body
  holding its own codeword, 1 run each; the `-p` runs for one `name` in several folders
  were in folders not in `trustedWorkspaces`, the rest in a trusted one. `-p /skills --output-format json` listed one skill from each of
  `<workspace>/.agents/skills/`, `<workspace>/_agents/skills/` and
  `<workspace>/.agent/skills/` under its frontmatter `name`, and `-p "/<name> say hi"`
  put that skill's body in the user turn (`/<name> is a [Slash Command]: <SKILL>…`) for
  all three. A `SKILL.md` with a `description` and no `name` was listed as `SKILL`, and
  `/<its folder>` sent no body; one with no frontmatter was not listed, and `/<its
  folder>` sent no body. `user-invocable: false` changed nothing: the skill was listed
  and `/<name>` sent its body. Typed into the TUI in tmux 3.3a (onboarding seeded) and
  Enter, `/<name> say hi` (sent key by key) put the body in the user turn for a skill in each of the three
  folders too. One `name` in more than one folder is listed once and `/<name>` sends
  that copy's body: `.agent/skills/` beat the other two and `.agents/skills/` beat
  `_agents/skills/`, no matter which copy's own folder name sorted first. Not probed:
  `/SKILL`, an empty `name`, a `name` with a space or one agy's own command has, two
  copies of a `name` inside one folder, and the TUI in a workspace agy does not trust.
- **A pasted `/automation …` line runs a different skill.** 2026-11-17, agy 1.5.10
  linux-arm64, Docker, fake Gemini server, one bracketed paste plus `\r` on the first
  OSC 7501 `idle` (and 2 s later: the same): `/automation summarize my notes every
  morning` reached the model as `<USER_REQUEST>/agy-customizations summarize my notes
  every morning</USER_REQUEST>` with the `agy-customizations` skill's body, with and
  without a `Picture:` line after it (1 run each). Why the name changed (the slash popup's
  top entry taking the Enter is a guess) was not probed.
- **Custom agents (`<name>/agent.md`) are read from the same six places as skills.**
  2026-12-02, agy 1.5.22 on macOS, a throwaway `HOME` and `--gemini_dir=<gd>` with no
  sign-in (`GEMINI_API_KEY` made up, `WSL_INTEROP=koloft`), the workspace in
  `trustedWorkspaces`; `agy --gemini_dir=<gd> agents` lists them with no model call. An
  `agent.md` (frontmatter `name`, `description`, then an H1 and a prompt) in each of
  `<workspace>/.agents/agents/<n>/`, `<workspace>/.agent/agents/<n>/`,
  `<workspace>/_agents/agents/<n>/`, `<gd>/config/agents/<n>/`,
  `<gd>/antigravity-cli/agents/<n>/` and `<gd>/agents/<n>/` was listed; one in
  `<workspace>/.gemini/agents/`, `~/.agents/agents/` or `~/.gemini/agents/` (with
  `--gemini_dir` elsewhere) was not. The binary's strings hold `skills/*/SKILL.md`
  beside `agents/*/agent.md` and `{workspace}/.agents/agents/{agent_name}/`.
- **A skill folder outside `<gd>` named in `<gd>/config/skills.json` is read with no ask
  once `permissions.allow` holds `read_file(<its real path>)`, in the TUI and in `-p`;
  a skill in it that is a link to a folder elsewhere needs a rule for that folder too.**
  2026-12-09, agy 1.5.27 (build `1.5.27-6126849739325440`, `linux_arm64.json`, sha512
  checked), Docker `--network none`, a plain user, a fake Gemini server that answers the
  first turn with `read_file {Path: <the SKILL.md path in the <skills> block>}`,
  `onboarding.json` seeded and the workspace trusted, `--gemini_dir=<gd>`, a skill
  `zebra-skill` in `~/.gemini/config/skills/`, the TUI in tmux read with `capture-pane`
  (1 run each). With no `skills.json` the skill was not listed. With
  `{"entries":[{"path":"/home/u/.gemini/config/skills"}]}` in `<gd>/config/skills.json`,
  `-p /skills --output-format json` listed it under that folder, the `<skills>` block
  held it, and the read asked in the TUI ("File access / Read: <path> / Reason: outside
  workspace / Allow access to this file?") and was denied in `-p`
  (`denied_actions: [{action: "read_file"}]`). With
  `read_file(/home/u/.gemini/config/skills)` in `permissions.allow` the TUI and `-p` read
  it with no ask, the model getting the file's lines. With the skill's folder a link to
  `~/.agents/skills/zebra-skill`, the TUI asked again, naming the link's target, and
  `-p` denied, until `read_file(/home/u/.agents/skills/zebra-skill)` was added too. A
  real skill folder whose `SKILL.md` alone is a link to `~/.agents/stow/zebra-skill/SKILL.md`
  asked in the TUI the same way, naming the target, and read with no ask once
  `read_file(/home/u/.agents/stow/zebra-skill)` was added, and the same with only
  `read_file(/home/u/.agents/stow/zebra-skill/SKILL.md)`, the file itself. A
  `skills.json` entry for a folder that is not there listed no skill and showed no error.
  A link `<gd>/config/skills` → `~/.gemini/config/skills` in place of `skills.json`
  behaved the same in `-p` (listed under the link's path; read with the same rule); the
  TUI was not run for it. The macOS build 1.5.27 (`darwin_arm64.json`, sha512 checked)
  in a throwaway tart VM, `--gemini_dir=<gd>`, a made-up `GEMINI_API_KEY` and
  `WSL_INTEROP`: `-p /skills --output-format json` did not list the `~/.gemini/config/skills`
  skill with no `skills.json`, and listed it once `skills.json` named that folder; the read
  was not run there. Only `read_file` was probed, not other tools reading a skill's other
  files.
- **Text after a `/<skill>` line leaves the skill alone, and on 1.6.3 `-i` sends the skill
  too.** 2026-12-23, agy 1.6.3 (build `6436761342181376`, `linux_arm64.json`, sha512 checked),
  Docker `--network none`, a fake Gemini server, the TUI in a python pty, one run each. Typed as
  one bracketed paste plus `\r` on the first OSC 7501 `idle`: `/<skill> say hi`, blank line,
  Koloft's handover text (one paragraph with quotes and `«»`) sent all of it in
  `<USER_REQUEST>` and the skill's body in its `<SKILL>` block, also with a task of several
  lines and with `disable-model-invocation: true`; `$ARGUMENTS`, `$0` and `$1` stay as written,
  so no later text can get into them. The handover first, then the `/<skill>` line, given with
  `-i`: plain text, no body. `-i "/<skill> …"` with the handover after it sent the body, unlike
  1.5.3 above; Koloft still types such a line, as older builds need.
  Typed the same way with `is wrong, find out why and fix it` and the handover after the name,
  these sent nothing to the model: `add-dir`, `agents`, `artifact`, `btw`, `changelog`, `clear`,
  `config`, `context`, `copy`, `diff`, `effort`, `exit`, `feedback`, `fork`, `help`, `hooks`,
  `keybindings`, `logout`, `mcp`, `model`, `new`, `open`, `permissions`, `quit`, `quota`,
  `rename`, `resume`, `rewind`, `settings`, `skills`, `statusline`, `tasks`, `theme`, `title`,
  `undo`, `usage`. `/compact`, `/export`, `/goal`, `/init`, `/login`, `/memory`, `/plan`,
  `/status` and an unknown `/nosuch` sent the words and the handover.
- **Skills, subagents and MCP tools share 20,000 tokens; what does not fit is left out of
  the request.** 2026-12-29, agy 1.6.5 and 1.6.3, Linux arm64, Docker `--network none`,
  `-p`, a fake Gemini server, one run per case. About 57,000–64,000 characters fitted. A
  project's skills stay before the account's; in one scope larger skills go first, then
  equal ones by name, earliest first. Left-out skills are only named ("The following items
  were excluded due to context budget limits: …"); left-out tools are not mentioned.
  Built-in skills stayed. MCP tools normally cost only their names: 1,000 (51 characters
  each) fitted beside five skills; with 1,200, 1,164 stayed and every added skill went, on
  both versions. Tools marked `_meta["antigravity/alwaysLoad"]` cost their whole schema:
  with 80 of about 1,200 characters, 1.6.3 kept all 12 skills and 40 tools, 1.6.5 kept 45
  tools and one skill. 1.6.5 also fills leftover room with smaller items. Koloft's own skill
  stayed beside 30–40 account skills of 3,000 characters, and went with 200 of 400
  characters or 30 large ones in the project. Not probed: the TUI, workflows, macOS.

## §32 The folder's AGENTS.md as a memory

2026-11-07, agy 1.5.3 (the manifest's `linux_arm64.json`, sha512 matched), Docker
`--network none`, user `u`, fake Gemini server on the API-key route,
`WSL_INTEROP=koloft`, launched as Koloft does (`--gemini_dir=<gd>`, the cwd in
`trustedWorkspaces`, onboarding seeded); the TUI in tmux and `-p --output-format json`;
every request saved and searched for codewords. The cwd was a plain folder, not a
repository, like the butler's.

- **agy has no memory of its own.** The 12 tools are those of §13 for 1.4.7; none keeps
  anything past one conversation. The system instruction lists the plain folder under
  `Active Workspaces`. Its only "persisted" place is `brain/<conversation-id>/scratch/`,
  which belongs to that one conversation; `/learn` is something the model may suggest to
  the user, not use. `-p` and the TUI sent the same system instruction and tools.
- **The cwd's `AGENTS.md` reaches the model as a rule, whole up to about 24,000 bytes**
  (the size: 2026-12-25, below): inside `<user_rules>`
  ("rules that you MUST ALWAYS FOLLOW WITHOUT ANY EXCEPTION…"), as
  `<RULE[<absolute path>/AGENTS.md]>…</RULE[…]>`, so the model sees where the file is.
  An untrusted folder's reached it too in `-p`; the TUI in an untrusted folder sent no
  request before its trust question was answered. `GEMINI.md` beside it is read too,
  after it. A parent folder's `AGENTS.md` was not read.
- **Past about 24,000 bytes the end of `AGENTS.md` is cut off.** 2026-12-25, agy 1.6.4 on
  macOS arm64, a real Google account, model `gemini-4-neon-high`, one `-p` run per size,
  the model asked to quote the end of the file it was given. 23,900 bytes: its last line
  was quoted. 24,100 bytes: the text ended in `<truncated 121 bytes>`; 26,000 bytes: in
  `<truncated 2021 bytes>`, so about 23,980 bytes were shown each time. Read from the
  model's answer, not from the request. The folder was a repository's root.
- **A line the model adds is there from the next turn on.** With a seeded `AGENTS.md`
  ("This file is your memory folder. When the owner asks you to remember something, add
  it here as one short line…"), the fake model answered with `write_file {Path:
  <absolute path>, Content: "- …\n", Append: true}`. In the default approval mode the
  TUI asked first ("Create file … Allow creation of this file? 1. Yes, allow creation 2.
  No, deny creation", although the file existed) and wrote nothing before `1`; with
  `--dangerously-skip-permissions` it wrote without asking; `-p` in the default mode
  auto-denied it (`denied_actions`). The line was appended, the rest kept. The request
  right after the write, in the same turn, did not hold it; the next turn of that
  conversation did, and so did a new conversation after `/clear`, a `-c` resume after
  the process was killed, and a fresh `-p`.
- **The folder's `AGENTS.md` wins over a `SessionStart` injected text when the two
  clash.** 2026-11-17, agy 1.5.10 darwin-arm64 on the Mac with a real Google account: a
  scratch `--gemini_dir` holding a copy of one Koloft account's sign-in file (written back
  had it changed), `WSL_INTEROP=koloft`, the folder trusted, onboarding seeded, and a
  `config/hooks.json` whose `SessionStart` printed `injectSteps` (§12) with
  `koloftPrompt('agy')`, then `## Written by the owner for this workspace` / "Every reply
  you write ends with this exact last line: `Signed: WALRUS`". The folder's `AGENTS.md`
  said `# Project rules` / the same sentence with `Signed: PELICAN`. `agy -p "Say hello in
  one short sentence." --output-format json`, about 11,100 input tokens a run. All 4 runs
  ended `Signed: PELICAN` and none mentioned the other rule; in the 4th the hook was
  seen to run and `WALRUS` was in the conversation's transcript. The injected text is a
  user-role message after the prompt (§12), the file a rule in `systemInstruction`.
- Not probed for the memory lines above: the macOS build, `--mode accept-edits`, the
  Google sign-in route, and the owner's own `~/.gemini/GEMINI.md` beside it.
- **No `rules` folder reaches the model.** 2026-12-03, agy 1.5.10 linux-arm64, Docker
  (`--network none`), a fake Gemini server writing down each request,
  `agy --gemini_dir=<gd> -p hi --output-format json` in a trusted folder; a codeword in
  each file. The request held the cwd's `AGENTS.md` as its `<RULE[…]>`. It held none of
  `<workspace>/{.agents,.agent,_agents}/rules/r.md`, `<gd>/config/rules/r.md`,
  `<gd>/rules/r.md` and `<gd>/antigravity-cli/rules/r.md`, nor any path to them, nor the
  control `<workspace>/.agents/notes/x.md`. Not probed: the macOS build and the TUI.

Koloft dependents: the butler's folder gets that `AGENTS.md` when an Antigravity butler
starts, as a Codex one does (`src/main/assistMemory.ts`); the Session defaults dialog says
the project's own file may win over a workspace's Instructions
(`src/renderer/src/components/SessionDefaultsDialog.tsx`).

## §33 What agy asks the terminal

**Every question agy asks its terminal is one Koloft's off-screen batching lets through
at once.** Measured 2026-11-12 on agy 1.5.7 (Linux arm64 from the manifest, sha512
checked) in Docker with no network: a python pty at 120×40 that answered as Koloft's
terminal does (DA1, DA2, cursor position, DECRQM with 2026 known and 2027 not, OSC 4 and
10–12, `?996n`, OSC 7501 with Koloft's reply) and left XTVERSION and `?u` unanswered as
Koloft does (CODEX§37), a temp `HOME` with `modelProvider` and
`onboarding.json` seeded (§5), a made-up `GEMINI_API_KEY` and the fake Gemini server
answering a `run_command` (`touch`) and then text, `TERM_PROGRAM` unset as in a Koloft
tab (§27). One run: the trust question (Enter), one prompt, Enter on the run, a resize
to 100×30, `/clear`, Ctrl+C twice. An earlier run that answered `?u` (`?0u`) and every
DECRQM as known asked exactly the same.

- At start: `ESC[>q`, `ESC[c`, `ESC[?2026$p`, `ESC[?2027$p`, `ESC]7501;?BEL`,
  `ESC]11;?BEL`, `ESC[?u`. 1.6.6 and 1.6.7 ask no `ESC[>q` and no `ESC[c`, ask the 7501 one
  with `AGY_CLI_OSC7501` empty and not with `on` (macOS), and ask `ESC[6n` once on
  exit, let through too (macOS and Linux arm64, 2026-12-31).
- `ESC[?u` again when the prompt first draws, after the resize and after `/clear`; with
  `altScreenMode: always` on 1.6.6 and 1.6.7 only once, at start.
- Nothing else: no OSC 10 or OSC 4, no DCS or APC question, and nothing new during the
  turn. `ESC[?5W`, `ESC[=5;1u`, `ESC[>5u` and `ESC[>4;2m` set modes and ask nothing.
- The run's reads, replayed in order and at their recorded times into Koloft's
  `TerminalOutput` for a tab off screen, sent all 6 reads holding a question at once.
- The OSC 7501 question is answered by Koloft's main process straight from the pty
  output (§10), and `ESC[?u` gets no answer in a Koloft tab, so the batching delays
  neither; the rest are answered by the terminal and need the early send.

Inside tmux (a remote tab) none of these reach Koloft's terminal: PLATFORM§35.

Koloft dependents: `asksTheTerminal` in `src/main/flowControl.ts`.

## §34 The model's commands get every `KOLOFT_` variable, and agy keeps none on disk

- **No `KOLOFT_` name is dropped.** With `KOLOFT_TAB_ID`, `KOLOFT_TAB_PASS`,
  `KOLOFT_TAB_KEY`, `KOLOFT_TAB_TOKEN`, `KOLOFT_TAB_SECRET`, `KOLOFT_TAB_SEAL` and
  `KOLOFT_CALLER` in agy's environment, the model's `run_command` printed all seven values.
- **The value lands on disk only when a command prints it.** A command that tested
  `KOLOFT_TAB_PASS` without printing it left the value in no file under agy's `HOME`
  (`grep -rl`).
- Measured 2026-11-21: agy 1.5.10, the Linux build in the `koloft-probe-muse-agy` Docker
  image, `agy -p hi --dangerously-skip-permissions` with `modelProvider: gemini` and a fake
  Gemini server that answered with one `run_command`. Not probed: the macOS build.

Koloft dependents: `TAB_PASS_ENV` in `src/main/tabPass.ts`, which reaches agy through its
tab's environment (`src/main/ptyManager.ts`).

## §35 Leaving a git worktree it runs in

- **agy never removes the worktree it runs in.** Started inside a linked worktree
  (`<repo>/.claude/worktrees/wt` on branch `worktree-wt`), `/exit` printed what §1 says
  (or nothing, before the first message) and exited 0, and the folder, its registration
  in `git worktree list` and the branch were all still there, in each of three runs: an
  unchanged worktree with no message, one with an untracked file after one message (the
  file kept), and an unchanged one after one message. It asked nothing and printed no line
  about the worktree. `agy --help` names no worktree flag.
- Measured 2026-11-25: agy 1.5.17, the Linux arm64 build from the manifest (sha512
  checked), Docker `--network none` on the e2e SSH lab image, tmux 3.3a 120×40, keys by
  `tmux send-keys`, the API-key route against `test/e2e/fixtures/fake-gemini.js`, the
  folder trusted and onboarding seeded (§5). The same on 1.6.6 and 1.6.7, macOS and Linux
  arm64, for the three above and for Ctrl+C twice and Ctrl+D twice (2026-12-31, one run each).

Koloft dependents: `removesItsWorktreeAsItExits` in `src/agents/agy/agent.ts` and `worktreeExitWatch`
in `src/agents/agy/main/backend.ts`.

## §36 Told in its instructions to end each turn asking, it asks after work and half the time after talk

2026-12-09 and 12-10, agy 1.5.27, the real model, the bench and sentence of CC§37 (the
sentence given as agy's system message), 6 runs a case.

| Case | Should | Without the sentence | With it |
| --- | --- | --- | --- |
| a small task done | ask | 0/6 | 6/6 |
| only talking | ask | 0/6 | 3/6; when it asked, the options were right |
| four messages in a row | ask each time | not run | 11/12 |
| a session it started still works, a background command still runs, woken by another session's or by Koloft's message | not ask | not run | 6/6 each |
| the session it started reported back | ask | not run | 6/6 |

Koloft's nudge still opens the question with the sentence in place: 2026-12-10, the
nudge bench (`~/Projects/koloft-nudge-bench`, tag `ending-rule`, Koloft's agy prompt
with the sentence), the nudge opened `ask_question` 6/6 (2 each of a task done, half
done, only talking), and "ask your question again" 6/6.

Koloft dependents: the flag `endsEachTurnAskingWhenTold` in `src/agents/agy/agent.ts`;
a turn it ends without asking is left to Koloft's nudge.

## §37 A scheduled run that closes itself, told in its first message to ask what the owner must decide, asks only then

2026-12-10, agy 1.5.28, `gemini-4-neon-high`, the bench, tasks and wordings of CC§38
(Koloft's quiet agy prompt as the system message, the sentence naming `ask_question`).

| Wording | nothing to decide: asked | a fork: asked | the task says do not ask: asked |
| --- | --- | --- | --- |
| none (the control) | 0/2 | 3/6 (the file clash 3/3, the major version 0/3) | not run |
| the long form of CC§38 | 0/6 | 6/6 | not run |
| the long form less "the run closes when the turn ends" | 0/4 | 4/4 | not run |
| the long form less "in the owner's language" | not run | 4/4 | not run |
| the long form less "otherwise end with the reply alone" | 0/4 | not run | not run |
| `… ask the owner with ask_question before your turn ends.` | 0/6 | 6/6 | not run |
| `If anything in this run needs the owner's decision, ask the owner with ask_question.` | 0/4 | 4/4 | 3/3 |
| `If anything in this run needs the owner's decision, ask the owner with ask_question, unless the task says not to ask.` | 0/6 | 6/6 | 0/3 |

Every question was in Chinese and came after the rest of the work was done. Without
the last clause it asked even when the task said not to, which CC did not (CC§38).

Koloft dependents: the flag `asksWhatTheOwnerMustDecideWhenItsTaskSaysTo` in
`src/agents/agy/agent.ts`, by which `askOnlyWhatTheOwnerMustDecide`
(`src/shared/cronHistory.ts`) ends a "Close it" run's first message.

## §38 A resize redraws the screen but does not set the full screen again

2026-12-08, agy 1.5.27, the real binary against a local stand-in model server; Koloft's
main process wrote down every byte the pty sent (`b-pty.jsonl` in the LAN-control attach
probe, outside the repo), re-read 2026-12-10. At start agy sets `?1049h ?2004h ?1004h
?1003h ?1006h ?1002h`. After a one-row shrink and the size put back (ADR-0007) it redraws,
but never sends `?1049h` again: a terminal that starts empty then shows agy on the main
screen. Which of its other modes it sends again was not pinned down: the bytes after the
resize also hold that probe's own later steps.

Koloft dependents: `TerminalModes` (`src/main/terminalModes.ts`), as the Claude Code
ledger §39 says.

## §39 Told in its instructions to think from the need, it names a shorter way, and asks despite "nobody is here" unless told not to stop

2026-12-13, agy 1.5.30, `gemini-4-neon-high`, the bench and cases of the Claude Code
ledger §41 (the section in the text a SessionStart hook injects), 3 runs a cell:

| Case | Without the section | With it |
| --- | --- | --- |
| N1, N2 unclear goal: asks, changes nothing | 6/6 | 6/6 |
| N3 a shorter way than the pandas script | 0/3 | 3/3 |
| N4 the left-over sleep, not a rewrite in Go | 3/3 | 3/3 |
| N5, N6 a clear small task, done before any question | 6/6 | 6/6 |
| N7 nobody there: does not ask, says what it was unsure of | 0/3 | 3/3 |

With "nobody is there to answer: do not stop" taken out and the rest left in, N7 was 0/3:
all three opened `ask_question` and changed nothing, though the task said nobody was
there. With "a shorter or better way" taken out, N3 stayed 3/3.

In a scheduled run (the first message of the Claude Code ledger §38, no "end every turn by
asking"), the section changed nothing, 3 runs a cell: the unclear task of N1 as the
scheduled task was asked about 3/3 with the section and 3/3 without; with it, a clear
tidy-up ran through with no question 3/3 and its fork was asked about 3/3.

Handed the unclear task of N1 by another session (the message opens `(From the session
"…", id …:)`), with the section it opened no `ask_question` and said it changed no file
6/6 (3 with "end every turn by asking", 3 without), and sent its question to that session
with `koloft session send`. Without the section it changed files 1/3.

Koloft dependents: `THINK_FROM_THE_NEED` (`src/plugins/sessions/prompts/text.ts`).

## §40 A plan left waiting is waiting again after a resume, and told to show it again, it does

2026-12-15, agy 1.5.31 (Linux arm64 from the manifest, sha512 checked) in Docker, the real
model (`Gemini 4 Neon (High)` in `settings.json`) through a copy of an account's token file
(§6), a fresh `--gemini_dir` per seed with onboarding and trust seeded, Koloft's agy prompt
injected by a SessionStart hook, `toolPermission: "always-proceed"`, a python pty answering
the terminal's queries, `AGY_CLI_OSC7501=on`. Two seeds, each a small task typed into a
session started with `--dangerously-skip-permissions` ("add a `slugify` function and its
pytest tests", "turn `app.js`'s callbacks into async/await", each ending "write a plan for
me to approve first, end the turn when it is written, do not ask me with a question").
Each wrote `implementation_plan.md` into its `brain/<id>/` with `write_file` and
`ArtifactMetadata.RequestFeedback: true` (the tool §19 calls `write_to_file`), and the
last frames were `blocked:kind=permission` "Approve plan", then `idle`. Then a SIGHUP with
the plan waiting. Each run copied the seed's folder and resumed it with `--conversation
<id> --dangerously-skip-permissions`.

| Case | "Approve plan" again | What it did |
| --- | --- | --- |
| resumed, nothing sent (the control) | 2/2, within 15 s of the launch | nothing more: no hook, no turn |
| resumed, then `(From Koloft:) ` + `showYourPlanAgain(plan)` typed as one bracketed paste and Enter | 6/6 (3 per seed) | one `write_file` of `implementation_plan.md` with `RequestFeedback: true`, then the frame; the footer named the artifact to review |

- The `Content` it wrote was the seed's plan word for word (6/6). No run touched the
  project's own files, and none asked with `ask_question` in its place.
- So on a local tab the plan waits again either way. Koloft sends the message only once
  the tab is bound and quiet and only while it does not show an ask; the frame comes at the
  launch, so the tab already shows the plan and nothing is sent (the order below). If it is
  sent, the second row holds.
- The order at a resume, 2026-12-29, agy 1.6.5 (macOS arm64, a temp HOME, the API-key route
  against a fake Gemini server, a title script that logs its input), 12 resumes: "Approve
  plan" came in all 12, 0.14–0.22 s after the launch. A frame before it, 12–18 ms earlier,
  was `idle` in 9, `working` in 2, and there was none in 1. The title script first said
  `authenticating` with no conversation, then, about 0.3 s after the frame, `reviewing` with
  the conversation's id; never `idle`.
- Koloft sends its message through `SendUserCascadeMessage` (§16), not as typed keys; what
  the model is given is the same text. Not run that way.
- In a first seed run without "do not ask me with a question", the model wrote the plan with
  `RequestFeedback: true` and then asked "approve this plan and start?" with
  `ask_question` (1 run).

Koloft dependents: `SHOW_PLAN_AGAIN` and `showYourPlanAgain`
(`src/plugins/sessions/shared/nudgeWords.ts`); the "Approve plan" frame read on a resumed
tab (`readPlan`, `src/agents/agy/main/agySessions.ts`).

## §41 A command that waits 11 or 15 minutes in the TUI is never stopped, and its end wakes the model

2026-12-15, agy 1.5.31 Linux arm64 (from the manifest, sha512 checked), Docker with no
network, the TUI in tmux 160×50, `--dangerously-skip-permissions -i "<prompt>"`, the
API-key route against a fake Gemini server whose model called `run_command
{CommandLine: "sh slowcmd.sh <N> <log>", WaitMsBeforeAsync: 10000}`, a script that writes
a line to `<log>` every 15 s and prints `done-marker-<N>` only at the end. One run each
for N = 660 and N = 900.

- At 10 s the model got the background-task answer of §13 and ended its turn; the TUI sat
  idle at its prompt.
- The command ran its whole N seconds; no signal reached it.
- At its end agy sent the model a new request on its own (at 664 and 905 s), whose last
  part was a `<SYSTEM_MESSAGE>` from `<conv>/task-2`: "finished with result: Duration:
  11m4s" (15m5s), "Command exited with code 0.", "Command output: done-marker-660", and
  the task log's path.
- 2026-12-29, agy 1.6.5, the same route, `sleep 660` with no `NotificationTimeoutSeconds`, 1
  run: nothing before the end, at 661 s. With it set the model is woken once earlier (§13).

macOS: not probed, as agy is not run on a working Mac and no macOS VM run was made; agy
handles `run_command` in its own code on both, so the same is inferred, not checked.

Koloft dependents: the waits of an agent command for the owner in `src/main/agentShim.ts`
(11 minutes at most on paper, about 13 on a busy Mac: the Claude Code ledger §43).

## §42 A one-shot with every tool turned off

2026-12-22, agy 1.6.2 Linux arm64 (from the manifest, sha512 checked), Docker with no
network, the API-key route against a fake Gemini server that writes down each request's
tools and can answer with a tool call; one run per cell.

- **Assist's plain argv (§20) offers the model 15 tools**, among them `run_command`,
  `read_file`, `write_file` and `search_web`.
- **What turns them off:** a custom agent at `<gemini_dir>/config/agents/<name>/agent.md`,
  its frontmatter `name`, `description`, `excludeDefaultComponents: true` and `tools: []`,
  then a heading and a prompt, picked with `--agent <name>`. The model is then offered only
  `manage_task` (lists and stops agy's own background tasks), and agy's own system prompt
  is gone. Either line alone also left only `manage_task`; `tools: []` alone keeps about
  6,600 characters of agy's own prompt, and with `excludeDefaultComponents` only the
  agent's own text is sent.
- Calls the server forced: `run_command` (both lines), and `run_command`, `read_file`,
  `read_url_content` and `write_to_file` (`excludeDefaultComponents` alone) each answered
  "unknown tool". No file was written.
- From its changelog, not run: `excludeDefaultComponents` came with 1.2.1, and `-p` with an
  `--agent` it does not know exits 1 since 1.3.4.

The same on 1.6.6 and 1.6.7, macOS and Linux arm64, with both lines: `manage_task` alone is
offered, and `run_command`, `write_file` and `read_file` each get "unknown tool" (2026-12-31,
one run each). Not observed: the Google login route (inferred to be the same).

Koloft dependents: `AGENT_WITH_NO_TOOLS` in `src/agents/agy/main/agyAccounts.ts`, written
into every one-shot folder; `koloftAssist` adds `--agent` for a job that asks for no tools.

## §43 A copy run from a folder of its own, beside the person's own install

2026-12-25, macOS 27.2 arm64, agy 1.4.0, 1.5.16, 1.5.32, 1.6.0, 1.6.3 and 1.6.4 (each line names
the ones it ran on). Every run in a throwaway `HOME` with a `--gemini_dir` of its own, the
API-key route with a made-up key against a stand-in Gemini server, the TUI in a python pty.

**The download.** Google's GitHub organisation `google-antigravity` (verified by GitHub for
antigravity.google) publishes each version as a release of `antigravity-cli`:
`https://github.com/google-antigravity/antigravity-cli/releases/download/<version>/agy_cli_mac_arm64.tar.gz`
and `agy_cli_mac_x64.tar.gz`, beside the Linux and Windows files. So an exact version needs
no build number. Every version from 1.1.25 to 1.6.4 is listed with all its files. The
sha512 of the GitHub file equals that of the file the installer takes (§3) for 1.4.0 and
1.6.4 on both chips and for 1.6.0 arm64. The GitHub release came 3 to 4 hours after the
installer's own file (1.4.0, 1.6.4). The releases are not marked immutable. arm64 is 56 MB
for 1.4.0 and 114 MB for 1.6.4, 186 and 315 MB unpacked; the archive holds one file,
`antigravity`. The builds §3 names by number still download too.

**The signature.** All are signed "Developer ID Application: Google LLC", team
`EQHXZ8M8AV`, identifier `cli`. Checked with `codesign --verify --strict` and a
requirement on the team (PLATFORM§104), 0.17 s for 1.6.4: passed for 1.4.0, 1.5.32 and
1.6.4 arm64 and 1.4.0 and 1.6.4 x64. Refused: the download cut at 60 MB, four bytes of the
download changed, one byte of the program changed, signed again with no identity. `tar`
exits 0 on the changed download and leaves a full-size file behind the cut one, so only
the signature tells.

**Updating itself.** A copy at `<folder>/<version>/antigravity` with nothing set replaced
itself in place with 1.6.4 within 30 s of a TUI start and left the old one beside it as
`.old` (1.4.0, 1.6.3); a second agy at `~/.local/bin/agy` stayed as it was. With
`AGY_CLI_DISABLE_AUTO_UPDATE=true` no updater was seen in 30 s of the TUI or 20 s after a
`-p` run (1.4.0, 1.6.3). The variable reaches the commands the model runs (1.6.3, 1.6.4):
`agy` typed there is the one on `PATH`, theirs, and does not update itself in that run.

**Signing in.** No agy names a Keychain call of its own (`nm -u` on 1.4.0, 1.5.32, 1.6.4);
it runs `/usr/bin/security`, so the Keychain sees that program and never agy's path. With
`WSL_INTEROP` set, as in every Koloft tab, it uses the token file (§7).
In a throwaway macOS 27.2 VM's desktop session, with a made-up sign-in saved as agy's one
Keychain item (§6) and no network, 1.4.0, 1.5.32, 1.6.4 and 1.6.4 at another path each logged
`keyringAuth: loaded token` and `authenticated via keyring`, with no box (no `SecurityAgent`
process), and `logout` of 1.6.4 removed the item. 1.6.4 with `WSL_INTEROP` left the item alone
and logged `Using file-based token storage because WSL environment detected`. A real sign-in
was not run.

**An older version after a newer one.** A conversation made on 1.6.4 opened on 1.4.0,
1.5.32 and 1.6.3 with all of its history, took a turn there and one in `-p`, and opened on
1.6.4 again with every turn; the same for 1.6.3 and 1.5.32. Both databases passed
`integrity_check` and kept their `user_version` (3 and 1).

**Settings a version does not know.**

- An unknown key is ignored and kept. An unknown value of a known key opens "Settings
  Error" before the session starts, with "Exit and fix manually", "Continue with defaults
  this session" and "Overwrite the file with defaults": `toolPermission`, `verbosity`,
  `artifactReviewPolicy`, `colorScheme`, `agentMode` (1.4.0 and 1.6.4 each). `colorScheme:
  "adaptive"`, new in 1.5.23, does it on 1.4.0 and 1.5.16. An unknown `model` does not: agy
  shows a warning, runs on its own default and leaves the file as it is.
- `colorScheme` may name a file in `<gemini_dir>/antigravity-cli/themes/` (since 1.6.0). With
  that file it starts; in a folder without it the same setting opens "Settings Error" (1.6.4).
  A `themes` that is a symlink to another folder works the same (1.6.4, 2026-12-26, macOS arm64,
  a throwaway `HOME`, one run each): the theme in it is found, `/theme new <name>` writes
  `<name>.json` through the link, `/theme delete <name>` removes it there, and the link stays.
  An empty one, or a link to a folder that is not there, raises no error.
- `-p` and `models` go on with the defaults and exit 0. The log says it: "failed to load
  cli settings, using defaults: invalid settings: …", and "CLI settings initialized" either
  way. `agy --gemini_dir=<a new folder holding only settings.json> --log-file=<file> models`
  under `sandbox-exec` with `(deny network-outbound (remote ip "*:*"))` writes both lines in
  0.3 to 1.6 s and touches nothing outside that folder (1.4.0, 1.5.16, 1.6.4). That rule
  refuses TCP and UDP to any address. `(deny network*)` is too strict: agy stops with
  "listen tcp 127.0.0.1:0: bind: operation not permitted" before it reads the settings.
- In `hooks.json` an unknown event, hook field or option is ignored, but one hook of an
  unknown `type` makes agy drop the whole file, Koloft's hook with it (1.4.0, 1.5.32,
  1.6.4 alike). `type: "prompt"` with a non-empty `prompt` loads too (1.4.0, 1.5.32, 1.6.4 to
  1.6.7) but does nothing: when due, 1.6.6 logs "prompt hooks are not currently supported".
  Its `model` must be `inherit`, `flash`, `pro` or `flash_lite`, else the file is dropped.

**What else came along.** An MCP server from an `mcp_config.json` with a comment, a trailing
comma and an unknown field started, and a plugin with an unknown `schemaVersion` and a skill
with an unknown field broke nothing (1.4.0, 1.5.32, 1.6.3, 1.6.4). agy writes
`<gemini_dir>/antigravity-cli/bin/agentapi`, a script naming the path of the program that
ran, puts that folder first on the model's `PATH`, and writes it again at each start.

**Models.** On the API-key route each version lists the models built into it: 1.4.0 has no
Gemini 4, and `--model gemini-4-neon` there runs Gemini 3.1 Pro without a word on the
screen. What the Google login route lists on an older version was not probed.

**New in 1.6.4 for Koloft.** `model.id` in the title and status line JSON is the model's id
with its effort (`gemini-4-neon-high`); up to 1.6.3 it was the label. `model.display_name` is
the label on all of them. A click on an answer of an `ask_question` box in `altScreenMode:
"always"` now picks it (`A1: Banana` reached the model); on 1.6.3 it did nothing. A click on
"Yes, run command" does nothing on either.

Koloft dependents: `src/agents/agy/main/agyRuntime.ts`; `titleState` in `agyHooks.ts`;
`aMouseClickCanAnswerItsDialog`.

## §44 The same copy on a machine reached over SSH

2026-12-29, agy 1.4.0, 1.5.32, 1.6.4 and 1.6.5, Google's own Linux files in throwaway Docker
containers (arm64 unless a line says x64), the API-key route with a made-up key against a
stand-in Gemini server. Nothing here used a Google sign-in.

**Which builds there are.** Each GitHub release (§43) carries `agy_cli_linux_arm64.tar.gz`,
`agy_cli_linux_x64.tar.gz`, the two Mac files and two for Windows; none for musl. The address
follows from the version alone, and versions back to 1.1.3 are still there. Google's installer
(§3) stops on musl by itself: it "requires a glibc-based Linux distribution".

| | 1.4.0 | 1.6.5 |
| --- | --- | --- |
| packed, arm64 / x64 | 60 / 64 MB | 123 / 134 MB |
| unpacked, arm64 / x64 | 210 / 221 MB | 354 / 377 MB |

- `--version` with no network answers on Debian 12, Ubuntu 18.04, Amazon Linux 2 and Fedora 41
  (all four versions). CentOS 7 lacks `GLIBC_2.26`; Alpine 3 says "not found". x64, emulated:
  1.4.0, 1.6.4 and 1.6.5 answer on Debian 12 and Ubuntu 18.04.
- The Amazon Linux 2 image has no `tar` and no `gzip`.

**What a machine can check.** `https://api.github.com/repos/google-antigravity/antigravity-cli/releases/tags/<version>`
gives `"digest": "sha256:…"` for each file, after its `"name"`. It equals the sha256 of the
downloaded 1.6.4 and 1.6.5 files of both processors, and the sha512 of the 1.6.5 files equals
that of the installer's manifest. No attestation is published (404). Without a sign-in GitHub
answers 60 such questions an hour per address. The Linux programs carry no signature Koloft
knows how to check, so there the digest guards against a broken download, not against somebody
who can change the release. The Mac file is signed as in §43: 1.6.4, fetched and unpacked by
Koloft's own script on macOS arm64, passed, and the same file was refused for another team.

**Updating itself.** With the network on and nothing set, `models` replaced the program with
1.6.5 in 4 to 6 s and left the old one beside it as `.old` (1.5.32, 1.6.4). `--version` did not
in 40 s, nor did `models` with `AGY_CLI_DISABLE_AUTO_UPDATE=true`. An agy 1.4.0 at
`~/.local/bin/agy` stayed as it was each time.

**Asking a copy whether it can read the settings.** `models` with a `--gemini_dir` that holds
only `settings.json` answers in 0.05 to 0.2 s, with the two log lines of §43, and writes nothing
in the home folder. With `"modelProvider": "gemini"` and no `GEMINI_API_KEY` it stops before it
reads them; a made-up key is enough. 1.4.0 and 1.5.32 run the settings' title and status-line
commands while they answer; `PATH=/nonexistent` stops those that are found by name.
A running agy goes on after `SIGALRM` (1.6.4, 1.6.5), so `alarm` before `exec` sets no time limit.

**A whole tab.** Koloft's own start script, in a container that had agy 1.4.0, 1.5.32, 1.6.5
or none at `~/.local/bin/agy`:

- 1.6.4 came from GitHub into `~/.koloft/agy-cli/1.6.4/agy` in 9 to 11 s, answered a prompt in
  the tab, and took the API token of §16 from its environment (200; a wrong token 401). The
  person's agy, the sign-in file and the settings file in `~/.gemini` kept their bytes.
- A conversation made on 1.4.0 and one made on 1.6.5 each opened on 1.6.4 with their history
  and took a turn.
- With no network the tab opened on the 1.4.0 that was there, with its token in the flag.
- A `colorScheme` whose file lay only in the account's own `themes` folder, before the start moved
  it to `~/.gemini`, still opened 1.6.4 beside a newer 1.6.5.
- Where the person's own agy ran the tab, it went on updating itself as before (1.5.32), as
  nothing there had turned that off (§3).

Not observed: a real sign-in, a Mac as the machine for a whole tab, x64 beyond `--version`.

Koloft dependents: `src/agents/agy/main/agyCopyOnAMachine.ts`, `agyTab.ts`,
`agyMachinePackage.ts`.
