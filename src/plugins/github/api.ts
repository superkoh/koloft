import { pluginStateOf } from '@core/switches'
import { plugin } from './plugin'
import { GITHUB_NOTICE } from './prompts/text'

export { checkedOutBranch } from './main/openItems'

export const GITHUB_NEWS = {
  knownBy: 'knowsGithubOnlyThroughKoloft',
  text: () => GITHUB_NOTICE,
  on: () => pluginStateOf(plugin.id).on
} as const
