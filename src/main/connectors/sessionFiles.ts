import path from 'path'
import { INSTRUCTION_FILES } from '@core/agent/registry'
import type { AgentCaller } from '@core/command'
import type { SessionFiles } from '@core/connector'
import { errorText } from '@core/errorText'
import { barePath, formatRemoteKey, parseRemoteKey } from '@shared/remoteKey'
import type { Host } from '../host/host'

export const SESSION_FILE_MAX_BYTES = 32 * 1024 * 1024
const NAME_BYTES_THAT_LEAVE_ROOM_FOR_A_NUMBER = 200
const NUMBERS_TRIED = 100
const NOT_FOR_A_FILE_NAME = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu
const asTheDiskCompares = (text: string): string => text.normalize('NFKC').toUpperCase()
const AGENTS_READ_FILES_CALLED = new Set(
  INSTRUCTION_FILES.map((file) => asTheDiskCompares(file.split('.')[0]))
)

function agentsReadItByThemselves(name: string): boolean {
  const pieces = asTheDiskCompares(name).split('.')
  return pieces.at(-1) === 'MD' && AGENTS_READ_FILES_CALLED.has(pieces[0])
}

const WHY_NOT: Record<string, string> = {
  KOLOFT_NO_PERM: 'Koloft may not write there',
  KOLOFT_DIR_GONE: 'the folder is gone',
  KOLOFT_UNREACHABLE: 'its machine did not answer'
}

function cutToBytes(text: string, bytes: number): string {
  let out = ''
  let used = 0
  for (const char of text) {
    used += Buffer.byteLength(char)
    if (used > bytes) break
    out += char
  }
  return out
}

function withoutDotsAround(name: string): string {
  const isDotOrSpace = (char: string): boolean => char === '.' || !char.trim()
  let from = 0
  let to = name.length
  while (from < to && isDotOrSpace(name[from])) from++
  while (from < to && isDotOrSpace(name[to - 1])) to--
  return name.slice(from, to)
}

export function nameAStrangerMayGive(raw: string): string {
  const last = raw.split(/[\\/]/).pop() ?? ''
  const clean = withoutDotsAround(last.replace(NOT_FOR_A_FILE_NAME, ''))
  if (!clean) return 'attachment'
  const extension = cutToBytes(path.extname(clean), NAME_BYTES_THAT_LEAVE_ROOM_FOR_A_NUMBER / 2)
  const stem = path.basename(clean, path.extname(clean))
  const name =
    cutToBytes(stem, NAME_BYTES_THAT_LEAVE_ROOM_FOR_A_NUMBER - Buffer.byteLength(extension)) +
    extension
  return agentsReadItByThemselves(name) ? `attached ${name}` : name
}

function numbered(name: string, n: number): string {
  if (n === 1) return name
  const extension = path.extname(name)
  return `${path.basename(name, extension)} ${n}${extension}`
}

export function filesOfSession(
  { cwd, session }: AgentCaller,
  hosts: { of(p: string): Host }
): SessionFiles {
  const machine = session.remote?.host ?? parseRemoteKey(session.cwd)?.host
  const onItsMachine = (p: string): string => (machine ? formatRemoteKey(machine, barePath(p)) : p)
  return {
    read: async (file) => {
      const typed = onItsMachine(path.resolve(barePath(cwd), file))
      const host = hosts.of(typed)
      const [folder, at] = await Promise.all([
        host.realPath(onItsMachine(session.cwd)),
        host.realPath(typed)
      ])
      const inFolder = path.relative(barePath(folder), barePath(at))
      return {
        whereItReallyIs: inFolder.startsWith('..') ? barePath(at) : inFolder,
        bytes: await host.readBytes(at, SESSION_FILE_MAX_BYTES)
      }
    },
    saveNew: async (rawName, bytes) => {
      const folder = onItsMachine(session.cwd)
      const name = nameAStrangerMayGive(rawName)
      for (let n = 1; n <= NUMBERS_TRIED; n++) {
        try {
          const made = await hosts.of(folder).createFile(folder, numbered(name, n), bytes)
          return barePath(made.path)
        } catch (error) {
          const code = errorText(error)
          if (code === 'KOLOFT_EXISTS') continue
          throw new Error(
            `koloft: nothing was saved in ${session.cwd}: ${WHY_NOT[code] ?? 'the file could not be written'}.`
          )
        }
      }
      throw new Error(`koloft: nothing was saved: ${session.cwd} is full of files with that name.`)
    }
  }
}
