import { EACH_ID, type Listening } from '../../../main/terminals/wire'

const KEEPS_ITS_THREAD = 'koloft-keeps-its-thread'
export const THREAD_STATUSES_AT_REST = ['idle', 'systemError', 'notLoaded']

// CODEX§47
const NOTHING_THE_REST_RULE_READS = [
  'item/agentMessage/delta',
  'item/commandExecution/outputDelta',
  'item/commandExecution/terminalInteraction',
  'item/reasoning/textDelta',
  'item/reasoning/summaryTextDelta',
  'item/reasoning/summaryPartAdded',
  'item/fileChange/outputDelta',
  'item/fileChange/patchUpdated',
  'item/plan/delta',
  'item/mcpToolCall/progress',
  'thread/tokenUsage/updated',
  'account/rateLimits/updated',
  'turn/diff/updated',
  'turn/plan/updated',
  'process/outputDelta',
  'command/exec/outputDelta',
  'mcpServer/startupStatus/updated',
  'skills/changed'
]

const READS_ITS_STATE = 'koloft-keeper-reads-its-state'
const LISTS_ITS_COMMANDS = 'koloft-keeper-lists-its-commands'
const LISTS_THE_LOADED = 'koloft-keeper-lists-the-loaded'
const KEEPS_ONE = 'koloft-keeps-one-'
const READS_ONE = 'koloft-reads-one-'
const LISTS_ONES_COMMANDS = 'koloft-lists-ones-commands-'
const AT_REST = String.raw`"status":\{"type":"(?:${THREAD_STATUSES_AT_REST.join('|')})"`

// CODEX§47
export function listeningToItsThread(url: string, token: string, threadId: string): Listening {
  // CODEX§47
  const keepsItsThread = JSON.stringify({
    id: KEEPS_ITS_THREAD,
    method: 'thread/resume',
    params: { threadId, excludeTurns: true }
  })
  return {
    url,
    headers: { authorization: `Bearer ${token}` },
    says: [
      JSON.stringify({
        id: 'koloft-keeper',
        method: 'initialize',
        params: {
          clientInfo: { name: 'koloft-keeper', title: 'Koloft', version: '1' },
          capabilities: {
            experimentalApi: true,
            optOutNotificationMethods: NOTHING_THE_REST_RULE_READS
          }
        }
      }),
      JSON.stringify({ method: 'initialized' }),
      keepsItsThread
    ],
    asks: [
      keepsItsThread,
      JSON.stringify({ id: READS_ITS_STATE, method: 'thread/read', params: { threadId } }),
      JSON.stringify({
        id: LISTS_ITS_COMMANDS,
        method: 'thread/backgroundTerminals/list',
        params: { threadId }
      }),
      JSON.stringify({ id: LISTS_THE_LOADED, method: 'thread/loaded/list', params: {} })
    ],
    // CODEX§4
    eachOf: {
      heard: String.raw`^\{"id":"${LISTS_THE_LOADED}"`,
      idsIn: String.raw`"result":\{"data":\[([^\]]*)\]`,
      id: '"([^"]+)"',
      noneWhen: '"code":-32601',
      asks: [
        JSON.stringify({
          id: `${KEEPS_ONE}${EACH_ID}`,
          method: 'thread/resume',
          params: { threadId: EACH_ID, excludeTurns: true }
        }),
        JSON.stringify({
          id: `${READS_ONE}${EACH_ID}`,
          method: 'thread/read',
          params: { threadId: EACH_ID }
        }),
        JSON.stringify({
          id: `${LISTS_ONES_COMMANDS}${EACH_ID}`,
          method: 'thread/backgroundTerminals/list',
          params: { threadId: EACH_ID }
        })
      ],
      rests: [
        { heard: String.raw`^\{"id":"${READS_ONE}${EACH_ID}","result"`, isAtRest: AT_REST },
        {
          heard: String.raw`^\{"id":"${LISTS_ONES_COMMANDS}${EACH_ID}"`,
          isAtRest: String.raw`"result":\{"data":\[\]`
        }
      ]
    },
    rests: [
      {
        heard: String.raw`"id":"${KEEPS_ITS_THREAD}"`,
        isAtRest: String.raw`^\{"id":"${KEEPS_ITS_THREAD}","result"|"message":"no rollout found|"code":-32601`
      },
      {
        heard: String.raw`^\{"id":"${READS_ITS_STATE}","result"`,
        isAtRest: AT_REST
      },
      {
        heard: String.raw`^\{"id":"${LISTS_ITS_COMMANDS}"`,
        isAtRest: String.raw`"result":\{"data":\[\]`
      }
    ]
  }
}

const SERVER_OUTLIVES_ITS_SCREEN_S = 10

// PLATFORM§98
const SERVER_ENDS_WITH_ITS_SCREEN = `f=$1; shift
set -m
( trap '' HUP INT TERM
  while kill -0 $$ 2>/dev/null; do sleep 1; done
  sleep ${SERVER_OUTLIVES_ITS_SCREEN_S}
  p=$(cat "$f" 2>/dev/null) || exit 0
  case "$(ps -p "$p" -o args= 2>/dev/null)" in *app-server*) kill -TERM -"$p" 2>/dev/null ;; esac
) </dev/null >/dev/null 2>&1 &
set +m
exec "$@"`

export function screenThatEndsItsServer(
  serverPidFile: string,
  screen: string[]
): { executable: string; argv: string[] } {
  return {
    executable: '/bin/sh',
    argv: ['-c', SERVER_ENDS_WITH_ITS_SCREEN, 'sh', serverPidFile, ...screen]
  }
}

const TRY_AGAIN_ROW = /Couldn.t reconnect to the app server/
const RETRY_WITH_CTRL_R = /press Ctrl\+R to retry/
export const ENTER = '\r'
const CTRL_R = '\x12'

// CODEX§47
export function screenKeyThatReconnects(lines: string[] | undefined): string | undefined {
  for (const line of [...(lines ?? [])].reverse()) {
    if (RETRY_WITH_CTRL_R.test(line)) return CTRL_R
    if (TRY_AGAIN_ROW.test(line)) return ENTER
  }
  return undefined
}
