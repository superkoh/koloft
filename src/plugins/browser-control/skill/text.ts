import type { TextBlock } from '@core/plugin'
import { ENDPOINT_ALREADY_HAS_A_CLIENT } from '@shared/browserTabEnv'
import { SESSION_BACKENDS, kindsOf, productList } from '@shared/sessionBackend'

export const TEXT: readonly TextBlock[] = [
  {
    slot: 'koloft-skill-web-pages',
    text: ' Also says how to click, type in and read the Workbench web pages with the playwright-cli command.'
  },
  { slot: 'koloft-skill-web-pages-command', text: ' or playwright-cli' },
  {
    slot: 'koloft-help-web-pages',
    text: `

WEB PAGES

To use the web pages in this session's Workbench, drive them with the playwright-cli command (a tool that controls a browser), which Koloft puts in ${kindsOf(SESSION_BACKENDS, 'and')} sessions on this computer. Run it by that name, not through npx or a full path, so you get Koloft's copy. "playwright-cli --help" lists its commands.
    Example: playwright-cli open https://example.com
    Example: playwright-cli snapshot
When the owner allows browser control, it drives the Workbench browser, whose address is in $KOLOFT_BROWSER_CDP; otherwise it starts a hidden browser of its own. In the Workbench it works in tabs of its own, which the owner sees marked as driven by you; it cannot see the tabs the owner opened, so open the address you need yourself. The Workbench browser takes one tool at a time: if Playwright MCP tools also drive it in this session, the one that comes second is refused with "${ENDPOINT_ALREADY_HAS_A_CLIENT}", so use one of the two ("playwright-cli close" lets go of it). A ${productList(SESSION_BACKENDS, 'or')} session on another machine (over SSH) reaches the Workbench browser too, through Koloft's ssh connection: there playwright-cli reads the address each time it runs, so $KOLOFT_BROWSER_CDP is not set there and Playwright MCP tools cannot use the Workbench browser. After Koloft restarts or that connection comes back, go on with your next command: playwright-cli goes back to the page you were on, or says what to do. A page on another machine's own localhost has to be opened again. From a session on another machine it cannot open file:// pages, upload files, or open a server of the owner's Mac (the Mac's own network addresses, its other 127.x addresses, names ending in .localhost, or a name that points at the Mac).`
  }
]
