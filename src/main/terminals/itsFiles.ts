import fs from 'fs'
import path from 'path'
import { holderFileOf, socketOf } from './wire'

// ADR-0062
export function removeItsFiles(folder: string, hostPid: number): void {
  for (const name of [socketOf, holderFileOf])
    try {
      fs.rmSync(path.join(folder, name(hostPid)), { force: true, recursive: true })
    } catch (error) {
      console.error(error)
    }
}
