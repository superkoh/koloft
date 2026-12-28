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
  private transcript: LineTail
  private newest?: string
  private busyAsOf?: number
  private toldInThisTurn = false

  constructor(
    file: string,
    resumed: boolean,
    private tell: (busy: boolean, tell: boolean) => void
  ) {
    const linesFromBefore = resumed ? (fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0) : 0
    this.transcript = new LineTail(file, (line) => (this.newest = line), linesFromBefore)
  }

  look(turnRuns: boolean): void {
    this.newest = undefined
    this.transcript.read()
    if (!turnRuns) return
    if (this.newest === undefined) {
      const quietFor = Date.now() - (this.busyAsOf ?? Date.now())
      if (quietFor > A_TRY_THAT_FAILED_IS_TOLD_WITHIN_MS) this.waitIsOver()
      return
    }
    if (!saysTheModelIsAtCapacity(this.newest)) return this.waitIsOver()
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

  private waitIsOver(): void {
    if (this.busyAsOf === undefined) return
    this.busyAsOf = undefined
    this.tell(false, false)
  }
}
