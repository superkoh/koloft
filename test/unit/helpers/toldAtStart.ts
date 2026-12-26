import { execFile } from 'child_process'
import fs from 'fs'
import { promisify } from 'util'

export type StartSource = 'startup' | 'resume' | 'clear' | 'compact'

export interface SessionStartHook {
  matcher?: string
  hooks: { command: string }[]
}

async function whatAHookPrints(
  command: string,
  source: StartSource,
  env: Record<string, string>
): Promise<string> {
  const running = promisify(execFile)('/bin/sh', ['-c', command], { env })
  const { stdin } = running.child
  stdin!.on('error', () => {})
  stdin!.end(JSON.stringify({ session_id: 'made-up', source, cwd: '/' }))
  return (await running).stdout
}

export async function toldByTheStartHooks(
  settingsFile: string,
  source: StartSource,
  env: Record<string, string>
): Promise<string[]> {
  const { SessionStart } = (
    JSON.parse(fs.readFileSync(settingsFile, 'utf8')) as {
      hooks: { SessionStart: SessionStartHook[] }
    }
  ).hooks
  const printed = await Promise.all(
    SessionStart.filter(({ matcher }) => new RegExp(`^(${matcher || '.*'})$`).test(source))
      .flatMap(({ hooks }) => hooks)
      .map(({ command }) => whatAHookPrints(command, source, env))
  )
  return printed
    .filter((text) => text.trim().startsWith('{'))
    .flatMap((text) => (JSON.parse(text) as { systemMessage?: string }).systemMessage ?? [])
}
