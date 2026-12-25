const fs = require('fs')
const path = require('path')

// PLATFORM§17
const args = process.argv.slice(3)
const { PLAYWRIGHT_CLI_SESSION, PLAYWRIGHT_MCP_CDP_ENDPOINT, PLAYWRIGHT_MCP_OUTPUT_DIR } =
  process.env
const session = path.join(
  process.env.FAKE_CLI_CACHE,
  'daemon',
  'a-workspace',
  `${PLAYWRIGHT_CLI_SESSION}.session`
)
const [command, value] = args.filter((a) => !a.startsWith('-'))
const browser = JSON.parse(fs.readFileSync(process.env.FAKE_BROWSER, 'utf8'))

const keepPages = () => fs.writeFileSync(process.env.FAKE_BROWSER, JSON.stringify(browser))
const fails = (why) => {
  console.error(why)
  process.exit(1)
}
const nowOn = (index) => fs.writeFileSync(session, String(index))
const pageInUse = () => Number(fs.readFileSync(session, 'utf8'))
const listPages = () => {
  console.log('### Open tabs')
  for (const [i, url] of browser.pages.entries())
    console.log(`- ${i}: ${i === pageInUse() ? '(current) ' : ''}[Page ${i}](${url})`)
}
const showPage = () => {
  console.log(`### Page\n- Page URL: ${browser.pages[pageInUse()]}\n- Page Title: A page`)
}

if (command === 'open' || command === 'attach') {
  if (browser.refuses) fails(`Error: ${browser.refuses}`)
  if (PLAYWRIGHT_MCP_CDP_ENDPOINT !== browser.address)
    fails(`Error: connect ECONNREFUSED at ${PLAYWRIGHT_MCP_CDP_ENDPOINT}`)
  if (!browser.pages.length) browser.pages.push('about:blank')
  if (command === 'open') browser.pages[0] = value ?? 'about:blank'
  keepPages()
  for (const dir of [path.dirname(session), PLAYWRIGHT_MCP_OUTPUT_DIR])
    fs.mkdirSync(dir, { recursive: true })
  nowOn(0)
  showPage()
  if (browser.pages.length > 1) listPages()
} else if (!fs.existsSync(session)) {
  if (command !== 'close' && command !== 'detach')
    fails(`The browser '${PLAYWRIGHT_CLI_SESSION}' is not open, please run open first`)
} else if (command === 'close' || command === 'detach') fs.rmSync(session)
else if (command === 'tab-list') listPages()
else if (command === 'tab-select') {
  nowOn(Number(value))
  listPages()
} else if (command === 'tab-new') {
  nowOn(browser.pages.push(value) - 1)
  keepPages()
  listPages()
} else {
  fs.appendFileSync(process.env.FAKE_CLI_RAN_ON, `${browser.pages[pageInUse()]}\n`)
  showPage()
}
