import fs from 'fs'
import { vi } from 'vitest'
import { landWhatIsOnItsWayNow } from '../../../src/main/backgroundFile'

export const answerOnceLeftAt = (file: string) =>
  vi.waitFor(() => JSON.parse(fs.readFileSync(file, 'utf8')))

export function isLeftOrOnItsWay(file: string): boolean {
  landWhatIsOnItsWayNow()
  return fs.existsSync(file)
}
