import fs from 'fs'
import path from 'path'
import type { ReportedTask } from '@shared/sessionEvent'
import { descendants, type ProcessTable } from '../../../main/processTable'
import { makeExec, type Exec } from '../../../main/taskProcs'
import { looksLikeClaude } from './claudeLiveness'
import type { ToolShellOnMachine } from './machineToolShells'

export type ShellProc = Omit<ToolShellOnMachine, 'output'>

export interface TaskProcs {
  at: number
  shells: Map<string, ShellProc>
}

const INSPECTION_DEADLINE_MS = 5000
const defaultExec: Exec = makeExec(INSPECTION_DEADLINE_MS)

// CC§8
function taskOutputWrittenBy(stdout: string): Map<number, string> {
  const out = new Map<number, string>()
  let pid = 0
  let fd = ''
  let writes = false
  for (const line of stdout.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1))
    else if (line.startsWith('f')) {
      fd = line.slice(1)
      writes = false
    } else if (line.startsWith('a')) writes = /[wu]/.test(line)
    else if (line.startsWith('n') && pid && writes && /\/tasks\/[^/]+\.output$/.test(line)) {
      if (fd === '1' || !out.has(pid)) out.set(pid, line.slice(1))
    }
  }
  return out
}

function parseLsofPids(stdout: string): Set<number> {
  const out = new Set<number>()
  for (const line of stdout.split('\n')) if (line.startsWith('p')) out.add(Number(line.slice(1)))
  return out
}

async function listeningPids(pids: number[], exec: Exec): Promise<Set<number>> {
  if (!pids.length) return new Set()
  return parseLsofPids(
    await exec('lsof', ['-a', '-p', pids.join(','), '-iTCP', '-sTCP:LISTEN', '-Fp'])
  )
}

interface ClaudeShells {
  outputOf: Map<number, string>
  listening: Set<number>
}

const claudeShellsOf = new WeakMap<ProcessTable, Promise<ClaudeShells | null>>()

// CC§8
function childrenLeadingTheirOwnGroup(table: ProcessTable, pid: number): number[] {
  return (table.childrenOf.get(pid) ?? []).filter((k) => table.byPid.get(k)?.pgid === k)
}

function anAncestorWritesTheSameOutput(
  table: ProcessTable,
  pid: number,
  outputOf: Map<number, string>
): boolean {
  const name = outputOf.get(pid)
  const seen = new Set([pid])
  for (let p = table.byPid.get(pid)?.ppid; p !== undefined && !seen.has(p);) {
    if (outputOf.get(p) === name) return true
    seen.add(p)
    p = table.byPid.get(p)?.ppid
  }
  return false
}

// CC§8
async function readClaudeShells(table: ProcessTable, exec: Exec): Promise<ClaudeShells | null> {
  const mayBeShells = table.rows
    .filter((row) => looksLikeClaude(row.command))
    .flatMap((row) => childrenLeadingTheirOwnGroup(table, row.pid))
  if (!mayBeShells.length) return { outputOf: new Map(), listening: new Set() }
  const aliveWhicheverChildEnds = process.pid
  const parents = mayBeShells.flatMap((pid) => table.byPid.get(pid)?.ppid ?? [])
  const asked = [...new Set([aliveWhicheverChildEnds, ...parents, ...mayBeShells])].join(',')
  const files = await exec('lsof', ['-n', '-P', '-a', '-p', asked, '-Ffan'])
  if (!files.trim()) return null
  const writtenBy = taskOutputWrittenBy(files)
  const outputOf = new Map(
    mayBeShells.flatMap((pid): [number, string][] => {
      const output = writtenBy.get(pid)
      return output && !anAncestorWritesTheSameOutput(table, pid, writtenBy) ? [[pid, output]] : []
    })
  )
  const listening = await listeningPids(
    [...outputOf.keys()].flatMap((pid) => descendants(table, pid)),
    exec
  )
  return { outputOf, listening }
}

// CC§2 CC§8
export const isTaskOutputOf =
  (sessionId: string, listed: readonly ReportedTask[]) =>
  (output: string): boolean =>
    path.dirname(output).endsWith(`/${sessionId}/tasks`) ||
    listed.some(({ id }) => output.endsWith(`/tasks/${id}.output`))

// CC§5 CC§8
export async function inspectTaskProcs(
  table: ProcessTable | null,
  rootPid: number,
  isOurs: (output: string) => boolean,
  exec: Exec = defaultExec
): Promise<TaskProcs | null> {
  if (!table) return null
  if (!looksLikeClaude(table.byPid.get(rootPid)?.command ?? '')) return null
  const result: TaskProcs = { at: table.at, shells: new Map() }
  let read = claudeShellsOf.get(table)
  if (!read) claudeShellsOf.set(table, (read = readClaudeShells(table, exec)))
  const seen = await read
  if (!seen) return null
  const found = await Promise.all(
    [...seen.outputOf].map(async ([pid, name]): Promise<[string, ShellProc] | null> => {
      if (!isOurs(name)) return null
      const tree = descendants(table, pid)
      return [
        path.basename(name, '.output'),
        {
          pid,
          ageMs: table.byPid.get(pid)?.ageMs ?? 0,
          listening: tree.some((p) => seen.listening.has(p)),
          cpuMsByPid: new Map(tree.map((p) => [p, table.byPid.get(p)?.cpuMs ?? 0])),
          outputBytes: await fs.promises.stat(name).then(
            (st) => st.size,
            () => 0
          )
        }
      ]
    })
  )
  for (const entry of found) if (entry) result.shells.set(...entry)
  return result
}
