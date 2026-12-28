export const CHANNELS = {
  backends: 'sessions:backends',
  installTool: 'sessions:installTool',
  toolsChanged: 'sessions:toolsChanged',
  update: 'sessions:update',
  activity: 'sessions:activity',
  list: 'sessions:list',
  staysOpenInATab: 'sessions:staysOpenInATab',
  resumePlan: 'sessions:resumePlan',
  resume: 'sessions:resume',
  archive: 'sessions:archive',
  setResident: 'sessions:setResident',
  forceClose: 'sessions:forceClose',
  closingLoses: 'sessions:closingLoses',
  closeFully: 'sessions:closeFully',
  transcriptExists: 'sessions:transcriptExists',
  noAccountToResume: 'sessions:noAccountToResume',
  leftovers: 'sessions:leftovers',
  stopLeftover: 'sessions:stopLeftover',
  stopBackground: 'sessions:stopBackground',
  stopInBackground: 'sessions:stopInBackground',
  ports: 'sessions:ports',
  search: 'sessions:search',
  searchHits: 'sessions:search-hits',
  relocated: 'session:relocated',
  attentionList: 'attention:list',
  activeTab: 'attention:active-tab',
  clearAttention: 'attention:clear',
  pagesWaiting: 'attention:pages-waiting',
  activateTab: 'attention:activate-tab',
  attentionChanged: 'attention:changed',
  defaultsRead: 'sessionDefaults:read',
  defaultsWrite: 'sessionDefaults:write',
  everyWorkspaceSave: 'sessionDefaults:everyWorkspaceSave',
  instructionAsks: 'instructions:asks',
  instructionAsksList: 'instructions:list',
  instructionAnswer: 'instructions:answer',
  projectSettingsRead: 'projectSettings:read',
  projectSettingsAnswer: 'projectSettings:answer',
  worktrees: 'workspace:worktrees'
} as const

export type { InstructionsSaveResult } from '@core/ownerInstructions'

export interface ForceCloseResult {
  ok: boolean
  ownerToldWhy: boolean
}
