import fs from 'fs'
import path from 'path'

export function sizesOfTheFilesIn(
  dir: string,
  keep: (name: string) => boolean = () => true
): Map<string, number> {
  const sizes = new Map<string, number>()
  let names: string[]
  try {
    names = fs.readdirSync(dir).filter(keep)
  } catch {
    return sizes
  }
  for (const name of names) {
    const file = path.join(dir, name)
    try {
      sizes.set(file, fs.statSync(file).size)
    } catch {}
  }
  return sizes
}
