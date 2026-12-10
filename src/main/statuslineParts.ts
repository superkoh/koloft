import { app } from 'electron'
import path from 'path'
import { shq } from '@shared/shellQuote'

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

// PLATFORM§4
export function unpackedModulePath(...parts: string[]): string {
  const raw = path.resolve(__dirname, '..', '..', 'node_modules', ...parts)
  return app.isPackaged
    ? raw.replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`)
    : raw
}

export function vendorPath(name: string): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, name)
    : path.join(__dirname, '..', '..', 'vendor', name)
}

// ADR-0057
export function shippedNode(): string {
  return path.join(vendorPath('node'), 'bin', 'node')
}

export function bundlePath(): string {
  return unpackedModulePath('ccstatusline', 'dist', 'ccstatusline.js')
}

export const EXEC_MARKER = '# koloft-exec: '

export const compileCacheIn = (dir: string): string => path.join(dir, 'vcache')
