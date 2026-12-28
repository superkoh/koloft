import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterAll, onTestFinished } from 'vitest'
import { BackgroundFile } from '../../../src/main/backgroundFile'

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

export function folderGoneAfterTheFile(dir: string): string {
  afterAll(async () => {
    await BackgroundFile.whenAllWritten()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

export function tempFolderGoneAfterTheFile(prefix: string): string {
  return folderGoneAfterTheFile(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
}
