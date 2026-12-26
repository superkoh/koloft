import fs from 'fs'
import path from 'path'
import { app } from 'electron'
import { encodeCwd } from '@shared/cwdKey'

export interface HomeAndWorkspaces {
  home: string
  workspacePaths: readonly string[]
}

const BROUGHT_ONCE = 'brought-from-old-home'
const SURELY_ONE_FOLDER_ONCE_ENCODED = /^[a-zA-Z0-9]+$/

export function notesFileFor(baseDir: string, wsPath: string): string {
  return path.join(baseDir, encodeCwd(wsPath), 'notes.md')
}

function hasText(file: string): boolean {
  return fs.existsSync(file) && fs.readFileSync(file, 'utf8').trim() !== ''
}

function bringNoteFromOldHome(baseDir: string, wsPath: string, now: HomeAndWorkspaces): void {
  if (!`${wsPath}/`.startsWith(`${now.home}/`)) return
  const file = notesFileFor(baseDir, wsPath)
  const broughtOnce = path.join(path.dirname(file), BROUGHT_ONCE)
  if (fs.existsSync(broughtOnce) || hasText(file)) return

  const homesFolder = path.join(path.dirname(now.home), '/')
  const underHome = wsPath.slice(now.home.length)
  const start = encodeCwd(homesFolder)
  const end = encodeCwd(underHome)
  const namesInWorkspacePaths = now.workspacePaths
    .filter((p) => p.startsWith(homesFolder))
    .map((p) => p.slice(homesFolder.length).split('/')[0])
  const namesInNoteFolders = fs
    .readdirSync(baseDir)
    .filter((dir) => dir.startsWith(start) && dir.endsWith(end))
    .map((dir) => dir.slice(start.length, dir.length - end.length))
    .filter((name) => SURELY_ONE_FOLDER_ONCE_ENCODED.test(name))

  const [newest] = [...new Set([...namesInWorkspacePaths, ...namesInNoteFolders])]
    .map((name) => homesFolder + name)
    .filter((oldHome) => !fs.existsSync(oldHome))
    .map((oldHome) => notesFileFor(baseDir, oldHome + underHome))
    .filter(hasText)
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
  if (!newest) return
  fs.copyFileSync(newest, file)
  fs.writeFileSync(broughtOnce, '')
}

export function ensureNotesFile(baseDir: string, wsPath: string, now: HomeAndWorkspaces): string {
  const file = notesFileFor(baseDir, wsPath)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.closeSync(fs.openSync(file, 'a'))
  bringNoteFromOldHome(baseDir, wsPath, now)
  return file
}

export function notesBaseDir(): string {
  return path.join(app.getPath('userData'), 'notes')
}
