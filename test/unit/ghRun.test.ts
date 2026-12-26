import { afterEach, describe, expect, it } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { ghRead } from '../../src/main/ghRun'

const CHECKS_TABLE = [
  'lint\tfail\t1m2s\thttps://github.com/acme/widgets/actions/runs/7/job/1',
  'unit\tpass\t3m4s\thttps://github.com/acme/widgets/actions/runs/7/job/2'
].join('\n')
const PRINTS_THE_TABLE = `cat <<'TABLE'\n${CHECKS_TABLE}\nTABLE`
const NODE_SAYS_IT_FAILED = 'Command failed: gh pr checks 265'

describe('what a session on this Mac is told when gh fails', () => {
  let dir: string
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  it.each([
    [
      'the table gh printed, when gh exits 1 because a check failed',
      `${PRINTS_THE_TABLE}\nexit 1`,
      CHECKS_TABLE
    ],
    [
      'what gh wrote to standard error, even when it printed something too',
      `${PRINTS_THE_TABLE}\necho 'HTTP 502: Bad Gateway' >&2\nexit 1`,
      'HTTP 502: Bad Gateway'
    ],
    ['that the command failed, when gh said nothing', 'exit 1', NODE_SAYS_IT_FAILED],
    [
      'that the command failed, never the cut-off table, when gh was stopped by a signal',
      `${PRINTS_THE_TABLE}\nkill -TERM $$`,
      NODE_SAYS_IT_FAILED
    ],
    [
      'that gh printed too much, never the cut-off table, when it was stopped for that',
      `${PRINTS_THE_TABLE}\nexec yes`,
      'stdout maxBuffer length exceeded'
    ]
  ])('%s', async (_told, ghDoes, told) => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-ghrun-'))
    fs.writeFileSync(path.join(dir, 'gh'), `#!/bin/sh\n${ghDoes}\n`, { mode: 0o755 })
    const env = { PATH: `${dir}:/usr/bin:/bin` }
    const { ok, out } = await ghRead(['pr', 'checks', '265'], env)
    expect({ ok, out: out.trim() }).toEqual({ ok: false, out: told })
  })
})
