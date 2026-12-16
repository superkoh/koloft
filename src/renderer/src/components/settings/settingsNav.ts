import { createContext, useContext } from 'react'
import { PLUGINS } from '@plugins/list'
import { plugin as butler } from '@plugins/butler/plugin'
import type { AssistRowId } from '@shared/types'

const PLUGIN_PAGE = 'plugin:'

export const pluginPane = (plugin: string): string => PLUGIN_PAGE + plugin

export const assistRowPane = (row: AssistRowId): string =>
  pluginPane(PLUGINS.find((p) => p.assistJobs?.some((j) => j.id === row))?.id ?? butler.id)

export const pluginOfPane = (pane: string): string | null =>
  pane.startsWith(PLUGIN_PAGE) ? pane.slice(PLUGIN_PAGE.length) : null

export const SettingsGo = createContext<(pane: string) => void>(() => {})

export const useSettingsGo = (): ((pane: string) => void) => useContext(SettingsGo)
