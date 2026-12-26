import path from 'path'
import { jsonlUnder } from '@agents/kit/main/usageFiles'
import { storedSessionsUsage } from '@agents/kit/main/storedUsage'
import type { AgentUsage, UsageFile, UsagePlaces } from '@core/agent/usage'
import type { AgentSearch } from '@core/agent/search'
import { snippetAround } from '@core/snippetAround'
import type { CodexSessions } from './codexSessions'
import { CODEX_ROLLOUT_FOLDERS, mirrorCodexHome } from './codexMirror'

// CODEX§13
async function codexFiles({
  host,
  codexHome
}: {
  host?: string
  codexHome: string
}): Promise<UsageFile[]> {
  const found = await Promise.all(
    CODEX_ROLLOUT_FOLDERS.map((folder) => jsonlUnder(path.join(codexHome, folder), 'rollout-'))
  )
  return found.flat().map((file) => ({ file, backend: 'codex' as const, workspace: '', host }))
}

export function codexUsage(
  sessions: () => { usagePlaces(): UsagePlaces } | null,
  localHome: () => string,
  userData: () => string
): AgentUsage {
  return storedSessionsUsage(sessions, (machine) =>
    codexFiles(
      machine
        ? { host: machine, codexHome: mirrorCodexHome(userData(), machine) }
        : { codexHome: localHome() }
    )
  )
}

export function codexSearch(sessions: () => CodexSessions | null): AgentSearch {
  return {
    rows: (workspaces) => sessions()?.searchable(workspaces) ?? [],
    snippets: (rows, term, found, signal) => {
      const own = sessions()
      if (!own)
        return {
          streamed: Promise.resolve(),
          machinesAnswered: Promise.resolve(),
          said: Promise.resolve([])
        }
      const keys = rows.map(({ row }) => row.id)
      return {
        streamed: Promise.resolve(),
        machinesAnswered: own.searchMachines(keys, term, signal, (hit) =>
          found(hit.id, snippetAround(hit.snippet, term))
        ),
        said: own.searchSnippets(term, signal)
      }
    }
  }
}
