import type { BackendId } from '@shared/types'
import type { ProjectSetting, ProjectSettingsQuestion } from '@core/projectSettings'
import { BACKEND_LABEL } from '@shared/sessionBackend'

export interface ProjectSettingsAsk extends ProjectSettingsQuestion {
  tabId: string
  agent: BackendId
  project: string
  projectKey: string
  usesThem: boolean
}

export type ProjectSettingsAskView = ProjectSettingsAsk & { id: string }

export const USE_THEM = 'Use them'
export const START_WITHOUT_THEM = 'Start without them'
export const CHANGE_IT_LATER =
  "You can change your answer later from the workspace's right-click menu."

export const projectSettingsTitle = ({ agent }: Pick<ProjectSettingsAsk, 'agent'>): string =>
  `Use this project's ${BACKEND_LABEL[agent]} settings?`

export const bringsSettings = ({ agent, usesThem }: ProjectSettingsAsk): string => {
  const label = BACKEND_LABEL[agent]
  return `brings settings that let ${label} do more here. ${label} ${usesThem ? 'uses them' : 'is running without them'} now.`
}

export function settingsByKind(
  settings: readonly ProjectSetting[]
): { kind: string; settings: ProjectSetting[] }[] {
  const kinds = [...new Set(settings.map(({ kind }) => kind))]
  return kinds.map((kind) => ({ kind, settings: settings.filter((s) => s.kind === kind) }))
}

export const usesThemFromItsNextStart = (agent: BackendId): string =>
  `${BACKEND_LABEL[agent]} uses the project's settings from the next time this session starts.`

export const goesByYourOwnFromItsNextStart = (agent: BackendId): string =>
  `The project's settings stay off. ${BACKEND_LABEL[agent]} goes by your own from the next time this session starts.`

export const sessionsStartedFromNowOn = (agent: BackendId, agreed: boolean): string =>
  `${BACKEND_LABEL[agent]} sessions started here from now on ${agreed ? 'use' : 'start without'} the project's settings.`

export const noSettingsToAskAbout =
  'This project brings no settings that let an agent do more, so there is nothing to choose.'
