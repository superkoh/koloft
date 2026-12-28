// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import { ASSIST_JOBS, assistJobDefaults } from '../../src/core/assistJobs'
import { SESSION_BACKENDS } from '../../src/shared/sessionBackend'

function anyApi(): unknown {
  return new Proxy(function () {}, {
    get: (_t, k) => (k === 'then' ? undefined : anyApi()),
    apply: () =>
      Object.assign(() => {}, {
        then: (ok?: (v: unknown) => unknown, bad?: (e: unknown) => unknown) =>
          Promise.resolve(null).then(ok, bad)
      })
  })
}
;(window as unknown as { api: unknown }).api = anyApi()

const { AssistSection } = await import('../../src/renderer/src/components/settings/AssistSection')
const { PluginPage } = await import('../../src/renderer/src/components/settings/PluginsPane')

afterEach(cleanup)

describe('Settings ▸ Assist', () => {
  it('has no "Runs on" row and no small jobs to set, only the butler’s row', () => {
    const { container } = render(<AssistSection />)
    expect([...container.querySelectorAll('.set-grp')].map((g) => g.textContent)).toEqual([
      'Butler'
    ])
    expect(container.querySelectorAll('.set-row')).toHaveLength(1)
    expect(container.textContent).not.toContain('Runs on')
  })

  it.each(['sessions', 'workbench', 'butler'])(
    'the %s plugin’s page has no small jobs to set',
    (id) => {
      const { container } = render(<PluginPage id={id} />)
      expect(container.querySelector('.set-back')).not.toBeNull()
      expect([...container.querySelectorAll('.set-grp')].map((g) => g.textContent)).not.toContain(
        'Small jobs'
      )
    }
  )
})

describe('Assist small jobs', () => {
  it('run on each agent’s own small model, the job that picks a route on a stronger one, and the job that ranks the Inbox on the one measured best for it', () => {
    const table = ASSIST_JOBS.map(({ id }) => [
      id,
      SESSION_BACKENDS.map((b) => {
        const { model, effort } = assistJobDefaults(id, b)
        return `${b}: ${model ?? '-'} ${effort ?? '-'}`
      }).join(', ')
    ])
    expect(table).toEqual([
      ['title', 'claude: haiku -, codex: gpt-6-luna low, agy: gemini-4-hydrogen low'],
      ['handover', 'claude: haiku -, codex: gpt-6-luna low, agy: gemini-4-hydrogen low'],
      ['docs', 'claude: haiku -, codex: gpt-6-luna low, agy: gemini-4-hydrogen low'],
      ['route', 'claude: sonnet low, codex: gpt-6.1-sol low, agy: gemini-4-hydrogen low'],
      ['inbox-feed', 'claude: opus low, codex: gpt-6.2-sol medium, agy: gemini-4-hydrogen low']
    ])
  })
})
