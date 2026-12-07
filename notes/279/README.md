# #279 probe notes

This folder lives only on the probe branch `fix/279-cdp-focus-media`. If round 6 turns
it into a pull request, delete the folder there: the lasting facts are in
`docs/platform-contract.md` §14 and §18.

## Round 6 (needs a person)

In a dev build of this branch: sign in to Discord, attach playwright-cli to the
Workbench browser, `goto https://discord.com/developers/applications`, then do the
captcha and click "Create" by hand. Look at `POST /api/v9/applications`:

- **201** — the colour scheme was the signal. This branch is the fix: open a PR from it.
- **403** — the colour scheme was not it. The signal is `Runtime.enable` (or another
  part of the attachment); the next try is a relay that does not forward it.

## What the branch changes

- The relay answers a client's attach-time `Emulation.setEmulatedMedia`
  (`prefers-color-scheme: light` plus three defaults) itself and does not send it to
  the page, so the page keeps the system colour scheme. A call that asks for anything
  else (`emulateMedia({ colorScheme: 'dark' })`, `{ media: 'print' }`) still goes
  through, and so does every later call on that session.
  `emulateMedia({ colorScheme: 'light' })` as the first call sends exactly the attach
  call, so it gives the system scheme instead of light.
- Focus emulation stays on. Without it, a hidden page that an agent drives hears no
  focus or blur events (measured below), so forms that check a field on blur, menus
  that open on focus and the input-method hand-back (§10) would stop working. In rounds
  3 and 5 the person clicked in the page, so its top frame had focus with or without
  emulation (inferred, not checked).

## Focus probe (e2e, 2026-12-07, Electron 43.8.7, Playwright 1.65)

Run on a build where the relay did not turn focus emulation on and answered the
client's `Emulation.setFocusEmulationEnabled` itself. Saved as
`test/e2e/probe-279-focus.spec.ts` to run it. Result:

```
/off {"hasFocus":false,"active":"go","heard":["blur:undefined","change:a","change:b"]}
/on  {"hasFocus":true,"active":"go","heard":["focus:a","focusin:a","change:a","blur:a","onblur-a","focusout:a","focus:b","focusin:b","change:b","blur:b","focusout:b","focus:go","focusin:go"]}
```

```ts
import { type Page } from '@playwright/test'
import { test, expect } from './helpers/app'
import { cdpEndpointOf, connectCdp, guestByUrl } from './helpers/browser'
import { startSessionIn, waitBooted } from './helpers/p1'
import { startEchoServer } from './helpers/fixtureServer'

const FORM =
  '<!doctype html><title>form</title><input id="a"><input id="b"><button id="go">go</button>' +
  '<script>window.heard=[];for(const t of ["focus","blur","focusin","focusout","change"])' +
  'addEventListener(t,e=>heard.push(t+":"+(e.target.id||e.target.nodeName)),true);' +
  'document.getElementById("a").addEventListener("blur",()=>heard.push("onblur-a"))</script>'

test('probe 279: what a hidden driven page hears with and without focus emulation', async ({
  app,
  page,
  env
}) => {
  test.setTimeout(240_000)
  const server = await startEchoServer()
  try {
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    const url = await cdpEndpointOf(env)
    server.page('/off', FORM)
    server.page('/on', FORM)
    const first = await connectCdp(page, url)
    try {
      for (const p of ['/off', '/on'])
        await (await first.contexts()[0].newPage()).goto(server.url(p))
    } finally {
      await first.close()
    }
    const off = await guestByUrl(app, '/off')
    await (await off.context().newCDPSession(off)).send('Emulation.setFocusEmulationEnabled', {
      enabled: false
    })
    const on = await guestByUrl(app, '/on')
    await (await on.context().newCDPSession(on)).send('Emulation.setFocusEmulationEnabled', {
      enabled: true
    })

    const again = await connectCdp(page, url)
    try {
      const find = (suffix: string): Page | undefined =>
        again
          .contexts()[0]
          .pages()
          .find((p) => p.url().endsWith(suffix))
      await expect.poll(() => find('/off') && find('/on'), { timeout: 30_000 }).toBeTruthy()
      for (const suffix of ['/off', '/on']) {
        const p = find(suffix)!
        await p.fill('#a', 'x')
        await p.fill('#b', 'y')
        await p.click('#go')
        const read = await app.evaluate(async ({ webContents }, s) => {
          const wc = webContents.getAllWebContents().find((w) => w.getURL().endsWith(s))
          return await wc!.executeJavaScript(
            'JSON.stringify({hasFocus: document.hasFocus(), active: document.activeElement.id, heard})'
          )
        }, suffix)
        console.log('PROBE', suffix, read)
      }
    } finally {
      await again.close().catch(() => {})
    }
  } finally {
    await server.close()
  }
})
```
