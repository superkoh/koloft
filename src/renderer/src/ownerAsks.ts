import { useMemo } from 'react'
import { useFillsOf } from './pluginUi'
import { useStore } from './store'
import { OWNER_ASKS, type OverTerminal, type OwnerAsks, type PageAsk } from './slots'
import { WRITE_OWNER_ASKS } from './components/WriteAskBar'
import { CONNECTOR_PASTE_OWNER_ASKS } from './components/ConnectorSecretModal'

const CORE_OWNER_ASKS: readonly OwnerAsks[] = [WRITE_OWNER_ASKS, CONNECTOR_PASTE_OWNER_ASKS]

const useEachAsker = <R>(use: (asker: OwnerAsks, on: boolean) => R): (R | undefined)[] => {
  const pluginAskers = useFillsOf(OWNER_ASKS, use)
  const coreAskers = CORE_OWNER_ASKS.map((asker) => use(asker, true))
  return [...pluginAskers, ...coreAskers]
}

const NOTHING: readonly never[] = []

export function useWatchOwnerAsks(): void {
  useEachAsker((asker, on) => asker.useWatch(on))
}

export function useAskedTabs(): readonly { tabId: string }[] {
  const lists = useEachAsker((asker, on) => asker.useAsked(on))
  const instructionAsks = useStore((s) => s.instructionAsks)
  const pageAsks = useStore((s) => s.pageAsks)
  const sessions = useStore((s) => s.sessions)
  return useMemo(
    () => [
      ...lists.flatMap((list) => list ?? NOTHING),
      ...instructionAsks,
      ...pageAsks,
      ...sessions.filter((s) => s.asksInTheBrowser)
    ],
    [...lists, instructionAsks, pageAsks, sessions]
  )
}

export function useOverTerminal(): (tabId: string) => OverTerminal | undefined {
  const lookups = useEachAsker((asker, on) => asker.useOverTerminal(on))
  return (tabId) => lookups.map((overOf) => overOf?.(tabId)).find(Boolean)
}

export function usePageAsk(ownerTab: string | null): PageAsk | undefined {
  return useEachAsker((asker, on) => asker.usePageAsk(ownerTab, on)).find(Boolean)
}

export function useHeldGuests(): readonly number[] {
  const lists = useEachAsker((asker, on) => asker.useHeldGuests(on))
  return useMemo(() => lists.flatMap((list) => list ?? NOTHING), lists)
}
