export interface GhArgs {
  words: string[]
  value(flag: string): string | undefined
  values(flag: string): string[]
}

interface ValueFlags {
  short: Readonly<Record<string, string>>
  long: ReadonlySet<string>
}

const COMMAND_FLAGS = flagsTakingAValue(
  {
    R: 'repo',
    a: 'app',
    b: 'body',
    d: 'description',
    e: 'env',
    f: 'env-file',
    h: 'homepage',
    o: 'org',
    q: 'jq',
    r: 'repos',
    t: 'title',
    v: 'visibility'
  },
  [
    'add-topic',
    'default-branch',
    'format',
    'owner',
    'remove-topic',
    'squash-merge-commit-message',
    'type'
  ]
)

const API_FLAGS = flagsTakingAValue(
  {
    F: 'field',
    H: 'header',
    R: 'repo',
    X: 'method',
    f: 'raw-field',
    p: 'preview',
    q: 'jq',
    t: 'template'
  },
  ['cache', 'hostname', 'input']
)

const SHORT_FLAGS_WITH_NO_VALUE_JOINED_IN_FRONT = /^-[iuwy]+(?=[A-Za-z])/

function flagsTakingAValue(
  short: Readonly<Record<string, string>>,
  longOnly: readonly string[]
): ValueFlags {
  return { short, long: new Set([...Object.values(short), ...longOnly]) }
}

// PLATFORM§32
function parse(args: readonly string[], flags: ValueFlags): GhArgs {
  const words: string[] = []
  const found = new Map<string, string[]>()
  const keep = (flag: string, value: string): void => {
    found.set(flag, [...(found.get(flag) ?? []), value])
  }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i].replace(SHORT_FLAGS_WITH_NO_VALUE_JOINED_IN_FRONT, '-')
    if (!arg.startsWith('-') || arg === '-') {
      words.push(arg)
      continue
    }
    const long = arg.startsWith('--')
    const [, name, joined] = long ? /^--([^=]*)(=[^]*)?$/.exec(arg)! : /^-([^])([^]+)?$/.exec(arg)!
    const flag = long ? name : flags.short[name]
    if (!flag || !flags.long.has(flag)) continue
    if (joined !== undefined) keep(flag, joined.replace(/^=/, ''))
    else if (args[i + 1] !== undefined) keep(flag, args[++i])
  }
  return {
    words,
    value: (flag) => found.get(flag)?.at(-1),
    values: (flag) => found.get(flag) ?? []
  }
}

export function readGhArgs(args: readonly string[]): GhArgs {
  const command = parse(args, COMMAND_FLAGS)
  return command.words[0] === 'api' ? parse(args, API_FLAGS) : command
}
