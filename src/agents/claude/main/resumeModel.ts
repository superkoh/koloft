import fs from 'fs'
import path from 'path'
import { namedModel } from '@shared/cronModels'
import { shortModelName } from '@shared/modelNames'
import type { Machine } from '../../../main/host/machine'
import { textOrNull } from '../../../main/mcpServers'
import { parseRecord } from '../../../main/transcriptRecord'
import {
  findTranscript,
  modelNamedIn,
  modelOutsideSkillTurns,
  PROJECTS_ROOT
} from './sessionTracker'
import {
  MAY_TELL_THE_MODEL,
  OPENS_A_TURN_IN_PERL_AND_AWK,
  SKILL_NAMES_THE_MODEL_IN_PERL_AND_AWK
} from './transcriptModelPatterns'

// CC§3
const SETTINGS_KEEP_ONE_VERSION_OR_OPUSPLAN = /"model"\s*:\s*"(opusplan|claude-)/

const THE_SETTINGS_DECIDE = 'the settings decide'

// CC§3
const RECORD_NAMING_THE_MODEL_ON_THE_MACHINE = `cd "$HOME/.claude" || exit 0
grep -Eq '"model"[[:space:]]*:[[:space:]]*"(opusplan|claude-)' settings.json 2>/dev/null && echo '${THE_SETTINGS_DECIDE}' && exit 0
grep -hE '${MAY_TELL_THE_MODEL}' projects/*/"$1".jsonl 2>/dev/null | LC_ALL=C awk '
/"isSidechain":true|"model":"<synthetic>"/ { next }
${OPENS_A_TURN_IN_PERL_AND_AWK} { skill = 0; told = "" }
${SKILL_NAMES_THE_MODEL_IN_PERL_AND_AWK} { if (told != "") own = told; skill = 1 }
skill { next }
/"type":"assistant"/ { own = $0; told = "" }
/"modelId":"/ { told = $0 }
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
  return said.trim() === THE_SETTINGS_DECIDE ? THE_SETTINGS_DECIDE : modelNamedIn(parseRecord(said))
}

export interface ModelToResumeOn {
  model: string | undefined
  unlessTheCopyNamesIt?: { id: string; model: string }
}

const A_CLAUDE_MODEL_ID = /^(claude-[a-z]+(?:-\d+)+)(?:\[\w+\])?$/

// CC§44
async function isNamedIn(program: string, model: string): Promise<boolean> {
  let endOfThePartBefore = Buffer.alloc(0)
  for await (const part of fs.createReadStream(program, { highWaterMark: 4 * 1024 * 1024 })) {
    const read = Buffer.concat([endOfThePartBefore, part as Buffer])
    if (read.includes(model)) return true
    endOfThePartBefore = read.subarray(-model.length)
  }
  return false
}

const namedIn = new Map<string, Promise<boolean>>()

async function wouldBeSwappedWithoutAWord(program: string, id: string): Promise<boolean> {
  const key = `${program} ${id}`
  const named = namedIn.get(key) ?? isNamedIn(program, id)
  namedIn.set(key, named)
  named.catch(() => namedIn.delete(key))
  return !(await named)
}

export async function modelToResumeOn(
  sessionId: string,
  { machine, koloftsCopy }: { machine?: Pick<Machine, 'sh'>; koloftsCopy?: string },
  pickedSinceItsLastReply?: string
): Promise<ModelToResumeOn> {
  const answered = machine ? lastModelOnMachine(machine, sessionId) : lastModelHere(sessionId)
  const last = await answered.catch(() => undefined)
  if (last === THE_SETTINGS_DECIDE) return { model: undefined }
  const model = newestOfItsFamily(pickedSinceItsLastReply) ? pickedSinceItsLastReply : last
  const isJustAFamily = !!model && !A_CLAUDE_MODEL_ID.test(model)
  const meant = isJustAFamily && newestOfItsFamily(last) === newestOfItsFamily(model) ? last : model
  const id = meant && A_CLAUDE_MODEL_ID.exec(meant)?.[1]
  if (id && koloftsCopy && (await wouldBeSwappedWithoutAWord(koloftsCopy, id)))
    return { model: meant }
  return {
    model: newestOfItsFamily(model),
    unlessTheCopyNamesIt: machine && id ? { id, model: meant } : undefined
  }
}
