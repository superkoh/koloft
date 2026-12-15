import { describe, it, expect } from 'vitest'
import {
  NO_BOT_PAGE,
  NO_TOKEN_ON_PAGE,
  NOT_SAVED,
  SAVED,
  saveTokenFromPage,
  STILL_ATTACHED,
  type GuestPage
} from '../../../../src/plugins/discord/main/tokenFromPage'

const TOKEN = 'MTQyNzAwMDAwMDAwMDAwMDAw.GabcDe.abcdefghijklmnopqrstuvwxyz0123456789'
const BOT = 'https://discord.com/developers/applications/700/bot'

function page(url: string, text: string): GuestPage & { ran: number; reloads: number } {
  const p = {
    ran: 0,
    reloads: 0,
    url: () => url,
    run: async (script: string) => {
      p.ran++
      return new Function('document', `return ${script}`)({ body: { innerText: text } })
    },
    reload: async () => {
      p.reloads++
    }
  }
  return p
}

function saver(): { save: (t: string) => Promise<boolean>; saved: string[] } {
  const saved: string[] = []
  return {
    saved,
    save: async (t) => {
      saved.push(t)
      return true
    }
  }
}

describe('saving the bot token from the Workbench page', () => {
  it('reads it from the Bot page and reloads the page before saving it, so no snapshot taken while it saves can show it', async () => {
    const bot = page(BOT, `Token\n${TOKEN}\nCopy`)
    const saved: Array<{ token: string; reloadsBefore: number }> = []
    const save = async (token: string): Promise<boolean> => {
      saved.push({ token, reloadsBefore: bot.reloads })
      return true
    }
    expect(await saveTokenFromPage([bot], false, save)).toBe(SAVED)
    expect(saved).toEqual([{ token: TOKEN, reloadsBefore: 1 }])
    expect(bot.reloads).toBe(1)
  })

  it('refuses while a tool is still attached to the browser, and reads nothing', async () => {
    const bot = page(BOT, TOKEN)
    const { save, saved } = saver()
    expect(await saveTokenFromPage([bot], true, save)).toBe(STILL_ATTACHED)
    expect([bot.ran, saved.length]).toEqual([0, 0])
  })

  it('never runs anything on another page, even one that shows a token or looks alike', async () => {
    const lookalikes = [
      page('https://discord.com.evil.example/developers/applications/700/bot', TOKEN),
      page('http://discord.com/developers/applications/700/bot', TOKEN),
      page('https://discord.com/developers/applications/700/information', TOKEN),
      page('https://example.com/?u=https://discord.com/developers/applications/700/bot', TOKEN)
    ]
    const { save, saved } = saver()
    expect(await saveTokenFromPage(lookalikes, false, save)).toBe(NO_BOT_PAGE)
    expect(lookalikes.map((p) => p.ran)).toEqual([0, 0, 0, 0])
    expect(saved).toEqual([])
  })

  it('says so when the Bot page shows no token, and reloads it all the same', async () => {
    const bot = page(BOT, 'Reset Token')
    expect(await saveTokenFromPage([bot], false, saver().save)).toBe(NO_TOKEN_ON_PAGE)
    expect(bot.reloads).toBe(1)
  })

  it('reloads the page even when the Keychain refuses the token, so it does not stay on screen', async () => {
    const bot = page(BOT, TOKEN)
    expect(await saveTokenFromPage([bot], false, async () => false)).toBe(NOT_SAVED)
    expect(bot.reloads).toBe(1)
  })
})
