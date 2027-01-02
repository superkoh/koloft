import fs from 'fs'
import path from 'path'

const PRELOADS = path.join(__dirname, '..', '..', '..', 'src', 'preload')

const RUNTIME_IMPORT = /^(?:import|export)\s+(?!type\s)(?:[^'";]*?\sfrom\s+)?'([^']+)'/gm

export const runtimeImports = (text: string): string[] =>
  [...text.matchAll(RUNTIME_IMPORT)].map((m) => m[1])

export function ownFilesOfPreload(entry: string): string[] {
  const files = [path.join(PRELOADS, entry)]
  for (const file of files)
    for (const from of runtimeImports(fs.readFileSync(file, 'utf8'))) {
      if (!from.startsWith('.')) continue
      const own = path.join(path.dirname(file), `${from}.ts`)
      if (!files.includes(own)) files.push(own)
    }
  return files
}
