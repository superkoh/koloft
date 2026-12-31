import { createHash } from 'crypto'
import fs from 'fs'
import path from 'path'
import { app } from 'electron'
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
const OWN_KEY_LENGTH = 16

export function notesFileFor(baseDir: string, wsPath: string): string {
  const ownKey = createHash('sha256').update(wsPath).digest('hex').slice(0, OWN_KEY_LENGTH)
  return path.join(baseDir, encodeCwd(wsPath), ownKey, 'notes.md')
}

export function noteSharedByLikePaths(baseDir: string, wsPath: string): string {
  return path.join(baseDir, encodeCwd(wsPath), 'notes.md')
}

function noteLastUsedFor(baseDir: string, wsPath: string): string {
  const own = notesFileFor(baseDir, wsPath)
  return fs.existsSync(own) ? own : noteSharedByLikePaths(baseDir, wsPath)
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
    .map((oldHome) => noteLastUsedFor(baseDir, oldHome + underHome))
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

function startFromTheSharedNote(shared: string, file: string): void {
  if (fs.existsSync(settledMark(shared))) fs.writeFileSync(settledMark(file), '')
  if (!fs.existsSync(shared)) return
  const halfCopied = `${file}.half`
  fs.cpSync(shared, halfCopied, { preserveTimestamps: true })
  fs.renameSync(halfCopied, file)
}

export function ensureNotesFile(baseDir: string, wsPath: string, now: HomeAndWorkspaces): string {
  const file = notesFileFor(baseDir, wsPath)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  if (!fs.existsSync(file)) startFromTheSharedNote(noteSharedByLikePaths(baseDir, wsPath), file)
  fs.closeSync(fs.openSync(file, 'a'))
  try {
    bringNoteFromOldHome(baseDir, wsPath, now)
  } catch (err) {
    console.error('[koloft] could not bring a note over from an old home folder:', err)
  }
  return file
}

export function keepTheOldNoteToo(baseDir: string, { from, to }: MovedRow): void {
  const old = noteLastUsedFor(baseDir, from)
  const now = notesFileFor(baseDir, to)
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
