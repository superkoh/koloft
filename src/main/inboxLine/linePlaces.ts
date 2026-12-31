import { wrapUntrustedOutput } from '@core/connector'
import { WHAT_ONLY_THE_OWNER_CAN_DO, type LineAccount, type LineSource } from '@core/inboxLine'
import type { CheckedOut } from '@core/sessionsOnThings'
import type { InboxAction, InboxBlock, InboxCard, InboxPlace, PickedPlace } from '@shared/inbox'
import { barePath } from '@shared/remoteKey'
import type { ThingInLine } from './lineFile'

export interface SidebarWorkspace {
  path: string
  name: string
}

export interface LinePlacesDeps {
  source: LineSource
  sidebar(): SidebarWorkspace[]
  folderOnBranch(folder: string, branches: CheckedOut[]): Promise<string | undefined>
  thingOf(thingId: string): ThingInLine | undefined
}

export type LineStartResult =
  { ok: true; workspace: string; task?: string } | { ok: false; why: string }

export interface LinePlaces {
  placesFor(
    card: Readonly<InboxCard>,
    action?: Readonly<InboxAction>,
    ownerPicks?: boolean
  ): Promise<InboxPlace[]>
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
  const uses = new Set(
    (thing.workspaces ?? []).flatMap((w) =>
      source.accounts.usedIn(source.accounts.folderFor(w, thing.id))
    )
  )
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

  const theOneUsedIn = (folder: string, seen: LineAccount[]): LineAccount | undefined => {
    const used = accounts.usedIn(folder)
    return seen.find((a) => used.includes(a.id))
  }

  const usesOneOf = (seen: LineAccount[], folder: string): boolean =>
    theOneUsedIn(folder, seen) !== undefined

  const whereToStart = (
    card: Readonly<InboxCard>,
    seen: LineAccount[],
    ownerPicks = false
  ): { start: string } | { ask: SidebarWorkspace[] } => {
    const all = sidebar()
    const assigned = all.filter((w) => usesOneOf(seen, accounts.folderFor(w.path, card.key)))
    const { workspaces: named, asksForAJob } = thingOf(card.key) ?? {}
    if (asksForAJob) {
      const guess = all.filter((w) => w.path === card.startsIn?.workspace)
      if (!ownerPicks && guess.length && assigned.includes(guess[0]))
        return { start: guess[0].path }
      return { ask: [...new Set([...guess, ...assigned, ...all])] }
    }
    const candidates = named ? all.filter((w) => named.includes(w.path)) : assigned
    if (candidates.length === 1 && assigned.includes(candidates[0]))
      return { start: candidates[0].path }
    if (candidates.length) return { ask: candidates }
    return { ask: assigned.length ? assigned : all }
  }

  const tickFor = async (
    { path: workspace, name }: SidebarWorkspace,
    card: Readonly<InboxCard>,
    seen: LineAccount[]
  ): Promise<InboxPlace> => {
    const folder = accounts.folderFor(workspace, card.key)
    if (usesOneOf(seen, folder)) return { workspace, name }
    const whyNot = await accounts.whyNotIn(folder, seen[0].id)
    if (whyNot)
      return { workspace, name, detail: `${whyNot}, so the session only gets what is on this card` }
    const [now] = accounts.onePerWorkspace ? accounts.usedIn(folder) : []
    const replaced = now && accounts.labelOf(now)
    return {
      workspace,
      name,
      tick: {
        label: `Always use ${seen[0].label} in ${name}${folder.slice(workspace.length)}`,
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
      ...(thingOf(card.key)?.asksForAJob ? [WHAT_ONLY_THE_OWNER_CAN_DO] : []),
      ...(action.takes?.length ? ['The owner answered: {answers}'] : []),
      wrapUntrustedOutput(textOfCard(card))
    ].join('\n\n')

  const taskFor = (
    card: Readonly<InboxCard>,
    action: Readonly<InboxAction>,
    seen: LineAccount[],
    { folder, inside }: { folder: string; inside: string }
  ): string | undefined => {
    const account = theOneUsedIn(folder, seen)
    const workInside = inside
      ? [`This is about the folder ${inside}: go into it before you run anything.`]
      : []
    if (!account) return [taskFromTheCard(card, action, seen[0]), ...workInside].join('\n\n')
    if (accounts.usedIn(folder).length === 1)
      return inside ? [action.run.task, ...workInside].join('\n\n') : undefined
    return `${action.run.task}\n\nThis card came in through the ${service} account ${account.label} (id: ${account.id}). This workspace uses several.`
  }

  const whereItsWorkIs = async (
    card: Readonly<InboxCard>,
    workspace: string,
    folder: string
  ): Promise<string> => {
    const { workspaces, branches } = thingOf(card.key) ?? {}
    if (!branches || !workspaces?.includes(workspace)) return folder
    return (await folderOnBranch(folder, branches)) ?? folder
  }

  const startIn = async (
    card: Readonly<InboxCard>,
    action: Readonly<InboxAction>,
    seen: LineAccount[],
    workspace: string
  ): Promise<LineStartResult> => {
    const folder = accounts.folderFor(workspace, card.key)
    const itsWork = await whereItsWorkIs(card, workspace, folder)
    const isInside = folder !== workspace
    const root = `${barePath(workspace)}/`
    const its = barePath(itsWork)
    const inside = !isInside ? '' : its.startsWith(root) ? its.slice(root.length) : its
    const task = taskFor(card, action, seen, { folder, inside })
    return {
      ok: true,
      workspace: isInside ? workspace : itsWork,
      ...(task !== undefined && { task })
    }
  }

  return {
    placesFor: async (card, _action, ownerPicks) => {
      const seen = seenBy(card)
      if (!seen.length) return []
      const where = whereToStart(card, seen, ownerPicks)
      if (!('ask' in where)) return []
      namedInTheTick.set(card.key, seen[0])
      return Promise.all(
        where.ask.map(async (w) => ({
          ...(await tickFor(w, card, seen)),
          ...(w.path === card.startsIn?.workspace && { picked: true as const })
        }))
      )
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
      if (
        picked.ticked &&
        !(await accounts.useIn(accounts.folderFor(workspace, card.key), ticked.id))
      )
        return { ok: false, why: `Koloft could not assign ${ticked.label} to that workspace.` }
      const tickedFirst = picked.ticked
        ? [...seen.filter((a) => a.id === ticked.id), ...seen]
        : seen
      return startIn(card, action, tickedFirst, workspace)
    }
  }
}
