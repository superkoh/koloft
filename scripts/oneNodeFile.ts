import { build, type Rollup } from 'vite'

export async function oneNodeFile(entry: string, alias: Record<string, string>): Promise<string> {
  const built = (await build({
    configFile: false,
    logLevel: 'warn',
    resolve: { alias },
    build: {
      write: false,
      ssr: entry,
      rollupOptions: { output: { format: 'cjs' } }
    }
  })) as Rollup.RollupOutput
  return built.output[0].code
}
