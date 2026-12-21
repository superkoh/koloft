import fs from 'fs'
import path from 'path'
import { record } from '@core/unknownValue'

const FILE_NAME = 'codex-turns-running-on-machines.json'

export class TurnsLeftRunning {
  private constructor(private file: string) {}

  static besideTheStore(storeFile: string): TurnsLeftRunning {
    return new TurnsLeftRunning(path.join(path.dirname(storeFile), FILE_NAME))
  }

  started(threadId: string, turnId: string): void {
    this.change(threadId, turnId)
  }

  over(threadId: string): void {
    this.change(threadId, undefined)
  }

  of(threadId: string): string | undefined {
    return this.read()[threadId]
  }

  forget(threadId: string, turnId: string): void {
    if (this.of(threadId) === turnId) this.over(threadId)
  }

  private read(): Record<string, string> {
    try {
      const all = record(JSON.parse(fs.readFileSync(this.file, 'utf8')))
      return Object.fromEntries(
        Object.entries(all).filter((e): e is [string, string] => typeof e[1] === 'string')
      )
    } catch {
      return {}
    }
  }

  private change(threadId: string, turnId: string | undefined): void {
    const all = this.read()
    if (all[threadId] === turnId) return
    if (turnId === undefined) delete all[threadId]
    else all[threadId] = turnId
    const next = `${this.file}.${process.pid}.next`
    try {
      fs.writeFileSync(next, JSON.stringify(all), { mode: 0o600 })
      fs.renameSync(next, this.file)
    } catch {}
  }
}
