// CC§3
export const userRecord = (content: unknown, more: object = {}): object => ({
  type: 'user',
  ...more,
  message: { role: 'user', content }
})

// CC§3 CC§13
export const turnOpenedBy = (turnOrigin: 'peer' | 'scheduled'): object =>
  userRecord('Check the build again.', { isMeta: true, turnOrigin })

// CC§3
export const replyFrom = (model: string, more: object = {}): object => ({
  type: 'assistant',
  isSidechain: false,
  ...more,
  message: { model, role: 'assistant', content: [{ type: 'text', text: 'ok' }] }
})

// CC§3
export const modelTold = (modelId: string): object => ({
  type: 'attachment',
  attachment: { type: 'model', identity: { modelId } }
})

export const toolAnswered = (content: string): object =>
  userRecord([{ type: 'tool_result', tool_use_id: 'toolu_1', content }])

// CC§3
export const skillPermissions = (skillsModel?: string): object => ({
  type: 'attachment',
  attachment: {
    type: 'command_permissions',
    allowedTools: [],
    ...(skillsModel ? { model: skillsModel } : {})
  }
})

// CC§3
export const skillTyped = (
  names: { skillsModel?: string; sessionsModelToldFirst?: string } = {}
): object[] => [
  userRecord('<command-message>hk</command-message>\n<command-name>/hk</command-name>'),
  userRecord([{ type: 'text', text: 'Do what the skill says.' }], { isMeta: true }),
  ...(names.sessionsModelToldFirst ? [modelTold(names.sessionsModelToldFirst)] : []),
  skillPermissions(names.skillsModel)
]

// CC§3
export const skillTurnThatCallsATool = (
  names: { skillsModel: string; sessionsModelToldFirst?: string; helpersTask?: string },
  toolOutput = 'done'
): object[] => [
  ...skillTyped(names),
  replyFrom(names.skillsModel),
  ...(names.helpersTask ? [userRecord(names.helpersTask, { isSidechain: true })] : []),
  toolAnswered(toolOutput),
  modelTold(names.skillsModel),
  replyFrom(names.skillsModel)
]
