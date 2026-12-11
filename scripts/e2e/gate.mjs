import { VM_NAME, testVmExists, whyNoVm } from './vm.mjs'

export const ENTRY_MARK = 'KOLOFT_E2E_FROM_ENTRY'

// ADR-0057
export default function onlyThroughTheEntry() {
  if (process.env[ENTRY_MARK] === '1' || whyNoVm() || !testVmExists()) return
  throw new Error(
    `This Mac has the e2e test VM (${VM_NAME}), so e2e runs go through \`npm run test:e2e -- <playwright args>\`, which launches the app inside it. A Playwright run started any other way would launch every app on this Mac.`
  )
}
