import { describe, expect, it } from 'vitest'
import { couldNotStopThere } from '../../src/agents/kit/main/stopFailedThere'
import { PENDING_SESSION_TITLE, PLACEHOLDER_TITLES } from '../../src/shared/types'
import { SESSION_BACKENDS } from '../../src/shared/sessionBackend'

describe('the line said when a session on a machine could not be stopped', () => {
  it('names the session by the title its row shows', () => {
    expect(couldNotStopThere('devbox', 'ssh exited with 255', 'Fix the login page')).toContain(
      '“Fix the login page”'
    )
  })

  it.each(SESSION_BACKENDS)(
    'calls a %s session that has only a stand-in title, or none, “a session”, and never quotes the stand-in',
    (agent) => {
      for (const title of [PLACEHOLDER_TITLES[agent], PENDING_SESSION_TITLE, undefined]) {
        const line = couldNotStopThere('devbox', 'ssh exited with 255', title)
        expect(line).toContain('a session')
        if (title) expect(line).not.toContain(title)
      }
    }
  )
})
