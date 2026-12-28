import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { writeWholeBeforeVisible } from './jsonDrops'
import { noticeLine } from './hookFiles'
import { promptParts } from './launchPrompt'

export const LAUNCHED_WITH_SUFFIX = '.launched'
export const STANDING_SUFFIX = '.standing'
// ADR-0063
export const TOLD_FOLDER_BESIDE_THE_HOOK_FOLDER = 'standing-told'

export interface StandingInstructions {
  text: string
  resumes?: string
}

// CC§23 CODEX§17 AGY§17
export const THE_STANDING_INSTRUCTIONS_CHANGED =
  'Your standing instructions from Koloft and the owner changed since this conversation began. The text below replaces every part of them that starts with "You are running inside Koloft", "Written by the owner", "Connectors assigned to this workspace" or "This project\'s own settings". A task Koloft started you for, and how to send its result back, still hold. Follow the new text from this reply on, also where your earlier replies did otherwise.'
const NONE_ARE_LEFT = 'There are none now.'

export const standingText = (
  koloftPrompt: string | false,
  workspaceParts: readonly string[] = []
): string => promptParts(koloftPrompt, ...workspaceParts).join('\n\n')

export function standingFor(launch: {
  koloftPrompt: string | false
  ownerText: string | undefined
  conductor: boolean
  workspaceParts: readonly string[] | undefined
  resumes: string | undefined
}): StandingInstructions | undefined {
  const { koloftPrompt, ownerText, conductor, workspaceParts, resumes } = launch
  if (ownerText !== undefined || conductor) return undefined
  return { text: standingText(koloftPrompt, workspaceParts), resumes }
}

const versionOf = (text: string): string => crypto.createHash('sha256').update(text).digest('hex')

const standingFile = (text: string): string =>
  `${versionOf(text)}\n${noticeLine(`${THE_STANDING_INSTRUCTIONS_CHANGED}\n\n${text || NONE_ARE_LEFT}`)}\n`

// ADR-0063
export const standingFiles = ({ text, resumes }: StandingInstructions): Record<string, string> => ({
  [LAUNCHED_WITH_SUFFIX]: `${versionOf(text)}\n${resumes ?? ''}\n`,
  [STANDING_SUFFIX]: standingFile(text)
})

export function writeStandingFiles(
  dir: string,
  tabId: string,
  standing: StandingInstructions
): void {
  for (const [suffix, content] of Object.entries(standingFiles(standing)))
    fs.writeFileSync(path.join(dir, tabId + suffix), content)
}

// ADR-0069
export const TOLD_TO_NONE_YET = '*'

// ADR-0063 ADR-0069
export function renewBothStandingFiles(
  dir: string,
  tabId: string,
  standing: StandingInstructions
): void {
  if (!fs.existsSync(path.join(dir, tabId + LAUNCHED_WITH_SUFFIX))) return
  for (const [suffix, content] of Object.entries(standingFiles(standing)))
    writeWholeBeforeVisible(path.join(dir, tabId + suffix), content)
}

// ADR-0062 ADR-0063
export function renewStandingFile(dir: string, tabId: string, text: string): void {
  if (fs.existsSync(path.join(dir, tabId + LAUNCHED_WITH_SUFFIX)))
    writeWholeBeforeVisible(path.join(dir, tabId + STANDING_SUFFIX), standingFile(text))
}
