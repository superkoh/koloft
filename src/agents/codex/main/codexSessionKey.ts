import { sessionKeyOn } from '@agents/kit/main/sessionStore'
import { agent } from '../agent'

export const codexSessionKey = sessionKeyOn(agent.id, agent.name)
