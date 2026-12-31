import type { TextBlock } from '@core/plugin'

export const TEXT: readonly TextBlock[] = [
  {
    slot: 'route-worktree-picks',
    text: '  {"issue": <number>} when the message names an issue number,\n'
  },
  // CODEX§50
  {
    slot: 'owners-ai-folder-koloft',
    text: ' To read or change anything on GitHub, use only koloft gh, never another GitHub tool or a web page. Your folder holds no repository, so give koloft gh --repo <owner>/<name>, or a full GitHub URL. It uses the GitHub account of the workspace that holds that --repo, else the default account; koloft gh accounts lists them, and koloft gh --account <name> … picks one.'
  },
  {
    slot: 'owners-ai-koloft',
    text: ` Before opening a GitHub issue, first look for one already open with koloft gh issue list --repo <owner>/<name> --search "<words in English>"; then write the title and body in English, plainly, like a developer's note, even when the owner writes to you in another language.`
  }
]
