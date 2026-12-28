import { START_CALLED_OFF } from '@shared/types'
import { useStore } from '@renderer/store'
import { visitTab } from '@renderer/sessionClick'

export async function handDiscordToTheButler(ownerWords?: string): Promise<string | null> {
  const r = await window.api.discord.setUpWithButler(ownerWords)
  if (!r.ok) return r.error
  useStore.getState().setSettingsOpen(false)
  visitTab(r.tabId)
  return null
}

export async function setUpDiscordWithButler(): Promise<string | null> {
  const failure = await handDiscordToTheButler()
  return failure === START_CALLED_OFF ? null : failure
}
