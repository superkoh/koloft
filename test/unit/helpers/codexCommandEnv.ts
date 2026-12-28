export interface CodexVariableLimits {
  inherit?: 'all' | 'core' | 'none' | null
  exclude?: string[] | null
  set?: Record<string, string> | null
  include_only?: string[] | null
  filters?: Record<string, 'include' | 'exclude'> | null
}

const CORE = 'PATH SHELL TMPDIR TEMP TMP HOME LANG LC_ALL LC_CTYPE LOGNAME USER'.split(' ')
const FLAG = 'shell_environment_policy.'

function withFlags(owners: CodexVariableLimits, flags: readonly string[]): CodexVariableLimits {
  const limits: Record<string, unknown> = { ...owners }
  for (const flag of flags.filter((f) => f.startsWith(FLAG))) {
    const at = flag.indexOf('=')
    const [field, name, ...deeper] = flag.slice(FLAG.length, at).split('.')
    const value: unknown = JSON.parse(flag.slice(at + 1))
    if (deeper.length) throw new Error(`Codex does not start on -c ${flag}`)
    const theOthers = Object.entries((limits[field] ?? {}) as object).filter(
      ([other]) => other.toLowerCase() !== name?.toLowerCase()
    )
    limits[field] = name ? { ...Object.fromEntries(theOthers), [name]: value } : value
  }
  return limits
}

const matches = (name: string, patterns: string[]): boolean =>
  patterns.some((p) =>
    new RegExp(
      `^${p.replaceAll('.', '\\.').replaceAll('*', '.*').replaceAll('?', '.')}$`,
      'i'
    ).test(name)
  )

// CODEX§38
export function whatCodexCommandsSee(
  appServerEnv: Record<string, string | undefined>,
  owners: CodexVariableLimits,
  flags: readonly string[] = []
): Record<string, string | undefined> {
  const { inherit, exclude, set, include_only, filters } = withFlags(owners, flags)
  if (filters && (exclude || include_only))
    throw new Error('cannot mix `filters` with legacy `exclude` or `include_only`')
  const filtered = (action: string): string[] =>
    Object.keys(filters ?? {}).filter((name) => filters![name] === action)
  const out = [...(exclude ?? []), ...filtered('exclude')]
  const only = [...(include_only ?? []), ...filtered('include')]
  const start = Object.entries(appServerEnv).filter(
    ([name]) =>
      (inherit === 'core' ? CORE.includes(name) : inherit !== 'none') && !matches(name, out)
  )
  return Object.fromEntries(
    [...start, ...Object.entries(set ?? {})].filter(([name]) => !only.length || matches(name, only))
  )
}
