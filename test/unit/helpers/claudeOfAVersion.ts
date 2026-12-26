import fs from 'fs'
import path from 'path'

export type WhatItsUpdateDoes =
  { liftsItTo: string } | 'says it is up to date' | 'fails' | 'never comes back'

export const UPDATE_CALL = 'claude update'

const HUNG_UPDATE_ENDS_BY_ITSELF_AFTER_S = 120

const A_SECOND_THAT_PASSES_IN_A_HUNDREDTH = (waited: string): string => `#!/bin/sh
case "$1" in *.*) exec /bin/sleep "$@" ;; esac
echo "$1" >> ${JSON.stringify(waited)}
exec /bin/sleep 0.01
`

export interface ClaudeOfAVersion {
  answersInSh: string
  is(version: string, update: WhatItsUpdateDoes): void
  envOfItsUpdate(): string
  secondsWaited(): number
  stopsAHungUpdate(): void
}

export function claudeOfAVersion(bin: string, state: string, calls: string): ClaudeOfAVersion {
  const file = (name: string): string => path.join(state, `claude-${name}`)
  const quoted = (name: string): string => JSON.stringify(file(name))
  const read = (name: string): string =>
    fs.existsSync(file(name)) ? fs.readFileSync(file(name), 'utf8') : ''
  const sleepOnPath = path.join(bin, 'sleep')
  return {
    answersInSh: `if [ -f ${quoted('version')} ]; then case "$1" in
  --version) printf '%s (Claude Code)\\n' "$(cat ${quoted('version')})"; exit 0 ;;
  update)
    echo '${UPDATE_CALL}' >> ${JSON.stringify(calls)}
    env > ${quoted('update-env')}
    case "$(cat ${quoted('update')})" in
      'never comes back') echo $$ > ${quoted('hung')}; exec /bin/sleep ${HUNG_UPDATE_ENDS_BY_ITSELF_AFTER_S} ;;
      fails) echo 'Failed to install update' >&2; exit 1 ;;
      'says it is up to date') echo 'Claude Code is up to date'; exit 0 ;;
      *) cp ${quoted('update')} ${quoted('version')}; exit 0 ;;
    esac ;;
esac; fi
`,
    is(version, update) {
      for (const name of ['update-env', 'waited', 'hung']) fs.rmSync(file(name), { force: true })
      fs.rmSync(sleepOnPath, { force: true })
      fs.writeFileSync(file('version'), version)
      fs.writeFileSync(file('update'), typeof update === 'string' ? update : update.liftsItTo)
      if (update === 'never comes back')
        fs.writeFileSync(sleepOnPath, A_SECOND_THAT_PASSES_IN_A_HUNDREDTH(file('waited')), {
          mode: 0o755
        })
    },
    envOfItsUpdate: () => read('update-env'),
    secondsWaited: () =>
      read('waited')
        .split('\n')
        .reduce((sum, seconds) => sum + Number(seconds), 0),
    stopsAHungUpdate() {
      const pid = Number(read('hung'))
      if (!pid) return
      try {
        process.kill(pid)
      } catch {}
    }
  }
}
