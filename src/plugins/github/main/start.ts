import type { PluginStart } from '@core/pluginStart'
import { GITHUB_NEWS } from '../api'
import { registerChannels } from './channels'
import { startGithubMain, type GithubMain, type GithubMainDeps } from './githubMain'

export interface GithubStartDeps {
  main: Omit<GithubMainDeps, 'commands' | 'push'>
  prWorktree: Parameters<typeof registerChannels>[1]['prWorktree']
}

export const start: PluginStart<
  GithubStartDeps,
  GithubMain & { GITHUB_NEWS: typeof GITHUB_NEWS }
> = ({ commands, ipc }, d) => {
  const github = startGithubMain({
    ...d.main,
    commands,
    push: ipc.push
  })
  registerChannels(ipc, {
    lookup: github.lookup,
    prWorktree: d.prWorktree,
    inboxRepositories: github.inboxRepositories
  })
  return { ...github, GITHUB_NEWS }
}
