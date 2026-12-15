import { PLUGINS } from '@plugins/list'

export type HookMomentRule =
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

export type OpeningRule = Extract<HookMomentRule, { match: { opensWith: string } }>

export const textOf = (rule: HookMomentRule): string =>
  'opensWith' in rule.match ? rule.match.opensWith : rule.match.isExactly

export const isAnOpeningRule = (rule: HookMomentRule): rule is OpeningRule =>
  'opensWith' in rule.match

const matchesTheWholeMessage = (rule: HookMomentRule): boolean => !isAnOpeningRule(rule)

export function messageArrivesRules(): HookMomentRule[] {
  const rules = PLUGINS.flatMap((p) => p.hookMomentRules ?? [])
  return [
    ...rules.filter(matchesTheWholeMessage),
    ...rules.filter((r) => !matchesTheWholeMessage(r))
  ]
}

export function openingsThatAreNotTheOwnersWords(): string[] {
  return messageArrivesRules()
    .filter(isAnOpeningRule)
    .filter((r) => r.countsAs === 'not-the-owners-words')
    .map(textOf)
}

export function openingsKoloftMustHaveSent(): string[] {
  return messageArrivesRules().filter(isAnOpeningRule).map(textOf)
}
