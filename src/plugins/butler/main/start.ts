import type { MadeLater } from '@core/moment'
import type { BuildLater, PluginStart } from '@core/pluginStart'
import { Butler, type ButlerDeps } from './butler'
import { registerChannels } from './channels'
import {
  butlerFollowsEachTurn,
  butlerLetsGoOfEndedTabs,
  tellEachHelperItsRole
} from './sessionHooks'

export interface ButlerStartDeps {
  helperRole: Parameters<typeof tellEachHelperItsRole>[1]
  eachTurn: Omit<Parameters<typeof butlerFollowsEachTurn>[1], 'butler'>
  channels: Parameters<typeof registerChannels>[1]
}

export const start: PluginStart<
  ButlerStartDeps,
  {
    buildButler: BuildLater<ButlerDeps, Butler>
  }
> = ({ moments, ipc }, d) => {
  let butler: Butler | null = null
  const butlerBuilt: MadeLater<Butler> = () => butler
  tellEachHelperItsRole(moments, d.helperRole)
  butlerFollowsEachTurn(moments, { ...d.eachTurn, butler: butlerBuilt })
  butlerLetsGoOfEndedTabs(moments, butlerBuilt)
  registerChannels(ipc, d.channels)
  return {
    buildButler: (deps) => (butler = new Butler(deps))
  }
}
