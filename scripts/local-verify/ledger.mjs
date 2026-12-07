import fs from 'node:fs'
import path from 'node:path'
import { exec, git } from './exec.mjs'

export const LEDGER_FOLDER = 'local-verify'
export const LEDGER_FILE = 'ledger.jsonl'
export const LEDGER_KIND = { batchStart: 'batch-start', stamp: 'stamp', batchEnd: 'batch-end' }

export async function ledgerPath({ cwd, run = exec }) {
  const common = await git(run, cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  return path.join(common, LEDGER_FOLDER, LEDGER_FILE)
}

// ADR-0056
export async function appendLedger(entry, { cwd, run = exec, now = () => new Date() }) {
  const file = await ledgerPath({ cwd, run })
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.appendFileSync(file, `${JSON.stringify({ at: now().toISOString(), ...entry })}\n`)
}

export async function readLedger({ cwd, run = exec }) {
  const file = await ledgerPath({ cwd, run })
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l))
}
