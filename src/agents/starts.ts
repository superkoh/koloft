// ADR-0054
import type { StartAgent } from '../main/agentServices'
import { start as claude } from './claude/main/start'
import { start as codex } from './codex/main/start'
import { start as agy } from './agy/main/start'

export const AGENT_STARTS: readonly StartAgent[] = [claude, codex, agy]
