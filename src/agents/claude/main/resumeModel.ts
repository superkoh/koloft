import path from 'path'
import { namedModel } from '@shared/cronModels'
import { shortModelName } from '@shared/modelNames'
import type { Machine } from '../../../main/host/machine'
import { textOrNull } from '../../../main/mcpServers'
import {
  findTranscript,
  modelNamedIn,
  modelOutsideSkillTurns,
  PROJECTS_ROOT
} from './sessionTracker'

// CC§3
const SETTINGS_KEEP_ONE_VERSION_OR_OPUSPLAN = /"model"\s*:\s*"(opusplan|claude-)/

const THE_SETTINGS_DECIDE = 'the settings decide'

// CC§3
const RECORD_NAMING_THE_MODEL_ON_THE_MACHINE = String.raw`cd "$HOME/.claude" || exit 0
grep -Eq '"model"[[:space:]]*:[[:space:]]*"(opusplan|claude-)' settings.json 2>/dev/null && echo '${THE_SETTINGS_DECIDE}' && exit 0
grep -hE '"type":"(assistant|user|command_permissions|model)"' projects/*/"$1".jsonl 2>/dev/null | LC_ALL=C awk '
function has(text) { return index($0, text) > 0 }
has("\"isSidechain\":true") || has("\"model\":\"<synthetic>\"") || has("\"type\":\"tool_result\"") { next }
has("\"type\":\"assistant\"") { if (!skill) { own = $0; told = "" } next }
has("\"type\":\"user\"") { if (!has("\"isMeta\":true") && !has("\"isCompactSummary\":true")) { skill = 0; told = "" } next }
has("\"type\":\"command_permissions\"") { if (has("\"model\":\"")) { if (told != "") own = told; told = ""; skill = 1 } next }
has("\"modelId\":\"") { if (!skill) told = $0 }
END { print own }'`

const newestOfItsFamily = (model: string | undefined): string | undefined =>
  model && namedModel('claude', shortModelName('claude', model))?.id

async function lastModelHere(sessionId: string): Promise<string | undefined> {
  const settings = await textOrNull(path.join(path.dirname(PROJECTS_ROOT), 'settings.json'))
  if (settings && SETTINGS_KEEP_ONE_VERSION_OR_OPUSPLAN.test(settings)) return THE_SETTINGS_DECIDE
  const file = findTranscript(PROJECTS_ROOT, sessionId)
  return file ? modelOutsideSkillTurns(file) : undefined
}

async function lastModelOnMachine(
  machine: Pick<Machine, 'sh'>,
  sessionId: string
): Promise<string | undefined> {
  const { stdout } = await machine.sh(RECORD_NAMING_THE_MODEL_ON_THE_MACHINE, [sessionId])
  const said = stdout.toString('utf8')
  return said.trim() === THE_SETTINGS_DECIDE ? THE_SETTINGS_DECIDE : modelNamedIn(said)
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
