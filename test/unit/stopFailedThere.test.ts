import { describe, expect, it } from 'vitest'
import { couldNotStopThere } from '../../src/agents/kit/main/stopFailedThere'
import { PLACEHOLDER_TITLES } from '../../src/shared/types'
import { SESSION_BACKENDS } from '../../src/shared/sessionBackend'

describe('the line said when a session on a machine could not be stopped', () => {
  it('names the session by the title its row shows', () => {
    expect(couldNotStopThere('devbox', 'ssh exited with 255', 'Fix the login page')).toContain(
      '“Fix the login page” on devbox'
    )
  })

  it.each(SESSION_BACKENDS)(
    'calls a %s session that has only its stand-in title, or none, “a session”',
    (agent) => {
      for (const title of [PLACEHOLDER_TITLES[agent], undefined])
        expect(couldNotStopThere('devbox', 'ssh exited with 255', title)).toContain(
          'Could not stop a session on devbox'
        )
    }
  )
})
