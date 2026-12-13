import type { Page } from '@playwright/test'
import { BACKEND_LABEL, SESSION_BACKENDS } from '../../../src/shared/sessionBackend'
import type { BackendId } from '../../../src/shared/types'
import { expect } from './app'
import { installAgentFor, seedSettings, type E2EEnv } from './env'
import { newSessionInWith, startSessionIn, terminalText, wsRows, type AgentName } from './p1'
import { OTHER_AGENTS_ON_THE_MACHINE, REMOTE_WS_NAME, addRemoteWorkspace } from './remote'

const KOLOFT_SHIM_WAITS_UP_TO_10S_PLUS_ROOM_MS = 30_000

export interface TabKind {
  backend: BackendId
  remote: boolean
  install: (env: E2EEnv) => void
}

export const EVERY_TAB_KIND_BUT_LOCAL_CLAUDE: TabKind[] = [
  ...SESSION_BACKENDS.filter((backend) => backend !== 'claude').map((backend) => ({
    backend,
    remote: false,
    install: (env: E2EEnv) =>
      installAgentFor(env, BACKEND_LABEL[backend] as AgentName, env.workspaces.a)
  })),
  { backend: 'claude', remote: true, install: () => {} },
  ...OTHER_AGENTS_ON_THE_MACHINE.map((agent) => ({
    backend: SESSION_BACKENDS.find((b) => BACKEND_LABEL[b] === agent.label)!,
    remote: true,
    install: agent.install
  }))
]

export const kindName = (kind: TabKind): string =>
  `${kind.remote ? 'remote' : 'local'} ${BACKEND_LABEL[kind.backend]}`

function onTheMachine(backend: Exclude<BackendId, 'claude'>) {
  return OTHER_AGENTS_ON_THE_MACHINE.find((a) => a.label === BACKEND_LABEL[backend])!
}

export function installOnTheMachine(env: E2EEnv, backend: BackendId): void {
  if (backend !== 'claude') onTheMachine(backend).install(env)
  seedSettings(env, { hintsOff: true })
}

export async function startRemoteTab(page: Page, env: E2EEnv, backend: BackendId): Promise<string> {
  await addRemoteWorkspace(page, env)
  const row = wsRows(page, REMOTE_WS_NAME).first()
  if (backend === 'claude') await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
  else {
    const agent = onTheMachine(backend)
    await newSessionInWith(page, REMOTE_WS_NAME, agent.label)
    await agent.bound?.(page)
  }
  await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
  return (await row.getAttribute('data-tab-id'))!
}

async function koloftExits(page: Page, tabId: string): Promise<string[]> {
  return [
    ...(await terminalText(page, tabId)).matchAll(
      /\[fake-(?:claude|codex|agy)\] koloft exit=(\d+)/g
    )
  ].map((m) => m[1])
}

export async function koloftInSession(page: Page, tabId: string, args: string): Promise<string> {
  const before = (await koloftExits(page, tabId)).length
  await page.evaluate(
    ([tab, line]) => window.api.terminal.write(tab, line + '\r'),
    [tabId, `/koloft ${args}`]
  )
  await expect
    .poll(async () => (await koloftExits(page, tabId)).length, {
      timeout: KOLOFT_SHIM_WAITS_UP_TO_10S_PLUS_ROOM_MS
    })
    .toBe(before + 1)
  return (await koloftExits(page, tabId))[before]
}
