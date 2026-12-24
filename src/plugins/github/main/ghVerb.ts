import { readFile } from 'node:fs/promises'
import path from 'node:path'
import {
  answered,
  cutForATurn,
  EXIT_USAGE,
  refused,
  type AgentCaller,
  type AgentVerb
} from '@core/command'
import type { Commands } from '@core/commands'
import {
  accountFlagRefusedMessage,
  BUTLER_ONLY_ACCOUNTS_REFUSAL,
  extractAccountFlag,
  wrapUntrustedOutput
} from '@core/connector'
import { plugin } from '../plugin'
import { readGhArgs } from './ghArgs'
import { ghAskOf, setsAValueKoloftCannotCarry, type GhAsk } from './ghAsks'

export const GH_USAGE =
  "koloft: usage: koloft gh <one of gh's own commands but auth, alias, extension, config or copilot>, like: koloft gh pr view 389"

// PLATFORM§32
const GH_OWN_COMMANDS = new Set([
  'agent-task',
  'api',
  'attestation',
  'browse',
  'cache',
  'codespace',
  'completion',
  'discussion',
  'gist',
  'gpg-key',
  'issue',
  'label',
  'licenses',
  'org',
  'pr',
  'preview',
  'project',
  'release',
  'repo',
  'ruleset',
  'run',
  'search',
  'secret',
  'skill',
  'ssh-key',
  'status',
  'variable',
  'workflow'
])

export const GH_REFUSED =
  "koloft: koloft gh runs gh's own commands, but not auth, alias, extension, config or copilot, nor an alias or an extension: each could print the GitHub sign-in or run another program with it."

const READS_THE_ENVIRONMENT = /\benv\b|\$ENV/

export const GH_JQ_READS_ENV =
  'koloft: a --jq filter may not read the environment, which holds the GitHub sign-in.'

const HANDS_THE_REST_TO_ANOTHER_PROGRAM = '--'

export const GH_PASSES_THROUGH =
  'koloft: koloft gh takes no --: gh hands what follows it to git, ssh or scp, which run with the GitHub sign-in.'

export function valueGoesThroughPlainGh(kind: string): string {
  return `koloft: koloft gh cannot take the value of a ${kind}, typed or piped. In a session of that repository's workspace, run plain gh ${kind} set instead; the owner is asked there too.`
}

export interface GhRan {
  ok: boolean
  out: string
}

export interface GhNotRun {
  notRun: string
}

export interface GithubVerbDeps {
  run(
    args: string[],
    accountRef: string | undefined,
    caller: AgentCaller
  ): Promise<GhRan | GhNotRun>
  runOnceAllowed(
    ask: GhAsk,
    args: string[],
    accountRef: string | undefined,
    caller: AgentCaller
  ): Promise<GhRan | GhNotRun>
  isButler(tabId: string): boolean
  accountsList(): string
}

const LISTS_ACCOUNTS = 'accounts'
const REPO_COMMANDS_WITH_THEIR_OWN = /^(autolink|deploy-key|gitignore|license)$/
const PRINTS_WHAT_OTHERS_WROTE =
  /^(api|search|status|view|list|ls|diff|checks|\w+-list|read-\w+|preview|get|watch|logs|download)$/

function printsWhatOthersWrote(args: string[]): boolean {
  const [group, sub = '', its = ''] = readGhArgs(args).words
  const named = group === 'repo' && REPO_COMMANDS_WITH_THEIR_OWN.test(sub) ? its : sub
  return [group, named].some((word) => PRINTS_WHAT_OTHERS_WROTE.test(word))
}

// PLATFORM§32
export function flagValuesOf(args: string[], long: string, short: string): string[] {
  return args.flatMap((a, i) => {
    if (a === long || a === short) return args[i + 1] === undefined ? [] : [args[i + 1]]
    if (a.startsWith(`${long}=`)) return [a.slice(long.length + 1)]
    if (!a.startsWith('--') && a.startsWith(short)) return [a.slice(short.length).replace(/^=/, '')]
    return []
  })
}

export function repoFlagOf(args: string[]): string | undefined {
  return flagValuesOf(args, '--repo', '-R')[0]
}

const ISSUE_OR_PULL_REQUEST = new Set(['issue', 'pr'])
// PLATFORM§32
const CREATE = new Set(['create', 'new'])

function opensAnIssueOrPullRequest(args: string[]): boolean {
  return ISSUE_OR_PULL_REQUEST.has(args[0]) && CREATE.has(readGhArgs(args).words[1])
}

const CHINESE_JAPANESE_OR_KOREAN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u

export const GH_WRITE_IT_IN_ENGLISH =
  'koloft: the butler opens a GitHub issue or pull request in English: write its title and body in English and run it again.'

// PLATFORM§32
async function textItOpensWith(args: string[], cwd: string): Promise<string[]> {
  const bodyFiles = flagValuesOf(args, '--body-file', '-F').filter((f) => f !== '-')
  const files = await Promise.all(
    bodyFiles.map((f) => readFile(path.resolve(cwd, f), 'utf8').catch(() => ''))
  )
  return [...flagValuesOf(args, '--title', '-t'), ...flagValuesOf(args, '--body', '-b'), ...files]
}

// PLATFORM§32
function jqFilters(args: string[]): string[] {
  return args.flatMap((a, i) => {
    if (a === '--jq' || a === '-q') return args[i + 1] === undefined ? [] : [args[i + 1]]
    if (a.startsWith('--jq=')) return [a.slice('--jq='.length)]
    const attached = /^-[A-Za-z]*q=?(.*)$/.exec(a)
    if (!attached || a.startsWith('--')) return []
    if (attached[1]) return [attached[1]]
    return args[i + 1] === undefined ? [] : [args[i + 1]]
  })
}

export function registerGithubCommand(commands: Commands, d: GithubVerbDeps): void {
  commands.register({ gh: githubVerb(d) })
}

// ADR-0029
export function githubVerb(d: GithubVerbDeps): AgentVerb {
  return async (typed, caller) => {
    const flag = extractAccountFlag(typed)
    if (!flag.ok) return refused(flag.error, EXIT_USAGE)
    const { accountRef, rest: args } = flag.value
    const butler = d.isButler(caller.tabId)
    if (accountRef !== undefined && !butler) return refused(accountFlagRefusedMessage(plugin.name))
    const [command] = args
    if (!command || command.startsWith('-')) return refused(GH_USAGE, EXIT_USAGE)
    if (command === LISTS_ACCOUNTS)
      return butler ? answered(d.accountsList()) : refused(BUTLER_ONLY_ACCOUNTS_REFUSAL)
    if (!GH_OWN_COMMANDS.has(command)) return refused(GH_REFUSED)
    if (jqFilters(args).some((f) => READS_THE_ENVIRONMENT.test(f))) return refused(GH_JQ_READS_ENV)
    // PLATFORM§32
    if (args.includes(HANDS_THE_REST_TO_ANOTHER_PROGRAM)) return refused(GH_PASSES_THROUGH)
    // ADR-0050
    if (
      butler &&
      opensAnIssueOrPullRequest(args) &&
      (await textItOpensWith(args, caller.cwd)).some((t) => CHINESE_JAPANESE_OR_KOREAN.test(t))
    )
      return refused(GH_WRITE_IT_IN_ENGLISH)
    if (setsAValueKoloftCannotCarry(args)) return refused(valueGoesThroughPlainGh(command))
    const ask = ghAskOf(args)
    const ran = ask
      ? await d.runOnceAllowed(ask, args, accountRef, caller)
      : await d.run(args, accountRef, caller)
    if ('notRun' in ran) return refused(ran.notRun)
    const cut = cutForATurn(ran.out, '; ask for less, e.g. --json with fewer fields')
    const othersWrote = !ran.ok || printsWhatOthersWrote(args)
    const said = ran.out.trim() && othersWrote ? wrapUntrustedOutput(cut) : cut
    return ran.ok ? answered(said) : refused(`koloft: gh ${args.slice(0, 2).join(' ')}: ${said}`)
  }
}
