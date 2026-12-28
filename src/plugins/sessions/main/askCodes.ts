import { randomInt } from 'crypto'

const NO_VOWELS_AND_NOTHING_EASY_TO_MIX_UP = 'bcdfghjkmnpqrstvwxz23456789'
const CODE_LENGTH = 4

const newCode = (): string =>
  Array.from(
    { length: CODE_LENGTH },
    () =>
      NO_VOWELS_AND_NOTHING_EASY_TO_MIX_UP[randomInt(NO_VOWELS_AND_NOTHING_EASY_TO_MIX_UP.length)]
  ).join('')

export class AskCodes {
  private askIdByCode = new Map<string, Map<string, string>>()

  codeOf(tab: string, askId: string): string {
    const codes = this.askIdByCode.get(tab) ?? new Map<string, string>()
    this.askIdByCode.set(tab, codes)
    for (const [code, id] of codes) if (id === askId) return code
    const code = newCode()
    codes.set(code, askId)
    return code
  }

  askIdOf(tab: string, code: string): string | undefined {
    return this.askIdByCode.get(tab)?.get(code.toLowerCase())
  }

  forget(tab: string): void {
    this.askIdByCode.delete(tab)
  }
}
