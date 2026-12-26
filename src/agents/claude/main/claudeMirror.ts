import path from 'path'
import { encodeCwd } from '@shared/cwdKey'
import type { FolderSplitByWorkspace } from '@core/agent/mirrorFolders'
import { remoteBase } from '../../../main/remote/paths'

export const REMOTE_CLAUDE_PROJECTS = '.claude/projects'
const PROJECTS_MIRROR = 'projects'

// CC§2 ADR-0044
export const END_TMUX_OF_A_SESSION_WITH_NO_TRANSCRIPT_SH = `for f in "$HOME/${REMOTE_CLAUDE_PROJECTS}"/*/"$1.jsonl"; do [ -e "$f" ] && exit 0; done
tmux -L koloft kill-session -t "$2" 2>/dev/null
exit 0`

// CC§2
const A_LONG_FOLDER_NAME_KEEPS_ITS_FIRST_CHARS = 200

function folderNameStartOf(workspacePath: string): string {
  return encodeCwd(workspacePath).slice(0, A_LONG_FOLDER_NAME_KEEPS_ITS_FIRST_CHARS)
}

export function mirrorProjectsRoot(userData: string, host: string): string {
  return path.join(remoteBase(userData, host), PROJECTS_MIRROR)
}

// CC§2 CC§4
function onlySessions(slugs: string[], sessionIds: string[]): string[] {
  return [
    ...slugs.flatMap((slug) => {
      const project = `/${slug}*`
      return [
        `--include=${project}/`,
        ...sessionIds.flatMap((session) => [
          `--include=${project}/${session}.jsonl`,
          `--include=${project}/${session}.title`,
          `--include=${project}/${session}/`,
          `--include=${project}/${session}/**`
        ])
      ]
    }),
    '--exclude=*'
  ]
}

export function claudeRecordsFolder(landing: string): FolderSplitByWorkspace {
  return {
    from: REMOTE_CLAUDE_PROJECTS,
    to: path.join(landing, PROJECTS_MIRROR),
    holds: 'records',
    subfolderOf: folderNameStartOf,
    // PLATFORM§34
    flagsFor: (slugs) => ['--inplace', '-m', '--delete', ...onlySessions(slugs, ['*'])],
    // PLATFORM§34
    flagsForSessions: (slugs, sessionIds) => ['--inplace', '-m', ...onlySessions(slugs, sessionIds)]
  }
}
