import fs from 'fs'
import path from 'path'

export type WhatItsUpdateDoes =
  | {
      liftsItTo: string
      afterSecondsWaited?: number
      afterStartsWaiting?: number
      inPiecesMeanwhile?: boolean
    }
  | 'says it is up to date'
  | 'fails'
  | 'never comes back'
  | 'leaves it with no version to read'

export const UPDATE_CALL = 'claude update'
export const LAUNCH_IN_PIECES = 'claude launched in pieces'

const HUNG_UPDATE_ENDS_BY_ITSELF_AFTER_S = 120
const LOOKS_AT_WHO_WAITS_AT_MOST = 150

const A_SECOND_THAT_LASTS = (seconds: string, waited: string): string => `#!/bin/sh
case "$1" in *.*) exec /bin/sleep "$@" ;; esac
echo "$1 $PPID" >> ${JSON.stringify(waited)}
exec /bin/sleep ${seconds}
`

export interface ClaudeOfAVersion {
  answersInSh: string
  is(version: string, update: WhatItsUpdateDoes): void
  isInPieces(): boolean
  envOfItsUpdate(): string
  secondsWaited(): number
  stopsAHungUpdate(): void
}

export function claudeOfAVersion(bin: string, state: string, calls: string): ClaudeOfAVersion {
  const file = (name: string): string => path.join(state, `claude-${name}`)
  const quoted = (name: string): string => JSON.stringify(file(name))
  const read = (name: string): string =>
    fs.existsSync(file(name)) ? fs.readFileSync(file(name), 'utf8') : ''
  return {
    answersInSh: `if [ -f ${quoted('in-pieces')} ]; then
  [ "$1" = --version ] || echo '${LAUNCH_IN_PIECES}' >> ${JSON.stringify(calls)}
  exit 127
fi
if [ -f ${quoted('version')} ]; then case "$1" in
  --version) printf '%s (Claude Code)\\n' "$(cat ${quoted('version')})"; exit 0 ;;
  update)
    echo '${UPDATE_CALL}' >> ${JSON.stringify(calls)}
    env > ${quoted('update-env')}
    [ -f ${quoted('goes-to-pieces')} ] && : > ${quoted('in-pieces')}
    looks=0
    until [ "$looks" = ${LOOKS_AT_WHO_WAITS_AT_MOST} ] || {
      [ "$(wc -l < ${quoted('waited')})" -ge "$(cat ${quoted('after-seconds')})" ] &&
      [ "$(cut -d' ' -f2 ${quoted('waited')} | sort -u | wc -l)" -ge "$(cat ${quoted('after-starts')})" ]
    }; do looks=$((looks+1)); /bin/sleep 0.05; done
    case "$(cat ${quoted('update')})" in
      'never comes back') echo $$ > ${quoted('hung')}; exec /bin/sleep ${HUNG_UPDATE_ENDS_BY_ITSELF_AFTER_S} ;;
      fails) echo 'Failed to install update' >&2; exit 1 ;;
      'says it is up to date') echo 'Claude Code is up to date'; exit 0 ;;
      'leaves it with no version to read') : > ${quoted('version')}; exit 0 ;;
      *) cp ${quoted('update')} ${quoted('version')}; rm -f ${quoted('in-pieces')}; exit 0 ;;
    esac ;;
esac; fi
`,
    is(version, update) {
      const lifts = typeof update === 'string' ? undefined : update
      for (const name of ['update-env', 'hung', 'in-pieces', 'goes-to-pieces'])
        fs.rmSync(file(name), { force: true })
      const says: Record<string, string> = {
        version,
        update: lifts ? lifts.liftsItTo : String(update),
        waited: '',
        'after-seconds': String(lifts?.afterSecondsWaited ?? 0),
        'after-starts': String(lifts?.afterStartsWaiting ?? 0),
        ...(lifts?.inPiecesMeanwhile && { 'goes-to-pieces': '' })
      }
      for (const [name, text] of Object.entries(says)) fs.writeFileSync(file(name), text)
      fs.writeFileSync(
        path.join(bin, 'sleep'),
        A_SECOND_THAT_LASTS(lifts?.afterStartsWaiting ? '1' : '0.05', file('waited')),
        { mode: 0o755 }
      )
    },
    isInPieces: () => fs.existsSync(file('in-pieces')),
    envOfItsUpdate: () => read('update-env'),
    secondsWaited: () =>
      read('waited')
        .split('\n')
        .reduce((sum, line) => sum + Number(line.split(' ')[0]), 0),
    stopsAHungUpdate() {
      const pid = Number(read('hung'))
      if (!pid) return
      try {
        process.kill(pid)
      } catch {}
    }
  }
}
