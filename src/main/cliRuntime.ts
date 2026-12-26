import fs from 'fs'
import path from 'path'
import { execFile } from 'child_process'
import { promisify } from 'util'
import type { AgentCommand } from '@core/agent/registry'
import { agentsInLoginShell, LoginShellError } from './loginShell'
import { isNewer } from './releaseNotes'

const exec = promisify(execFile)
const VERSION_TIMEOUT_MS = 8000

export interface CliRuntime {
  binary: string
  env: NodeJS.ProcessEnv
  version: string
  verified: boolean
  isKoloftsCopy: boolean
  theirs?: { binary: string; version: string }
  settingsAreStillTheSame?: () => Promise<boolean>
}

export type WhyNoCli =
  'not-installed' | 'shell-failed' | 'shell-exited' | 'version-unread' | 'too-old'

export class NoCli extends Error {
  constructor(
    readonly why: WhyNoCli,
    message: string
  ) {
    super(message)
  }
}

export interface OwnCopyChoice {
  binary: string
  theirsGoesFirst(version: string): boolean
  canReadTheSettings(binary: string, env: NodeJS.ProcessEnv): Promise<boolean>
}

export interface CliSpec {
  command: AgentCommand
  testCommandEnv: string
  name: string
  cliName: string
  notInstalled: string
  environment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv
  version: RegExp
  testedLine: string
  installedOffPath?(env: NodeJS.ProcessEnv): string
}

function executable(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK)
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

function fileOnPath(command: string, pathVar: string | undefined): string | undefined {
  return (pathVar ?? '')
    .split(':')
    .filter(Boolean)
    .map((dir) => path.join(dir, command))
    .find(executable)
}

export const ownCopyFolderName = (command: string): string => `${command}-cli`

export const minorLineOf = (version: string): string => version.split('.').slice(0, 2).join('.')

export const standInOf = (
  spec: Pick<CliSpec, 'testCommandEnv'>,
  env: NodeJS.ProcessEnv
): string | undefined =>
  env.KOLOFT_TEST_BACKGROUND === '1' ? env[spec.testCommandEnv] || undefined : undefined

export async function resolveCliRuntime(
  spec: CliSpec,
  options: {
    env?: NodeJS.ProcessEnv
    shell?: string
    ownCopiesBestFirst?: OwnCopyChoice[]
  } = {}
): Promise<CliRuntime> {
  const given = options.env ?? process.env
  const inherited = { ...given }
  const standIn = standInOf(spec, inherited)
  let binary = standIn
  let resolved = inherited
  if (!binary) {
    try {
      const login = await agentsInLoginShell(given, options.shell)
      const printed = login.commandV[spec.command]
      binary =
        !printed || path.isAbsolute(printed) ? printed : fileOnPath(spec.command, login.env.PATH)
      resolved = { ...login.env }
      const offPath = spec.installedOffPath?.(resolved)
      if (!binary && offPath && executable(offPath)) binary = offPath
    } catch (e) {
      throw new NoCli(
        e instanceof LoginShellError && e.reason === 'exited' ? 'shell-exited' : 'shell-failed',
        e instanceof LoginShellError && e.reason === 'incomplete'
          ? `The shell did not return a complete ${spec.name} environment.`
          : `Could not load the shell environment for ${spec.name}. Check that your login shell starts successfully.`
      )
    }
  }
  const env = spec.environment(resolved)
  const theirs = async (): Promise<CliRuntime> => {
    if (!binary || !path.isAbsolute(binary)) throw new NoCli('not-installed', spec.notInstalled)
    return { ...(await versionOf(spec, binary, env)), isKoloftsCopy: false }
  }
  const { ownCopiesBestFirst = [] } = options
  if (standIn || !ownCopiesBestFirst.length) return theirs()
  const found = await theirs().catch(() => undefined)
  for (const ownCopy of ownCopiesBestFirst) {
    if (found && ownCopy.theirsGoesFirst(found.version)) return found
    try {
      const own = await versionOf(spec, ownCopy.binary, env)
      const theirsIsNewer = found && isNewer(found.version, own.version)
      if (theirsIsNewer && !(await ownCopy.canReadTheSettings(own.binary, env))) continue
      return { ...own, isKoloftsCopy: true, theirs: found }
    } catch {
      continue
    }
  }
  return found ?? theirs()
}

export const endsWell = (
  binary: string,
  args: string[],
  env: NodeJS.ProcessEnv
): Promise<boolean> =>
  exec(binary, args, { env, timeout: VERSION_TIMEOUT_MS }).then(
    () => true,
    () => false
  )

async function versionOf(
  spec: CliSpec,
  binary: string,
  env: NodeJS.ProcessEnv
): Promise<Omit<CliRuntime, 'isKoloftsCopy' | 'theirs'>> {
  let stdout: string
  try {
    stdout = (
      await exec(binary, ['--version'], {
        env,
        timeout: VERSION_TIMEOUT_MS,
        maxBuffer: 64 * 1024,
        encoding: 'utf8'
      })
    ).stdout
  } catch {
    throw new NoCli('version-unread', `Could not run ${spec.cliName} from your shell environment.`)
  }
  const parsed = spec.version.exec(stdout)
  if (!parsed)
    throw new NoCli(
      'version-unread',
      `${spec.cliName} did not report a version Koloft understands.`
    )
  const [major, minor, patch] = parsed.slice(1, 4).map(Number)
  return {
    binary,
    env,
    version: `${major}.${minor}.${patch}`,
    verified: !isNewer(`${major}.${minor}`, spec.testedLine)
  }
}
