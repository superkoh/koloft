import path from 'path'
import { shq } from '@shared/shellQuote'
import { unpackedModulePath } from './shippedFiles'

// CC§6
export interface StatusLineSetting {
  type: 'command'
  command: string
  padding: number
}

export interface StatuslinePaths {
  wrapper: string
  config: string
}

// CC§6
export function statusLineSetting(paths: StatuslinePaths): StatusLineSetting {
  return { type: 'command', command: shq(paths.wrapper), padding: 0 }
}

export function bundlePath(): string {
  return unpackedModulePath('ccstatusline', 'dist', 'ccstatusline.js')
}

export const EXEC_MARKER = '# koloft-exec: '

export const compileCacheIn = (dir: string): string => path.join(dir, 'vcache')
