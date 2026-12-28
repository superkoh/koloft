import { AGENT_MANIFESTS, INSTRUCTION_FILES } from '@core/agent/registry'
import type { PreviewKind } from './types'

const EXT_MAP: Record<string, PreviewKind> = {
  '.md': 'markdown',
  '.markdown': 'markdown',
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.gif': 'image',
  '.svg': 'image',
  '.webp': 'image',
  '.bmp': 'image',
  '.pdf': 'pdf'
}

export function extOf(p: string): string {
  const i = p.lastIndexOf('.')
  if (i < 0) return ''
  return p.slice(i).toLowerCase()
}

export function basename(p: string): string {
  const parts = p.split(/[\\/]/)
  return parts[parts.length - 1] || p
}

export function dirname(p: string): string {
  const i = p.replace(/[\\/]+$/, '').search(/[\\/][^\\/]*$/)
  if (i < 0) return ''
  return i === 0 ? '/' : p.slice(0, i)
}

export function previewKindForPath(p: string): PreviewKind | null {
  return EXT_MAP[extOf(p)] ?? null
}

export const PREVIEW_EXTENSIONS: readonly string[] = Object.keys(EXT_MAP)

const WEB_PAGE_EXTENSIONS = ['.html', '.htm']

export function isWebPagePath(p: string): boolean {
  return WEB_PAGE_EXTENSIONS.includes(extOf(p))
}

export function isReaderDocPath(p: string): boolean {
  return previewKindForPath(p) === 'markdown' || isWebPagePath(p)
}

function folderAnywhereInPath(folder: string): RegExp {
  const name = folder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const anyOneFolderName = name.replace(/\\\*/g, '[^/]+')
  return new RegExp(`/${anyOneFolderName}/`)
}

const FOLDERS_AN_AGENT_READS_ITS_OWN_TEXT_FROM = [
  ...new Set(
    AGENT_MANIFESTS.flatMap((agent) => [
      ...Object.values(agent.skillFolders).flatMap((place) => [...place.skills, ...place.commands]),
      ...agent.subagentFolders,
      ...agent.memoryFoldersItsFileToolsWrite,
      ...agent.instructionFolders
    ])
  )
].map(folderAnywhereInPath)

// CC§9 CODEX§17 AGY§31
const PATHS_WRITTEN_FOR_THE_AGENT: readonly RegExp[] = [
  /\/SKILL\.md$/,
  /\/skills\/[^/]+\/references\//,
  ...FOLDERS_AN_AGENT_READS_ITS_OWN_TEXT_FROM
]

export function writtenForTheAgent(src: string): boolean {
  return (
    INSTRUCTION_FILES.includes(basename(src)) ||
    PATHS_WRITTEN_FOR_THE_AGENT.some((p) => p.test(src))
  )
}

export type ReadErrorState = 'missing' | 'tooLarge' | 'binary' | 'unreachable' | 'error'

export function stateAfterReadError(message: string, firstRead: boolean): ReadErrorState | null {
  if (message.includes('KOLOFT_READ_FAILED') || message.includes('KOLOFT_NOT_FILE'))
    return 'missing'
  if (message.includes('KOLOFT_TOO_LARGE')) return 'tooLarge'
  if (message.includes('KOLOFT_BINARY')) return 'binary'
  if (!firstRead) return null
  return message.includes('KOLOFT_UNREACHABLE') ? 'unreachable' : 'error'
}

export type PreviewProblem = 'missing' | 'tooLarge' | 'unreachable' | 'error'

export function previewProblemOf(message: string): PreviewProblem {
  if (message.includes('KOLOFT_TOO_LARGE')) return 'tooLarge'
  if (message.includes('KOLOFT_UNREACHABLE')) return 'unreachable'
  if (/KOLOFT_GONE|KOLOFT_NOT_FILE|ENOENT|ENOTDIR|EISDIR/.test(message)) return 'missing'
  return 'error'
}

export const VIEWABLE_EXTENSIONS: readonly string[] = [
  ...PREVIEW_EXTENSIONS,
  ...WEB_PAGE_EXTENSIONS
]
