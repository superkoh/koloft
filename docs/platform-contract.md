# Platform contract ledger

Measured facts about the platforms Koloft runs on or talks to — Electron, Chromium,
Node, macOS, git, the shell, GitHub — that Koloft depends on and that **reading
Koloft's own code cannot reveal**. Claude Code and Codex have their own ledgers. Each
entry says how it was established; a disproven entry is corrected in place, never kept
for history. Code cites a section with a `// PLATFORM§N` marker.

**How to read "how established"**: a bullet that names no date, version or method is
inferred, not checked. "Measured", "seen" or "read in" with no date names only the
method. A recheck adds its date, version and command to the bullet.

## §1 macOS: the environment of an app opened from Finder

- A packaged app opened from Finder or the Dock gets launchd's short environment, not
  the user's shell one. PATH is only `/usr/bin:/bin:/usr/sbin:/sbin`. `/usr/bin/git` is
  always on it, but on a Mac without the Xcode Command Line Tools it is only a stub that
  fails or offers an install dialog (inferred, not checked). Homebrew tools like `gh`,
  and a `claude` found on a developer's PATH, are not found at all (ENOENT, the "no such
  file" error). Either kind of failure shows no error in the app. Without the tools,
  `xcode-select -p` exits non-zero, and `xcode-select --install` opens Apple's own
  install dialog and returns at once (both inferred, not checked: every Mac this was
  developed on has the tools).
- Since Claude Code 2.1.309, claude itself refuses to run a `git` that resolves to
  exactly `/usr/bin/git` when `DEVELOPER_DIR` is unset, `/Library/Developer/CommandLineTools`
  and `/var/db/xcode_select_link` are missing and no `/Applications/Xcode*.app` exists,
  and prints `git is not installed on this Mac. To install it, run xcode-select
  --install, then try again.` (exit 127) instead (`strings` of the 2.1.309 binary,
  2026-10-23, not run; the changelog's fix for the "Install Command Line Developer
  Tools" dialog opening at every start). In a Koloft tab the bundled git is first on PATH
  whenever Koloft found git missing, so claude finds that one and this check does not
  fire (inferred, not checked on a Mac without the tools).
- **A git only the login shell's PATH holds** (nix's `~/.nix-profile/bin`, pkgsrc's
  `/opt/pkg/bin`, asdf's and mise's shim folders) is not on the app's PATH at launch.
  Some of them are not git: an asdf shim is a script starting `#!/usr/bin/env bash` that
  runs `asdf exec git` (asdf `internal/shims/shims.go`), and a mise shim on macOS is a
  link to the `mise` program itself, or a script starting `#!/bin/sh` in its `file` mode
  (mise `src/shims.rs`); both look git up again on PATH, so handing git to one can come
  back to Koloft's own. nixpkgs' `bin/git` is git's own program behind links into
  `/nix/store` — its wrappers touch only helpers under `libexec/git-core` (nixpkgs
  `pkgs/by-name/gi/git/package.nix`). (2026-10-28, read from each project's source on
  its main branch, not run on a Mac with nix, asdf or mise.) The program Koloft ships,
  copied elsewhere and run without the launcher's `GIT_EXEC_PATH`, prints
  `//libexec/git-core` for `--exec-path` (2026-10-28, macOS 27.0, git 2.53.0).
- No locale is set either, so a shell started from the app runs in the C locale: CJK
  text is garbled and wcwidth counts a wide character as 1 cell, which breaks the
  layout of Claude Code's TUI (text user interface).
- **`SSH_AUTH_SOCK` is launchd's own agent**, not one a shell rc file exports (gpg-agent,
  a YubiKey, 1Password set through the environment). An `ssh` the app runs itself sees
  neither that agent nor a Homebrew tool a `ProxyCommand` calls: ssh runs the
  `ProxyCommand` through `$SHELL -c` with the app's PATH, which printed
  `zsh:1: command not found: brew`. (2026-09-29, macOS 27.0: `ps eww` on the installed
  Koloft showed `PATH=/usr/bin:/bin:/usr/sbin:/sbin` and
  `SSH_AUTH_SOCK=/var/run/com.apple.launchd.…/Listeners`; the ProxyCommand line came
  from `/usr/bin/ssh` run with that PATH.)

## §2 Shells: login shells, PATH order, bash, and OSC 7

- **A login shell moves the system folders to the front.** On macOS a login shell runs
  `path_helper`, which puts the folders listed in `/etc/paths` (`/usr/local/bin`,
  `/usr/bin`, …) ahead of the PATH the parent handed it. A fake binary (for example a
  test's fake `open`) placed early on the inherited PATH loses to the real `/usr/bin`
  one inside a session pty, unless its folder is put first again after the rc files
  have run. (2026-09-24, macOS 27.0: `PATH=/fakebin:/usr/bin:/bin zsh -lc` printed
  `/usr/local/bin` as the first entry, the first line of `/etc/paths`.)
- **A `ZDOTDIR` wrapper puts a folder first again after `path_helper`.** zsh reads its
  dotfiles from `$ZDOTDIR` instead of `$HOME`, and `/etc/zprofile` (where `path_helper`
  runs) is read before `$ZDOTDIR/.zprofile`. A wrapper folder whose `.zshenv`,
  `.zprofile`, `.zshrc` and `.zlogin` each source the user's own file of the same name
  and whose `.zprofile` then prepends a folder to `PATH` makes that folder win in
  `zsh -lc`, with the user's own `PATH` additions kept. (2026-09-25, macOS 27.0, zsh:
  `command -v open` printed the wrapper's `open`; `command -v codex` still printed
  `~/.local/bin/codex`, which the user's `~/.zprofile` adds.)
- **A `~/.zshenv` that sets `ZDOTDIR` takes zsh past such a wrapper.** zsh reads each
  later dotfile from whatever `ZDOTDIR` holds at that moment, so a user `~/.zshenv`
  (sourced by the wrapper's `.zshenv`) that says `ZDOTDIR=~/.config/zsh` sends zsh to
  `~/.config/zsh/.zprofile`, and the folder is never put first. The wrapper holds when
  each of its files, `.zshenv` included, first gives `ZDOTDIR` the value zsh itself would
  have there (the user's folder, or unset), sources `${ZDOTDIR:-$HOME}/<file>`,
  remembers what that file left in `ZDOTDIR`, and then exports `ZDOTDIR` back to what it
  held when the file began: itself when zsh read the file, or the folder of another
  wrapper that sourced it as the user's (a wrapper exporting itself there sends zsh's
  next file to it, past the other wrapper's own). So
  `ZDOTDIR="${ZDOTDIR:-$HOME/.config/zsh}"` and `unset ZDOTDIR` in `~/.zshenv` both
  lead on to the files zsh would read. A user `.zlogin` or `.zshrc` can rebuild `PATH`
  after `.zprofile`, so the wrapper puts the folder first again at the end of each of
  the three (`path=(<folder> ${path:#<folder>})`, which also drops the earlier copy),
  only when zsh read the file itself.
  (2026-11-15, macOS 27.0 zsh 5.9, in real Codex turns, CODEX§12, and
  `codexOpenShim.test.ts`.)
- **`BASH_ENV` puts a folder first again in `bash -lc`.** A login bash reads
  `/etc/profile` (where `path_helper` runs), then the first of `~/.bash_profile`,
  `~/.bash_login`, `~/.profile`, and only then the file `BASH_ENV` names, so a folder
  that file prepends wins and the user's profile still runs. macOS's own `/bin/bash`
  3.2.57 reads `BASH_ENV` in `bash -c` too, except when its stdin is a socket: then it
  takes bash's "started by sshd" branch, sources `~/.bashrc` and skips `BASH_ENV`.
  Node's `spawnSync` pipes on macOS count as a socket; with `stdio: ['ignore', …]` the
  same `bash -c` read `BASH_ENV`. (2026-11-15, macOS 27.0, a scratch node script.)
- **macOS's own bash can miss a `BASH_ENV` file whose path ends in a backslash.** It seems
  to read on past the end of such a path (inferred from what it prints): with a path of 111
  characters, `bash -lc` skipped the file in 6 of 300 runs, wrote `bad substitution: no
  closing` and random bytes, and still ended with 0 within 15 ms. The other 32 lengths from
  88 to 120, and the same file without the backslash, had no miss in 300 and 1,000 runs. How
  busy the Mac is plays no part. Koloft's own file escapes that backslash, and read the
  user's file in 400 of 400 runs. (2026-12-28, macOS 27.2, bash 3.2.57, scratch node
  scripts and `codexOpenShim.test.ts`.)
- **`zsh -lc` skips `~/.zshrc`** (a login shell that is not interactive), so a
  `command -v` run through it can miss a tool that every interactive session finds.
  Only `zsh -l -i` loads the user's full profile. (2026-09-24, macOS 27.0, zsh with a
  scratch `ZDOTDIR` whose `.zshrc` sets a variable: `-lc` did not see it, `-l -i -c`
  did.)
- **Apple Terminal's OSC 7.** With `TERM_PROGRAM=Apple_Terminal`, macOS `/etc/zshrc`
  sources `/etc/zshrc_Apple_Terminal` (bash does the same through
  `/etc/bashrc_Apple_Terminal`). Its precmd hook writes
  `ESC ] 7; file://<host><percent-encoded path>` (ended by BEL or `ESC \`) at every
  prompt and `cd`. The path encodes every character except `[/._~A-Za-z0-9-]`, but the
  host is put in unencoded, so it can hold spaces and an apostrophe ("Ada's MacBook
  Pro"). The same script's per-session history block (`~/.zsh_sessions`) turns on only
  when `TERM_SESSION_ID` is set, and Terminal.app, iTerm and VS Code all set it, so an
  inherited value turns it on. node-pty reports nothing on `cd`, so OSC 7 is the only
  way to follow a plain shell's folder. (Format seen on a real pty; no date or macOS
  version.)
- **A shell's line editor says when it starts reading.** zsh, bash 5 and fish write
  `ESC [ ? 2004 h` (bracketed paste on) the moment their line editor starts waiting for a
  line, after every rc file has run; macOS's own `/bin/bash` 3.2 writes none, but its
  readline writes `ESC [ ? 1034 h` (meta key on, from the `xterm-256color` terminfo) at
  the same moment. For zsh and bash it came out exactly when the tty left canonical mode
  (`ICANON` off, read with `tcgetattr` on the pty master every 3 ms); fish leaves
  canonical mode earlier, to read the terminal's answers to its queries, and writes the
  signal once its prompt is drawn. fish 4 first asks the terminal `ESC [ 0 c` and shows
  no prompt — and runs no typed line — until it is answered (the probe answered
  `ESC [ ? 1 ; 2 c`, as xterm.js does). A short line typed before the prompt is not
  lost: one written 0.3 s into a `.zshrc` / `.bash_profile` / `config.fish` that sleeps
  3 s still ran once the prompt came. Two short lines written together at the signal —
  the PATH line ending in `clear`, then the launch line — both ran in order.
  powerlevel10k's instant prompt writes the signal at the top of `.zshrc`, before the
  rest of it runs; two short lines written then, with 2 s of `.zshrc` still to go, both
  ran in order once zsh's own prompt came.
- **A line typed while the rc files still run comes back as its exact text and CR LF.**
  Two lines written together (`export …; clear` CR, `printf …; echo …` CR) 1.6 s into a
  `.zshrc` or `.bash_profile` that was still running came back at once as each line's
  exact bytes followed by `\r\n`, with no colour or cursor codes, before the shell read
  them; text the rc printed later followed after them. An rc line left unfinished
  (`printf 'Loading...'`) got the first typed line glued onto its end. `/bin/sh` (bash
  3.2) that had reached its prompt instead wrote `ESC [ ? 1034 h`, then its prompt,
  then drew the typed line itself. (2026-12-18, macOS 27.2, Python `pty` probe with a scratch HOME:
  `/bin/zsh` 5.9, `/bin/bash` and `/bin/sh` 3.2.57.)
- **A busy tty keeps at most 1023 bytes of a typed line.** While the tty is in canonical
  mode — the rc files are still running, or the line before is still running — a line
  of 1023 bytes before its Enter ran, and one of 1024 was lost with everything after
  it (macOS `MAX_CANON` is 1024). Typed while the line editor reads, a 1.5 KB line ran.
  A remote tab's launch line is about 2.2 KB and its shell line about 1.3 KB, so such a
  line is written to a file and the typed line is `. '<file>'`; that ran after a 3 s
  `.zshrc` and after powerlevel10k's early signal alike.
  (2026-10-09, Python `pty` probe, macOS 27.0.1 `/bin/zsh` 5.9, for both bullets; also
  `/bin/bash` 3.2.57 and fish 4.9.3 (the release's macOS app) for the first; Ubuntu
  24.04 in Docker: fish 3.7.0 and 4.9.3, bash 5.2.21, zsh 5.9; powerlevel10k `master`
  of that day.)
- **Keys written right behind the launch line reach the program it starts, except a
  signal key.** At zsh's signal, one write of `export …; clear` CR, `exec <program>` CR
  and then `hello` CR: the program, which turned raw mode on 1 s after it started
  (`TCSADRAIN`; which mode libuv uses is not checked), read `hello\r` whole. With the CR written 0.3 s later
  instead, while the program was still in canonical mode, it read `hello\n` (`ICRNL`).
  A Ctrl+C written behind the two lines threw the queued `exec` line away and left
  zsh at its prompt, so the program never started; a Ctrl+Z or Ctrl+\ there reached
  the program as a byte. (2026-11-01, Python `pty` probe,
  macOS 27.0 `/bin/zsh` 5.9 with an empty `.zshrc`; raw mode set with `TCSAFLUSH`
  instead threw the queued keys away.)
- **zsh and bash turn bracketed paste off as they take each typed line.** Two lines
  written together at the signal (`export …; clear` CR, `exec <agent>` CR) came back as
  `?2004l`, the shell's next prompt with `?2004h`, `?2004l`, and then the agent's own
  `?2004h` (2026-11-08, a python `pty`: macOS 27.0 `/bin/zsh` 5.9 with Claude Code
  2.1.319 and Codex 0.166.0 as the agent; Debian's bash 5 in Docker with Muse Code
  1.4.11).
- **bash `$!` and the subshell fold.** After `( … ) &`, `$!` is the subshell's pid. Bash
  folds the subshell into its last command only when that command stands alone; a
  `umask` before it prevents the fold. Without `exec`, killing `$!` kills only the
  wrapper and leaves the real child (for example `security` holding a Keychain dialog)
  running.
- **A non-interactive bash gives a background job `/dev/null` as stdin.** `<&0` is
  needed to pass the real stdin through.
- **Ctrl+A and Ctrl+E go to the line's start and end in both shells; Ctrl+U differs.**
  zsh's Ctrl+U deletes the whole line wherever the caret is; bash's deletes from the
  caret back to the line's start. 2026-11-09, macOS 27.0 `/bin/zsh -f` and
  `/bin/bash --norc` (3.2), interactive, in a python pty read through `pyte`.
- **An empty HOME does not hide Homebrew from a login shell.** On a Mac with Homebrew,
  `/etc/paths.d/homebrew` holds `/opt/homebrew/bin`, and `zsh -l -i -c` and
  `bash -l -i -c` with a fresh HOME and `PATH=/usr/bin:/bin:/usr/sbin:/sbin` both
  printed a PATH ending in `/opt/homebrew/bin` and found a brew cask
  `/opt/homebrew/bin/codex`. `zsh -o NO_GLOBAL_RCS -l -i -c` (zsh's own options showed
  `login` on, `globalrcs` off) printed a PATH without it, found no `codex`, and still
  read the HOME's own `.zprofile`: a `PATH` line there held. zsh reads `/etc/zshenv`
  before that option takes effect (zsh manual, STARTUP/SHUTDOWN FILES), so a Mac whose
  `/etc/zshenv` adds Homebrew still shows it; this Mac had no `/etc/zshenv`. The
  official Codex installer picks `~/.zprofile` only when `$SHELL` ends in `/zsh`, so a
  wrapper shell keeps that name. (2026-11-17, macOS 27.2, zsh 5.9, Codex 0.169.0 as a
  brew cask, a scratch node script.)

## §3 macOS system tools and limits

- **`caffeinate` versus `powerSaveBlocker`.** Electron's `powerSaveBlocker` covers only
  display sleep and idle sleep, not disk sleep. `caffeinate -m` also blocks disk idle
  sleep, and `caffeinate -dims -w <pid>` exits when that pid exits — the kernel enforces
  it, so a crashed or SIGKILLed app never leaves a stray `caffeinate`. `caffeinate`
  exists only on macOS.
- **`ps eww -Ao pid=,ppid=,command=` prints each same-user process's environment after
  its arguments.** A process whose parent has exited is re-parented to launchd (ppid
  1). Measured 2026-09-23 on macOS 27: 1041 processes, 1.6 MB of output, 88 ms. The
  env words cannot be told apart from the arguments, so a clean command line needs a
  second, plain `ps -Ao pid=,command=`. **Apple's own binaries show no environment**:
  `/bin/zsh`, `/bin/sleep` and Xcode's `python3` printed 0 env words for the same user,
  while `claude`, `qemu` and `adb` printed theirs (2026-09-23; rechecked 2026-09-24 on
  macOS 27.0: `ps eww` showed a set env word for `node` and none for `/bin/sleep`). So
  an env-based lookup never sees a leftover that is an Apple binary.
- **`ps -o lstart` prints the start time in the locale's own date format**, and
  `LC_ALL` beats `LC_TIME`. Measured 2026-10-17, macOS 27.0, one process each: C and
  `en_US.UTF-8` print `Sat Oct 17 01:29:13 2026`; `zh_CN.UTF-8` `六 10月/17 01:29:13 2026`;
  `ja_JP.UTF-8` `土 10/17 …`; `de_DE.UTF-8` `Sa. 17 Okt. …`; `LANG=zh_CN.UTF-8 LC_TIME=C`
  prints the C form, `LC_ALL=zh_CN.UTF-8 LC_TIME=C` still the Chinese one. The command
  column follows `LC_CTYPE`: under C (also an empty environment) a non-ASCII argument
  prints as `M-dM-<…` escapes, under a UTF-8 `LC_CTYPE` as itself. So one `ps` that reads
  `lstart` and `command` together has to drop `LC_ALL`, carry its value into `LC_CTYPE`
  and set `LC_TIME=C`. `TZ` moves `lstart` too (`TZ=UTC` printed 08:38 for a local
  01:38).
- **`ps -o time` counts a process's own CPU only, never that of its exited children,
  and `-S` does not change that.** Measured 2026-10-25, macOS 27.0: a `sh` that ran a
  3-second busy `perl` and reaped it showed `0:00.00` under `ps -o time`, `ps -S -o time`
  and `ps -S -axo time` alike. So the summed CPU of a process tree drops each time one
  of its programs exits, and CPU spent over time has to be added up per pid between
  readings.
- **macOS has no `timeout(1)`** (2026-09-24, macOS 27.0: `command -v timeout` found
  nothing), and `/usr/bin/security` waits on a GUI unlock or authorization dialog with
  no timeout of its own. A time limit in a shell script has to be a `kill -0` polling
  loop.
- **An item that `security add-generic-password` writes with no `-T` trusts
  `/usr/bin/security` in its ACL**, so any process running as the user can read it
  through `security find-generic-password`, whatever the service name, and a real
  authorization prompt does not show up in normal use.
- **`security find-generic-password -s <service> -a <account>` exits 44 when no such item
  exists**, printing `security: SecKeychainSearchCopyNext: The specified item could not be
  found in the keychain.` on stderr. Seen 2026-10-15 and 2026-10-18 on the development Mac,
  run by hand in a session (no `-w`) for two items that were not there.
- **`security` exit codes for a generic password, item by item**: `add-generic-password`
  that stores it exits 0; `find-generic-password` that finds it exits 0;
  `delete-generic-password` that removes it exits 0 and prints `password has been
  deleted.` on stderr; a `find` after that exits 44; a `delete` of an item that is not
  there also exits 44, with the same `SecKeychainSearchCopyNext` line as `find`. Measured
  2026-11-24 on macOS 27.2.1, against a throwaway keychain file made with `security
  create-keychain` in a temporary folder and named at the end of every command, then
  removed with `delete-keychain`; the login keychain was not touched and the search list
  was the same before and after.
- **`lsof` exits 1** whenever one of the pids it was asked about has nothing to show,
  while still printing the rest (2026-09-24, macOS 27.0: `lsof -p <live>,999999`
  exited 1).
- **`lsof -w -n -P -a -d cwd -Fpgn` lists the working folder of every process of this
  user**, a `p` (pid), `g` (process group), `fcwd` and `n` (folder) line each, in
  0.3–1.1 s with about 1,300 processes running. The folder has its symlinks resolved.
  With no `LANG` or `LC_ALL`, as in an app opened from the Dock, a non-ASCII byte is
  printed as `\xe4`, and a backslash is doubled in any locale, so a path spelled by
  Koloft may not match; a shell that has gone into the folder finds its own line, spelled
  the same way as the others. (2026-12-24, macOS 27.2.1, lsof 4.91: folders named with a
  space, Chinese characters and a backslash, each with and without another process in a
  subfolder, and one in a neighbour folder whose name starts the same.)
- **macOS `tar` adds AppleDouble `._name` files** next to every file with an extended
  attribute (a quarantine flag is enough); `COPYFILE_DISABLE=1` turns this off. Pushed
  to another machine, claude reads `._settings.json` as a second, broken settings file.
  (Reproduced in a unit test with `xattr -w` and real macOS tar.)
- **macOS `tar` also writes each extended attribute as a `LIBARCHIVE.xattr.<name>` pax
  header, and GNU tar prints `Ignoring unknown extended header keyword` for each one**
  as it unpacks. Every file a process here creates gets `com.apple.provenance`, so a
  package of 5 files and its folder gave 6 such lines; `--no-xattrs` (after `cf -`)
  leaves the headers out, and the same package then unpacked whole with no output on
  `debian:bookworm-slim` (GNU tar 1.34) and `alpine:3` (BusyBox). (2026-11-09, bsdtar
  3.5.3 on macOS 27, piped into `docker run -i <image> tar xzf -`.)
- **GNU tar unpacking into a folder the login cannot write exits 2**, after printing
  `tar: <file>: Cannot open: Permission denied` and `tar: Exiting with failure status due
  to previous errors`, so an `&& echo <marker>` after it prints nothing. (2026-11-24, GNU
  tar 1.34 on Debian bookworm, the e2e Docker ssh lab image, as uid 1000:
  `tar cf - f | tar xmf - -C <folder with mode 555>`.) **When the archive holds its top
  folder (`tar cf - -C <dir> .`), that failed unpack still sets the target folder's mode
  to the archived folder's**: a `555` folder the login owns was `700` afterwards, with no
  file in it, and the exit code was still 2 — so the same unpack run again succeeds. (Same
  day and image: `tar cf - -C <dir with mode 700> . | tar xmf - -C <folder with mode
  555>`, then `stat -c %a`.)
- **A copy of a signed system binary saved under another name is SIGKILLed** when run.
- **A file downloaded by Node has no `com.apple.quarantine` flag**, so an app installed
  from it opens without Gatekeeper.
- **`hdiutil makehybrid -hfs` gives files a `com.apple.FinderInfo` attribute**, and
  `codesign --verify --strict` rejects a signed app holding one ("Disallowed xattr").
  `hdiutil create -srcfolder` (HFS+ or APFS) adds none. A `cp -R` out of the mounted
  dmg keeps whatever the dmg holds, and Gatekeeper (`spctl --assess`) still accepted the
  makehybrid copy. Measured 2026-10-08, macOS 27.0, on a notarized Developer ID app
  (Tailscale.app): 199 files tagged by makehybrid, 0 by `create`.
- **A launch in roughly the first half-minute after wake fails**: the network, the
  Keychain and file watches all need a moment to come back.
- **An app's timers count the time the Mac slept.** `process.hrtime()` in Electron, the clock
  libuv's timers run on, follows `mach_continuous_time`, not `mach_absolute_time`, so a
  `setTimeout` of 90 s that a sleep cuts in half is overdue at the wake. Measured 2026-12-28,
  Electron 43.9.1, libuv 1.52.1, macOS 27.2: 3,609,970 s against 3,609,969 s with sleep and
  3,607,084 s without.
- **macOS `grep -o` reads about 150 MB a second; `perl` reads the same file 8 times
  faster.** Finding the last `"modelId":"…"` in a 20 MiB transcript took 133 ms with
  `grep -h -o … | tail -n 1` (`LC_ALL=C` or `-F` first saved at most 40 ms), and 16 ms with
  `perl -ne 'while (/…/g) { $m = $1 } END { print $m }'` (the same loop read through
  `while (<<>>)`, which opens each name as given, took 15–30 ms); a `/.*(…)/` match in
  place of the `while` took 48 ms, and `awk` with `index` 250 ms. `cat` alone took 8 ms.
  `perl` exits 0 when a name it is given does not exist, and non-zero when it cannot
  start (a `PERL5OPT` naming a missing module), so its status says whether it read. A resume
  waited for this before `claude` started, so a 20 MiB session opened about 260 ms later
  than an empty one when the transcript had no `modelId` and both greps ran. (2026-12-21,
  macOS 27.2, `/usr/bin/grep` 2.6.0-FreeBSD, `/usr/bin/perl` 5.34.1, 5 runs each from a
  scratch node script; the resume gap from a hidden e2e build in the test VM.)
- **A unix socket path is capped at 104 bytes** (`sun_path`). `os.tmpdir()`
  (`/var/folders/…`) already uses most of that, and a path under the app's userData
  folder is too long.
- **`fsync` does not flush the drive's cache on macOS**; that needs `F_FULLFSYNC`,
  which Node does not expose, so written bytes can still be lost in a power cut.
- **`os.tmpdir()` is a symlink**: it hands out `/var/folders/…`, whose realpath is
  `/private/var/folders/…`. A temp-folder check has to compare realpaths on both sides.
- **pids are reused within one e2e suite run** (measured: one pid served two different
  workers' sessions three minutes apart), so a pid read from a file minutes earlier may
  belong to another process.
- **On a network share or exFAT, mtime is only precise to 1–2 s.** An edit that keeps
  the same size inside one clock tick changes neither mtime nor size.
- **Without the Command Line Tools, `/usr/bin/python3` is still there, as a stub.** Run
  over ssh it prints `xcode-select: note: No developer tools were found, requesting
  install.` and two more lines, and exits 1 at once; it does not wait. Whether it also
  puts an install dialog on that Mac's screen was not seen (the VM ran with no display),
  so each run may do so. With them, it is
  python 3.9.6, which has `pty` and `termios`. **`/bin/sh` (bash 3.2) remembers where it
  found `python3`**, stub included, so a `python3` that `brew install` puts earlier on
  `PATH` is not run by that same shell until `hash -r`: in one script the stub exited 1,
  then 1 again after Homebrew's `python3` was in place, then 0 after `hash -r`
  (2026-11-09, a macOS 26.6 VM over ssh, the Command Line Tools moved aside).

## §4 Electron: app identity, packaging and opening things

- **userData comes from package.json `name`**, so the packaged app and an unpackaged dev
  run share one folder unless `app.setName()` runs before the first
  `app.getPath('userData')`. electron-builder's `extraMetadata.name` changes the same
  field. On macOS userData comes from the real user Library, not from `$HOME`, so
  isolating it needs `--user-data-dir` as well as a fake `$HOME`.
- **An unpackaged run reports Electron's version** from `app.getVersion()`, not the
  app's. A bare `electron out/main/index.js` launch reports `out/main` as
  `app.getAppPath()`.
- **Only Electron can open files inside `app.asar`.** bash or node must use the
  `asarUnpack`'d copy under `app.asar.unpacked`. A `worker_threads` Worker the main
  process starts counts as Electron: it loads its script from inside `app.asar`, by
  path or by `file:` URL (Electron 43.7.3, 2026-10-09: a one-line worker packed with
  `@electron/asar`, started from a bare `electron main.js` after `app.whenReady`,
  posted its message back both ways).
- **`app.setActivationPolicy('accessory')` must be set before any window exists**, or
  the first window show still makes the app active and takes focus.
- **A Notification that nothing holds on to can be garbage-collected** while its banner
  is still in Notification Center; its `click` handler then never fires.
- **On macOS `Notification.close()` takes a delivered notification out of Notification
  Center and emits `close` before it returns.** `Notification::Close` calls
  `CocoaNotification::Dismiss`, which calls `UNUserNotificationCenter
  removeDeliveredNotificationsWithIdentifiers:` with the notification's id and then
  `NotificationDismissed`, which emits `close`. Nothing else emits `close` for a
  notification with no actions: a banner that times out into Notification Center emits
  nothing, and the user swiping it away reaches the app only for a category with a
  custom dismiss action, which only a notification with actions, a reply or a close
  button gets. Read in Electron 43.8.7's source
  (`shell/browser/api/electron_api_notification.cc`,
  `shell/browser/notifications/mac/cocoa_notification.mm`,
  `notification_center_delegate.mm`) on 2026-11-14; the selector is in the shipped
  `Electron Framework` binary's strings. Measured the same day in the tart VM below
  (macOS 27.0, the ad-hoc signed Electron 43.8.7): with two delivered notifications,
  `close()` on one took it out of `Notification.getHistory()` (the app's delivered list)
  within a poll, while the other stayed listed until it was closed too.
- **`shell.openPath` and `shell.openExternal` go through LaunchServices, not PATH**, so
  a fake `open` on PATH cannot catch them. `openPath` does not reject on failure: it
  resolves with an error string (empty on success). `openExternal` and
  `showItemInFolder` report nothing like that.
- **An error nobody caught in main holds the whole app until someone clicks.** A throw
  in a timer (or any callback with no caller of ours above it), with no
  `uncaughtException` listener of the app's own, makes Electron call
  `dialog.showErrorBox('A JavaScript error occurred in the main process', …)`, a modal
  box. The process lives on, but main's JavaScript takes no new work until the box is
  dismissed. With a listener of the app's own on `uncaughtException`, Electron calls
  the listener and opens no box. A promise rejection nobody handled opens no box either:
  it prints `UnhandledPromiseRejectionWarning` to stderr and never reaches
  `uncaughtException`. Measured 2026-11-18 on Electron 43.8.7 (macOS 27.2) in a
  throwaway hidden app with `dialog.showErrorBox` swapped for a recorder. That the real
  box holds main was read off the installed app (the same Electron) that night: the
  unified log shows six boxes come up in the main process, and for the two that came up
  alone while a window had focus, the `main-stalls.log` line spans from the box coming
  up to within 100 ms of the click that closed it (2.2 s, and 6 h 52 min while nobody
  was at the Mac); all 38 `koloft` calls from sessions that got no answer that night
  fell between a box coming up and its click. A `sample` of that app taken while a
  seventh box was up shows its main thread in `-[NSAlert runModal]`, called from
  JavaScript run by `node::Environment::RunTimers`.

Koloft dependents: once its window is made, `index.ts` listens for `uncaughtException`
itself, writes the stack to `main-errors.log` in `userData` and shows a toast; before
that, with no window to show a toast in, Electron's box stays. It writes a rejected
promise nobody handled to the same log, with no toast.

## §5 Electron: windows, renderers and quitting

- **A destroyed window or WebContents throws "Object has been destroyed"** on use:
  `BrowserWindow.webContents` is a getter that throws, `webContents.send` throws, and
  every getter (such as `getURL`) throws inside a `destroyed` handler (measured for
  `getURL`). A throw inside a timer callback in main is an error nobody caught (§4). The BrowserWindow
  object outlives its webContents, so a null check on the window is not enough.
- **`maximize()` shows a window that was created hidden** (macOS).
- **`setBounds` throws** if any value is NaN.
- **Passing `fullscreen: false` when building a BrowserWindow turns off the green
  fullscreen button** on macOS: it only zooms, and `isFullScreenable()` is false. Leave
  the key out unless it is true.
- **`fullscreen: true` can be ignored right after the last window quit from
  fullscreen** (macOS): while macOS is still closing the old fullscreen Space, a window
  built with it keeps `isFullScreen()` false. Measured 2026-09-25, Electron 43.7.3,
  macOS 27.0, relaunching at once after quit: 8 of 30 launches came up windowed; with a
  1.5 s or 4 s gap, 0 of 20 each.
- **Construction bounds are clamped up to `minWidth`**, so a saved window narrower than
  the minimum is widened unless the minimum is lowered to match.
- **`backgroundThrottling: false` keeps a hidden window running**: rAF and timers keep
  going and Page Visibility stays `visible`. Without it Chromium slows timers in a
  hidden or minimized window (so a renderer's acks slow down) and xterm, which draws on
  rAF, stops drawing. In a window that is never shown, the next animation frame can
  still take a long time to arrive.
- **`hide()` on a window in macOS fullscreen leaves its Space black.** The window reports
  `isVisible()` false and `isFullScreen()` true, the screen stays black, and a click on
  the Dock icon brings nothing back (the Dock is hidden in that Space, and the window
  stays hidden). Leaving fullscreen first and calling `hide()` in `leave-full-screen`
  returns to the desktop; `show()` then `setFullScreen(true)` puts it back in fullscreen.
  Measured 2026-11-10, Electron 43.8.6, macOS 27.0 in a tart VM, real-window layer with
  screenshots.
- **A hidden window with background throttling on keeps its terminals current.** With
  `backgroundThrottling` on (the shipped setting) and the window hidden by `hide()`, a
  `koloft session screen` read took 0.1 s median, 0.65 s at worst. After 6.5 minutes
  hidden (past Chromium's five-minute intensive timer throttling), an agent's one-line
  reply was on screen at the first read 0.08 s after it was typed; 420 KB of output
  ending in a marker was whole at the first read 0.03 s later; 4.9 MB written to the pty
  was read mid-way at 0.02 s and 0.63 s and whole by 1.26 s.
  ⌘Q then got the unsaved-edits answer from the hidden renderer and showed the window
  with the question. Same machine and version as above, two runs.
- **`isVisible()` is false for a minimized window and after ⌘H, and `show` fires on every way
  back.** `minimize()` fires `minimize` then `hide`; `restore()` fires `restore` then `show`;
  `app.hide()` fires `hide` and `app.show()` `show`. A window under another one of the same
  app keeps `isVisible()` true and fires nothing. Same machine, version and day as the last
  entry on sound in §13.
- **After `render-process-gone` Electron does not reload the window by itself**; it stays
  dead until main calls `webContents.reload()`.
- **`did-start-navigation` for a hard reload fires while the OLD document still runs**,
  and it keeps running until the new one commits. Messages sent in that gap are handled
  by the old page (one saved an empty strip over the state the next renderer was about
  to restore).
- **Every page a `<webview>` loads fires the host's `did-start-loading`**, because a
  guest is a frame of the host document. Only a main-frame, cross-document
  `did-start-navigation` means the host page itself is changing.
- **`before-quit` cannot wait.** It must allow or block the quit synchronously, so
  asking the renderer first means: block, ask, then quit again once the answer comes.
- **A double click that brings the app to the front still reaches the page as both presses**
  (macOS): nothing comes with the first real press; with the second the page gets
  `mousedown` and `click` with `detail` 1, then `detail` 2, all at once. So a page never
  sees a 2 whose 1 it missed. Finder in front, 80, 200 and 400 ms apart, a macOS 27 VM's
  own mouse, Electron 43.9.1, 2026-12-30. A double click whose first press lands in a
  `<webview>` is different: a host box that opens under it gets only the 2 (same day).

## §6 Electron: IPC

- **`webContents.send` before the renderer listens is lost, and still reports
  success.** It is not queued. Measured: about 6% of opens handed over at app start
  were lost under load, and every one sent before launch.
- **An Error thrown in an `ipcMain.handle` handler reaches the renderer without its
  `code`**; only the message survives, wrapped as
  `Error invoking remote method '<channel>': Error: <original message>` (the original
  text is everything after the `': Error: ` that ends this prefix; a message may itself
  contain `Error: `).
- **A module that two preload inputs both import breaks the sandboxed guest
  preload.** electron-vite puts the shared module in `out/preload/chunks/<name>.js`
  and has each preload `require("./chunks/<name>.js")`; the guest frame preload runs
  sandboxed (§14), cannot load that file, and stops working. Measured 2026-10-19,
  Electron 43.7.3 / electron-vite 5.0.0: with `src/preload/guest.ts` importing the
  shared channel table, the built `guest.js` required the chunk and browser-routing's
  "a middle-click on a link in a guest page opens it as a background tab" failed twice;
  with the plain strings back it passed.

## §7 Electron: menus and keys

- **Role-built menus cannot be edited and clash with Koloft's keys.** A submenu built
  from a role (appMenu, editMenu, viewMenu) cannot take extra items. The default
  File/windowMenu role binds ⌘W to Close Window; the viewMenu role's Force Reload binds
  ⇧⌘R. Reload, zoom and DevTools roles act on the whole focused window renderer, not on
  a focused `<webview>`, so a role-based ⌘R inside a web page would reload Koloft and
  kill every terminal. The built-in zoom roles step by 0.5 and clamp to Chromium's
  range of -8 to 9.
- **A menu accelerator is handled natively.** It fires even while xterm has focus (a
  plain renderer keydown listener is swallowed by xterm), and it takes its key before
  xterm can see it. ``"Control+`"`` parses on every platform. A focused `<webview>`
  page sees a menu key before the menu does (below).
- **⌘⏎ in ⌘P's textarea reaches the page, not the enabled ⌘⏎ menu item.** With Focus
  Mode's `CmdOrCtrl+Return` item enabled, a real ⌘⏎ typed into ⌘P's textarea did the
  palette's work and left Focus Mode off. Measured 2026-10-23, Electron 43.7.3, macOS 27.0
  in a tart VM, keys posted through CGEvent (real-window case "⌘⏎ typed on the keyboard in
  ⌘P"). Why: the palette's keydown handler calls `preventDefault` — inferred, not
  checked; in Koloft's own window a ⌘ key the page sees but does not `preventDefault`
  was not probed (for a `<webview>` page, see below).
- **Keys typed in a focused `<webview>` never reach the host document's listeners**,
  capture phase included; keys with no accelerator (⌘T) never reach the host at all.
  So a key Koloft must take for itself — ⌘T, or one that must not go to the page or to
  its menu item (⌘W closes the web tab, not the session) — is caught in main on the
  guest's own `before-input-event`; Electron's docs say its `preventDefault` stops both
  the page's `keydown` and the menu shortcut (not probed here).
- **A focused `<webview>` page gets a menu key first; the app menu fires only when the
  page does not `preventDefault` it.** With a Workbench web page focused, real ⌘J, ⌘B,
  ⌥⌘N and ⌘P each reached the guest's `before-input-event`, then the page's `keydown`
  listener, and then fired their menu item (Next Waiting Session, Toggle Sidebar, Notes,
  Command Palette). With the page calling `preventDefault` on every `keydown`, the page
  still saw each key and no menu item fired. Koloft's guest `before-input-event` handler
  leaves these four keys alone, so whether a menu key works inside a web page is the
  page's choice: a plain page lets it through, a page that handles the key keeps it.
  Measured 2026-10-24, Electron 43.8.1, macOS 27.0 in a tart VM: keys posted through
  CGEvent (§52), menu item clicks recorded by wrapping each item's `click` in main, a
  local test page; two runs, the page leaving keys alone and the page calling
  `preventDefault`; control: ⌘B with the session terminal focused fired Toggle Sidebar
  in both.
- **`before-input-event` is fed by native input only.** A key event sent straight into a
  guest's render process, or typed inside an extension's action popup, never passes it;
  only `input-event` sees an injected one. A key that `before-input-event` does not
  `preventDefault` still reaches `input-event`.

## §8 `<webview>`: attach, load and lifecycle

- **A fresh `<webview>` cannot answer questions right after attach** (electron#31918).
  Calls made before attach are silently lost. `getWebContentsId()`, `canGoBack()`,
  `getURL()`, `loadURL()` and the rest THROW synchronously (no rejected promise, no
  `did-fail-load`) until a few ms after `did-attach`; reading the id once at attach
  gives 0 or throws, so it has to be polled. The element is usable at `dom-ready`.
  Optional chaining does not help — it guards a missing method, not a throw.
  `did-attach` fires before the element can name its guest, so `setAudioMuted` there
  throws and breaks the load that follows.
- **A fresh guest boots on `about:blank`, then loads its real URL.** When the first
  `loadURL` throws (measured: about 1 mount in 3), the real load starts again at
  `dom-ready`, and `about:blank`'s own `did-stop-loading` lands about 3 ms before it
  (another measurement: +394 ms, with the real load still going). A CDP client handed
  the page at that stop gets it about 170 ms before the real page commits.
- **The boot `about:blank` can stay in the guest's history.** In 6 of 60 fresh guests
  mounted on one URL, the real page committed as a second entry: `history.length` 2,
  `canGoBack()` true from the first `did-navigate` on, and `goBack()` showed the blank
  boot page; in the other 54 it was 1. A first URL that fails (a refused port) does the
  same: in 8 of 40 the error page left `canGoBack()` true. An error page fires
  `did-fail-load`, not `did-navigate`, and `getURL()` is then the failed URL.
  `clearHistory()` keeps only the entry shown when it lands, so called at the first
  `did-navigate` or `did-fail-load` while `getURL()` still names that event's URL, it
  drops the boot entry alone: after it, 0 of 40 loading and 0 of 20 failing guests kept
  it. Measured 2026-12-15, Electron 43.9.1, in the e2e suite's hidden window in the test
  VM, with a probe spec (the first web tab of a fresh app, its URL typed at once or after
  3 s), then removed; BB-M08 is the case that shows it.
- **`loadURL()` rejects when a navigation is aborted** (a redirect away, a Stop, a URL
  that becomes a download). Real load failures come through `did-fail-load`.
- **`src` stays at the boot `about:blank` after `loadURL`**; only `getURL()` tells the
  page shown.
- **A `<webview>` with no `partition` quietly uses the default session**, and nothing
  errors.
- **Sign-in popups need a real window with an opener.** React 19.3 drops `allowpopups: true`
  on a `<webview>` (the rendered tag has no such attribute), but Koloft's own
  `will-attach-webview` sets `disablePopups` false for the browser partition, so every
  `window.open` still reaches the window-open handler. Answered with `deny` (and opened as a
  web tab), the page's `window.open` returns `null` and the tab's `window.opener` is `null`,
  so a page waiting for a sign-in result by `postMessage` never gets it: seen for a sized
  `window.open`, an unsized one, a `target="_blank"` link and one with `rel="opener"`. A
  sized `window.open` (`"width=500,height=600"`) arrives with `disposition: 'new-window'`; an
  unsized one does not. Answered with `allow`, it opens a `BrowserWindow` in the opener's
  partition whose `window.opener` survives cross-origin redirects, so the last page's
  `postMessage` reaches the opener. That window's `web-contents-created` fires with
  `getType()` `'window'`, which electron-chrome-extensions' action popup also has in the same
  session (its source builds a `BrowserWindow`), so a sign-in window is told apart by the
  window-open handler that made it, not by type. 2026-10-31, Electron 43.8.1, React 19.3.0,
  local test pages in an e2e run (BB-M34, BB-M24) and a page on a Docker ssh machine
  (E-SSH-42).
- **A sign-in window with an address bar hosts the popup in a view of its own.** An `allow`
  answer's `createWindow` gets `options.webContents` (missing from Electron's typings): the
  popup's own, already created `webContents`. Put in `new WebContentsView({ webContents })`
  under a window whose own page is the address bar, it keeps `window.opener`, the opener's
  session and its preloads, and `BrowserWindow.fromWebContents` returns the host window. What a
  plain `allow` window does by itself has to be done by hand: closing the host leaves the
  view's `webContents` alive until `close()` is called on it, and `window.resizeTo` moves
  nothing until the view's `content-bounds-updated` (outer bounds, as Chrome's popups count
  them, address bar included) is passed to the host's `setBounds`; the popup's own
  `window.close()` destroys the view's `webContents`. A host whose `close` handler calls
  `preventDefault` (to wait for the page's `beforeunload`) cancels `app.quit()`: Koloft stayed
  running (BB-M35, measured with that handler in place). URL events on that `webContents`: a 302 fires one `did-navigate` with the
  final URL; `pushState` fires `did-navigate-in-page`; a refused certificate fires
  `certificate-error` (main frame) and `did-fail-load`, no `did-navigate`, with `getURL()` the
  refused URL. Measured in ccremote (its platform ledger §66, Electron 43.8.3) and checked here
  2026-11-03, Electron 43.8.1, by BB-M35 (redirect, `pushState`, `resizeTo`, a trusted and a
  refused certificate, `window.close()`).
- **A popup opened on `about:blank` needs an `allow` answer.** `window.open('')` and
  `window.open('about:blank')` both reach the window-open handler with `url`
  `'about:blank'`. Answered with `deny`, `window.open` returns `null`, so a page that then
  sets `w.location` or calls `w.document.write` throws a `TypeError`. Answered with `allow`
  and a `createWindow` that returns `options.webContents` itself, put in no window, the page
  gets its window and no `BrowserWindow` is made. The first address the page gives it fires
  `will-navigate` on that `webContents`; `preventDefault()` there keeps the request from
  being sent. `will-navigate` does not say that the navigation was a form POST, so a popup
  closed there and opened again by address loses the form's body, its opener and whatever
  was written into it. Without `outlivesOpener: true` the popup is destroyed with its opener.
  Measured 2026-12-21, Electron 43.9.1, by a scratch main script with a `<webview>` in a
  `show: false` window.
- **A popup can never be put into a `<webview>`, but a `WebContentsView` can show it.** Its
  `webContents` is always of type `window`; handed to a `<webview>`, `did-attach` never
  fires. `new WebContentsView({ webContents: popup })` in the main window shows the real
  popup: `opener.postMessage` works both ways across sites, `w.closed` stays `false` until
  `w.close()` or a `close()` from main, `document.write` shows, a form POST to its name or to
  `_blank` arrives with its body, and it outlives a reload of its opener. All of that also
  holds while the view is out of the window. Measured the same way, 2026-12-21.
- **A popup closed before its first `did-start-navigation` hangs the page that opened it.**
  Closed in the microtask after `createWindow`, 1 ms later, or as soon as
  `executeJavaScript('0')` on the opener's or the popup's `mainFrame` answered (3 ms), the
  renderer they share never ran again: it sat in a wait for a Mach message, inside a native
  call made by JavaScript inside another. Closed in the popup's first
  `did-start-navigation`, 11–30 ms after it was made, 8 of 8 did not hang; a popup opened
  empty fires it too. A scratch app without Koloft's preload scripts did not hang, so what
  the wait is for is inferred, not checked: a synchronous call of the popup's preload.
  Measured 2026-12-21, Electron 43.9.1, in Koloft, with `sample` on the hung process.
- **A blank popup has the origin of its opener.** `popup.mainFrame.origin` reads it while
  `getURL()` says `about:blank`. A request cancelled in `onBeforeRequest` still leaves the
  refused address in `getURL()`. Measured 2026-12-21, Electron 43.9.1.
- **Which popups have an opener.** `popup.opener` is set for `window.open` with or without a
  size, for links and forms with a named target and for `rel=opener`; it is `null` for a
  plain `target=_blank` link or form, `rel=noopener` and the `noopener` feature. A
  `_blank` form still carries `details.postBody`. A popup without an opener that is
  closed inside `createWindow` had its request sent all the same; cancelling requests by its
  id in `onBeforeRequest` left none on the server. Measured the same way, 2026-12-21.
- **A page that uses the name of a popup already open fires no event that says "show it".**
  `window.open(url, 'name')`, a link with that target and `w.focus()` reach neither the
  window-open handler nor `activate`, `focus` or `show`; the popup only navigates, and its
  `did-start-navigation` names the opener's frame as `initiator`. Measured the same way,
  2026-12-21.
- **A popup opened on a `blob:` address loads it by itself, HTML and PDF alike.** Answered
  with `allow`, `window.open(blobUrl)` with or without a size, with `noopener`, a plain
  `target=_blank` link, and an empty popup given the address after all show the file, also
  when the page calls `URL.revokeObjectURL` in the next task. The popup keeps its maker's
  origin: `getURL()` is `blob:http://host:port/<uuid>`, or `blob:file:///<uuid>` for a page
  of a file (`mainFrame.origin` `file://`). A PDF's title is the uuid.
  Measured 2026-12-22, Electron 43.9.1, in Koloft on `http://` and `file://` pages.
- **A `WebContentsView` draws above all of the window's HTML.** Koloft's menus cannot cover
  it, so while something is over its tab it is moved until one pixel of it is left in the
  window's bottom right corner, and the tab shows a picture of it. That pixel keeps the
  keyboard: moved wholly outside, or hidden with `setVisible(false)`, a view with the focus
  loses it, the keys typed go nowhere, and it does not get the focus back when it returns. `IntersectionObserver` with `trackVisibility` tells that within
  its `delay`, for an element as small as 60 × 30 too, and also calls a page covered by a
  transparent, click-through element covered. `capturePage` answers in 11–17 ms. CDP's
  `Page.captureScreenshot` hangs on a view that never had a size and works on one that had,
  in the window or out of it. Measured 2026-12-21, Electron
  43.9.1: the keyboard in a real window with posted keys, the rest in hidden windows.
- **Chrome's address bar puts no mark on a local address or a failed load.** Chrome's
  security level (`components/security_state/core/security_state.cc`, `GetSecurityLevel`)
  marks a major certificate error dangerous first; then a page with no connection info, which
  an error page has, gets none; https with a certificate gets the lock; and an http page gets
  "Not secure" only when it is not an error page and `network::IsUrlPotentiallyTrustworthy` is
  false. That function (`net/base/is_potentially_trustworthy.cc`) counts a host as trustworthy
  through `net::IsLocalhost` (`net/base/url_util.cc`): `localhost` or a name ending in
  `.localhost`, either with one trailing dot dropped, any case; or an IP literal for which
  `IPAddress::IsLoopback` (`net/base/ip_address.cc`) holds: 127.0.0.0/8 and `::1` only, so
  `::ffff:127.0.0.1` does not count. Read from Chromium's source on `main`, 2026-11-03.
  On the sign-in view (Electron 43.8.1, 2026-11-03), `did-fail-load` for an https page whose
  server closed the connection leaves `getURL()` the failed URL, as for a refused certificate
  (BB-M35). A load that ends without a new page does not fire `did-fail-load` at all, so it
  never wipes the mark of the page still shown: `window.stop()` while an image still loads, a
  move to a 204 reply, and a move to a custom-scheme callback (`koloftprobe://cb`) each fired
  nothing within 10 s (a probe step in BB-M35, then removed).
- **Popups**: without the `allowpopups` attribute (`disablePopups` true) Electron drops
  `window.open` in the browser process, before any window-open handler runs (seen in a
  spike, no date). The `webPreferences` in `will-attach-webview` carry `disablePopups`,
  which is not in Electron's typings. They carry no file-access key at all (keys seen:
  `contextIsolation, disableBlinkFeatures, disablePopups, enableBlinkFeatures,
  nodeIntegration, nodeIntegrationInSubFrames, nodeIntegrationInWorker, partition,
  plugins, sandbox, webSecurity, zoomFactor`), and setting `allowFileAccessFromFileUrls`,
  `allowFileAccessFromFiles` or `allowFileAccessFromFileURLs` either way changes nothing.
  Whether a `file://` page in a guest can read other `file://` URLs is decided by the
  `GrantFileProtocolExtraPrivileges` fuse, which Koloft ships on (Electron's default;
  nothing in the build changes fuses): on, XHR, `fetch` and an iframe all read any local
  path, including outside the page's folder; off, all three are blocked and only
  `webSecurity: false` lets them through (2026-10-01, Electron 43.7.3, hidden-window probe
  plus a fuse-flipped copy via `@electron/fuses`; in the built app a `file://` page in the
  browser partition fetched a file under `~/.ssh`). Koloft keeps this on purpose. Its `params`
  always carry a `disablewebsecurity` key, even for a guest that never asked, and
  attribute values arrive as strings, so only `String(value) === 'true'` means it is set.
- **Zoom**: a guest takes on its embedder's zoom (measured: window and guest go 1 →
  1.0954 together). `getZoomFactor()` answers 1 until the guest's IPC has been used at
  least once (measured), so the guest's own `innerWidth` is the reliable signal.
- **DevTools**: the element's own `openDevTools()` cannot be told to leave focus alone.
  When DevTools opens, its `devtools://` webContents appears first and
  `isDevToolsOpened()` turns true a moment later (measured).
- **HTML fullscreen**: a guest asking for it puts the whole host WINDOW into macOS
  fullscreen, its own Space (measured, 2026-08-18 spike). `leave-html-full-screen`
  arrives only while the guest is alive, so closing a fullscreen page never sends it.
  Measured 2026-09-23 on Electron 43.7.3, with a probe spec reading the window's
  state and events:
  - The request goes through the session's permission request handler as
    `fullscreen`. Inside `callback(true)`, `enter-html-full-screen` fires and the
    window's resize is decided, all before the callback returns. The native
    `enter-full-screen` lands about 800 ms later, so checking `isFullScreen()` in
    `enter-html-full-screen` cannot catch it.
  - A window with `setFullScreenable(false)` at that moment keeps its size and
    state: the page still goes fullscreen inside its `<webview>`, the promise
    resolves, and leaving works. This holds whether the window was windowed, already
    in system fullscreen, or hidden.
  - `disableHtmlFullscreenWindowResize` changes nothing, set on the guest or on the
    host window.
  - A hidden window that is allowed to follow the guest shows itself.
  - **The `<webview>` itself becomes the host document's `fullscreenElement`, even while it
    is `visibility: hidden`, and the rest of the host page then takes no clicks**:
    `elementFromPoint` on a sidebar row answers `<html>`, and Playwright's click on it waits
    forever on "`<html>` intercepts pointer events". A guest not on screen can enter
    fullscreen (here with the user gesture of a CDP evaluate) and its `requestFullscreen()`
    resolves. Measured 2026-12-04, Electron 43.8.7, the e2e suite's hidden window, with a
    probe in BB-C74.
- **Taking a `<webview>` out of the DOM ends its renderer process and gives its memory
  back; one that is only `visibility: hidden` keeps both.** With three hidden-or-shown
  pages on three origins (a title and about 100 KB of text each), `app.getAppMetrics()`
  listed 7 processes, each page's own at 29 MB by `footprint <pid>`. Three seconds after
  two of the elements were removed it listed 5, those two pids gone, and the sum of
  every process's footprint went from 518 to 356 MB (the GPU process alone from 232 to
  112 MB). Mounting the element again loads the address from the network (the
  fixture server counted a second request). Measured once, 2026-11-11, Electron 43.8.6, macOS 27.0, in the e2e suite's hidden
  window.
- **A listener in the guest's `frame` preload hears the first edit, in nearly every frame.**
  With `nodeIntegrationInSubFrames` on, a capturing `input` listener on `window` gets a
  trusted event for a key typed into a field, an editable block, a field in a closed shadow
  root, a checkbox, and a field in a same-site, cross-site, `srcdoc` or script-less
  `sandbox` iframe, also when the page's own capturing listener calls
  `stopImmediatePropagation()`; a value set by the page's script gives an untrusted event.
  **It hears nothing in an `about:blank` iframe**, filled through the DOM or with
  `document.open()` and `write()`, nor in a same-site one the preload never ran in (§14): with
  Playwright attached, a plain `<iframe src>` came up without it in 3 runs of 6. The preload of
  the page around such a frame can listen on its `contentWindow` instead. **Going back puts
  typed text and ticks into the fields again with no `input` or `change` event**, before
  `pageshow`; a reload comes up empty; `document.open()` on a loaded page takes the `window`
  listeners away (these three: headless Chrome 159, 2026-12-29). In the main process `event.senderFrame.frameTreeNodeId`
  names the frame: the id stays when the frame loads another page (same site, another site
  or a reload; `did-frame-navigate` names it), its iframes get new ones, a removed iframe
  leaves `mainFrame.framesInSubtree`, and `pushState` fires `did-navigate-in-page` alone.
- **`webContents.close({ waitForBeforeUnload: true })` cannot ask a guest whether it may
  go.** `will-prevent-unload` fires for a page whose `beforeunload` handler objects, one the
  user never touched included, and the guest is destroyed 1 ms later all the same. This and
  the entry above: measured 2026-12-29, Electron 43.9.1, macOS 27.2, a scratch app with a
  shown window in a macOS VM, keys sent through CDP.

## §9 `<webview>`: visibility, frames and capture

- **`display:none` detaches a `<webview>`, and it reloads when shown again**
  (electron#28677); while hidden its rAF freezes and `visibilityState` sticks. Moving it
  among its siblings in the DOM also re-attaches and reloads it. `visibility:hidden`
  keeps it alive.
- **A guest makes frames only while it has a real, visible layout box.** With no box,
  with `visibility:hidden`, or in a zero-width column, it produces no frames, and CDP
  `Page.captureScreenshot` on it never answers — it hangs rather than fails (measured).
  A `<webview>` mounted while hidden, or into a zero-width column, never reaches
  `did-attach` (measured: the mount timed out). Input commands still land on a hidden
  guest (measured). A capture that races the first paint comes back empty.
- **Host captures do not draw a guest.** Neither Playwright's `page.screenshot()` of the
  host nor `win.capturePage()` shows any trace of a `<webview>` filling the area.
- **On a wide-gamut screen a capture holds the screen's colours, and reading it back as
  sRGB came out one step off.** `capturePage()` then `toPNG()` writes the screen's
  values with the screen's profile in an `iCCP` chunk: a page of `rgb(10,120,250)` is
  stored as `62,104,245`, and `rgb(200,10,10)` as `174,41,23`. `nativeImage.createFromPath`
  converts it back to sRGB as `9,120,250` and `200,9,9`. Measured 2026-12-03 on Electron
  43.8.7 and macOS 27.2.1, on one screen whose `colorSpace` reads
  `r:[0.6816,0.3106] g:[0.2656,0.6502] b:[0.1406,0.0605]` at scale 2, in two ways:
  a hidden `BrowserWindow` holding one flat colour with no Koloft code, and a
  `<webview>` guest's `capturePage(rect)` of a picked element (the element-pick e2e),
  which read the same two values. Only these two colours were tried; other colours and
  other screen profiles were not measured.

## §10 Focus between the host page and a `<webview>`

- **A focused `<webview>` is invisible to the host's focus tools** (measured on
  Electron 43, T-FX-01's probe). After a click inside a guest, the element becomes the
  host's `document.activeElement` but matches neither `:focus` nor `:focus-within`, and
  no focus event fires in the host; the guest's webContents fires neither focus nor
  blur. `focusout` fires while the old element is still active. The way out is just as
  quiet (measured on Electron 43 with `KOLOFT_TEST_BACKGROUND=1`, 2026-11-19,
  instructions-by-agent's web-page case): a click on a plain host element moves
  `activeElement` from the `<webview>` to `<body>` with no `blur` or `focusout` on the
  `<webview>`; the host's own `pointerdown` for that click still fires.
- **While a guest holds the caret, the host's `document.hasFocus()` is false** on a real
  window (measured in a manual round), and window `blur`/`focus` fire for that
  hand-over; only main's BrowserWindow focus events tell "went into a page" from "left
  the window".
- **With the app hidden or offscreen (`KOLOFT_TEST_BACKGROUND=1`), `hasFocus()` is true
  in several documents at once** (three in the specs), so only `activeElement` shows
  which surface holds the keyboard.
- **Chromium fires no `blur` when the focused element is removed**, nor when it is only
  hidden: `activeElement` quietly becomes `<body>`, or for a guest stays with a page
  nobody can see.
- **While the pointer is over a guest (or an xterm canvas) the host gets no
  `mousemove`**, so a drag needs a transparent fixed overlay.
- **A mouse release inside a guest is often sent to the host too, at the guest-local
  point** (measured on Electron 43.7.3, 2026-10-02: main's `before-mouse-event` on both
  webContents while a person drag-selected text in a page). The host webContents gets a
  `mouseUp` with the very coordinates the guest got, in the same millisecond and with
  no `mouseDown` of its own before it; its page then fires `mouseover` (`buttons` 0)
  and `mouseup` on whatever host element sits at that point — with a `<webview>` at
  (1175, 83), a release at guest (169, 455) hovered a sidebar row. Not every guest
  release is echoed. Dropping the host `mouseUp` with `preventDefault()` in
  `before-mouse-event` stops both events. Playwright's `page.mouse` never produces the
  echo; a raw `Input.dispatchMouseEvent` `mouseReleased` on the host page passes through
  `before-mouse-event` the same way.
- **A drag that starts in a guest and leaves it sends the host every move with
  `buttons` 1**, both from a real mouse and from Playwright.
- **An HTML drag with no `dataTransfer` payload fires no `dragover`**; at least one
  `setData` call is needed.
- **A focus change inside any `<webview>` ends the input-method word the user is typing
  in the host.** Measured 2026-10-21, Electron 43.7.3, macOS 27.0 Pinyin through real
  keys in a tart VM: with "nihao" mid-composition in a host terminal, a guest page's
  `element.focus()` or `blur()` — from a CDP client (Playwright `click` on a button or
  a field, `pressSequentially`, `evaluate`), from main's `executeJavaScript`, with or
  without `Emulation.setFocusEmulationEnabled`, and after main's
  `webContents.focus()` on the host — left the host with `compositionstart` and no
  `compositionend`, and the Space that should pick 你好 typed nothing. The guest was
  hidden (`visibility:hidden`) in another session's Workbench. A navigation with no
  autofocus, a screenshot, an `evaluate` that moves no focus and a `fill` into the
  already-focused field kept the word. Plain typing with no word open is not affected.
  `webContents.getFocusedWebContents()` named that guest the whole time, while the
  host's xterm textarea held the caret. A guest page's own script moving focus has the
  same effect and no host-side hook can stop it.
- **A guest field losing the caret breaks the host's next input-method word, even with
  no word open at the time.** Measured 2026-12-03, Electron 43.8.7, macOS 27 Pinyin
  (cirruslabs golden-gate tart image) through real keys: once a `<webview>` page's
  text field gave the caret to a non-text target — a button, `<body>` by `blur()`, or a
  form sent with Enter that reloads the page — the next "nihao" typed in the host
  terminal came out as raw letters before the picked word ("n i好"), still 2 s later,
  in the same session's tab and in another's. A host `<textarea>` that is no terminal
  breaks the same way: with "你好" already typed in the workspace note, the next word
  left it as "你好n i好". Moving the caret field to field, a
  screenshot, a new tab, and typing into the already-focused field left it whole.
  What gave the word back, 3 of 3 each: in the host, focusing another hidden
  `<textarea>` and then the terminal's textarea again, in one go or one frame apart;
  `blur()` then `focus()` of the terminal's textarea a frame or a `setTimeout(0)`
  apart. What did not: `blur(); focus()` in one go, toggling `inputmode`, nudging the
  selection or the value, and main's `webContents.focus()` on the host. Neither the
  guest nor the host gets an event at that moment, so the guest's own `focusout` is
  the only signal. In Claude Code's fullscreen mode the terminal reports focus
  (`ESC[I`/`ESC[O`, CC§12), so a focus swap there types those unless dropped.
  The swap gives the word back even when no listener in the host hears it (same day and
  setup): with its `blur`, `focusout`, `focus` and `focusin` stopped at `window` in the
  capture phase (`stopImmediatePropagation`), the next word came out whole in the
  terminal, in the note's `<textarea>` and in the Workbench address bar's `<input>`,
  and each field kept its caret after the text already there (a React `onBlur` or
  `onFocus` on the field does not run). xterm then sends no focus report: in the hidden
  e2e window a terminal with `?1004h` on wrote `ESC[O` `ESC[I` for a plain blur and
  click, and nothing for the swap. What else the swap does to the field (Chrome
  158.0.8127.108 headless, the same day): a selected range stays selected in an
  `<input>` and in a `<textarea>`; a `<textarea>` scrolled 3000 px away from its caret
  stays there; a mouse drag that is selecting text goes on selecting; and a field whose
  text changed since it got the caret fires `change` at the swap, after which the real
  blur fires none.
- **The same break reaches a word typed inside another guest, and only that guest's own
  page gives it back.** Measured 2026-12-04, Electron 43.8.7, macOS 27 Pinyin (the same
  tart image) through real keys: with the caret in a field of a visible `<webview>` page
  — an `<input>`, a `<textarea>`, a `contenteditable` block — another session's hidden
  guest moving its caret from a field to a button made the next "nihao" come out as
  "n i好" in that field, every time (10 of 10). The host's active element is then the
  `<webview>`, so the host's swap has no field to work on. What gave the word back, 3
  of 3 each, run inside the page that holds the caret: `blur()` then `focus()` of the
  field in one go (in the host that does nothing) or a `setTimeout(0)` apart, and
  focusing a hidden `<textarea>` then the field again, in one go or a frame apart. What
  did not: main's `webContents.focus()` on that guest; and the host focusing a hidden
  `<textarea>` and then the `<webview>` again, which also moved the caret inside the
  page. A session preload script (`type: 'frame'`) runs in the guest's `srcdoc` iframe
  too, and `frame.send` to each of `mainFrame.framesInSubtree` reaches its
  `ipcRenderer.on`: with the preload doing `blur(); focus()` in whichever frame has
  `document.hasFocus()` and a text field as its active element, the next word came out
  whole in all three kinds of field and in an `<input>` inside the iframe. A guest the
  caret has left for the host terminal still answers `document.hasFocus()` true, keeps
  its field as active element and hears no `blur`, so only the host's active element —
  that `<webview>` or not — says which page holds the caret (such a page swapped anyway
  fired `change`; the word typed in the terminal still came out whole, 3 of 3). Inside
  one guest the frames do tell: a cross-site iframe (its own process) the caret has left
  for a field of the top frame answers `hasFocus()` false with `<body>` active, and the
  swap works in a field inside such an iframe too (hidden e2e window, the same day). A
  `<webview>` whose page crashed while it held the caret stays the host's active
  element, and sending to its frames (`mainFrame.framesInSubtree`, then `frame.send`)
  throws "Render frame was disposed before WebFrameMain could be accessed". A
  cross-site iframe whose own process was killed while its page lives on is another
  matter: it stays in `framesInSubtree`, `detached` and `isDestroyed()` both true, and
  `send` to it does nothing and throws nothing (reading its `url` or `osProcessId`
  throws that error; hidden e2e window, the same day). With the
  app in the background (Finder in front) the guest that held the caret hears no `blur`
  either and still answers `hasFocus()` true; the swap done then gave the word back
  once the app was in front again, 3 of 3, as the host's swap did for the terminal. The
  preload's isolated world can keep the swap from the page:
  `stopImmediatePropagation` in its own capture-phase `window` listeners for `blur`,
  `focusout`, `focus` and `focusin` stops the page's listeners for them, on the field
  and on `document` in the capture phase (hidden e2e window, the same day). The page
  then hears only `change`, when the field's text changed since it got the caret; a
  selected range in an `<input>` and the caret in the middle of a `contenteditable`
  stay where they were, and no `selectionchange` fires (the hidden-`<textarea>` swap
  fires one). A mouse drag that is selecting text in the field when the swap runs goes
  on to its end (CDP mouse, hidden e2e window, 2 of 2).
- **A word half typed inside a guest ends when any other guest moves its focus.** Same
  day and setup: with "nihao" open in a page's `<input>`, another session's hidden
  guest getting a Playwright `click` on a field, or a `focus()` from a field to a
  button or back, left raw "ni hao" in the field and the Space typed a space; with no
  focus move in the other guest the word was picked, 3 of 3. Holding the other guest's
  focus move until the word is picked keeps it (measured 2026-12-05, the same image and
  Electron): with the Playwright `click` on the other guest's field held from the
  word's `compositionstart` to its `compositionend`, as a session preload script hears
  them in an `<input>` of the top frame and of an iframe on another site, Space picked
  你好 and the click then landed, 30 of 30, where the same case without the hold left
  "ni hao ". With a `srcdoc` iframe in that place 9 of 30 left "ni hao " in it: main
  heard no word from the frame, though a listener in the frame's own page heard its
  `compositionstart` (the preload missing from the frame as in §14, with Playwright
  attached to the guest as the early reader: inferred, not checked).
  For that Pinyin word a listener in the page hears `compositionstart` and a
  `compositionupdate` per key (and one more at Space) with `isTrusted` true, then
  `compositionend` with `isTrusted` false, 2 of 2; a word made by CDP's
  `Input.imeSetComposition` and ended by `Input.insertText` reads the same (hidden e2e
  window, the same day). So `isTrusted` tells a word's start and keys from an event the
  page's own script dispatches (`new CompositionEvent`, always false), and cannot tell
  its end. A page that navigates away with such a word open fires no `compositionend`
  for it, and its `pagehide` listener still runs and its `ipcRenderer.send` from there
  reaches main (same window, same day: a hold ended only by `compositionend` lasted
  its full 8 s after the navigation, one ended in `pagehide` too was over at once).

## §11 `<webview>` guests: permissions

Unless marked otherwise, from the 2026-08-18 spikes run against this app's own Electron.

- **The handler's `origin` argument is empty**; the asking site is only in `details`
  (`requestingUrl` / `securityOrigin` / `embeddingOrigin`).
- **Microphone and camera arrive as ONE permission, `media`**, told apart by
  `mediaTypes` (request handler) or `mediaType` (check handler). `getDisplayMedia`
  arrives as `media` with empty or missing `mediaTypes`, not as `display-capture`
  (measured; Electron's docs do not say so). A denied permission reaches the page as a
  real error, not a hang — except a refused `getDisplayMedia()`, whose promise never
  settles (inferred, not checked).
- **Refusing `fullscreen` stops `enter-html-full-screen` from ever firing**, which turns
  page fullscreen off entirely (measured).
- **A session with no request handler grants everything**, so a page could open the
  camera on load. **A callback that is never called** holds the request and its
  WebContents for the life of the process, and the page's call waits forever.
- **Granting `openExternal` makes Electron call `shell.openExternal` itself**, skipping
  any allowlist the app checks; the target is in `details.externalURL`. Chromium gives
  that request no user-gesture flag; its own transient user activation lasts 5 s.
- **`setPermissionCheckHandler` is what `Notification.permission` and
  `navigator.permissions.query()` read**, on page load, with no user action behind it.
- **The check handler can only say granted or denied, never "prompt".** Returning `false`
  makes `query()` read `denied` for microphone, camera, geolocation and notifications, so
  a page that checks before it asks gives up without asking; returning `true` (or setting
  no check handler) reads `granted` and lets any page list device names before the person
  said yes (7 of 7 named, against 0 of 3 with `false`). A main-world patch that reads
  `denied` as `prompt` makes such a page ask, and the request handler runs. Measured
  2026-10-13 on Electron 43.7.3 in a hidden `BrowserWindow` with the fake media switch,
  one launch per variant, patching `Permissions.prototype.query`; and 2026-10-14 in this
  app's own `<webview>` guest, patching the `PermissionStatus.prototype.state` getter
  (BB-C72: `denied` ×4 without the patch, `prompt` ×4 with it). There `status.name` is
  Chromium's own name, not the one the page queried: `audio_capture` for `microphone`,
  `video_capture` for `camera`; `geolocation` and `notifications` keep theirs.
- **With no audio or video input device, `getUserMedia` rejects with `NotFoundError`
  before the request handler is asked** (measured on a Mac mini whose guest reported
  only `audiooutput`), so no prompt can appear.
- **`--use-fake-device-for-media-stream` gives a guest a fake mic and camera that still
  go through the request handler**: the prompt shows, Allow resolves `getUserMedia`,
  Deny rejects it with `NotAllowedError`. Measured 2026-09-24 on Electron 43.7.3, on the same
  device-less Mac mini: with the switch, BB-M01–M04 in `blackbox/bb-127-closeout.spec.ts`
  pass; without it, BB-16 (`browser-overlay.spec.ts`) and BB-C63
  (`browser-internalization.spec.ts`) get `NotFoundError` where they expect
  `NotAllowedError`.

## §12 `<webview>` guests: navigation, certificates, dialogs and PDFs

- **A remote page's `file://` link is refused inside the guest's renderer**: no
  `will-navigate`, no permission request, nothing main sees but a console line. To the
  user the link looks dead.
- **⌘+click and middle-click are not turned into `window.open`**, so the window-open
  handler never hears of them and the page navigates in place. A middle click fires
  only `auxclick`.
  A `window.open(url, '_blank', 'noopener')` called by the guest's preload inside that click
  does reach the handler, with `disposition` `'background-tab'`; a click on a
  `target=_blank` link that `executeJavaScript` makes in the link's frame, from a menu item,
  arrives as `'foreground-tab'`. Both show a `blob:` address the page made, also one made in
  an `<iframe>`. The first `did-start-navigation` of such a popup already names the opener's
  frame as `initiator`. The `context-menu` event's `suggestedFilename` is the link's
  `download` name. Measured 2026-12-27, Electron 43.9.1, in Koloft, in the test VM.
- **`alert` / `confirm` / `prompt` become native OS dialogs** that name no origin, sit
  outside the app window, and may not appear in a headless run.
- **`will-prevent-unload` is answered at once.** If main does not `preventDefault`, the
  page's `beforeunload` cancel wins, and a guest with such a handler can block its own
  navigation or close for good.
- **`certificate-error` and `login` (basic auth) exist only on `app`**, not per session:
  code for one partition has to check `contents.session` itself. Unhandled, Electron
  refuses the certificate and cancels the auth.
- **Chromium caches `setCertificateVerifyProc` answers per host**, so a proc installed
  again after the user clicks past a warning is never asked; the retry fails on the
  cached refusal.
- **`session.clearData()` leaves the HTTP auth cache and open connections.** A pooled
  TLS socket has already done its handshake, so a cleared certificate exception is not
  asked about again on it until `closeAllConnections()`.
- **Electron's built-in `file://` loader answers `ERR_FILE_NOT_FOUND` for a folder**;
  Chromium's folder-listing page is not wired in.
  `ses.fetch(request, { bypassCustomProtocolHandlers: true })` reaches that built-in
  loader without calling a custom `file` handler again.
- **A `protocol.handle` callback that throws shows up as `ERR_UNEXPECTED` (-9)**, not
  the error it threw. For a `file://` path that does not exist (a missing name, a path
  through a file, a broken link), that `ses.fetch` rejects with an error whose text
  holds `net::ERR_FILE_NOT_FOUND`; left uncaught, the guest fails with
  `-9 ERR_UNEXPECTED`, while without the custom handler it fails with
  `-6 ERR_FILE_NOT_FOUND`. A `Response` with status 404 and an HTML body is drawn as a
  page, with no `did-fail-load`.
- **The partition's `webRequest.onBeforeRequest` sees every `file://` load of a
  guest, with that guest's `webContentsId`** — a main-frame load (address bar, CDP
  `Page.navigate`, back/forward), an `<iframe>`, a `fetch` — even with a custom `file`
  handler installed, and `cancel` stops it before the handler runs. The handler's own
  `ses.fetch` shows up as a second request with no `webContentsId`. A history step
  (`goForward`) to a `file://` entry is a fresh request, not a back/forward-cache
  restore (seen once on 2026-10-25; no test holds it). An `http://` main-frame load started by the page itself (`location.href = …`)
  and a `fetch` reach it the same way, and answering the callback later, after an async
  DNS lookup, still holds the load until then. (Measured 2026-10-25, Electron's Chromium
  in the e2e suite: E-RW-41 fails with either cancel removed.)
- **No listener that can still cancel a request is told the IP it goes to**: the details
  of `onBeforeRequest`, `onBeforeSendHeaders` and `onHeadersReceived` carry no `ip`
  (read in Electron 43.8.1's `electron.d.ts`), and Chromium resolves the name on its own.
  A host name can only be judged by a separate DNS lookup made first, so a name whose
  answer changes between the two lookups (DNS rebinding) gets past such a check.
- **`onBeforeRequest` cannot move a websocket.** A page's `new WebSocket('ws://127.0.0.1:A/x')`
  reaches the listener with `resourceType: 'webSocket'` and the page's `webContentsId`;
  answered `{ redirectURL: 'ws://127.0.0.1:B/x' }`, the socket still opens to A, `ws.url`
  stays A's, and B never sees an upgrade. An http `fetch` redirected the same way reaches B.
  Answered `{ cancel: true }`, the page gets `error` then `close` 1006 with no reason, and A
  sees nothing. (2026-10-31, Electron 43.8.1, a hidden window on its own partition and two
  local servers with a hand-written websocket upgrade; scratch script.)
- **Chromium fetches `/favicon.ico` after every navigation**, so a server's request
  count sees one extra hit per page load.
- **The built-in PDF viewer (PDFium) keeps its page position to itself**: `scrollX` /
  `scrollY` cannot read it, so a reload loses it for good, and `findInPage` cannot
  search it — only the plugin's own find (⌘F reaching the guest) can.

## §13 `<webview>` guests: downloads and sound

- **Chromium MIME-sniffs even a `Content-Disposition: attachment` response**, and until
  the sniff settles the transfer belongs to the frame that asked, not the session. For
  a body that trickles in, the sniff settles only at its last byte, so closing that tab
  cancels the download. `x-content-type-options: nosniff` settles it at the headers.
- **`DownloadItem.getFilename()` flattens a traversal name**: `../../evil.sh` arrives
  as `_.._evil.sh`, which hides the traversal from a basename check.
- **Electron allows autoplay by default**, so a guest can play sound on load. A muted
  stream still counts as playing; only
  `autoplayPolicy: 'document-user-activation-required'` keeps a guest truly silent.
- **`isCurrentlyAudible()` gives false positives under load** (measured with 4 workers:
  audible for seconds on a guest whose `play()` was refused and which stayed muted).
  `isAudioMuted()` is the dependable signal.
- **A guest muted with `setAudioMuted(true)` in a hidden or minimized window still reads
  `isCurrentlyAudible()` true while it plays, and false about 2 s after the sound stops**,
  a silent stretch of the music included. Read once a second: an `<audio>` element and a
  WebAudio tone, muted from the start or as the window was hidden, read true all 330 s after
  `hide()`, 30 s minimized and 10 s after `app.hide()`; a page with no sound never did. A
  WebAudio gain of 0 and a `pause()` both read false from the second reading on, and true
  again a second after the sound came back. Measured 2026-12-29, Electron 43.9.1,
  macOS 27.2, a scratch app with a shown window in a macOS VM started with no sound.

## §14 `<webview>` guests: passing as Chrome

- **Electron sends no `Sec-CH-UA` Client Hints headers at all** (verified on live
  HTTPS), while real Chrome always sends the three low-entropy ones on secure pages. A
  Chrome user agent with no Client Hints gives the embedded browser away.
- **Google's sign-in gate reads these on the server** — `userAgentData` / Client Hints
  brands, `window.chrome.loadTimes` / `csi`, and `navigator.webdriver`. A guest whose UA
  says Chrome while its brands list only Chromium is marked as embedded (seen by hand,
  no date; which signals Google reads is inferred, not checked).
- **`navigator.userAgentData` may return a fresh object on each access**, so a patch has
  to go on its prototype, not on one instance.
- **A cross-site iframe's `navigator.userAgent` comes from `app.userAgentFallback`**, not
  from `session.setUserAgent` or `webContents.setUserAgent` — both leave the iframe
  saying `Electron/…` while the page above it says Chrome. Cloudflare Turnstile (the
  "Verify you are human" box, e.g. on login.twilio.com) runs in such an iframe and
  falls back to the checkbox, which then never passes. Measured 2026-09-29 on Electron
  43.7.3 with a plain Electron script, no automation: session UA only → checkbox;
  plus `webContents.setUserAgent` → checkbox; plus `app.userAgentFallback` → token in
  1.5 s, twice each. Turnstile passed even though the iframe's brands lacked "Google
  Chrome"; hCaptcha (below) did not.
- **A session `frame` preload runs only in the top frame unless the guest has
  `nodeIntegrationInSubFrames: true`**; with it, it also runs in cross-site iframes, still
  sandboxed and context-isolated. Measured 2026-10-11, Electron 43.7.3 / Chromium
  150.0.7871.250, on accounts.hcaptcha.com/demo: with the flag off, the hCaptcha iframes
  (newassets.hcaptcha.com) saw `brands` without "Google Chrome" and an empty
  `window.chrome`, while their own requests carried the session's injected
  `Sec-CH-UA: … "Google Chrome"` — a header/JS contradiction; with it on, both iframes
  showed the Chrome brand and `loadTimes`/`csi`/`app`, the iframes' own window property
  names were identical to flag-off, and `require`/`process`/`Buffer`/`electron` stayed
  undefined. Before the fix, Discord's developer portal kept refusing its hCaptcha in the
  guest (owner report); after it, the captcha passed by hand.
- **Even with that flag, the preload never runs in a same-origin iframe whose window a
  script of the parent touched before the frame's document loaded, nor in one a script
  filled with `document.write`.** Measured 2026-12-05, Electron 43.8.7, hidden e2e
  window, 6 of 6 loads of a page served from `127.0.0.1`: an `<iframe src>` to the same
  origin whose `contentWindow.document` the parent read while still parsing, and an
  `<iframe>` with no `src` filled by `contentWindow.document.open()`, `write()`,
  `close()`. In both, no `ipcRenderer.send` from the frame reached main (the probe
  build's preload sent one on its first line), a `frame.send` from main to it got no
  answer though `framesInSubtree` listed it, and `chrome.loadTimes`, which the preload
  sets in the page's world, was `undefined` there. The preload did run in a `srcdoc`
  iframe (untouched, or read first and then given its `srcdoc`), in an untouched
  same-origin `<iframe src>`, and in an `<iframe src>` to another site (`localhost`)
  whether or not the parent read it early. A CDP client attached to the guest can be
  that early reader: see §10 for a `srcdoc` iframe under Playwright.
- **Real Chrome's built-ins read as native**: `Function.prototype.toString` of `alert`,
  `confirm`, `prompt` gives `function alert() { [native code] }` (name = the key,
  length 0, no `prototype`); `getHighEntropyValues` length 1; the `brands` and
  `webdriver` getters `function get brands() { [native code] }` (name `get brands`);
  `chrome.loadTimes` / `chrome.csi` `function () { [native code] }` (name `""`, length 0,
  with a `prototype`); `webdriver` lives on `Navigator.prototype`, never on the
  `navigator` instance (Chrome 154, 2026-10-11). A JS patch that shows its source, or an
  own `navigator.webdriver`, is a tell real Chrome never has.
- **`navigator.webdriver` is natively `false` in a guest of a normally launched app**,
  even while a CDP client is attached through `webContents.debugger`; it is `true` when
  the app is launched by Playwright's `_electron` (its `--remote-debugging-port`), so in
  the e2e suite only (measured 2026-10-11, Electron 43.7.3).
- **`Accept-Language` comes from `session.setUserAgent`'s second argument**, sent with
  q-values (`en-US,zh-Hans-US;q=0.9`); without it the guest sends bare `en-US` while
  `navigator.languages` lists every system language (measured 2026-10-11).
- **Discord's developer portal refuses to create an application while a CDP client is
  attached to the guest**: `POST /api/v9/applications` → 403 `{"code": 50001}` after the
  hCaptcha passed, even on a freshly loaded page where a person did every click; the
  same tab passed after the client detached and the page reloaded. Measured 2026-10-11
  with playwright-cli 0.1.18 through Koloft's relay. Attached vs detached, the page
  could see only `prefers-color-scheme` forced to light, `document.hasFocus()` forced
  true (`Emulation.setFocusEmulationEnabled`), and console calls ~2 ms slower per 200;
  the request headers on the wire were identical. Which of these Discord reads: not
  probed yet.

## §15 Chrome extensions in Electron (electron-chrome-extensions)

- **Electron has no "disabled" state for an extension.** Switching one off means
  `removeExtension`, and `loadAllExtensions` brings it back next launch from its folder.
- **An unpacked extension's id comes from its folder path**: same path, same id; two
  copies in two folders are two extensions.
- **`extension-loaded` fires while `loadExtension` is still awaited**, before its
  promise resolves.
- **The library's gaps**: no `chrome.commands`, `declarativeNetRequest` (MV3 ad blockers
  are weakened), `sidePanel` or new-tab takeover. `storage.sync` falls back to local in
  service-worker and extension pages and fails softly (`lastError`) in content scripts,
  while `storage.local` works — measured; the Electron binding layer cannot shim it.
- **The action popup is placed only after the extension page reports a preferred size**
  — several frames after the window exists, and never for a page that reports none.
  Its gap under the address bar is 5 px. The library refuses to run an action when no
  current tab is selected.
- **The popup's `blur` fires only when another app takes focus**, not on a click
  elsewhere in the host window. If the popup's document is destroyed between keydown
  and keyup, the rest of the keystroke is lost.
- **Registration order**: the library registers its preload scripts in its constructor,
  and patches `chrome` from them. A preload registered later with
  `session.registerPreloadScript` runs after them, so it can alias `browser` onto the
  patched `chrome`; it must be registered before an extension's service worker starts.
  In the service-worker realm such a preload has no `location` at all.
- **Chromium's native `browser` global is a different object from `chrome`**, and the
  library patches only `chrome`. An extension that mixes the two (1Password does,
  observed) fails on its first `browser.windows.*` call. In real Chrome both names
  point to the same bindings.
- **`handleCRXProtocol` is per session**, not per library instance: the host window on
  the default session needs its own call to serve `crx://extension-icon/`. The library
  registers the privileged `crx` scheme itself only if it is imported before the app is
  ready; otherwise the app must register `crx` (bypassCSP) itself, or action icons do
  not load.
- **A content script with `run_at: document_start` can run before
  `document.documentElement` exists.**
- **Native messaging (read 2026-11-13 in electron-chrome-extensions 4.9.0's
  `dist/cjs/index.js`):** on macOS the library reads `<host>.json` from
  `/Library/Google/Chrome/NativeMessagingHosts`, then
  `~/Library/Application Support/Google/Chrome/NativeMessagingHosts`, then
  `NativeMessagingHosts` in the app's `userData`, and takes the first file that reads
  and has a valid shape; a missing or broken one is skipped with only a debug line. It
  spawns the host from the main process with the extension origin as its one argument —
  so the host's parent is the app itself. Two differences from Chrome, not yet seen
  happening: `receive`, a stdout `data` listener in the main process with no
  `try`, reads one message per chunk, so a message split over two chunks (or a chunk
  under 4 bytes) throws there, an uncaught exception in the main process, and a second
  message in the same chunk is dropped; `send` writes `message.length` (UTF-16 units,
  not bytes) as the length, so a message with non-ASCII text is cut short. On a Mac
  without Chrome, whether a host's installer writes to any of those folders is not
  probed.

## §16 CDP through `webContents.debugger`

- **Electron's own `Target.createTarget` returns nothing**, so a CDP client cannot open
  a page through it; a relay has to answer it itself.
- **The guest's own (root) session id arrives as an empty string, not undefined.**
  Passed on, it addresses page events to the browser session, and Playwright then
  reports "Frame has been detached" on the first `newPage` (measured).
- **Flat mode**: a guest announces its sub-targets (a cross-origin iframe, a worker) on
  the ROOT session, with the child's `sessionId` inside `params`.
- **A service worker can start paused, and a detach leaves it paused.** After
  `Target.setAutoAttach` with `waitForDebuggerOnStart: true` on a page, that page's
  service worker (and one a cross-origin iframe in it uses) comes as
  `Target.attachedToTarget` with `waitingForDebugger: true` when it is first installed
  and each time it starts again after stopping. Only `Runtime.runIfWaitingForDebugger`
  lets it go, answered once the worker runs. `Target.detachFromTarget`, or the debugger
  letting go, before that answer leaves the worker paused: every request it handles
  hangs, in every tab of that site, also after the debugger has left the page, until the
  worker is stopped. Now and then the detach comes before the pause takes hold and nothing
  hangs. With `filter: [{ type: 'service_worker', exclude: true }, {}]` in that
  `setAutoAttach` the worker is neither announced nor paused, and iframes still are
  announced; with `autoAttach: false` any filter is refused ("Target filter should be
  empty when disabling auto-attach"). With no debugger, 40 s of nothing to do stops a worker and the next request
  starts it in 2–10 ms. (Measured 2026-12-21, Electron 43.9.1, a scratch main script with
  `<webview>` guests in a hidden window, workers stopped with
  `ServiceWorker.stopAllWorkers`.)
- **Chrome's rules**: `Target.targetCreated` belongs to discovery and
  `Target.attachedToTarget` to auto-attach — a client that asked for one is not sent the
  other. `Target.setAutoAttach` never fails just because one target could not attach.
- **Input follows the window's focus, not the CDP target.** On a guest that is not the
  host's focused element, `Input.insertText` answers ok and changes nothing, and
  `Input.dispatchKeyEvent` lands wherever the user's focus is (measured: an agent's form
  fill went into the TUI the user was typing in). A real `Input.dispatchMouseEvent`
  mousedown makes the guest the window's focused frame and takes the host's focus
  (measured). An in-page `focus()` moves nothing in the host.
- **`Page.reload` sent to a guest's `webContents.debugger` reloads the whole Koloft
  window, not the guest**; the guest goes with it. Measured 2026-10-08, Electron 43.7.3 /
  Chromium 150.0.7871.250, by watching the host's main-frame `did-start-navigation` in an
  e2e run: a bare `sendCommand('Page.reload')` from main, Playwright's `page.reload()`
  and the real `playwright-cli reload` (0.1.18) each reloaded the host. The guest's own
  `webContents.reload()` / `reloadIgnoringCache()`, an in-page `location.reload()`,
  `Page.navigate`, `Page.stopLoading`, Playwright's back/forward and DevTools' own reload
  of that guest each left the host alone.
- **A page nobody sees can be captured whole, through CDP.** Measured 2026-10-19,
  Electron 43.7.3, macOS 27.0 on a Retina screen (device scale 2), by a scratch main
  script loading a 3200 px tall page (blue top, red bottom) from a `file://` path and
  from a `127.0.0.1` server, with the Dock icon hidden:
  - In a `BrowserWindow` built with `show: false`, a `WebContentsView` added to no
    window (bounds set), and a `WebContentsView` inside a hidden window, `debugger`
    `Page.captureScreenshot` with `captureBeyondViewport: true` and a clip of
    `Page.getLayoutMetrics`' `cssContentSize` answered in about 0.2 s with the whole
    page at device scale (2560×6400, the red bottom present). No window became visible
    or focused (`getFocusedWindow()` stayed null).
  - `webContents.capturePage()` gave only the viewport in the hidden window, and threw
    "Current display surface not available for capture" for a view in no window or in
    a hidden window. Making the hidden window as tall as the page
    (`setContentSize`) and then `capturePage()` gave the whole page.
  - With `paintWhenInitiallyHidden: false`, `capturePage()` threw the same error and the
    CDP capture never answered. `webPreferences.offscreen: true` captured at scale 1; in
    a view in no window it ignored the bounds (CDP saw a page 61 px wide) and
    `capturePage()` came back empty. A view with no bounds set: "Cannot take
    screenshot with 0 width."
  - **One capture is at most 16384 device pixels on a side** (the GPU's
    `max_texture_size`): at device scale 2, an 8000 px tall page captured
    (2560×16000), an 8400 px one never answered. Past the limit the capture hangs
    rather than fails, and the GPU process logs "Invalid size … max_texture_size=16384"
    and restarts. Two ways under it,
    both measured: `clip.scale` 0.5 (a 16000 px page as 1280×16000), or clips of at
    most 8000 CSS px down the page (a 40000 px page as five 2560×16000 images in
    1.3 s, the last ending in red).
  - **A page that sends itself elsewhere while loading resolves `loadURL` early.**
    Measured 2026-10-20, same Electron, a `WebContentsView` in no window loading pages
    from a `127.0.0.1` server: a 302, a `location.replace` in the first script and a
    `<meta http-equiv="refresh" content="0">` each resolved `loadURL` (none rejected)
    while `isLoading()` was still true; after `did-stop-loading` the view showed the
    page it was sent to. A `history.pushState` changed only the address. A redirect
    from a 300 ms timer had not happened by `did-stop-loading` plus 0.8 s.
- **A second `about:blank` load is a second navigation**: a CDP client that grabbed the
  page between the two is left holding a detached frame (measured with a real client).
- **`webContents.debugger` and the DevTools window can hold one guest at the same time**,
  whichever comes first, and neither is thrown off (measured on Electron 43 /
  Chromium 150).
- **One `debugger.attach` per guest; two users share it.** A second `attach` on the same
  guest throws "Debugger is already attached to the target". Measured 2026-10-27,
  Electron 43.8.1 / Chromium 150.0.7871.250, in the built app: with a real Playwright
  client attached through Koloft's relay, main ran a whole element pick (below) through
  the same attachment, with no attach or detach of its own; afterwards the client's
  click, an element handle taken before the pick, a locator, a screenshot and a
  navigation all still worked. The pick's `Overlay.*` events reach the client too, and
  Playwright ignores them.
- **Picking an element in a guest** (same measurement, plus a scratch main script with a
  `<webview>` in a `show: false` window, input sent with `Input.dispatchMouseEvent`):
  `Overlay.setInspectMode {mode: 'searchForNode'}` outlines the element under the mouse
  and a click sends `Overlay.inspectNodeRequested {backendNodeId}`; the page's own click
  handler ran 0 times. `CSS.getComputedStyleForNode` gave 481 properties. `DOM.getBoxModel`
  is in viewport coordinates while the `Page.captureScreenshot` clip is in page
  coordinates: with the page scrolled 1040 px, a clip straight from the box model came
  back as an empty transparent picture; adding `Page.getLayoutMetrics`'
  `cssVisualViewport.pageX/pageY` gave the element.
- **A cross-origin iframe in a guest is its own target, and inspect mode does not reach
  it from the guest's session.** Measured 2026-10-28, same Electron, in the built app,
  with a page on `127.0.0.1` holding an iframe from `localhost` (its own renderer
  process): with `Overlay.setInspectMode` on the guest's root session only, a click in
  the iframe reached the iframe's page and no `inspectNodeRequested` came. From the
  root session, `Target.getTargets` lists every target of the app (the host page too);
  the iframe is `type: 'iframe'` with `parentId` the guest's own target id
  (`Target.getTargetInfo`). `Target.attachToTarget {flatten: true}` on it gives a
  session where the same inspect mode works: the click is held, and
  `inspectNodeRequested` arrives with that session id. The iframe's box model is in its
  own viewport; `DOM.getFrameOwner {frameId: <iframe target id>}` on the parent session
  plus that owner's content box gives the offset in the guest.
  - That attach sends `Target.attachedToTarget`, and its detach
    `Target.detachedFromTarget`, on the guest's root session — the session a relay
    client listens on. Passed on to a Playwright client that drives the page, they made
    it drop its own frame for that iframe (measured: `frame.isDetached()` came back
    undefined, the frame gone from `page.frames()`); kept from the client, its frame
    still evaluated afterwards.
  - The guest can attach to its own target the same way (`Target.attachToTarget
    {targetId: <its own id>, flatten: true}` from its root session): inspect mode, DOM and
    CSS work in that session (measured the same day, e2e BP-01). Iframes attached from
    that session kept a Playwright client's own iframe frame alive (BP-08), which the
    root-session attach above did not; that their announcements land on that session
    rather than the root one is inferred from this, not read off the wire.
  - `Page.captureScreenshot` from the guest's root session draws the iframe's area
    transparent (a clip on a red button inside it came back all 0,0,0,0), also with
    `captureBeyondViewport`. The guest's own `webContents.capturePage(rect)`, with
    `rect` in the viewport's DIP, drew it (centre pixel the button's red).
- **Where Playwright sends input for a frame, and what an in-page copy of it needs.**
  Measured 2026-12-10, Electron 43.9.1 / macOS 27.2.1, in the built app (e2e BB-69,
  `cdp-log.txt`), a page on `127.0.0.1` holding a same-origin iframe and one from
  `localhost` (its own target), with a Playwright client through the relay:
  - `frame.click()`, `frame.fill()` and `frame.press()` in either iframe send every
    `Input.dispatchMouseEvent`, `Input.insertText` and `Input.dispatchKeyEvent` on the
    page's own (root) session, the mouse point in the top page's viewport. Run as a
    script there, `document.elementFromPoint` gives the `<iframe>` element, and after
    the focus moved into a frame `document.activeElement` is that `<iframe>`, for the
    out-of-process frame too. Fired at the `<iframe>`, the click ran the parent's
    `body` click handler and none in the frame; the text went nowhere.
  - `Runtime.evaluate` handing back that `<iframe>` as a node, `DOM.describeNode
    {objectId}` gives the frame's id in `node.frameId` (for the out-of-process frame,
    its target id, the one in the client's `Target.attachedToTarget`), and
    `DOM.getBoxModel {objectId}`'s `content` quad its place in the viewport of the
    topmost frame of that process, not of the frame that holds it: for a same-origin
    iframe inside a same-origin iframe, taking the outer frame's corner off first and
    then the inner one's missed the button; taking only the inner one's corner off
    the top page's point hit it. The same script, run with the point so moved on the
    frame's own session (out of process, where its own viewport starts again) or in
    `Page.createIsolatedWorld {frameId}` (same process), clicked and typed in the frame.
  - A click inside a frame leaves the parent's `document.activeElement` where it was
    unless something focuses the `<iframe>`: with an `<input>` of the parent focused,
    a click on plain text in the frame and then `keyboard.type` put the text in the
    parent's input. `focus()` on the `<iframe>` at the press moved it there.
  - On the out-of-process frame's session, `execCommand('insertText')` in its focused
    field typed, but `execCommand('delete')` for a Backspace removed nothing until
    `Emulation.setFocusEmulationEnabled {enabled: true}` was sent on that session too
    (one run each way); Playwright sends it on the root session only.
  - A cross-origin iframe with a 7 px border and 23 px padding made Playwright's own
    hit check before the click report "`<html>` intercepts pointer events" and retry
    until its timeout; with no border or padding it went on. The offset is
    Playwright's own: its out-of-process frame's `_framePosition`
    (`playwright-core/lib/coreBundle.js` in the version this repo pins) answers the
    `<iframe>`'s `boundingBox()`, its border box, with neither border nor padding
    added (read in the source, not traced on the wire).
- **Real input into an iframe of a guest, and a picture of it.** Measured 2026-11-11,
  Electron 43.8.6 / macOS 27.0, by a scratch main script: a host page with two
  `<webview>`s (one with a visible box, one `visibility:hidden`), each showing a page
  on `127.0.0.1` with an iframe from `localhost` (its own target) that counts clicks
  and holds a text field. On this Mac in a window never shown (app not active), and
  in a tart VM with the window shown and focused, and shown with the display asleep
  (Electron's idle state `locked`):
  - A real `Input.dispatchMouseEvent` (moved, pressed, released) on the guest's root
    session at a point over the iframe ran the iframe's click handler with
    `isTrusted: true` when the guest had a visible box. On the `visibility:hidden`
    guest the same click ran the parent page's handler instead, and the iframe's not
    at all.
  - Through the iframe's own session (`Target.attachToTarget {flatten: true}`), the
    same command with the iframe's own coordinates landed in every one of those
    states, on the `visibility:hidden` guest too; `Input.dispatchKeyEvent` and
    `Input.insertText` on that session typed into the iframe's field.
    `Page.captureScreenshot` on that session fails: "Command can only be executed on
    top-level targets".
  - Either real click made the `<webview>` the host's `document.activeElement` and
    the host's `document.hasFocus()` false, taking the caret from a focused host
    field; the keys that followed went to the iframe, none to the host field.
  - `webContents.sendInputEvent` `mouseDown` + `mouseUp` on the guest ran no click
    handler in the iframe, in any state.
  - The guest's `capturePage(rect)` and a root-session `Page.captureScreenshot` with
    a `clip` both drew the iframe in its place (the button's red inside it, the
    page's blue beside it) for the guest with a visible box, display asleep included.
    The transparent iframe of 2026-10-28 above did not show here; what differs is not
    known.
  - **`capturePage()` with no rect can draw the iframe in the wrong place.** In the
    VM, 7 of 12 such captures drew the iframe's content at the picture's top-left
    corner instead of at its (100, 150), while the page reported no scroll and the
    iframe at (100, 150); the `capturePage(rect)` and CDP `clip` captures of the
    whole viewport taken right before were right every time (6 of 6). On the Mac's
    own screen the no-rect capture was right.
  - **In a window hidden by `hide()`, with background throttling on,** the picture
    and both kinds of click worked in 11 of 11 rounds of launches that were not the
    first after the VM booted (up to 30 s after hiding). In the first Electron launch
    after each of 5 VM boots, commands went unanswered for 8 s in the first round
    (`Input.dispatchMouseEvent`, the host's `executeJavaScript`), and in 2 of the 5
    the root-session clicks ran no handler in the second round either, while the
    click through the iframe's own session landed in the second round in all 5. With
    `backgroundThrottling: false` (2 rounds, not a first launch), and with
    `setBackgroundThrottling(false)` called right after `hide()` (4 rounds that were
    not a first launch), nothing went unanswered; a first launch with that call still
    had unanswered commands. Whether the fresh boot or the hidden window caused them
    was not separated.
  - With the screen locked (`SACLockScreenImmediate`, Electron's idle state
    `locked`) and the window shown: the picture and both kinds of click worked.
- **A frame from the page's own site is not a target of its own.** Same day and
  script family, real pages in a never-shown window: the frames of the reCAPTCHA demo
  on `www.google.com` and of the hCaptcha demo (page on `accounts.hcaptcha.com`,
  frames on `newassets.hcaptcha.com`) were in `Page.getFrameTree` and not in
  `Target.getTargets`; `Page.createIsolatedWorld {frameId}` plus `Runtime.evaluate
  {contextId}` read their DOM, and `DOM.getFrameOwner` plus `DOM.getBoxModel` gave
  their place in the page. A Turnstile frame (`challenges.cloudflare.com`) on another
  site's page was a target of its own, and no element in it could be found from
  script (a closed shadow tree). One real root-session click on the reCAPTCHA demo's
  28 px tick box set `aria-checked="true"` (1 of 1); one on hCaptcha's tick box
  opened its picture question, which is a single 500 × 470 `<canvas>` with no element
  per picture. A Cloudflare whole-page check ("Just a moment…") moved on 9 s after
  one click through its Turnstile frame's own session, but a load of the same address
  minutes later, in the same profile, was past the check with no click, so the click
  is not shown to be what passed it.
- **The same picture and click inside Koloft, and how page zoom maps them.** Measured
  2026-11-12, Electron 43.8.6, the built app in the e2e suite's never-shown window
  (`discord-page-tap.spec.ts`), a Workbench page on `127.0.0.1` with an iframe from
  `localhost` that counts clicks, the page zoomed to 1.5 with `setZoomFactor`:
  - `capturePage(rect)` takes the rect in zoomed pixels: the page's CSS box times the
    zoom factor drew the iframe in its place.
  - `Input.dispatchMouseEvent` takes the page's own CSS pixels, not zoomed ones: at
    the CSS point it landed in the iframe (`isTrusted: true`); at that point times 1.5
    it missed (title unchanged after 20 s).
  - A page whose session was not the one on screen gave no picture
    (`capturePage(rect)` did not answer in 20 s) until the Workbench rendered it as a
    staged page (§9); then the picture and the click both worked. With a Playwright
    client attached through the relay (which turns on focus emulation), the picture and
    the click worked the same, staged or not (one run each; no test keeps this case).
  - The Koloft window zoomed to 1.25 with the host's `setZoomFactor`, on a 2× display:
    the guest's `devicePixelRatio` read 2.5 and its `innerWidth` 558 against the host's
    1152, so the guest took the window's zoom on; `devicePixelRatio` over the display's
    scale gave the right rect, and the guest's `getZoomFactor()` also read 1.25 in this
    run (the "answers 1" case of §8 did not show). Taps at the page's CSS points landed.

## §17 Playwright as a CDP client

- **A snapshot shows what a password box holds, in plain text.** After `playwright-cli
  fill '#p' <text>` on an `<input type=password>` in a Workbench tab, `playwright-cli
  snapshot` printed `textbox "pw" [active]: <text>`. So a secret left in a page field
  reaches the session's transcript the next time it looks at the page. Measured
  2026-10-15 with Koloft's playwright-cli through its relay on a `data:` page.
- **What `connectOverCDP` expects** (measured against playwright-core 1.62 where
  marked): right after the handshake it sends `Target.getTargetInfo` with no `targetId`,
  asking for the browser's own target, and drops the connection on an error (measured).
  Every attached target must have type `page` (it refuses a `<webview>` type) and a
  non-empty `browserContextId`. A page announced twice is rejected ("Duplicate
  target"); a page it is told has detached is dropped at once (measured: one page seen
  where two had just opened). A failed `Target.setAutoAttach` reads as "there is no
  browser" and rejects the whole connection. The handshake has 30 s in all, and the
  default command timeout is also 30 s.
- **`playwright-cli` gives each action 5 s by default** (`timeouts.action: 5e3`,
  navigation 60 s), read 2026-10-21 in the default config of the playwright-core that
  `@playwright/cli` bundles in this repo's `node_modules`; read again 2026-12-07 in
  `coreBundle.js` of @playwright/cli 0.1.23 (playwright-core 1.65.0-alpha-2026-10-30),
  still `action: 5e3`, and the same in playwright-core 1.66.0-alpha-2026-11-18, which
  @playwright/cli 0.1.25 depends on (`npm view`, then `npm pack`). A relay that holds a click longer than that makes the agent's
  action fail on its side while the command still runs later.
- **What a click sends, and what it sends once it timed out.** A Playwright
  `page.click` (playwright-core 1.65 alpha through Koloft's relay, hidden e2e window,
  2026-12-07, `KOLOFT_CDP_LOG`) on a button ready to click sends six
  `Runtime.callFunctionOn`, `DOM.scrollIntoViewIfNeeded` and `DOM.getContentQuads`,
  then three `Input.dispatchMouseEvent` (moved, pressed, released); the whole action
  took 12–25 ms, 6 of 6. With a word open in another page from before the click, the
  relay held its first `Runtime.callFunctionOn`, the click failed at 5 s with "Timeout
  5000ms exceeded", and once the word was picked the held command ran and nothing more
  came: no `Input.*`, and the button's click count did not change. So for a click,
  only an `Input.*` command that was itself held, because the word opened in the
  middle of the action, can land after the client gave up. Actions that change the
  page with no `Input.*` command (`selectOption`, `setInputFiles`) are not probed yet.
- **An action's commands come with gaps of at most 500 ms between them, unless the
  caller asks for a longer `delay`; separate actions have a pause between them.** Between two tries of one action Playwright
  waits 0, 20, 100, 100, then 500 ms (`_retryAction`'s `waitTime`, read 2026-12-07 in
  the `coreBundle.js` of playwright-core 1.65.0-alpha-2026-10-30). The other
  `progress.wait` calls there are a `delay` the caller asks for (the `delay` option of
  `type`, `press` and `click`, as long as the caller sets it), a wait run alongside a
  double `requestAnimationFrame` evaluate that is underway the whole time, and waits
  outside CDP (HTTP retries, Android). Read only, not run. Through Koloft's
  relay the same day (hidden e2e window, a relay trace that marked each command
  arriving after more than 1 s with none of that client's commands underway): a
  click on a button shown only 3 s after the page asked for it took 1.8 s and was
  one such run; a click after 1.5 s or 5 s of no activity started a new run each
  time, so no command stays unanswered between actions; two clicks sent back to back
  made one run with the click before them. That run used the Playwright library as the
  client; through the playwright-cli daemon it is inferred, not checked. playwright-mcp's own action timeout is
  inferred, not checked, to be the same 5 s, as it reads the same `defaultConfig`.
- **After its server went away, a client comes back only at the same address.** With the
  relay stopped and started again at the same port and path, playwright MCP 0.0.88 connected
  again by itself at its next call; `playwright-cli` 0.1.25 said the browser is not open,
  "please run open first", and worked after one more `open`. Measured 2026-12-21.
- **When its server goes away, `playwright-cli`'s daemon ends at once and leaves no trace
  that a page was open**: 50 ms after the connection was cut its `<session>.session` file
  was gone, as after `close`; only `<session>.err` stays, after both. To go on, what the
  command does to the pages differs:
  - `open` with no address is `goto about:blank` on the first page it is shown, so it
    takes the agent off its page. `attach --cdp=<address>` opens, reloads and navigates
    nothing (a value set in the page was still there); it takes a snapshot of the first
    page, which is then the current one, whichever was current before.
  - So after `attach` the refs `e2`, `e3`, … are counted anew, and a ref from before can
    name another element.
  - With no page shown, `attach` makes one, and prints `- Page URL: about:blank`.
  - The output of `tab-new`, `tab-select`, `tab-close` and `tab-list` lists the pages, one
    `- <index>: [<title>](<address>)` a line with `(current) ` before the current one's
    title; `tab-new` with an address prints that list twice. `open` and `attach` list the
    pages only when there is more than one.
  - With nothing behind the address, `attach` and `open` end with an error in the time the
    tool takes to start (0.7 s in a VM), and no browser of its own is started. A refusal's
    WebSocket close reason is in the error's text.

  (Measured 2026-12-24, @playwright/cli 0.1.25 on Node 24, macOS: a headless Chrome behind
  a small TCP forwarder that was cut and opened again, and Koloft killed and opened again
  in a VM, and on Linux in the Docker SSH lab.)
- **Playwright never lets a page's paused service worker go; it only detaches from it.**
  On each page session it sends `Target.setAutoAttach` with `waitForDebuggerOnStart:
  true`; for a `service_worker` announced there it sends `Target.detachFromTarget` and
  nothing else, while for a dedicated worker or an iframe it does send
  `Runtime.runIfWaitingForDebugger`. In Chrome the browser's own session, which is told
  of every service worker, lets it go; Koloft's relay announces only pages there, so a
  worker the page session hears of stays paused (§16). Seen through the relay 2026-12-21 with @playwright/mcp 0.0.88
  (playwright-core 1.67.0-alpha-2026-12-17) and @playwright/cli 0.1.25
  (1.66.0-alpha-2026-11-18); the code was read in both and in 1.65.2.
- **`context.newCDPSession(page)` and `browser.newBrowserCDPSession()` start with
  `Target.attachToBrowserTarget`**, then attach a second session to the page
  (`Target.attachToTarget`) on the session that answers, so a relay that gives each page
  one session cannot serve them by answering that one command (read in playwright-core
  1.65.2, 2026-12-21).
- **Target id must equal main-frame id.** Playwright stores a page's session by target
  id and looks it up by main-frame id (crPage.ts); in Chrome both are the same 32-hex
  string, so made-up target ids break every page action with "Frame has been detached"
  (measured).
- **A socket the server closes before Playwright's first command hangs
  `connectOverCDP` for its whole timeout** (measured: 30 s in one e2e spec, 6 s in
  another).
- **playwright-mcp reads `PLAYWRIGHT_MCP_CDP_ENDPOINT`** with no other setup, and an
  injected endpoint wins over the tool's own `--isolated` flag.
- **playwright-mcp keeps the endpoint it started with, connects at a tool call, and
  connects again at the next call once a connection has closed.** With nothing at the
  address the call fails at once and the server lives on; once something answers there,
  the next call works. So its address must stay the same for as long as it runs.
  - An endpoint that answers the WebSocket upgrade with an HTTP error is quoted to the
    model whole: `Error: async initializeServer: WebSocket error: ws://127.0.0.1:43279/
    503 Service Unavailable`, then the response body.
  - The error names the endpoint **without its query** (`stripQueryParams` in
    `coreBundle.js`), so a secret in the query stays out of the transcript, and one in
    the path does not.
  - A connection whose far end stopped answering without closing is not noticed; closing
    it on the near side makes the next call connect again.

  (Measured 2026-12-22, @playwright/mcp 0.0.88 on Node 22 in the e2e sshd image, over
  stdio, through `src/main/remote/browserRelay.ts` to a headless Chrome on the Mac: no
  address, an address, its port closed, a new port, the old port stopped with SIGSTOP and
  a new one, the address taken away. Seven `browser_navigate` calls, one run; the far end
  that stopped answering was only tried with the near side closed.) With the far end
  stopped and nothing closed, as while the Mac sleeps, a call still ends by itself: a first
  connection after 30 s, `browser_navigate` on an open one after 60 s, `browser_snapshot`
  after 30 s, each as a `TimeoutError` that names no cause (measured 2026-12-22, same
  version, on macOS, one run).
- **playwright-mcp sends a notification between its replies**: 0.0.82 (Playwright
  1.64 alpha) writes `notifications/tools/list_changed`, a message with no `id`,
  after the `initialize` reply and before the first tool result (measured
  2026-09-23, reading its stdout). A client that counts lines as replies stops one
  reply early.
- **When playwright-mcp or playwright-cli starts a browser of its own, it is the
  machine's Google Chrome**, not the ms-playwright bundle; it can be told apart by
  Playwright's launch flag `--disable-field-trial-config`, not by its path.
- **A `connectOverCDP` rejection left unhandled for even one tick takes down the
  Playwright driver session**, so a call expected to be refused needs its rejection
  handler attached as soon as it is made.
- **`connectOverCDP` attaches to every target it is told about, which loads it**; only
  a bare WebSocket CDP client can see a tab as listed but not loaded.
- **`Browser.version()` and `contexts()` are local state** and still answer on a dead
  socket; only a real round trip (such as `page.evaluate`) shows the client is alive.
- **playwright-cli runs one background daemon per (workspace, session name), machine
  wide, and the daemon keeps the env of the process that ran `open`** (measured
  2026-09-24 on @playwright/cli 0.1.18 / playwright-core 1.63 and 0.1.21 / 1.64 alpha:
  session B's `goto` with no `open` navigated session A's page inside A's Koloft tab). The
  session name is the `-s`
  flag, else `PLAYWRIGHT_CLI_SESSION`, else `default`; the workspace is the nearest
  directory holding a `.playwright` folder, else the playwright-core install root, so
  every directory without that marker shares one bucket (read in
  `lib/tools/cli-client/registry.js` and `session.js`). A browser the cli starts itself is headless
  unless `--headed` (read in `resolveCLIConfigForCLI`); playwright-mcp's default is headed.
- **playwright-mcp and playwright-cli drive the first page they are shown.** On attach
  the shared MCP context walks `browserContext.pages()` in the order the targets were
  announced and makes the first one its current tab; `goto` / `browser_navigate` go to
  that tab, and a new page is created only when there is none (read in the
  `coreBundle.js` of playwright-cli 0.1.18, playwright-core 1.63.0-alpha-2026-08-05,
  2026-09-24). So every tab the relay lists is a tab the agent may navigate away.
- **The same context refuses `file:` URLs** ("Access to "file:" protocol is blocked")
  unless `allowUnrestrictedFileAccess` is set, which the CLI and MCP read from
  `PLAYWRIGHT_MCP_ALLOW_UNRESTRICTED_FILE_ACCESS` (measured 2026-09-24 with
  playwright-cli 0.1.18 against Koloft's relay, `test/e2e/real-tools-smoke.spec.ts`:
  `open file://…` fails with that message on the endpoint alone and succeeds with the
  variable set to `1`).
- **playwright-cli writes its files into `.playwright-cli/` in the working folder unless
  `PLAYWRIGHT_MCP_OUTPUT_DIR` names another folder**, which it makes if missing. With the
  variable unset, `open` in a git repo put its page snapshot at
  `.playwright-cli/page-<time>.yml`; with it set, `open`'s snapshot (on the Workbench
  relay and on a browser of its own) and `screenshot`'s png (on a browser of its own; on
  the relay it hit the 5 s action limit) landed in that folder and the repo got nothing.
  The daemon keeps the folder it was given at `open`: a later `screenshot` run without
  the variable still wrote there. An explicit `screenshot --filename=x.png` is still
  relative to the working folder, and the tracing commands use a fixed
  `.playwright-cli/trace` (read in `coreBundle.js`, not run). Under Claude Code's own
  Bash sandbox (`sandbox.enabled`, CC 2.1.310) `open` fails before any of this, with
  `EPERM` on its daemon file under `~/Library/Caches/ms-playwright/daemon/`, whether the
  variable is set or not. (Measured 2026-10-25 with @playwright/cli 0.1.22 as Koloft
  0.54.0 ships it.) On a Linux machine over SSH (Docker lab, Debian, @playwright/cli
  0.1.23 through Koloft's machine wrapper, 2026-12-03) it is the same: unset, a remote
  tab's first `open` put `page-<time>.yml` and two `console-<time>.log` into
  `.playwright-cli/` of the project; set, they went to that folder and the project got
  nothing. The folder it makes takes the process's umask (under 022: the folder 0755, the
  files 0644). So a fixed name under `/tmp` is one account's: a second account's `mkdir`
  of its own folder under `/tmp/koloft-playwright` made by the first failed with
  "Permission denied", and that account could read the first one's snapshot. `~/.koloft`
  there was 0755 too; only a parent folder made 0700 keeps the snapshots from other
  accounts. The snapshot path `open` prints is relative to the working folder
  (`../.koloft/…` from the project).
- **Two installs of playwright-cli share a daemon only through a `.playwright`
  folder.** Without one, each install's own root names its bucket, so the same session
  name in the same folder gave two daemons, each reading its own page. With a
  `.playwright` folder in the working folder both used one bucket: 0.1.18 refused to
  talk to a daemon 0.1.22 had started ("Client is v1.63.0-alpha-2026-08-05, session
  'koloft-tab1' is v1.64.0-alpha-1790635538000. Run playwright-cli -s=koloft-tab1 open to
  restart the browser session."), its `open` replaced that daemon, and 0.1.22's next
  `eval` then read the page 0.1.18 had opened. (Measured 2026-10-11, @playwright/cli
  0.1.22 run on Electron 43.7.3's Node and a global 0.1.18 on Node 24, two headless
  Chromes, a temporary `HOME`.)
- **Without `NO_UPDATE_NOTIFIER` (or `CI`) the CLI asks npm once a day for a newer
  version**, prints a boxed "Update available … npm install -g" notice to stderr, and on
  the same check prints a "skill … does not match the tool version" box for each
  `.claude/skills/playwright-cli` or `.agents/skills/playwright-cli` under the working
  folder whose `SKILL.md` differs from its own (read in `playwright-cli.js` and
  `skillCheck.js` of 0.1.22; with the variable set, neither check runs).
- **A refused CDP connection is reported at once.** Against Koloft's relay holding a
  Playwright MCP client for the same tab, `playwright-cli open` failed in 0.3 s with
  "Target page, context or browser has been closed … this endpoint already has a client"
  (the relay's 1008 close reason), and an MCP `browser_navigate` refused the same way
  while the CLI held the tab answered at once; once the holder exited, the other
  connected in 0.4 s. (Measured 2026-10-11, @playwright/cli 0.1.22, @playwright/mcp
  0.0.83 on Node 24, a Koloft dev build.)

## §18 Playwright and Electron in the e2e suite

- **A Playwright `Page` never recovers from a renderer crash**: every later call, even
  `reload()`, rejects with "Page crashed", while the Electron side is fine. A
  `webContents.executeJavaScript` made before the reloaded document commits is queued
  on the dead renderer and never settles; wait for `domcontentloaded` first.
- **`electronApp.windows()` includes webview guests and leaves out hidden windows**;
  count with `BrowserWindow.getAllWindows()`.
- **`fill()` and `pressSequentially()` silently do nothing on a `<webview>` guest** until
  a real click has landed inside it (Playwright issue #9729, closed wontfix).
- **A dynamic `import()` of a `file://` chunk shows up as a `request` event.**
- **xterm's `.xterm-screen` covers the row spans**, so `locator.click()` fails its
  actionability check there; the link provider needs a hover then a click, and the DOM
  renderer keeps rewriting spans, so one found by one call may be detached by the next.
- **Electron's window drag area and Chromium's native drag start sit below Playwright's
  synthetic events**, so a test cannot click through them; it can only check the DOM
  shape (`app-region`, element order, a cancelled mousedown).
- **The `list` reporter (the suite's only one) drops attachments** (seen: the first
  diagnostic sent only as an attachment left nothing behind); a diagnostic has to be
  written to a file under `testInfo.outputPath`, which stays on disk.
- **A `click()` in a `<webview>` guest that opens a blocking JS dialog (`alert`,
  `confirm`, `prompt`) does not settle until the dialog is answered**: the dialog blocks
  the guest's input ack that the click waits for. Awaiting the click first deadlocks the
  test, so start it, answer the modal, then await it.
- **CDP can drive an input-method composition in a hidden window.**
  `Input.imeSetComposition` fires `compositionstart`/`compositionupdate` and
  `insertCompositionText` input events with `isComposing: true`; `Input.insertText` then
  commits the text and fires `compositionend`. A key sent with `Input.dispatchKeyEvent`
  while the composition is open arrives as a `keydown` with `isComposing: true` and
  whatever `keyCode` it was given; a `rawKeyDown` Enter neither ends the composition nor
  inserts a newline. xterm reacts to that keyCode: keyCode 13 makes its
  CompositionHelper finish the composition early, and in a Koloft session terminal
  neither the committed text nor any later key reached the session; keyCode 229 is
  ignored as an IME key, and the commit and the next Enter arrive as one line.
  (Measured 2026-10-12, Electron 43.7.3 / Chrome 150, a `show: false` window with the
  app hidden from the Dock: a probe script on a bare textarea, then the e2e terminal
  case.)
- **What macOS's own Pinyin hands Chromium.** Every key typed while composing arrives as
  a `keydown` with `keyCode` 229 (`isComposing` true from the second key on). Return
  while composing is a `keydown` with `key` "Enter" and `keyCode` 229, `isComposing`
  true; it ends the composition with the typed letters ("nihao") and its `keyup` is
  `keyCode` 13. Space picks the first word: a 229 `keydown`, then `compositionend` with
  "你好", `keyup` 32. In a Koloft session terminal the letters went into the line without
  sending it, and the next Return sent "nihao你好". So a real input method never gives
  the 13-coded composing Enter that sticks xterm. Measured 2026-10-12 on macOS 26.6.2,
  Electron 43.7.3, `com.apple.inputmethod.SCIM.ITABC`, real keys in a shown window
  (test/real-window, §52). Escape while composing in a one-line field is a `keydown`
  with `key` "Escape", `keyCode` 229, `isComposing` true, and it bubbles to `window` like
  any other: an Escape listener that does not look at `isComposing` closes its dialog
  while the owner only meant to drop the half-typed word (2 of 2). Measured 2026-12-23,
  the tart base image of §52, Electron 43.9.1, a one-off probe.

## §19 The `ws` library (8.x)

- **Messages that arrive before any `message` listener is attached are dropped.** A CDP
  client sends `Browser.getVersion` the moment the socket opens (measured: the handshake
  never completed, with an empty transcript).
- **`WebSocketServer.close()` does not end sockets already upgraded**; each must be
  closed by hand.

## §20 GPU and WebGL in Chromium

- **About 16 live WebGL contexts per renderer process**, shared by every tab in it.
  Past that Chromium kills the oldest ("Too many active WebGL contexts. The oldest
  context will be lost."), which scrambles that terminal's glyphs.
- **A WebGL terminal canvas costs the GPU process several times its own pixels, and
  disposing the addon does not give that back.** Read with `footprint <GPU process
  pid>` on a hidden e2e window, devicePixelRatio 2 (2026-11-11, Electron 43, addon
  0.20.0-beta.298, macOS 27.0). At a 1080×1632-pixel canvas (7 MB a buffer) four WebGL
  terminals cost 87 MB more than four DOM-drawn ones and eight cost 114 MB more than
  four: 22–28 MB each (one run a case; the empty app's own reading moved between 171 and
  256 MB). At 2100×2720 pixels (23 MB a buffer) three cost about 370 MB:
  about 124 MB each. Most of it is `IOSurface` (the drawing buffers). The glyph atlas is
  uploaded into every context too (`GlyphRenderer` keeps one texture per atlas page per
  canvas), but it is the smaller part: seven 512-pixel pages of CJK added about 50 MB
  across four canvases. After `WebglAddon.dispose()` on three of four such terminals the
  footprint was unchanged at 1 s and down 89 MB at 15 s (the canvases wait for garbage
  collection); with `WEBGL_lose_context.loseContext()` called right after the dispose it
  was down 155 MB at 1 s and 248 MB at 15 s, back at the empty app's level. Every figure
  here was resident ("Dirty"); `footprint` printed no swapped column in any run, so
  this says nothing about memory the system had already compressed. `dispose()` removes the addon's
  `webglcontextlost` listener first, so a `loseContext()` after it fires no
  `onContextLoss`.
- **Giving a hidden terminal a new WebGL context is cheap when the shared atlas is left
  alone.** Switching to a session tab whose context had been lost and disposed, the
  first render came 17–37 ms after the click and the longest frame was 24 ms, with a
  screen of coloured CJK, at both canvas sizes above (15 and 12 switches); a tab that
  kept its context took 13–24 ms. Clearing the shared atlas 50 ms after each such
  hand-back made the same switch block for
  50–60 ms and draw the screen twice (same day and versions).
- **GPU memory can be lost with no event.** Wake from sleep, screen unlock, and adding,
  removing or changing displays (these come in bursts) can wipe texture memory; a
  minimized or fully covered window can lose its WebGL drawing buffers. No
  `webglcontextlost` fires and the xterm atlas page versions still match, so rows stay
  stale or blank until the atlas is cleared and repainted.
- **A `display:none` WebGL canvas loses its drawing buffer.** `term.refresh()` redraws
  into the stale buffer and never re-creates it; only a resize does, and xterm's
  `handleResize` takes that path even when cols and rows are unchanged (observed: only a
  manual window resize brought a blank re-shown tab back).
- **Moving the window between monitors with different devicePixelRatio can corrupt the
  WebGL glyph atlas**; clearing the atlas on each DPR change fixes it (observed).
- **A shown window on a virtual Mac kept its drawing with or without the repairs.** On GitHub's `macos-latest` runner (macOS 26.6.2,
  a virtual display), a WebGL session terminal grabbed with `screencapture` before and
  after switching to another session and back, minimizing and restoring from the Dock,
  the Workbench going full width and back, and Finder covering it for 3 s, drew the same
  picture (ink difference 0–0.8%) both with Koloft's forced repaint on re-show and atlas
  repair in place and with both switched off (one run each, 2026-10-12, Electron 43.7.3).
  These repairs answer GPU memory losses that a virtual GPU has not been seen to cause.
  A tart VM's shown window (macOS 27.2, "Apple Paravirtual device", Electron 43.9.1,
  2026-12-23) did not cause them either: with every redraw of a terminal switched off, its
  picture still came back after the Workbench went full width and back. `screencapture`
  there does see such damage once it is made by hand: emptied glyph textures gave a black
  terminal, and an atlas cleared without a redraw left only the glyphs drawn since.
- **These losses did not happen in the hidden e2e window.** With Koloft's forced
  repaint on re-show switched off, a WebGL session terminal switched away and back, or
  hidden behind a full-width Workbench and back, drew the same picture as before (one
  run each); with its atlas repair switched off, one left beside a closed shell that
  had drawn 24k distinct coloured CJK glyphs did too (three runs). Measured 2026-10-12,
  Electron 43.7.3 / Chrome 150, a `show: false` window, `webgl-terminal.spec.ts`. So a
  headless test shows that the WebGL path draws, but has not been seen to make these
  repairs fail.

## §21 xterm.js

- **`@xterm/headless` names an entry file it does not ship.** In 6.1.0-beta.302 its
  `package.json` gives `"module": "lib/xterm.mjs"`, but the package holds only
  `lib-headless/xterm-headless.js` and `.mjs`; Vite (electron-vite and vitest) picks
  `module` and fails with "Failed to resolve entry for package" (seen 2026-10-17 on
  `npm run build`).

- **Write buffer**: xterm takes in about 5–35 MB/s and silently throws away written
  data past a hard cap of about 50 MB (`DISCARD_WATERMARK = 50000000` in
  `src/common/input/WriteBuffer.ts`, read 2026-09-24 in 6.1.0-beta.302). Its
  flow-control guide says to keep about 500 KB or less pending.
- **A resize drops an empty write's callback.** `write('', cb)` queues an empty chunk;
  `resize` first runs `WriteBuffer.flushSync()`, whose `while (chunk = shift())` loop
  stops at that falsy `''` and then empties the queue and its callbacks, so `cb` never
  runs (read in `lib/xterm.mjs` and `src/common/input/WriteBuffer.ts`,
  6.1.0-beta.302, 2026-11-10). Seen in `agent-exit.spec.ts`: an agent that exited
  before its tab's terminal mounted never got its exit notice, because the terminal's
  first fit resized it right after the empty write. A non-empty write keeps its
  callback.
- **Resize inside synchronized output shows black.** xterm holds back every row refresh
  while DEC mode 2026 is on, until `?2026l` or a 1000 ms safety timeout, but
  `RenderService.handleResize` ignores the mode: under WebGL it resets `canvas.width`,
  wiping the buffer at once, and the repaint is held back — up to about 1 s of black
  terminal. Read from the xterm 6.0 source; introduced in 6.0 and still unfixed in
  6.1.0-beta.302; reproduced by `sync-output-resize.spec.ts`.
- **xterm pauses while hidden.** Its RenderService pauses through an
  IntersectionObserver (`_isPaused`), and `refreshRows` then only marks
  `_needsFullRefresh`; a resize is kept in `_pausedResizeTask` and flushed on un-pause.
  On re-show, the un-pause arrives as a task after that frame's rAF step, so a repaint
  needs a second rAF; another IntersectionObserver's callback is delivered in the same
  task. Showing a hidden xterm runs its first full render synchronously, before paint —
  0.1–0.8 s for a screen full of CJK at 2560×1440 (measured). The pause, and the fit
  addon doing nothing at 0×0, happen only for `display:none`; a `visibility:hidden`
  terminal keeps painting and refitting.
- **FitAddon on a `display:none` element** reads `getComputedStyle(el).height` as
  `100%`, works out a tiny size (about 6 rows × 10 cols) and shrinks xterm and the pty;
  for an alt-screen TUI the rows that grow back stay blank.
- **xterm answers some queries by itself** (focus reports, mouse reports, DA/CPR) on the
  same `onData` path as real keys, so pty input alone cannot show that a person typed.
  Each answer is one `onData` call of its own. The CSI answers end in `R` (cursor
  position), `c` (device attributes), `n` (status, colour scheme), `$y` (mode report),
  `t` (window size) or `u` (keyboard flags); the rest are OSC (`ESC ]` … BEL or ST) and
  DCS (`ESC P` … ST). A person's key can share the `R` shape: xterm sends Shift+F3 as
  `ESC [ 1 ; 2 R`. (Read from `@xterm/xterm` 6.1.0-beta.302 `lib/xterm.mjs`,
  2026-11-01.)
- **xterm's hidden textarea keeps the Tab key**: focus that reaches a terminal does not
  move on, so a forward Tab walk has to start past it.
- **XTVERSION**: the query is `CSI > 0 q` (or `CSI > q`) and a reply is
  `DCS > | <name> ST` (xterm docs); xterm ≥ 6.1 answers `xterm.js(<version>)`. xterm
  always answers DA1 (`CSI 0 c`).
- **xterm does nothing with OSC 52 (set the clipboard)** unless a handler is registered:
  its built-in OSC handlers are 0, 1, 2, 4, 8, 10, 11, 12, 104 and 110–112 (read from
  `@xterm/xterm` 6.1.0-beta.302 `lib/xterm.mjs`, 2026-11-05); the clipboard addon is a
  separate package.
- **OSC 8 links**: xterm's own OSC 8 provider wins over the web-links addon, and with no
  `linkHandler` it falls back to a native `confirm()` plus `window.open`. Unless the
  `linkHandler` sets `allowNonHttpProtocols`, it drops every OSC 8 address that is not
  an `http:` or `https:` URL, a bare path and `file://` included, so the cells under
  such a link go to the other link providers as plain text (read from `@xterm/xterm`
  `src/browser/OscLinkProvider.ts`, 2026-11-14).
- **Under the WebGL renderer the terminal has no text nodes**; `innerText` is empty, so
  read the buffer through the xterm instance.
- **xterm's CSS hard-codes the IME composition box** (`.xterm .composition-view`) to
  `background:#000`, a black box over a themed terminal while typing through an IME.
- **With mouse tracking on, xterm reports a ⌘-click as a plain click, and holding back the
  press holds back the whole gesture.** Only Ctrl, Alt and Shift are encoded. The link
  layer listens on `screenElement`; the reporting, the focus and the selection listen on
  the terminal's `element` around it, and the release and drag listeners are added only by
  a press that was reported (read from 6.1.0-beta.302's `MouseService.ts` and
  `Linkifier.ts`). So a `mousedown` stopped on `screenElement`, by a listener added after
  `open()`, sends no press, drag or release, while the link under it still opens on
  release; focus has to be given by hand. 2026-12-26, a hidden Koloft window with
  `?1000h ?1002h ?1003h ?1006h`: of 26 gestures (click, double click, right, middle,
  drag, wheel, Shift- and Alt-click, and ⌘ with a click, right click, drag and wheel, on a
  file link and off one) only the ⌘-click and the ⌘-drag that start on a file link
  changed what was sent (1 run before, 1 after).
- **xterm turns no ⌘ key into a line edit.** With ⌘ held, ←, →, ↑ and ↓ send nothing
  to the program, and ⌘⌫ sends DEL (0x7f), the same as a plain ⌫, so it deletes one
  character. Read from xterm 6.1.0-beta.302's `src/common/input/Keyboard.ts`
  (2026-11-09).

## §22 xterm.js input method (IME) defects

Defects 1–3 are from the upstream xterm.js issues and PRs named in them. Defects 4–7 come
from reading `CompositionHelper.ts` and from Koloft's own IME (input method) runs, no date
recorded; inferred, not checked. Defect 8 was measured, as it says.

1. The preedit is anchored to a stale cursor, because `updateCompositionElements`
   returns early while not composing (xtermjs/xterm.js#5454, fixed upstream by #5759).
2. A long preedit runs past the right edge because the overlay is `white-space:nowrap`;
   upstream #5747 clamps it but with `direction:rtl`, which draws CJK preedit backwards
   (#5760).
3. A leading space leaks from `_handleAnyTextareaChanges`' first-match `String.replace`
   diff while committed text is still in the helper textarea (#6012, still open
   upstream). Patching at the renderer level cannot fix it alone.
4. CompositionHelper sends composition text through `onData` on two paths (the
   keyCode-229 path and `_finalizeComposition`'s `setTimeout`); they fall out of step
   when pinyin is committed by switching input method, and the text is sent twice.
5. xterm clears its helper textarea only on Enter or Ctrl+C.
6. xterm sends halfwidth ASCII punctuation on keydown and `preventDefault`s the IME's
   fullwidth substitution. Its own `compositionstart` / `compositionend` listeners are
   registered before any the app adds.
7. Some IMEs (WeChat among them) end a composition with empty `compositionend` data
   and hand the text over through a trailing `insertText`, so the committed text stays
   in the helper textarea and feeds defect 3 on the next keystroke. Only a clear put off
   by one `setTimeout(0)` drains it without losing the text: xterm's
   `_finalizeComposition` reads the textarea in its own `setTimeout(0)`, queued first
   because its listener was added first (defect 6), so it has sent the text by then.
8. A key whose keydown is handled before that `setTimeout(0)` runs — the commit and the
   key queued together on a busy renderer — reaches the app's custom key handler
   first, then `CompositionHelper.keydown`. Unless its keyCode is 16, 17, 18, 20 or
   229, and while `_isSendingComposition` is set, that calls
   `_finalizeComposition(false)`: exactly one `onData` with the composition text (an
   empty string fires too, as `triggerDataEvent` does not check), and then the key's
   own data on the same keydown; the timer then sends nothing. So a window that
   swallows `onData` until the timer drops that key too. Setting
   `_isSendingComposition` to false once xterm's `compositionend` listener has run
   stops both sends, the timer's and the keydown's; while it still reads true, a
   keydown would still send the text again. Measured 2026-11-06 on xterm
   6.1.0-beta.302, Electron 43.8.6, in the e2e suite: CDP `Input.insertText` and key
   events sent without waiting between them lost an Enter, and then a letter, 3 of 3
   times each while the window swallowed what followed (ime-composition.spec.ts); the
   call order was read in `CoreBrowserTerminal.ts` `_keyDown` and `CompositionHelper.ts`.

State in the shipped `@xterm/xterm` 6.1.0-beta.302 (read 2026-09-24 in
`src/browser/input/CompositionHelper.ts`): `updateCompositionElements` still returns
early while not composing (defect 1), and the #5747 clamp is in — `maxWidth`,
`overflow:hidden` and `direction:rtl` on the overlay (defect 2), with the preedit text
wrapped in U+200E marks. Whether those marks stop the backwards CJK drawing is
inferred, not checked.

## §23 xterm.js WebGL glyph atlas

- **The atlas is shared** by every terminal with the same font, theme and DPR
  (`CharAtlasCache`), so healing one terminal after a page merge or a clear leaves the
  others drawing stale coordinates into a changed atlas (upstream #5883/#6014).
- **Its page cap comes from the GPU, and the page count only goes up.** `maxAtlasPages`
  is `min(32, MAX_TEXTURE_IMAGE_UNITS)` (the source says "typically 8 or 16").
  `clearTexture()` empties pages but never removes entries from `_pages`, and a merge
  fires only on `_pages.length >= max(4, maxAtlasPages)`, so clearing early cannot stop
  merges (read 2026-09-24 in `@xterm/addon-webgl` 0.20.0-beta.298, `GlyphRenderer.ts`
  and `TextureAtlas.ts`). Every char ×
  colour × bold is its own key, so heavy CJK output fills it fast: about 24k keys
  (4k CJK code points × 6 colours) force repeated merges, which reliably garbled the
  screen on addon 0.19.0 and older (read from the addon source; upstream #6014/#6055).
- **`onRemoveTextureAtlasCanvas`** has been public typed API since addon 0.19.0. It
  fires only from a page merge, once per deleted page, to every addon sharing the atlas.
  After a merge the renderer heals on the NEXT frame, so output that stops on the merge
  frame leaves the screen garbled until something asks for a refresh.
- **A terminal joining can churn the shared atlas, and one leaving has been seen to
  garble the others**: pages are added when an xterm mounts, and a merge that lands on a
  frame no remaining terminal redraws leaves them garbled (seen, addon version not
  recorded: closing a Workbench tab scrambled the Claude TUI). The dispose itself
  changes no page of an atlas that still has an owner (next bullet). A WebGL terminal taken out of the layout entirely,
  with no xterm mounting or disposing (seen: the Claude TUI behind a full-width
  Workbench), came back blank until the atlas was cleared and repainted (§20). The
  repaint needs no clear: `handleResize` sets the canvas size again, which makes a new
  drawing buffer, and `setAtlas` inside it marks every atlas page for upload again. Glyph
  textures emptied by hand came back whole after one Workbench open, close or full width
  and back with no atlas clear (2026-12-23, addon 0.20.0-beta.298).
- **A renderer disposed while another terminal still owns its atlas leaves that atlas
  untouched.** `WebglRenderer`'s dispose ends in `removeTerminalFromCache`, which only
  takes the terminal off the atlas entry's `ownedBy` list; the atlas is disposed only
  when the leaving terminal was its last owner, and then nothing draws from it. The
  rest of the dispose deletes that canvas's own program, buffers and textures (read
  2026-11-11 in `@xterm/addon-webgl` 0.20.0-beta.298: `CharAtlasCache.ts`,
  `WebglRenderer.ts`, `GlyphRenderer.ts`). In the hidden e2e window, which §20 says has
  not been seen to show such damage, a shown session terminal kept its picture while a
  hidden one sharing its atlas was disposed and its context lost, with no atlas clear
  (`webgl-terminal.spec.ts`, same day).
- **`clearTextureAtlas()` silently does nothing when page 0 looks empty.**
  `TextureAtlas.clearTexture()` returns early when `pages[0].currentRow` is at (0, 0),
  meant as "nothing drawn yet". But a merged page never moves its `currentRow`, and a
  cleared page 0 stays at (0, 0) when new glyphs land on a later page. After heavy CJK
  output and one earlier clear, page 0 was an 8192-px merged page at (0, 0), so every
  later clear kept the old cache: glyph textures wiped the way the GPU loses them stayed
  blank (ink 73410 → 0 → 510 pixels after `webgl:repair`) until the app restarted. Making
  page 0's `currentRow.x` non-zero before the call lets the clear run (ink back to
  73410); one clear resets it to (0, 0), so the other owners of that atlas skip theirs.
  Measured 2026-10-16, Electron 43.7.3, addon 0.20.0-beta.298, `webgl-repair.spec.ts`;
  the same guard is still on xterm.js master that day.
- **Session terminals share one atlas; Workbench shells use another.** The two draw on
  different backgrounds (`#070708` and `#0c0c0d`), and the background is part of the
  atlas key, so output in a Workbench shell never adds, merges or clears a page of the
  atlas a Claude Code screen draws from. Measured 2026-11-09, addon 0.20.0-beta.298.
- **With every Koloft atlas repair switched off, a shown window kept its glyphs.** In a
  shown (not hidden) window on a real Mac display, 16 terminals, one Claude Code screen
  of 952 coloured CJK glyphs was grabbed after: opening a session, opening and closing a
  Workbench shell, 38k distinct coloured CJK glyph keys painted screen by screen into
  another session tab sharing its atlas (100 page merges), closing a tab, the Workbench
  opening, going full width, back and closing, and a sleeping tab waking. With join,
  leave and full repairs all made no-ops, every glyph matched the first grab
  (per-glyph correlation ≥ 0.88; 3 runs, and the same with the repairs on). The same
  check flagged 81 of 84 glyphs when three rows were shifted by one glyph, and all 968
  when the atlas was cleared without the terminal rebuilding its texture coordinates
  (what addons before `pageLayoutVersion` did) or the glyph textures were wiped.
  Measured 2026-11-09, Electron 43, addon 0.20.0-beta.298, which makes every renderer
  sharing an atlas rebuild its model on a clear, merge or eviction.
- **Every resize of a terminal that has its atlas to itself throws the atlas away.** The
  addon's link layer asks for an atlas with a fixed `deviceMaxTextureSize` of 2048 and the
  renderer with the GPU's own, so on each `handleResize` the terminal leaves its atlas for
  a 2048 one and comes back; an atlas whose last owner leaves is disposed, and every glyph
  on screen is drawn again. With two session tabs the session atlas survives, a lone
  Workbench shell's does not. The link layer draws only underlines, never from that atlas
  (`BaseRenderLayer.ts`, `LinkRenderLayer.ts`, `CharAtlasCache.ts`; upstream #6291, open,
  the same in 0.20.0-beta.333).
- **What the Workbench opening, closing, going full width and back cost in glyph drawing.**
  Time inside `renderRows` per press, 1,440 distinct coloured CJK glyphs in one session
  terminal and as many in a Workbench shell, 5 presses each:

  | | close | open | full width | back |
  | --- | --- | --- | --- | --- |
  | one session tab, atlas cleared on each press | 95-174 ms | 124-242 ms | 55-162 ms | 187-234 ms |
  | no clear | 46-74 ms | 80-95 ms | 46-81 ms | 82-92 ms |
  | no clear, link layer asks for no atlas | 1-2 ms | 2 ms | 2 ms | 2-3 ms |
  | two session tabs, atlas cleared on each press | 42-77 ms | 103-133 ms | 71-112 ms | 151-187 ms |
  | no clear, link layer asks for no atlas | 1 ms | 1-2 ms | 1-2 ms | 2 ms |

  In the last row of each group no glyph was drawn again (a first press that shows new
  text draws that text once, and is left out). Measured 2026-12-23, a shown 1920×1080
  window at devicePixelRatio 2 in a tart VM, macOS 27.2, Electron 43.9.1, addon
  0.20.0-beta.298. A `screencapture` 0.3 s after a burst of 19k new glyph keys sometimes
  still shows the screen before it (5 of 28 with every atlas clear in place, none of 28 at
  0.9 s).
- **An atlas that is never thrown away can take gigabytes.** One session tab, about 200k
  distinct glyph and colour keys painted in two halves with six Workbench presses after
  each: the GPU process's `footprint` read 1.6 GB when each press threw the atlas away,
  4.6 GB when none did (one 8192-px page), 5.0 GB when only an atlas with a page over
  4096 px was thrown away (what an 8192-px page took had not come back 3 s after it went),
  1.8 GB when the limit was a page over 2048 px. With the atlas kept, a press still held
  no frame longer than 51 ms, against 98-233 ms with it thrown away. Two session tabs on
  one atlas, the same steps: a resize lets go of nothing, as the other tab still owns it,
  and clearing it on every press does not hold it down either, since a clear keeps every
  page: 5.6 GB with the clears, 4.7 GB without. One run each, same day, same VM.

- **With no clear on a Workbench press and the lone atlas kept, a shown window kept its
  glyphs.** With one and with two session tabs, 70 `screencapture` grabs each of the
  session terminal and a Workbench shell, every one compared with the same screen right
  after a full repair, differed in no pixel: opens and closes, full width and back, both
  presses within 0 to 80 ms with the main thread held up to 320 ms between them, the
  window hidden and shown (the Workbench pressed meanwhile too), minimized and restored,
  bursts of 19k new glyph keys in between. Same day, same VM.

## §24 DOM, CSS and form controls in Chromium

- **A `<textarea>` turns every CRLF, and every lone CR, into LF** on the way in
  (measured), so its text for a CRLF file never equals the file's bytes.
- **Setting `scrollTop` in code fires `scroll` later**, not during the assignment; a
  flag cleared on the next line is already false when the listener runs.
- **`overflow-x: auto` alone turns `overflow-y` from visible into auto** (CSS Overflow
  Level 3), so a box can report `overflow-y: auto` without scrolling; only
  `scrollHeight > clientHeight` shows a real vertical scroller.
- **A `transform` on an ancestor traps `position: fixed`**: the box is laid out against
  that ancestor, not the viewport, and stuck in its stacking layer (a manual-test find).
- **With `border-collapse`, table borders do not follow a `position: sticky` cell**; an
  inset `box-shadow` does.
- **`direction: rtl` with `text-overflow: ellipsis` puts the ellipsis at the front**, so
  the end of a name survives; a leading U+200E (LRM) keeps a name that starts with a
  neutral character (`.gitignore`) from being reordered.
- **A native `<input type=time>` on a dark surface needs `color-scheme: dark`**, or
  Chromium paints its focused segment and picker icon for the light scheme and the
  segment cannot be read (seen in a manual round).
- **`-webkit-app-region: drag` does not follow a scrolled container** (electron#40610):
  a stale drag rectangle stays, and a tab under it loses clicks to window drags.
- **Where a `drag` and a `no-drag` region overlap, the element later in the document
  wins, whatever the stacking order**: an absolutely placed `no-drag` button with the
  higher `z-index`, placed before a `drag` title bar in the DOM, got neither hover nor
  clicks; moved after it, both worked (seen in a manual round, 2026-09-30, Electron
  43.7, macOS).
- **`getComputedStyle().borderColor` is `''` when the four sides differ**, and
  `getPropertyValue('--token')` returns the token's raw text; assigning it to
  `border-top-color` on a probe element normalises it.
- **SVG `<image>` and `<feImage>` fetch through `href` / `xlink:href`, not `src`**, so
  a sanitizer hook that checks only `src` never sees them, and
  `<svg><image href="https://…"/></svg>` works as a network beacon.
- **CSS `image-set('https://…' 1x)` in a `style` attribute fetches from the network
  without ever spelling `url(`.**
- **A `title` tooltip on macOS shows only now and then while the mouse rests inside the
  element** (electron/electron#49843). Measured 2026-10-15 in a tart VM (macOS 27.0,
  Electron 43.7.3, Chromium 150.0.7871.250, `titleBarStyle: 'hiddenInset'`), the real
  mouse moved with `CGEventPost` and rested 2 s, a tooltip counted when Electron owned a
  level-103 window (checked against screenshots), 8 hovers per fresh launch: a plain
  `<button title>` hovered at its centre showed 1, 5 and 1 of 8 in three runs; at its very
  left or right edge 24 of 24; with `position: relative` and an `::after` cover
  (`content: ''; position: absolute; inset: 0`) on the element 16 of 16; the same cover
  with `pointer-events: none` 6 of 16; a `no-drag` button inside a `drag` bar 16 of 16, so
  the drag region is not the cause.
- **When an overlay goes away from under a still mouse, the element now under it gets
  `mouseenter` but no `mousemove`.** Measured 2026-10-31 (Electron 43.8.1, the hidden
  e2e window, the mouse placed with Playwright): a modal's backdrop closed by Enter
  over a sidebar row fired the row's `mouseenter`, and no `mousemove` reached `window`
  until the mouse was moved again (`sidebar-hover-menu.spec.ts` T-HM-04, red before
  hover-intent waited for a move, green after). Not yet measured with a real mouse on a
  shown window.
- **`content-visibility: auto` does not skip anything on the frame an element first
  appears**: Chromium lays out every such element once before it decides which are off
  screen. Measured 2026-11-07 (Electron 43.8.6, the hidden e2e window, a Chrome trace of
  switching to Changes with 100 changed files): placeholders that held each file's code
  as visible text (100 × 400 lines) cost one 158 ms forced layout of only 434 dirty
  objects; the same text in a `hidden` element, the placeholder sized by row count, cost
  no task over 50 ms. A `hidden` element's text is still in the DOM, so a TreeWalker (DOM
  ⌘F) finds it, but its ranges have no box and copy leaves it out.
- **`backdrop-filter: blur(...)` collapses macOS CoreAnimation overlays to one
  full-window surface and repaints the whole window on every hover or background tick.**
  Measured 2026-11-21 (Electron 43.8.7, macOS 27.2.1 on a 160 Hz display, `contentTracing`
  with `viz` and `disabled-by-default-viz.debug.overlay_planes` on a 1200×800 window with
  an animating sidebar bar, a WebGL canvas and a `<webview>`): with no modal,
  `ScheduleOverlays()` stayed at `num_overlays: 5` and `FinishPaintRenderPass` was `0`;
  with `backdrop-filter: blur(6px)` on a `position: fixed; inset: 0` modal backdrop,
  `num_overlays` dropped to `1` and `FinishPaintRenderPass` hit `180–193/s` at 160 FPS
  (and `42/s` on 20 Hz modal button hover even with every background animation paused).
  A 560×220 card with `backdrop-filter: blur(18px)` over an animating `.wl-blob` radial
  gradient did the same (`num_overlays: 1`, `FinishPaintRenderPass: 161/s`; without
  `backdrop-filter`, `num_overlays: 6`, `FinishPaintRenderPass: 0/s`).
  Blurring the sibling root container with `filter: blur(6px)` while pausing CSS
  animations under it kept `num_overlays: 6` (both with a WebGL canvas and with a
  `<webview>`), dropped idle swaps to `0` and kept `FinishPaintRenderPass` at `0` during
  modal hovers while looking the same. In macOS Screen Sharing (RFB over TCP 5900),
  collapsing overlays plus full-window 120–160 Hz repaints made the remote pointer flicker
  and vanish whenever a blurred modal was open.
- **A press on a disabled `<button>` fires `pointerdown` and `pointerup` but no
  `mousedown`, `mouseup` or `click`**, so a `window` `click` listener never learns of
  it. Measured 2026-12-13 (Electron 43.9.1, Chromium 150.0.7871.250, a hidden window,
  a left press sent with `webContents.sendInputEvent`, capture listeners on `window`):
  seen were `pointerdown` and `pointerup` on the button, nothing else.

## §25 React and zustand

- **React 19 sets `innerHTML` again whenever the `dangerouslySetInnerHTML` wrapper is a
  new object**, even with the same string. The DOM is rebuilt, scroll resets, and a
  MutationObserver on it fires again (seen: a find-bar observer and the rebuild fed
  each other until real key events froze the renderer).
- **React runs a child's effects before its parent's** in the same commit, so a rAF the
  parent queues runs after one the child queued.
- **Two siblings under the same key leave orphan DOM.** The reconciler keeps only the
  LAST one in its key map and never deletes the first; once the list changes shape
  ahead of it, the first one's nodes stay in the document for good (seen live: one
  session's rows stacked twice).
- **After a render that did not start from a user event (a promise resolving, a
  timer), React 19 commits the DOM, yields to the host, and runs that render's
  `useEffect`s in a later task.** In that gap the screen already shows the new state,
  while a `window` listener an effect keeps up to date still holds the old one, so a
  key pressed then is judged by the old state, and a `focus()` an effect makes has not
  happened yet. `useLayoutEffect` runs inside the commit and has no gap. A render from
  a click or key runs its effects at the end of the commit, with no gap either.
  Measured 2026-11-03, react-dom 19.3.1 in headless Chrome 156 (a page bundled with
  esbuild, driven by Playwright): a `keydown` dispatched from the MutationObserver
  callback that saw the new text, and again from a `setTimeout(0)` after it, was judged
  by the old state 3 of 3 runs with `useEffect` and by the new state 3 of 3 runs with
  `useLayoutEffect`. A ref written in such an effect (as `launchLock` is) lags the same
  way: read from that MutationObserver callback it still held the old value 3 of 3
  runs with `useEffect`, the new one 3 of 3 with `useLayoutEffect`. For a click, a
  `window` click listener added by the effect of the render that click caused receives
  that same click, with `useEffect` and `useLayoutEffect` alike (3 of 3 each), so moving
  such an effect to a layout effect does not change what a click does.
  **A zustand store update has no such gap.** zustand reads the store through
  `useSyncExternalStore`, whose render React runs on the sync lane and flushes that
  render's `useEffect`s inside the commit, so only a component's own `useState` set
  from a promise, an IPC callback or a timer (a hover delay) has the gap. Measured 2026-11-04, react-dom 19.3.1,
  zustand 5.0.16, in headless Chrome 156 the same way as above, and again in jsdom
  28.1.0 under vitest with React's `setImmediate` delayed 40 ms: a `window` Escape
  listener added by `useEffect` received an Escape dispatched from the
  MutationObserver callback that saw the new element 3 of 3 runs when a store update
  showed it, and 0 of 3 when a `useState` set from a resolved promise did
  (`useLayoutEffect`: 3 of 3 both ways). A `document` listener in the capture phase
  lags the same way: `workbenchPane.test.tsx`'s page full screen case goes red with
  `useEffect`. Checked 2026-11-05 the same jsdom way (`ipcShownDialogKeys.test.tsx`):
  a `useState` set from a `setTimeout` callback lags like one set from a promise. The
  tip card, shown from a timer, got an Esc in its `useEffect` listener with React's
  tasks delayed (one run of a throwaway unit case, not kept; not repeated), as its
  `useLayoutEffect` sets state in the same commit. Why that closes the gap — React runs
  any waiting `useEffect`s before it starts the next render — is inferred from that one
  run, not checked.
- **Chromium drops focus to `body` when the focused field or button becomes
  `disabled`, and enabling it again does not bring focus back.** jsdom keeps focus on
  the disabled element and ignores `blur()` on it. Measured 2026-11-03, headless
  Chrome 156: focus on an input, set `disabled`, and one task later
  `document.activeElement` is `body`; it stays `body` after `disabled = false`. So a
  dialog that disables its fields while it works must focus one again when it
  unlocks, or Enter lands on `body` (`sessionLaunchButtons.test.tsx` acts this out).
- **zustand's `set()` notifies every subscriber even when nothing changed**, because it
  merges into a new state object (seen: a queued hint card appeared one tick early).

## §26 Markdown, diagrams and highlighting libraries

- **mermaid**: the default `maxTextSize` is 50000, and a longer source is silently
  swapped for a "Maximum text size exceeded" graph instead of throwing (read from
  `mermaid.core.mjs` `render()`). The stock `secure` list covers `securityLevel`,
  `startOnLoad`, `maxTextSize`, `suppressErrorRendering` and `maxEdges` but not
  `htmlLabels` or `themeCSS`, so a document's own `%%{init}%%` can set those two. With
  `htmlLabels` on, labels go in `<foreignObject>`, which DOMPurify strips; in mermaid 11
  and 12 the root key wins, but the flowchart renderer still reads
  `flowchart.htmlLabels` directly in two places. A document's `%%{init}%%` is applied
  to the process-wide config at the start of `render()`, so two renders at once can
  leak settings. Labels are measured with `getBBox`, which needs a laid-out node; with
  no container argument mermaid adds its own scratch `<div>` to `<body>`. `fontFamily`
  lands in SVG presentation attributes while widths are measured, and a CSS `var()`
  there is not reliably honoured. (All of the above re-read in mermaid 12.3.0's
  `dist`, 2026-11-12.)
- **mermaid 12 changed how diagrams look by default** (12.3.0 against 11.17.0,
  2026-11-12: both default configs dumped from `mermaidAPI.defaultConfig` and diffed,
  then 34 samples drawn in the built app on each). The root `layout` went from `dagre`
  to `elk`; the sections `flowchart`, `class`, `state`, `er`, `requirement`,
  `sequence`, `venn` and `swimlane`, and the new kinds `usecase` and `agentflow`, each
  got a `look: 'neo'` and a `theme: 'redux-color'` of their own (the root `theme` and
  `look` stayed `default` and `classic`), and `state` a `layout: 'elk'`;
  `flowchart.wrappingWidth` went from 200 to 120, and `flowchart`
  and `state` gained `minNodeWidth: 120` (state labels wrapped at
  `flowchart.wrappingWidth` in 11, at `state.wrappingWidth` in 12). `theme`, `look` and
  `layout` are resolved per diagram (`resolveAppearance` in `config.ts`): the
  document's own directives first, then what `initialize` was given, then the
  defaults, and inside each of those the diagram's own section beats the root key. So
  a root `theme` and `look` given to `initialize` beat every section default. A root
  `layout` given to `initialize` would too, but it also reaches mindmaps, which
  otherwise draw with `cose-bilkent`: it turns a radial mindmap into a top-down tree,
  so `layout` is set in each section that draws with it. `flowchart-elk` draws with
  dagre under that setting, as it did in 11, which shipped no ELK. With all of this
  set, a top-down state diagram whose edges carry labels is still drawn wider than in
  11 (the labels of one rank sit side by side in one row, where 11 staggered them),
  flowchart circles are about 4 px larger, a mindmap's branches land a few px
  elsewhere, and a swimlane is laid out anew in the same colours; no setting found
  that undoes these. A document that asks for `layout: elk` itself now gets ELK, where
  11 fell back to dagre. In Koloft's build ELK is a 3.4 MB chunk of its own, loaded
  the first time a diagram is laid out with it: one that asks for it, or one of the
  kinds new in 12 (`usecase`, `agentflow`), which read the root `layout` (read from
  `dist`, not drawn).
- **KaTeX**: when it refuses a formula, the `.katex-error` element's text is a
  ParseError message with combining marks stitched through the source; the untouched
  source is in its `title` attribute. Its default `maxSize` is Infinity, so an untrusted
  formula like `\rule{999999em}{999999em}` can blow up the layout.
- **DOMPurify**: `SAFE_FOR_XML` (on by default) deletes any attribute whose DECODED
  value contains `-->` or `]>`; HTML-escaping does not help (seen: every mermaid
  flowchart lost its source).
- **shiki**: importing the main `shiki` entry registers every bundled language as a
  lazy chunk, so vite emits about 280 grammar files (about 8 MB) plus the oniguruma
  wasm, though none load; `shiki/core` plus single `@shikijs/langs/*` keeps only those.
  The JavaScript regex engine supports every built-in language since shiki 3.9.1, with
  no wasm.

## §27 Node: child processes and network

- **`execFile`'s `timeout` signals only the direct child.** A grandchild (git's ssh or
  https helper, an `ext::` helper) survives and can hold the terminal forever; kill the
  whole process group (spawn detached, then `kill -pid`). Pinned by a unit test with a
  never-answering `ext::` remote.
- **`execFile` gives the child an open stdin pipe that is never closed**, so a child that
  reads stdin blocks until the timeout.
- **Input written to a child's stdin that the child exits before reading raises `EPIPE`
  on the stdin stream, and with no `'error'` listener there it is an uncaught exception.**
  Measured 2026-10-29 (Node 24.13.0, macOS 27.0): `/usr/bin/ssh -F /dev/null -o
  BatchMode=yes -p 1 127.0.0.1 cat` (connection refused) given 4 MB through `execFile`
  then `stdin.end(buf)` raised it in 30 of 30 runs, exit code 255; with
  `stdin.on('error', () => {})` 0 of 30, same exit code. Pinned by a unit test with a
  fake `ssh` that exits at once.
- **`err.code` in `execFile`'s callback**: a number for the child's exit code; a string
  when Node could not run it (missing binary, output past `maxBuffer`); absent when it
  was killed.
- **The default `maxBuffer` is 1 MB**; past it the call throws
  `ERR_CHILD_PROCESS_STDIO_MAXBUFFER` (measured: an ignored-files listing of a
  20 000-file node_modules was 1 240 022 bytes).
- **`execFileSync` with `cwd: undefined` quietly runs in `process.cwd()`** (seen: a
  fixture helper ran `git init` and a commit in the checkout it was started from).
- **On macOS a server holding a port on one address does not stop a bind on another**, so
  "is this Mac port free" needs a test bind on each of the four. Measured with
  `net.createServer().listen({ host, port, exclusive: true })`: a server on `::`
  (Node's default, both families) blocks only a test bind on `::` and on `0.0.0.0`; one on
  `0.0.0.0` blocks only `0.0.0.0`; one on `127.0.0.1` only `127.0.0.1`; one on `::1` (and one
  on `localhost`, which lands there) only `::1`. (2026-10-31, Node 24.13.0
  on macOS 27, a scratch script; pinned by a unit test.)
- **`https.get` throws synchronously on a non-https URL**; during a redirect that throw
  is inside the parent response callback and escapes to `uncaughtException`.
- **`process.exit()` can hang for good**: the main thread waits for V8's background
  compile thread, and that thread waits for the main thread to collect garbage. Seen
  once, in a terminal host whose stack was sampled about 13 minutes after it had called
  `process.exit(0)`; 2800 exits made on purpose afterwards (2500 of them on Node 24.23.0)
  did not repeat it (2026-12-21, macOS 27.2). A process that must be gone kills itself
  with SIGKILL instead.
- **A failed `fetch`'s error `cause` chain can turn the request options into text,
  Authorization header included.**

## §28 Node: file watching

- **`fs.watchFile` is a stat poll that follows the path, not the inode.** It keeps
  seeing a file an editor replaces by rename, and fires when the file or its folder
  goes away; `fs.watch` does not follow a rename. Two changes inside one poll interval
  arrive as one event, and a change undone within it is not seen.
- **`fs.unwatchFile(path)` with no listener removes every listener on that path**,
  other modules' included.
- **`fs.watch` can drop or merge events** — for a file that is rewritten again and
  again, a whole write can go unreported, and a dropped LAST event never comes back
  without a poll.
- **`fs.watch` on a folder that does not exist yet throws**; a watch attached before the
  folder appears never fires.
- **On macOS a folder watch goes live a moment after `fs.watch` returns, and a file
  written in that gap is never reported.** Measured 2026-09-29 (Node 24.13.0, macOS 27.0)
  with the Codex agent-drop unit test under load (16 copies at once): a request written
  right after the watch started was lost in 2 of 16 runs, still lost with a 10 s wait;
  written 500 ms later it was seen in 40 of 40. The same test failed on the GitHub macOS
  runner in 4 of 5 CI runs that day. A test that drops a file right after starting a
  watcher writes it again until it is seen.
- **A folder watch reports files renamed into place back to back in the order they were
  written, but one `fs.readFile` per event finishes in any order.** Three drops written
  with `writeWholeBeforeVisible` one after another: the watch events came in write
  order in every one of 600 rounds that saw events, while the handlers, each called
  when its own read finished, ran out of order in 247 of 300 rounds (under 1 ms apart),
  133 of 300 (same, 8 CPU burners), 40 of 300 (30 ms apart) and 3 of 300 (100 ms apart).
  Measured 2026-10-22 (Node 24.13.0 under vitest, macOS 27.0) with a throwaway probe on
  `watchJsonDrops`. So a reader that must keep write order reads one drop at a time, in
  event order; the drop's own `ts` is whole seconds and cannot sort them. File mtime
  can: 1000 rounds of 12 drops written back to back in one process (write a `.tmp`,
  rename it into place) gave 11,000 neighbour pairs with no tie and none out of order.
  Measured 2026-10-28 (Node 24.13.0, macOS 27.0, APFS in the temp folder) with a
  throwaway probe that stat'ed each drop after the round.
- **A recursive folder watcher cannot be trusted to report the removal of the watched
  folder itself.**
- **On macOS a recursive folder watch names a changed file in the same Unicode form
  `readdir` gives it**, so a folder path built from the event matches the one built from
  a listing: a folder named `データ` made in decomposed form (NFD) and one in composed
  form (NFC) were both reported for a file written inside them exactly as `readdir`
  spelled them. Measured 2026-11-07 (Node 24.13.0, macOS 27.0, APFS in the temp folder)
  with a throwaway probe.
- **A session's two start notes can go unreported.** With the launch line typed about
  0.2 s after the pty opens, the shim's registration or claude's SessionStart drop was
  never reported by its folder watch in 4 to 7 of about 195 e2e tests (4 workers),
  while the files were on disk; the tab then never bound. A worktree-exit case that
  lost one in 3 of 16 runs passed 9 of 9 with the old 1.6 s wait. A 1 s sweep of the
  shim's folder finds the registration; claude's start is also a line in the tab's
  status log (CC§1), which a 1 s poll of every status log finds.
  (2026-10-09, Node 24.13.0 in Electron 43, macOS 27.0.1; files listed from the e2e
  when a row stayed pending.)

## §29 node-pty and ptys

Read 2026-09-24 in the node-pty 1.1.0 source unless marked otherwise.

- **A process killed by a signal is reported with `exitCode` 0** and the signal in
  `signal` (`src/unix/pty.cc` keeps WIFEXITED and WIFSIGNALED apart).
- **node-pty tears down its socket about 200 ms after exit**
  (`DESTROY_SOCKET_TIMEOUT_MS = 200` in `lib/unixTerminal.js`), so a pty paused at exit
  can lose its last output.
- **`onData` delivers everything before `onExit`.** Measured 2026-11-07 (Electron 43.8.6
  run as node, node-pty 1.1.0, macOS 27.0.1): 60 runs of a shell printing 2 MB and
  exiting at once, watched for 400 ms after `onExit`, got 0 bytes after it. So code
  that sends a pty's held output at `exit` has seen all of it.
- **`.process` is typed as string but can be `undefined`** on macOS: it is a native read
  of the tty's foreground process, and returns `undefined` between two commands (the
  darwin branch falls back to the spawn file only for `kernel_task`); it does not
  throw. Where it falls back, it gives the spawn file path (`/bin/zsh`), not a command
  name. Fast pipelines hit the gap within seconds (seen: a poll that read it raised
  Electron's error dialog every 1500 ms).
- **Resizing a pty to the size it already has sends no SIGWINCH.**
- **Node opens a terminal again by name the first time it makes `process.stdin`,
  `stdout` or `stderr` on a tty, and that `open()` waits for good once the pty's master
  side is closed.** A JS `SIGHUP` handler cannot free it (the thread that would run the
  handler is the one stuck); with no JS handler the default `SIGHUP` kills it. Measured
  2026-10-08 (Node 24.13.0, macOS 27.0) with a Python script that starts `node` on a pty
  and closes the master 0.3 s later; seen in the e2e suite as leftover fake claudes stuck
  in `uv_tty_init` → `open` (`sample`), with parent pid 1, on 2026-10-08 and 2026-10-09.
  Making all three handles at startup, before any `SIGHUP` handler, removed the stuck
  child in the probe.
- **node-pty's own `spawn-helper` can get stuck in that same `open()`.** It opens the
  terminal by name before it runs the program, and node-pty has reported the pid by then.
  Close the master side in that moment (its process gets SIGKILL) and the helper stays for
  good, with parent pid 1 and one of the Mac's 511 ptys (`kern.tty.ptmx_max`). Measured
  2026-12-22 (node-pty 1.2.0-beta.19, macOS 27.2.1; `sample` shows `main` → `open`).
  A program that has printed something is past it.
- **macOS throws away what a program printed if the program exits at once and nobody reads
  the terminal for about 0.6 s.** Measured 2026-12-22 (macOS 27.2.1) with Python's
  `pty.fork`, no node-pty: `/bin/echo` and a one-line `perl` kept their text in 6 of 6 runs
  read after 0.2 s, 3 of 6 after 0.6 s, 0 of 6 after 0.9 s and later. `/bin/sh -c 'echo …'`,
  and a program that prints and stays open, kept it in 6 of 6 up to 3 s. Through node-pty,
  with the reading process busy for 1.5 s, `/bin/echo` lost it in 16 of 16 runs.
- **`kill()` is one SIGHUP and nothing after it.** A pty program that ignores SIGHUP
  keeps running with its terminal gone. Measured 2026-10-28 (Electron 43.8.1, node-pty
  1.1.0, macOS 27.0) in the e2e app: a Workbench shell that `exec`ed a script with
  `trap '' HUP` was still alive 20 s after its tab closed. The pty's pid leads its own
  process group, so `kill -9 -<pid>` reaches it and whatever it started in that group;
  a job an interactive shell put in a group of its own is not in it. macOS `pgrep` has
  no session-id filter (`-s`), so the whole session cannot be listed that way.
- **`write()` text a program does not read stays in node-pty's own queue, and only
  stopping that queue ends it.** Read in the node-pty 1.2.0-beta.19 source and measured
  2026-12-21 (Electron 43.9.1 run as node, macOS 27.2): on Unix `write()` goes through
  `CustomWriteStream` (`lib/unixTerminal.js`), which on `EAGAIN` tries the raw fd number
  again on the next `setImmediate`, about 100 000 times a second; it gives up only on
  another error, which it logs as `Unhandled pty write error`. A terminal in raw mode
  (`stty raw`) whose program does not read fills after about 1 KB and answers `EAGAIN`;
  one in line mode throws the extra text away and never answers `EAGAIN`.
  - `kill()` alone: the queue goes on for 13–21 more writes, then logs the error:
    `EIO` once the terminal is gone, or `EBADF`, a write to the fd number after
    node-pty had closed it, as timing falls. A bare node-pty probe got `EIO` in 19 of
    20 runs; the same paste and close through Koloft's `PtyManager` got `EBADF` in each
    of its runs.
  - `destroy()`: it clears only the pending `setImmediate`; the write already in flight
    comes back `EAGAIN` and queues the next one, on the fd `destroy()` just closed —
    `EBADF` in 10 of 10 runs.
  - Emptying `_writeStream._writeQueue` before `kill()`: no new write starts, but one
    `fs.write` can already be on its way in a worker thread, and nothing calls it back.
    Measured 2026-12-28 (node-pty 1.2.0-beta.19, macOS 27.2): on a busy Mac 1 of 36
    closes logged `EIO`; with that write held for 5–300 ms, 4 of 4 logged `EBADF`; held
    until another terminal had opened with the same fd number, it put 64 528 bytes of the
    closed terminal's paste into that one.
  - Every write, and every new try after `EAGAIN`, begins in
    `_writeStream._processWriteQueue`, which also runs once the write on its way is back,
    done or with `EAGAIN`; any other error empties the queue and calls nothing. So with
    that function replaced by one that empties the queue, an empty queue means that no
    write is on its way and none will start.
  - **A program that ends by itself has the same hole.** node-pty lets go of the fd number
    when its socket is destroyed, before `onExit`, and does not wait for a write. Measured
    2026-12-28 (node-pty 1.2.0-beta.19, Electron 43.9.1 run as node, macOS 27.2.0), 64 KB
    unread at the end: a write went to the fd number after it was closed in 30 of 100 ends
    one at a time, and in 171 of 240 with 12 at once at the lowest priority. None of 640
    reached another terminal; with one opened in the instant the number was free, 52 of 180
    did, and with the write held back 3 of 3.
  - The socket is a Node stream, so every way it ends (end of output, a read error,
    node-pty's 200 ms limit) calls its `destroy(error)`. Held back there, the fd stays
    open, output is still read and handed on, and `close` and `onExit` wait. Held back one
    step later, in `_destroy(error, done)`, the stream already counts as destroyed while
    its handle still reads: output that came then was lost and threw `ERR_OUT_OF_RANGE`,
    in 30 of 30 forced runs (measured 2026-12-28, `destroy()` called while the program
    printed and a write was held for 100 ms; 0 of 30 when held back in `destroy`).
  - A write in the moment between the program's end and the socket noticing it fails with
    `EIO` on the terminal's own fd. node-pty logs that, and nothing can stop it beforehand.
- **node-pty cannot open a terminal from inside `app.asar.unpacked`.** It turns the first
  `app.asar` in its own folder's path into `app.asar.unpacked` to find `spawn-helper`
  (`lib/unixTerminal.js`), so a copy already loaded from `app.asar.unpacked` looks in
  `app.asar.unpacked.unpacked`. Read 2026-12-21 in the 1.2.0-beta.19 source, not run.
- **The binary built against Electron's headers loads in plain Node too.** Measured
  2026-12-21: `pty.node` from `npm run rebuild` (Electron 43.9.1, node-pty 1.2.0-beta.19)
  opened terminals in Node 24.23.0.

## §30 git

- **Prompts**: `GIT_TERMINAL_PROMPT=0` alone does not stop git asking; a configured
  askpass (`GIT_ASKPASS`, `core.askpass`, `SSH_ASKPASS`) still gets through, and
  `GIT_ASKPASS` in the env beats the repo's `core.askpass` (pinned by a unit test
  against a local server answering 401).
- **`GIT_OPTIONAL_LOCKS=0`** makes read-only commands like `status` skip `index.lock`,
  so they cannot collide (rc=128) with an agent's `git add` in the same checkout.
- **A failing `git pull` puts the cause last on stderr** (`fatal:` / `error:`), after the
  `From <url>` progress line and sometimes before `hint:` lines.
- **`git rev-parse --show-toplevel` prints the realpath**, so a folder reached through a
  symlink (`/tmp` → `/private/tmp`) gets a toplevel that does not start with the path
  asked about.
- **`git check-ignore`**: `-z` is only valid with `--stdin` (with pathspecs git exits
  128). It exits 1 with empty
  output when nothing is ignored — a normal answer — and 128 outside a repo.
  Given names as arguments, it prints any name with a non-ASCII character or a `"`
  quoted and escaped (`秘密.txt` comes back as `"\347\247\230\345\257\206.txt"`);
  with `-z --stdin` every name comes back exactly as sent. Outside a repo it exits
  before reading stdin, so writing 5,000 names (~160 KB) to it fails with `EPIPE`, which
  crashes Node unless the stdin stream has an `error` handler. With
  `core.precomposeunicode` (on by default in a macOS repo) git matches ignore rules
  against the composed (NFC) form of a name, as `git status` and `ls-files` show it;
  a name read from disk in decomposed (NFD) form and sent on stdin as-is matches no
  rule, though sent as an argument it is composed first. (Measured, git 2.54.0,
  macOS, 2026-10-25.)
- **`git ls-files`**: `--others` (and `--ignored`) prints a nested repository as one
  `dir/` entry. Run with `-C <dir>` it lists only files under that folder, relative to
  it, while `git diff --name-status` prints toplevel-relative paths for the whole repo
  (measured).
- **`git diff --name-status <base>` shows an unmerged file as plain `M`**; `U` appears
  only in a bare index-vs-worktree diff, `--cached` and porcelain (`UU`), and
  `git ls-files -u` lists unmerged paths directly (measured).
- **`git diff --no-index` exits 1 whenever the sides differ**, so its diff arrives on a
  rejected `execFile`'s stdout. A file caught mid-rewrite by `cat >` can be read at zero
  bytes (measured: an 85-character diff, a header with no hunks), or the read fails.
- **In a linked worktree `.git` is a FILE** holding
  `gitdir: <repo>/.git/worktrees/<name>` (a submodule: `.git/modules/<name>`); the
  gitdir can be relative, and the common repo root is three levels above a worktree's
  gitdir.
- **A commit writes nothing inside the checkout's own folder, only under its git dir**
  (`git rev-parse --git-dir`, read against the folder it ran in): `index`, `logs/HEAD` and `COMMIT_EDITMSG`
  there, plus the branch ref, its log and new objects in the common `.git`. For a
  linked worktree that git dir is `<repo>/.git/worktrees/<name>`, outside the
  worktree's folder, so a folder watch on the worktree sees no commit at all.
  **`logs/HEAD` moves on every move of HEAD and only then**: `fs.watchFile` (500 ms
  poll) on it fired about 260 ms after a commit in a plain checkout and in a linked
  worktree, and also on `commit --amend` and `reset --hard`; `git status` and
  `git add` left it alone. **A plain `git status` rewrites `index`** whenever a
  tracked file's time changed since the index was written (it did so on two runs in
  a row), while `status` and `diff` run with `GIT_OPTIONAL_LOCKS=0` touched nothing in
  the git dir — so a watch on `index` would fire on every status line refresh, and one
  on `logs/HEAD` does not. (Measured 2026-11-08, git 2.54.0, macOS APFS, on a
  throwaway repo with one linked worktree.)
- **A worktree made inside the repo (under `.claude/worktrees/`) is not ignored by
  itself**; without a `.gitignore` line the parent shows an untracked `.claude/`.
  `--exclude-standard` honours an uncommitted `.gitignore`.
- **`git worktree add <path>` refuses a path that already exists.**
- **`git worktree add <path>` also refuses a path whose folder was deleted with `rm -rf`
  while git still registers it** ("is a missing but already registered worktree; use
  'add -f' to override, or 'prune' or 'remove' to clear"; `git worktree list` shows it
  `prunable`). `git worktree remove <path>` on that missing folder clears the
  registration and keeps the branch, after which `add` works; it matches the
  registration through a symlinked spelling of the path (`/var/…` for a tree added as
  `/private/var/…`), answers "is not a working tree" for a path git never registered,
  and refuses a locked one. A tree deleted with `git worktree remove` leaves nothing
  registered. (Measured, git 2.54.0, macOS, 2026-10-18, on a throwaway repo.)
- **A locked worktree whose folder is gone is never marked `prunable`**: `git worktree list
  --porcelain` shows it with its `locked` line alone, like one that is there, `git worktree
  prune` keeps it, and `git worktree add` on its path exits 128 ("is a missing but locked
  worktree"). `git worktree unlock <path>`, then `remove <path>`, clears it with the folder
  still gone, and `add <path> <branch>` works again. `add` of a branch another worktree has
  checked out exits 128, "is already used by worktree at '<path>'". (Measured, macOS,
  2026-12-24, on a throwaway repo.)
- **`git worktree add` stopped by SIGTERM mid-checkout can leave a half-filled folder that
  still has its `.git` file, though git already dropped the worktree**: it deletes
  `<repo>/.git/worktrees/<name>` first, then the folder, and gives up on the folder at the
  first subfolder its own checkout, a child that keeps writing for up to about 0.7 s,
  puts a file back into. Whether `.git` went before that follows the folder's read order.
  Stopped at a random moment in repos of 30,000 and 120,000 small files in subfolders, 92
  times: 40 left no folder, 13 a folder with no `.git`, 39 a folder whose `.git` names a
  gone folder, none one whose `.git` still led somewhere. In such a folder `git status`
  exits 128 ("not a git repository"), `git worktree list` does not show it, and
  `git worktree add` on it exits 128, "already exists". (Measured, git 2.54.0, macOS APFS,
  2026-12-21, on throwaway repos.)
- **`git checkout-index -a` without `-f` never touches a file that is there**, so it puts
  back only the missing ones; it then exits 1, with `-q` in silence, so whether all are
  back is read from `git ls-files --deleted`. It stops with 128 at the first path whose
  folder is a file ("cannot create directory"). With `--git-dir`, `--work-tree` and a
  `GIT_INDEX_FILE` of its own, read with `read-tree -m <commit>`, it fills any folder and
  registers nothing; a sparse checkout stays sparse. Stopping the `sh` that runs it leaves
  git filling on; a second one started then fails on files the first is just making
  ("File exists") and passes when run again. (Measured, git 2.54.0, macOS, 2026-12-21, on
  throwaway repos.)
- **`git checkout-index` stopped by SIGTERM leaves the file it was writing cut short, and
  nothing repairs it**: `git ls-files --deleted` does not list that file and a second
  `checkout-index -a` skips it. With 4 files of 40 MB, 4 of the 5 stops that hit git at
  work left one, and all 4 were still short after a second run. (Measured, git 2.54.0,
  macOS 27.2.1, 2026-12-30, SIGTERM to the process group at a random moment.)
- **A worktree made elsewhere with `git worktree add --no-checkout` becomes the worktree of
  another folder** once its `.git` file is moved there and
  `<repo>/.git/worktrees/<name>/gitdir` names the new place; `git worktree list` then shows
  that folder. No `post-checkout` hook runs. (Measured, git 2.54.0, macOS, 2026-12-21.)
- **`git worktree remove` (no `--force`) removes a tree whose only extra files are
  ignored** (`node_modules/`, `out/`), and refuses one with uncommitted or untracked
  files. **It refuses a locked tree** ("cannot remove a locked working tree"), and a
  session's worktree was seen still locked after its tab was killed, so `git worktree
  unlock` comes first (measured, git 2.54.0, 2026-10-02, on a throwaway repo).
- **`git worktree remove` deletes the ignored files too, so its time grows with
  `node_modules`**: 24k files (Koloft's own `node_modules`) took 1.1 s, 100k files
  3.8 s, and 250k files outran a 5 s `execFile` timeout. **Killed mid-delete, it leaves
  a half-removed tree**: the folder keeps whatever it had not deleted yet, the worktree
  stays registered in `git worktree list`, and its branch stays. Which files go first
  follows the folder's read order, not the name order: killed at 5 s, a tree of `.git`,
  `a.txt` and `node_modules/` still had `.git` and `a.txt` while `node_modules/` was half
  gone. (Measured, git 2.54.0, macOS APFS, 2026-10-08, on a throwaway repo.)
- **`git worktree remove` that cannot delete a file still unregisters the tree**: a
  read-only folder anywhere inside (`chmod 555`, ignored or tracked), a read-only parent
  folder, or a `chflags uchg` file makes it exit 255 with one line on stderr,
  `error: failed to delete '<tree>': Permission denied` (`Operation not permitted` for
  `uchg`). By then git has deleted `.git/worktrees/<name>`, so the leftover folder is
  no worktree: `git worktree list` no longer shows it, its branch stays, and a second
  `git worktree remove`, `--force --force` too, answers "is not a working tree". Only
  deleting the folder by hand (after `chmod -R u+w`) finishes it. Whether the tree's
  own `.git` file is gone follows the folder's read order: on macOS it stayed, so git
  run inside fails (`status` exits 128); on Linux it went, so git run inside finds the
  repository above it and reads that one's HEAD and status. A process whose cwd is
  inside the tree, holding a file there open, does not stop the removal on either.
  Apple's git prints that line in English even under `LANG=zh_CN.UTF-8`, and the git
  Koloft ships has no `share/locale`; a remote machine's git with its translations
  installed is not probed.
  (Measured 2026-10-27 on throwaway repos as a non-root user: git 2.54.0 on macOS
  APFS; git 2.39.5 on Debian 12 in the e2e sshd Docker image.)
- **A half-removed tree can lose its `.git` file first** (seen once in 42 kills of
  `git worktree remove --force` on git 2.x, 2026-10-24; not again in 186 kills at
  100–220 ms on git 2.54.0, 2026-10-26). Git run inside that folder then reads the
  parent checkout around it: `git rev-parse --show-prefix` prints the folder's path
  inside the parent (`.claude/worktrees/<name>/`) where a worktree's own top prints an
  empty line, `symbolic-ref HEAD` names the parent's branch, and `status` lists the
  parent's changes. `git worktree remove [--force]` refuses it (`validation failed,
  cannot remove working tree: '<path>/.git' does not exist`) and `git worktree list`
  marks it `prunable`. **`git worktree repair <path>`, run in the parent, writes the
  `.git` file back but exits non-zero** (`repair: .git file broken: <path>`); afterwards
  `status` lists the deleted files as ` D` and `git worktree remove --force` removes the
  folder and its registration. Once the registration under `.git/worktrees/<name>` is
  gone too, `repair` cannot write the file back. (Measured 2026-10-26
  with the `.git` file deleted by hand, on git 2.54.0 macOS and git 2.39.5 Debian 12 in
  Docker, on a throwaway repo.)
- **The mtime of `<repo>/.git/worktrees` moves when a linked worktree is added, removed
  or pruned, and only then**: a repo with none has no such folder, `git worktree add`
  creates it, and the last `remove` or `prune` deletes it again. A checkout or a lock
  inside a worktree, `git worktree move`, and an `rm -rf` of a worktree's folder (which
  `git worktree list` then shows as `prunable`) leave it as it was. (Measured, git 2.54.0,
  macOS APFS, 2026-10-17, on a throwaway repo.)
- **`.git/FETCH_HEAD` is rewritten on every fetch** and a fresh clone has none, so its
  existence and mtime show whether a fetch ran. **A failed fetch writes it too** (0
  bytes), so its mtime says a fetch was tried, not that one worked — read it before
  fetching. With `BatchMode=yes` and no askpass, a fetch the machine has no credentials
  for fails at once with exit 128 and never waits: `Host key verification failed.` (ssh
  origin, host not in `known_hosts`, 0.4 s), `Permission denied (publickey).` (no key,
  0.6 s), `could not read Username … terminal prompts disabled` (https needing a login,
  0.3 s). (2026-10-06, git 2.39.5 on Debian 12 in the e2e sshd Docker image, reached
  with `/usr/bin/ssh` and `SshHost`'s options; a public https origin fetched in 1.6 s.
  The 0-byte `FETCH_HEAD` also came from a fetch of a missing local path with git 2.54.0
  on macOS 27, 2026-10-11.)
- **While a rebase is stopped, HEAD is on no branch**: `git symbolic-ref -q HEAD` prints
  nothing and exits 1. The branch being rebased is still named, as `refs/heads/<name>`,
  in `rebase-merge/head-name`, or in `rebase-apply/head-name` with `--apply`, under
  the git dir (`git rev-parse --git-path` finds either, in a linked worktree too).
  (2026-12-25, git 2.54.0, macOS, both kinds stopped on a conflict.)
- **Where a branch is pushed** is in `branch.<name>.remote`, `.merge` and `.pushRemote`.
  `git push -u origin mine:other` writes `remote origin`, `merge refs/heads/other`; `git
  push origin mine:other` without `-u` writes nothing, only `refs/remotes/origin/other`
  appears. `git worktree add -b x <path> origin/main` writes `merge refs/heads/main` though
  nothing was pushed there; `git checkout --track -b x main` writes `remote .`. The remote
  may be an address in place of a name: `git ls-remote --get-url <remote>` prints the address
  for both, `insteadOf` applied, while `git remote get-url` exits 2 on an address.
  A push that moves a branch's copy, `refs/remotes/<remote>/<branch>`, writes `update by push` with
  the pushed commit in that copy's reflog; the local branch's own reflog holds that commit too, as
  `commit: …`. A branch only cut from there has it as `branch: Created from …` (after `branch -m`
  also as `Branch: renamed …`), one brought up to it as `reset: …` or `pull: Fast-forward`, so they
  are told apart. (2026-12-26, git
  2.54.0, macOS, on throwaway repos.)
- **`gh pr checkout` of a fork's pull request** writes both `remote` and `pushRemote`: the
  fork's address with `merge refs/heads/<its branch>` when maintainers may push to it, else the
  base repository with `merge refs/pull/<n>/head`; a branch named like the base's main branch is
  checked out as `<fork owner>/<branch>`. With a remote for the head repository it is a plain
  `checkout -b <branch> --track <remote>/<branch>`. (Read in cli/cli v2.104.0
  `pkg/cmd/pr/checkout/checkout.go`, 2026-12-26, not run.)
- **The `ext::` transport** is refused unless `protocol.ext.allow` permits it (the repo's
  own config is enough), and git splits its command on spaces.
- **After a squash merge, a pruned fetch makes the branch's commits look unpushed**: the
  squash commit on `main` is a new commit, so the branch's own commits are reachable only
  from the branch and its `origin/<branch>` copy. Once the server deletes the branch and
  anything runs `git fetch --prune`, `origin/<branch>` goes, and
  `git log <branch> --not --exclude=<branch> --branches --remotes` lists every one of
  them, even after local `main` fast-forwards to the squash commit. A plain
  `git fetch origin main` leaves `origin/<branch>` in place. `git log --ignore-missing`
  skips a `^<sha>` whose object the repo does not have instead of exiting 128.
  (2026-10-22, git 2.54.0, macOS, on a throwaway bare remote with a second clone doing
  the squash, push and branch delete.)
- **`git remote get-url origin` answers "origin" and exits 0 when the clone has no such
  remote but some setting of it**, such as `remote.origin.prune` in its own `.git/config`;
  `git remote` lists it too, and `git config --get remote.origin.url` exits 1. With that
  setting only in the global config it exits 2, "No such remote". (2026-12-30, git 2.54.0,
  macOS, in throwaway repositories.)

## §31 ripgrep and git grep

- **Output with NUL separators**: `rg --null` prints `<path>\0<line>:<text>`, while
  `git grep -z -n` prints `<path>\0<line>\0<text>`.
- **With no search path and a stdin that is not a tty, rg reads stdin** — under
  `execFile` (an open pipe) it blocks forever. rg exits 1 for no matches, and exit 2 can
  still come with printed matches when some file failed to read.

## §32 GitHub

- **Anonymous API calls are limited to 60 per hour.**
- **The edge can answer one request with a 5xx and the next with 200** (observed: 504 on
  the releases list, 2026-09); one retry after a short pause fixes it.
- **Release asset URLs answer with a 302** to a signed S3 host.
- **A private repo answers 404 to a signed-out browser**, not a login form, and
  `https://github.com/login?return_to=<path>` brings the same tab to the target once
  login finishes (checked by hand, signed out, on a private repo).
- **A signed-in browser holds a `logged_in=yes` cookie**; `user_session` is the session
  cookie itself.
- **`gh api graphql -f owner=… -f name=… -f query=…`** sends every `-f` field other than
  `query` as a string GraphQL variable; `-F` would turn a repo named `123` into a number.
  For a repo it can read it exits 0 and prints
  `{"data":{"repository":{"issues":{"totalCount":N},"pullRequests":{"totalCount":M}}}}`.
  For a repo that is missing or hidden from the login it exits 1, printing
  `"repository":null` plus a `NOT_FOUND` error; with no login it exits 4 and prints
  "To get started with GitHub CLI, please run: gh auth login". (2026-10-03, gh 2.89.0,
  run by hand against a public repo, a made-up name, and an empty `GH_CONFIG_DIR`.)
- **`gh pr checks <n> --repo o/r --json name,bucket,link,workflow`** prints a JSON array
  and exits 0 even when a check failed. `bucket` is one of `pass`, `fail`, `pending`,
  `skipping`, `cancel`. A check from GitHub Actions links to
  `…/actions/runs/<run>/job/<job>`; one from an app outside Actions (CodeQL's own
  check-run) links to `…/runs/<id>` with `workflow` empty. A number with no pull request
  exits 1 with "GraphQL: Could not resolve to a PullRequest…" (a branch name: "no pull
  requests found for branch …"); a pull request whose repo runs no checks exits 1 with
  "no checks reported on the '<branch>' branch"; signed out it exits 4 with the
  `gh auth login` line. `--help` says exit 8 means "checks pending" — not seen with
  `--json` (inferred, not checked). (2026-10-08, gh 2.89.0, by hand against
  superkoh/koloft #385/#387, PR 999999, octocat/Hello-World #11472, an empty
  `GH_CONFIG_DIR`.)
- **`gh issue list --repo o/r --json …`** exits 1 with an empty stdout and "the 'o/r'
  repository has disabled issues" where issues are off, as they are by default in a fork;
  `gh pr list` still answers there. (2026-12-30, gh 2.104.0, by hand against
  torvalds/linux.)
- **`gh run view --job <job> --repo o/r --log-failed`** prints the whole job, not only
  the failed step (118 KB for one failed `format:check`), one line each as
  `<job>\t<step>\t<ISO time> <text>`, with the step often `UNKNOWN STEP`, ANSI colour
  codes left in, and the failure marked by a `##[error]` line. (2026-10-08, gh 2.89.0,
  job 112815692712 of superkoh/koloft.) Where the step is named it printed only that
  step: job 107036731098 (PR #3, `npm ci`) came back as 38 lines, 3,366 bytes, all
  `check\tRun npm ci\t…`, with `##[error]Process completed with exit code 1.` as the last
  line (that the step name decides this is inferred, not checked). **The first line's
  time starts with a UTF-8 byte-order mark**
  (`﻿2026-09-23T03:47:43.4098300Z`).
- **GitHub no longer names the steps, so gh prints the whole job.** On 2026-11-17 the run
  log archive (`gh api repos/o/r/actions/runs/<run>/logs`) held only `0_check.txt` and
  `check/system.txt`, no per-step file, both for PR #3's run 35815732286 and for run
  43818243996 of 2026-11-16. So `--log-failed` on job 107036731098 printed the whole job,
  212 lines, 22.6 KB, every line `check\tUNKNOWN STEP\t…`, with gh 2.89.0 (an empty
  `XDG_CACHE_HOME`, so a fresh download), 2.102.0 and 2.104.0 alike. In that text each
  step opens with a `##[group]Run <step>` line, the failed step's last line is
  `##[error]Process completed with exit code 1.`, and the cleanup after it opens with a
  line `Post job cleanup.`. gh keeps the archive in `~/.cache/gh/run-log-<run>-<n>.zip`.
- **gh 2.102.0 and 2.104.0 write ESC as the two characters `^[`**, so a colour code
  reaches stdout as `^[[36;1m`; 2.89.0 wrote the ESC byte. Same job, output to a pipe or
  file (2026-11-17).
- **`gh pr checks` reads a closed pull request the same way**: PR #3 (closed) printed
  `check` as `fail` and `close` as `skipping` (workflow "Pull requests are not open yet"),
  exit 0, so Koloft's menu reads `Checks · 1 failing of 2`.
- **gh finds its token in the login keychain only under the real `HOME`**: with a scratch
  `HOME`, `gh pr checks` exits 4 with the `gh auth login` line; with a scratch `HOME` but
  `GH_CONFIG_DIR` set to the real `~/.config/gh` it exits 1 with "HTTP 401: Requires
  authentication". So an e2e app, whose `HOME` is a scratch folder, reaches the signed-in
  gh only through a `gh` on its PATH that sets the real `HOME`.
- The three bullets above: 2026-10-08, gh 2.89.0, by hand (`gh pr checks 3 --repo
  superkoh/koloft --json name,bucket,link,workflow`, `gh run view --job 107036731098
  --log-failed`, a node probe with a scratch `HOME`), and established in the real app by
  `github-button.spec.ts` › "G13: the real gh reads superkoh/koloft PR #3 as one failing
  check of two, and Send failing checks pastes its name, job link and the npm ERESOLVE
  excerpt …" (2 runs), `agent-tools-real-smoke.spec.ts` › "a real Claude Code holds the
  failing checks of PR #3 in its input box unsent …" (3 runs) and "a real Codex holds the
  failing checks of PR #3 in its composer unsent …" (5 runs), and `remote-ssh-lab.spec.ts`
  › "E-SSH-12: the GitHub button on a session on the machine commits and pushes there …"
  (2 runs). GitHub keeps Actions logs for 90 days by default, so job 107036731098's log is
  expected to go around 2026-12-22 and these cases to fail on it then (inferred, not
  checked).
- **`GET /user` with a token GitHub does not know answers 401** with
  `{"message":"Bad credentials",…}`, and the answer lists `X-OAuth-Scopes` among the
  headers a browser may read. `GET /repos/<o>/<r>` without a token answers 200 with no
  `permissions` field. (2026-10-12, curl against api.github.com with a made-up `ghp_`
  token, and `octocat/Hello-World`.)
- From GitHub's docs, inferred, not checked: a classic token's `GET /user` carries
  `X-OAuth-Scopes: repo, read:org, …` and a fine-grained token's carries none; with a
  token, `GET /repos/<o>/<r>` adds `permissions.push`; a private repo the token cannot see
  answers 404; an organization that restricts OAuth apps answers 403 with a message about
  "OAuth App access restrictions"; an organization that enforces SAML single sign-on
  answers a token it has not authorized with 403, a header `X-GitHub-SSO` and "Resource
  protected by organization SAML enforcement. You must grant your … token access to this
  organization." (the wording is from public bug reports, not from the docs), with no name
  of the organization in the text; the private commit address is
  `<id>+<login>@users.noreply.github.com`.
- **`gh api graphql --include`** prints the status line, the headers (each ending `\r\n`), an
  empty line and the body to stdout, also when it exits 1. It exits 1 for any `errors` in a 200
  answer, with their messages on stderr and `data` still in the body; for 401, 403 and 502 too
  (a body that is not JSON is left out). (2026-12-26, gh 2.104.0 against a made-up server on
  127.0.0.1, `GH_HOST=github.localhost` through `HTTP_PROXY`, no account.)
- **GitHub's GraphQL limits**, from its docs, inferred, not checked: a used-up limit answers 200
  with an error of type `RATE_LIMITED`, `x-ratelimit-remaining: 0` and the time it ends in
  `x-ratelimit-reset` (seconds); a secondary limit answers 403 or 200 with "secondary rate
  limit" in its message and sometimes `retry-after` (seconds). A field a server does not know
  fails the whole question with `extensions.code: undefinedField` and its `fieldName`.
  `closedByPullRequestsReferences` is in the published schemas of github.com and Enterprise
  Server 3.19 (2026-12-26); an older Enterprise Server is not probed.
- **`--jq` can read the environment of the `gh` process**: `gh pr view 389 --repo
  superkoh/koloft --json number --jq '$ENV.HOME'` printed the home folder. So a `--jq`
  given by someone else can print any secret in that environment. (2026-10-09, gh 2.89.0,
  run by hand.)
- **`gh issue list` / `gh pr list --repo o/r --state open --json …`** print a JSON array
  of objects with the fields asked for (`number`, `title`, `url`, `updatedAt` as an ISO
  time; a pull request also has `headRefName` and `isCrossRepository`), newest created
  first, and exit 0. Signed out, each exits 4 with the `gh auth login` line. A pull
  request from a fork has `isCrossRepository: true` and a `headRefName` that names a
  branch of the fork, not of the repo — so the same name may be a different branch here.
  GitHub keeps `refs/pull/<n>/head` for a fork's pull request and a same-repo one alike
  (`git ls-remote https://github.com/cli/cli refs/pull/14629/head refs/pull/14580/head`
  listed both). (2026-10-09, gh 2.89.0, by hand against superkoh/koloft and cli/cli, and
  an empty `GH_CONFIG_DIR` with a scratch `HOME`.)
- **`gh pr list --repo o/r --state merged --head <branch> --json headRefOid`** still
  finds a pull request after GitHub deleted its branch on merge, and prints
  `[{"headRefOid":"<sha>"}]`, the branch tip it was merged from — the same sha
  `refs/pull/<n>/head` holds. A squash merge keeps that sha only as the pull request's
  head, never in `main`. (2026-10-22, gh 2.89.0, by hand against superkoh/koloft #934,
  branch `worktree-cmd-p-at-target-workspace`, deleted on merge.)
- **Without `--head`, `gh pr list --repo o/r --state merged --limit N --json
  headRefName,headRefOid`** lists the last N merged pull requests, newest first, one
  `{"headRefName":"<branch>","headRefOid":"<sha>"}` each, branches deleted on merge
  included. On superkoh/koloft, 100 reached back three days and 500 about a month
  (to 2026-09-23); #934's branch was in both. A branch older than the list is missing
  from it, so missing does not mean "never merged". (2026-10-25, gh 2.89.0, by hand.)
- **`gh issue create` with no terminal never prompts**: missing `--title` it exits 1 at
  once with "must provide `--title` and `--body` when not running interactively" and
  creates nothing. A flag given as `--flag=value` keeps a value that starts with `-`
  (`gh issue list --search=-label:bug` listed issues without the label). What a
  successful create prints is not probed (no test repository was used). (2026-10-09, gh
  2.89.0, by hand against superkoh/koloft, stdin from `/dev/null`.)
- **gh's own top-level commands** are agent-task, alias, api, attestation, auth, browse,
  cache, co, codespace, completion, config, copilot, discussion, extension, gist, gpg-key,
  issue, label, licenses, org, pr, preview, project, release, repo, ruleset, run, search,
  secret, skill, ssh-key, status, variable and workflow (`## gh …` headings of
  `gh help reference`, 2026-10-19, the gh 2.102.0 Koloft ships), where `co` is a default
  alias for `pr checkout` that the owner can redefine. Any other first word is
  an alias or an installed extension. From gh's docs, inferred, not checked: an alias,
  an extension, `gh copilot`, and the browser, pager or editor named by `gh config set`
  each run another program, which inherits gh's environment (so `GH_TOKEN`); and a short
  flag takes its value attached (`-qenv`, `-Ro/r`) as cobra/pflag flags do.
- **Words after `--` go to another program**: `gh repo clone`, `gh repo fork` and
  `gh gist clone` hand them to git (`-- <gitflags>`, where git's `--upload-pack=<cmd>`
  runs any program), `gh codespace ssh` to ssh and `gh codespace cp` to scp (their
  `### gh …` lines in `gh help reference`, 2026-10-19, gh 2.102.0). No other command
  takes `--`.
- **`gh issue create` and `gh pr create` are also `gh issue new` and `gh pr new`** (ALIASES
  in their `--help`), and `-R`/`--repo` may come before the subcommand:
  `gh issue -R acme/app new --help` prints the create help. Their title and body come from
  `-t`/`--title`, `-b`/`--body` and `-F`/`--body-file` (`-` is standard input).
  (2026-11-09, gh 2.89.0, by hand.)
- **`-R`/`--repo` may even come before the first word**: `gh -R o/r issue delete 1 --help`,
  `gh --repo=o/r secret set X --help` and `gh --repo o/r repo deploy-key delete 1 --help`
  each print that command's help, though `gh` itself lists no such flag. `gh secret remove`
  and `gh variable remove` are other names for `delete` (ALIASES in their `--help`); the
  other `delete` commands list none. In `gh repo edit`, `-h` is `--homepage`, not help.
  (2026-12-23, gh 2.102.0, by hand, no request sent.)
- **Which repository gh acts on in a folder** (read in cli/cli v2.104.0
  `pkg/cmd/root/root.go`, `pkg/cmd/factory/default.go`, `context/context.go`,
  `context/remote.go` and `pkg/cmdutil/repo_override.go`, 2026-12-23, not run): remotes are
  tried in the order `upstream`, `github`, `origin`, then the rest. The commands that have
  `-R` take `-R`, then `GH_REPO`. After those, all but `secret` and `variable` take the
  remote whose `remote.<name>.gh-resolved` is set (`base` means that remote, `owner/name`
  means that repository, both written by `gh repo set-default`), then, with no terminal,
  the first remote. `gh repo delete` and `gh repo edit` do the same with no repository
  named, but read neither `-R` nor `GH_REPO`. `gh variable` takes the first remote and never
  reads `gh-resolved`; `gh secret set` and `delete` do so too with one remote, and with more
  than one refuse, or ask at a terminal. So in a fork's clone a plain `gh variable set`
  changes the parent, not `origin`. `{owner}`, `{repo}`, `:owner` and `:repo` in a `gh api`
  endpoint are filled in as for the commands that read `gh-resolved`.
- **`gh api` sends POST once it has a field or `--input` and no `--method`**, else GET
  (`pkg/cmd/api/api.go`, v2.104.0, read 2026-12-23).
- **A commit status** (`gh api -X POST repos/o/r/statuses/<sha> -f state=… -f context=…
  -f description=…`) is written by any login with push access and read back with its
  context, state, description and time. A later write with the same context on the same
  commit wins, whatever its state. A description over 140 characters is refused (300
  was), and so is a commit GitHub does not have ("No commit found for SHA"): push first,
  then stamp. (2026-12-07, gh 2.104.0, by hand against a throwaway branch of
  superkoh/koloft, deleted after.)
- **A ruleset rule "require status check `X`" with an empty bypass list stops
  `gh pr merge --squash --admin`**, while a rule in another ruleset that admins may
  bypass (one approval) is still skipped by `--admin`. With "require branches to be up
  to date" also on, a merge is refused with `Required status check "X" is expected.`
  when `X` is missing and also when it passed but the branch is behind the base (the
  same words); `… is failing.` and `… is pending.` for those states. A status on the
  old head does not carry to a new commit that merges the base in. The merge API
  refuses the same way, and so does moving the base branch by API (or `git push`) to a
  commit without the status; with `X` on the top commit it goes in, and GitHub checks
  only that top commit. The rule names no app: a status written with `gh api` counts.
  A merge commit whose message carries `[skip ci]` runs no CI, and a squash merge of
  the PR keeps only the PR's title and body, not that message. Merging three such PRs
  one after another, the third was refused once with "Base branch was modified" and
  went in on a retry a second later. (2026-12-07, gh 2.104.0 against throwaway `verify-probe/**`
  branches and rulesets of superkoh/koloft, all deleted after.)
- **Right after a `git push`, `gh pr view --json headRefOid` can still name the old
  head**: about a second after pushing 21792b1 to PR #3125 it printed the previous
  head, and the right one when asked again. So code that just pushed trusts the sha it
  pushed, not the PR's reported head. (2026-12-07, gh 2.104.0, by hand.)
- **How far a PR's head is behind `main`, and its stamp, without a fetch**: `gh api
  repos/o/r/compare/main...<sha> --jq .behind_by` prints the number of `main`'s
  commits the head lacks (2 for #3125's head once `main` moved twice; `status` was
  `diverged`). `gh api repos/o/r/commits/<sha>/status` gave `statuses: []` and `state: pending` on a
  commit with none; that it lists the latest status per context there is from GitHub's
  docs, not measured. `gh run
  list --workflow ci.yml --branch main --json status,conclusion,url` lists newest
  first; a run cut short by a newer push reads `completed` / `cancelled`. About 1.5 s
  for a PR view, then the other three at once. (2026-12-07, gh 2.104.0, by hand
  against superkoh/koloft.)
- **A workflow's `concurrency` with `cancel-in-progress: false`** lets the run going
  finish and keeps only the newest of the runs waiting behind it, the others ending
  `cancelled` (GitHub's docs, 2026-12-07; not measured).
- **`gh pr view` on a branch with no pull request** exits 1 with
  `no pull requests found for branch "<branch>"`. **`gh api <path> --paginate --jq
  '.[] | {…}'`** prints one compact JSON object a line across all pages; an issue
  comment's `author_association` is `OWNER` for the repo owner. (2026-12-07, gh 2.104.0,
  by hand against superkoh/koloft.)
- **`gh pr list --label <l>` reads a search index that lags**: two PRs labelled one after
  the other, the list taken a second later held only the first; and about two minutes
  after one of them merged (and lost its branch), the list still gave it as open and
  labelled. `gh pr view <n> --json state,labels` gave the true state at once. So a list
  by label is only a list of PRs to look at one by one.
- **`gh label create <name>` for a label that exists** exits 1 with `label with name
  "<name>" already exists; use \`--force\` to update its color and description`.
- **`repos/o/r/issues/<n>/events`** lists a `labeled` event per label added, with
  `.label.name` and `created_at` to the second.
- **`gh run list --branch <b> --workflow ci.yml --json status,conclusion`**: a run a
  newer push cancelled is `status: completed` with `conclusion: cancelled` (5 of the 7
  newest runs on `main`); a branch with no runs prints `[]`.
- **`gh pr view <n> --json mergeCommit`** prints `{"mergeCommit":{"oid":"<sha>"}}` once
  merged.
- **`[skip ci]` in a PR's head commit message skips the `pull_request` workflows too**:
  no `pr-title.yml` run came for PRs whose only commit carried it, neither on opening nor
  when a merge-in commit that also carried it was pushed. So the title check never runs
  on the commit a `--merge` batch pushes; a ruleset that requires it is passed only with
  `--admin`.
- **The repo squashes with `COMMIT_OR_PR_TITLE` / `COMMIT_MESSAGES`, and GitHub does not
  count a merge commit**: a PR of one commit plus a pushed merge of its base squashed to
  `<that commit's subject> (#N)`, as a one-commit PR does, and the merge commit's own
  message (`… [skip ci]`) did not reach the squash, so `main`'s CI still runs on it.
- The seven bullets above: 2026-12-07, gh 2.104.0, against superkoh/koloft and throwaway
  `verify-probe/lv-*` branches and PRs #3130–#3132, closed and deleted after.
- **In an issue search, `repo:` and `user:` widen each other, and `-repo:` narrows**:
  `user:cli` found 1154 open issues, `user:cli repo:microsoft/vscode` 18336, all of the five
  shown from vscode, and `user:cli -repo:cli/cli` 41. Two `repo:` add up (1113 and 23 gave
  1136); `author:` with `repo:` narrows (13 pull requests of a bot in `user:cli`, 1 with
  `repo:cli/cli`). A repository that does not exist is passed over in both forms and is no
  error, 60 of them beside a real one too; on its own it finds 0. (2026-12-28, GraphQL
  `search(type: ISSUE)` through gh, by hand on public repos of github.com, once each; not
  tried on a company server.)
- **One issue search takes 301 `repo:` words**: 300 made-up repositories before
  `repo:cli/cli` found the same 1113 open issues as `repo:cli/cli` alone. **`repository(owner,
  name) { nameWithOwner }` follows a rename**, which a search does not, and takes any
  letter case: `facebook/jest` gives `jestjs/jest`, `CLI/CLI` gives `cli/cli`. One that does
  not exist gives `null` and a `NOT_FOUND` error whose `path` is its alias, and the others
  asked with it are still answered. (2026-12-28, GraphQL through gh, by hand on github.com,
  once each; not tried on a company server.)
- **`git@host:/owner/name.git` is the same request as `ssh://git@host/owner/name.git`**: for
  both, git runs `git-upload-pack '/owner/name.git'` on the server, slash included (2026-12-29,
  git 2.56.1 and OpenSSH in an Alpine container, a server that wrote down what it was asked).
  GitHub documents the `ssh://` form, so it takes the other one too (inferred, not run
  against GitHub).
- **`ssh -G git.acme.com` prints the `HostName` of the SSH settings**, so with
  `Host git.acme.com` / `HostName 127.0.0.1` it says `127.0.0.1`, while the clone works and
  its remote still reads `git.acme.com` (same container).

## §33 ssh

- **ssh does not create the ControlPath folder**; if it is missing, every command fails
  at once with "No such file or directory".
- **A command riding an existing ControlMaster has no connect phase**, so
  `ConnectTimeout` never applies; only a local timeout can stop it.
- **`ConnectTimeout` also ends a connection that opens and then stays silent, through a
  ProxyJump bastion too.** To a frozen machine (`docker pause`) with no master up, `ssh -o
  ConnectTimeout=10 host true` exited 255 after 10.0 s with `Connection timed out during
  banner exchange`; without the option it still hung at 25 s, when the probe killed it.
  Riding a master to a frozen or cut-off machine, a command let run for 60 s ended after
  about 60 s, when the master gave the line up (exit 255). So Koloft's heartbeat gets 60 s
  to run but 10 s to connect: with 60 s for both, a connection attempt that hung held back
  every later one, and after a 20 s outage a just opened Koloft was connected again 39.9 s
  later instead of 5.2 s (2 of 2 runs each). (2026-12-30, OpenSSH_10.5p1 on macOS 27.2 to
  Debian bookworm, the e2e Docker ssh lab image; the outage was a `HostName` nobody
  answers on, 192.0.2.1.)
- **ssh honours the FIRST `-o` given for a key**: `-o BatchMode=yes` added after a
  user's `GIT_SSH_COMMAND` loses to their own BatchMode but beats the default.
- **`ssh host cmd` runs the command in a non-login shell — the user's own shell
  program**, which can be fish. `~/.local/bin`, `~/.koloft/node/bin` and, on a macOS
  host, `/opt/homebrew/bin` are not on PATH there, and `{ }`, `$$` and `export` are not
  safe syntax.
- **A program the user's rc files put on PATH is missing from `ssh host cmd`, and the
  user's own `"$SHELL" -lic` is what finds it.** A fake `gh` only in
  `/home/linuxbrew/.linuxbrew/bin`, looked for with `command -v gh` inside Koloft's own
  `sh -c` wrapper (PATH plus `~/.local/bin`, `~/.koloft/node/bin`, `/opt/homebrew/bin`,
  `/usr/local/bin`), and again after adding the PATH a login shell printed:

  | login shell, where its PATH line is | plain | `bash -lc` | `"$SHELL" -lic` |
  |---|---|---|---|
  | bash, `~/.profile` | missing | found | found |
  | bash, end of `~/.bashrc` (below Debian's "not interactive: return") | missing | missing | found |
  | zsh, `~/.zshrc` | missing | missing | found |
  | fish, `config.fish` | found | found | found |
  | tcsh, `~/.login` | missing | missing | missing: `Unknown option: -lic`, nothing on stdout |
  | `/snap/bin` in `/etc/environment`, no rc line | found | found | found |

  `/etc/environment` reaches `ssh host cmd` through sshd's `pam_env`, while Debian's
  `/etc/profile` sets PATH afresh, so a login shell's PATH there no longer held
  `/snap/bin` and only the appended PATH kept it. A `.bashrc` that echoes a line puts
  it on stdout, even for `ssh host cmd`. A `.bashrc` that leaves a job running in the
  background (`(sleep 20 &)`, `sleep 25 &`) holds a `$(… -lic … | sed …)` open until that
  job ends: 25.1 s; with the shell's own stdout and stderr sent to `/dev/null` and the
  PATH written to a file it names instead, the same lookup came back in 109 ms. Each
  other check took 100–135 ms in all, ssh included. (2026-11-07, OpenSSH_10.3p1 on
  macOS 27 to OpenSSH_9.2p1 on Debian bookworm, the e2e Docker ssh lab image plus zsh
  5.9, reached directly, a scratch node script.)
- **A remote Codex tab's app-server finds such a program only when its start script is
  handed that `"$SHELL" -lic` PATH.** A tool only in `/opt/ztools/bin`, and `command -v
  ztool` run by the fake Codex in a remote Codex tab of a built Koloft:

  | login shell, where its PATH line is | script runs `bash -lc` itself | script is handed the `"$SHELL" -lic` PATH asked over a plain `ssh host cmd` |
  |---|---|---|
  | bash, end of `~/.bashrc` | exit 1 | exit 0 |
  | zsh, `~/.zshrc` (plus an `echo` and a `sleep 25 &`) | exit 1 | exit 0, row bound 1.9 s after the click |
  | fish, `config.fish` | not run | exit 0 |
  | tcsh, `~/.login` | not run | exit 1, the tab still starts |

  So the script keeps its own `bash -lc` only for when the handed PATH is empty (tcsh, or
  a machine the ask could not reach). Running the `-lic` shell inside the script, under the tab's own `ssh -tt` line where it
  has a terminal, gave the same four results and bound in 1.4 s; it is not used, since an
  rc file that reads `/dev/tty` there (a passphrase or `compinit` question) could wait
  for ever with its question sent to `/dev/null` (read from how those tools ask, not
  run). The fake Codex runs its command with `sh -c` (zsh's `-c` where `/bin/zsh`
  exists), so this measures the PATH Koloft hands the app-server, not what a real Codex
  adds. On the bash and zsh machines a fake Claude Code tab's `command -v ztool` did not
  find the tool while its tab script added fixed folders only. (2026-11-11, OpenSSH_10.3p1
  on macOS 27 to the e2e Docker ssh lab image, Debian bookworm, plus zsh 5.9; a scratch
  Playwright spec driving a built Koloft.)
- **The real Claude Code and Antigravity shell tools add nothing from the
  user's rc files either**: started with that fixed-folder PATH and `SHELL=/bin/zsh`, each
  missed a program only `~/.zshrc` puts on PATH (CC§3, AGY§25), and each found it
  once the `"$SHELL" -lic` PATH was appended. So the tab script of those two is handed
  that PATH too. When the ask gives none they run without it, not with the Codex
  script's own `bash -lc`: inside tmux nothing would stop that shell if the login files
  it reads hang (inferred from where it runs, not run).
- **The same `"$SHELL" -lic` can say more than its PATH at almost no cost**: a
  `/bin/sh -c` that runs `printenv` once for each name asked for, after the PATH line, gave
  the exported ones and no other, from bash (`~/.profile`, end of `~/.bashrc`), zsh
  (`~/.zshrc`, `~/.zprofile`), fish (under `status is-interactive`) and dash as `sh`
  (`~/.profile`), also with a profile that prints, sets `noclobber`, has an alias for the
  program asked and leaves a job running. Median of 9 over ssh, before and after: bash 115 and
  118 ms, zsh 110 and 111, fish 110 and 113, sh 111 and 113. A profile that sleeps 4 s holds
  the answer 4.2 s, one that hangs until Koloft's 30 s are over. macOS's own zsh, bash and sh
  answered the same, run without ssh. `env | grep '^NAME='` instead is wrong twice: a line
  `NAME=1` inside another variable's value counts too, and macOS's own grep obeys an exported
  `GREP_OPTIONS=--color=always`, which puts colour codes before the name (GNU grep does not).
  (2026-12-30, OpenSSH on macOS 27.2 to Debian bookworm, the e2e Docker ssh lab image plus
  zsh, a scratch script.)
- **A login shell that hangs outlives the ssh that started it**: with `sleep 1000` in
  `~/.bashrc`, each such ask that Koloft ended after 30 s left its shell and the `sleep` running
  there. (2026-12-30, the e2e Docker ssh lab image, 3 of 3 asks.)
- **When a shell file last changed, to less than a second, in one `stat` call**: `stat -L -c
  '%n %i %z'` gives it on GNU coreutils (Debian 12, Fedora 41) and on Alpine's busybox, whose
  `%Y` has whole seconds only and which prints `%.9Y` without the fraction; macOS has `-f
  '%N %i %Fc'` and refuses `-c`. A name that is not there makes it exit 1, so only files that are
  there are named. Over ssh a look at about 30 names took 12.3 ms where `true` took 11.4, and 269
  where it took 266 with 60 ms added each way (medians of 41). (2026-12-30, Docker images and
  macOS 27.2.)
- **fish rewrites `~/.config/fish/fish_variables` by itself**: with `set -U fish_user_paths /tmp
  $fish_user_paths` in `config.fish` each start of fish gave the file a new date and inode, so its
  date does not say that a person changed something. (2026-12-30, Alpine's fish in Docker.)
- **ssh exits 255 when the host cannot be reached**, and rsync over ssh does the same.
- **A `RemoteCommand` in `~/.ssh/config` makes every ssh that also names a command
  fail** with `Cannot execute command-line and remote command.` (exit 255);
  `-o RemoteCommand=none` placed first wins over the config and the command runs.
  (2026-09-29, OpenSSH_10.3p1 on macOS 27 to Ubuntu 24.04.)
- **What the user's shell prints as it starts lands on `ssh host cmd`'s stdout, in front
  of the command's own output.** A `sh -c '…'` command run with `ssh -n -o
  RequestTTY=no`: an `echo` on line 1 of a bash user's `~/.bashrc` (above Debian's "not
  interactive, do nothing" guard) and an `echo` in a fish user's
  `~/.config/fish/config.fish` both came back as the first stdout line; an `echo` at the
  end of `~/.bashrc` (below that guard) and one in `~/.profile` did not. So a script
  whose output is read prints a mark of its own first, and only what follows the mark is
  its answer. (2026-11-08, OpenSSH_10.3p1 on macOS 27 to Debian 12 with bash 5.2.15 and
  fish 3.6.0, the e2e Docker ssh lab image, a scratch node script.)
- **`RequestTTY force` in the config gives even `ssh -n host cmd` a terminal**, and the
  terminal turns each `\n` of the output into `\r\n` (`printf "a\nb"` came back as
  `a \r \n b`), and a `tar | ssh host 'tar xf -'` push through it fails; `-o
  RequestTTY=no` first keeps the bytes as sent. The single-letter
  `-t` / `-tt` beats `-o RequestTTY=` in either order (`ssh -G` printed
  `requesttty force` for `-tt` with `-o RequestTTY=no` before or after it). (Same date
  and versions.)
- **One connection holds at most `MaxSessions` commands (sshd's default is 10)**, and
  every open `ssh -tt` riding a ControlMaster holds one for its whole life. Past the
  limit the master refuses (`mux_client_request_session: session request failed:
  Session open refused by peer`) and ssh quietly makes a new connection of its own,
  logging in again — which a `BatchMode` command cannot do for a password login.
  (2026-09-29 on an Ubuntu 24.04 box with the stock `sshd_config`: with 14 sessions
  held, the 15th printed that line and then `Authenticated … using "publickey"`; with
  10 held, the 11th still rode the master, so the real limit there was not pinned
  down.) On a password login with no `MaxSessions` line the limit is exactly 10: with
  the master opened by a password and nine more `sleep` sessions held on it (Koloft's
  own ssh options), the 11th `BatchMode` command, and an rsync over it, printed that
  line, then `Permission denied (password).`, and exited 255; a command on the
  `%C-spill` master failed the same way, as it has to log in too. Each session showed
  on the machine as a child of the one `sshd: puser@notty` process. (2026-11-15,
  OpenSSH_10.3p1 on macOS 27 to OpenSSH_9.2p1 on Debian bookworm, the e2e Docker ssh
  lab image reached on a published port, a scratch node script.)
- **On a password login a refusal is over before its own failed login is, and a second
  master cannot help there.** Koloft's own commands and pulls after a click filled the 10
  sessions for a moment: 9 commands were refused in 12 runs, with 6 to 9 of Koloft's
  short commands and three tabs open when each one started. Each refused ssh took 155 to
  190 ms to print `Permission denied (password).` and exit 255, and by then 3 to 5 short
  commands were left. All 17 commands and pulls sent over the `%C-spill` master after
  those refusals ended the same way. In 24 more runs 12 commands were refused, and each,
  asked again at once over the shared master, was answered in 28 to 65 ms. (2026-12-31, OpenSSH_10.5p1 on macOS 27.2 to
  OpenSSH_9.2p1 on Debian bookworm through a ProxyJump bastion, the e2e Docker ssh lab
  image, e2e E-SSH-75 with every background ssh logged.)
- **`ssh -W <socket>` is not a session: a full master still carries it, and its only
  "refused" means the socket is not there.** With `MaxSessions 2` and two `sleep`
  sessions held on the master (a plain command then printed the refusal line), `-W` to a
  socket a program listened on exited 0 and the bytes arrived, as it did with room. `-W`
  to a path with nothing behind it printed `Stdio forwarding request failed: Session
  open refused by peer` and exited 255 both with room and with the master full — the
  same words a full master gives a session. So how a `-W` ends says nothing about the
  master's room.
- **An ssh riding a ControlMaster exits 255 when sent SIGTERM, printing nothing**, the
  same code as a broken link. A `sleep 30` and a `cat` riding the master, and a `cat`
  whose process group got SIGTERM just after its stdin was closed, each exited 255
  within 2 ms with empty stderr (Node saw code 255, no signal); an ssh that had made a
  connection of its own after the refusal also exited 255, its stderr holding only the
  refusal lines from before. A `-W` held open exited 0. Node's
  `close` for the `sleep 30` came 28 s later, when the command ended on the machine,
  as the master still held the stdio passed to it; for the `cat`, at once. Closing the
  `cat`'s stdin alone made it exit 0. So only the caller knows that a 255 after its own
  SIGTERM is not a broken link.

  (2026-12-18, OpenSSH_10.5p1 on macOS 27.2 to OpenSSH_9.2p1 on Debian bookworm, the e2e
  Docker ssh lab image's `MaxSessions 2` user reached on a published port, the master
  opened with Koloft's own ssh options, a scratch node script; the `-W` rows ran once,
  with `LogLevel=ERROR` added, the SIGTERM rows twice without it.)
- **On macOS a command of 8,085 to 8,134 bytes, or of a length just under 16,384, 24,576
  or 32,768, cannot be handed to a ControlMaster**: `mm_send_fd: sendmsg(0): Message too
  long`, `mux_client_request_session: send fds failed`, exit 255, 10 of 10 (at 8,085, the
  edge, not every time). Without a ControlMaster no length fails. The client writes the
  command into the master's socket, which holds 8,192 bytes
  (`net.local.stream.sendspace`), and then sends its three file handles; two Python
  processes that do the same get `EMSGSIZE` whenever what the reader has not yet taken
  leaves a few dozen bytes free, so how fast the master reads decides too: 7 of 20 at
  8,160 bytes with a quick reader, 20 of 20 with one 2 ms late, 0 at 8,140 and below. The
  environment ssh sends along (`SendEnv`) counts as well. A command of 30 bytes that reads
  the real one from the first line of its stdin (`IFS= read -r c && eval "$c"`) never
  failed at 13 lengths up to 100,000 bytes, on a bash, a tcsh and a fish login, with and
  without a ControlMaster; it takes no more time, and the rest of the stdin reaches the
  real command byte for byte (also with bash 3.2, dash, ksh and zsh as `sh`).
  (2026-12-26 and 27, OpenSSH_10.5p1 on macOS 27.2 to OpenSSH_9.2p1 on Debian bookworm,
  the e2e Docker ssh lab image, a scratch script.)
- **While an rsync fills a slow line, every new command on the same ControlMaster waits
  behind it, for each of its round trips; a command already open there does not wait for
  a new session, only for the bytes ahead of it.** With 200 ms added delay and 2 Mbit/s
  from the machine to the Mac, five 20 MB transcripts and twenty 300 KB status logs still
  to copy, each rsync killed at 12 s (the transcripts gained 2–3 MB a round): a heartbeat
  that took 0.4 s on a free line took 8.3–8.5 s, a command that writes its stdin to a
  file on the machine took up to 18.7 s (27.8 s at 1 Mbit/s), and an rsync of only the
  small `.json` files of the hook folder mostly ran past its 12 s. A line printed by a
  command already open came through 2–9 s late. A `koloft` command on the machine got its
  answer in 0 of 3 tries within 30 s when its request waited for the copies, in 6 of 15
  within 60 s when that small rsync brought it (2 and 1 Mbit/s), and in 24 of 24, after
  12–40 s, when the open command said it.
  (2026-12-23, OpenSSH_10.5p1 and openrsync on macOS 27.2 to OpenSSH_9.2p1 on Debian
  bookworm, the e2e Docker ssh lab image reached on a published port, `tc … netem delay
  200ms rate 2mbit limit 2000` in the container, a scratch script running Koloft's own
  `RemoteSync`.)
- **Killing an ssh whose command is `cat > file` can leave an empty file on the machine,
  with `cat` ending 0**: the ssh was killed at 10 s, before its input had gone over, and
  the `&& mv` behind the `cat` still ran. Seen three times in the runs above.
- **A reverse forward can be added to a live ControlMaster.** `ssh -O forward -R
  0:127.0.0.1:<port> host` prints the port sshd picked on **stdout** and exits 0; the
  machine listens on its 127.0.0.1 and ::1 only, and normal commands keep riding the
  master. `ssh -O check host` prints `Master running (pid=N)` on **stderr**. Facts
  around it:
  - `-O cancel -R` must repeat the spec exactly as asked (`0:127.0.0.1:<port>`); with
    the port sshd picked it prints `port not forwarded` and still **exits 0**, and the
    forward stays.
  - When the master goes the forward goes, but a tmux session on the machine stays. A
    new master can ask for the same machine port by number again — yet asking for a
    number another program already holds on 127.0.0.1 still exits 0 (sshd got ::1
    only), and a client to that port reaches the other program. Asking for port `0`
    every time avoids that.
  - A port already forwarded on the master cannot be asked for twice (exit 255).
  - With `AllowTcpForwarding no` on the server, `-O forward` exits 255 with "remote
    port forwarding failed for listen port 0" and the master stays up for everything
    else.
  - Any other account on the machine can connect to the forwarded port.
  - On Linux the forward's 127.0.0.1 listener shows in `/proc/net/tcp` (state `0A`) with
    the login user's uid, so a program can tell it from a listener another account
    opened on the same port after the forward went (measured 2026-10-25, same lab:
    `playwright-cli` on the machine checked it before connecting, e2e E-SSH-28).
  - A WebSocket from the machine through it reached a server on the Mac (an 8 MiB reply
    in 37 ms), and playwright-core `connectOverCDP` and `@playwright/cli` 0.1.22 run on
    the machine's node 22 drove a headless Chrome on the Mac through it.

  (2026-10-23, OpenSSH_10.3p1 on macOS 27 to OpenSSH_9.2 on Debian bookworm through a
  ProxyJump bastion, the master opened with Koloft's own ssh options, in the e2e Docker
  ssh lab.)
- **A local forward can be added to a live ControlMaster too, with no new login.**
  `ssh -O forward -L 127.0.0.1:<mac port>:localhost:<machine port> host` exits 0 at
  once (4–14 ms over two runs) and prints nothing; sshd's log shows no new `Accepted` line, and
  normal commands keep riding the master. A page served on the machine's 127.0.0.1 then
  answers on the Mac at `127.0.0.1:<mac port>` and at `localhost:<mac port>` (30 fetches
  at once all came back), and `localhost` on the machine side also reaches a server bound
  to `::1` only. Facts around it:
  - **`-L` refuses port `0`**: `Bad local forwarding specification`, exit 255 — unlike
    `-R`, ssh will not pick the Mac port, so the caller picks a free one itself.
  - The same spec asked twice exits 0 (whether a second listener appeared was not
    checked). The same Mac port aimed at
    another machine port, or a Mac port another program already listens on, exits 255
    with `Port forwarding failed`; the master stays up.
  - `-O cancel -L` with the spec written without its `127.0.0.1:` prints `port not
forwarded` and still **exits 0**, and the forward stays; the spec exactly as asked
    cancels it. A cancel of a forward already gone does the same.
  - When the master goes (`-O exit`), the forward goes with it (connection refused).
  - The forward is accepted even when nothing will answer: a machine port nothing listens
    on, and a login whose sshd has `AllowTcpForwarding no`, both give exit 0 to `-O
    forward`, and then each connection is reset (`ECONNRESET`). The two give the same
    exit code, the same (empty) stderr and the same connection error.
  - With `MaxSessions 2` for that login and two `ssh host 'sleep 30'` started on the
    master 1.5 s earlier, the forward still carried a page (whether those two had opened
    their sessions by then was not checked).

  (2026-10-30, OpenSSH_10.3p1 on macOS 27 to OpenSSH_9.2p1 on Debian bookworm, reached
  directly, the master opened with Koloft's own ssh options; the e2e Docker ssh lab image;
  a scratch script.) Through a ProxyJump bastion the same holds: the forward carries the
  page, a second forward with the same Mac port bound as `[::1]:<mac port>:…` carries it on
  the Mac's `::1` too, a forward on another Mac port runs beside them, and `-O cancel -L` with the
  exact spec closes the Mac port (refused on a fresh connection), while a connection
  already open through it keeps answering. (2026-10-31, same versions, e2e E-SSH-40.)
- **How long "does the machine answer" (`ssh host true`) takes.** With the master up and
  the machine up: 7 ms (median of 10, max 8 ms). With no master yet: about 205 ms (it
  opens one). Machine stopped, master up or not: about 130 ms, exit 255 (`Connection
  closed by UNKNOWN port 65535`), because the bastion closes the hop at once. Machine
  frozen so it answers nothing (`docker pause`), master up: ssh never returns on its own
  — still hung at 60 s, when the probe killed it (§33's no-connect-phase rule) — so
  Koloft's own 10 s timeout in `runSshBytes` is what ends it. (2026-10-29, OpenSSH_10.3p1
  on macOS 27 to OpenSSH_9.2p1 on Debian bookworm through a ProxyJump bastion, Koloft's
  `sshOptions` with BatchMode, the e2e Docker ssh lab image, a scratch node script timing
  `spawnSync`.)
- **Ending every sshd process of one login on the machine drops the Mac's connections
  there, and what was started over them fares three ways.** After
  `pkill -u <user> -f '^sshd(-session)?: <user>'` on the machine:
  - a program run in the foreground of an `ssh` (Codex's `app-server proxy`) is gone;
  - a program started over ssh with `setsid nohup … &` keeps running under the same pid
    (Codex's `app-server --listen`);
  - the tmux server and its pane keep running under the same pane pid, and a later
    `tmux attach` over a new connection lands in that pane, also after the session was
    renamed.

  (2026-11-24, OpenSSH_10.5p1 on macOS 27 to OpenSSH_9.2p1 on Debian bookworm through a
  ProxyJump bastion, tmux 3.3a, the e2e Docker ssh lab image; e2e E-SSH-E2, E-SSH-E5,
  E-SSH-E8.)
- **Typed text sent into an `ssh -tt … tmux attach` whose line has gone silent is lost
  once ssh gives up, or arrives late; text typed after ssh gave up waits in the Mac's
  pty and reaches the next `ssh -tt`, with each Enter turned into a newline** —
  measured with a stand-in for a remote tab's line, not the tab itself. The stand-in: a
  pty on the Mac running `while :; do ssh -tt <Koloft's sshOptions> host 'tmux attach
  -d -t s'; [ $? = 255 ] || exit; sleep 2; done`. Koloft's own line (`launchLine`) runs
  the tab script, which attaches with `tmux -L koloft -u attach -d`, and prints escape
  codes, `clear` and a notice before its `sleep 2`. The machine's pane ran `stty raw
  -echo; cat -v > file`, so the file holds every byte the pane got. Printable markers,
  some ending in `\r`, were typed at each moment:

  | typed when | line cut by dropping packets (3 runs) | machine frozen (2 runs) |
  |---|---|---|
  | 3 s and 8 s after the cut, ssh still up | 5 of 6 never arrived; 1 (a 3 s one) arrived once, late, after the line came back with ssh already gone | none of 4 arrived |
  | after ssh exited 255, during the `sleep 2` and the failed retries | arrived once each | arrived once each |
  | while the next `ssh -tt` was connecting | arrived once | arrived once |

  - In a fourth packet-drop run the line came back 20 s after the cut: the marker typed
    3 s after the cut arrived once, and ssh never exited.
  - ssh gave up 57–58 s after the cut. It sends a keepalive after each 15 s with nothing
    received and quits at the fourth unanswered one, so about `ServerAliveInterval ×
    (ServerAliveCountMax + 1)` = 60 s after the last byte it received, which came a
    couple of seconds before the cut.
  - A `\r` typed after ssh exited reached the pane as `\n`, every run: between two
    `ssh -tt` the pty is back in cooked mode, whose `ICRNL` rewrites it as it is typed.
    Control keys (Ctrl-C, Ctrl-D, Backspace), which cooked mode also acts on, were not
    probed.
  - No key arrived twice in any run.

  "Dropping packets" is `docker network disconnect` of the machine from the network its
  bastion reaches it on, then `connect` again (same IP); "frozen" is `docker pause` then
  `unpause`. A bastion that froze, and a line cut on the Mac's own side, were not probed.
  (2026-12-13, OpenSSH_10.5p1 on macOS 27.2 to OpenSSH_9.2p1 on Debian bookworm through a
  ProxyJump bastion, tmux 3.3a, the e2e Docker ssh lab image, a scratch Python pty
  harness, not Koloft's own tab script.)

## §34 rsync

- **macOS ships openrsync, not GNU rsync** (2026-09-24, macOS 27.0: `rsync --version`
  printed `openrsync: protocol version 29`). Its protocol has 1-second time resolution,
  so a same-size rewrite within one second is skipped unless `-I` is passed.
- **`--inplace` writes through the existing file**, so an unchanged round leaves the
  inode and times alone. Without it every round re-creates changed files (new inode each
  pull), and even with it an unchanged file may be touched again, so a watcher can see
  it again.
- **Mirrored files keep the source machine's mtime**, not the time they arrived.
- **`--append` breaks a rewritten file, so it cannot go on the transcripts pull**, which
  also carries the `.title` files: a title rewritten shorter ("Hello world title" →
  "Hi") was never pulled, and one rewritten longer ("Hi" → "Jo, a longer title") arrived
  as "Hi, a longer title" — the old head kept, only the new tail sent. On a 20 MB
  append-only file it did skip the full re-read (`Matched data` 0 instead of ~27 MB a
  pull). rsync's flags hold for a whole run, so `--append` for the transcripts alone, or
  `-I` for the hook folder alone, each need a run of their own. (2026-10-17: this Mac's
  openrsync, protocol 29, pulling from rsync 3.2.7 in the e2e sshd image through
  `docker exec -i`, not ssh.)
- **Filter rules anchored with a leading `/`, and `**`, work the same on both ends.**
  `--include=/<slug>*/`, `/<slug>*/*.jsonl`, `/<slug>*/*.title`, `/<slug>*/*/`,
  `/<slug>*/*/**` then `--exclude=*` pulled exactly the workspace's transcripts, their
  title files and everything under each session's own folder, and nothing of another
  project. Measured 2026-09-24 with this Mac's openrsync (2.6.9 compatible) pulling
  from GNU rsync 3.2.7 on Ubuntu 24.04, and openrsync on both ends locally, over a
  scratch tree.
- **The remote end is started through the user's login shell**, so a shell that prints
  anything as it starts (a greeting in `~/.bashrc`) breaks the protocol: openrsync
  stopped with `error: unexpected tag 103` (2026-09-29, a fake remote shell that echoes
  a line and then runs the command, locally; the same against a Debian 12 container
  whose `.bashrc` echoes, through a real sshd).
- **openrsync splits `--rsync-path` into words and drops its quotes**, single and double,
  before ssh joins them back with spaces. So no quoted remote command survives: `sh -c
  'PATH=… exec rsync "$@"' sh` arrived as `sh -c PATH=…:$PATH exec rsync "$@" sh …`, and
  `env "PATH=…:$PATH" rsync` lost its quotes too. Unquoted, fish expands a list `$PATH`
  inside `PATH=…:$PATH` into one word per entry, and `env` keeps only the last
  (`/opt/homebrew/bin:/usr/local/bin:/bin`); tcsh has no `VAR=value cmd` form at all. A
  bare `rsync` is found on every login shell's non-login PATH: `/usr/bin/rsync` on
  macOS, and on Debian 12 under bash, tcsh and fish. (2026-09-30: this Mac's openrsync
  through a stand-in ssh that logs its argv; Debian 12 `node:22-bookworm-slim`
  containers.)
- **Each rsync over a ControlMaster costs several round trips, so pulls run at once end
  far sooner than the same pulls one after another**, and nothing broke with them
  together. A sync round (the real heartbeat, then the transcript, hook and agy-brain
  pulls, each with one file appended so all three were due; 15 rounds a way, medians),
  one after another against all at once: 66 → 35 ms with no added delay, 978 → 389 ms
  with 30 ms added round trip, 2877 → 1111 ms with 100 ms. Against the transcripts and
  then the hooks in turn, with the brain beside them: 67 → 49, 999 → 693, 2841 →
  1959 ms. With all seven pulls a round can carry (adding Codex `sessions` and
  `archived_sessions`, Muse `sessions`, agy `conversations`; 10 rounds, 30 ms): 2327 →
  411 ms all at once, 2216 → 1008 ms with the transcripts then the hooks in turn and
  the extras two at a time beside them. Every pull exited 0 and the mirrored transcript
  matched the machine's size. Each pull at once is one more session on the master (§33): on a
  publickey login with `MaxSessions 2` (the hook bell plus three pulls is four
  sessions) nothing failed, the pulls past the limit made their own logins, and the
  round took longer together than one after another (77 → 136 ms with no added delay).
  (2026-11-13: this Mac's openrsync and
  OpenSSH_10.3p1 to rsync 3.2.7 in the e2e sshd image, reached directly on a published
  port with Koloft's own ssh options, delay added with `tc netem` in the container; a
  scratch node script.)
- **A pull that could not copy one file still copies the others, and exits 23 or 24.**
  With the hook pull's flags (`-a -I --inplace --delete`), a source folder holding one
  file the user cannot read: openrsync (protocol 29) and GNU rsync 3.5.2 both exited 23
  and copied the readable file. A file deleted while the pull ran (a second file held
  back by `--bwlimit=100`): openrsync exited 23, GNU rsync 24 ("some files vanished"),
  and both copied the other file. (2026-12-20: macOS 27.2.1, `/usr/bin/rsync` and GNU
  rsync 3.5.2, local folders, a scratch script.)
- **A pull killed part way keeps what it copied, and a folder sorts after its siblings
  whose name goes on.** openrsync copied `…-repo--claude-worktrees-x/` before `…-repo/`,
  so a pull killed at Koloft's 12 s brought the worktrees' transcripts and not the main
  checkout's. Pulled again after each kill, with `--bwlimit=2500` (KB/s) on the machine: a
  folder of 30 files of 4 MB grew 29, 59, 88, 117 MB in four rounds and its last file was
  still missing after them; one file of 81 MB grew 29, 58, 81 MB and was whole in the third.
  At that speed 3.3 GB of old transcripts takes over 110 rounds. (2026-12-25: macOS 27.2,
  `/usr/bin/rsync` with `--inplace -m --delete`, from rsync 3.2.7 in the e2e sshd image
  through `docker exec -i`.)
- **`--delete` with includes for one session's files keeps the rest of the copy, with a
  warning.** `--include=/-p*/`, then `b.jsonl`, `b/` and `b/**` under it, then
  `--exclude=*`: the pull brought those files and kept another session's transcript that
  differed from the machine's, one the machine no longer had, and another project's
  folder, and exited 0. For a copied folder that matches `/-p*/` and holds none of the
  named files it printed `rsync(<pid>): warning: …/-p--wt: not empty, cannot delete`.
  Without `--delete` the same pull printed nothing. (2026-12-25, the same setup.)
- **A password machine with the default `MaxSessions` 10 reaches its limit at six to
  seven tabs, and three pulls at once reach it sooner.** A built Koloft: one Codex
  tab, then Claude Code tabs added one by one, the transcripts and both Codex rollout
  folders kept due by a loop appending to them, every `BatchMode` ssh logged by a
  stand-in `ssh`, the machine's dot read every 250 ms in the second run of each. The
  machine held one session per tab and one for the hook bell (one more at times with
  one pull at a time, not explained). Each refusal moved the background commands to
  the `%C-spill` master, where every one failed with `Permission denied (password)`
  until a failure cleared the move, so the dot read "not connected … sign in there"
  in between.

  | Pulls | Tabs that ran clean | Sixth tab | Seventh tab | Eighth tab |
  |---|---|---|---|---|
  | one at a time (`main`), 2 runs | 1–5 | run 2: dot "not connected" for 2.5 s while it opened, then clean | run 1: a few refusals while it opened, then connected; run 2: 12 of 20 commands failed in 20 s, dot "not connected" at the end | did not open |
  | three at once (no fallback), 1 run | 1–6 | clean | 19 of 54 commands failed in 20 s, dot "not connected" | did not open |
  | three at once until a pull is refused, then one at a time, 2 runs | 1–5 | run 1: one pull and one command failed; run 2: dot "not connected" twice in 7.5 s; then one at a time | run 1: connected, 35 pulls with none failed; run 2: did not open | did not open (run 1) |

  (2026-11-15: this Mac's openrsync and OpenSSH_10.3p1 to the e2e sshd image through
  its jump host, Koloft built from #1868 and with `main`'s `sync.ts`; a scratch
  Playwright spec.)

- **A first copy of a long history delays whatever waits for it, far more than the copy's
  12 s limit, and one that nothing waits for costs little.** 4,000 made-up Codex rollouts,
  2.60 GB, with a line written on the machine every second and timed until Koloft had it:

  | Line | Rounds wait for the copy: whole copy, line late (median, most) | Copy beside the rounds | No history |
  |---|---|---|---|
  | no limit | 22 s, 10.1 s, 20.6 s | 16 s, 0.3 s, 0.5 s | 0.3 s, 0.4 s |
  | 100 Mbit/s, 30 ms | 234 s, 17.4 s, 24.7 s | 228 s, 2.0 s, 3.4 s | 0.8 s, 1.1 s |

  The copy took 2.4 GB on the Mac. Once whole, the same pull took 0.5 s after a new start.
  (2026-12-27: the real `RemoteSync` and `rsyncPull` in a scratch script, one run a cell,
  this Mac's openrsync to the e2e sshd image on a published port, the limit set with
  `tc netem` in the container.)

## §35 tmux

- **`tmux -f <conf>` counts only for the server that command starts**; a machine with a
  tmux session already running keeps the old config until its last session ends.
- **`new-session -A -s <name> <cmd>` attaches to an existing session and never runs
  `<cmd>`**; `attach -t <name>` for a session that is gone exits 1.
- **`kill-session -t <name>` for a session that is gone exits 1**, never 255, so ssh's
  255 alone says the kill did not reach the machine: `can't find session: <name>` with
  a server running, `error connecting to …` with none (2026-10-10, tmux 3.3a in the
  e2e sshd Docker image, run directly).
- **A session's id (`#{session_id}`, `$N`) stays the same through `rename-session`, and
  `kill-session -t '$N'` ends that session alone**; an id with no session exits 1
  (`can't find session`). A pane can read its own session's id with `display-message
  -p`, no client attached. Ids are per server and start again at `$0` once the server
  restarts, so an id kept from before a restart can name another session: pair it with
  `#{session_created}` and match both in `list-sessions -F`. `display-message -t '$N'`
  for an id with no session prints an empty line and exits 0 from 3.2a on (1 in 2.6), so
  it cannot tell whether the id is alive. (2026-11-14, tmux 2.6, 3.2a, 3.3a, 3.4, 3.5a and
  3.8 in Docker, two detached sessions on one `-L` socket, 1 run each.)
- **`rename-session` to a name another session has exits 1 (`duplicate session: <name>`)
  and leaves both names as they were; a rename to the session's own name exits 0.**
  (2026-11-16, tmux 2.6, 3.2a and 3.8 in Docker, two detached sessions on one `-L`
  socket, 1 run each.)
- **With no `default-shell`, tmux runs the new-session command through `$SHELL`**, the
  login shell — for a fish user, sh syntax is a syntax error.
- **With `mouse off`, tmux 3.6b passes the pane's mouse-mode requests (1000/1002/1006)
  to the outer terminal untouched** (measured locally in a python pty).
- **tmux sets `TMUX` and `TMUX_PANE`** for a command inside a session.
- **`-t <name>` falls back to the start of a session name** when no session has that exact
  name and only one starts with it (tmux manual, target-session), so a kill aimed at a
  session that was renamed can hit another whose name it begins.
- **`allow-passthrough on` lets a pane's `ESC P tmux; … ESC \` reach the terminal outside
  tmux, and nothing else**: a bare OSC the pane prints stays inside. In tmux 3.3a `all` is
  not a valid value (`bad value: all`, the option stays off), and that error in a `-f`
  config file leaves the new pane in view-mode, eating every key (October 2026, tmux 3.3a
  in Docker, probed for remote Muse tabs).
- **A passthrough a pane prints while no client is attached is never sent later.** A
  client that attaches gets the pane's screen redrawn, not the `ESC P tmux; … ESC \` it
  missed; one printed while a client is attached reaches it. So a remote tab that
  attaches again after Koloft restarts sees no old 7501 frame, only the ones printed
  from then on (2026-11-18, tmux 3.3a in the `koloft-e2e-sshd` Docker image,
  `allow-passthrough on` from a `-f` config, a wrapped `ESC ] 7501 ; state=working`
  printed in a detached session, then `attach` in a python pty with
  `TERM=xterm-256color`: the pane's text arrived, the frame did not; a frame printed in
  a new window after attaching arrived).
- **Before 3.3 tmux has no `allow-passthrough` and always passes a pane's `ESC P tmux; …
  ESC \` on.** tmux 3.2a (Ubuntu 22.04) and 2.6 (Ubuntu 18.04) do not know the option
  (`invalid option` / `unknown option: allow-passthrough`), so Koloft's `set -gq
  allow-passthrough on` is dropped without a word and no pane is left in a mode; a remote
  Muse tab's wrapped 7501 frames (idle, working, done) still came out to the outer
  terminal unwrapped, none left as `ESC P tmux;`. On both, the rest of Koloft's tmux.conf
  loaded with no error screen, `rename-session -t $TMUX_PANE`, `attach -d` to the renamed
  session and `set-titles` with `#{pane_title}` worked as on 3.3a (2026-11-09, Docker,
  Koloft's own tab script, tmux.conf and Muse wrapper, muse 1.4.11 on `--provider echo`,
  the client run in a python pty with `TERM=xterm-256color`).
- **A pane's window title (`ESC ] 0 ; … BEL`) reaches the terminal outside tmux only with
  `set-titles on` and `set-titles-string '#{pane_title}'`**, and an empty one then arrives
  as `ESC ] 0 ; BEL`. Off (the default) nothing arrives; `set-titles on` alone sends the
  default string, which is never empty. No `terminal-features` line is needed for
  `xterm*`: tmux 3.3a's default list already gives it `title`. Both options set with
  `tmux set -g` on a server already running count for a session started after them
  (2026-10-29, tmux 3.3a in the `koloft-e2e-sshd` Docker image, a client attached in a
  python pty with `TERM=xterm-256color`).
- **tmux sends a pane's new title when it next redraws the client, after the text that
  came in the same read.** A program that writes `ESC ] 0 ; BEL` and a line in one write
  reaches the client as the line, then the title; Claude Code writes them about 10 ms
  apart, and the title came first in all six runs (2026-10-29, tmux 3.3a in the
  `koloft-e2e-sshd` image: the real CC 2.1.312, and the e2e fake-claude writing both at
  once).
- **A tmux client whose login has no UTF-8 locale gets `_` for a character outside ASCII**,
  so Claude Code's `Removing worktree…` reaches a Koloft remote tab as `Removing
  worktree_`. Koloft sets no locale on the machine; the e2e SSH lab's ssh login has none
  (2026-10-29, E-SSH-33 with the image's fake-claude, tmux 3.3a: the tab's screen read
  `Removing worktree_`).
- **tmux 2.6 does not know `terminal-features` or `exit-empty`**: each line of a `-f`
  config naming them is an `invalid option` error, shown over the first window. `set -q`
  drops the error and tmux runs on (2026-10-03, Ubuntu 18.04's tmux 2.6).
- **tmux's default server socket is `tmux-<uid>/default` under `$TMUX_TMPDIR` or
  `/tmp`, not under `$HOME`** (tmux(1)), so a fake `$HOME` does not isolate it: a real
  tmux run by any test talks to the one server this user already has, shared by every
  run and holding other homes' sessions.
- **A line printed before `tmux new-session` is out of sight for as long as the session is
  attached; one printed inside the pane, before the program starts, stays on screen.**
  tmux switches the outer terminal to its alternate screen (`?1049h`, then `2J`), so the
  earlier line sits in the normal buffer behind it. With `echo <line>; exec tmux
  new-session "muse …"` the line was in neither the screen nor its scrollback once Muse
  drew; with the `echo` inside the session command it was row 0, above Muse's (and agy's)
  own screen (2026-10-25, tmux 3.3a in the `koloft-muse-probe` Docker image and in the agy
  probe image, a python pty answering the terminal's queries, its output replayed into
  `@xterm/headless`). So a remote tab's account line goes in the pane's run lines.
  Narrowing the pane can still push it up into tmux's history: with a line longer than
  the new width below it, 107 to 69 columns left `history_size` at 1 and the account line
  off the screen (2026-12-06,
  tmux 3.3a in the e2e sshd image, `printf` of the line and a 90-character line, then
  `resize-window`).
- **`list-clients` goes on naming a client whose ssh line went silent for about 16 minutes.**
  A Mac that crashes or loses its network sends no goodbye, and a stock sshd asks nothing
  itself (`sshd -T`: `clientaliveinterval 0`, `tcpkeepalive yes`), so only the machine's own
  TCP gives up (`tcp_retries2` 15). The client was gone after 950 s with a pane that printed
  every second, 955 s with one that printed nothing under tmux's status line, and 963 s with
  one that printed nothing and `status off`, as in Koloft's tmux.conf. (2026-12-30, tmux 3.3a
  and OpenSSH_9.2p1 in the `koloft-e2e-sshd` Docker image, an ssh with Koloft's
  `ServerAliveInterval=15`, its packets dropped both ways with iptables, one run each.)
- **The tmux client exits 0 however the program in the pane ends** — exit 1, SIGKILL, or
  the session killed from outside — and prints `[exited]`. To pass the program's code on,
  the pane's shell runs it in a subshell, writes `$?` to a file, and the script that ran
  the client exits with it; `tmux capture-pane -p` run from that shell after the program
  ended still holds the program's last screen (2026-10-28, tmux 3.3a in the
  `koloft-e2e-sshd` Docker image: codes 3, 137 and 0 came through, the screen was captured).
- **`list-panes -s -t '=<name>:' -F '#{pane_start_command}'` gives the command every pane
  of the session was started with, one per line, the same after `rename-session`, so a
  client that attaches later can read which tab script started the session.**
  `display-message -p` with the same target gives only the active pane's: with a pane
  split off and a second window opened, it gave that window's `sleep 31`, while
  `list-panes -s` listed all three, the tab script's first. The quoting differs by
  version: 2.6 prints the command bare (`sh "$HOME/.koloft/tabs/OLD.sh" run`), 3.2a and
  3.3a wrap it in `"` with `\"` and `\$`, 3.4 with `\"` and `\\$`; the
  `/.koloft/tabs/<id>.sh` part is the same in all. `=<name>:` matches the whole name only:
  `=k-:` found no session `k-b`, while a bare `k-` did. A session that is gone, or a `=`
  prefix only, prints `can't find session` to stderr and exits 1 on every version, and so
  does no server running (2026-11-25, Docker: Ubuntu 18.04's 2.6, 22.04's 3.2a, 24.04's
  3.4 and the `koloft-e2e-sshd` image's 3.3a, a detached session on a `-L` socket started
  as `sh "$HOME/.koloft/tabs/OLD.sh" run`, then renamed, split and given a second window,
  1 run each).
- **On a machine whose `/bin/sh` is dash, a Ctrl-C reaching the pane kills the waiting
  shell** once its child exits, even when the child handled the signal, so nothing after the
  child runs. `trap : INT QUIT` in that shell keeps it alive and still hands the child the
  default action after `exec` (2026-10-28, dash in the same image, `setsid -w` per case:
  untrapped, the shell died with 130; trapped, it saw the child's 5; a child that did not
  handle INT died with 130 as before).
- **The tmux client passes each key on at once; the pane's own terminal decides the rest.**
  A program in the pane that put its terminal in raw mode got a single `y` with no Enter,
  and Enter as `\r`. One that left it as it was read whole lines: `abc`, Ctrl-U, `xy`,
  Backspace, `z`, Enter reached it as one line `xz\n`, edited by the pane's terminal
  (2026-11-01, tmux 3.3a in the `koloft-e2e-sshd` Docker image, the client run in a python
  pty with `TERM=xterm-256color`, each pane a python script logging the bytes it read).
- **What reaches the outer terminal when a pane program sets the clipboard (OSC 52).**
  Under Koloft's `tmux.conf` (`allow-passthrough on`, `set-clipboard` left at its default)
  and an outer `TERM=xterm-256color`: a bare `ESC]52;c;<base64>BEL` from the pane is
  dropped; the same wrapped for passthrough (`ESC Ptmux; ESC ESC]52;c;… BEL ESC \`) comes
  out unchanged; `tmux load-buffer -w -` comes out as `ESC]52;;<base64>BEL` — an empty
  first field, not `c`. With `set -g set-clipboard on` added, the bare one comes out too,
  as `ESC]52;;<base64>BEL`, and the other two come out once each as before (2026-11-05,
  tmux 3.3a in the `koloft-e2e-sshd` Docker image, the client run under `script` with
  each kind printed in turn, the outer bytes decoded).
- **An agent's own code passed through ssh can be 255, the code ssh uses for a broken
  link**, so the tab script passes 255 on as 254 (`AGENT_EXIT_255_PASSED_AS`).
- **A tmux client whose login names no UTF-8 locale draws `_` for every character
  outside ASCII**, whatever the program in the pane printed: `中文 ⏺ …` came out as
  `____ _ _`, and `─` as the line-drawing set (`ESC(0q ESC(B`). The client decides by the
  first of `LC_ALL`, `LC_CTYPE`, `LANG` that is set: `tmux -u`, or `LANG=C.UTF-8` on the
  client alone, drew them right; so did a `LANG=en_US.UTF-8` the login was handed though
  the machine had no such locale (`locale -a`: `C`, `C.utf8`, `POSIX`), with or without
  `-u`. With no `LANG` at login the pane's program gets none either. `capture-pane -p`
  run from inside such a pane, with no `LANG` and no `-u`, wrote the characters as they
  are.
  - **Whether the login gets a `LANG` is up to the Mac's ssh config and the server.**
    macOS's own `/etc/ssh/ssh_config.d/100-macos.conf` has `SendEnv LANG LC_*`, and a
    stock Debian sshd has `AcceptEnv LANG LC_*`: an ssh run with the system config and
    `LANG=en_US.UTF-8` (what Koloft gives a tab's terminal when the Mac set none) handed
    the login `LANG=en_US.UTF-8`, also when it rode a ControlMaster that was started with
    no `LANG` at all — the client's own variables count. An ssh run with `-F <file>`
    skips the system config, so its `SendEnv` is gone and the login has no `LANG` (the
    e2e lab's ssh is run that way); so does a server without `AcceptEnv`. The
    container's own `ENV LANG=C.UTF-8` (seen by `docker exec`) does not reach an ssh
    login.

  (2026-10-29, tmux 3.3a in the `koloft-e2e-sshd` Docker image (Debian bookworm),
  reached from macOS 27's `/usr/bin/ssh` with `-tt`; a probe script started a session
  printing those characters and attached to it, its bytes read back on the Mac.)
- **Synchronized output (DEC 2026) through tmux.** Measured 2026-11-07 in Docker with
  Koloft's tmux.conf: tmux 3.3a (Debian 12), 3.4 (Ubuntu 24.04), 3.5a (Debian 13) and
  3.8 (built from its release tarball), a python pty as the outer terminal answering
  DECRQM 2026 as xterm.js does; read in each version's source the same day.
  - **Before 3.7 tmux neither answers a pane's DECRQM `ESC[?2026$p` nor keeps a pane's
    `?2026h` … `?2026l`**: a program writing 394 such frames got 0 `?2026h` out to the
    outer terminal on 3.3a, 3.4 and 3.5a. 3.7 and later answer it (`;1$y`/`;2$y`), hold
    the pane until `?2026l`, and wrap the redraw in the outer terminal's own 2026 after
    asking that terminal — no `terminal-features` line needed (3.8: 124 windows for the
    394 frames, fullscreen claude 0 bytes drawn outside one).
  - **`terminal-features … :sync` does not make tmux frame a pane that sends no 2026.**
    tmux 3.5a opens a window only when the first thing a read writes out moves the
    cursor (a scroll, insert or delete line, an erase of the screen); a row rewrite starts
    with text, so 3.5a wrapped 12 of claude's 83 redraws. 3.3a's `Sync` is the older
    `DCS = 1 s` form, which xterm.js does not take.
  - **A passthrough `ESC P tmux; … ESC \` goes out as soon as tmux reads it; text waits
    until the end of that read.** A `?2026l` passthrough in the same read as the frame's
    rows reaches the outer terminal before the rows. Sent once tmux has answered a DSR
    (`ESC[5n` → `ESC[0n`) written right after the frame, it comes after them: 0 of
    105–115 redraws drew outside the window on 3.3a, 3.4 and 3.5a.
  - **tmux answers XTVERSION itself from 3.3a** (`ESC P > | tmux 3.3a ESC \`).
- **OSC 8 links from a pane reach the outer terminal from tmux 3.4 on, and only with the
  `hyperlinks` terminal feature.** Under Koloft's tmux.conf a pane that wrote 160
  `ESC ] 8 ; ; <url>` links (BEL- and ST-ended alike) got all 160 out on 3.4, 3.5a and
  3.8, 5 of 5 runs each, and on 3.4 each around its own words (counted there only, 3 of 3
  runs); tmux adds its own `id=` to each one
  (`ESC ] 8 ; id=tmux1 ; <url>`). Without the conf's `terminal-features
  ',xterm*:RGB:hyperlinks'` line, 3.4 got 0 out (3 of 3), and `#{client_termfeatures}`
  lacked `hyperlinks`.
  - **tmux 3.3a drops them all**: 0 of 160, from a printing script as from muse 1.4.11
    (5 of 5 runs each). 3.3a keeps the `hyperlinks` line in `terminal-features` but
    does not know the feature: `#{client_termfeatures}` has no `hyperlinks`.
  - **Wrapped for passthrough (`ESC P tmux; ESC ESC ] 8 ; ; <url> BEL ESC \`), 3.3a lets
    each link's start and end through but not around its words**: 160 starts and 160
    ends arrived, 0 of them around their text, because a passthrough goes out as soon as
    tmux reads it and the text only at the end of that read (see the DEC 2026 bullet
    above).

  (2026-11-08 for muse on 3.3a; 2026-11-09 for the rest: Docker, Debian 12's 3.3a,
  Ubuntu 24.04's 3.4, Debian 13's 3.5a, 3.8 built from its release tarball; the client
  started with `TERM=xterm-256color` from a python pty answering like xterm.js; the
  same script printed the links outside tmux and all 160 arrived on each.)
- **tmux 3.3a passes on only the pane's own bracketed-paste switch.** Started in a pty
  as `new-session` whose pane wrote `?2004h` 2 s in, it wrote only `?2004l` (twice) and
  `?1049h` at attach, and passed the pane's `?2004h` on at 2.02 s (2026-11-08, Debian's
  tmux 3.3a in the e2e lab image in Docker, `-f /dev/null`, 1 run).
- **Under Koloft's tmux.conf, with agy or muse in the pane, tmux 3.3a asks the outer
  terminal only `ESC[>c` (DA2) and `ESC[>q` (XTVERSION), once at attach; the bare
  questions agy and muse ask in the pane never come out** (neither wraps one for
  passthrough). With Claude Code in the pane it was not run; CC§12 has tmux answering
  claude's own questions and claude wrapping only a mod's image for passthrough, so the
  same is inferred, not checked. Started as Koloft starts a remote
  tab (`tmux -L koloft -u -f <Koloft's conf> new-session -A -D -s <name> <agent>`) from a
  python pty answering as Koloft's terminal does (DA2 `ESC[>0;276;0c`, and no XTVERSION
  reply, since Koloft masks xterm's, CC§12), with agy 1.5.7 and muse 1.4.15 run directly
  in the pane (without Koloft's launcher script and status relay), each through start, trust question, a turn with a tool run, a resize,
  `/clear` and exit (AGY§33 lists what agy asked inside): those two were the
  only questions the outer terminal got, both in Koloft's off-screen pass-through list
  (2026-11-12, the `agy-a-img` and `koloft-muse-probe-1411` Docker images, Debian's tmux
  3.3a, 1 run each).
- **tmux 3.3a takes the terminal's late answer to its attach question for about 5 s; a
  later one goes to the pane as keys.** `tmux new-session` whose pane ran `stty raw -echo;
  cat -v > file`, in a python pty that answered `ESC[>c` with `ESC[>0;276;0c` after a
  delay: at 1, 3, 4 and 4.7 s the pane got nothing, at 5.5 and 7 s it got the whole answer.
  So output that holds the question may not be kept from the terminal for longer.
  (2026-12-27, Debian's tmux 3.3a in the e2e Docker ssh lab image, `-f /dev/null`,
  `TERM=xterm-256color`, 1 run each.)
- **`tmux -L <socket> ls -F '#S'` tells "no session runs" from other failures only by
  its words; every failure exits 1.** With sessions it prints one name a line and exits
  0. With no socket folder yet (as after a reboot) it prints `error connecting to
  /tmp/tmux-<uid>/<socket> (No such file or directory)`; after the server ended, by
  `kill-server` or by `kill -9`, its socket file stays and it prints `no server running
  on /tmp/tmux-<uid>/<socket>`. Both exit 1, as `has-session` does for a name that is
  not there (§78), so an exit code alone cannot say a session is gone. A client of
  another tmux version (`protocol version mismatch`) is inferred, not checked, to fail
  with other words. (2026-12-07, Debian's tmux 3.3a in the e2e lab image in Docker,
  `docker exec`, 1 run each.)

## §36 ccstatusline

- **Git-review cache**: pull request state lives in
  `~/.cache/ccstatusline/git-review/*.json`, stale when `now - mtime > 30 000 ms`; a
  `*.json.lock` younger than 30 s stops a refresh (`CACHE_TTL = 30000`,
  `REFRESH_LOCK_STALE_MS = 30000` in the 2.2.30 bundle, read 2026-09-24; the same
  in 2.2.32's `dist/ccstatusline-*.js`, read 2026-11-03). Each statusline render
  starts ccstatusline's own background `gh` fetch.
- **Its code is split across several files in `dist/`** from 2.2.32 on (2.2.30
  shipped `dist/ccstatusline.js` alone). The entry `dist/ccstatusline.js` imports
  `./ccstatusline-<hash>.js` chunks by relative path, so the entry copied alone stops
  with `ERR_MODULE_NOT_FOUND` before it prints anything (run with node 24,
  2026-11-03); a copy of the bundle takes every file in `dist/`, about 3 MB in all.
- **Parsing the 3 MB bundle is most of each render's cost** (2.2.30's
  `dist/ccstatusline.js` is 3 018 224 bytes); `NODE_COMPILE_CACHE` removes it.
- **Its stdout is a pipe**, so it sizes flex layouts only from `CCSTATUSLINE_WIDTH`.
- **It never exits while its stdin stays open** (upstream #485), and Claude Code
  sometimes keeps it open.
- **It can run inside a process that already read its input.** 2.2.33's entry reads
  its input only by iterating `process.stdin` (`for await`, unless `isTTY`) and takes
  `--config` from `process.argv`. A script that sets `process.stdin` to a `Readable`
  holding the JSON and `process.argv` to `[node, entry, '--config', file]`, then
  `import()`s the entry, prints byte for byte what a second process given the same
  JSON prints (2026-11-09, Electron 43.8.6 as node on macOS arm64, 10 renders each,
  median: 213 ms when the script starts a second process, 186 ms in one process,
  156 ms in one process with `NODE_COMPILE_CACHE`). The same script as a `.cjs` in a
  `{"type":"module"}` folder also renders on node 22.12.0 (Docker
  `node:22.12.0-bookworm-slim`), and that node creates the `NODE_COMPILE_CACHE`
  folder itself.
- **Loading the bundle crashes with `ENOENT` (`uv_cwd`) if the process's cwd was
  removed** (2.2.34, read and run 2026-11-21 on macOS arm64): `stack-utils`, eagerly
  imported by `ink`'s `ErrorOverview.js`, calls `process.cwd()` at module load time.
  When a session deletes its own working directory (such as removing its git worktree),
  `[ -d . ]` and `cd .` still succeed on macOS while `pwd -P` fails (`getcwd` returns
  `ENOENT`). Falling back with `[ -d "$(pwd -P 2>/dev/null)" ] || cd / 2>/dev/null`
  before starting the runtime (and `process.chdir('/')` on a failed `process.cwd()` in
  `AGY_STATUSLINE_JS`) lets ccstatusline render cleanly with exit 0 even when
  `input.cwd` no longer exists.
- **`thinking-effort` reads `effort.level` from status JSON** (2.2.34, read and run
  2026-11-21): if `effort` is absent, lacks a `level` key, or holds a string rejected
  by `normalizeThinkingEffort` (`/^(?=.*[a-z0-9])[a-z0-9-]{2,20}$/i`), ccstatusline
  parses `transcript_path` and then falls back to Claude Code's
  `~/.claude/settings.json` `effortLevel`. Antigravity reports effort at `model.effort`
  (AGY§11) — and on its first startup ticks before the model catalog loads, omits
  `model.effort` while already carrying `(<Effort>)` at the end of `model.display_name`
  (observed 2026-11-21 on agy 1.5.14). Translating a valid `model.effort` (or trailing
  known effort suffix) to `effort: { level: effort || null }` shows Antigravity's
  effort and keeps an effort-less or unrecognized model at `default` instead of
  reading Claude Code's settings.
- **`custom-command` runs its command with `sh -c`, the status JSON on its stdin, and
  draws nothing when the output is empty** (2.2.34, read and run 2026-12-04 on macOS
  arm64): the JSON is `JSON.stringify` of the parsed input with `terminal_width` added,
  so it is compact and keeps the input's key order; the command starts from a second
  `process.execPath -e` process each render (no cache, `customCommandCacheTtlSeconds`
  defaults to 0); a non-zero exit draws `[Exit: <code>]`, a signal `[Signal: …]`, and
  passing its 1000 ms default `[Timeout]`. One such segment added about 60 ms to a render
  (median of 10, Electron 43 as node with `NODE_COMPILE_CACHE` on macOS arm64, a
  version + model + thinking-effort line: 113 ms without, 172 ms with, 2026-12-04).
- **Its own `cache-timer` widget cannot show only Claude Code's `prompt_cache`**
  (2.2.34, read and run 2026-12-04, six status JSONs): with `prompt_cache` warm it draws
  `Cache: 🟢 52m 12s`, past `expires_at` or `warm: false` `Cache: ❄️ COLD`; with the field
  `null`, absent, or `caching_observed: false` it falls back to a 5-minute timer from the
  transcript's last reply (`Cache: 🟢 2m 54s`), and draws `HOT` while a turn runs. A
  `custom-command` with a POSIX `sed`/`expr`/`date` script gives `cache 53m` /
  `cache cold` / nothing for the same inputs, under macOS `/bin/sh` and under dash
  (Docker `ubuntu:24.04`).

## §37 Shell tools on a remote machine (for the remote Workbench)

Measured 2026-09-24 over ssh on a real Ubuntu 24.04 LTS box (GNU coreutils 9.4, git
2.43.0, `/bin/sh` is dash) and on this Mac (macOS 27.0, BSD tools), by running each
command by hand:

- **`stat` has two dialects.** GNU: `stat -c '%.9Y %s'` prints the last-modified time with
  nanoseconds and the size (`1748674639.260000000 16`). BSD (macOS): the same flags
  fail; `stat -f '%Fm %z'` prints the same shape (`1788431650.000000000 213`). Trying
  GNU first and falling back to BSD works on both. With a file name in front
  (`stat -c %n:%.9Y:%s`, `stat -f %N:%Fm:%z`) and `find … -type f -exec … {} +` piped
  into `cksum`, the stamp of a whole folder changed on an append, on a same-size rewrite
  0.25 s apart and on a new file (2026-10-17: dash and GNU stat in the e2e sshd image,
  and this Mac's BSD tools).
- **awk reads that time as the same number JavaScript does.** For a `stat` line
  `S.NNNNNNNNN size`, `awk -v ms=<String(parseFloat(S) * 1000) from Node> '{ $1 * 1000 == ms }'`
  is true, and false for `ms + 0.001` or `ms - 1`, so a save script can check a file's
  fingerprint on the machine against the one the editor holds. (2026-10-17: 1500 files,
  half with times written by the file system in nanoseconds, half set to random
  microsecond times, through macOS 27's awk and through mawk, gawk and busybox awk on
  Debian 12 under Node 22; every one agreed.) `mktemp` and `wc -c` work there and in
  busybox (Alpine 3.13).
- **`readlink -f` resolves a path on both** (GNU coreutils 9.4, and macOS 27).
- **ripgrep (`rg`) was not installed on the Ubuntu box**, and neither was
  `inotifywait`; `git grep` is there with git. So content search needs the `git grep`
  fallback, and there is no file watcher to lean on.
- **A PATH prefix set before `bash -l -i` survives the login files** on that Ubuntu box
  (`/etc/profile` there does not set PATH). **On Debian 12 it is lost**: `/etc/profile`
  sets PATH outright (measured as a non-root user), so `bash -l` and `bash -l -i` start with
  `/usr/local/bin:/usr/bin:/bin:/usr/local/games:/usr/games` and a Workbench shell there
  said `bash: koloft: command not found`. `bash --init-file <file> -i` that sources
  `/etc/profile` and the first of `~/.bash_profile`, `~/.bash_login`, `~/.profile`, then
  puts the prefix back, keeps it; fish 3.6 (`fish -l`) and tcsh (`tcsh -l`) keep the
  prefix with no help (`tcsh -l` takes no `-c`). An exported `KOLOFT_TAB_ID` survives all
  three. (2026-10-24: the e2e sshd image, `node:22-bookworm-slim`, as users whose login
  shells are bash, fish and tcsh.) On a macOS machine, `path_helper` in
  the login files may put a real `claude` in `/usr/local/bin` ahead of that prefix —
  inferred, not checked.
- **dash (`/bin/sh`) and ksh93 (`/bin/ksh`, 93u+m/1.0.4) lose the prefix the same way**:
  `sh -l` and `ksh -l` read `/etc/profile` and `~/.profile`, and the Workbench shell said
  `koloft: not found`. Exporting `ENV` to a file that puts the prefix back is not enough
  with `-l`: both read `$ENV` after the profile, so a `~/.profile` that sets its own `ENV`
  (`ENV=$HOME/.shrc; export ENV`) wins and that file never runs, and a set `ENV` stops
  ksh93 reading `~/.kshrc`, which it reads by default when `ENV` is unset. `sh -i` and
  `ksh -i` (no `-l`) read only `$ENV`, so an `ENV` file that puts back the `ENV` the shell
  came with, sources `/etc/profile` and `~/.profile`, then the `ENV` the profile left (or
  `~/.kshrc` in ksh93), then puts the prefix back, keeps the prefix and the user's rc file.
  mksh R59 does the same, with `~/.mkshrc` as its default rc and `@(#)MIRBSD KSH R59` in
  `KSH_VERSION` (ksh93's holds `93u+m`). An `ENV` written in single quotes in `.profile`
  (`ENV='$HOME/.shrc'`) has to be expanded before it names a file (POSIX; seen in BusyBox
  below; the dash lab user's `.profile` is written that way). A line dash cannot parse in a
  file read with `.` (`function f { echo hi; }` in `.profile`) stops the whole `$ENV` file
  there; read with `command .`, dash goes on after the error, as ksh93, mksh and bash do
  with either. Started that way the
  shell is interactive but not a login shell (`$0` has no `-`). ksh93's `sleep` is a
  builtin, so `sleep 60` there leaves `ksh` as the foreground program; `/bin/sleep 60`
  shows `sleep`. (2026-12-06: the e2e sshd image, `node:22-bookworm-slim` with Debian's
  `ksh` and `mksh` packages, as users whose login shells are `/bin/sh`, `/bin/ksh` and
  `/bin/mksh`.) BusyBox ash (`alpine:3`, where `adduser` gives `/bin/sh`) and macOS 27's
  `/bin/sh` (bash 3.2) also read `$ENV` when started with `-i`, and BusyBox expands
  `$HOME` in it (2026-12-06, `docker run alpine:3`, and this Mac). OpenBSD's pdksh reads
  no rc when `ENV` is unset, and ksh 2020.0.0 (`KSH_VERSION` without `93`) reads
  `~/.kshrc` — inferred, not checked.
- **A shell's foreground program and folder, asked from outside it.** `ps -o tpgid= -p <shell pid>`
  gives the group that owns the shell's terminal, and `ps -o comm= -p <that group>` its name:
  `bash`, `tcsh`, `fish` at the prompt, `sleep` while `sleep 60` runs. On Linux that name is
  cut to 15 characters (`a-very-long-pro`), and `readlink /proc/<pid>/cwd` gives the folder,
  with ` (deleted)` put after it once that folder is removed (`/tmp/gone (deleted)`);
  Debian 12's slim image has no `lsof`. On macOS there is no `/proc`, `ps -o comm=` may give the
  full path, and `lsof -a -d cwd -p <pid> -Fn` gives the folder on its `n` line, resolved
  (`/private/tmp` for `/tmp`), in about 30 ms. Both give the resolved folder, where a shell's
  own OSC 7 gives `$PWD` with its symlinks kept — inferred, not checked. A shell that `exec`s keeps its pid, so `echo $$` written just
  before `exec "$SHELL" -l` names the login shell. (2026-10-30: the e2e sshd image, Debian
  12.15 with procps-ng 4.0.2, as users whose login shells are bash, tcsh and fish; and this
  Mac, macOS 27, behind the fake ssh.)
- Older coreutils may not know the `%.9Y` precision — inferred, not checked.
- **The official node 22 build does not run on glibc 2.27** (Ubuntu 18.04): it unpacks,
  then `node -v` fails with ``version `GLIBC_2.28' not found``. Claude Code 2.1.288's
  own build runs there. The Node project's unofficial build for old Linux,
  `https://unofficial-builds.nodejs.org/download/release/v22.12.0/node-v22.12.0-linux-x64-glibc-217.tar.xz`,
  does run there (`node -v` printed `v22.12.0`), and that folder has its own
  `SHASUMS256.txt` listing it; it has no arm64 glibc-217 build. (2026-10-03, on a real
  Ubuntu 18.04 box.)
- **A csh-family login shell (tcsh, csh) cannot take a newline inside single quotes**
  (`Unmatched '''.`), **expands `!` even inside single quotes** (`echo 'a!b'` →
  `b: Event not found.`; `!=` is left alone), and has no `VAR=value cmd` form
  (`PATH=…: Command not found.`). So `sh -c '<multi-line script>'`, an argument holding
  `!`, and `--rsync-path=PATH=… rsync` all fail there. A command made only of
  `sh -c '…'` around base64 text (`[A-Za-z0-9+/=]`), which `sh` decodes and runs, gets
  through unchanged. `base64 -d` decodes on GNU coreutils and macOS 27. (2026-09-29:
  every remote command Koloft sends, run with `/bin/tcsh -c` and `/bin/csh -c` on
  macOS 27.)
- **Wrapping each command in `sh -c '…'` keeps it safe when the user's shell is fish**
  (2026-09-30, fish 3.6.0 and Debian 12's tcsh as the login shell of containers
  behind a jump host: file listing and reading, a session start and the session sync
  all worked through a real sshd).
- **A program on a machine whose login left it no working UTF-8 locale runs in the C
  locale, and `ls` on a terminal there prints `中文.txt` as
  `''$'\344\270\255\346\226\207''.txt'`.** That happens with no `LANG`, with `LANG=C`,
  and with a `LANG` that names a UTF-8 locale the machine lacks (`LANG=en_US.UTF-8`, the
  one a Mac's ssh hands over, on a box with only `C`, `C.utf8`, `POSIX`). `locale charmap`
  tells them apart: `UTF-8` when it works, `ANSI_X3.4-1968` for the C locale on glibc
  (after a `locale: Cannot set …` line when the named locale is missing), `US-ASCII` for
  it on macOS; it costs about 0.5 ms. A UTF-8 locale picked from `locale -a` (Debian
  lists `C.utf8`, macOS 27 `C.UTF-8`; one with only `en_US.utf8` gives that) makes `ls`
  print the name as it is: as `LC_CTYPE` beside no `LANG` or `LANG=C`, but **not beside a
  `LANG` the machine lacks** — with `LANG=en_US.UTF-8` missing, `LC_CTYPE=C.utf8` left
  `ls` escaping and perl warning (the whole locale fails), so that `LANG` itself has to go.
  **A locale name the machine lacks breaks things when no UTF-8 locale is left to fall
  back on:** with `C.utf8` removed from `/usr/lib/locale`, `LANG=C.UTF-8` left `ls`
  escaping, made perl print "Setting locale failed" at every start, and made tmux refuse
  to start (`tmux: invalid LC_ALL, LC_CTYPE or LANG`). A set `LC_ALL` (or `LC_CTYPE`)
  wins over any `LANG`. (2026-11-01: the `koloft-e2e-sshd` image, Debian bookworm, tmux
  3.3a, probe scripts run with `docker exec -t`, locales removed or copied under
  `/usr/lib/locale`; and this Mac, macOS 27.) So Koloft's remote scripts act only when
  `LC_ALL` and `LC_CTYPE` are unset and `locale charmap` says ASCII, and only with a
  locale `locale -a` lists (`C.UTF-8`, then `en_US.UTF-8`, then any UTF-8 one): as
  `LC_CTYPE` when `LANG` is unset, `C` or `POSIX`, in place of `LANG` otherwise.
- **How long a hook line written on the machine takes to turn a remote tab's row in
  Koloft.** With only the 2-second sync round: a turn's first hook line (the prompt) to
  the row reading working took 1574, 1867, 2105 and 2055 ms, and the Stop line to the
  row reading waiting 663, 707, 1004 and 911 ms (a turn kept the 2-second round going
  the whole time). With a sh loop on the machine that looks at `~/.koloft/hook-sessions`
  every 0.2 s (`find … -exec stat` piped into `cksum`) and says so over one long-lived
  `ssh -n`, each line starting a round (at least 0.3 s after the last one ended): 393,
  814, 804, 423, 373, 437, 529 and 414 ms to working, and 380, 357, 403, 763, 275, 309,
  378 and 613 ms to waiting; over those runs 20 short turns (a Read, then Stop) each
  ended on waiting and stayed there. The loop's `sleep 0.2`, `find`, `stat` and `cksum`
  ran in dash on Debian and in macOS 27's sh. (2026-11-08: the e2e Docker ssh lab, the
  `kt-key` machine behind the jump host, fake claude's `/busy` turn, four turns without
  the loop and eight with it, the machine's log and the row each read every 0.1–0.3 s,
  so each figure is good to about that much.)
- **`tar xzf -` works even on bare container images.** `gzip` is there in `alpine:3`
  (BusyBox v1.37.0, whose `tar` lists `-z`), `debian:bookworm-slim` (gzip 1.12),
  `ubuntu:24.04` (1.12), `fedora:42` (1.13) and `rockylinux:9` (1.12), with nothing
  installed on top (2026-11-08, `docker run --rm <image> gzip --version`). Koloft's
  machine package (3.4 MB as a plain tar, 0.67 MB gzipped) therefore goes over gzipped:
  on the e2e ssh lab with 150 ms added to each round trip (`tc … netem delay 150ms` on
  the machine), its push took 1.25 s instead of 1.41 s (median of 3; round trips, not
  bytes, set most of it).

## §38 ssh through a JumpServer bastion

Measured 2026-10-03 from macOS 27 (OpenSSH 10.3p1) through a JumpServer bastion
(`ssh -p 2222 user@systemuser@asset@jumpserver`) to Ubuntu 18.04 (util-linux 2.31.1,
tmux 2.6):

- **A command gets no terminal, even with `-tt`**: `ssh -tt host 'tty; echo $TERM'`
  printed `not a tty` and `TERM=dumb`, with or without a ControlMaster. ssh shows no
  "PTY allocation request failed", so the client still turns raw mode on. A plain
  login with no command does get a terminal.
- **So tmux cannot start**: `open terminal failed: not a terminal`; and with
  `TERM=dumb` inside a terminal, `open terminal failed: terminal does not support
  clear`.
- **Port forwarding is off**: `ssh -W asset:22` got `administratively prohibited`, so
  ProxyJump to the asset is no way round.
- **util-linux `script -qfec <cmd> /dev/null` makes a terminal** for `<cmd>` (`tty`
  printed `/dev/pts/1`; size `0 0` until set), tmux starts in it with
  `TERM=xterm-256color`, and `-e` hands back the command's exit code (`exit 7` → 7).
- **The bastion drops window-size changes, but `stty -F <pts> rows R cols C` run from
  a second ssh command resizes that terminal**: `stty size` inside read `50 200`
  afterwards.

## §39 Discord API (v10)

Measured 2026-10-03 with a real bot on a private server, by a hand-written client: Node
`fetch` for REST with `Authorization: Bot <token>`, and the `ws` library (8.x) for the
Gateway (the live connection that pushes events):

- **REST calls a bot needs all answer 200**: `GET /users/@me` (the bot's own name and
  id), `GET /oauth2/applications/@me` (`id` is the application id that goes in the
  invite link; `bot_public` says whether anyone can add it), `GET /users/@me/guilds` (the
  servers it is in), `GET /guilds/{id}/channels` (type `0` is a text channel), and
  `GET /gateway/bot` (the Gateway `url`, which was `wss://gateway.discord.gg`).
- **Gateway handshake**: connect to `<url>/?v=10&encoding=json`; the server sends op 10
  (hello) with `heartbeat_interval`; the client sends op 1 (heartbeat, last sequence
  number) on that interval, and op 2 (identify) with the token and the intents
  `GUILDS | GUILD_MESSAGES | DIRECT_MESSAGES | MESSAGE_CONTENT` (1 | 512 | 4096 | 32768).
  Then `READY` arrives (bot user, a list of server ids), one `GUILD_CREATE` per server
  (with its name), and `MESSAGE_CREATE` for every message in a channel the bot can see.
- **With Message Content on, `MESSAGE_CREATE` carries the text** (`content`) and the
  sender (`author.id`, `author.username`, `author.bot`).
- **Sending works**: `POST /channels/{id}/messages` with JSON `{content}` answers 200; a
  file goes as multipart with `payload_json` plus `files[0]`, also 200.
- **Rate limit per channel: 5 messages, then 429.** In a burst of 7 posts to one
  channel, posts 1–5 answered 200 and 6–7 answered 429 with a JSON body whose
  `retry_after` was about 0.3 (seconds); the bucket refills in about 5 s. Waiting
  `retry_after` and sending again works.
- From Discord's docs, not measured here: close code 4004 means the token was refused,
  4014 means an intent the bot is not allowed (Message Content turned off in the
  Developer Portal); op 6 (resume) with `session_id` and the last sequence number,
  sent to `READY`'s `resume_gateway_url`, picks up a dropped connection (Koloft resumes
  on the fixed `wss://gateway.discord.gg` instead, so it never opens a connection to a
  host a server response named; whether Discord accepts a resume there is not checked —
  if it answers op 9, Koloft identifies again); op 7 asks the
  client to reconnect and resume; op 9 (invalid session) with `d: false` means start
  over with identify; 4007 and 4009 also mean the session cannot be resumed; a bot API
  call must send a `User-Agent: DiscordBot (<url>, <version>)` header.
- **Slash commands (application commands)** — measured 2026-10-05 on the same private
  server with the same bot, which was added with the `bot` scope only, and the owner's
  Discord iOS app:
  - `POST /applications/{app}/guilds/{guild}/commands` with `{name, description, type:
    1, options}` answered 201; the command showed in the app's `/` list at once, so the
    bot needed no new invite. `GET` on the same route lists them; `DELETE …/{id}` answered
    204.
  - Using it sent `INTERACTION_CREATE` on the existing Gateway connection, with the same
    intents, and no Interactions Endpoint URL set: `type` 2 for the command, 4 for each
    autocomplete keystroke, `channel_id`, `member.user.id` (the sender, in a server),
    and `data.options` `[{name, value, type: 3, focused?}]`.
  - `POST /interactions/{id}/{token}/callback` answered 204 for `{type: 8, data:
    {choices}}` (the choices showed on the phone, within about 0.2 s) and for `{type: 5}`;
    `PATCH /webhooks/{app}/{token}/messages/@original` and a follow-up `POST
    /webhooks/{app}/{token}` with `flags: 64` (only the sender sees it) answered 200.
  - Text typed in the box that starts with `/` but is not picked from the list, like
    `/compact hello`, is sent as an ordinary message (`MESSAGE_CREATE`).
  - From the docs, not measured: the first answer must come within 3 s; the token
    works for 15 minutes; a guild can take at most 200 command creates a day; an app
    with no answer shows "The application did not respond".
- **Two Gateway connections on one bot token (two Koloft installs on one bot)** —
  measured 2026-11-02 and 2026-11-03 with the test bot on the test server, a
  hand-written client (Node `fetch`, Node's built-in `WebSocket`), intents `GUILDS |
  GUILD_MESSAGES`, the second identify 5.5–6 s after the first:
  - Both connections got `READY` with `shard: null`; Discord did not close, or send
    op 7 or op 9 to, the first one when the second identified, and over 60 s both
    stayed open with every heartbeat acked.
  - A message the bot posted in a channel both could see arrived as `MESSAGE_CREATE`
    on both connections, within 5 ms of each other (both runs).
  - Whether an interaction (a slash command or a button press) reaches both
    connections or only one is not probed: only a real user can start one, and the
    owner chose not to. Two Koloft installs sharing one bot are not supported.
- **How messages look, and threads** — measured 2026-10-06 with the same bot, REST only,
  on a server where the bot role was the one the invite gave (`101440`) and the owner
  read each message in the Discord app:
  - In a message's `content`, `#`, `##`, `###`, `-#` (small text), `-`/`1.` lists with
    indented sub-lists, `>` quotes, fenced code with a language and `[text](url)` show
    as formatting. `####`, a `| a | b |` table, `---`, `- [ ]`/`- [x]` and
    `![alt](url)` show as the raw characters.
  - A Components V2 message (`flags` with `1 << 15`, `components` holding a container,
    type 17, with `accent_color`, text displays, type 10, a separator, type 14, and an
    action row of buttons) answered 200 and showed with a coloured bar; `###` inside a
    text display shows as a heading. One text display took 4000 characters and refused
    4001 (`400`, code 50035, `BASE_TYPE_BAD_LENGTH`, "Must be between 1 and 4000 in
    length"). A cap on all text displays of one message together was not measured.
  - An embed (`embeds: [{author, color, description, footer}]`) also posted (200, the
    embed came back), with `###` shown as a heading inside `description`.
  - `flags` with `1 << 12` (no push) was accepted on both kinds.
  - `POST /channels/{id}/messages/{message}/threads` with `{name, auto_archive_duration:
    1440}` answered 201 with the thread, whose id is the message's; posting to
    `/channels/{thread}/messages` answered 200 and showed inside the thread. The invite's
    permissions name neither "create public threads" nor "send messages in threads";
    that the server's default role gave them is inferred, not checked.
  - `DELETE /channels/{thread}` answered 403 (50013, Missing Permissions); `PATCH
    /channels/{thread}` with `{archived: true}` on the bot's own thread answered 200.
- **Threads, buttons and tables on the owner's phone** — Koloft 0.32.1, 2026-10-06, the
  owner reading the Discord iOS app, one case at a time:
  - A card posted in a bot-made thread the owner was added to
    (`PUT /channels/{thread}/thread-members/{user}`) made the locked phone ring.
  - A button press reached Koloft as `INTERACTION_CREATE` type 3 with `data.custom_id`,
    and callback type 7 replaced the card: the buttons went and the new text showed.
  - A message the owner posted in an archived thread went through, and the thread came
    back into the list.
  - A fenced code block does not keep columns on a phone held upright: a table with
    Chinese cells did not line up, and a 39-character-wide one wrapped and did not line
    up either. A table written as a bold line per row with a `>` quote line per cell
    read well.
- **A button press answered later** — measured 2026-11-06 with the test bot on the test
  server (a Node script: REST plus its own Gateway connection, intents `GUILDS`), the owner
  pressing a plain button on the Discord app:
  - The press arrived as `INTERACTION_CREATE` type 3 carrying `application_id`. Callback
    `{type: 6}` (deferred update) answered 204, 0.4 s after the press; Discord showed no
    "interaction failed".
  - 5 s later a follow-up `POST /webhooks/{application_id}/{token}` with `flags: 64`
    answered 200 with `flags: 64`, and the owner saw it as a message only they could see.
  - The bot's own `PATCH /channels/{channel}/messages/{message}` with new text and
    `components: []` answered 200; a `GET` of the message then had the new text, an
    `edited_timestamp` and no components. The owner saw the buttons go; that the new
    text showed on the phone at once was not seen.
  - On a real Koloft ask card (Koloft 0.66.0 in the hand-test sandbox, same test bot,
    the butler's question posted as a Components V2 card, `flags` 32768), the owner
    pressed a button on the Discord iOS app and stayed in the channel: the buttons went
    and the new `-# ✅ <choice>` text display showed on the phone at once, without
    reopening the channel. The bot's `PATCH /channels/{channel}/messages/{message}` of
    the whole container landed 0.2 s after Claude Code wrote the answer into its
    transcript (`edited_timestamp` against the transcript's `timestamp`), and a `GET`
    read the new text back with no buttons.
- **Renaming a thread** (`PATCH /channels/{thread}` with `{name}`), same bot, 2026-10-06:
  on an archived thread it answered `400`, code 50083 "Thread is archived"; the third
  name change within a few seconds answered `429` with `retry_after` 599.6 s, though
  the first two had failed — failed attempts count. Discord's docs give the limit as two
  name changes per ten minutes per channel. An `{archived: true}` call right after was
  not limited. Once the ten minutes had passed, `{name}` on the bot's own unarchived
  thread answered `200` with the new name (a Chinese name kept as sent).
- **A bot's own message opens its archived thread again** — read 2026-10-07 off the
  owner's server, Koloft 0.32.3, REST `GET` only: of 29 bot-made threads, 6 were open
  although Koloft had archived them; in each the last message was the bot's "closed"
  card, and the thread's `thread_metadata.archive_timestamp` (when it last changed
  between archived and open) lay within 0.12 s of that card's own time. The archive
  `PATCH` and the card `POST` had been sent at once, in two separate queues, so the
  archive landed first. Nothing else posted there afterwards.
- **Deleting a thread needs Manage Threads** (bit 34, `1 << 34`): the bot role the
  invite gave (`101440`) lacks it, and so did the server's `@everyone`; `DELETE
  /channels/{thread}` without it answered 403 (above). Measured 2026-10-07 on the
  owner's server once the owner had turned Manage Threads on for the bot's role by
  hand (role permissions then `17179970624`), on 26 of the bot's own public threads,
  archived and open: `DELETE /channels/{thread}` answered `200` each time; the
  thread's opener message in the parent channel was still there afterwards (`GET
  /channels/{parent}/messages/{thread}` answered 200), and `DELETE` on it answered
  `204`. Whether re-inviting the bot with a link that asks for more permissions
  updates an existing bot role was not probed.
- **Week-long threads, and bringing an archived thread back** — measured 2026-10-19 with
  the test bot on a server with no boosts (`premium_tier` 0, no `features`), REST only,
  in a channel made for the probe and deleted afterwards:
  - `auto_archive_duration: 10080` was accepted and kept (read back from `thread_metadata`)
    on a thread made on a message and on one made with `POST /channels/{id}/threads`
    (`type: 11`, no opener message); so were 4320, a later `PATCH` of 60 and back to
    10080, and a channel's `default_auto_archive_duration: 10080`. A value outside the
    list (5000) answered 400, 50035 `ENUM_TYPE_COERCE`.
  - Thread creates in that channel drew from one bucket: `x-ratelimit-limit` 50,
    `reset-after` 300 s (50 creates per 5 minutes), a message-based create and a
    standalone one alike. Whether a second channel draws from the same bucket was not
    measured, nor how many active threads a server may hold.
  - `POST /channels/{thread}/messages` by the bot into a thread it had just archived
    answered 200, and the thread read back open (`archived: false`, a new
    `archive_timestamp`). So did a post into a thread archived and `locked` (the bot's
    role had Manage Threads).
  - `PATCH /channels/{thread}` with `{archived: false}` answered 200 and a post after it
    200; `{archived: false, name}` in one call opened it and renamed it (200).
  - `GET /guilds/{id}/threads/active` answered 200 with `{threads, members, has_more}`;
    each thread carries `type` (11 public), `parent_id` (its channel) and `owner_id`
    (the bot for its own threads), and a thread the bot had archived was not listed
    (2026-10-20, same bot and server). `GET /channels/{thread}` carries the same three;
    a text channel has `type` 0 and no `owner_id`. A post whose `content` holds
    `<#channelId>` with `allowed_mentions: {parse: []}` answered 200 and kept the text as
    sent; that the app shows it as a link to the channel is from Discord's docs.
  - Archiving and opening one thread back and forth within a second answered 429
    (`x-ratelimit-scope: shared`, `retry_after` 0.5–1.4 s) while the bucket (10 per
    15 s) still had calls left.
- **Reading a thread's messages back** — measured 2026-11-04 with the test bot on the test
  server, REST only, in a thread made on a message (`auto_archive_duration: 1440`) with
  four bot posts in it:
  - `GET /channels/{thread}/messages?after={id}&limit=100` answered 200 with every message
    after that id, newest first, like a text channel. `after=` the opener's id also
    returned the thread's own first message, `type` 21 (the copy of the opener).
  - Once the thread was archived (`PATCH {archived: true}`, 200), the same `GET` answered
    200 with the same messages, and `GET /channels/{thread}` afterwards still read
    `archived: true`: reading does not open it.
  - `GET /channels/{parent}/messages?after={opener}` listed none of the thread's
    messages: a thread keeps its own history.
- **Showing a state that keeps changing** — measured 2026-10-08 with the same bot on
  the owner's server, REST only, in a channel no conductor is bound to, with a Components
  V2 card (`flags` `1 << 15 | 1 << 12`) that had a thread on it:
  - `PATCH /channels/{channel}/messages/{opener}` with new `components` (another
    `accent_color`, another header) answered 200, with or without `flags` in the body.
    Edits share one limit per channel across its messages: two cards edited in turn
    answered 200 five times, then 429 (`retry_after` 0.3–0.6 s), the bucket filling
    again in about 5 s. Edits have a different bucket (`x-ratelimit-bucket`) from posts
    to the same channel.
  - Editing the opener of an archived thread answered 200 and left the thread archived
    (`thread_metadata.archived` still `true`); editing a message inside the archived
    thread answered 400, code 50083 "Thread is archived".
  - A `<t:{unix seconds}:R>` in a text display was stored as sent. That the app shows
    it as a relative time ("3 minutes ago") that counts up by itself is from Discord's
    docs, not seen on a phone.
  - `POST /channels/{id}/typing` answered 204, five per channel per about 5 s, then
    429 (`retry_after` 0.3); a thread and its parent count apart. It answered 204 on an
    archived thread too, and the thread stayed archived. That it shows for about 10 s,
    stops when the bot posts, and sends no push is from Discord's docs.
  - Reactions on one message: one per 0.25 s (`x-ratelimit-limit` 1); every other
    call of a burst answered 429. A reaction on an archived thread's opener left it
    archived.
  - `PUT /channels/{thread}/messages/pins/{id}` answered 403 (50013) with the bot
    role the invite gives.
  - That an edit or a typing call rings the phone or marks the channel unread was not
    checked (Discord's docs say neither does).
- **Who owns the bot, Message Content, and making channels** — measured 2026-10-11 on
  API v10 with a test bot's own token, REST only:
  - `GET /oauth2/applications/@me` carries `owner: {id, username}`, `team` (`null` for an
    app one person owns, set when a team owns it) and `flags`.
  - `PATCH /applications/@me` with `{flags: <flags> | 1 << 19}` (Message Content,
    limited — the switch a bot in under 100 servers has) answered 200 with the bot's own
    token. With Message Content off, identify was closed with 4014 "Disallowed
    intent(s)"; an identify sent about 0.4 s after the PATCH got `READY`, so no wait or
    retry is needed between them.
  - `POST /guilds/{id}/channels` made a category (`type: 4`) and a text channel under it
    (`type: 0`, `parent_id`, `topic`). A category's name is kept as sent (`"Koloft ·
    MacBook"`: case, spaces and the middle dot kept), and so is a channel's topic. The
    bot already had Manage Channels there, so the 403 a bot without it gets is from
    Discord's docs, as is whether a second invite with more permissions widens an
    existing bot's role (not probed). The invite permissions Koloft used before
    (`326417615936`) lack only Manage Channels (`1 << 4`).
  - Discord rewrites a text channel's name: `"My Project.v2 项目"` came back as
    `my-projectv2-项目` — lowercased, a space as a hyphen, the dot dropped, Chinese kept.
    Two channels may share one name; Koloft's `-2` is its own rule.
  - A thread on a message in a DM answered 400 Unknown Guild.
  - `PATCH /applications/@me` with `{bot_public: false}` answered 200 but left the bot
    public, even after `install_params` and `custom_install_url` were cleared: the bot's
    token cannot make the bot private. `POST /guilds` answered 400 (20001): a bot cannot
    make a server.
- **The Developer Portal in the Workbench browser** — measured 2026-10-10 and 10-11 with a
  test account: with any CDP client attached to the page, Create on New Application
  answered 403 (50001) in five rounds; with none attached and the page reloaded, it
  answered 201. In the 2026-10-11 walk with a real Claude Code session, the session
  filled the name and ticked the box while attached, then detached with no reload, and
  the owner's Create answered 201. After Reset Token, the Bot page (`/developers/applications/<id>/bot`)
  shows the new token as plain text. The invite's Authorize worked with a client
  attached; its "I am human" check was passed by hand with the client detached. The
  invite page first offered to continue in the Discord desktop app; continuing in the
  browser led to the server picker. Signing in with a client attached was not probed.
  A snapshot taken by a client re-attached after Reset Token included the token text,
  so Koloft reads it only while no client is attached and reloads the page afterwards.
- **discord.com pages call the Discord desktop app on its local port** — measured
  2026-10-12 in headless Chrome against the invite page
  (`/oauth2/authorize?client_id=…&scope=bot`), signed out, with every connection to
  ports 6463–6472 caught by the probe: the page opened `ws://127.0.0.1:6463/?v=1`
  at once, before it moved on to sign-in. On this Mac the desktop app listens on
  `127.0.0.1:6463`; when the page reaches it, the app opens its own server picker and
  the Workbench flow is left behind. No `discord://` link is involved, so the scheme
  rules never see it. The probe ran in Chrome, not the Workbench; the e2e case BB-C72
  shows a Workbench page reaches such a port unless Koloft stops it. Koloft cancels a
  request to 127.0.0.1 ports 6463–6472 when a page whose host is not loopback starts it
  (Electron's `initiatorOrigin`); an address the user types has no initiator and still
  goes through. Driven through the Workbench of a test build on 2026-10-12, signed
  out, with the desktop app listening on 6463: the invite page loaded and moved on to
  sign-in, and `lsof` sampled every 100 ms saw no socket from the test app to port
  6463, while a WebSocket that same page opened to another local port showed up. From
  Discord's docs, not measured: the app takes the first free port in that range and
  also answers HTTP there. Whether the signed-in invite page still
  offers "continue in the Discord app" once the port is closed is not probed yet.
- **`GUILD_CREATE` carries the server's `owner_id`** — seen in the 2026-10-10 Gateway
  probe's logs with the same test bot. Koloft makes new channels only in a server whose
  `owner_id` is the app owner (or the paired owner of a team app).
- Also from Discord's docs, not measured here: a message's `content` holds at most 2000
  characters; one message carries at most 10 files and one request at most 25 MiB; a
  bot's file may be at most 20 MiB (changelog 2025-09-03); adding or removing a reaction
  (`PUT`/`DELETE /channels/{id}/messages/{id}/reactions/{emoji}/@me`) answers 204 with no
  body; `GET /channels/{id}/messages?after=<id>&limit=<1–100>` lists the messages after
  that id, and an attachment in `MESSAGE_CREATE` carries `filename`, `size` and a `url`
  that needs no token.

- **A form opened from a button** — measured 2026-10-15 with the same bot, its own Gateway
  connection, in a channel no conductor is bound to, the owner pressing on their Discord
  app: a button press (type 3) answered with callback `{type: 9, data: {custom_id, title,
  components: [action row (1) holding a text input (4): custom_id, label, style 1,
  required, max_length]}}` got 204 and the form opened. Its submit arrived as
  `INTERACTION_CREATE` type 5, `data.custom_id` the form's, and the typed text at
  `data.components[0].components[0].value`, exactly as typed. A type 4 reply with `flags:
  64` answered it (204). The typed text was not posted as a message: the channel's last
  ten messages held none with it. The text box shows what is typed in plain text; Discord
  has no masked text input. From the docs, not measured: newer forms may wrap a text input
  in a label component (type 18, its input under `component`).

## §40 Node `fs.watch` on a macOS directory

- **Every event names the file, and appending to a file already there fires one too.**
  Measured 2026-10-07 on macOS 27.0.1 (APFS) with a Node script, once under Node 24.13 and once under
  Electron 43's own Node 24.21 (`ELECTRON_RUN_AS_NODE=1`). It watched a directory without
  `recursive` and appended to a file already in it, created, renamed and deleted files,
  and wrote a file inside a subdirectory. Each step gave events whose `filename` was the
  touched file's base name (a rename gave both the old and the new name). Twenty quick
  appends to one file were folded into a single event.
- **The event type cannot tell an append from a create or a delete.** Under Node every
  step reported `rename`, appends included; under Electron the twenty quick appends
  reported `change` and the single ones `rename`. A watcher that must know what
  happened has to look at the file itself.
- A write inside a subdirectory gave no event at all; creating the subdirectory gave one.
- **With `recursive: true` every event names the path below the watched folder, and
  still says `rename` for an append.** Measured 2026-10-27 on macOS 27.0 (APFS) under
  Electron 43.8.1's own Node 24.22 (`ELECTRON_RUN_AS_NODE=1`): creating
  `2026/10/27/rollout-new.jsonl` in a new day folder gave `rename` for `2026/10/27` and
  for the file; a single append, twenty quick appends and five appends 300 ms apart each
  gave `rename` with the file's path (the twenty folded into one); deleting a file gave
  `rename`; removing a folder gave `rename` for every file in it and for the folder. So a
  recursive watcher, too, must look at the file to tell a new or deleted one from an
  append.
- **A directory watcher loses events while the same process opens or closes other
  watchers.** Measured 2026-11-20 on macOS 27.2.1 (APFS) under Node 24.22.3 and under
  Electron 43.8.7's own Node 24.22.1 (`ELECTRON_RUN_AS_NODE=1`): one `fs.watch` on a
  folder, then 200 times, 20 ms apart, a new subfolder with a file in it. With nothing
  else going on every subfolder was reported (0 of 600 missed over three runs); when
  each step also opened an `fs.watch` on another folder and closed an older one, 1, 12, 4
  and 2 of 200 were never reported. In Koloft's e2e app the projects-folder watcher
  stayed silent for 15 s about a new folder made 57 ms after the first list was pushed,
  while the app was opening its other watchers (1 run in 40, and 1 in 150). Why
  (libuv's one shared FSEvents stream being restarted) is inferred, not checked. A
  watcher that must not miss a new entry needs a second way to notice it: an
  `fs.watchFile` on the folder sees its mtime change, and a fresh listing names the
  entry.

## §41 What an Electron app's quit does to its children

- **A program running in a node-pty terminal gets SIGHUP when the app quits.** Nothing has
  to kill it: the app's exit closes the terminal and the program's HUP trap fires within
  the same second.
- **A child spawned with `detached: true` and `unref()` keeps running after the quit.** It
  can wait for the pty program's pid to disappear (`kill -0` in a loop) and then go on
  working; three seconds later it was still alive and finished its script.
- Measured 2026-10-09 on macOS 27.0.1 with a bare Electron 43.7.3 app (node-pty from the
  repo, no window): one pty child running `sh` with HUP/TERM traps, one detached `sh`
  helper, then `app.quit()` one second in.
- **A pty program that ignores SIGHUP holds the app's quit for good.** While Node shuts
  down, node-pty joins the thread that waits for the program to exit
  (`SetupExitCallback` → `std::thread::join` in `pty.node`, seen with `sample`), so the
  main process never exits while the program lives; JS timers no longer run by then, so
  only a process outside the app can end the wait, by killing the program. While the
  app hangs there, the program's parent pid is still the app's main process, and the
  app's `quit` event has already fired. Measured
  2026-10-27 (Electron 43.8.1, node-pty 1.1.0, macOS 27.0) in the e2e app: a Workbench
  shell running `trap '' HUP; exec sleep 600` kept Koloft up past 120 s, the same shell
  without the trap quit in 88 ms.
- **A pty program that exits while Node is shutting down can crash the app with
  SIGABRT.** Every such crash report has the same main-thread stack: `node::FreeEnvironment`
  → `RunCleanup` → `CleanupHandles` → `uv_run` → node-pty's
  `Napi::ThreadSafeFunction::CallJS` → `Napi::Error::ThrowAsJavaScriptException` →
  `__cxa_throw` → `std::terminate` → `abort`. So the exit callback node-pty queued
  tries to call into JS after JS is gone, and the C++ exception that follows is not
  caught. macOS then shows "… quit unexpectedly" (§52). 26 reports from e2e and dev
  builds on one Mac between 2026-11-29 and 2026-12-06, and 3 of 6 real-window runs on
  GitHub's runner on 2026-12-07; in 5 later runs there, where the whole suite ran in
  2.0 min instead of 4.8, none. Electron 43.8.7, node-pty 1.1.0, macOS 26.7.2 and 27.

## §42 A Node command-line tool run on Electron's own Node

- **commander reads one argument short under Electron.** With no `argv` given,
  commander's `parse` takes `process.versions.electron` as a sign it runs inside
  Electron and, unless `process.defaultApp` is set, treats `argv[1]` (the script) as the
  first user argument. Under `ELECTRON_RUN_AS_NODE=1` `process.versions.electron` is
  still set, so playwright-cli 0.1.22's background daemon (`cliDaemon.js <session>`, a
  commander program) stopped at once with "too many arguments. Expected 1 argument but
  got 2". Setting `process.defaultApp = true` before the script loads fixed it.
- **A child the tool starts with `process.execPath` gets the bare Electron again.**
  playwright-cli starts its daemon as `spawn(process.execPath, [cliDaemon.js, …])`, so
  a fix made in the parent does not reach the daemon. `process.execPath` can be
  assigned; pointing it at a small script that re-runs the same launcher (with
  `ELECTRON_RUN_AS_NODE=1`) carried the fix into the daemon, and `open`, `eval`,
  `screenshot`, `list` and `close` all worked.
- **Inside Codex's macOS sandbox every start prints one error line to stderr**:
  `ERROR:electron/shell/common/mac/codesign_util.cc:79] task_name_for_pid: (os/kern)
  failure (5)`, as the process exits. It changes nothing else; outside the sandbox it
  does not appear. `ELECTRON_LOG_FILE=/dev/null`, with or without
  `ELECTRON_ENABLE_LOGGING=file`, did not silence it. A model once quoted the line back
  as the command's output.
- Measured 2026-10-11 on macOS 27.0.1 with Electron 43.7.3 (`node_modules/electron`) and
  @playwright/cli 0.1.22 (playwright-core 1.64.0-alpha-1790635538000), against a
  headless Chrome's CDP endpoint, outside and inside `codex app-server`'s `command/exec`
  (Codex CLI 0.162.0).

Koloft dependents: none since the packaged app's `RunAsNode` fuse went off (§92);
playwright-cli runs on the Node Koloft ships (ADR-0059), where neither trap applies.

## §43 Node `fs.renameSync` onto a symbolic link

- **A rename onto a path that is a symbolic link replaces the link, not the file it points
  to.** Writing a temp file and `fs.renameSync(tmp, link)` left `link` a plain file with
  the new text, and the file the link pointed to kept its old text. A write that must
  reach the shared file renames onto `fs.realpathSync(link)` instead.
- Measured 2026-10-11 on macOS 27.0.1 with Node 24.13.0, in a scratch folder.

## §44 gh (GitHub CLI) shipped inside an app

- **Install on a Mac.** gh's own docs list only Homebrew and the release page's zip /
  `.pkg` for macOS (the `.pkg` "unsigned"); there is no official one-line installer
  (`webi.sh` is community). The `macOS_arm64.zip` of 2.102.0 is 14.4 MB; its `bin/gh` is
  39.8 MB, signed "Developer ID Application: GitHub" with the hardened runtime; the repo's
  licence is MIT. The release's `gh_<v>_checksums.txt` lists a sha256 per asset.
- **The login lives in the macOS keychain, not in `GH_CONFIG_DIR`.** Under the real
  `HOME` with an empty `GH_CONFIG_DIR`, `gh auth status` said "not logged into any GitHub
  hosts" and `gh api user` exited 4, yet `gh auth token` printed the token a Homebrew gh
  had stored — read by a second gh binary at another path with no keychain prompt. So a gh
  shipped in an app shares the user's gh login. (§32 has the scratch-`HOME` case.)
- Measured 2026-10-11 with gh 2.102.0 (macOS arm64 and Linux arm64 builds).

## §45 git shipped inside an app (dugite-native)

- **What GitHub Desktop ships.** dugite-native `v2.53.0-4`'s `macOS-arm64.tar.gz` is
  62.3 MB (sha256 from the release's asset `digest`) and unpacks to 148 MB: git 2.53.0
  built from upstream tag v2.53.0, Git LFS 3.7.1 and Git Credential Manager 2.9.0 (115 MB
  of the total). It links Apple's `/usr/lib/libcurl.4.dylib`, so https uses the system
  trust store and ships no CA file; it is built with `NO_PERL`. The 145 commands in
  `libexec/git-core` are symlinks to one `git`. The tarball carries no git `COPYING`;
  git is GPL-2.0.
- **Built with `prefix=/`.** Run from any folder with nothing set, `init`, `commit` and a
  local `clone` work with a "templates not found" warning, but https fails with
  `git: 'remote-https' is not a git command` and `submodule` is not found. With
  `GIT_EXEC_PATH=<root>/libexec/git-core` an https clone, `ls-remote` and `submodule`
  all worked; `init.templateDir` (or `GIT_TEMPLATE_DIR`) silences the warning. Its system
  config is `/etc/gitconfig`, never Apple's
  `/Library/Developer/CommandLineTools/usr/share/git-core/gitconfig`, so it sets no
  credential helper and no `init.defaultBranch`; `GIT_CONFIG_SYSTEM` points it at
  another file. There is no `git-credential-osxkeychain` inside.
- **Kept for Koloft**: `libexec/git-core` without LFS, scalar, the daemon/server
  programs and the credential manager, plus `share/git-core/templates`: 8.5 MB on disk,
  about 4 MB gzipped. The full https flow passed through `libexec/git-core/git` with
  `bin/` removed.
- **Signing.** `git` is ad-hoc linker-signed. `@electron/osx-sign` signs every Mach-O
  under `Contents/` (Resources included) and follows symlinks; a copy re-signed ad hoc
  with `--options runtime` still cloned over https. electron-builder's `extraResources`
  copy, the mac zip (`zip -y`) and the in-app updater (`cp -R`) keep the symlinks.
- Measured 2026-10-11 on macOS 27.0 with a temp `HOME` and `GIT_CONFIG_NOSYSTEM=1`, https
  against github.com's public `octocat/Hello-World`.

## §46 git includeIf gitdir: and credential helper quoting

- **`gitdir:` needs two lines per repository.** `includeIf "gitdir:<real>/.git"` (no
  trailing slash) matches the main checkout and its subfolders, also when reached through
  a symlink, but not a linked worktree; `gitdir:<real>/.git/` (trailing slash) matches only
  the linked worktrees. The two together cover the whole repository and leave out a
  repository nested inside it and every other repository. A pattern written with a
  symlinked path never matches: it must be the real path.
- **The repository's key.** `git rev-parse --path-format=absolute --git-common-dir` prints
  the absolute common `.git` dir from the top, from a subfolder and from a linked
  worktree; outside a repository it exits 128.
- **Helper quoting.** A `credential.<url>.helper` value that is a bare absolute path with a
  space in it never runs; `!'<path>'` runs it, and `!'<path>' bob` hands the helper
  `$1=bob $2=get`. An empty `helper =` line first drops every helper set before it (the
  user's own included).
- **Other behaviour.** `git credential reject` reaches the helper as `erase`; `-c
  user.email=…` beats the included value; a user's own `GIT_CONFIG_COUNT=1` entry plus one
  appended `include.path` entry both load.
- Measured 2026-10-12 with Apple git 2.54, a temp `HOME` and `GIT_CONFIG_NOSYSTEM=1`.

## §47 gh sign-in inside the macOS sandbox

- **Every `gh auth login` reads and then deletes the user's own gh entry in the login
  keychain**, even with `--insecure-storage` and its own `GH_CONFIG_DIR`, which signs the
  user's own gh out. gh reaches the keychain only by running `/usr/bin/security`, and a
  failed keychain call does not stop the login: it goes on and writes the token into
  `GH_CONFIG_DIR/hosts.yml`. (Read in the gh 2.102.0 source.)
- **`sandbox-exec -f` with `(version 1) (allow default) (deny process-exec (literal
  "/usr/bin/security"))`** lets `/usr/bin/true` exit 0, while `/usr/bin/security help`
  exits 71 with `sandbox-exec: execvp() of '/usr/bin/security' failed: Operation not
  permitted`. gh starts and reaches github.com inside it.
- **With stdin not a terminal, `gh auth login --web` never tries to open a browser.**
  Run as `sandbox-exec -f <profile> gh auth login --web --insecure-storage --git-protocol
  https --hostname github.com -s repo,read:org,gist,workflow --clipboard=false`, with an
  env of only `PATH=<empty folder>`, a fresh `HOME` and `GH_CONFIG_DIR`,
  `GH_PROMPT_DISABLED=1` and `GH_NO_UPDATE_NOTIFIER=1`, stdout stayed empty and stderr
  printed, within about 2 s, exactly `\n! First copy your one-time code: XXXX-XXXX\nOpen
  this URL to continue in your web browser: https://github.com/login/device\n` (no colour
  codes, since stderr was a pipe). gh then kept polling: 8 s later it had printed nothing
  more and had not exited, and the config folder and `HOME` were still empty. The source
  prints "Press Enter to open … in your browser" and "Failed opening a web browser at …"
  only when interactive.
- **After a finished login, `hosts.yml`** holds `github.com:` with `users: <login>:
  oauth_token: <token>`, `git_protocol: https`, `oauth_token: <token>` and `user: <login>`
  (seen in Docker against a fake GitHub with gh 2.102.0; never against github.com).
- Measured 2026-10-12 on macOS 27.0 with the bundled gh 2.102.0; the login was killed
  after the code line and never approved.
- **Google refuses to sign in inside an app's own window.** 2026-10-13, a real GitHub
  account signing in with "Continue with Google" on github.com's device page shown in an
  Electron `BrowserWindow` (fresh in-memory partition): Google answered "Couldn't sign you
  in — This browser or app may not be secure. Try using a different browser." The same code,
  entered on the device page in the user's own browser, was accepted, and the sandboxed gh
  finished the sign-in and wrote `hosts.yml`; the user's own gh stayed signed in. So the
  device page opens in the user's browser. (That Apple and company single sign-on refuse the
  same way is inferred, not checked; that GitHub's "Switch account" lets a second account
  approve without signing the first out is inferred, not checked.)

## §48 ssh "who am I" without side effects

- **These options make `ssh -T` ask nothing and change nothing**: `-o BatchMode=yes -o
  StrictHostKeyChecking=yes -o UpdateHostKeys=no -o CheckHostIP=no -o ControlMaster=no -o
  ClearAllForwardings=yes -o AddKeysToAgent=no -o ConnectTimeout=5 -o LogLevel=ERROR -a
  -x`. A key with a passphrase and no agent fails in about 0.06 s; an unknown host is
  refused without writing `known_hosts`; a `LocalForward` or `ControlMaster` in the user's
  config is not set up; a hostile config (`accept-new`, `UpdateHostKeys yes`,
  `AddKeysToAgent yes`) left every file in `~/.ssh` byte for byte the same. A `Match exec`
  in the user's config still runs. ssh honours the first `-o` given for a key (§33).
- **`ssh -G <alias>` resolves the user's config offline**: it prints `hostname`, `user`,
  `port` and every `identityfile` (with no config, the five default files, two of them
  `_sk`), and prints no `proxycommand` or `identityagent` line when none is set.
- **The greeting names the key's owner, on either stream**: GitHub's documented greeting
  is `Hi <login>! You've successfully authenticated, but GitHub does not provide shell
  access.` on stderr with exit 1 (inferred, not checked: no real key was used). A real
  GitLab CE 19.4.2 printed `Welcome to GitLab, @<username>!` on **stdout** with exit 0
  (2026-10-13, Docker, a throwaway user and key); a real Gitea 1.24.6 printed `Hi there,
  <login>! You've successfully authenticated…` on stderr with exit 0 (§53). Forgejo's is
  read in its source only.
- Measured 2026-10-12 in a Docker Linux container against a local sshd with throwaway
  keys, and `ssh -F /dev/null -G github.com` on macOS 27.0.

## §49 gh and GitHub Enterprise: token variables, sign-in, ports

- **Which variable gh sends.** For github.com, `*.ghe.com` and `github.localhost` gh reads
  `GH_TOKEN`, then `GITHUB_TOKEN`; for every other host `GH_ENTERPRISE_TOKEN`, then
  `GITHUB_ENTERPRISE_TOKEN`, then that host's `oauth_token` in `hosts.yml` (go-gh v2.16.1
  `pkg/auth/auth.go:63-84`). Measured: with `GH_HOST=<server>` and
  `GH_ENTERPRISE_TOKEN=x`, `gh api user` sent `GET /api/v3/user` with `Authorization:
  token x`; with only `GH_TOKEN` set it sent no `Authorization` at all and did not fail
  (a real server would answer 401).
- **A server the set variable is not for falls back to the machine's own sign-in.** With
  `hosts.yml` signed in to github.com, a server and `acme.ghe.com`: `GH_ENTERPRISE_TOKEN` and
  `GH_HOST=<server>` alone, `gh auth token -h github.com` and `-h acme.ghe.com` printed the
  tokens of `hosts.yml`; `GH_TOKEN` and `GH_HOST=github.com` alone, `-h <server>` did too.
  With the other variable set to any made-up word, gh printed that word, never the token of
  `hosts.yml`. (2026-12-24, gh 2.104.0 on macOS, made-up tokens in a scratch `HOME` and
  `GH_CONFIG_DIR`, no request sent.)
- **What gh does with a made-up word.** It sends it, and the 401 ends the command with exit
  1: `gh api` says `gh: Bad credentials (HTTP 401)`, `gh issue list` adds `Try
  authenticating with:  gh auth login -h <server>`. `gh auth git-credential get` prints the
  word as the password and exits 0, so a git whose own config names gh as its helper would
  send it. (2026-12-25, gh 2.102.0 and 2.104.0 on macOS, 2.102.0 on Linux; made-up tokens, a
  fake server behind `http_unix_socket` that answers 401 to a token it does not know. The
  same runs showed `gist.github.com` and `GitHub.com` taken as github.com, by `gh api
  --hostname` and `gh auth git-credential get` alike.)
- **`gh auth login --web --hostname <server>`** with stdin not a terminal asks
  `POST https://<server>/login/device/code`. When the server answers, stderr is the same
  two lines as on github.com (§47) with `https://<server>/login/device`, and the finished
  `hosts.yml` is keyed by the server name in lower case. When the device endpoint answers
  401, 403, 404, 422, or 400 `device_flow_disabled`/`unauthorized_client`, gh falls back
  to the web flow: it prints only `Open this URL to continue in your web browser:
  https://<server>/login/oauth/authorize?client_id=…&redirect_uri=http%3A%2F%2Flocalhost%3A<port>%2F…`
  (no code) and waits for the browser on that localhost port; opening the URL finished
  the sign-in. gh also writes `$HOME/.local/state/gh/device-id` whatever
  `GH_CONFIG_DIR` says.
- **A port in the host.** `--hostname <host>:<port>` is refused before any request
  (`error parsing hostname: invalid hostname`, exit 1) in `auth login` and `api`, while
  `GH_HOST=<host>:<port>` with `GH_ENTERPRISE_TOKEN` works for API calls. A `hosts.yml`
  entry keyed `<host>:<port>` is read by `gh auth status` but API calls then go out with
  no token (`api/http_client.go:219-225` drops the port before the lookup).
- Measured 2026-10-12 in a Docker Linux container, gh 2.102.0 linux-arm64, against a
  fake GitHub Enterprise over https on 127.0.0.1 with a self-signed certificate.

## §50 Git Credential Manager run by Koloft

- **On macOS GCM keeps the Microsoft (Azure DevOps) sign-in cache in one fixed Keychain
  item**, service `GitCredentialManager.MSAL`, account `MSALCache`, whatever
  `GCM_NAMESPACE`, `HOME` or any setting says, so it is shared with the user's own GCM
  and between any two accounts. (Read in the GCM 3.0.1 source,
  `src/Core/Authentication/Entra/EntraAuthentication.Caching.cs` lines 99–155.)
- **A sign-in `get` goes straight to the browser** only with `GCM_GUI_PROMPT=0`,
  `GIT_TERMINAL_PROMPT` unset and exactly one mode allowed (`GCM_GITLAB_AUTHMODES=browser`,
  `GCM_BITBUCKET_AUTHMODES=oauth`, `GCM_OAUTH_AUTHMODES=browser`); otherwise it fails with
  `Cannot prompt because terminal prompts have been disabled.` or `Cannot show selection
  prompt…`. It never gives up while the browser does not come back. On Linux it needs
  `DISPLAY` or `WAYLAND_DISPLAY`.
- **The URL it opens shows only in its trace**: with `GCM_TRACE=1`, stderr carries
  `… trace: [OpenBrowserInternal] Opening browser using '<xdg-open path>: <url>` on Linux
  and, from the source (`src/Core/ISessionManager.cs:81`), `Opening browser using
  framework shell-execute: <url>` on macOS. No token, refresh token or code appeared in
  the trace (`password=********`).
- **Who keeps what.** GitLab's sign-in `get` answers `username=oauth2` and stores both
  the access and the refresh token itself; a later `get` checks `/oauth/token/info` and
  refreshes silently when it answers 401. The generic provider (Gitea, Forgejo,
  Codeberg) picks Gitea's built-in client `e90ee53c-94e2-48ac-9358-a874fb9e0662` only when
  the request carries `wwwauth[]=Basic realm="Gitea"` (every `get`, not just the first),
  stores only the refresh token, and mints a new access token from it on every later
  `get`; it answers `username=OAUTH_USER` unless the request names one. Bitbucket, from
  the source, also stores only the refresh token.
- **Each `GCM_NAMESPACE` keeps its own entries**: two GitLab sign-ins as two users in two
  namespaces each got their own token back. `erase` with the provider's own rules leaves
  Gitea's refresh token behind; an `erase` naming the host `refresh_token.<host>` (Gitea)
  or `oauth-refresh-token.<host>` (GitLab) removes it.
- **A quiet `erase` exits 0 when there is nothing to erase** and exits 255 with
  `fatal: Access to the path '…' is denied.` when the store refuses, leaving the entry in
  place; so exit 0 from each erase means none is left. Measured 2026-12-17 with the
  bundled GCM 3.0.1 on macOS 27.2, generic provider, plaintext store in a temporary
  folder made read-only for the refused case. The Keychain store was not run (the real
  Keychain is off limits to probes); read in the GCM 3.0.1 source instead:
  `src/Core/Interop/MacOS/MacOSKeychain.cs` `Remove` returns `false` on
  `errSecItemNotFound` and throws on any other search or delete error, and
  `src/Core/GenericHostProvider.cs` `EraseCredentialAsync` only traces `No credential was
  erased.` when `Remove` is `false`.
- **A quiet `get`** (`GCM_INTERACTIVE=never`, `GIT_TERMINAL_PROMPT=0`) with nothing it can
  use exits 255 with `fatal: Cannot prompt because user interactivity has been
  disabled.`; with the server down GitLab still hands back its stored token, while a
  refresh-only Gitea namespace exits 255 with `fatal: Connection refused`.
- **Where it reads settings.** It runs `git` from `PATH` (none: it aborts and leaves a
  `core` file in its folder), reads the global file named by `GIT_CONFIG_GLOBAL` and the
  config of the repository it runs in, and without `GCM_PROVIDER` it probes the host and
  writes `provider = generic` into that global file. It wrote nothing under `HOME`.
- **On macOS the shipped binary** (osx-arm64 tarball: the executable, four dylibs and
  `NOTICE`, 52 MB unpacked, signed by Microsoft) printed `3.0.1+4e8a96b…` for `--version`
  and did a plaintext-store `store`/`get`/`erase` under a sandbox that blocks
  `/usr/bin/security` and the Keychain.
- Measured 2026-10-12 in a Docker Linux container (GCM 3.0.1 linux-arm64, no network,
  fake GitLab and Gitea servers on 127.0.0.1, a fake `xdg-open` that follows the URL with
  curl) and, for the last point, on macOS 27.0.
- **On macOS it opens the browser with `/usr/bin/open` by absolute path** (.NET's
  shell-execute, dotnet/runtime `Process.OSX.cs` `GetPathToOpenFile`), so an `open` on
  `PATH` never sees the URL, and a failed start of `/usr/bin/open` ends the sign-in
  (GCM `OAuthAuthentication.cs:177-192` does not catch it). Run under `sandbox-exec` with
  `(deny lsopen) (deny appleevent-send)` and the `com.apple.coreservices.*`,
  `com.apple.lsd.*`, `com.apple.runningboard*` and `com.apple.ae*` mach lookups denied,
  `open` starts but opens nothing (`open -g -j -a Calculator.app` failed with
  `kLSNoExecutableErr`, no Calculator process), while GCM keeps waiting on its loopback
  port and reads and writes the Keychain normally.
- **Against a real Gitea 1.24.6 and Forgejo 11.0.16** (Docker, `http://127.0.0.1:3000`,
  a throwaway user), the sign-in `get` used the servers' built-in GCM client with a
  random loopback port and finished once a headless Chrome signed in and pressed *Grant*;
  the macOS Keychain then held only `<namespace>:http://refresh_token.127.0.0.1:3000`
  (account `OAUTH_USER`), no access-token item; a quiet `get` minted a token from it; the
  erase of the host `refresh_token.<host>` removed it. Through a Koloft dev build the
  same sign-in, a pull, a push and Koloft's own fetch reached the private repository
  (`git-upload-pack` and `git-receive-pack` 200 after one 401 challenge each), with the
  account's login as user name and the OAuth token as password, and removing the account
  left neither Keychain item. Measured 2026-10-13 on macOS 27.0 with the bundled GCM
  3.0.1.
## §51 Who-am-I, push access and commit address on GitLab, Gitea, Bitbucket and Azure DevOps

From each platform's API docs, read 2026-10-11; inferred, not checked against a real
server unless a line says so.

- **GitLab**: `GET /api/v4/user` with `Authorization: Bearer <token>` (a personal token
  or an OAuth token) gives `username`, `id`, `name` and, to the user themself,
  `commit_email`; an unknown or revoked token answers 401. `GET
  /api/v4/personal_access_tokens/self` lists a personal token's `scopes`. `GET
  /api/v4/projects/<url-encoded path>` gives `permissions.project_access.access_level`
  and `permissions.group_access.access_level`; 30 (Developer) or more can push. The
  private commit address is `<id>-<username>@users.noreply.<host>`.
- **Gitea / Forgejo / Codeberg**: `GET /api/v1/user` gives `login`, `id`, `full_name`;
  `GET /api/v1/version` gives `version` (Forgejo: `<forgejo>+gitea-<gitea>`); `GET
  /api/v1/repos/<owner>/<repo>` gives `permissions.push`; 401 for a bad token. The
  private commit address is `<login>@noreply.<domain>`, and from Gitea 1.26
  `<id>+<login>@noreply.<domain>`. Checked 2026-10-13 against a real Gitea 1.24.6 with an
  OAuth token: `/api/v1/user` named the user and `/api/v1/repos/<o>/<r>` gave
  `permissions.push`, so a Koloft dev build picked the only account that could push.
- **Bitbucket Cloud**: `GET https://api.bitbucket.org/2.0/user` gives `username`,
  `display_name`; `GET /2.0/user/emails` lists `email` with `is_primary`; `GET
  /2.0/user/permissions/repositories?q=repository.full_name="<ws>/<repo>"` gives
  `permission` (`read`, `write`, `admin`). No private commit address exists.
- **Azure DevOps**: a personal token goes as `Basic` with an empty user name. Without
  `X-TFS-FedAuthRedirect: Suppress` a bad token is redirected to a sign-in page (302 or
  203) instead of 401. `GET https://dev.azure.com/<org>/_apis/connectionData` names the
  signed-in user (`authenticatedUser.properties.Account.$value`). Which permission bit
  means "can push" is not checked, so Koloft only asks whether `GET
  .../<project>/_apis/git/repositories/<repo>` answers 200. No private commit address
  exists.

## §52 Real keys, real mouse and a real screen on a Mac nobody sits at

- **Keys and clicks from `CGEventPost` are real input.** Posted at the HID tap from JXA
  (`osascript -l JavaScript`, no compiler needed), ⌘P reached the app menu's accelerator,
  which a key sent into a hidden window does not (§7); a click on a Dock icon activated
  that app; a drag on a `-webkit-app-region: drag` spot moved the window. `CGEventPost`
  returns nothing and drops events silently unless the responsible process has
  Accessibility (`AXIsProcessTrusted()`). A drag moved the window with the mouse to within
  3 pt (160×87 for a 160×90 drag). Mouse events here carried click state 1.
- **A posted key's modifier flags stay held until an event without them is posted.**
  After a key-down and key-up both posted with the ⌘ flag, the next posted click on a
  Dock icon acted as a ⌘-click (it revealed the app in Finder instead of activating it),
  on macOS 26.6.2 and 27.0 alike; posting the key-up with no flags fixed it.
- **What the Dock and Notification Center draw can be read through Accessibility.** A
  Dock item's `AXStatusLabel` is its badge text ("1", or absent); `AXPosition`/`AXSize`
  come back as `AXValue`s whose `description` holds the numbers. Notification Center's
  banners are Accessibility elements of `com.apple.notificationcenterui`. An unpackaged
  build shows in the Dock as "Electron" and notifies as `com.github.Electron`.
- **Switching the input method from another process.** `TISEnableInputSource` on the
  input method and its mode, then `TISSelectInputSource`, makes the system report the
  new source at once, but a window that already has focus keeps typing through the old
  one; it picks the new one up when its app is activated again.
- **A Pinyin that starts cold lets the first keys through, then types them again.** The
  source ID reads `com.apple.inputmethod.SCIM.ITABC` as soon as `TISSelectInputSource`
  returns, but on a fresh clone Pinyin's process (`SCIM.app/…/SCIM_Extension.appex`) was
  not running before the switch, and first showed up around the click that activated
  the app again through the Dock; whether selecting alone starts it was not probed.
  Until the input method answers, keys posted into the focused Electron window arrive
  as plain keys (the letter's own keyCode, `isComposing` false) and xterm sends them to
  the pty; a moment later the input method composes the same keys again, so "nihao"
  came out "nihaonihao". Neither the source ID nor the process being up says it is
  ready: in one red case `SCIM_Extension` had been up 500 ms before the first key, the
  first four keys went through plain, and composing began 950 ms after the process
  started. Plain `pkill` did not stop the process; `pkill -9` did. With the process
  killed, the guest's disk cache dropped (`sudo purge`) and six `yes` processes running
  before each case, typing at once was red 6 of 6; a probe key followed by a wait until
  xterm shows a composition, then Esc (taken by the input method: it ends the
  composition with nothing sent) and Delete (erasing the probe if it had gone through
  plain) was green 6 of 6, and in all six the probe had gone through plain first.
  Killing the process without dropping the cache was red 1 of 6, then 0 of 10; adding
  the `yes` load, 0 of 6. The first Pinyin case of a whole-file run on a fresh clone,
  typing at once, was red 3 times within half an hour and green once an hour later, on
  the same commit; why the cold start was slow in those 3 was not probed. Measured
  2026-12-16, the tart base image above, Electron 43.9.1.
- **GitHub's `macos-latest` runner** (measured 2026-10-12, macOS 26.6.2, 1024×768
  display): SIP off; its system TCC.db already grants Accessibility to `/bin/bash`,
  `/usr/bin/osascript` and `/usr/libexec/sshd-keygen-wrapper` and Screen Recording to
  `/bin/bash`, so a workflow step can post events, read the Dock and run `screencapture`
  with no setup. It runs no Notification Center: usernoted logs "Error connection with
  NotificationCenter" (`com.apple.notificationcenterui.main` not found), and an app's
  `requestAuthorization` comes back `didGrant: 0 hasError: 1`, so no banner is ever
  drawn there.
- **A tart VM** (measured 2026-10-12, tart 2.40.1, `ghcr.io/cirruslabs/macos-golden-gate-vanilla`
  = macOS 27.0, 35 GB on disk, 1024×768): user `admin`/`admin`, logged in to a desktop
  at boot, `sudo` without a password, SSH on; SIP on; Notification Center running; no
  Node and no tart guest agent. Its system TCC.db can be read but not written from inside
  ("attempt to write a readonly database"), and screenshots fail ("could not create
  image from display"). With the VM stopped, the host can attach its `disk.img` (ASIF)
  with `diskutil image attach --noMount`, mount the volume named Data with
  `nobrowse,noowners` (no root needed), and insert rows into
  `Library/Application Support/com.apple.TCC/TCC.db`; after boot the guest honours them
  with SIP still on (`AXIsProcessTrusted()` true over SSH and under `launchctl asuser`,
  `screencapture` works). The rows that worked name `/usr/libexec/sshd-keygen-wrapper`,
  `/usr/libexec/sshd-session` and `/usr/bin/osascript`; which of them mattered was not
  separated. Before that, a booted clone held a row denying Accessibility to
  `sshd-keygen-wrapper`.
- **macOS 27 asks about screen capture from SSH.** A `screencapture` run over SSH raised
  a dialog '"com.apple.sshd-session" is requesting to bypass the system private window
  picker…' (Allow / Open System Settings) even with the TCC rows above; the capture
  itself was written. macOS keeps the record in
  `~/Library/Group Containers/group.com.apple.replayd/ScreenCaptureApprovals.plist`,
  keyed by `/usr/libexec/sshd-keygen-wrapper`, as a dict with
  `kScreenCaptureApprovalLastAlerted`, `kScreenCaptureApprovalLastUsed`,
  `kScreenCapturePrivacyHintDate` (30 days on), `kScreenCapturePrivacyHintPolicy`
  2592000 and `kScreenCaptureAlertableUsageCount`; a copy written to the stopped disk
  before boot was replaced when the user logged in (the group container was re-created).
  macOS 26.6.2 on GitHub's runner did not ask. Measured 2026-10-12; on that day a real
  click on Allow closed the dialog and later captures raised it again.
- **The screen-capture dialog may be drawn late, stays until answered, and is skipped when
  the record is already on file** (measured 2026-10-30, macOS 27.0 26A428, same tart base
  image). The dialog is a `UserNotificationCenter` window; replayd writes the plist entry
  when it asks, and Allow leaves the entry unchanged. Unanswered, the dialog stays on
  screen and takes key focus: in two real-window runs the first three captures did not
  show it and the fourth did, so it landed in the middle of a later case, where it hid
  the banners and took the Pinyin keys. After Allow, 8 more captures over a minute raised
  nothing. On a fresh clone, the logged-in user (over SSH, before any capture) creating
  the group container folder and writing the entry with all five keys (last-alerted and
  last-used now, privacy-hint date 30 days on, policy 2592000, count 1) stopped the
  dialog: 18 captures, none asked, and containermanagerd adopted the folder (it added its
  metadata plist, the usage count kept rising). On a VM whose replayd had already asked,
  a hand-written entry was overwritten from replayd's memory within a capture.
- **Notifications from a dev build need a full ad-hoc signature.** The Electron.app in
  `node_modules` is only linker-signed (`Info.plist=not bound`, no sealed resources);
  its `requestAuthorization` failed at once (`didGrant: 0 hasError: 1`) and nothing was
  shown, on macOS 26.6.2 and 27.0 alike. After `codesign --force --deep --sign -` on the
  bundle, macOS 27 registered it and put up its own question as a banner
  ("“Electron” Notifications — Notifications may include alerts, sounds, and icon
  badges."). That banner has no Allow button element: Allow, Don't Allow and Close are
  named Accessibility actions on it (`Name:Allow\nTarget:0x0\nSelector:(null)`), and
  performing Allow answers it. Until it is answered the app's notifications are kept
  as "Denied" and its Dock badge is not drawn either; after Allow both appear. Measured
  2026-10-12 in the tart VM above.
- **A freshly re-signed bundle can be unknown to Notification Center until LaunchServices
  registers it again.** In some tart runs, every `requestAuthorization` from the bundle
  signed moments before came back `didGrant: 0 hasError: 1` while usernoted logged
  "Failed to find or validate client of identifier com.github.Electron": no question, no
  banner for the whole run, though the Dock badge was still drawn. `lsregister -f` on the
  bundle right after `codesign` gave `didGrant: 1 hasError: 0` and the question. Measured
  2026-10-30, macOS 27.0 26A428, Electron 43.8.1, in the tart VM above.
- **A file put on the clipboard by a short-lived `osascript` is sometimes not there when it
  returns.** Right after `osascript -e 'set the clipboard to (POSIX file "…")'` exited,
  Electron's `clipboard.availableFormats()` in the app was `[]` in 6 of 40 runs, and a
  real ⌘V 3 s later still pasted nothing (the paste event had no types); in the other 34
  it held `text/uri-list` and the paste carried the file as `image/png`. JXA's
  `NSPasteboard.generalPasteboard.writeObjects([NSURL])` from `osascript -l JavaScript`
  did the same in 1 of 40 though it returned `true`.
  Writing again until the app reads the file URL back, then pressing ⌘V, pasted every
  time. Why it comes up empty was not probed. Measured 2026-11-27, GitHub's
  `macos-26-arm64` runner (macOS 26.7.2), Electron 43.8.7, in `real-window.spec.ts`.
- **An app that crashes leaves "… quit unexpectedly" on screen, drawn late, over whatever
  is there next, until someone answers it.** On GitHub's runner the box (Reopen / Ignore /
  Report…) sat in the middle of the 1024×768 screen, where the next cases' Koloft window
  drew its Workbench page, and stayed through every later case; real clicks meant for the
  page landed on it. Its crash report reached `~/Library/Logs/DiagnosticReports` about
  40 s after the crash. `defaults write com.apple.CrashReporter DialogType none`, run
  before the crash, kept the box off while the report was still written: an Electron app
  with a window that called `process.abort()` showed the box 90 s later with the
  default and nothing with `none`, and both left an `Electron-*.ips`. Measured
  2026-12-07, GitHub's `macos-26-arm64` runner (macOS 26.7.2), Electron 43.8.7.

## §53 An SSH remote sent over https, and a server that refuses https

- **`url.<https>.insteadOf <ssh prefix>` from an included file rewrites every SSH
  spelling**: `git@<host>:o/r.git`, `<host>:o/r.git`, `ssh://git@<host>/o/r.git`,
  `ssh://git@<host>:22/o/r.git` and an ssh alias `git@<alias>:o/r.git` each need their
  own rule and each went to `<https base>/o/r.git`; `git@ssh.dev.azure.com:v3/<org>/<p>/`
  → `https://dev.azure.com/<org>/<p>/_git/` gave `…/_git/<repo>`. A `pushurl` is
  rewritten by the same rules. The remote's raw value (`git config --get
  remote.<n>.url`) stays as written, while `git remote -v` and `git remote get-url` print
  the rewritten https address. With the user's own `url."git@github.com:".insteadOf
  https://github.com/`, an https remote went over ssh; an included rule naming that
  remote's full address mapped to itself kept it on https (the longest match wins, and
  git rewrites once).
- **A server that refuses https** answers `info/refs` with 403 and a `text/plain` body;
  git prints the body as `remote: <text>` before `fatal: unable to access '<url>': The
  requested URL returned error: 403` and exits 128, for `ls-remote`, `fetch` and `push`
  alike. A real Gitea 1.24.6 with `[repository] DISABLE_HTTP_GIT = true` answered before
  asking for credentials with `Interacting with repositories by HTTP protocol is not
  allowed`. A real GitLab CE 19.4.2 with the admin setting "Enabled Git access protocols"
  = SSH only (`enabled_git_access_protocol=ssh`) answered a valid token, after the 401
  challenge, with `remote: Git access over HTTP is not allowed` and 403, for `ls-remote`
  and `push`; a wrong password there, as with https on, gave `remote: HTTP Basic: Access
  denied. …` and `fatal: Authentication failed for '<url>'` (401, no `returned error`
  line). A Koloft build picked that GitLab account for a repository with an `ssh://`
  remote, and its own fetch right after the pick showed the SSH-only note and the key
  offer.
- **`ssh -i <key> -o IdentitiesOnly=yes`** puts that key first; `IdentityFile` lines from
  the user's config for the host still follow it, and ssh's default key files are then
  left out. `ProxyJump` and the rest of the user's config still apply (`ssh -G`). So when
  the server does not know the key yet, ssh may go on and sign in with the user's own key:
  only the greeting's name (§48) tells whose key was taken. The real Gitea greeted a
  registered key with `Hi there, <login>! You've successfully authenticated with the key
  named <title>, but Gitea does not provide shell access.` and exit 0, and refused an
  unknown one with `Permission denied (publickey).` and exit 255. `core.sshCommand = "ssh
  -i '<key>' -o IdentitiesOnly=yes"` in an included file carried a fetch and a push, on
  that Gitea and, with the key Koloft made added through GitLab's API, on that GitLab.
- **`GIT_SSH_COMMAND` in the environment wins over `core.sshCommand`**: with both set,
  `git fetch` ran only the environment's (git 2.54, 2026-12-31). So a run that sets it, to
  add `-o BatchMode=yes`, has to start from the repository's own `core.sshCommand`.
- **`git fetch` hands `GIT_SSH_COMMAND`, and `-c core.sshCommand=…` too, on to the
  submodules it fetches by itself**, where both beat the submodule's own setting. With
  only `core.sshCommand` in the parent's config, the submodule was fetched with plain
  `ssh`. (2027-01-01, Apple git 2.54, `ssh://` remotes and a stand-in `ssh`.)
- **Without `BatchMode=yes`, ssh with no terminal does not wait for an answer, but it sends
  empty passwords.** To an sshd that takes passwords, with a key it refused or one whose
  passphrase was not given, `git ls-remote` ended by itself after 7 s with `Permission
  denied, please try again.`; a host key not known yet ended it at once. (2027-01-01,
  OpenSSH_10.6p1 on macOS 27.3, started in a session of its own with no stdin,
  `SSH_ASKPASS_REQUIRE=never`; sshd of Debian bookworm in Docker.)
- Measured 2026-10-13 with Apple git 2.54 and OpenSSH 10.3p1 on macOS 27.0, a temp
  `HOME`, a 403 stub on 127.0.0.1, and a Gitea 1.24.6 and a GitLab CE 19.4.2 in Docker with
  throwaway users and keys.

## §54 One included git config from the environment, on old git

- **`GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_n` is ignored before git 2.31**: 2.13.7, 2.24.4 and
  2.30.6 read nothing from it, silently; 2.43.0 does.
- **`GIT_CONFIG_PARAMETERS="'include.path=<abs path>'"`** (the old one-quote form) loaded
  the included file on 2.13.7, 2.24.4, 2.30.6 and 2.43.0 alike: an `includeIf
  "gitdir:<real .git>"` / `"gitdir:<real .git>/"` pair in it matched the main checkout,
  a subfolder and a linked worktree and no other repository; `credential.<url>.helper`
  from it answered `git credential fill`; `url.insteadOf` rewrote `ls-remote --get-url`;
  `user.email` showed; a `git -c alias.k='!git config …' k` child saw it too.
- **The two-part form `'include.path'='<path>'`** (git ≥ 2.31's own) makes 2.13.7, 2.24.4
  and 2.30.6 stop with `error: bogus format in GIT_CONFIG_PARAMETERS` / `fatal: unable to
  parse command-line config` — every git command fails. 2.43.0 reads a value mixing both
  forms in either order, and when the user runs `git -c core.y=2 …` it passes our
  one-quote entry on to its children unchanged, with `'core.y'='2'` appended.
- **An appended entry keeps the user's own**: `'core.x=1' 'include.path=…'` gave both
  values on every version above.
- **Below 2.13** `includeIf` does not exist (git's release notes; not run here).
- `git rev-parse --git-common-dir` prints a path relative to the folder it ran in;
  `--path-format=absolute` came with git 2.31, so `cd` into it and `pwd -P` works on all
  of the above.
- Measured 2026-10-13 in Docker (alpine:3.6 git 2.13.7, alpine:3.11 git 2.24.4,
  alpine:3.13 git 2.30.6, ubuntu:24.04 git 2.43.0, linux/arm64), with a throwaway repo,
  worktree and helper script under a plain user's `HOME`. (debian:bullseye-slim's own
  security mirror answered 404 for git's packages that day, so Debian 11's 2.30.2 was not
  run; Alpine's 2.30.6 stands in for it.)

## §55 Git Credential Manager's plain-file store, moved to another machine

- **Layout**: with `GCM_CREDENTIAL_STORE=plaintext` and `GCM_PLAINTEXT_STORE_PATH=<dir>`,
  GCM 3.0.1 on macOS wrote `<dir>/<namespace>/<protocol>/<host>/<account>.credential`
  holding the secret on line 1, then `service=<protocol>://<host>` and
  `account=<account>`; for a Gitea refresh token the host folder is
  `refresh_token.<host>` and the account `OAUTH_USER` (as §50's Keychain item). Nothing
  reached the Keychain: it ran under a sandbox that denies `/usr/bin/security` and the
  Security server's mach services.
- **The folder copied to Linux works there**: GCM 3.0.1 `linux-arm64` with the same
  namespace and store path, `GCM_PROVIDER=generic`, `GCM_INTERACTIVE=never`, no `DISPLAY`
  or `WAYLAND_DISPLAY`, and a request carrying `wwwauth[]=Basic realm="Gitea"`, posted
  `grant_type=refresh_token` with the copied refresh token and Gitea's built-in client id
  to a stub's `/login/oauth/access_token`, printed the new access token with
  `username=OAUTH_USER`, exit 0, and wrote the new refresh token back into the same file.
- **Without libicu the Linux build aborts** (`Couldn't find a valid ICU package installed
  on the system`, exit 134, core dump) on a Debian 12 slim image;
  `DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1` in its environment makes it run.
- **Release assets of 3.0.1**: `gcm-linux-x64-3.0.1.tar.gz` 31.6 MB,
  `gcm-linux-arm64-3.0.1.tar.gz` 18.2 MB (44 MB unpacked: the executable, two
  `.so` files and `NOTICE`), `gcm-osx-x64` and `gcm-osx-arm64` tarballs, no musl build and
  no checksums file; the sha256 of each comes from the release API's asset `digest`, and
  the arm64 Linux download matched it.
- Measured 2026-10-13: the store on macOS 27.0 with the bundled GCM 3.0.1 (a `store` of a
  fake refresh token, the same code path a sign-in uses to save it), the `get` in Docker
  `node:22-bookworm-slim` (linux/arm64) with git 2.39.5 against a node stub.

## §56 Reaching the Mac from a container under colima

- Inside a colima container `host.docker.internal` (and `host.lima.internal`) resolve to
  `192.168.5.2`, and a server listening on the Mac's `127.0.0.1` answered there.
- Measured 2026-10-13, colima on macOS 27.0, `node:22-bookworm-slim`.

## §57 A folder's last-modified time on Linux and macOS

- **Adding, renaming or removing a file right inside a folder moves the folder's
  last-modified time.** So does creating a file inside a subfolder for that subfolder.
- **Writing into a file already there does not move its folder's time, and a change
  inside a subfolder does not reach the parent folder.** Watching a folder this way sees
  its own list of names change, nothing deeper.
- On Linux the folder's size stays `4096` through all of it; on macOS (APFS) the size
  changes with the number of entries (`96` → `128` → `96`).
- A missing path prints nothing to stdout from either `stat` dialect (§37).
- Measured 2026-10-11 with one script that ran the §37 `fp()` (`stat -c '%.9Y %s'`, falling
  back to `stat -f '%Fm %z'`) on a fresh folder after each step, one second apart: add a
  file, append to it, rename it, remove it, add a file in a subfolder. Run in a Docker
  `ubuntu:24.04` container (Linux 6.8.0, GNU coreutils) and on this Mac (macOS 27.0, BSD
  `stat`). Linux output: `start 1791720666.973637444 4096`, `add file 1791720667.980639518`,
  `edit file 1791720667.980639518` (unchanged), `rename 1791720670.010643717`,
  `remove 1791720671.024645823`, `add in sub 1791720671.024645823` (unchanged; the
  subfolder moved to `1791720672.028647913`).

## §58 sudo with no terminal, and an askpass helper

- **Without a controlling terminal, plain `sudo` fails at once**: `sudo: a terminal is
  required to read the password; either use the -S option to read from standard input or
  configure an askpass helper`, exit 1, even with `SUDO_ASKPASS` set. A Claude Code Bash
  tool call has no controlling terminal (`ps` shows `TTY ??`, its zsh leads a session of
  its own), so this is what a session's `sudo` meets.
- **`sudo -A` runs `$SUDO_ASKPASS` with no terminal either** and reads the password from
  its stdout, up to the newline. The helper gets the prompt as `$1` (`Password:` on macOS,
  `[sudo] password for <user>: ` on Debian), inherits the caller's environment (a variable
  set by the caller and `KOLOFT_AGENT_DIR` both arrived), and its `$PPID` is the sudo
  process, whose `ps -o args=` is the whole command (`/usr/bin/sudo -A -k true`). A helper
  that exits 1 printing nothing gives `sudo: no password was provided` and exit 1 at once.
- **No time limit while the helper waits**: a helper that answered after 400 s still let
  the command run; so did one that answered after 90 s under `Defaults passwd_timeout=1`.
  The Mac's man page also gives `passwd_timeout` a default of 0 (not measured on the Mac).
- **The 15-minute credential cache does not span Bash tool calls**: `timestamp_type` is
  `tty`, which with no terminal falls back to the parent process, so a second `sudo -A`
  from the same shell skips the helper, while one from a new shell (every Bash tool call)
  asks again.
- **Over ssh without `-t` it is the same**: `sudo -A` with the helper on the remote side
  ran the command; plain `sudo` failed with the terminal message.
- **A macOS system password dialog takes no posted input.** SecurityAgent's admin dialog
  (`do shell script … with administrator privileges`) ignored `CGEventPost` keys and
  Return, System Events `keystroke` stopped at the Automation consent dialog, reading its
  Accessibility tree hung, and `screencapture` did not draw it; the same `CGEventPost`
  answered an ordinary `display dialog`. So a password for an admin action reaches it only
  through a command line such as `sudo -A`.
- Measured 2026-10-15: on macOS 27.0.1 from a Koloft Claude Code tab (sudo 1.9.17p2, the
  helper exiting 1); sudo 1.9.13p3 in a Debian bookworm container and over ssh between two
  containers, with a test user's real password; the dialog in a tart 2.40.1 macOS 27.0 VM
  with SIP on and Accessibility granted (§52).

## §59 How busy a Mac is, and making work give way

- **Node's `os.freemem()` counts only free pages, which macOS keeps near zero.** With the
  machine roomy (memory pressure level 1, 61–65% free by `memory_pressure -Q`),
  `os.freemem()` read 0.25 GB of 16 GB while `vm_stat` free + inactive + speculative +
  purgeable came to 5.2 GB. So "free memory" for a busy check is read elsewhere.
- **`sysctl -n kern.memorystatus_vm_pressure_level` is the kernel's own verdict**: 1
  normal, 2 warning, 4 critical; one read takes about 2 ms. Holding more incompressible
  memory (random bytes, 512 MB a step, 1.5 s apart) kept it at 1 up to +4.0 GB
  (`kern.memorystatus_level` 64% → 58%); at +4.5 GB it went to 2 and the free level to
  36%, the compressor from 3.3 to 7.6 GB. The process exiting put it back at 1 and 62%.
- **Load averages on a busy night are far above the core count.** The `uptime` lines in
  this Mac's (10 cores: 4 performance, 6 efficiency) Claude Code transcripts of
  2026-10-14 to 10-19 read 1.3–15 on ordinary days and 70–200 on the nights it stalled;
  on 10-17, at load 154, free + inactive memory was still 2.5 GB.
- **`taskpolicy -b` keeps the foreground fast; `nice` does not.** With 40 CPU-bound node
  processes started next to a foreground node process, a fixed 230 ms piece of foreground
  work took 1785 ms at normal priority, 1828 ms with `nice -n 20`, 361 ms with
  `taskpolicy -c utility`, and 230–236 ms with `taskpolicy -b` — set at launch, by
  `taskpolicy -b -p <pid>` on running processes, or on a parent before it starts its
  children (they inherit it).
- **The cost falls on the work given way**: alone on an idle machine the same work took
  230–278 ms normally, 1330–1560 ms under `-b` (and under `-c background`), 231–277 ms
  under `-c utility`. `taskpolicy -B -p <pid>` lifts it at once (240 → 1323 → 257 ms on
  one running process).
- **A pty under `-b` still works, but stalls for seconds under load.** A `node -p` run in a
  node-pty zsh answered in 37 ms idle (plain, `-c utility`) and 95 ms under `-b -p`; with
  40 busy processes, 37 ms plain, 940 ms (worst 1182) under `-c utility`, 4453 ms (worst
  7696) under `-b`. `koloft session list` from a `-b` shell with 40 busy processes took
  258–531 ms. A hidden Electron 43.7.3 window loaded and ran script under `-b` (491 ms against
  176 ms).
- **A process's environment can be read after it leaves its parent, but not every
  process's.** `ps -axEww -o pid=,command=` over about 600 processes took 18 ms and showed
  the environment of 39; a node process started with `detached: true` from a parent that
  then exited (its parent became 1) still showed a variable set at its launch. `/bin/sleep`
  and the 7 Google Chrome processes Playwright started (`channel: 'chrome'`, which stay
  under the process that launched them, 931 MB in all) showed none.
- **A colima container is invisible from the Mac, and its VM keeps what it took.** colima's
  VM is one `com.apple.Virtualization.VirtualMachine` process under launchd (`docker info`:
  4 CPUs, 4 GB). A container that grew to its 1 GB limit (`tail /dev/zero`) was not in
  the Mac's `ps`; the VM process went from 142 MB to 1.45 GB resident and stayed there
  after the container was killed, while `free -m` inside the VM said 280 MB used.
- Measured 2026-10-19 on macOS 27.0 (Darwin 27.0.0), Apple silicon, 10 cores, 16 GB,
  Node 24.13.0, Google Chrome 155, colima with Docker, by scripts run from a Koloft Claude Code
  tab.
- **`taskpolicy -a <program>` puts the program above the ones it starts.** `ps -M` showed
  the main thread of `/usr/sbin/taskpolicy -a /bin/sh -c '/bin/sleep 3 & /bin/sleep 3 &
  wait'` at priority 46 and both `sleep` children at 31; without `-a` all three were at
  31. `taskpolicy` replaces itself with the program: the pid it was started with is the
  program's, and `ps -o comm=` names the program. It ran without sudo. Only the main
  thread moves: of the 11 threads of a `node` started that way 1 read 46 and 10 read
  31, and of the 33 of `codex app-server --stdio` 2 read 46 and 31 read 31.
- **A program it cannot find ends it with exit code 66**: `taskpolicy -a
  no-such-program` printed `taskpolicy: posix_spawn: No such file or directory`, where a
  shell's own `exec` of a missing command ends with 127.
- **`-a` works only at launch.** `taskpolicy -a -p <pid>` on a running `/bin/sleep`
  exited 0 and left it at 31. A program started with `-a` went 46 → 4 under `taskpolicy
  -b -p <pid>` and back to 46 under `-B -p`; nothing moved it to 31.
- **Under `-c utility`, `-a` lifts nothing, but its mark can still be read.** `ps -o pri=`
  of a program started with `taskpolicy -a` from inside a `-c utility` one read 20, the same
  as the program it started. `getpriority(6, <pid>)` (6 is `PRIO_DARWIN_ROLE`) read 2 for a
  program started with `-a` and 0 for what that one starts: at normal priority, under `-c
  utility` and under `-b` alike. (2026-12-27, macOS 27.2.)
- **A real agent started that way keeps the step, and what it starts does not get
  it.** Claude Code 2.1.322 started as `taskpolicy -a <claude>` in a python pty (a fake
  Messages API on localhost, a throwaway `CLAUDE_CONFIG_DIR`): its main thread read 46,
  the zsh of its Bash tool and the python that zsh ran read 31, and a `claude -p` that
  python started read 31. Codex 0.166.0's TUI started the same way read 46.
- All three measured 2026-11-11 on the same Mac (macOS 27.0, Darwin 27.0.0), by python
  scripts run from a Koloft Claude Code tab, one run each. Inferred, not checked: an
  agent whose command is a launcher that starts the real program as a child — the npm
  `codex` before 0.166.0 (CODEX§5) — has only the launcher lifted. Not run: the real
  `muse` and `agy`, so whether theirs is such a launcher is not known. Not probed: whether macOS
  lowers a `-a` program while its app is not frontmost or the screen is locked.

- **`-b -p` moves only that process; what it starts afterwards starts lowered, and
  lifting it does not lift them.** `/bin/sh -c 'sleep A & sleep 3; sleep B & wait'`,
  priorities read with `ps -M`: after `taskpolicy -b -p <sh>` the shell read 4 and the
  already running `sleep A` stayed at 31; `sleep B`, started 3 s later, read 4. After
  `taskpolicy -B -p <sh>` the shell read 31 and `sleep B` still 4; `-B -p` on `sleep B`
  itself put it at 31.
- **A lowered shell that then `exec`s a program through `taskpolicy -a` leaves the
  program lowered.** `/bin/sh -c 'sleep 2; exec /usr/sbin/taskpolicy -a sleep N'`,
  lowered with `-b -p` during the first two seconds: after the `exec` the same pid ran
  `sleep N` at priority 4, not 46; `-B -p` then put it at 46.
- Both measured 2026-11-12 on the same Mac (macOS 27.0, Darwin 27.0.0), one run each, by
  a node script from a Koloft Claude Code tab; nothing but `sleep` was lowered.
- **The same holds for a standard user logged in over SSH.** In a tart VM of macOS 27.0
  (26A428, the `macos-golden-gate-vanilla` image), as a standard user made with
  `sysadminctl -addUser` (not an admin) logged in with ssh: a script that did `set --
  fakeagent --flag; [ -x /usr/sbin/taskpolicy ] && set -- /usr/sbin/taskpolicy -a "$@";
  exec "$@"`, `fakeagent` a shell script found only on `PATH`, ran as that script at 46
  and its two `sleep` children at 31. `taskpolicy -a /bin/sh -c 'exec /bin/sleep 20'`
  left the `sleep` at 46 (the step outlives an `exec`). `( exec nohup /usr/sbin/taskpolicy
  -a fakeserver ) </dev/null >log 2>&1 &` read 46 and, read from a new login after the
  first one ended (its parent now 1), still 46 with its child at 31. The image has no
  `setsid`, no `tmux`, and only the `python3` stub that asks for the developer tools.
  On this Mac, a python `pty.fork()` child that `execvp`s `/usr/sbin/taskpolicy -a /bin/sh
  -c '…'` read 46, its children 31 and the python 31. Measured 2026-11-13, one run each.
- Inferred, not checked: that macOS takes the memory of a `-b` process first when memory
  is short. Three short runs on 2026-11-11 saw its pages on the background queue twice
  and compressed no sooner than an unlowered process's once; no run was made under real
  memory pressure.
- **A thread that has just run reads below its priority for a moment.** `ps -M` shows the
  thread's current priority, which macOS lowers while it uses CPU and gives back within
  about a second once it stops; `nice` stays 0 the whole time. `ps -o pri` is no steadier:
  it prints the highest priority any thread of the process has at that moment
  (`distnoted`, main thread 31 and another at 37 under `ps -M`, printed 37). A `node`
  that spun for 300 ms beside 30 busy loops on a 30-core Mac read 22, 25, 29 and then 31
  under `ps -M`, 250 ms apart. A fake `codex app-server` that had just answered a Koloft
  tab, read while `vitest run` loaded the Mac, read 30 or 28 in 6 of 23 runs, and the
  one run that read again read 31 250 ms later. So a priority read right after a program
  did work is read again until it holds. Measured 2026-11-23 on macOS 27.2.1, Apple
  silicon, by node scripts from a Koloft Claude Code tab.

Koloft dependents: `aboveItsTools` in `src/main/agentLift.ts`, which starts every agent
program on this Mac through `taskpolicy -a`, and `ARGS_ABOVE_THEIR_TOOLS_ON_THE_MACHINE`
beside it, which does the same on a machine that has `/usr/sbin/taskpolicy` (§72 for one
that does not); `ResourceGuard` in
`src/main/resourceGuard.ts`, which while memory pressure stays at 4 lowers the tools of
the agent tabs nobody looks at with `-b -p`, never a process Koloft itself started, and
lifts by reading the process table again (ADR-0042).

## §60 Electron: is someone at the Mac

- **`powerMonitor.getSystemIdleState(seconds)` answers at once and asks for no
  permission.** It returns `active` when the keyboard or mouse was used within `seconds`
  (any app), `idle` after that, `locked` while the screen is locked, and `unknown` when it
  cannot tell. `powerMonitor.getSystemIdleTime()` gives the seconds since the last input
  (it read 71 while the person waited on a reply).
- **There is no "went idle" event.** `powerMonitor` emits `lock-screen` and
  `unlock-screen`, but nothing when input stops, so going idle is only seen by asking
  again later.
- Measured 2026-10-23 with Electron 43.7.3 on macOS 27.0 (Darwin 27.0.0), Apple silicon, by
  a script run under the repo's Electron from a Koloft Claude Code tab.
- **Injected input looks real inside Electron but not to the Mac.** CDP
  `Input.dispatchMouseEvent` / `Input.dispatchKeyEvent` and `webContents.sendInputEvent`
  on a hidden `BrowserWindow` fire `input-event` (`mouseMove`, `mouseDown`, `mouseWheel`,
  `keyDown`, `rawKeyDown`…) and DOM events with `isTrusted: true`, the same as a person's.
  With the Mac idle 15 s, 25 rounds of such input left `getSystemIdleTime()` at 17: it
  does not reset the Mac's idle time, which a person's input does. Measured 2026-10-25,
  Electron 43.8.1, macOS 27.0, a script under the repo's Electron.

## §61 Which gh knows the issues a pull request closes

2026-10-23, the official Linux release builds in Docker, `GH_TOKEN=fake gh pr list --repo
cli/cli --limit 1 --json number,closingIssuesReferences`:

- **gh 2.71.2** refuses before any network call: `Unknown JSON field:
  "closingIssuesReferences"`, then the list of fields it knows.
- **gh 2.72.0** takes the field and goes to GitHub (here `HTTP 401: Bad credentials`).

Koloft dependents: `listTodoPulls` in `src/plugins/todo/main/pulls.ts`, which lists again without the
field and says so; a remote workspace's pull requests are listed by that machine's gh.

## §62 Node `fs.rmSync` on a symbolic link to a folder

- **Node 24 refuses it without `recursive`.** `fs.rmSync(link, { force: true })`, where
  `link` is a symbolic link to a folder, throws `ERR_FS_EISDIR` ("Path is a directory") on
  Node 24.13.0; on Node 22.12.0 (the version CI ran then) it removes the link.
- **With `recursive: true` both remove only the link**: the folder it points to and its
  files stay.
- Measured 2026-10-26 with a scratch script: Node 24.13.0 on macOS 27.0, Node 22.12.0 in the
  `node:22.12.0-bookworm-slim` Docker image.

Koloft dependents: `installFakeRemote` in `test/e2e/helpers/remote.ts`, which a case may
call twice on one home, the second time over the link the first one made.

## §63 A command line typed into the user's own login shell: `VAR=x exec cmd` in fish

- **fish drops the variable.** `fish -c "A=1 exec fakecli"` ran `fakecli` with `A`
  empty. `A=1 fakecli` without `exec` got `A=1`.
- **`exec env A=1 cmd` passes it in fish, zsh and bash**, and the shell ends when `cmd`
  ends (a `; echo` after it never ran; the exit code was `cmd`'s).
- **`printf '\033…\007'` prints a real ESC and BEL in all three**, so a marker printed
  that way differs from its own echo on the typed line.
- Measured 2026-10-28 in the `debian:bookworm` Docker image: fish 3.6.0, zsh 5.9, the
  image's bash, `fakecli` a `/bin/sh` script printing `$A`.
- **`env -u A` takes `A` out of what `cmd` gets.** On this Mac, `/usr/bin/env -u PATH -u
  HOME A=1 /usr/bin/printenv A HOME PATH` printed `1` and nothing for `HOME` or `PATH`,
  and `env -u A A=1 printenv A` printed `1`: the assignment wins over the `-u` before it.
  Measured 2026-12-01, macOS 27.2's `/usr/bin/env` and GNU coreutils' in the e2e sshd image.
- **zsh's `exec name` runs a function or a `hash` entry called `name`; a program that
  starts `name` itself never does.** With `claude() { …; command claude --from-function
  "$@"; }` in `.zshrc`, `zsh -i -c 'exec claude --resume x'` ran the function, and `exec
  /usr/sbin/taskpolicy -a claude --resume x` ran the `claude` on `PATH` with `--resume x`
  alone; with `hash claude=/bin/echo` the first ran `/bin/echo`, the second the `claude`
  on `PATH`. An alias `claude="claude --from-alias"` was used by neither. bash ran the
  `claude` on `PATH` in all six. Measured 2026-11-11, this Mac's `/bin/zsh` and
  `/bin/bash`, a scratch `ZDOTDIR`; fish not run.

Koloft dependents: `signInToHome` in `src/main/terminalSignIn.ts`, which types a Codex or
Antigravity sign-in into the user's login shell with an account's environment, less the
variables that would sign it in as another account,
`MARK_OUTPUT_START` in `src/main/signInOutput.ts`, and `launchClaudeHere` in
`src/agents/claude/main/claudeLaunch.ts`, whose `exec /usr/sbin/taskpolicy -a claude …` (ADR-0042)
no longer runs a zsh function or `hash` entry named `claude`.

## §64 What a phone copy can be: a Markdown file in a hidden view, a diff on Discord's phone app

- **A hidden `WebContentsView` shows a `.md` file as plain text.** Loaded from a
  `file://` address, `document.contentType` was `text/markdown` and the body one
  `<pre>` holding the source: no heading, no table. The Workbench's Markdown layout
  comes from the renderer, so a picture of the file would show its raw source.
  Measured 2026-11-04, Electron 43.8.6, a script loading a `.md` with a heading, a
  table and a mermaid fence into a sandboxed view of its own session.
- **A ```` ```diff ```` code block shows no colours in Discord's phone app**: added and
  removed lines read the same. Seen by the owner on their phone, 2026-11-04, on a
  message the dev test bot posted; a picture with green and red rows was the look
  picked over an `ansi` block and a coloured square at the start of each line.

Koloft dependents: `markdownParts` (a Markdown copy goes as text) and `DIFF_LOOK` /
`diffCopy` (a diff copy goes as pictures) in `src/plugins/discord/main/phoneCopy.ts`.

## §65 The `electron` npm package loaded by plain Node

- **Loading it downloads the Electron binary when the binary is not there.** Under plain
  Node, `require('electron')` runs `node_modules/electron/index.js`, which exports the
  binary's path. When `path.txt` or the binary under `dist/` is missing, it first runs
  `install.js` (a download from GitHub's releases) with `spawnSync`, and throws `Electron
  failed to install correctly` if that fails. `npm ci` does not fetch the binary, so a
  fresh CI runner downloads it again in every vitest worker that loads the package; a
  GitHub 504 there failed whole unit test files (issue #1496).
- **`ELECTRON_OVERRIDE_DIST_PATH` skips it.** With the variable set, `index.js` returns
  that folder joined with `path.txt`'s text (or `electron`) without looking for the
  binary or downloading it.
- **A `resolve.alias` cannot do the same.** Vitest leaves `node_modules` packages to
  plain Node, so a package such as `electron-chrome-extensions` reaches the real
  `electron` through its own `require`, past any alias.
- Measured 2026-11-05, electron 43.8.6, vitest 5.0.5, macOS: with `path.txt` moved
  aside and `ELECTRON_MIRROR` pointing at a closed port, the whole unit suite failed 21
  files on `Downloading Electron binary...`; with the variable set in `test.env`, all of
  it passed and nothing downloaded. The third point is read from `index.js` and vitest's
  defaults, not checked.

Koloft dependents: `test.env` in `vitest.config.ts`, so no unit test needs the binary;
`electronPackage.test.ts` fails if that setting goes.

## §66 Web fonts and the terminal: `document.fonts` and xterm.js

- **`document.fonts.check()` answers `true` for a face that is not loaded.** Measured
  2026-11-10 (Electron 43.8.6, the hidden e2e window, Koloft's bundled JetBrainsMono
  Nerd Font faces declared by `@font-face` in `styles.css`): at `DOMContentLoaded`, with
  every face `unloaded`, `check('italic 400 13px "JetBrainsMono Nerd Font"')` was `true`,
  with and without system fonts after it in the list; 30 ms later, with the 700 italic
  face still `unloaded`, `check('italic 700 13px …')` was still `true`. So `check()`
  cannot tell whether a terminal may be measured yet.
- **`document.fonts.load(font)` resolves once the matching face is loaded**: in the same
  run, `load('italic 400 13px …')` resolved with that face `loaded` while the other
  italic face, not asked for, stayed `unloaded`.
- **xterm.js measures its cell size and draws glyphs with whatever face is ready at that
  moment, and does not look again when a web font finishes loading**: nothing in
  `@xterm/xterm` 6.1.0-beta.302 or `@xterm/addon-webgl` listens to `document.fonts`
  (read from their sources, not measured). Setting `fontFamily` or `fontSize` to a new
  value measures again; setting the value it already has does nothing.
- **Mermaid sizes each label box from its text as measured while it draws**, with
  `htmlLabels: false`, and does not redraw when a font arrives later (read from
  `mermaidRender.ts`'s settings, not measured).
- **Until a web font loads, a page lays out its text with the next font in the list**:
  the `--mono` list falls to Menlo on macOS (neither SF Mono nor JetBrains Mono is
  installed), whose glyphs are as wide as JetBrainsMono Nerd Font's within 0.3 %
  (`↑12 ⑂345 ●6` at bold 12 px: 79.30 px against 79.05 px, measured the same day).

Koloft dependents: `loadMonoFonts` in `src/renderer/src/monoFonts.ts`, which
`TerminalView` waits on before it builds a terminal and before it hands one a new font,
and which `mermaidRender` waits on before its first diagram.

## §67 Which ports a tab's processes listen on, on macOS and Linux

- **`lsof` needs `-a` to AND its selectors.** `lsof -p <pids> -iTCP -sTCP:LISTEN`
  without `-a` ORs them and lists every listening socket of the user; with `-a` it lists
  only those of the given pids. `-nP` keeps addresses and ports as numbers.
- **A process's environment shows who started it, even after it leaves its parent.** On
  macOS, `ps -A -E -ww -o pid= -o command=` appends each process's start-time environment
  (§59). On Linux, `/proc/<pid>/environ` holds it NUL-separated, and
  `grep -a -o -s -E 'KOLOFT_TAB_ID=[^[:cntrl:]]+' /proc/[0-9]*/environ` reads every one
  the user may read in one call. A server started with `nohup … &` (macOS) or
  `setsid nohup … &` (Linux), whose parent becomes pid 1, still carries the variable.
- **Linux without `lsof`.** The e2e sshd image (Debian) has no `lsof`. There, the socket
  inodes of a process are the `socket:[N]` links under `/proc/<pid>/fd`, and
  `/proc/net/tcp` and `/proc/net/tcp6` list each socket's inode (column 10), state
  (column 4, `0A` is listening) and local address (column 2, the port in hex after the
  last `:`).
- **macOS `awk` (the one-true-awk) refuses a `-v` value with a newline** (`newline in
  string`), so a list goes to awk on standard input.
- **Antigravity's `agy` itself listens on two 127.0.0.1 ports** (its own service), so
  a list of a session's servers leaves out the agent programs' own sockets.
- **Any variable carries the same way.** A process may carry a second one,
  `KOLOFT_HOLD_TAB`, naming the session tab it belongs to when `KOLOFT_TAB_ID` names
  something else (a remote Codex app-server, a Workbench shell); the scan reads both.
  Measured 2026-11-14 on macOS 27.0 and through the e2e fake remote: a
  `nohup python3 -m http.server … &` started in a Workbench shell carried the shell's
  `KOLOFT_HOLD_TAB` after the shell and Koloft quit, and the restarted Koloft's scan
  for the session listed it.
- Measured 2026-11-06 on macOS 27.0 (Darwin 27.0.0) and in `koloft-e2e-sshd` (Debian,
  as root, with and without `lsof` on `PATH`): three `python3 -m http.server` listeners
  started with two different `KOLOFT_TAB_ID` values, one through `nohup` (macOS) or
  `setsid nohup` (Linux); each tab's scan listed exactly its own ports (about 0.25 s on
  this Mac), a tab id no process carried listed none. The `agy` point is from
  `lsof -nP -iTCP -sTCP:LISTEN` on this Mac with a real `agy` tab open. The `-a` point
  was measured 2026-10-11 on this Mac (a shell's grandchild listener found, every
  listening socket of the user listed without `-a`); on 2026-11-06 only the `-a` form ran.
- **A tmux pane keeps the tab id its session started with.** A remote tab that a
  restarted Koloft attaches to an older tmux session has a new tab id, while every
  program in that session, and every server it started, still carries the first one.
  `tmux -L koloft list-panes -s -t '=<name>:' -F '#{pane_pid}'` prints the pane's pid;
  the `KOLOFT_TAB_ID` its descendants carry is that first id. Measured 2026-11-10 in
  `koloft-e2e-sshd` (Debian, tmux 3.3a, no `lsof`): a pane whose shell exported
  `KOLOFT_TAB_ID=pty-old-1`, one server still in the pane and one through
  `setsid nohup`; a scan for `pty-new-1` with the tmux name listed both, without it
  none, and a third server with another tab's id was never listed.
- **`ps -A -o pid= -o ppid= -o etime= -o time=` runs on both, in two time formats.**
  `etime` is `[[DD-]hh:]mm:ss` on both. `time` (CPU used) is `[DD-]hh:mm:ss` on Linux
  procps, whole seconds only, and `mm:ss.cc` on macOS, its minutes going past 59
  (`645:11.86`). Measured 2026-12-03 in `koloft-e2e-sshd` (Debian bookworm, procps) and
  on macOS 27.2.
- **What one look at a machine's tool shells, their programs and their listeners costs.**
  Measured 2026-12-03 as the remote heartbeat runs it (20 runs each): in
  `koloft-e2e-sshd` with 1,000 processes, 5 ms before and 7 ms after when no tool shell
  ran, 16 ms before and 28 ms after with three (one with 40 children, one a listening
  `python3 -m http.server`); with 300 processes 3 → 4 ms and 19 → 29 ms. On macOS 27.2
  (about 950 processes, with live Claude Code sessions holding tool shells) 108 → 211 ms;
  of the added time `ps -A` took 18 ms and `lsof -a -p <168 pids> -iTCP -sTCP:LISTEN`
  57 ms, and each extra process about 3–5 ms (one `wc -c` per shell had cost 100 ms
  more); with no tool shell found (about 900 processes, 30 runs) 31 → 39 ms, as only the
  marker lines are added and neither `ps -A` nor `lsof` runs. GNU `find` prints `-printf` text for `/proc/self/fd/1` named as a start point,
  which marks that the look ran; a `find` without `-printf` (BusyBox) is not probed. With
  `ps` moved off `PATH` in the same image, the `/proc` look still listed both tool shells
  and their output sizes, and printed no program of theirs.

Koloft dependents: `SESSION_PORTS_SH` in `src/main/sessionPorts.ts` (the Workbench `+`
menu's listening ports); `OWNING_TAB_ENV` in `src/main/owningTabEnv.ts`, set by
`ptyManager.ts` and `remote/launch.ts` (Workbench shells) and
`src/agents/codex/main/codexMachine.ts`; `TOOL_SHELLS_IN_FLIGHT` in
`src/agents/claude/main/machineToolShells.ts` (a remote tab's background commands).

## §68 The text of a selection: `Selection.toString()` against `Range.toString()`

Measured 2026-11-10 in headless Chrome 157 (Playwright, a page with a paragraph, a code
block whose language label and Copy button carry `user-select: none`, and a second
paragraph; one range from the first paragraph into the second, added to the selection):

- **`Range.toString()` joins every text node in the range, unselectable ones included,
  with nothing between blocks**: `wordstsCopyconst x = 1after`.
- **`Selection.toString()` of that same range leaves out the `user-select: none` text and
  puts line breaks between blocks**: `words\n\nconst x = 1\nafter`.

Koloft dependents: the ✎ comment on a rendered Markdown file (`PreviewViewer.tsx`) quotes
the selection's own text, and the rendered code block's chrome is `user-select: none`
(`previewViewer.css`); `md-comment.spec.ts` checks it in the app's Electron.

## §69 macOS: what a busy disk makes the main thread wait for

Measured 2026-11-11 on macOS 27.0 (Darwin 27.0.0, APFS), Apple silicon, 10 cores, memory
pressure level 1, load average 2–4. "Busy disk" below is two node processes that each, in
a loop, write 64 MB, `fsync`, read it back and delete it; no CPU load is added.

In a Node 24.13.0 script, timing a synchronous `fs.realpathSync` of a file three folders
below a folder D, once every 5 ms:

| what else the same process does | calls | longest | calls over 50 ms |
|---|---|---|---|
| nothing, idle disk | 447–461 | 0.14–0.25 ms | 0 |
| nothing, busy disk | 1225 | 36 ms | 0 |
| busy disk, and every 20 ms `fs.promises.writeFile` of a new file in D, then a rename onto a file in D (two runs) | 507, 508 | 338 ms, 366 ms | 9, 10 |
| busy disk, and the same write, but the new file is created in a sibling folder of D and renamed into D (one run) | 1239 | 1.7 ms | 0 |

- **So while a file is being created in a folder and the disk is busy, the first
  synchronous lookup through that folder waited with it**, though the create itself ran on
  the libuv pool. With the new file created in another folder the lookups did not wait;
  that run's one slow call was an asynchronous `fs.promises.realpath` (322 ms), off the
  main thread.
- **Which synchronous write is slow on a busy disk** (same script style, 42 rounds, 8 KB
  of text): creating a new file and writing it, 16 calls over 50 ms (longest 371 ms);
  writing into an existing empty file, 8 over 50 ms (371 ms); truncating and rewriting a
  file that already held 8 KB, 1 over 50 ms (314 ms); writing 8 KB in place with `r+` and
  no truncate, none (longest 6.6 ms); a rename onto an existing file, 1 over 50 ms
  (406 ms); unlink, none. With an idle disk none of them passed 13 ms.
- **In Koloft** (Electron 43.8.6, built app, hidden window, six tabs: two Claude, Codex,
  Muse, an Antigravity tab whose session never bound, and one remote Claude over the fake
  ssh; a click on the next session row and four keys about every 400 ms; every
  `fs.*Sync`, `fs.watch`, `FSWatcher.close` and `child_process` call in the main process
  timed; three rounds of 10 s idle then 10 s busy disk):
  - Switching and typing only, each background save's temp file next to its target in
    `userData`: 0 event-loop stalls of 50 ms or more idle, 36 busy (20 of them 150 ms or
    more, the longest 303 ms), each holding a slow synchronous call: 53
    `fs.realpathSync` of the workspace note under `userData` (longest 309 ms) and 2
    `fs.renameSync` (57 ms). With the temp files in a folder of their own: 1 stall
    (75 ms), `fs.realpathSync` at most 0.1 ms. In these runs `fs.watch(dir, { recursive:
    true })` took at most 0.3 ms and `FSWatcher.close` at most 16–25 ms, busy or idle.
  - Adding a process that creates and deletes small files in the two workspace folders
    (one every 15 ms, as an agent's build does) and a file save through Koloft about
    every 1.2 s, on the code before this section: 56 stalls of 50 ms or more (37 of
    150 ms or more, longest 437 ms) in 73 switches; slow calls were `fs.realpathSync`
    opening a file (41, longest 384 ms), `fs.openSync(…, 'wx')` of a save's temp file in
    the workspace (11, 403 ms), `fs.fsyncSync` (14, 261 ms), `fs.renameSync` into
    `userData` (2, 257 ms) and `fs.watch` of the workspace (2, 199 ms; 13 of them,
    longest 330 ms, in a run where the other calls were already off the main thread). A
    one-byte asynchronous `fs.write` to `/dev/null` through the libuv pool, every 50 ms,
    waited up to 384 ms (10 over 20 ms). After, in two runs: 1 stall each (247 ms and
    91 ms, each an `fs.statSync` of a folder: the first in `dirExistsSync`, the second
    the check `fileWatch.ts` makes before it reuses a kept watcher) in 100 and 121 switches, the pool write at
    most 23 ms and 9 ms, the save's `fs.renameSync` in the workspace at most 7 ms. Three
    rounds a run; the Mac's load average was 9–17 from other work, memory pressure
    level 1–2.
  - A settings save (`fs.writeFileSync` of a new `settings.json.tmp` in `userData`, 31
    of them in the busy 30 s): 19 over 50 ms, longest 315 ms.
- **The small files Koloft leaves for a waiting program stalled it too** (measured
  2027-01-01, macOS 27.3.1, Node 24.22.3, Koloft's own `AgentRequests` and `localNotice`
  bundled into a script, a 5 ms timer as the stall gauge, 8 s idle then twice 8 s of the
  busy disk above; load average 12–32 from other work). Six clients asking at once, each
  answer a new 2 KB file created and renamed synchronously: idle, 319 creates, the longest
  0.6 ms; busy, 430 creates, 70 over 16 ms, 22 of 50 ms or more, the longest 81 ms, and the
  timer came 50 ms or more late 22 times. A notice left every 100 ms: busy, 117 creates,
  100 over 16 ms, 17 of 50 ms or more, the longest 75 ms. With the same files created in
  `.koloft-writes` and moved into place through `fs.promises`, two runs of the answers and
  one of the notices: 806 answers and about 130 notices, the timer never over 10 ms late,
  and a client's wait unchanged (median 118–127 ms, before 102–136 ms).
- **`fs.rmSync` of a folder throws `ENOTEMPTY`, `force` or not, when the same process is
  creating a file in it through `fs.promises`**: 769 of 3000 tries (2027-01-01, Node
  24.22.3), none of 3000 with `maxRetries: 3`, none of 3000 with the folder renamed first.
- **What the busy disk did not slow in any of those runs**: `fs.statSync` and
  `fs.existsSync` (at most 0.2 ms but for the one above), `fs.writeFileSync` over a
  file already holding text (at most 18 ms), starting a child with `execFile` (at most
  14 ms).

Koloft dependents: `BackgroundFile` (`backgroundFile.ts`) creates each half-written file
in a `.koloft-writes` folder inside the target's folder and moves it into place off the
main thread; `fileWatch.ts` keeps a folder's watcher open after its last viewer leaves;
`fileEdit.ts` finds, reads, creates and flushes through `fs.promises`, and keeps only a
save's last check and its rename together on the main thread; `signalLog`
(`machineRoom.ts`) appends to and trims its log through `fs.promises`;
`writeWholeInBackground` (`backgroundFile.ts`) does the same as `BackgroundFile` for a
session's notices and for the answers to `koloft …` commands on this Mac, git sign-ins,
account picks and held Claude dialogs, and `landWhatIsOnItsWayNow` writes what is still on
its way when Koloft quits; `GitAccountService.stop` retries its `fs.rmSync`; `saveSettings`
writes `settings.json` through `BackgroundFile`; `watchDir` and the GitHub-counts and
git-freshness sweeps' "is the workspace folder still there" stat them through `fs.promises`.

## §70 Electron: the main process's JavaScript runs on the thread that takes the keys

- **While the main process's JavaScript is busy, no key press and no wheel turn reaches
  a window**, wherever the terminal behind it lives. Electron's own docs (Performance,
  "Blocking the main process", read 2026-11-12) say the main process "also houses the
  UI thread" and that blocking it freezes the whole app; Chromium's
  `render_widget_host_view_cocoa.mm` takes `keyEvent:` and `scrollWheel:` in the
  browser process's window view before handing them to the renderer, and an input
  method's text goes the same way. So moving node-pty out of the main process cannot
  keep typing or scrolling going while the main thread stalls: only a main thread that
  does not stall can.
- **What a throwaway Electron 43.8.6 app showed** (hidden window, a `cat` in a node-pty,
  the main process busy-waiting 1 s): node-pty loads in a `utilityProcess` — from a
  plain folder and from an `app.asar` with node-pty in `app.asar.unpacked` — and a
  `MessageChannelMain` port reaches the renderer's preload with context isolation on.
  Text the page itself wrote over that port came back from the pty with p99 1–8.8 ms
  during the stall (the same path through the main process: 980–990 ms), and the
  renderer drew 160 frames in that second. Keys and wheel turns sent through CDP's
  `Input.dispatchKeyEvent` / `Input.dispatchMouseEvent` reached the page only after
  the stall (keys p99 938–942 ms over two rounds, wheel p99 946 ms with 16 of 30
  arriving), but so did a plain `Runtime.evaluate` (896–899 ms): every CDP command
  waits for the main thread, so these numbers agree with the source above without
  proving it. Not measured: a real keyboard (it needs a focused window), and whether
  the frames drawn during the stall reach the screen.
- **The rest of that app**: the `utilityProcess`'s main thread read priority 47 under
  `ps -M` (the main process 46, both libuv pools 31). Killing it with SIGKILL gave the
  main process its `exit` event; a program in its pty died of the hangup, one that
  ignored SIGHUP lived on with parent 1, and a new fork started fine. Killing the main
  process with SIGKILL ended the `utilityProcess` too.
- **Timing the main thread from inside costs little and tells waiting from working.**
  In a hidden Electron 43.8.6 window (Node 24.22.1), a `setInterval` every 25 ms that
  reads `performance.now()` and `process.threadCpuUsage()` added 52–56 ms of process
  CPU per 10 s over three runs (every 10 ms: about 105 ms); the app alone used about
  10 ms. A 200 ms busy loop showed as a 203–213 ms gap with 197–200 ms of main-thread CPU, a 200 ms
  `Atomics.wait` as a 212–228 ms gap with under 1 ms of CPU, and 60 s with nothing
  to do showed no gap over 75 ms. `perf_hooks.monitorEventLoopDelay` at a 10 ms
  resolution, read every second, reported the wait but not the busy loop in one run.
- Measured 2026-11-12 on macOS 27.0 (Darwin 27.0.0), Apple silicon, 10 cores, with
  `NSApplicationActivationPolicyAccessory` and the window never shown, one or two runs
  each, from a Koloft Claude Code tab. Not probed: App Nap or timer coalescing on an
  app with a Dock icon whose window stays covered for long.
- **A worker thread can tell that the main thread is stuck, and `/usr/bin/sample` can
  say what it is in.** A timer on the main thread cannot report a stall until the stall
  is over. In a hidden Electron 43.8.7 app, the main thread bumped a number in a
  `SharedArrayBuffer` every 250 ms and woke a `worker_threads` worker that sat in
  `Atomics.wait` on it with a 1.5 s limit: 4 s of idling timed out no wait; a 9 s
  `Atomics.wait` and a 6 s busy loop on the main thread each timed the worker's wait
  out at 1.5 s. From the worker, `execFileSync('/usr/bin/sample', [pid, '1', '-file',
  f])` then took 1.4–2.3 s and wrote a 270–284 KB text file with every thread's native
  call stack while the main thread was still stuck. System frames in it are named
  (`-[NSApplication run]`, `__CFRunLoopRun`); Electron's own frames are not, as its
  framework ships stripped, and `sample` prints the nearest exported name instead. The
  app quit as usual with the worker still waiting. The same on a copy of that
  `Electron.app` signed ad hoc with the hardened runtime and the three entitlements the
  shipped app carries (`allow-jit`, `allow-unsigned-executable-memory`,
  `disable-library-validation`). Measured 2026-11-18 on macOS 27.2 (Darwin 27.2.0),
  Apple silicon, once each. Left alone for 5 minutes in that hidden app (accessory
  policy, no window), a 1 s timer on the main thread was never more than 5 ms late and
  a 5 s wait in the worker never timed out. A worker that never returns to its own
  event loop still gets `parentPort.postMessage` through to the main thread at once
  (Koloft's e2e, the same day). Run from a shell, `sample` also reads the installed,
  Developer ID signed and notarized Koloft 0.73.0 (the same day, once). Not probed: an
  app with a Dock icon whose window stays covered for hours, where App Nap might hold
  back the main thread's timers; what the watch sees when the Mac sleeps and wakes.

Koloft dependents: `mainThreadStalls.ts`, while a Koloft window has focus (so App Nap
and an idle Mac's battery are out of the picture), writes a line to `main-stalls.log` in
`userData` whenever the main thread took no new work for 75 ms or more, with how much
of that it spent on the CPU. Focus or not, `mainThreadStuckWorker.ts` asks the main
thread for a beat once a second with a message, so no timer on the main thread is
involved (inferred, not checked: App Nap holds back timers, not messages). When an ask
has had no answer for 5 s, it saves a `sample` of the process under `main-stuck/` in
`userData` while the main thread is still stuck (the newest ten are kept; if `sample`
fails or takes over 10 s, the file holds the reason). When the main thread takes work
again, a line in `main-stalls.log` says how long that ask waited and names the file,
and the next ask comes a minute later, so a main thread that sticks again and again is
sampled at most about once a minute.

## §71 1Password for Mac: which browsers its app lets the extension in

How established: read 2026-11-13 on 1Password for Mac 8.12.44, macOS 27.0 (Darwin
27.0.0), with `strings` on the host binary `1Password-BrowserSupport` (inside
`1Password Browser Helper.app`, under the app's `Contents/Library/LoginItems`) and on
`Contents/Frameworks/index.node`, plus `ps`, `pgrep` and the macOS unified log
(`log show`). 1Password was not opened, and its settings, data and own log files were
not read.

- **The extension talks to the app through a native messaging host.** 1Password puts a
  `com.1password.1password.json` host file in each browser's `NativeMessagingHosts`
  folder. Chrome's copy points at `1Password-BrowserSupport` and allows six extension
  origins, among them the store build (`aeblfdkhhhdcdjpifhhbdiojplfjncoa`) and the
  Nightly build (`gejiddohjgogedgjnonbofjigllpkmbf`). The host is started with the
  extension's origin as its one argument. In Chrome, the host's parent process is
  Chrome's main process, and it stays up for as long as Chrome does (`ps`).
- **The host checks the browser that started it before it talks to the app.** Its
  strings name `browser_verification/apple.rs` and messages such as "BrowserSupport was
  not part of the main browser's tree", "BrowserSupport spawned by misplaced
  intermediate process", "encountered unsupported browser, attempting to check for a
  helper", "browser was unsigned, rejecting it", "no possible browser subprocesses
  matched the users approval list" and "Browser process validation failed". Other early
  exits it names: "Settings file wasn't readable", "Settings file was invalid.",
  "failed to get path to grandparent process", "Couldn't find any running application,
  or failed to get its code signature".
- **A built-in list of 24 bundle ids from 7 makers** passes that check: Firefox (3),
  Vivaldi (2), Microsoft Edge (4), The Browser Company (Arc and Dia, 2), Perplexity Comet
  (1), Google Chrome (4) and Brave (8). Elsewhere in the binary sit 24 team ids in groups
  of the same sizes; that each bundle id is paired with its maker's team id is inferred
  from the counts, not checked. Safari (`com.apple.Safari` and two variants) is handled
  apart. `ai.koloft.app` is in neither binary (`grep -c` gives 0).
- **Any other browser must be on the user's own approval list.** The official page
  "Connect additional browsers to the 1Password app"
  (https://support.1password.com/additional-browsers/, read 2026-11-13) gives the way:
  Settings ▸ Browser ▸ Add Browser, then "choose a browser that's code signed by Apple
  in the Applications folder". The same page warns that a connected browser "will
  receive full access to the information saved in 1Password when the 1Password app is
  unlocked". The strings show each entry holds a bundle id and a
  code-signing requirement string ("requirements string from user settings was
  corrupt"); that the stored string is the app's designated requirement is inferred,
  not checked. Ways an addition is refused: "The selected application was signed in an
  unsupported way or may be missing a required identifier.", `NotInApplicationsDirectory`,
  `AppBundleIsSymlinked`, `AppBundleDoesNotExistOnDisk`, `UnableToGetMetadata`. Adding
  needs 1Password unlocked ("trusted browsers can only be added while unlocked"), an
  account that signs in with SSO needs biometrics on ("adding browsers with SSO
  authorization is not supported. Please enable biometrics"), an admin can push entries
  (`AdminDeployedBrowserProperties`) and custom browsers can be turned off
  ("custom-browsers-unavailable-alert").
- **A partner browser can be approved from the extension's side**:
  `TrustedBrowserAddReason::Partner`, "received request to add a (most likely) partner
  browser", "running browser is not signed by the expected team" and, in the host,
  "waiting for potential partner browser authorization from B5X". `Partner` is the only
  variant found. Which browsers count as partners, and whether an unknown browser is
  ever offered this way, is not probed.
- **A browser off both lists, as seen 2026-11-13 with Koloft 0.71.0** (the Developer
  ID-signed, notarized release in `/Applications`) and the 1Password
  Nightly extension installed in its Workbench browser: Koloft's main process starts
  `1Password-BrowserSupport chrome-extension://gejiddohjgogedgjnonbofjigllpkmbf/`
  (caught with `pgrep -P <Koloft pid>`), the same parent shape as Chrome. `log show`
  lists one such host every minute since Koloft's last launch; each is gone 25–30 ms
  after its first log line, which is about checking a code signature
  (`SecTrustEvaluateIfNecessary`; whose signature, not checked). That it exits because
  Koloft is on neither list is inferred, not checked: the other early exits above were
  not ruled out, since 1Password's own log files were not read. Not probed: whether Add Browser
  takes Koloft, and what the extension shows once the host stays up.

Koloft dependents: the Workbench browser's extensions (`extensionManager.ts`) reach
1Password only through the host above; how the extension library finds and starts a
host is §15.

## §72 Making work give way on a Linux machine, as the user logged in over SSH

How measured: 2026-11-13, a container of the e2e sshd image (Debian 12 bookworm) under
colima, whose VM runs Linux 6.8.0-117-generic (Ubuntu, `PREEMPT_DYNAMIC`), the container
pinned to 4 cores (`--cpuset-cpus 0-3`). The user `kuser` (uid 1001, no sudo) logged in
over ssh to the container's own sshd (PAM on) and ran a python script there. In it, an
"agent" ran on a pty and echoed each byte typed into it; 20 single keys 300 ms apart
measured the time from the write to the echo, and 4 times a fixed piece of work (230 ms
on the idle machine) was asked for. Its "tools" were busy-loop children it forked before
the measurement. One run per row, except where two are given.

- **Nothing makes a program go above another.** `nice -n -1 true` printed "nice: cannot
  set niceness: Permission denied"; `renice -n -1` on the user's own shell and
  `chrt -r 1 true` were refused; writing `-1` to `/proc/self/autogroup` failed with an
  I/O error. `/usr/sbin/taskpolicy` is macOS-only.
- **Lowering is one way.** `renice -n 10` on the user's own `sleep` worked;
  `renice -n 0` on it afterwards was refused (Permission denied). macOS's `taskpolicy -B -p`
  has no counterpart here.
- **A key reaches a busy machine's program at once anyway.** Key to echo, median /
  worst: idle 0.3 / 0.3 ms; with 16 busy tools at the agent's own nice 0.1 / 3.0 ms; with
  40, 0.1 / 3.0 ms. So the stall ADR-0042 guards against on macOS (two keys read
  together, §59) did not show.
- **Work the agent itself does is slowed, and lowering the tools gives it back.** The
  230 ms piece, 4 runs: 16 busy tools at nice 0 → 810–1210 ms; at nice 10 → 213–383 ms;
  at nice 19 → 214–228 ms; in a session of their own (`setsid`, autogroups on:
  `sched_autogroup_enabled` read 1) → 880–979 ms. With 40 busy tools: nice 0 →
  2499–3674 ms, nice 19 → 276–335 ms.
- Inferred, not checked: that `setsid` made no difference because a container's tasks sit
  in a cgroup of their own, and the kernel applies autogroups only to tasks in the root
  task group (`/proc/self/cgroup` read `0::/`, the container's own namespace). Not probed:
  a systemd host (where an SSH login sits in `user.slice`), a host whose
  `/etc/security/limits.conf` gives the user a `nice` limit, the path through tmux and
  Koloft's status relay (both at the agent's nice), and a real agent's redraw.

Koloft dependents: `ARGS_ABOVE_THEIR_TOOLS_ON_THE_MACHINE` in `src/main/agentLift.ts`
lifts an agent program only on a machine with `/usr/sbin/taskpolicy` (§59); on a Linux
machine it leaves the agent and its tools as they start.

## §73 The umask of `docker exec` under OrbStack

- **`docker exec` runs with umask 0000, whoever it runs as.** `docker exec -u kuser … sh -c
  umask` and the same as root both printed `0000`; a file written there came out `-rw-rw-rw-`.
  The container's own first process (`/proc/1/status`) and `docker run … sh -c umask` both
  read `0022`, and so did `ssh kuser@127.0.0.1 umask` from inside the container: an ssh
  login there gets 0022.
- **ssh refuses such a file as its config.** With `~/.ssh/config` at 0666 `ssh x true`
  stopped at "Bad owner or permissions on /home/kuser/.ssh/config"; at 0644 the same
  command went on to check the host key.
- Measured 2026-11-17: OrbStack (kernel `7.2.12-orbstack`), Docker Engine 29.8.2, on
  macOS 27.2.1; the `koloft-e2e-sshd` image (Debian 12, OpenSSH 9.2p1). Inferred, not
  checked: that colima's `docker exec` gave 0022, since the same e2e setup passed there
  until the move to OrbStack.

Koloft dependents: none in the app. Every `docker exec` in test/e2e/helpers/docker.ts goes
through `labExec`, which sets umask 022, the umask an ssh login there gets, before its
command. The `docker exec` calls remote-git-accounts.spec.ts makes itself (a port relay,
a `chown`, a `chmod`) write no file, and do not.

## §74 Reading another process's environment as the same user

- **macOS: the command line always, the environment unless the program is part of
  macOS.** `sysctl` `KERN_PROCARGS2` on a child process of the same user returned its
  arguments every time, and its environment for `node` (a marker variable and `HOME` were
  there) but not for `/bin/sleep` or `/bin/zsh`, whose environment part came back empty.
  `ps -E -ww`, `ps eww` and `ps -axEww` agreed: the marker showed for `node` and not for
  `sleep`. So one `ps -axEww` lists the environment of every same-user agent process
  (claude, codex and agy are not part of macOS). Measured 2026-11-21 on macOS 27.2 (Darwin
  27.2.0) with Python probes; that the split follows Apple's own signed binaries is
  inferred, not checked.
- **Linux: always.** As uid 1000 in a Debian container, `/proc/<pid>/environ` of a
  same-user child (`sleep`) held the marker. Measured 2026-11-21 in the
  `koloft-probe-muse-agy` Docker image.

Koloft dependents: what `KOLOFT_TAB_PASS` (`src/main/tabPass.ts`) stops and what it does
not, ADR-0052.

## §75 A remote tab's account file: what each way out of its script leaves

- **dash runs no EXIT trap when SIGHUP kills it.** On Debian 12's `/bin/sh` (dash
  0.5.12-2), `sh -c 'trap "touch f" EXIT; sleep 5' &` then `kill -HUP` ended with code 129
  and no `f`. With `trap "exit 129" HUP` added, the same signal left `f`. A cut ssh link,
  and quitting Koloft, end a tab's script with SIGHUP, so a `trap … EXIT` that deletes a
  file does nothing in exactly those cases.
- **The files land readable by the user alone.** Sent with `tar xmf` under `umask 077`
  (GNU tar 1.34, as the user), `stat` read `~/.koloft/tabs` 700, `<tab>.env` and the other
  data files 600, `<tab>.sh` 700, all owned by the user; `~/.koloft` was 755.
- **What each way out left while the tab script kept the account file on disk until tmux**
  (the e2e fakes and made-up keys, `grep -rl <key> ~/.koloft` on the machine): a start that
  failed before tmux — Antigravity with no agy and no curl to install it, Claude Code with
  tmux moved away, both exit 4 — left `<tab>.env` with the key, also after the tab closed;
  Koloft quit while the start still waited on the installer (a `curl` that never answered)
  left it too; an Antigravity tab reattached after Koloft reopened left one more per
  reopen. A Claude Code tab reattached after two reopens left none, since a reattach
  picks no account. A start that ran left none.
- **An Antigravity account signed in on the web, whose sign-in went as its own
  `<tab>.auth.json` deleted by `trap … EXIT`:** a start that failed before tmux (no agy,
  nothing to install it with, exit 4) left nothing, as the trap ran on that exit; Koloft
  quit while the start still waited on the installer left `<tab>.auth.json` holding the
  sign-in, as the SIGHUP skipped the trap (first bullet). Reattaching after a dropped link
  and after a reopen left nothing, and no process environment on the machine held the
  sign-in.
- Measured 2026-11-24 in the `koloft-e2e-sshd` Docker image (Debian 12, OpenSSH 9.2p1),
  reached through the lab's jump host by a dev build.

Koloft dependents: on a start, `tabScript` (`src/main/remote/launch.ts`) reads `<tab>.env`
into a shell variable and deletes it before the machine's setup, and writes it back
only just before it starts tmux, whose new session's script reads and deletes it at once
(a start that lands on a session already running deletes it itself, §78); sending a tab
deletes such files left over an hour ago whose tab has no script running.

## §76 A tmux server shows the command line of the client that started it

- **The server process keeps its first client's argv for as long as it lives.** In the
  `koloft-e2e-sshd` Docker image (Debian 12, tmux 3.3a), after
  `tmux -L koloft new-session -d -s k-x 'sh /root/.koloft/tabs/pty-first-1.sh run; sleep 60'`,
  `ps -A -o args=` listed the server as
  `tmux -L koloft new-session -d -s k-x sh /root/.koloft/tabs/pty-first-1.sh run; sleep 60`,
  next to the pane's own processes. Every later session on that socket runs under the same
  server, so its line still names the first tab after that tab's own script is gone.
- Measured 2026-11-29, one run.

Koloft dependents: the sweep run when a tab is sent (`SWEEP_FILES_NO_RUNNING_TAB_READS`,
`src/main/remote/launch.ts`) drops every `tmux` line from the process list before asking
whether a running process names a tab, so the tab that started the server is not kept
for good. The tab script, starting an agent afresh under a tmux name
(`removeReportsOfDeadAgentsUnder`, same file), drops them the same way before it asks
whether an earlier tab's agent still runs, so a dead agent's reports under that name are
removed even when its tab started the server.

## §77 An interactive zsh refuses `exit` while a job it started still runs

- **`cmd & exit 5` leaves the shell running with its code lost; `( cmd & ); exit 5` ends
  it with 5.** `/bin/zsh -f -i -c '<line>'` on a pty (Python `pty.fork`), macOS 27, zsh of
  the system: with `{ nohup sleep 2 >/dev/null 2>&1 & exit 5; }` the shell printed
  `you have running jobs.` and `warning: 1 jobs SIGHUPed`, and ended with 0, not 5. With
  the job started inside a subshell, `{ ( nohup sh -c "sleep 1; : > f" >/dev/null 2>&1 & ); exit 5; }`,
  it ended at once with 5 and `f` appeared a second later: the job is in no job table of
  the shell, and `nohup` keeps it alive past the pty's end.
- Measured 2026-11-30, one run of each.

Koloft dependents: `launchLine` (`src/main/remote/launch.ts`) types into a tab's
interactive login shell, and starts the ssh that clears a read ending from the machine
inside a subshell before its `exit`.

## §78 tmux: starting a session detached, then attaching, against `new-session -A`

- **A name already taken makes `new-session -d` exit 1 and start nothing.** tmux 3.3a
  (Debian 12) and 3.1c (Alpine 3.13): `new-session -d -s s1 …` a second time printed
  `duplicate session: s1` and exited 1. `-P -F '#{session_id}'` printed the new session's
  id (`$1`), and `has-session -t '$1'` still found it after `rename-session`.
- **A width or height of 0 is refused the same way.** tmux 3.3a: `new-session -d -x 0 -y 24`
  printed `width too small`, `-x 80 -y 0` `height too small`, each exiting 1 with no
  session, and `has-session -t '=<name>'` then exited 1. A pty set to `stty cols 0 rows 0`
  printed `0 0` for `stty size`.
- **With `-x <cols> -y <rows>` from the outer terminal's `stty size`, the program in a
  detached session starts at the client's size; without them at 80×24.** An outer python
  pty of 120×40, Koloft's `tmux.conf`, tmux 3.3a: a program that prints `stty size` at
  start and on SIGWINCH printed `40 120` once under `new-session -A -D` and under
  `new-session -d -x 120 -y 40` then `attach -d`, and `24 80` then `40 120` under a bare
  `new-session -d` then `attach -d`. Real Claude Code 2.1.336 (`"tui": "fullscreen"`) and
  agy 1.5.23 (Linux arm64, a made-up key, no network) saw `40 120` first under both the
  `-A` start and the `-d -x -y` start (agy two runs each, Claude Code six and seven), and
  `24 80` under the bare one. Under both, the client got one clear screen and one
  alternate-screen switch (Claude Code, three runs each), bytes that vary as much from run
  to run under one as between the two (Claude Code 3.1–3.6 KB under `-A`, 2.9–4.4 KB under
  `-d`; agy 2296 B every time), and the screen after 8 s was the same, line for line. Resizing the outer pty to
  100×30 then made the pane 100×30 under both. A second client started the same way
  detached the first under both (`-A -D`, and `attach -d`).
- **The detached session has no client for at most about 5 ms.** Twenty `new-session -d`
  then `attach -d` starts, `list-panes` and `list-clients` polled back to back: the client
  was there at the first poll that saw the pane in 19, one poll (5.2 ms) later in one. A
  frame sent through tmux while no client is attached is lost (`docs/claude-code-contract.md`
  §12), but Claude Code's first status frame comes 0.8 s or more after its start (the same
  section).
- Measured 2026-12-03 in Docker (the `koloft-e2e-sshd` and `koloft-e2e-sshd-oldgit`
  images, `--network none`), one run per line unless a count is given.

Koloft dependents: on a start, `tabScript` (`src/main/remote/launch.ts`) starts the
agent's tmux session with `new-session -d -P` at the size `stty size` gives (none when
either number is 0), then attaches with `attach -d` to the id that printed; when that
start exits non-zero, it deletes the tab's account and pass files, and attaches to the
session of that name only when `has-session` finds one running, whose script will never
read those files; otherwise it ends with the error tmux printed.

## §79 Ctrl-C or Ctrl-\ in an interactive zsh drops the rest of the typed line

- **A foreground command killed by Ctrl-C or Ctrl-\ ends the whole `a; b; c` line in
  zsh, not in bash.** On a pty (Python `pty.fork`), `zsh -i` and `bash -i` of the
  system, the line `<installer that sleeps>; [ -x <missing> ] && exit; printf '<OSC mark>'`
  was typed and the key sent a second later: bash went on and printed the mark, zsh
  printed nothing more.
- **Wrapping the command in `sh -c "trap 'exit 130' INT QUIT; <command>"` keeps the rest
  of the line in both.** The command still stops on the key (its own signal is not
  trapped), and `sh` then ends by `exit`, not by the signal, so the shell runs on.
- Measured 2026-12-03, macOS 27.2.1, zsh 5.9, bash 3.2.57, one run of each of the eight.

Koloft dependents: `installThen` (`src/main/toolInstall.ts`) runs an agent's
installer in the tab's shell and needs its end mark to print however the installer ends.

## §80 A process started in a removed folder pays for listing that folder's parent

- **Every lookup of the current folder from inside a removed one reads the whole parent
  folder, so its cost grows with the number of names in the parent.** `/bin/bash -c true`
  started from a removed folder (`cd d && rmdir d`) took 0.32–0.75 s when the parent was
  the user's `$TMPDIR` holding 232,365 names, 0.03–0.04 s when it was a folder of 60,000
  empty files, and 0.012–0.014 s when it was a fresh folder holding nothing else. A bare
  `ls -f "$TMPDIR"` took 0.34–0.63 s, the same as that penalty. Each `pwd -P` in such a
  shell pays it again; node started there pays it too (0.36–0.68 s against 0.03 s); a
  `cd /` before the start does not.
- **Under load it grows to seconds.** The Antigravity statusline wrapper run from a removed
  folder in that `$TMPDIR` (a `/bin/sh` that starts `/bin/bash`, which runs
  `pwd -P` before it starts node) took 1.0–1.6 s idle, 8.8 s on the first run of a cold cache, and 1.7–6.0 s
  next to a full `vitest run` and six `yes` processes; the same run from a removed folder in
  a fresh parent took 0.13–0.18 s under that load, like a run from a folder still there.
  The Claude Code wrapper measured the same (1.3–3.8 s against 0.14–0.17 s).
- Measured 2026-12-05, macOS 27.2.1, bash 3.2.57, Node 24.22.3, three to six runs of each.

Koloft dependents: the statusline tests that start a statusline from a removed folder
(`test/unit/statusline.test.ts`) remove a folder made inside a fresh parent of its own,
since the shared `$TMPDIR` of a developer machine holds hundreds of thousands of names.

## §81 macOS bash 3.2: a TERM trap that exits during `read -t` can leave the shell spinning for good

- **If a trap runs `exit` while `read -t N` waits, and the EXIT trap then takes longer than
  what is left of N, the shell never ends: it spins one CPU core at ~98% inside
  `_sigtramp`, and TERM no longer ends it (only SIGKILL does).** The `read`'s own timer
  still fires after the `read` is gone. A script of
  `trap 'sleep 2; rm -f "$t"' EXIT; trap 'exit 143' TERM; while :; do read -t 1 <> "$t"; done`
  (with `$t` a FIFO) given SIGTERM at a random moment: 10 of 10 stuck.
- **A TERM trap that only sets a flag does not end `read -t` early:** with
  `trap 'ended=1' TERM` the loop saw the flag only once `read -t 1` ran out, about 0.5 s
  after the TERM (2 runs). That never got stuck (0 of 10) but keeps the shell up to a
  second longer.
- **`sleep 1 & wait $!` in place of `read -t 1` has neither problem:** `wait` returns as
  soon as the trapped TERM comes, so the trap ran about 8 ms after it, and with the 2 s
  EXIT trap above 0 of 10 got stuck.
- **With a fast EXIT trap the `read -t` hang is rare, not gone.** Koloft's Claude Code ask
  hook as it was (`trap 'exit 143' TERM`, an EXIT trap of one `rm -f`, `read -t 1` on a
  FIFO) given SIGTERM at a random moment, eight at a time next to a running e2e suite: 2 of
  300 stuck with its folder kept, 1 of 300 with its folder removed first. `sample` of each
  stuck one showed only `_sigtramp`/`__sigreturn`; one left behind by a unit test ran for
  12 days. The hook waiting with `sleep 1 & wait`, under the same runs: 0 of 300 each way.
- **When the folder a `read -t 1 <> "$fifo"` redirects from is removed, the redirection
  fails at once,** so a loop around it no longer waits a second per turn: it spins at
  96–100% CPU (`sample`: `open` failing in a loop) until something else ends it.
- Measured 2026-12-07, macOS 27.2.1, `/bin/bash` 3.2.57, Node 24.22.3.

Koloft dependents: the Claude Code ask hook (`src/agents/claude/main/claudeHooks.ts`)
waits with `sleep 1 & wait`, not `read -t`, and leaves its loop once its folder is gone.

## §82 Vitest in a checkout whose path runs through a `.git` folder

- **A worktree placed under a `.git` folder fails part of the unit suite**: with the same
  commit and the same `node_modules`, a worktree at `<clone>/.git/local-verify/batch` ran
  439 files and failed 26 of them, each with `Cannot find module
  '/test/unit/setup/pollingFsWatch.ts'` (the vitest setup file), while a worktree of the
  same clone outside `.git` passed all 7,209 tests; the seven CI checks passed in both.
  That Vite's default `server.fs.deny` list (which holds `**/.git/**`) is the cause is
  inferred, not checked. (2026-12-07, vitest 5.1.2, vite 7.3.7, Node 24.22.3.)

Koloft dependents: `scripts/local-verify/home.mjs` keeps the merger's batch checkout in
`<repo>/.local-verify/batch`, beside the git folder, not inside it.

## §83 A tmux client redraws after a resize but sets neither its alternate screen nor its cursor and keypad keys again

- **A remote tab is a tmux client, and a resize brings back only part of its modes**: at
  attach the client sets `?1049h ?1h ESC=` (the alternate screen, application cursor keys,
  application keypad) and its mouse and paste modes. After a one-row shrink and the size
  put back (ADR-0007) it redraws the pane and sends its mouse modes and `?2004h` again,
  never `?1049h`, `?1h` or `ESC=`: a terminal that starts empty then holds the pane on the
  main screen, and arrow keys send other bytes than before. (2026-12-09, tmux 3.3a on the
  e2e Docker ssh lab image, a full-screen Claude Code and agy in the pane; every byte the
  Mac pty sent, in `b-pty.jsonl` of the LAN-control attach probe outside the repo, re-read
  2026-12-10.)
- **The attach itself sets them, whatever runs in the pane**: a plain `tmux attach` to a
  pane running only `sleep` writes `?1049h ?1h ESC=` before anything else, then clears
  the mouse and paste modes the pane has not asked for, and writes `?1l ESC>` and
  `?1049l` as it ends. (2026-12-11, tmux 3.3a on the e2e Docker ssh lab image, under
  `script` with `TERM=xterm-256color`.)

Koloft dependents: `TerminalModes` (`src/main/terminalModes.ts`) also keeps `ESC =` /
`ESC >`, which are not `?N` modes.

## §84 Signalling a process group from `sh`: only `kill -TERM -<pgid>` works in dash too

- **dash takes `kill -TERM -<pgid>` and refuses the other spellings**: on Debian, whose `sh`
  is dash, `kill -TERM -- -<pgid>` fails with `Illegal number: -` and
  `kill -s TERM -<pgid>` fails with `Illegal option -1`; `kill -TERM -<pgid>` signals the
  group. macOS `/bin/sh` (bash 3.2 as sh) takes `kill -TERM -<pgid>` the same way.
  (2026-12-10, the e2e Docker ssh lab image `koloft-e2e-sshd`, user `node`, and macOS
  27.2; each spelling run once against a `sleep` that led its own group.)
- **A group can hold only zombies, and `kill -0 -<pgid>` still answers yes**: in a
  container whose PID 1 never waits (the lab image run with `sleep` as its entrypoint), the
  program left when its group leader died (`perl` under Claude Code's tool shell) stays
  `Z <defunct>` in that group, and `kill -0 -<pgid>` succeeds for as long as it does. To
  ask whether anything in a group still runs, read `ps -A -o pgid= -o stat=` and skip
  `Z`. (2026-12-10, the same image, CC 2.1.345's tool shell, 2 runs.)

Koloft dependents: the script that stops a Claude Code background command
(`src/agents/claude/main/stopShell.ts`) runs on the Mac and over SSH.

## §85 The test app leaks WindowServer ports; running it in a macOS VM

- **Each launch of the e2e test app leaves about 3 ports in WindowServer, freed only at
  logout.** macOS 27.2, Electron 43.9.1: over one evening about 1,900 test-app launches
  grew WindowServer's port count by about 5,700, while hours with no test launch grew it
  by 6 to 20. When WindowServer reaches its port limit (305,834 on that Mac) macOS kills
  it with an `EXC_RESOURCE` port report, and the login session ends. (2026-12-10, a
  per-minute `top -l 1 -pid <WindowServer> -stats ports` against the list of processes
  connected to WindowServer; the kill read from launchd's log and the crash report.)
- **In a tart macOS VM the leak lands in the VM's own WindowServer.** While about 420
  tests ran in a VM, the host's WindowServer stayed within 27 ports; the VM's grew about
  2-3.5 per launch, and a VM that shuts down starts from zero. (2026-12-10/11, tart 2.x,
  guest `ghcr.io/cirruslabs/macos-golden-gate-vanilla` = macOS 27.2 26B123, counted
  before and after each batch in the guest.)
- **The guest's video driver leaks one object per Electron GPU process, and at 1,024
  every GPU-process exit stalls about 14 s.** Each Electron GPU helper opens an
  `AppleVideoToolboxParavirtualizationUserClient` that is not freed when it exits
  (`ioclasscount` grew 1 per launch); every launch took about 1.9 s while the count was
  1,023 or less and 15.3-15.4 s from 1,024 on, the time spent waiting for the GPU helper
  to exit (kernel log: "stalling for detach from
  AppleVideoToolboxParavirtualizationDriver"). `--disable-accelerated-video-decode` stops
  the leak (40 launches, count unchanged); `--disable-accelerated-video-encode` alone does
  not (40 launches, +40); GPU compositing stays on. A full e2e suite with the decode
  switch kept the count at 3 from start to end. (2026-12-11, the same guest, Electron
  43.9.1, a minimal hidden-window app and then the e2e suite.)
- **At most two macOS VMs run at once on one Mac.** A third `tart run` fails with "The
  number of VMs exceeds the system limit". (2026-12-11, three VMs started together.)
- **The guest cannot run Docker** (`kern.hv_support` is 0, so no VM inside it), and a
  container on the host's Docker could not open a connection to the guest, though the
  guest could reach the container. (2026-12-11, read with `sysctl` in the guest; three
  directions each tried once.)
- **What the guest needs before the e2e suite passes there.** No git until the Command
  Line Tools are installed (`softwareupdate -i` with the label `softwareupdate -l` lists,
  about 80 s). A 1024×768 screen is too short for some windows the suite sizes; 1920×1200
  (`tart set --display`) is enough. A `TMPDIR` shorter than the user's
  `getconf DARWIN_USER_TEMP_DIR` changes where a terminal line wraps, and one spec then
  misses its text. A folder shared with `tart run --dir=<name>:<path>` appears at
  `/Volumes/My Shared Files/<name>`. Over SSH, each connection is a process named
  `sshd-session`. (2026-12-11, the same guest, tart 2.43.0.)
- **The image's 50 GB disk leaves too little room to install the Command Line Tools
  during the guest's first minute, and `softwareupdate -i` exits 0 when the install
  fails.** A fresh clone has 10.4-10.6 GiB free at boot. For about a minute it dips to
  8.2-8.8 GiB (about 1.6 GiB taken and then given back on its own, plus a 1 GiB swap
  file a 4 GB VM makes under the first boot's load), then settles near 12 GiB. An install
  that started in the dip failed with `PKInstallErrorDomain Code=107` "There is not
  enough space available on "Macintosh HD" … An additional 144.9 MB is required" in
  `/var/log/install.log`; `softwareupdate -i` printed "Error installing updates." and
  exited 0. One that started after the dip, with about 12 GiB free, installed. With a
  file filling the disk to 1.9 GiB free, `softwareupdate -i` refuses before downloading,
  printing "Not enough free disk space: a total of 9.57 GB is required." on stderr; with
  9.0 GiB free the install worked. `tart set
  --disk-size` on the stopped clone grows it with nothing to do in the guest: at the
  next boot the system container is 54.1 GB for 60 and 74.1 GB for 80, with 39.9 GiB
  free at 80 (the Recovery partition stays at the end of the disk; `diskutil
  eraseVolume free free disk0s3` is refused outside the Recovery OS and is not needed).
  A clone set to 60 before its first boot, made through the e2e entry at 4096 MB,
  installed the tools and passed a spec, and then had 16.5 GiB free with the tools and
  one worktree's copy in it. `tart set --disk-size` can only grow a disk (its help).
  (2026-12-18, tart 2.43.0, guest macOS 27.2 26B123, Command Line Tools for Xcode 27.3;
  clones set to 4096 MB and 8 CPUs; 4 runs through the e2e entry on the 50 GB disk (3 failed), 2 with its steps
  typed over SSH, 2 through the entry on a grown disk and 3 with a filler file; `df -k /`
  and `sysctl vm.swapusage` read every 3 s.)
- **A shared file the host replaces stays "No such file" in the guest.** Once the guest
  has looked a path up, a host-side delete-and-write of that name (`npm run build`
  rewriting `out/`, an editor's save by rename) leaves the guest's name cache pointing at
  the old file: `ls` of the folder leaves the name out, opening it fails, and the test app
  starts blank: after one build, 175 of the 187 files under `out/` could not be opened,
  and every test failed at `waitBooted`. New names show at once. `purge` does not clear
  it. `kern.namecache_disabled=1` hides it, but setting it back to 0 brings the stale
  names back, and leaving it at 1 makes a spec file take about 1.9 times as long (2.4 →
  4.5 minutes). Unmounting and mounting the share again (`umount -f`, then
  `mount_virtiofs com.apple.virtio-fs.automount`) clears it, but breaks anything reading
  the share at the time; mounting the same tag a second time fails with "Resource busy".
  Copying the checkout into the guest's own disk with `/usr/bin/rsync` over SSH avoids it:
  about 15 s the first time and 3 s when little changed. (2026-12-11, the same guest,
  tart 2.43.0.)
- **`rsync -a src/ dst/` gives `dst` the modified time of `src`**, so a copy's folder
  time says when its worktree last changed on the host, not when the copy was last made
  or run. (2026-12-14, `/usr/bin/rsync` on macOS 27.2: a source folder dated 2020 left
  its copy dated 2020.)
- **`sudo mkdir -p a/b/c` leaves `a/b` owned by root, and rsync as the login user cannot
  write into it.** A worktree copy made at `<main copy>/.claude/worktrees/<name>` with only
  `<name>` handed to the login user left `.claude` and `.claude/worktrees` as `root:admin`;
  the next copy of the main checkout then failed with `.claude/.cc-writes/: mkpathat:
  Permission denied`; the same happened to `.local-verify` above the merge script's batch
  checkout (`.local-verify: utimensat: Permission denied`). rsync fixes the mode of a folder its user owns before writing into
  it, but not of one it does not own; `--exclude=/.claude` makes it leave that folder and
  everything under it alone, `--delete` included. (2026-12-17, read with `ls -l` in the
  guest after a failed `make-dmg.sh` run; the exclude checked with `/usr/bin/rsync` on
  macOS 27.2 against a folder made unwritable with `chflags uchg`.)
- **`--delete` leaves a file in the copy that an `--exclude` matches, but deletes one a
  sender-only rule (`--filter=-s <pattern>`) matches.** Old installers in a copy's
  `release/` stayed after `--exclude=/release/*` was added; with `--filter=-s
  /release/*` the same sync deleted them, kept `release/mac-arm64` (named by an
  `--include` before it) and left `test-results`, excluded with a plain `--exclude`,
  alone. (2026-12-18, `/usr/bin/rsync` on macOS 27.2, between two local folders and into
  the test VM.)
- **One worktree's copy in the guest takes about 1.2 GiB** (`node_modules` 1.0 GiB, `out`
  26 MB) of a 41 GiB data volume, so six copies of worktrees still on the host left 0.8
  GiB free and the next run could not start. (2026-12-14, `du` and `df` in the guest.)
- **A VM keeps the disk size it was made with, and `tart list`'s Size is not that size.**
  `tart list` and `tart get` report `Size`, the space the disk file takes on the host (45
  GB), beside `Disk`, the size the guest sees (50 GB, and empty while the VM runs). A VM in
  use since November, set from 50 to 60 while stopped, had a data volume of 50 GiB instead
  of 41 after its next boot. (2026-12-21, tart 2.43.0, guest macOS 27.2.)
- **An e2e run takes up to 2.6 GiB of the guest's disk for a moment, and about half of it
  is hidden from `du`.** 232 cases at 8 at a time (six remote-workspace spec files,
  `packaged-app`, `reload-recovery` and `browser-lifecycle`) moved the free space between
  12.8 and 10.2 GiB; 405 other cases took 2.0 GiB. When the test app crashes,
  `ReportCrash` has `coresymbolicationd` write Electron's symbols to
  `/System/Library/Caches/com.apple.coresymbolicationd/data`, each time as a new, larger
  file (258, 478, then 656 MB within 10 s), and the deleted ones stay open, 1.4 GB
  together, until the report is done. The file left behind was 731 MB after five crashes;
  after a boot it is gone. macOS's own disk-write reports in
  `/Library/Logs/DiagnosticReports` had it writing 8.6 GB in the 20 minutes before a run
  that ended with `ENOSPC`. The rest of the 2.6 GiB is mostly that file itself, the packed app
  (0.5 GiB) and the tests' home folders (0.1-0.4 GiB together). All runs in the VM
  together hold at most 1.5 times one run's tests, so up to about 4 GiB (scaled, not
  measured). A `du` of the usual folders also misses
  the 3.6 GiB macOS itself downloads into `/System/Library/AssetsV2` (language data 1.8
  GiB, fonts 1.0 GiB); with that folder counted, `du` and the volume's use were 0.4 GiB
  apart. (2026-12-21, guest macOS 27.2, 24 GB and 15 CPUs, Electron 43.9.1; `df`, `du` and
  `lsof +L1` in the guest every 2-3 s.)
- **One test at a time per 2 GB of the VM's memory leaves room on a 4 GB and an 8 GB VM
  too.** The same 188 cases from 20 spec files that open many web pages, extensions,
  tabs or a flood of terminal output (picked by what they do, not by a memory
  measurement), with 8 CPUs so the memory rule set the count:

  | VM memory | Tests at once | Result | Time | Lowest free memory | Most swap used |
  | --- | --- | --- | --- | --- | --- |
  | 4 GB | 2 | 188 passed, 0 retried | 12.9 min | 22 % | 0.2 GB |
  | 8 GB | 4 | 188 passed, 0 retried | 6.1 min | 54 % | none |
  | 24 GB (#3659, whole suite) | 8 | 2272 passed, 0 retried | 47.9 min | 79 % | — |

  Each test ran as fast on 4 GB as on 8 GB (2 × 12.9 ≈ 4 × 6.1 minutes), so the little
  swapping on 4 GB cost nothing. The first 6 minutes of a whole-suite run on 4 GB (54
  cases) passed with no retry, swapping up to 0.5 GB. macOS keeps nearly all of a small
  VM's memory in use whatever runs, so "used" memory does not compare across sizes;
  `memory_pressure -Q`'s free percentage does. (2026-12-17, tart 2.43.0, guest macOS 27.2
  26B123, Electron 43.9.1, a VM cloned for the measurement and sized with `tart set`;
  `memory_pressure -Q`, `sysctl vm.swapusage` and `vm_stat` read in the guest every 10 s.)
- **Once programs at normal priority fill the Mac's CPUs, a busy VM stops for up to half a
  minute at a time; the same programs under `taskpolicy -c utility` cost it nothing.** The
  VM's process runs at priority 31 like any other program (`ps -M`), a `-c utility` one at
  20. With 8 e2e cases at a time in the VM, one kind of work at a time was switched on on
  the Mac for 50 s, and a loop in the VM timed itself:

  | On the Mac | Mac's CPU idle | Longest stop in the VM |
  | --- | --- | --- |
  | nothing | 56-79 % | 1.6-1.9 s |
  | 29 busy loops | 0 % | 8.1 s, 20.1 s |
  | 29 busy loops, `-c utility` | 0 % | 1.8 s |
  | 29 busy loops, `-b` | 37 % | 1.7 s |
  | 14 busy loops | 12 % | 2.1 s |
  | new scripts started without pause (`syspolicyd` at 61 %) | 62-66 % | 1.7-1.8 s |
  | small files written and synced | 71 % | 2.0 s |
  | all unit tests, 29 workers | 12-14 % | 5.1 s, 5.5 s |
  | all unit tests, `-c utility` | 13 % | 2.1 s |

  Under `-c utility` the whole unit suite took 165 s beside the VM, against 148 s and 192 s
  without it, and passed; with 14 busy loops on the Mac as well it took 235 s and passed.
  Beside 29 busy loops, which leave a lowered program next to nothing, tests with short
  time limits went red (137 by the 13th minute, when it was stopped); the suite was not
  tried there at normal priority.
- **A VM that has just started is not slow by itself.** The 8 cases of
  `account-per-tab.spec.ts`, started as soon as a VM that was off answers SSH, three times
  each:

  | On the Mac meanwhile | Red | Slowest case | Longest stop in the VM |
  | --- | --- | --- | --- |
  | nothing | 0 of 24 | 16-17 s | 2.2-3.8 s |
  | all unit tests | 0 of 24 | 25-26 s | 2.9-3.7 s |
  | all unit tests, `-c utility` | 0 of 24 | 20-21 s | 2.5-4.0 s |
  | 14 busy loops and all unit tests | 6 of 16; the third run could not copy the checkout in, as SSH timed out | 66-96 s | 12-36 s |
  | 14 busy loops and all unit tests, the tests `-c utility` | 0 of 24 | 22-33 s | 3.9-4.9 s |
  | the same two again, started only once the VM had been idle for 5 readings: as they are | 18 of 24 | 114-198 s | 33-36 s |
  | … and with the tests `-c utility` | 0 of 24 | 24-33 s | 2.9-5.9 s |

  Two more runs of the last kind went red (6 and 8 of 8) while the unit tests of another
  checkout, not lowered, ran on the Mac. macOS's own work after a boot was down to 20 % of
  the VM's CPUs about 15 s after the boot. (Both measured 2026-12-27, a Mac with 30 cores,
  macOS 27.2, the VM with 15 CPUs and 24 GB; `top` and `sysctl vm.loadavg` read in the
  VM every 1-3 s.)

Koloft dependents: the e2e entry `scripts/e2e.mjs` and its VM (`scripts/e2e/vm.mjs`), the
unit test entry `scripts/unit-tests.mjs`, and the launch switches in
`test/e2e/helpers/env.ts`.

## §86 tar 8, node-gyp 13 and the oldest Node that builds node-pty

- **Only node-gyp 13.2.0 and later work with tar 8.** tar 8.0 removed Node streams and
  callbacks (each command returns a promise). node-gyp 12.4.0 pipes the downloaded headers
  into the stream `tar.extract()` used to return; node-gyp 13.2.0 is the first release
  that asks for `tar ^8.0.2` (`npm view`, and reading `lib/install.js` of 12.4.0).
- **node-gyp 13.2.0 does not load on Node 22.12.0.** `node-gyp install` throws
  `TypeError: Cannot read properties of undefined (reading 'bind')` from
  `undici/lib/interceptor/decompress.js` before any download; its undici 8 declares
  `node >=22.19.0`. On Node 22.22.2 and 24.22.3 the same command downloads and unpacks
  the Electron 43.9.1 headers, and on 22.22.2 `node-gyp rebuild` builds node-pty 1.1.0.
- **node-gyp 13 declares `^22.22.2 || ^24.15.0 || >=26.0.0`**, and so do the nopt, abbrev,
  proc-log and which it brings. Node 23, 24.0–24.14 and 25 were not tried.
- Measured 2026-12-12 on macOS 27.2 (arm64), each Node version run with
  `npx -p node@<version>`, node-gyp given a fresh `--devdir`.

Koloft dependents: `engines` in `package.json`, the Node version of
`.github/workflows/ci.yml` and `.github/workflows/real-window.yml`, and the `tar` and
`node-gyp` entries of `overrides`.

## §87 zsh runs nothing when an unquoted `*` or `?` sits in a `--name=value` word

- **zsh treats the whole word `--include=*.ts` as a file-name pattern.** No file is named
  like that, so with its default `nomatch` it prints `zsh:1: no matches found:
  --include=*.ts`, exits 1 and runs none of the command line. `/bin/zsh -c` and
  `/bin/zsh -lc` both do this; `/bin/bash -c`, `/bin/bash -lc` and `/bin/sh -c` pass the
  word on as it is and run the command. The same zsh error comes for `--include=src/*.ts`,
  `--include=a?b`, and `--include=\*.[ch]` (the `[ch]` class is a pattern of its own;
  `--include='*.[ch]'` runs).
- **A `*` or `?` inside a parameter expansion is not a file-name pattern:**
  `--code=$?`, `--out=${f%.*}.js` and `--name=${PWD##*/}` all ran.
- **What zsh lets through:** `--include='*.ts'`, `--include="*.ts"`, `--include=\*.ts`,
  `'--include=*.ts'`, `$'… --x=*.ts …'`, and the line `--include=*.ts` inside a
  here-document body, `<<EOF`, `<<'EOF'` or `<<\EOF` (all ran, the word arriving as
  `--include=*.ts`). `--include=\*.{ts,tsx}` brace-expands to `--include=*.ts
  --include=*.tsx`. A `case` pattern (`case $a in --repo=*)`) and the right side of
  `[[ $a == --x=* ]]` match text, not file names: both matched and ran.
- **Which agent's shell meets it on a Mac whose login shell is zsh:** Claude Code's Bash
  tool (the owner's sessions hit it 9 times on 2026-12-14 and 12-15), Codex's model
  commands (`/bin/zsh -lc`, the account's login shell, CODEX§12), and Antigravity's
  `run_command` (`$SHELL -c`, AGY§25). Where that shell is bash instead (Codex: the
  account's login shell; Antigravity on Linux: bash), the word runs.
- Measured 2026-12-15 on macOS 27.2 (arm64), zsh 5.9, bash 3.2, each line run through
  Node's `spawnSync` in a checkout with no file named `--include=…`.

Koloft dependents: `scripts/unquoted-globs.mjs`, run by `scripts/push-checks.mjs` before
every Claude Code Bash call, and before a Codex or Antigravity shell command that
`scripts/agent-hook.mjs` passes on to it.

## §88 A page screenshot carries the main display's colour profile

- **Without a forced profile, Electron draws in the main display's colour profile, and
  `page.screenshot()` returns those drawn colours, even from a hidden window.** After the
  main display's profile file (`/Library/ColorSync/Profiles/Displays/<display>.icc`) was
  rewritten, the same build and seeds gave screenshots in which every colour had moved:
  the CSS background `#161618` came out (22,22,23) before and (22,22,24) after, mid-greys
  by up to about 12 levels, and the accent `#ec9670` came out (223,156,116) with the new
  profile. No shape moved: every pixel of the new shot mapped to one single colour of the
  old one (165,322 of 165,322 on the Accounts page's top).
- **`--force-color-profile=srgb` on the command line makes the shot the CSS colours
  exactly**, whatever the display: `#161618`, `#34343a`, `#f3f1ee` and `#ec9670` read
  back as (22,22,24), (52,52,58), (243,241,238) and (236,150,112).
- Measured 2026-12-17 on macOS 27.2.1 (arm64), Electron 43.9.1, a 4K external display
  as the main one, with the `*-screens` e2e specs' shots compared pixel by pixel against
  their baselines and against each other.

Koloft dependents: `test/e2e/helpers/env.ts` launches every e2e app with the switch, so
the `*-screens` pixel baselines hold on any display.

## §89 macOS Local Network permission: which app it asks for, and what it remembers

- **While apps run, macOS tells them apart by the main executable's Mach-O `LC_UUID`.**
  Every app built from one Electron release ships the same main executable, so they share
  one UUID (Electron 43.9.1: `4C4C44EB-5555-3144-A17E-AE16F0BCFCE2`; Koloft 0.79.0's
  `Contents/MacOS/Koloft` carried it unchanged, signing does not touch it — `dwarfdump
  --uuid`, 2026-12-10). Apps sharing a UUID get one prompt between them; its title and
  text can be another app's, the answer can be stored under another app's bundle id, and
  an app whose own entry was never answered is then refused without a prompt:
  `connect()` to a LAN address fails with `EHOSTUNREACH`, again on every try. An app with
  the same bundle and only its UUID changed got its own prompt at once. Apple's TN3179
  warns of this. (2026-12-09, two macOS 27.2 (26B123) tart VMs joined by a private
  ethernet link no other machine was on, Electron 43.9.1 apps with hardened runtime,
  ad-hoc and self-made-certificate signed; read back from
  `/Library/Preferences/com.apple.networkextension.plist`.)
- **The stored answer is keyed by bundle id alone.** Each `NEPathRule` holds
  `SigningIdentifier` (the bundle id), whether it was answered and whether it was denied,
  with `DesignatedRequirement` empty — no UUID and no certificate. So an app replaced in
  place by a build with another UUID, same bundle id, is not asked again and keeps its
  Allow or Don't Allow, whether the UUID changes every build or stays fixed (24 runs, ad-hoc
  and self-made certificate). Upgrading from Electron's shared UUID to an app-own one:
  an app that had answered keeps its answer with no prompt; one that had never connected,
  or had been refused silently because another app with the shared UUID answered first,
  gets its own prompt once on its first LAN connection (seven fresh VMs, one per case,
  same date; rechecked 2026-12-10 with Koloft 0.80.0 packed with and without its own UUID,
  one fresh VM each for Allow, Don't Allow, and another Electron app allowed first).
  Two certificates signing one bundle id share the answer.
- **The prompt shows `NSLocalNetworkUsageDescription`** from the app's Info.plist under the
  title `Allow "<app file name>" to find devices on local networks?`; without the key it
  shows Apple's own sentence. After Allow the same process's next connection goes
  through; the answer survives a relaunch and a reboot. The permission covers outgoing
  connections and Bonjour from the app and every process it starts (a terminal's `ssh`
  counts as the app); accepting an incoming connection needs no permission. (Same VMs
  and date.)
- **A page's request, made by Electron's helper process, is judged as the app's** even
  though the helper executables keep Electron's own UUIDs: a renderer `fetch` to a LAN
  address from a Koloft whose main executable alone had its own UUID raised the prompt
  titled `Koloft` with Koloft's description, failed with `net::ERR_ADDRESS_UNREACHABLE`
  until Allow and reached the peer after it; after an earlier Allow or Don't Allow it
  raised no prompt and got that answer. Chromium also reports
  `net::ERR_INTERNET_DISCONNECTED`, and sends nothing, while the Mac has no default
  route. (2026-12-10, macOS 27.2 tart VMs on a private link, Koloft 0.80.0 packed
  unsigned with Electron 43.9.1, `fetch` run over `--remote-debugging-port`.)
- **Changing a byte of Electron's linker-signed main executable stops it starting**:
  macOS kills it (exit 137) until it is signed again; `codesign -s - -f` on that one file
  is enough for it to run. (2026-12-10, Electron 43.9.1, macOS 27.2, `--version`.)
- **electron-builder's distribution signing keeps the UUID afterPack wrote**: the release
  command (`electron-builder --mac --arm64 --dir -c.forceCodeSigning=true`) signed the
  app with hardened runtime, Apple's timestamp and the release entitlements after
  afterPack, the main executable kept the UUID of the unsigned pack, `codesign --verify
  --deep --strict` passed, and the app started; that build got its own prompt with its
  description on a fresh Mac, and after an older build's Allow it got none and connected.
  (2026-12-10, electron-builder 26.18.0, macOS 27.2 tart VMs, a self-made certificate
  named like a Developer ID one and trusted only in the signing VM; not notarized.)
- **Apple's linker writes a version-3 UUID** (the digit after the second dash is `3`):
  Electron 43.9.1's main and helper executables, every slice of `/usr/bin/true`, and a
  file `cc` linked on the spot. (2026-12-10, macOS 27.2, `dwarfdump --uuid`.)

Koloft dependents: `scripts/app-identity.cjs` gives the packed main executable a
version-5 UUID of its own, derived from Electron's UUID and the bundle id, before
electron-builder signs it; every pack and the release build refuse an app whose UUID is
not version 5 or whose Info.plist lacks the description.

## §90 macOS login Keychain: who reads an item without a prompt, and across an upgrade

All on a throwaway macOS 27.2 VM (tart, `macos-golden-gate-vanilla`), with random
31-byte fake values compared in place, never printed; each prompt was screenshotted, then
refused or its reader killed. Measured 2026-12-10.

- **An item an app writes itself, with no access object, trusts that app's designated
  requirement, and its partition is `teamid:<team>` when the app is signed with a team
  ID, `cdhash:<hash>` when it is not.** `security dump-keychain -a`: Git Credential
  Manager 3.0.1 (Developer ID, hardened runtime) storing a credential got one application
  (its own path, requirement `identifier … and anchor apple generic and … leaf[subject.OU]
  = <team>`) and `partition_id` `teamid:<team>`; an ad hoc signed Electron 43.9.1 app's
  `safeStorage` key got requirement `cdhash H"…"` and partition `cdhash:…`.
- **A newer build with the same identifier and team reads the older build's item with no
  prompt.** GCM 3.0.2 (same team, other code, so another cdhash) put in the same path read
  3.0.1's item in 1 s with the right bytes. The same 3.0.2 re-signed ad hoc waited on a
  "wants to use your confidential information" prompt, and so did `security
  find-generic-password -w` on that item. An ad hoc Electron app changed by one byte and
  re-signed was prompted for its own earlier `safeStorage` key.
- **Electron `safeStorage` (43.9.1): the async calls use the same Keychain item as the
  sync ones, named after the app name at the time.** `encryptStringAsync` made one
  `<name> Safe Storage` item (account `<name> Key`) whose `<name>` followed an
  `app.setName()` made before `ready`; the bytes it made (prefix `v10`) read back through
  both `decryptStringAsync` and `decryptString`. Run without that `setName`, the same app
  failed with `Error while decrypting the ciphertext provided to
  safeStorage.decryptStringAsync.`
- **A Developer ID signed Koloft, upgraded in place, opens the `safeStorage` key the
  release before it made, with no prompt.** Koloft 0.79.0 from its release DMG, with
  `--inspect`, ran the move of `src/main/accounts.ts` in its own main process: an entry
  added with `security add-generic-password` was sealed, read back and deleted, and a new
  start read it. 0.80.0 copied over the same path read it in 38 ms with the right bytes.
  The same 0.80.0 re-signed ad hoc waited on "Koloft wants to use your confidential
  information stored in "koloft Safe Storage"". Both releases have the `RunAsNode` and
  `EnableNodeCliInspectArguments` fuses on.
- **A packed Koloft's app name is its packed `package.json` `name`, `koloft`**: that file
  holds no `productName` (read from the installed app's `app.asar`), so `app.getName()`
  returned `koloft` and the key item is `koloft Safe Storage`; the beta script packs the
  name `koloft-beta`.
- **A refused prompt makes `safeStorage` throw; it does not make a new key.** With the
  prompt refused, `decryptStringAsync` rejected after ~9 s with `safeStorage.
  decryptStringAsync is temporarily unavailable. Please try again.`, and
  `encryptStringAsync` with `Error while encrypting the text provided to
  safeStorage.encryptStringAsync.`; the main thread was not held while the prompt was up.

Koloft dependents: `src/main/sealedSecrets.ts` and the move from the older items in
`src/main/accounts.ts` (ADR-0001).

## §91 Whether a process group still has a process, without reading the process list

- **`process.kill(-pgid, 0)` answers whether any process of that group is left, at the
  cost of one system call.** A group led by a child Node spawned with `detached: true`
  (so its pid is its group id) read "there" while its leader and a second member ran,
  still "there" once the leader was killed and reaped while the member lived, and `ESRCH`
  only once the member was killed too. A leader killed but not yet reaped (a zombie)
  still counts: the group read "there" in the same tick as the kill and `ESRCH` once
  Node's event loop had run and reaped it.
- **On macOS a group left with only zombies answers `EPERM`, not "there"**, while the
  zombie's own pid still answers "there" (`process.kill(pid, 0)` succeeds); both answer
  `ESRCH` once it is reaped. So for a group `EPERM` can mean "nothing left to signal",
  where for one pid it means "alive, but not yours to signal" (pid 1 asked by a plain
  user). 2026-12-26, macOS 27.2 arm64, a forked child that led its own group and was
  reaped four seconds after it ended.
- **A macOS sandbox that denies signals answers `EPERM` for a live pid outside it, and so
  does Codex's own sandbox.** Under `sandbox-exec` with `(deny signal)`, and under
  `codex sandbox` with no config (Codex CLI 0.177.3), `kill -0 <live pid>` in `/bin/bash`
  ended 1 with `kill: (<pid>) - Operation not permitted`. `/bin/ps` does not start in the
  first one, so the words of `kill` are what is left to tell a live process from an ended
  one there. 2026-12-26, macOS 27.2 arm64.
- **A group's id is not given to a new process while the group has any member**
  (POSIX: a process group ID is not reused until the group's lifetime ends), so a signal
  sent to `-pgid` while that check says "there" cannot reach a stranger.
- Measured 2026-12-17 on macOS 27.2.1 (arm64), Node 24.22.3, with a script that spawned
  and killed the processes and called `process.kill(…, 0)`.

Koloft dependents: `src/agents/codex/main/codexTransport.ts` waits for a stopping Codex
app-server's group with this check instead of reading the whole process list again, and
signals `-pgid` only while the check says the group is there. `pidAlive`
(`src/main/leftovers.ts`) and the scripts in the shim folder (`src/main/openShimScript.ts`)
take `EPERM` for one pid as alive.

## §92 Electron fuses on a packaged app

- **With `RunAsNode` off, `ELECTRON_RUN_AS_NODE=1` starts the app itself.** The binary
  ignores the variable and boots as usual, with the script path as one more argument; it
  does not fail, and the variable is still in `process.env`. Anything that still execs
  the app binary expecting plain Node — a script an older Koloft wrote, still run while
  that Koloft runs after an update replaced the bundle — starts a second copy of the app.
- **With `EnableNodeOptionsEnvironmentVariable` off, `NODE_OPTIONS` and
  `NODE_EXTRA_CA_CERTS` are taken out of the process environment at startup**, not only
  ignored: `process.env` no longer has them, and `/usr/bin/env` run from main sees
  neither. A value main writes back into `process.env` afterwards does reach the
  children it starts, and `tls.setDefaultCACertificates` (Node 24) puts extra roots back
  for main's own `https` and `fetch`; it throws on a PEM block it cannot decode
  (`bad base64 decode`). `/bin/launchctl getenv NAME` prints the value launchd hands to
  apps the Finder or Dock opens; a value only a terminal exported is gone for good.
- **No fuse shuts the Chromium switches that hand the app to another program.**
  `--gpu-launcher=<program>` and `--browser-subprocess-path=<program>` on a fused build
  started that program as Koloft's child; `--renderer-cmd-prefix` and
  `--utility-cmd-prefix` crashed the app (`Trace/BPT trap`) without running it, and
  `--remote-debugging-port` opened DevTools' port. `app.commandLine.removeSwitch(name)` in
  main's first lines, before `ready`, keeps every one of them from taking effect.
- **`EnableEmbeddedAsarIntegrityValidation` checks the archive header** (and the blocks it
  lists) against `ElectronAsarIntegrity` in `Info.plist`: bytes changed inside the header
  stop the app at once, bytes appended after the last file do not.
- **`OnlyLoadAppFromAsar`** makes the app refuse an `app` folder put where `app.asar`
  was; without it Electron 43 ran that folder's `main.js`.
- **`codesign` rewrites a Mach-O file's bytes**, so a digest taken before signing does
  not match the signed file; `codesign --deep -s -` on the app (what `@electron/fuses`'
  `resetAdHocDarwinSignature` runs) re-signs the frameworks and helper apps.
- Measured 2026-12-10 on macOS 27.2 with Electron 43.9.1 (Node 24.23.0), the fuses set by
  `@electron/fuses` 1.8.0 on a copy of `node_modules/electron` and on an
  `electron-builder --dir` build; the round-3 identity probes (2026-12-09, a tart VM)
  measured the same for the header and the debugging port.

## §93 `@electron/osx-sign`: an `ignore` given as an array is dropped

- **`signAsync({ ignore: [a, b] })` ignores nothing.** Its option check turns a single
  `ignore` (a function, string or RegExp) into a one-item list, and turns a list into
  `undefined`, so every file it walks is signed with `--force`, the listed ones too. A
  single function is kept and called with each file's absolute path.
- electron-builder hands a custom `sign` hook one `ignore` function (its own `.kext`,
  `Contents/PlugIns` and browser-download rules).
- Measured 2026-12-18 on macOS 27.2 with `@electron/osx-sign` 1.3.3 and electron-builder
  26.18.0: an `electron-builder --dir` build with a Developer ID identity and
  `DEBUG=electron-osx-sign*` logged `Signing...` for node-pty's `pty.node` and
  `spawn-helper` though the hook listed them in an array `ignore`, and no `Skipped...`
  line at all; their signed bytes then differed from the digests taken before.

## §94 OrbStack: a published port already taken on the Mac fails without a word

- **`docker run -p 127.0.0.1:<port>:22` exits 0 and `docker port` names the port, though
  another Mac program listens on it.** The container runs, nothing on the Mac leads to it,
  and a connection to the port reaches the other program (`ssh` said `Connection timed out
  during banner exchange`). Only `~/.orbstack/log/vmgr.log` says so: `failed to add
  forward … host: listen tcp4 127.0.0.1:<port>: bind: address already in use`.
- **A port Docker picks itself (`-p 127.0.0.1::22`) has the same fault.** It is picked
  inside OrbStack's Linux machine, from that machine's range (32768–60999), without a look
  at the Mac, whose own programs are given ports from 49152 up. So the port has to be
  picked on the Mac.
- Measured 2026-12-22 on macOS 27.2 with OrbStack 2.2.5 (Docker 29.8.2): a Node server
  held the port, then a container published it. The log had one such line at the moment of
  each of the five `ssh lab never came up` failures of the 2026-12-21 and 2026-12-22 runs.

## §95 What the terminal host relies on: xterm's snapshot, TLS with a shared key, Node's signals

- **`@xterm/addon-serialize` leaves the cursor right relative to the text it wrote, not at
  an absolute place.** Written into a terminal with as many, more or fewer rows, its output
  followed by the next text gave the same buffer as the original stream, 399 of 400 random
  streams at each of the three sizes (the odd one, the same at all three, differed in one
  line below the cursor). An absolute `CSI row;col H` added after it is right only when both terminals have the
  same number of rows: with fewer, the next text lands on the last line. It does not replay
  a sequence that was cut in the middle, nor modes such as focus reports; writing the modes
  between `ESC 7` and `ESC 8` keeps the cursor where the text left it.
- **`@xterm/headless` points `module` at a file that is not in the package**, so a bundler
  asked for the ES module has to be given `lib-headless/xterm-headless.mjs` by name.
- **`Terminal.resize()` replays or drops what is queued.** It first runs the write buffer's
  `flushSync`, which starts at the head of the batch again and stops at the first empty
  chunk. Called in a `write` callback after `a` and `b`, the screen held `a b a b`; with
  `write('')` queued ahead of more text, that text and its callbacks never came. So a
  resize is only safe once every `write` has called back and that callback has returned.
- **A headless xterm answers terminal queries** (`onData`), so with no window open it can
  answer for the terminal; with one open, both would answer.
- **TLS 1.2 with `ECDHE-PSK-CHACHA20-POLY1305` works between Electron's Node (BoringSSL)
  and plain Node (OpenSSL)** over a Unix socket: right key connects, wrong key fails the
  handshake on both sides with no application data, and a client that offers no PSK is
  refused. Both ends were pinned to 1.2; 1.3 was not tried.
- **`handshakeTimeout` on a Node TLS server only emits `tlsClientError`; it leaves the
  connection open** (Node 24.23.0: still open after 25 s with a 10 s limit). The listener has
  to destroy it.
- **A Unix socket path longer than 103 bytes is refused** (§3); listening or connecting by a
  bare name from inside the folder works for any folder.
- **`SIGUSR1` opens Node's inspector on a running process**, on a loopback port any
  program can use to run code in it. `node --disable-sigusr1` turns that off.
- Measured 2026-12-21 and 2026-12-22 on macOS 27.2 with Electron 43 and Node 24.23.0,
  `@xterm/headless` and `@xterm/addon-serialize` 0.15.0-beta.299, with scripts that ran both ends.

## §96 macOS "Allow in the Background", and how a logout reaches an Electron app

- **A child that outlives an app puts the app under System Settings ▸ General ▸ Login
  Items ▸ "Allow in the Background"**, with one notification the first time. Nothing in the
  app turns that notification off.
- **With the app's switch off, such a child gets SIGTERM 1–2 s after the app quits.** While
  the app is open, a child works as usual.
- **An app cannot read the switch.** `/var/db/com.apple.backgroundtaskmanagement/` holds
  `BackgroundItems-v<n>-<user UUID>.btm`, mode 0644, where the item `8192.<bundle id>` has a
  `disposition` of 11 with the switch on and 9 with it off. The mode is no help: from a
  signed app and from a shell inside it, listing the folder and opening the file both fail
  with `Operation not permitted`. A shell over ssh, which has Full Disk Access, reads it.
- **Shutdown, restart and logout fire `powerMonitor`'s `shutdown` 6–27 ms before
  `before-quit`; ⌘Q fires no `shutdown`.** A quit held for 3 s and then let through still
  let the logout finish.
- Measured 2026-12-21 on macOS 27.2 in a tart VM with a signed app on Electron 43.

## §97 Node's own `WebSocket` sends request headers; its type says it cannot

- **`new WebSocket(url, { headers: { authorization: 'Bearer <token>' } })` sends the
  header.** Node 24.23.0 (the `vendor/node` Koloft ships): a Codex app-server that refuses
  an upgrade without the right `Authorization` (CODEX§47) answered `initialize` on that
  connection, and refused the same call without `headers`.
- **`@types/node` gives that second argument as `string | string[] | WebSocketInit`, and
  in the main-process build `WebSocketInit` has no `headers`**, so the call does not
  typecheck as written.
- Measured 2026-12-23 on macOS 27.2.

## §98 A shell that outlives the program it `exec`s, in a terminal that may be killed

- **`set -m` before `( … ) &` gives the background part a process group of its own in
  `/bin/sh -c` on a terminal.** `/bin/sh -c 'set -m; ( trap "" HUP INT TERM; while kill -0
  $$; do sleep 1; done; … ) </dev/null >/dev/null 2>&1 & set +m; exec "$@"'` run as a pty's
  first process: the pty's pid stays the `exec`ed program's, and the part in brackets saw it
  end and acted 1–3 s later after the program exited by itself, after SIGHUP to it, and
  after SIGKILL to the pty's whole process group. `$$` there is the pid the program now has.
- **`kill -0` counts a zombie as alive**: the part in brackets saw the program end only once
  the pty's parent had reaped it (node-pty reaps at once).
- Measured 2026-12-23 on macOS 27.2 (`/bin/sh`), a Python pty in place of node-pty.

## §99 A program a script over ssh starts in the background just before it exits

- **`(setsid nohup node keeper.js … </dev/null >/dev/null 2>&1 &)` as the line before
  `exit 0` of a script Koloft runs on a machine over ssh never ran**: the file the program
  writes as its first act never appeared, and nothing it printed reached a file it was told
  to print to. The same line followed by a loop that waits, 0.1 s at a time, for that
  file before `exit 0` left it running for good, in a session of its own. The app-server
  started the same way a moment earlier lived, since the script then waited for its socket.
- Measured 2026-12-23 in the Docker SSH lab (Debian, OpenSSH, `/usr/bin/setsid`, node
  22.23), the script sent by Koloft's Codex tab launch.


## §100 Reading another process's environment

- **Linux**: `/proc/<pid>/environ` holds the environment a process started with, as
  NUL-separated `NAME=value`; `cat` by a process of the same user printed a stand-in
  `KOLOFT_TAB_PASS` of a background `sleep`. Measured 2026-12-22 in the Docker SSH lab
  (Debian, as `kuser`).
- **macOS**: there is no `/proc`. `ps -E -ww -o command= -p <pid>` prints a process's
  command line followed by its environment, space-separated, for a process of the same
  user: it printed a stand-in `KOLOFT_TAB_PASS` of the Codex CLI's own signed
  `codex app-server`. For `/bin/sleep`, a platform binary, it showed no variable. Measured 2026-12-22 on macOS 27.2, `/bin/ps`.

## §101 An ssh command does not end while what its script started still holds its output

- **Koloft's ssh exec of a tab's start script (stdin a pipe Koloft wrote one line to and
  closed) did not end for 10 s, until Koloft's run timeout killed it, though the script
  itself ended within a second**: the script had started a Codex app-server and its keeper
  in the background, each with its own `</dev/null` and output redirected, and both kept
  running. Which process still held the channel's output was not found. The same script
  run as `sh <script> start </dev/null >/dev/null 2>&1` inside that ssh command ended at
  once and left both running. A launch of the same script under `ssh -tt` ends with its
  shell.
- Measured 2026-12-23 in the Docker SSH lab (Debian, OpenSSH, `/usr/bin/setsid`, node
  22.23), real Codex 0.179.0 for Linux; three runs without the redirect, two with it.

## §102 Node does not keep an ignored SIGHUP it was started with

- **A `node` started from `(trap '' HUP; node <script> &)` dies at the first SIGHUP; a
  `sleep` started the same way lives on.** A script that sets `process.on('SIGHUP', …)`
  itself lives on. So a shell's `trap '' HUP` (and `nohup`) does not keep a node program
  alive once the login it was started from hangs up, on a machine without `setsid` to
  move it out of that session — macOS has none.
- Measured 2026-12-23 on macOS 27.2.1, node 24.22.3: each of the three started as above,
  then `kill -HUP` to its pid, alive checked 1 s later; one run. Seen first as a Codex
  keeper gone after a quit in the e2e test VM, whose fake remote machine is macOS.

## §103 curl and wget asking a web API with a token that no process list shows

- **curl takes the header from a config on stdin**: `printf 'header = "Authorization:
  Bearer %s"\n' "$tok" | curl -K - …` sent it (7.88.1 and Alpine 3.13's 7.79.1), with the
  token in no argument. `-w '%{http_code}'` prints the status, `000` and a non-zero exit
  when the server was not reached; without `-L` a 302 stays a 302.
- **GNU wget takes it from a settings file**: `header = Authorization: Bearer <tok>` in a
  file named by `WGETRC` was sent (1.21.3). `-q -S` still prints the answer's
  `HTTP/1.1 <status>` line to stderr, and nothing like it when the server was not reached.
  `--content-on-error` keeps the body of a 403, but a 401 leaves no body.
  `--max-redirect=0` leaves a 302 a 302.
- **BusyBox wget has no `--version` that names GNU Wget**, which tells the two apart.
- **Several accounts take as long as one** when each asks in the background of the same
  ssh run: over an open ssh connection, with a server that waits 300 ms before it answers,
  1 account took 332-338 ms and 5 took 334-337 ms with curl, 326-336 and 334-338 ms with
  wget; the first run, which also opened the connection through a jump host, took 583 ms.
- Measured 2026-12-22 in the Docker ssh lab (Debian 12 with curl, then with wget in its
  place; Alpine 3.13) against a fake GitHub API on the Mac, five runs each.

## §104 `codesign` tells whether a program is still as one maker signed it

How established: 2026-12-24, macOS 27.2 arm64, `/usr/bin/codesign --verify --strict -R '=anchor
apple generic and certificate leaf[subject.OU] = "<team>"' <program>`, once each, on the 303 MB
program of Codex 0.180.0.

- **Exit 0 only for the maker's own, unchanged program.** Another team in the requirement and
  the same program signed again ad hoc exit 3; one changed byte, and a file with no signature,
  exit 1.
- **It took 0.14 s** with the program already read once, and follows a symbolic link to it.
- `codesign` is part of macOS itself (`otool -L` shows system frameworks only), not a stand-in
  that asks for the Xcode command line tools.

## §105 On a Mac, looking up a path under `/home` that is not there takes about 15 ms

How established: 2026-12-25, macOS 27.2 arm64, `os.lstat` 50 times per path in Python, load
average 18.

- **`/home` is an automount point** (`/etc/auto_master`: `/home auto_home`; `/home` links to
  `/System/Volumes/Data/home`), and a name that is not there is asked for again each time:
  `/home/kuser`, `/home/kuser/proj` and `/home/kuser/proj/.git` each took 14–16 ms (median).
  `/root/proj`, `/srv/proj` and `/Users/nobodyx/proj`, just as absent, took 0.001 ms.
- **Under `sandbox-exec` with `(deny file-read-metadata (subpath "/home"))` it takes
  0.002 ms**, and fails with EPERM in place of ENOENT. Naming `/System/Volumes/Data/home` in
  the rule does not help.
- A program under that rule cannot run `/bin/ps` ("Operation not permitted") nor
  `sandbox-exec` again (`sandbox_apply: Operation not permitted`); `open -Ra TextEdit` worked.

## §106 Two bash scripts that append a long line to one file at the same moment can mix them

Measured 2026-12-25, bash 3.2.57 on macOS 27 and bash 5.2.15 on Debian: two scripts started
together, each one `printf '…%s\n' "$text" >> file`, 300 pairs per size, whole lines counted
out of 600.

| line | macOS, `printf` | Linux, `printf` | both, `dd` |
| --- | --- | --- | --- |
| 800 characters | 600 | 600 | 600 |
| 1,200 characters | 592 | 600 | 600 |
| 6,000 characters | 588 | 536 | 600 |
| 100,000 characters | 484 | 428 | 600 |

`dd` is the line written to a file of its own, then `dd if=<that file> bs=1048576 >> file`: one
read, one write, so the lines never mix.

## §107 Finding, from outside, a process that runs in a process-id namespace of its own

Measured 2026-12-30 in a privileged `debian:12-slim` container, all as one plain user: a
script started under `unshare -Urpf --mount-proc` read its own `$$` as 2. From outside that
namespace its `/proc/<pid>/status` line was `NSpid: 22 2`: the outside number first, the one it
knows itself by last, and `/proc/22/cmdline` was the script's own command line. A process with
no namespace of its own has one number there. Looking through every `/proc/[0-9]*/status`
with one `grep` took 1 to 2 ms, with few processes in the container.

The inside numbers repeat: in two namespaces one after the other the script was number 2 both
times. Its start time tells the two apart: `btime` in `/proc/stat` plus field 22 of
`/proc/<pid>/stat` over `getconf CLK_TCK` was within a second of the time on the file the script
wrote as it started. Measured the same day, the same way, there and in the ssh lab's image: a
request left by a killed command was not taken for its retry's, 3 s later with the same number.

Codex's Linux sandbox gives each command such a namespace (`docs/codex-cli-contract.md`, "Each
sandboxed command runs in a process namespace of its own"). No Codex ran in this measurement.

Koloft dependents: `requestCallerWaits` (`src/main/host/sshHost.ts`), which is told the number a
`koloft` command knows itself by.

## §108 What a preload can read of the words selected in a page

Measured 2026-12-31 and 2027-01-01, Electron 43.9.1, in hidden windows, the page's scripts
running.

- `webContents.executeJavaScriptInIsolatedWorld` waits until the page has loaded: with an
  `<img>` whose server answers after 4 s, a call made 0.8 s after the start came back 3.3 s
  later. A message to the preload (`mainFrame.send`) and its answer took 1 ms.
- With `nodeIntegrationInSubFrames` the preload runs in an `<iframe srcdoc>` too; there
  `window.top` is not its own `globalThis`.
- A script of a `file://` page can give the page any other `file://` path with
  `history.replaceState`, and `getURL()` then gives that one; `did-navigate` does not fire, only
  `did-navigate-in-page`. On a page with the sandbox header of ADR-0045 the call throws.
- A page that replaces `Selection.prototype.toString` changes nothing the preload reads.
- The preload hears `selectionchange` and scrolling on a `file://` page and on a page served
  with the sandbox header of ADR-0045, also when a script of the page made the selection.
- `Selection.toString()` gives the words as CSS shows them: with `text-transform: uppercase`
  they are in capitals, which the file's own text is not.
- Words selected inside a closed shadow root: `toString()` gives them, and `getRangeAt(0)` is
  a range inside that root, whose nodes a `TreeWalker` of the document never reaches.
- A selection that ends at offset 0 of the next paragraph's text has a last rectangle there,
  0 px wide.
- Words selected in an `<input>`: `toString()` gives them, but `isCollapsed` is `true` and the
  range has no rectangles.
- Page zoom changes `innerWidth` and the rectangles alike: at 150 % a 600 px wide page has an
  `innerWidth` of 400. A point as a share of `innerWidth` and `innerHeight` needs no zoom.

Koloft dependents: `src/preload/selectedWords.ts`, `src/preload/guest.ts` and
`PageTools.selectedWords` (`src/plugins/workbench/main/pageTools.ts`).

## §109 Electron's `showOpenDialog` never answers when macOS cannot make the file dialog

Measured 2027-01-01 on Electron 43.9.1, macOS 27, in a throwaway app. The dialog lives in a
helper process of macOS (`openAndSavePanelService`). With that helper out of reach
(`sandbox-exec` with a `deny mach-lookup` on it), `+[NSOpenPanel openPanel]` gives `nil`, and the
promise of `dialog.showOpenDialog(win, …)` neither resolves nor rejects (9 s watched). Nothing is
drawn and nothing is logged by Electron.

The window's `sheet-begin` tells the two apart without waiting:

| | `sheet-begin` | the call returns | the promise |
| --- | --- | --- | --- |
| the dialog opens (6 of 6, window shown or hidden) | after 396 to 560 ms, inside the call | 265 to 278 ms later | after the person's answer |
| macOS cannot make it (3 of 3) | never | after 16 to 19 ms | never |

- Measured 2027-01-02, once each: `sheet-begin` also comes before the call returns when the window
  is minimized (macOS restores it first), on its way to the Dock, in an app that is hidden, in full
  screen, and 150 ms into entering or leaving full screen (311 to 877 ms after the call).
- Cancel sends one `sheet-end`, then `{ canceled: true, filePaths: [] }`.
- A second call while a sheet is up returns without a `sheet-begin` of its own, so a missing event
  alone does not mean that the dialog failed: ask whether the window has a sheet.

Seen for real on 2026-12-31, macOS 27.2.1: launchd refused nearly every new process the system
services, the helper died as it started (`getpwuid(501), error 0x72` in
`/var/log/com.apple.xpc.launchd/launchd.log`), and the call held main for about 5 s before it
returned. Spotlight's workers failed the same way; after a restart of the Mac, together with an
update to 27.3.1, it was gone. What set it off is not known.

Koloft dependents: `pickInMacFileDialog` (`src/main/macFileDialog.ts`).
