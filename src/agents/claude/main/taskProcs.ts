import fs from 'fs'
import path from 'path'
import { descendants, type ProcessTable } from '../../../main/processTable'
import { makeExec, type Exec } from '../../../main/taskProcs'
import { looksLikeClaude } from './claudeLiveness'
import { FIRST_FD_A_SHELL_SAVES_ITS_OUTPUT_ON, type ToolShellOnMachine } from './machineToolShells'

export type ShellProc = Omit<ToolShellOnMachine, 'output'>

export interface TaskProcs {
  at: number
  shells: Map<string, ShellProc>
}

const INSPECTION_DEADLINE_MS = 5000
const defaultExec: Exec = makeExec(INSPECTION_DEADLINE_MS)

// CC§8
function isToolShell(command: string): boolean {
  return /shell-snapshots/.test(command) || /(^|\/)(zsh|bash|sh) -c .*\beval\b/.test(command)
}

// CC§8
function taskOutputHeldBy(stdout: string): Map<number, string> {
  const out = new Map<number, string>()
  let pid = 0
  let fd = ''
  for (const line of stdout.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1))
    else if (line.startsWith('f')) fd = line.slice(1)
    else if (line.startsWith('n') && pid && /\/tasks\/[^/]+\.output$/.test(line)) {
      if (fd === '1') out.set(pid, line.slice(1))
      else if (Number(fd) >= FIRST_FD_A_SHELL_SAVES_ITS_OUTPUT_ON && !out.has(pid))
        out.set(pid, line.slice(1))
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

function toolShellsUnder(table: ProcessTable, pid: number): number[] {
  return (table.childrenOf.get(pid) ?? []).filter((k) =>
    isToolShell(table.byPid.get(k)?.command ?? '')
  )
}

function anAncestorHoldsTheSameOutput(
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
  const shells = table.rows
    .filter((row) => looksLikeClaude(row.command) && !isToolShell(row.command))
    .flatMap((row) => toolShellsUnder(table, row.pid))
  if (!shells.length) return { outputOf: new Map(), listening: new Set() }
  const [files, listening] = await Promise.all([
    exec('lsof', ['-n', '-P', '-a', '-p', shells.join(','), '-Ffn']),
    listeningPids(
      shells.flatMap((pid) => descendants(table, pid)),
      exec
    )
  ])
  if (!files.trim()) return null
  return { outputOf: taskOutputHeldBy(files), listening }
}

// CC§2 CC§5 CC§8
export async function inspectTaskProcs(
  table: ProcessTable | null,
  rootPid: number,
  sessionId: string,
  exec: Exec = defaultExec
): Promise<TaskProcs | null> {
  if (!table) return null
  if (!looksLikeClaude(table.byPid.get(rootPid)?.command ?? '')) return null
  const result: TaskProcs = { at: table.at, shells: new Map() }
  let read = claudeShellsOf.get(table)
  if (!read) claudeShellsOf.set(table, (read = readClaudeShells(table, exec)))
  const seen = await read
  if (!seen) return null
  const sessionTasks = path.sep + path.join(sessionId, 'tasks')
  const found = await Promise.all(
    [...seen.outputOf].map(async ([pid, name]): Promise<[string, ShellProc] | null> => {
      if (!path.dirname(name).endsWith(sessionTasks)) return null
      if (anAncestorHoldsTheSameOutput(table, pid, seen.outputOf)) return null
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
