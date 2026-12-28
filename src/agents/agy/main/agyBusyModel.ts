import fs from 'fs'
import { LineTail } from '../../../main/lineTail'
import { stepOf } from './agyStore'

// AGY§22
const A_TRY_THE_MODEL_WAS_TOO_BUSY_FOR =
  /^API error \(attempt \d+\): (?:Error 503,|.*\bUNAVAILABLE \(code 503\))/
const A_TRY_THAT_FAILED_IS_TOLD_WITHIN_MS = 40_000

function saysTheModelIsAtCapacity(line: string): boolean {
  const step = stepOf(line)
  return step?.type === 'ERROR_MESSAGE' && A_TRY_THE_MODEL_WAS_TOO_BUSY_FOR.test(step.error)
}

// AGY§22
export class AgyBusyModel {
  private transcript?: LineTail
  private newest?: string
  private busyAsOf?: number
  private toldInThisTurn = false

  constructor(
    file: string,
    historyReadable: Promise<void> | undefined,
    private tell: (busy: boolean, tell: boolean) => void
  ) {
    const readFrom = (offset: number): void => {
      this.transcript = new LineTail(file, (line) => (this.newest = line), offset)
    }
    const readPastTheHistory = (): void =>
      readFrom(fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0)
    if (historyReadable) void historyReadable.then(readPastTheHistory, readPastTheHistory)
    else readFrom(0)
  }

  look(turn: string | undefined): void {
    this.newest = undefined
    this.transcript?.read()
    if (turn === 'ended') return this.turnEnded()
    if (this.newest === undefined) {
      const quietFor = Date.now() - (this.busyAsOf ?? Date.now())
      if (quietFor > A_TRY_THAT_FAILED_IS_TOLD_WITHIN_MS) this.waitIsOver()
      return
    }
    if (turn !== 'working' || !saysTheModelIsAtCapacity(this.newest)) return this.waitIsOver()
    const waitedAlready = this.busyAsOf !== undefined
    this.busyAsOf = Date.now()
    if (waitedAlready) return
    this.tell(true, !this.toldInThisTurn)
    this.toldInThisTurn = true
  }

  turnEnded(): void {
    this.waitIsOver()
    this.toldInThisTurn = false
  }

  waitIsOver(): void {
    if (this.busyAsOf === undefined) return
    this.busyAsOf = undefined
    this.tell(false, false)
  }
}
