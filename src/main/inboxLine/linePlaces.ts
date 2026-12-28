import { wrapUntrustedOutput } from '@core/connector'
import type { LineAccount, LineSource } from '@core/inboxLine'
import type { CheckedOut } from '@core/sessionsOnThings'
import type { InboxAction, InboxBlock, InboxCard, InboxPlace, PickedPlace } from '@shared/inbox'
import type { ThingInLine } from './lineFile'

export interface SidebarWorkspace {
  path: string
  name: string
}

export interface LinePlacesDeps {
  source: LineSource
  sidebar(): SidebarWorkspace[]
  folderOnBranch(workspace: string, branches: CheckedOut[]): Promise<string | undefined>
  thingOf(thingId: string): ThingInLine | undefined
}

export type LineStartResult =
  { ok: true; workspace: string; task?: string } | { ok: false; why: string }

export interface LinePlaces {
  placesFor(card: Readonly<InboxCard>): Promise<InboxPlace[]>
  beforeStart(
    card: Readonly<InboxCard>,
    action: Readonly<InboxAction>,
    picked?: Readonly<PickedPlace>
  ): Promise<LineStartResult>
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

export function accountsThatSee(thing: ThingInLine, source: LineSource): LineAccount[] {
  const uses = new Set((thing.workspaces ?? []).flatMap((w) => source.accounts.usedIn(w)))
  return source.accounts
    .inTheInbox()
    .filter((a) => thing.accounts.includes(a.id))
    .sort(
      (a, b) =>
        Number(b.canLook) - Number(a.canLook) || Number(uses.has(b.id)) - Number(uses.has(a.id))
    )
}

export function linePlaces({
  source,
  sidebar,
  folderOnBranch,
  thingOf
}: LinePlacesDeps): LinePlaces {
  const { accounts, name: service } = source
  const namedInTheTick = new Map<string, LineAccount>()

  const seenBy = (card: Readonly<InboxCard>): LineAccount[] => {
    const thing = thingOf(card.key)
    return thing ? accountsThatSee(thing, source) : []
  }

  const theOneUsedIn = (workspace: string, seen: LineAccount[]): LineAccount | undefined => {
    const used = accounts.usedIn(workspace)
    return seen.find((a) => used.includes(a.id))
  }

  const usesOneOf = (seen: LineAccount[], workspace: string): boolean =>
    theOneUsedIn(workspace, seen) !== undefined

  const whereToStart = (
    card: Readonly<InboxCard>,
    seen: LineAccount[]
  ): { start: string } | { ask: SidebarWorkspace[] } => {
    const all = sidebar()
    const assigned = all.filter((w) => usesOneOf(seen, w.path))
    const named = thingOf(card.key)?.workspaces
    const candidates = named ? all.filter((w) => named.includes(w.path)) : assigned
    if (candidates.length === 1 && assigned.includes(candidates[0]))
      return { start: candidates[0].path }
    if (candidates.length) return { ask: candidates }
    return { ask: assigned.length ? assigned : all }
  }

  const tickFor = async (
    { path: workspace, name }: SidebarWorkspace,
    seen: LineAccount[]
  ): Promise<InboxPlace> => {
    if (usesOneOf(seen, workspace)) return { workspace, name }
    const whyNot = await accounts.whyNotIn(workspace, seen[0].id)
    if (whyNot)
      return { workspace, name, detail: `${whyNot}, so the session only gets what is on this card` }
    const [now] = accounts.onePerWorkspace ? accounts.usedIn(workspace) : []
    const replaced = now && accounts.labelOf(now)
    return {
      workspace,
      name,
      tick: {
        label: `Always use ${seen[0].label} in ${name}`,
        detail: `${replaced ? `Replaces ${replaced} there. ` : ''}Without this, the session only gets what is on this card`
      }
    }
  }

  const taskFromTheCard = (
    card: Readonly<InboxCard>,
    action: Readonly<InboxAction>,
    account: LineAccount
  ): string =>
    [
      `This workspace does not use the ${service} account ${account.label}, so you cannot read more from ${service} here. Do what the button says with what is on the card.`,
      ...(action.takes?.length ? ['The owner answered: {answers}'] : []),
      wrapUntrustedOutput(textOfCard(card))
    ].join('\n\n')

  const taskFor = (
    card: Readonly<InboxCard>,
    action: Readonly<InboxAction>,
    seen: LineAccount[],
    workspace: string
  ): string | undefined => {
    const account = theOneUsedIn(workspace, seen)
    if (!account) return taskFromTheCard(card, action, seen[0])
    if (accounts.usedIn(workspace).length === 1) return undefined
    return `${action.run.task}\n\nThis card came in through the ${service} account ${account.label} (id: ${account.id}). This workspace uses several.`
  }

  const whereItsWorkIs = async (card: Readonly<InboxCard>, workspace: string): Promise<string> => {
    const { workspaces, branches } = thingOf(card.key) ?? {}
    if (!branches || !workspaces?.includes(workspace)) return workspace
    return (await folderOnBranch(workspace, branches)) ?? workspace
  }

  const startIn = async (
    card: Readonly<InboxCard>,
    action: Readonly<InboxAction>,
    seen: LineAccount[],
    workspace: string
  ): Promise<LineStartResult> => {
    const task = taskFor(card, action, seen, workspace)
    return {
      ok: true,
      workspace: await whereItsWorkIs(card, workspace),
      ...(task !== undefined && { task })
    }
  }

  return {
    placesFor: async (card) => {
      const seen = seenBy(card)
      if (!seen.length) return []
      const where = whereToStart(card, seen)
      if (!('ask' in where)) return []
      namedInTheTick.set(card.key, seen[0])
      return Promise.all(where.ask.map((w) => tickFor(w, seen)))
    },
    beforeStart: async (card, action, picked) => {
      const seen = seenBy(card)
      if (!seen.length) return { ok: false, why: `This ${service} account is no longer connected.` }
      if (!picked) {
        const where = whereToStart(card, seen)
        return 'start' in where
          ? startIn(card, action, seen, where.start)
          : { ok: false, why: 'Add a workspace to the sidebar first.' }
      }
      const { workspace } = picked
      const ticked = namedInTheTick.get(card.key) ?? seen[0]
      if (picked.ticked && !(await accounts.useIn(workspace, ticked.id)))
        return { ok: false, why: `Koloft could not assign ${ticked.label} to that workspace.` }
      const tickedFirst = picked.ticked
        ? [...seen.filter((a) => a.id === ticked.id), ...seen]
        : seen
      return startIn(card, action, tickedFirst, workspace)
    }
  }
}
