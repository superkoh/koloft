const OF_THE_TAB_THE_TESTS_RUN_IN = (key: string): boolean =>
  key.startsWith('KOLOFT_') || key === 'TMUX' || key === 'TMUX_PANE' || key === 'ANT_ACCOUNT'

export function envOutsideATab(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env))
    if (!OF_THE_TAB_THE_TESTS_RUN_IN(key)) env[key] = value
  return env
}
