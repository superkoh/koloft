import fs from 'fs'
import os from 'os'
import path from 'path'
import { onTestFinished } from 'vitest'

export function tempFolderGoneAfterTheTest(
  prefix: string,
  beforeRemoving?: () => Promise<void>
): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  onTestFinished(async () => {
    await beforeRemoving?.()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return dir
}
