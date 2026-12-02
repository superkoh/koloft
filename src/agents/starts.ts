// ADR-0054
import type { StartAgent } from '../main/agentServices'
import { start as agy } from './agy/main/start'

export const AGENT_STARTS: readonly StartAgent[] = [agy]
