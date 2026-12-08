import { PLUGINS } from '@plugins/list'

export type MessageArrivesRule =
  | {
      moment: 'message-arrives'
      match: { isExactly: string }
      countsAs: 'not-the-owners-words'
    }
  | {
      moment: 'message-arrives'
      match: { opensWith: string }
      ifNotSentByKoloft: string
      countsAs: 'the-owners-words-after-the-opening' | 'not-the-owners-words'
    }

export type HookMomentRule = MessageArrivesRule

export type OpeningRule = Extract<MessageArrivesRule, { match: { opensWith: string } }>

export const textOf = (rule: MessageArrivesRule): string =>
  'opensWith' in rule.match ? rule.match.opensWith : rule.match.isExactly

export const isAnOpeningRule = (rule: MessageArrivesRule): rule is OpeningRule =>
  'opensWith' in rule.match

const matchesTheWholeMessage = (rule: MessageArrivesRule): boolean => !isAnOpeningRule(rule)

export function messageArrivesRules(): MessageArrivesRule[] {
  const rules = PLUGINS.flatMap((p) => p.hookMomentRules ?? [])
  return [
    ...rules.filter(matchesTheWholeMessage),
    ...rules.filter((r) => !matchesTheWholeMessage(r))
  ]
}

export function openingsKoloftMustHaveSent(): string[] {
  return messageArrivesRules().filter(isAnOpeningRule).map(textOf)
}
