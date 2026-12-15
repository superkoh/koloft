import { sessionKeyOn } from '@agents/kit/main/sessionStore'
import { agent } from '../agent'

export const agySessionKey = sessionKeyOn(agent.id, agent.name)
