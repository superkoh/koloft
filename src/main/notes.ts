import { createHash } from 'crypto'
import fs from 'fs'
import path from 'path'
import { app } from 'electron'
import { writePrivateAtomically } from '@core/privateFile'
import { encodeCwd } from '@shared/cwdKey'
import type { MovedRow } from '@shared/movedRow'
import { isAnOldHome } from './movedHome'

export interface HomeAndWorkspaces {
  home: string
  workspacePaths: readonly string[]
}

const NEVER_BRING_AN_OLD_NOTE_AGAIN = 'old-home-settled'
const SURELY_ONE_FOLDER_ONCE_ENCODED = /^[a-zA-Z0-9]+$/
const LETTERS_THAT_ALL_ENCODE_ALIKE = /[^ -~]/
const WHO_KEEPS_THE_FIRST_NOTE = 'workspace-path'

const inAnyLetterCase = (wsPath: string): string => wsPath.toLowerCase()

function whoKeepsTheFirstNote(folder: string): string | undefined {
  const file = path.join(folder, WHO_KEEPS_THE_FIRST_NOTE)
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined
}

const folderBesideTheFirst = (folder: string, wsPath: string): string =>
  path.join(folder, createHash('sha256').update(inAnyLetterCase(wsPath)).digest('hex'))

export function notesFileFor(baseDir: string, wsPath: string): string {
  const folder = path.join(baseDir, encodeCwd(wsPath))
  const me = inAnyLetterCase(wsPath)
  const isTheFirst = (whoKeepsTheFirstNote(folder) ?? me) === me
  return path.join(isTheFirst ? folder : folderBesideTheFirst(folder, wsPath), 'notes.md')
}

function hasText(file: string): boolean {
  return fs.existsSync(file) && fs.readFileSync(file, 'utf8').trim() !== ''
}

function settledMark(noteFile: string): string {
  return path.join(path.dirname(noteFile), NEVER_BRING_AN_OLD_NOTE_AGAIN)
}

function newestNoteOfAnOldHome(
  baseDir: string,
  wsPath: string,
  { home, workspacePaths }: HomeAndWorkspaces
): string | undefined {
  const homesFolder = path.join(path.dirname(home), '/')
  const underHome = wsPath.slice(home.length)
  const start = encodeCwd(homesFolder)
  const end = encodeCwd(underHome)
  const namesInWorkspacePaths = workspacePaths
    .filter((p) => p.startsWith(homesFolder))
    .map((p) => p.slice(homesFolder.length).split('/')[0])
  const namesInNoteFolders = fs
    .readdirSync(baseDir)
    .filter((dir) => dir.startsWith(start) && dir.endsWith(end))
    .map((dir) => dir.slice(start.length, dir.length - end.length))
    .filter((name) => SURELY_ONE_FOLDER_ONCE_ENCODED.test(name))
  const onlyAListedPathIsSure = LETTERS_THAT_ALL_ENCODE_ALIKE.test(underHome)

  return [...new Set([...namesInWorkspacePaths, ...namesInNoteFolders])]
    .map((name) => homesFolder + name)
    .filter((oldHome) => !onlyAListedPathIsSure || workspacePaths.includes(oldHome + underHome))
    .filter((oldHome) => isAnOldHome(oldHome, home))
    .map((oldHome) => notesFileFor(baseDir, oldHome + underHome))
    .filter((note) => hasText(note) || fs.existsSync(settledMark(note)))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0]
}

function bringNoteFromOldHome(baseDir: string, wsPath: string, now: HomeAndWorkspaces): void {
  if (!`${wsPath}/`.startsWith(`${now.home}/`)) return
  const file = notesFileFor(baseDir, wsPath)
  if (fs.existsSync(settledMark(file))) return
  if (!hasText(file)) {
    const old = newestNoteOfAnOldHome(baseDir, wsPath, now)
    if (!old) return
    fs.writeFileSync(file, fs.readFileSync(old))
  }
  fs.writeFileSync(settledMark(file), '')
}

function giveEachItsOwn(baseDir: string, wsPath: string, workspacePaths: readonly string[]): void {
  const folder = path.join(baseDir, encodeCwd(wsPath))
  if (!fs.existsSync(folder) || whoKeepsTheFirstNote(folder) !== undefined) return
  const keeper = inAnyLetterCase(wsPath)
  const folderOnDisk = (p: string): string => inAnyLetterCase(encodeCwd(p))
  const alsoShowedIt = workspacePaths.filter(
    (p) => folderOnDisk(p) === folderOnDisk(wsPath) && inAnyLetterCase(p) !== keeper
  )
  const shared = ['notes.md', NEVER_BRING_AN_OLD_NOTE_AGAIN].filter((name) =>
    fs.existsSync(path.join(folder, name))
  )
  for (const own of alsoShowedIt.map((p) => folderBesideTheFirst(folder, p))) {
    fs.mkdirSync(own, { recursive: true })
    for (const name of shared) fs.copyFileSync(path.join(folder, name), path.join(own, name))
  }
  writePrivateAtomically(path.join(folder, WHO_KEEPS_THE_FIRST_NOTE), keeper)
}

function endTheSharing(baseDir: string, wsPath: string, workspacePaths: readonly string[]): void {
  try {
    giveEachItsOwn(baseDir, wsPath, workspacePaths)
  } catch (err) {
    console.error('[koloft] could not give a workspace a note of its own:', err)
  }
}

export function shareNoNoteFromNowOn(baseDir: string, workspacePaths: readonly string[]): void {
  for (const wsPath of workspacePaths) endTheSharing(baseDir, wsPath, workspacePaths)
}

export function ensureNotesFile(baseDir: string, wsPath: string, now: HomeAndWorkspaces): string {
  fs.mkdirSync(path.join(baseDir, encodeCwd(wsPath)), { recursive: true })
  endTheSharing(baseDir, wsPath, now.workspacePaths)
  const file = notesFileFor(baseDir, wsPath)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.closeSync(fs.openSync(file, 'a'))
  try {
    bringNoteFromOldHome(baseDir, wsPath, now)
  } catch (err) {
    console.error('[koloft] could not bring a note over from an old home folder:', err)
  }
  return file
}

export function keepTheOldNoteToo(baseDir: string, { from, to }: MovedRow): void {
  const [old, now] = [from, to].map((wsPath) => notesFileFor(baseDir, wsPath))
  if (!hasText(old) || !hasText(now)) return
  const text = fs.readFileSync(now, 'utf8')
  const there = new Set(text.split('\n').map((line) => line.trim()))
  const missing = fs
    .readFileSync(old, 'utf8')
    .split('\n')
    .filter((line) => !line.trim() || !there.has(line.trim()))
    .join('\n')
    .trim()
  if (missing) fs.writeFileSync(now, `${text.trimEnd()}\n\n${missing}\n`)
}

export function notesBaseDir(): string {
  return path.join(app.getPath('userData'), 'notes')
}
