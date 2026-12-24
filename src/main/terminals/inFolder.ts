// ADR-0062 PLATFORM§3
export function inFolder<T>(folder: string, run: () => T): T {
  const before = process.cwd()
  process.chdir(folder)
  try {
    return run()
  } finally {
    process.chdir(before)
  }
}
