import { domainToASCII } from 'url'

const NOT_FOR_READING =
  /(?!\t|\n)\p{Cc}|[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]|[\u{e0000}-\u{e007f}]/gu

export const withoutTraps = (text: string): string =>
  text.replace(/\r\n?/g, '\n').replace(NOT_FOR_READING, '')

export const readable = (text: string): string =>
  withoutTraps(text)
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

export const oneLine = (text: string): string => readable(text).replace(/\s+/g, ' ')

const LEAVES_NO_MARK_ON_SCREEN = /[\p{Default_Ignorable_Code_Point}\ufff9-\ufffb]+/gu
const PICTURE = /^\ufe0f?\u200d$|^[\ufe0e\ufe0f]$/
const AFTER_A_PICTURE = /[\p{Extended_Pictographic}\p{Emoji_Modifier}]$/u
const JOINER = /^[\u200c\u200d]$/
const AFTER_A_LETTER_THAT_JOINS = /[\u0600-\u109f\u1780-\u18af]$/
const KEYCAP = '\u20e3'

export const asSeen = (text: string): string =>
  withoutTraps(text).replace(LEAVES_NO_MARK_ON_SCREEN, (run, at: number, whole: string) => {
    const before = whole.slice(Math.max(0, at - 2), at)
    const isNeeded =
      (PICTURE.test(run) && AFTER_A_PICTURE.test(before)) ||
      (JOINER.test(run) && AFTER_A_LETTER_THAT_JOINS.test(before)) ||
      (run === '\ufe0f' && whole[at + 1] === KEYCAP)
    return isNeeded ? run : ''
  })

export const allCanBeSeen = (text: string): boolean => asSeen(text) === text.replace(/\r\n?/g, '\n')

export const asSeenOnOneLine = (text: string): string => oneLine(asSeen(text))

const LOCAL_PART = /^[\w!#$%&'*+/=?^`{|}~-]+(\.[\w!#$%&'*+/=?^`{|}~-]+)*$/
const DOMAIN = /^([a-z0-9-]+\.)+(?=[^.]*[a-z])[a-z0-9-]+$/
const LONGEST_ADDRESS = 254

export function realAddress(text: string | undefined): string | undefined {
  const at = text?.lastIndexOf('@') ?? -1
  if (!text || at < 1) return undefined
  const local = text.slice(0, at)
  const domain = domainToASCII(text.slice(at + 1))
  const address = `${local}@${domain}`
  return LOCAL_PART.test(local) && DOMAIN.test(domain) && address.length <= LONGEST_ADDRESS
    ? address
    : undefined
}
