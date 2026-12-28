import { spawn } from 'child_process'
import path from 'path'
import { worktreeHomeRoot } from '../../../main/resumePlan'
import { HANGUP_GRACE_MS } from '../../../main/terminals/wire'
import { stripTerminalCodes } from '@core/terminalCodes'

// CC§4
const CLAUDE_CLEARS_ITS_TITLE = '\x1b]0;\x07'
// CC§4
const CLAUDE_STARTS_REMOVING_THE_WORKTREE = 'Removing worktree'
// CC§4 PLATFORM§35
const ITS_ELLIPSIS_AS_A_UTF8_OR_ANOTHER_TMUX_CLIENT_DRAWS_IT = ['…', '_']
// CC§4
const CLAUDE_RESUME_HINT_HEAD = 'Resume this session with:'
// CC§1 CC§4
const CLAUDE_RESUME_HINT_COMMAND = /^claude (?:\S+ )*--resume \S/
// CC§1 CC§4
const ROOM_FOR_A_RESUME_HINT_NO_WIDER_THAN_A_1900_COLUMN_TERMINAL = 2048
// CC§4
const CLAUDE_REMOVED_THE_WORKTREE = 'Worktree removed'
// CC§4 PLATFORM§35
const MODE_SWITCHES_TMUX_SENDS_AFTER_THE_TITLE = /\x1b\[\?[0-9;]*[hl]/g

function printedLines(s: string): string[] {
  return stripTerminalCodes(s)
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter(Boolean)
}

function nothingOrTheResumeHint(between: string): boolean {
  if (between.replace(MODE_SWITCHES_TMUX_SENDS_AFTER_THE_TITLE, '') === '') return true
  const lines = printedLines(between)
  return (
    lines.length === 2 &&
    lines[0] === CLAUDE_RESUME_HINT_HEAD &&
    CLAUDE_RESUME_HINT_COMMAND.test(lines[1])
  )
}

export class WorktreeRemovalWatch {
  private pending = ''
  private saidSince: string | undefined

  started(data: string): boolean {
    if (this.saidSince !== undefined) {
      this.saidSince += data
      return false
    }
    this.pending += data
    const seen = this.pending
    const mark = CLAUDE_CLEARS_ITS_TITLE
    const line = CLAUDE_STARTS_REMOVING_THE_WORKTREE
    let keepFrom = seen.length + 1 - mark.length
    for (let title = seen.indexOf(mark); title >= 0; title = seen.indexOf(mark, title + 1)) {
      const after = title + mark.length
      for (
        let removing = seen.indexOf(line, after);
        removing >= 0 &&
        removing - after <= ROOM_FOR_A_RESUME_HINT_NO_WIDER_THAN_A_1900_COLUMN_TERMINAL;
        removing = seen.indexOf(line, removing + 1)
      ) {
        const ellipsis = seen[removing + line.length]
        if (
          ITS_ELLIPSIS_AS_A_UTF8_OR_ANOTHER_TMUX_CLIENT_DRAWS_IT.includes(ellipsis) &&
          nothingOrTheResumeHint(seen.slice(after, removing))
        ) {
          this.saidSince = seen.slice(removing + line.length + ellipsis.length)
          this.pending = ''
          return true
        }
      }
      if (
        seen.length - after <=
        ROOM_FOR_A_RESUME_HINT_NO_WIDER_THAN_A_1900_COLUMN_TERMINAL + line.length
      )
        keepFrom = Math.min(keepFrom, title)
    }
    this.pending = seen.slice(Math.max(0, keepFrom))
    return false
  }

  failure(): string | undefined {
    if (this.saidSince === undefined) return undefined
    const lines = printedLines(this.saidSince)
    return lines.some((line) => line.startsWith(CLAUDE_REMOVED_THE_WORKTREE)) ? undefined : lines[0]
  }
}

// PLATFORM§3
const NOBODY_ELSE_WORKS_IN_IT = `
nobody_else_works_in() {
  cd "$1" || return
  lsof -w -n -P -a -d cwd -Fpgn | awk -v me="$$" '
    /^p/ { pid = substr($0, 2) }
    /^g/ { group = substr($0, 2) }
    /^n/ {
      folder = substr($0, 2) "/"
      if (pid == me) tree = folder
      else if (group != me) others[folder]
    }
    END {
      if (!tree) exit 1
      for (folder in others) if (index(folder, tree) == 1) exit 1
    }'
}`

const LOOKS_A_SECOND_APART_PAST_THE_HANGUP_GRACE = HANGUP_GRACE_MS / 1000 + 5

// CC§4 PLATFORM§41
const FINISH_ONCE_CLAUDE_IS_GONE = `${NOBODY_ELSE_WORKS_IN_IT}
while kill -0 "$1" 2>/dev/null; do sleep 0.2; done
looks=1
until [ ! -d "$3" ] || nobody_else_works_in "$3"; do
  [ "$looks" -lt ${LOOKS_A_SECOND_APART_PAST_THE_HANGUP_GRACE} ] || exit
  looks=$((looks + 1))
  sleep 1
done
cd /
git -C "$2" worktree remove --force --force "$3"
git -C "$2" branch -D "$4"`

export function finishAfterKoloftQuits(claudePid: number, treeRoot: string): void {
  const root = worktreeHomeRoot(treeRoot)
  if (!root) return
  const branch = `worktree-${path.basename(treeRoot)}`
  spawn(
    '/bin/sh',
    ['-c', FINISH_ONCE_CLAUDE_IS_GONE, 'sh', String(claudePid), root, treeRoot, branch],
    {
      detached: true,
      stdio: 'ignore'
    }
  ).unref()
}
