import { fillSlots } from '@core/prompt'
import { WAITING_QUESTION_TOOL as ASK } from '@plugins/sessions/api'
import { channelLabel, ownedGuilds } from '@plugins/discord/shared/channels'
import { BACKEND_PRODUCT, SESSION_BACKENDS } from '@shared/sessionBackend'
import type { DiscordSettings, DiscordStatus } from '@shared/types'

const QUESTION_TOOL_OF_EACH_AGENT = SESSION_BACKENDS.map(
  (b) =>
    `${ASK[b]} in ${BACKEND_PRODUCT[b]}${fillSlots('{{discord-setup-question-tool-note}}', {
      agent: b,
      values: { 'question-tool': ASK[b] }
    })}`
).join(', ')

export const DISCORD_SETUP_STEPS = `How to set up Discord for the owner, so they can talk to their butler from a Discord channel. Work in the Workbench browser with playwright-cli. The owner sees that browser in Koloft and does the steps you cannot.

Rules:
- Never read, copy, print or type the bot token. Use "koloft discord token --from-page" to save it; Koloft reads it from the page itself, then reloads the page so the token is gone, and tells you only "saved" or why not. It refuses while you are attached.
- "Detach" means run "playwright-cli close", so no tool is attached to the browser; "re-attach" means open the page again with playwright-cli. Detach before every step the owner does by hand (signing in, typing a name or a password, clicking Create, any "I am human" check). Then ask the owner inside Koloft whether they are done, and re-attach only after they say yes, except where a step below says to stay detached.
- You cannot reload while detached: run "koloft discord reload" and Koloft reloads the Discord page for you. Never ask the owner to reload.
- Ask the owner only inside Koloft, never on Discord, and ask one question at a time: wait for the answer before the next, and skip any question that answer has already settled. Ask every question with your question tool, which shows the owner a box with choices and waits for the answer: ${QUESTION_TOOL_OF_EACH_AGENT}. Never sleep or poll while you wait: the owner's reply starts your next turn.
- Run "koloft discord status" first and again after each step; skip every step it says is done. A bot token Discord refuses is not done: do steps 2 to 5 to get a new one. Do steps 2 to 5 too when the owner says they want to change the bot, even though status says the token is saved.

Steps:
1. Open https://discord.com/developers/applications. If it asks to sign in, detach, ask the owner to sign in, and re-attach once they are done.
2. Do every click and every bit of typing yourself; the owner only signs in, types passwords or codes, clicks the one button named below, and passes "I am human" checks. If the page lists apps already, ask the owner once whether one of them is the bot to use. If they pick one, open it and go on from step 4: Discord never shows an old token again, so Koloft needs a new one. If they pick none, or no app is listed, make a new one without asking.
3. New app: click New Application, type the name (the one the owner gave, or else Koloft; if an app on the list already has that name, add the next free number, as in Koloft 2), tick the terms box. Discord refuses Create while a tool is attached, so then detach and ask the owner to click Create and pass the check. If Create is refused anyway, run "koloft discord reload" and ask them once more; if that fails too, ask them to make it in their normal browser. Re-attach once they are done.
4. Open the app's Bot page (https://discord.com/developers/applications/<app id>/bot). Before you click Reset Token, tell the owner that a new token stops this bot wherever else it runs with the old one, and ask whether to go on. Then click Reset Token. Before the confirm button (Yes, Do It!), detach and ask the owner to click it and type a password or code if Discord asks. Stay detached from then on: the new token is on the page.
5. Once the owner says they are done, still detached, run "koloft discord token --from-page". It must say saved. Only then re-attach.
6. Run "koloft discord status". Koloft finds the owner and turns Message Content on by itself. If status says Message Content is off, open the Bot page and ask the owner to turn on Message Content Intent and click Save Changes.
7. If status lists no server the owner owns with the bot in it and the owner has no server of their own, open https://discord.com/channels/@me and click + then Create My Own, For me and my friends, name it, and Create; if an "I am human" check comes up, detach and ask the owner to pass it.
8. Run "koloft discord invite" and open the address it prints. If the page offers to continue in the Discord app, click the choice to continue in the browser. Ask the owner which of their servers the bot should join, pick exactly that one in the list, and before you click Authorize ask the owner to confirm the server name shown on the page; never pick a server the owner did not name. At the "I am human" check, detach and ask the owner to pass it.
9. Run "koloft discord bind --new-channel" unless status already shows the butler's channel. If it says the bot is not allowed to make channels yet, go back to step 8 to invite the bot again, then run it again.
10. Ask the owner to write a line in that channel themselves (a message the bot or you post does not reach the butler), wait until they say the butler answered there, then tell them what is done.`

function tokenState(phase: DiscordStatus['phase']): string {
  if (phase === 'off') return 'not saved'
  return phase === 'token' ? 'saved, but Discord refuses it' : 'saved'
}

export function setupStatusText(s: DiscordStatus, discord: DiscordSettings): string {
  const owned = ownedGuilds(s.guilds, discord.userId)
  const bound = discord.channel
  return [
    `Bot token: ${tokenState(s.phase)}`,
    `Connection: ${s.phase}${s.botName ? ` as ${s.botName}` : ''}`,
    `Owner: ${discord.userId ? (discord.userName ?? discord.userId) : 'not known yet'}${s.appOwner ? ' (owner of the app)' : ''}`,
    `Message Content: ${s.phase === 'connected' ? 'on' : s.phase === 'intents' ? 'off' : 'unknown until connected'}`,
    `Servers the owner owns with the bot in them: ${owned.map((g) => g.name).join(', ') || 'none'}`,
    `The butler's channel: ${bound ? channelLabel(bound) : 'none'}`
  ].join('\n')
}
