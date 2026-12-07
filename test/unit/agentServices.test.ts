import { describe, expect, it } from 'vitest'
import type { AgentMain } from '../../src/core/agent/agentsMain'
import type { SessionBackend } from '../../src/core/agent/sessionBackends'
import type { BackendId } from '@shared/types'
import {
  sessionsOfEach,
  type KoloftSessions,
  type StartedAgent
} from '../../src/main/agentServices'
import { stubBackend } from './helpers/sessionBackendStub'

function startedAgent(id: BackendId, sessionsLoad: boolean, registered: BackendId[]): StartedAgent {
  return {
    main: { id } as AgentMain,
    appReady: () => {},
    workspacesBuilt: () => {},
    workspacesRescanned: () => {},
    quitting: () => {},
    sessions: () => {
      if (!sessionsLoad) throw new Error(`${id} sessions.json is not JSON`)
      return { backend: stubBackend(id), registered: () => void registered.push(id) }
    }
  }
}

describe('sessionsOfEach', () => {
  it('registers every agent whose session data loads, and reports only the agent whose data does not', () => {
    const registered: BackendId[] = []
    const backends: SessionBackend[] = []
    const failed: [BackendId, string][] = []
    sessionsOfEach(
      [
        startedAgent('claude', true, registered),
        startedAgent('codex', false, registered),
        startedAgent('agy', true, registered)
      ],
      {} as KoloftSessions,
      (backend) => backends.push(backend),
      (id, error) => failed.push([id, String(error)])
    )
    expect(backends.map((b) => b.id)).toEqual(['claude', 'agy'])
    expect(registered).toEqual(['claude', 'agy'])
    expect(failed).toEqual([['codex', 'Error: codex sessions.json is not JSON']])
  })
})
