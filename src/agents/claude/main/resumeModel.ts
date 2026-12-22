import path from 'path'
import { namedModel } from '@shared/cronModels'
import { shortModelName } from '@shared/modelNames'
import type { Machine } from '../../../main/host/machine'
import { textOrNull } from '../../../main/mcpServers'
import {
  findTranscript,
  lastModelThatAnswered,
  modelThatAnswered,
  PROJECTS_ROOT
} from './sessionTracker'

// CC§3
const SETTINGS_KEEP_ONE_VERSION_OR_OPUSPLAN = /"model"\s*:\s*"(opusplan|claude-)/

const THE_SETTINGS_DECIDE = 'the settings decide'

// CC§3
const LAST_REPLY_ON_THE_MACHINE = `cd "$HOME/.claude" || exit 0
grep -Eq '"model"[[:space:]]*:[[:space:]]*"(opusplan|claude-)' settings.json 2>/dev/null && echo '${THE_SETTINGS_DECIDE}' && exit 0
grep -h '"type":"assistant"' projects/*/"$1".jsonl 2>/dev/null | grep -v -e '"model":"<synthetic>"' -e '"isSidechain":true' | tail -n 1`

const newestOfItsFamily = (model: string | undefined): string | undefined =>
  model && namedModel('claude', shortModelName('claude', model))?.id

async function lastModelHere(sessionId: string): Promise<string | undefined> {
  const settings = await textOrNull(path.join(path.dirname(PROJECTS_ROOT), 'settings.json'))
  if (settings && SETTINGS_KEEP_ONE_VERSION_OR_OPUSPLAN.test(settings)) return THE_SETTINGS_DECIDE
  const file = findTranscript(PROJECTS_ROOT, sessionId)
  return file ? lastModelThatAnswered(file) : undefined
}

async function lastModelOnMachine(
  machine: Pick<Machine, 'sh'>,
  sessionId: string
): Promise<string | undefined> {
  const { stdout } = await machine.sh(LAST_REPLY_ON_THE_MACHINE, [sessionId])
  const said = stdout.toString('utf8')
  return said.trim() === THE_SETTINGS_DECIDE ? THE_SETTINGS_DECIDE : modelThatAnswered(said)
}

export async function modelToResumeOn(
  sessionId: string,
  machine?: Pick<Machine, 'sh'>,
  pickedSinceItsLastReply?: string
): Promise<string | undefined> {
  const answered = machine ? lastModelOnMachine(machine, sessionId) : lastModelHere(sessionId)
  const last = await answered.catch(() => undefined)
  if (last === THE_SETTINGS_DECIDE) return undefined
  return newestOfItsFamily(pickedSinceItsLastReply) ?? newestOfItsFamily(last)
}
