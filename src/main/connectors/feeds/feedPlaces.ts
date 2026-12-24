import {
  feedAccountToken,
  feedTokenOfCard,
  wrapUntrustedOutput,
  type ConnectorAccountMeta
} from '@core/connector'
import type { InboxAction, InboxBlock, InboxCard, InboxPlace, PickedPlace } from '@shared/inbox'
import type { ConnectorAccountStore } from '../connectorAccountStore'

export interface SidebarWorkspace {
  path: string
  name: string
}

export interface FeedPlacesDeps {
  connectorId: string
  connectorName: string
  accounts: ConnectorAccountStore
  sidebar(): SidebarWorkspace[]
  workspacesInCard(token: string, key: string): string[] | undefined
  setBinding(workspace: string, connectorId: string, accountId: string): boolean
}

export type FeedStartResult =
  { ok: true; workspace: string; task?: string } | { ok: false; why: string }

export interface FeedPlaces {
  placesFor(card: Readonly<InboxCard>): Promise<InboxPlace[]>
  beforeStart(
    card: Readonly<InboxCard>,
    action: Readonly<InboxAction>,
    picked?: Readonly<PickedPlace>
  ): Promise<FeedStartResult>
}

function textOfBlock(block: InboxBlock): string {
  switch (block.type) {
    case 'text':
      return block.text
    case 'quote':
      return `${block.who}: ${block.text}`
    case 'facts':
      return block.items.map((item) => item.text).join('\n')
    case 'chain':
      return block.steps.map((step) => step.text).join(' → ')
    case 'choice':
      return block.questions.map((q) => q.text).join('\n')
    case 'input':
      return ''
  }
}

const textOfCard = (card: Readonly<InboxCard>): string =>
  [card.title, ...card.blocks.map(textOfBlock)].filter(Boolean).join('\n\n')

export function feedPlaces(d: FeedPlacesDeps): FeedPlaces {
  const accountOf = (card: Readonly<InboxCard>): ConnectorAccountMeta | undefined =>
    d.accounts
      .listAccounts(d.connectorId)
      .find((a) => feedAccountToken(a) === feedTokenOfCard(card.key))

  const usedIn = (workspace: string): string | undefined =>
    d.accounts.getBinding(workspace, d.connectorId)

  const whereToStart = (
    card: Readonly<InboxCard>,
    account: ConnectorAccountMeta
  ): { start: string } | { ask: SidebarWorkspace[] } => {
    const all = d.sidebar()
    const assigned = all.filter((w) => usedIn(w.path) === account.id)
    const named = d.workspacesInCard(feedTokenOfCard(card.key), card.key)
    const candidates = named ? all.filter((w) => named.includes(w.path)) : assigned
    if (candidates.length === 1 && assigned.includes(candidates[0]))
      return { start: candidates[0].path }
    if (candidates.length) return { ask: candidates }
    return { ask: assigned.length ? assigned : all }
  }

  const tickFor = (workspace: SidebarWorkspace, account: ConnectorAccountMeta): InboxPlace => {
    const { path: at, name } = workspace
    const now = usedIn(at)
    if (now === account.id) return { workspace: at, name }
    const replaced = now && d.accounts.getAccount(now)?.label
    return {
      workspace: at,
      name,
      tick: {
        label: `Always use ${account.label} in ${name}`,
        detail: `${replaced ? `Replaces ${replaced} there. ` : ''}Without this, the session only gets what is on this card`
      }
    }
  }

  const taskFromTheCard = (
    card: Readonly<InboxCard>,
    action: Readonly<InboxAction>,
    account: ConnectorAccountMeta
  ): string =>
    [
      `This workspace does not use the ${d.connectorName} account ${account.label}, so you cannot read more from ${d.connectorName} here. Do what the button says with what is on the card.`,
      ...(action.takes?.length ? ['The owner answered: {answers}'] : []),
      wrapUntrustedOutput(textOfCard(card))
    ].join('\n\n')

  return {
    placesFor: async (card) => {
      const account = accountOf(card)
      if (!account) return []
      const where = whereToStart(card, account)
      return 'ask' in where ? where.ask.map((w) => tickFor(w, account)) : []
    },
    beforeStart: async (card, action, picked) => {
      const account = accountOf(card)
      if (!account)
        return { ok: false, why: `This ${d.connectorName} account is no longer connected.` }
      if (!picked) {
        const where = whereToStart(card, account)
        return 'start' in where
          ? { ok: true, workspace: where.start }
          : { ok: false, why: 'Add a workspace to the sidebar first.' }
      }
      const { workspace } = picked
      if (picked.ticked && !d.setBinding(workspace, d.connectorId, account.id))
        return { ok: false, why: `Koloft could not assign ${account.label} to that workspace.` }
      return usedIn(workspace) === account.id
        ? { ok: true, workspace }
        : { ok: true, workspace, task: taskFromTheCard(card, action, account) }
    }
  }
}
