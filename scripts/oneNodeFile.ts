import { build, type Rollup } from 'vite'

// PLATFORM§95
const HEADLESS_XTERM = {
  '@xterm/headless': '@xterm/headless/lib-headless/xterm-headless.mjs'
}

export async function oneNodeFile(entry: string, alias: Record<string, string>): Promise<string> {
  const built = (await build({
    configFile: false,
    logLevel: 'warn',
    resolve: { alias: { ...alias, ...HEADLESS_XTERM } },
    ssr: { noExternal: [/^@xterm\//] },
    build: {
      write: false,
      ssr: entry,
      rollupOptions: { output: { format: 'cjs' } }
    }
  })) as Rollup.RollupOutput
  return built.output[0].code
}
