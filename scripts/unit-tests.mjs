import { createRequire } from 'node:module'
import path from 'node:path'
import { whyNoVm } from './e2e/vm.mjs'

const vitestFolder = path.dirname(createRequire(import.meta.url).resolve('vitest/package.json'))
const vitest = [process.execPath, path.join(vitestFolder, 'vitest.mjs'), ...process.argv.slice(2)]
// PLATFORM§85
const givingWayToTheTestVm = ['/usr/sbin/taskpolicy', '-c', 'utility', ...vitest]
const command = whyNoVm() ? vitest : givingWayToTheTestVm

process.execve(command[0], command, process.env)
