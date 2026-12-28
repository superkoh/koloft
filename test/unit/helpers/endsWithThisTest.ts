import { spawn } from 'child_process'

const SIGKILL = 9
const SIGTERM = 15
const LOOKS_EVERY_MS = 1000

export const THIS_TEST_RUNS = `kill -0 ${process.pid} 2>/dev/null`

const nodeEndsItselfBy = (signal: number): string =>
  `setInterval(function () { try { process.kill(${process.pid}, 0) } catch { clearInterval(this); process.kill(process.pid, ${signal}) } }, ${LOOKS_EVERY_MS}).unref();`

export const NODE_ENDS_WITH_THIS_TEST = nodeEndsItselfBy(SIGKILL)
export const NODE_IS_TOLD_TO_END_WITH_THIS_TEST = nodeEndsItselfBy(SIGTERM)

export const killsOnceThisTestIsGone = (pid: number): void =>
  spawn(
    '/bin/sh',
    ['-c', `while ${THIS_TEST_RUNS}; do kill -0 ${pid} || exit; sleep 1; done; kill -9 ${pid}`],
    { detached: true, stdio: 'ignore' }
  ).unref()
