import { app } from 'electron'
import fs from 'fs'
import path from 'path'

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

// ADR-0059
export function shippedNode(): string {
  const node = path.join(vendorPath('node'), 'bin', 'node')
  if (!app.isPackaged && !fs.existsSync(node))
    throw new Error(`${node} is missing: run node scripts/fetch-vendor.cjs`)
  return node
}

// ADR-0060 ADR-0061
export function terminalHostProgram(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'terminal-host', 'terminalHost.js')
    : path.join(__dirname, 'terminalHost.js')
}
