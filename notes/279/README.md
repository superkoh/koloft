# #279 probe notes

This folder lives only on the probe branch `fix/279-cdp-focus-media`. If round 6 turns
it into a pull request, delete the folder there: the lasting facts are in
`docs/platform-contract.md` §14 and §18.

## What changed since round 5

Rounds 1–5 used playwright-cli 0.1.18. The playwright-cli Koloft ships now (0.1.23)
attaches with `noDefaults: true` and sends no `Emulation` call (measured, ledger §14),
so the colour-scheme difference is already gone in the shipped app. What a page still
sees differently is the relay's own focus emulation, and `Runtime.enable` /
`Log.enable` / `Network.enable`.

## Round 6 (needs a person: a signed-in Discord account and the hCaptcha)

Sign in to Discord in the Workbench browser, have a session attach the bundled
playwright-cli (`playwright-cli open https://discord.com/developers/applications`),
then do the captcha and click "Create" by hand. Look at `POST /api/v9/applications`.

- **6a**, in a dev build of this branch (or the installed app), as it starts:
  - **201** — the colour scheme (or something else 0.1.18 sent) was the signal, and
    the shipped playwright-cli no longer sends it. Close the issue; nothing to merge.
  - **403** — go on to 6b.
- **6b**, the same dev build started with `KOLOFT_PROBE_NO_FOCUS_EMULATION=1`:
  - **201** — the relay's focus emulation is the signal. Next: a fix that keeps the
    focus events agents need (measured below) without it, or turns it off for pages a
    person is using.
  - **403** — the signal is `Runtime.enable` (or `Log.enable`, `Network.enable`). Next:
    a probe branch whose relay does not forward them, and what playwright-cli loses.

## What the branch changes

- `KOLOFT_PROBE_NO_FOCUS_EMULATION=1` at launch leaves the relay's focus emulation off
  (measured: a `noDefaults` client attached, the top frame of a hidden page then reads
  `hasFocus()` false, as with no client; true without the switch). Probe only: drop it
  in any PR.
- The relay sends a client's `Emulation.setEmulatedMedia` on with
  `prefers-color-scheme: light` turned into "no override", so the page keeps the system
  colour scheme; the rest of the call (print, reduced motion) goes through as asked.
  Once a session asks for another scheme (`emulateMedia({ colorScheme: 'dark' })`),
  its calls go through unchanged, light too. This matters only for a client that
  attaches without `noDefaults` (the Playwright library's default), not for the bundled
  playwright-cli. `emulateMedia({ colorScheme: 'light' })` before any other scheme
  cannot be told from the attach call, so it gives the system scheme.
- Focus emulation stays on by default. Without it, a hidden page that an agent drives
  hears no focus or blur events (measured below), so forms that check a field on blur,
  menus that open on focus and the input-method hand-back (§10) would stop working.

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

## Bundled playwright-cli probe (e2e, same day, main's code)

`test/e2e/probe-279-cli.spec.ts`. The suite's own Playwright emulates light on every
guest, so the page is read before and after clearing that. Result:

```
before clearing suite ["127.0.0.1 dark=false focus=true","localhost dark=false focus=false"]
after clearing suite  ["127.0.0.1 dark=true focus=true","localhost dark=true focus=false"]
Emulation lines in the relay log: none
```

```ts
import fs from 'fs'
import path from 'path'
import { test, launchApp, quitAndClose } from './helpers/app'
import { startLocalSession } from './helpers/codex'
import { agentShell, waitBooted, wsRows } from './helpers/p1'
import { startEchoServer } from './helpers/fixtureServer'

test('probe 279: what the bundled playwright-cli sends on attach', async ({ env }) => {
  test.setTimeout(180_000)
  const server = await startEchoServer()
  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    await startLocalSession(page, env, 'claude')
    await app.evaluate(({ nativeTheme }) => {
      nativeTheme.themeSource = 'dark'
    })
    const tabId = (await wsRows(page, 'ws-a').getAttribute('data-tab-id'))!
    server.page('/inner', '<!doctype html><title>inner</title>')
    const url = server.page(
      '/probe',
      `<!doctype html><title>probe</title><iframe src="${server.localhostUrl('/inner')}"></iframe>`
    )
    const run = agentShell(page, tabId, 60_000)
    console.log('PROBE open', await run(`playwright-cli open ${url}`))
    const read = (): Promise<string[]> =>
      app.evaluate(async ({ webContents }) => {
        const wc = webContents.getAllWebContents().find((w) => w.getURL().endsWith('/probe'))
        if (!wc) return []
        return await Promise.all(
          wc.mainFrame.framesInSubtree.map(
            (f) =>
              f.executeJavaScript(
                'location.host + " dark=" + matchMedia("(prefers-color-scheme: dark)").matches + " focus=" + document.hasFocus()'
              ) as Promise<string>
          )
        )
      })
    const suiteView = app.windows().find((w) => w.url().endsWith('/probe'))
    console.log('PROBE before clearing suite', JSON.stringify(await read()))
    if (suiteView) await suiteView.emulateMedia({ colorScheme: null })
    console.log('PROBE after clearing suite', JSON.stringify(await read()))
    console.log('PROBE eval', await run('playwright-cli eval document.title'))
    const log = fs.readFileSync(path.join(env.home, 'cdp-log.txt'), 'utf8')
    console.log(
      'PROBE methods',
      JSON.stringify(
        [...new Set([...log.matchAll(/^in \{"id":\d+,"method":"([^"]+)"/gm)].map((m) => m[1]))]
      )
    )
    console.log(
      'PROBE emulation lines\n' +
        log
          .split('\n')
          .filter((l) => l.includes('Emulation.'))
          .join('\n')
    )
    await run('playwright-cli close')
  } finally {
    await quitAndClose(app)
    await server.close()
  }
})
```

## Probe switch check (e2e, same day, this branch)

`test/e2e/probe-279-switch.spec.ts`. A `noDefaults` client (as playwright-cli attaches)
opens a page and leaves; the suite's focus emulation is turned off; the client attaches
again. Result:

```
{"probe":"","nobody":false,"attached":true}
{"probe":"1","nobody":false,"attached":false}
```

```ts
import { chromium, type Browser } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { cdpEndpointOf, guestByUrl } from './helpers/browser'
import { startSessionIn, waitBooted } from './helpers/p1'
import { startEchoServer } from './helpers/fixtureServer'

for (const probe of ['', '1']) {
  test(`probe 279: relay focus emulation with KOLOFT_PROBE_NO_FOCUS_EMULATION='${probe}'`, async ({
    env
  }) => {
    test.setTimeout(180_000)
    if (probe) env.launchEnv.KOLOFT_PROBE_NO_FOCUS_EMULATION = probe
    const server = await startEchoServer()
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')
      const url = await cdpEndpointOf(env)
      const seen = server.page('/seen', '<!doctype html><title>seen</title>')
      const focus = (): Promise<boolean> =>
        app.evaluate(async ({ webContents }) => {
          const wc = webContents.getAllWebContents().find((w) => w.getURL().endsWith('/seen'))
          return (await wc!.executeJavaScript('document.hasFocus()')) as boolean
        })
      const first = await chromium.connectOverCDP(url, { noDefaults: true })
      try {
        await (await first.contexts()[0].newPage()).goto(seen)
      } finally {
        await first.close()
      }
      const suiteView = await guestByUrl(app, '/seen')
      await (
        await suiteView.context().newCDPSession(suiteView)
      ).send('Emulation.setFocusEmulationEnabled', { enabled: false })
      const nobody = await focus()
      let again: Browser | undefined
      await expect(async () => {
        again = await chromium.connectOverCDP(url, { noDefaults: true })
      }).toPass({ timeout: 30_000 })
      try {
        await expect
          .poll(() => again!.contexts()[0].pages().length, { timeout: 30_000 })
          .toBeGreaterThan(0)
        await again!.contexts()[0].pages()[0].evaluate('1')
        console.log('PROBE', JSON.stringify({ probe, nobody, attached: await focus() }))
      } finally {
        await again?.close().catch(() => {})
      }
    } finally {
      await quitAndClose(app)
      await server.close()
    }
  })
}
```
