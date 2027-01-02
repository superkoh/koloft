import { describe, it, expect, afterEach, beforeEach, onTestFinished } from 'vitest'
import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import {
  MACHINE,
  eachCaseHasAFreshMacAndMachine,
  filesUnder,
  launchKoloft,
  machineHome,
  restartKoloft,
  userData,
  world,
  type RunningKoloft
} from './helpers/gitAccountsWorld'
import { shellOnThisMacAsTheMachine } from './helpers/agentTabs'
import { startFakeForge, type FakeForge, type ForgeKind } from '../e2e/helpers/fakeForge'
import { fileNameOf } from '../../src/main/gitConfigFile'
import { listGitPicks } from '../../src/main/gitAccounts'
import type { MachineRun } from '../../src/main/gitMachineAccounts'
import type { GitTracking } from '../../src/main/gitFreshness'
import { SshHost } from '../../src/main/host/sshHost'
import {
  MACHINE_SSH_KEY,
  REMOTE_URLS_OF_EACH,
  SSH_GREETING,
  SYNC_FILES
} from '../../src/main/remote/gitAccounts'
import { REMOTE_GIT_DIR, remoteAnswerCommand, remoteShCommand } from '../../src/main/remote/install'
import type { BytesResult } from '../../src/main/remote/ssh'
import { gitAccountId, gitHostOf } from '../../src/shared/gitAccountOps'
import { formatRemoteKey, parseRemoteKey } from '../../src/shared/remoteKey'
import type { WorkspaceGitSsh } from '../../src/shared/types'

const OTHER_MACHINE = 'buildbox'
const FETCH_GIVES_UP_AFTER_MS = 15_000
const SHOWN_WITHIN_MS = 10_000
const A_WHOLE_FLOW_MS = 90_000
const SSH_PORT: Record<ForgeKind, string> = { gitea: '2222', gitlab: '2224' }
const GREETING: Record<ForgeKind, string> = {
  gitea:
    "Hi there, %s! You've successfully authenticated, but Gitea does not provide shell access.",
  gitlab: 'Welcome to GitLab, @%s!'
}
const KEYS_PAGE: Record<ForgeKind, string> = {
  gitea: '/user/settings/keys',
  gitlab: '/-/user_settings/ssh_keys'
}
const LINK_IS_DOWN = 'ssh: connect to host devbox port 22: Operation timed out'
const WANTS_A_PASSWORD = 'dev@devbox: Permission denied (publickey,password).'
const GIT_SERVER_IS_DOWN = 'ssh: connect to host 127.0.0.1 port 2222: Connection refused'
const GIT_SERVER_IS_UNKNOWN = 'Host key verification failed.'

eachCaseHasAFreshMacAndMachine()

const homeOf = (machine: string): string =>
  machine === MACHINE ? machineHome : path.join(world, `${machine}-home`)
const gitAccountsOn = (machine: string): string => path.join(homeOf(machine), REMOTE_GIT_DIR)
const sshServer = (kind: ForgeKind): string => path.join(world, 'ssh-server', SSH_PORT[kind])
const reposOnTheServer = (kind: ForgeKind): string => path.join(sshServer(kind), 'repos')

const NO_CONNECTION = 'no-connection'
const STAYS_IN_THE_BACKGROUND = 'ssh-stays-in-the-background'

const SSH_THAT_REACHES_ONLY_THE_FAKE_SERVERS = `#!/bin/sh
[ "$1" = -G ] && exec /usr/bin/ssh -F /dev/null "$@"
printf '%s\\n' "$*" >> "$HOME/ssh-calls"
stays="$HOME/${STAYS_IN_THE_BACKGROUND}"
case "$*" in
  *ControlMaster=no*) ;;
  *) [ -e "$stays" ] && rm "$stays" && { sleep 60 </dev/null >/dev/null & echo $! > "$stays.pid"; } ;;
esac
key= port=22
while [ $# -gt 0 ]; do
  case "$1" in
    -i) key=$2; shift 2 ;;
    -p) port=$2; shift 2 ;;
    -o) shift 2 ;;
    -*) shift ;;
    *) break ;;
  esac
done
server='${path.join(world, 'ssh-server')}'/$port
[ ! -e "$server/${NO_CONNECTION}" ] || { cat "$server/${NO_CONNECTION}" >&2; exit 255; }
public="$(ssh-keygen -y -f "$key" 2>/dev/null | cut -d' ' -f2)"
login="$(awk -v key="$public" 'key != "" && $1 == key { print $2 }' "$server/keys")"
[ -n "$login" ] || { echo "$1: Permission denied (publickey)." >&2; exit 255; }
[ $# -gt 1 ] || { printf "$(cat "$server/greeting")\\n" "$login"; exit 0; }
verb="\${2%% *}" repo="\${2#*\\'}"
exec git "\${verb#git-}" "$server/repos\${repo%\\'}"
`

const NO_ROOM_FOR_TEMP_FILES = 'no-room-for-temp-files'

const MKTEMP_IN_THE_MACHINES_OWN_FOLDER = `#!/bin/sh
[ $# = 0 ] || exec /usr/bin/mktemp "$@"
[ ! -e "$HOME/${NO_ROOM_FOR_TEMP_FILES}" ] || { echo 'mktemp: No space left on device' >&2; exit 1; }
exec /usr/bin/mktemp "$HOME/tmp/XXXXXX"
`

let forges: Record<ForgeKind, FakeForge>
let linkSays: string | undefined
let linkBreaksAt: { script: string; when: 'before' | 'after'; says: string } | undefined
let duringTheGreeting: (() => Promise<void>) | undefined
let machineSets: string
let crossedTheLink: string[]

async function overTheLink(machine: string, cmd: string, input = ''): Promise<BytesResult> {
  crossedTheLink.push(cmd, input)
  if (linkSays) return { code: 255, stdout: Buffer.alloc(0), stderr: `${linkSays}\n` }
  const inTheShellThere = shellOnThisMacAsTheMachine(
    () => homeOf(machine),
    () => '/bin/sh'
  )
  const r = await inTheShellThere(`${machineSets}${cmd}`, { input: Buffer.from(input) })
  crossedTheLink.push(r.stdout.toString(), r.stderr)
  return r
}

const runOnMachine: MachineRun = async (machine, script, args = [], opts = {}) => {
  const breaksHere = linkBreaksAt?.script === script ? linkBreaksAt : undefined
  if (breaksHere?.when === 'before') linkSays = breaksHere.says
  if (script === SSH_GREETING) await duringTheGreeting?.()
  const r = await overTheLink(machine, remoteAnswerCommand(script, args), opts.input)
  if (breaksHere) linkSays = breaksHere.says
  return { ...r, stdout: r.stdout.toString() }
}

const machineHost = (machine: string): SshHost =>
  new SshHost(machine, {
    moreSkillFoldersInTheHome: () => [],
    run: (cmd, opts) => overTheLink(machine, cmd, opts?.input?.toString()),
    shell: () => ({ spawnCwd: '/' }),
    watch: () => {},
    unwatch: () => {},
    github: {},
    tabs: {} as never
  })

function git(home: string, ...args: string[]): string {
  return execFileSync('git', args, {
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin', HOME: home, GIT_CONFIG_NOSYSTEM: '1' }
  }).trim()
}

function setUpMachine(machine: string): void {
  const home = homeOf(machine)
  for (const dir of ['.local/bin', 'tmp']) fs.mkdirSync(path.join(home, dir), { recursive: true })
  for (const [name, program] of [
    ['ssh', SSH_THAT_REACHES_ONLY_THE_FAKE_SERVERS],
    ['mktemp', MKTEMP_IN_THE_MACHINES_OWN_FOLDER]
  ])
    fs.writeFileSync(path.join(home, '.local', 'bin', name), program, { mode: 0o755 })
  fs.writeFileSync(
    path.join(home, '.gitconfig'),
    '[user]\n\tname = Dev\n\temail = dev@example.com\n[credential]\n\thelper =\n'
  )
}

function setUpSshServer(kind: ForgeKind): void {
  fs.mkdirSync(path.join(reposOnTheServer(kind), 'acme'), { recursive: true })
  fs.writeFileSync(path.join(sshServer(kind), 'greeting'), GREETING[kind])
  fs.writeFileSync(path.join(sshServer(kind), 'keys'), '')
}

beforeEach(async () => {
  linkSays = undefined
  linkBreaksAt = undefined
  duringTheGreeting = undefined
  machineSets = ''
  crossedTheLink = []
  for (const machine of [MACHINE, OTHER_MACHINE]) setUpMachine(machine)
  for (const kind of ['gitea', 'gitlab'] as const) setUpSshServer(kind)
  forges = { gitea: await startFakeForge('gitea'), gitlab: await startFakeForge('gitlab') }
  for (const forge of Object.values(forges)) forge.refuseHttps()
})
afterEach(() => Promise.all(Object.values(forges).map((f) => f.close())))

interface Checkout {
  machine: string
  kind: ForgeKind
  dir: string
  ws: string
}

const originOnTheServer = (kind: ForgeKind, name: string): string =>
  path.join(reposOnTheServer(kind), 'acme', `${name}.git`)

function checkout(kind: ForgeKind, name: string, machine = MACHINE, overHttps = false): Checkout {
  const home = homeOf(machine)
  const origin = originOnTheServer(kind, name)
  if (!fs.existsSync(origin)) {
    git(home, 'init', '-q', '--bare', '-b', 'main', origin)
    publish(kind, name, 'first')
  }
  const dir = path.join(home, `${kind}-${name}`)
  git(home, 'clone', '-q', origin, dir)
  const server = overHttps ? forges[kind].url : `ssh://git@127.0.0.1:${SSH_PORT[kind]}`
  git(home, '-C', dir, 'remote', 'set-url', 'origin', `${server}/acme/${name}.git`)
  return { machine, kind, dir, ws: formatRemoteKey(machine, dir) }
}

function publish(kind: ForgeKind, name: string, subject: string): void {
  const home = homeOf(MACHINE)
  const publisher = path.join(world, `publisher-${kind}-${name}`)
  if (!fs.existsSync(publisher)) git(home, 'clone', '-q', originOnTheServer(kind, name), publisher)
  git(home, '-C', publisher, 'commit', '-q', '--allow-empty', '-m', subject)
  git(home, '-C', publisher, 'push', '-q', 'origin', 'HEAD:main')
}

const bobOn = (kind: ForgeKind): string => gitAccountId(gitHostOf(forges[kind].url), 'bob')

async function bobIsPickedFor(k: RunningKoloft, ...checkouts: Checkout[]): Promise<void> {
  for (const { machine, kind, ws } of checkouts) {
    if (!k.service.views().some((a) => a.id === bobOn(kind) && a.machine === machine)) {
      const token = `token-of-bob-on-${kind}`
      forges[kind].addUser(token, { login: 'bob' })
      expect(
        await k.service.addToken({ platform: kind, url: forges[kind].url, token, machine })
      ).toEqual({ ok: true, login: 'bob' })
    }
    await k.service.pick(ws, bobOn(kind))
    expect(k.service.workspaceAccount(ws)?.login).toBe('bob')
  }
}

async function koloftFetches(k: RunningKoloft, at: Checkout): Promise<GitTracking | null> {
  const got = await machineHost(at.machine).freshness.measure(at.ws, FETCH_GIVES_UP_AFTER_MS)
  if (got.fetchStderr !== undefined) k.service.fetchFailed(at.ws, got.fetchStderr)
  return got.snapshot?.tracking ?? null
}

const panel = (k: RunningKoloft, at: Checkout): WorkspaceGitSsh | undefined =>
  k.service.workspaceAccount(at.ws)?.ssh

const OFFERS_A_KEY: WorkspaceGitSsh = { kind: 'https-refused', sshOnly: true }

async function aFetchMakesThePanelOfferAKey(k: RunningKoloft, at: Checkout): Promise<void> {
  expect(await koloftFetches(k, at)).toMatchObject({ fetched: false })
  await expect.poll(() => panel(k, at), { timeout: SHOWN_WITHIN_MS }).toEqual(OFFERS_A_KEY)
}

const keyFile = ({ machine, kind }: Checkout): string =>
  path.join(gitAccountsOn(machine), 'ssh', fileNameOf(bobOn(kind)))
const publicKeyOf = (at: Checkout): string => fs.readFileSync(`${keyFile(at)}.pub`, 'utf8').trim()

function thePlatformKnowsTheKeyAs(login: string, at: Checkout): void {
  fs.writeFileSync(
    path.join(sshServer(at.kind), 'keys'),
    `${publicKeyOf(at).split(' ')[1]} ${login}\n`
  )
}

function thePlatformForgetsAllKeys({ kind }: Checkout): void {
  fs.writeFileSync(path.join(sshServer(kind), 'keys'), '')
}

const showsTheKey = (at: Checkout, notTakenYet: boolean): WorkspaceGitSsh => ({
  kind: 'key',
  publicKey: publicKeyOf(at),
  keysPage: `${forges[at.kind].url}${KEYS_PAGE[at.kind]}`,
  notTakenYet
})

async function inASessionThere({ machine, dir }: Checkout, line: string): Promise<BytesResult> {
  return shellOnThisMacAsTheMachine(
    () => homeOf(machine),
    () => '/bin/sh'
  )(remoteShCommand(`cd "$1" && ${line}`, [dir]))
}

async function theKeyWorks(k: RunningKoloft, at: Checkout): Promise<void> {
  expect(await k.service.checkSshKey(at.ws)).toBeUndefined()
  expect(k.service.workspaceAccount(at.ws)?.login).toBe('bob')
  expect(panel(k, at)).toBeUndefined()
}

function anSshStaysInTheBackgroundOn(machine: string): () => boolean {
  const file = path.join(homeOf(machine), STAYS_IN_THE_BACKGROUND)
  const kill = (signal: number | 'SIGKILL'): boolean => {
    const pid = Number(fs.readFileSync(`${file}.pid`, 'utf8'))
    try {
      return pid > 0 && process.kill(pid, signal)
    } catch {
      return false
    }
  }
  fs.writeFileSync(file, '')
  onTestFinished(() => void kill('SIGKILL'))
  return () => kill(0)
}

const sshCallsOn = (machine: string): string[] =>
  fs
    .readFileSync(path.join(homeOf(machine), 'ssh-calls'), 'utf8')
    .trim()
    .split('\n')

function thePrivateKeyStayedOnTheMachine(at: Checkout): void {
  const secret = fs
    .readFileSync(keyFile(at), 'utf8')
    .split('\n')
    .filter((l) => l && !l.startsWith('-----'))
  expect(secret.length).toBeGreaterThan(1)
  const inTheClear = crossedTheLink.map((text) =>
    text.replace(/[A-Za-z0-9+/]{40,}={0,2}/g, (b64) => b64 + Buffer.from(b64, 'base64').toString())
  )
  const onTheMac = [
    path.join(userData, 'settings.json'),
    ...filesUnder(path.join(userData, 'git-accounts'))
  ].map((f) => fs.readFileSync(f, 'utf8'))
  const seen = [...inTheClear, ...onTheMac, ...sshCallsOn(at.machine)].join('\n')
  expect(seen).toContain(publicKeyOf(at))
  for (const line of secret) expect(seen.includes(line)).toBe(false)
}

describe('a repository on a machine, with an SSH remote on a server that refuses https', () => {
  it(
    'is offered a key after a fetch there; the key is made on that machine for its owner only and just the public half comes to the Mac; the panel shows it, after a restart too, until the server greets it as that account; then Koloft’s fetch and pull and a session’s push use it; a machine with no room for a temp file still has its fetch and its counts',
    async () => {
      const app = checkout('gitea', 'app')
      let k = launchKoloft(null, { runOnMachine })
      await bobIsPickedFor(k, app)
      const noRoomForTempFiles = path.join(machineHome, NO_ROOM_FOR_TEMP_FILES)
      fs.writeFileSync(noRoomForTempFiles, '')
      expect(await koloftFetches(k, app)).toMatchObject({ fetched: false, behind: 0, ahead: 0 })
      fs.rmSync(noRoomForTempFiles)
      await aFetchMakesThePanelOfferAKey(k, app)
      expect(fs.existsSync(keyFile(app))).toBe(false)

      expect(await k.service.makeSshKey(app.ws)).toBeUndefined()
      expect(publicKeyOf(app)).toMatch(/^ssh-ed25519 \S+ bob@koloft$/)
      expect(fs.statSync(keyFile(app)).mode & 0o777).toBe(0o600)
      expect(fs.statSync(path.dirname(keyFile(app))).mode & 0o777).toBe(0o700)
      expect(panel(k, app)).toEqual(showsTheKey(app, true))

      thePlatformKnowsTheKeyAs('mallory', app)
      expect(await k.service.checkSshKey(app.ws)).toBeUndefined()
      expect(panel(k, app)).toEqual(showsTheKey(app, true))

      k = await restartKoloft(k, { runOnMachine })
      await k.service.refreshRepoKeys([app.ws])
      expect(panel(k, app)).toEqual(showsTheKey(app, true))

      thePlatformKnowsTheKeyAs('bob', app)
      await theKeyWorks(k, app)

      publish('gitea', 'app', 'second')
      fs.writeFileSync(noRoomForTempFiles, '')
      expect(await koloftFetches(k, app)).toMatchObject({ fetched: true, behind: 1 })
      fs.rmSync(noRoomForTempFiles)
      expect(await koloftFetches(k, app)).toMatchObject({ fetched: true, behind: 1 })
      const before = git(homeOf(app.machine), '-C', app.dir, 'rev-parse', 'HEAD')
      const host = machineHost(app.machine)
      expect(
        await host.freshness.pull(app.ws, 'main', before, FETCH_GIVES_UP_AFTER_MS)
      ).toMatchObject({ ok: true, count: 1 })
      expect(await host.gitRun(app.ws, ['ls-remote', 'origin'], true)).toMatchObject({ code: 0 })
      expect(
        await inASessionThere(
          app,
          'git commit -q --allow-empty -m third && git push -q origin main'
        )
      ).toMatchObject({ code: 0 })
      const onTheServer = originOnTheServer('gitea', 'app')
      expect(git(homeOf(app.machine), '-C', onTheServer, 'log', '--format=%s', 'main')).toBe(
        'third\nsecond\nfirst'
      )
      const withTheKey = `-i ${keyFile(app)} -o IdentitiesOnly=yes`
      for (const call of sshCallsOn(app.machine)) expect(call).toContain(withTheKey)
      thePrivateKeyStayedOnTheMachine(app)
    },
    A_WHOLE_FLOW_MS
  )

  it(
    'when a key that worked is refused on Koloft’s own fetch, the panel shows it as not taken by itself; a key no longer on the machine is offered anew, on a check or on that fetch, and git there goes back to https; the key made in its place is shown for the account’s other repository there too; a lost public file is made again from the same key; picking the account again during a check leaves no empty key box; a fetch leaves no temp file and does not wait for what its ssh left running',
    async () => {
      const app = checkout('gitea', 'app')
      const k = launchKoloft(null, { runOnMachine })
      const lib = checkout('gitea', 'lib')
      await bobIsPickedFor(k, app, lib)

      duringTheGreeting = () => k.service.pick(app.ws, bobOn('gitea'))
      await k.service.makeSshKey(app.ws)
      duringTheGreeting = undefined
      expect(panel(k, app)).toBeUndefined()
      expect(await koloftFetches(k, app)).toMatchObject({ fetched: false })
      await expect
        .poll(() => panel(k, app), { timeout: SHOWN_WITHIN_MS })
        .toEqual(showsTheKey(app, true))

      thePlatformKnowsTheKeyAs('bob', app)
      await theKeyWorks(k, app)
      const [theKey, itsPublicHalf] = [fs.readFileSync(keyFile(app), 'utf8'), publicKeyOf(app)]
      fs.rmSync(`${keyFile(app)}.pub`)
      await theKeyWorks(k, app)
      expect(publicKeyOf(app)).toBe(itsPublicHalf)
      expect(fs.readFileSync(keyFile(app), 'utf8')).toBe(theKey)

      thePlatformForgetsAllKeys(app)
      const sshLeftRunning = anSshStaysInTheBackgroundOn(MACHINE)
      expect(await koloftFetches(k, app)).toMatchObject({ fetched: false })
      expect(sshLeftRunning()).toBe(true)
      await expect
        .poll(() => panel(k, app), { timeout: SHOWN_WITHIN_MS })
        .toEqual(showsTheKey(app, true))

      await k.service.makeSshKey(lib.ws)
      expect(publicKeyOf(lib)).toBe(itsPublicHalf)
      expect(panel(k, lib)).toEqual(showsTheKey(lib, true))

      const keyIsOfferedAnew: WorkspaceGitSsh = { kind: 'https-refused', sshOnly: false }
      const gitThereIsBackOnHttps = async (): Promise<void> => {
        expect((await inASessionThere(app, 'git config core.sshCommand')).code).toBe(1)
        const { stdout } = await inASessionThere(app, 'git remote get-url origin')
        expect(stdout.toString().trim()).toBe(`${forges.gitea.url}/acme/app.git`)
      }
      fs.rmSync(gitAccountsOn(MACHINE), { recursive: true })
      expect(await k.service.checkSshKey(app.ws)).toBeUndefined()
      expect(panel(k, app)).toEqual(keyIsOfferedAnew)
      await gitThereIsBackOnHttps()

      await k.service.makeSshKey(app.ws)
      expect(publicKeyOf(app)).not.toBe(itsPublicHalf)
      for (const at of [app, lib]) expect(panel(k, at)).toEqual(showsTheKey(at, true))
      thePlatformKnowsTheKeyAs('bob', app)
      await theKeyWorks(k, app)
      expect(await koloftFetches(k, app)).toMatchObject({ fetched: true })

      fs.rmSync(path.dirname(keyFile(app)), { recursive: true })
      expect(await koloftFetches(k, app)).toMatchObject({ fetched: false })
      await expect.poll(() => panel(k, app), { timeout: SHOWN_WITHIN_MS }).toEqual(keyIsOfferedAnew)
      await expect
        .poll(async () => (await inASessionThere(app, 'git config core.sshCommand')).code)
        .toBe(1)
      await gitThereIsBackOnHttps()
      expect(fs.readdirSync(path.join(machineHome, 'tmp'))).toEqual([])
    },
    A_WHOLE_FLOW_MS
  )

  it(
    'each machine and each platform gets its own key: making or removing one, with its account, leaves the others alone; a second repository of the same account there takes up the key already made, with nothing to click; one whose remote is an https address is offered none',
    async () => {
      const app = checkout('gitea', 'app')
      const lib = checkout('gitea', 'lib')
      const plain = checkout('gitea', 'plain', MACHINE, true)
      const web = checkout('gitlab', 'web')
      const appElsewhere = checkout('gitea', 'app', OTHER_MACHINE)
      const k = launchKoloft(null, { runOnMachine })
      await bobIsPickedFor(k, app, lib, plain, web, appElsewhere)
      expect(await koloftFetches(k, plain)).toMatchObject({ fetched: false })
      await Promise.all([app, web, appElsewhere].map((at) => aFetchMakesThePanelOfferAKey(k, at)))

      await k.service.makeSshKey(app.ws)
      thePlatformKnowsTheKeyAs('bob', app)
      const bobsKeyOnTheFirstMachine = publicKeyOf(app)
      for (const at of [web, appElsewhere]) {
        expect(panel(k, at)).toEqual(OFFERS_A_KEY)
        expect(fs.existsSync(keyFile(at))).toBe(false)
      }

      expect(await koloftFetches(k, lib)).toMatchObject({ fetched: false })
      const libsPick = (): string | undefined =>
        listGitPicks(MACHINE).find((p) => p.repo === path.join(lib.dir, '.git'))?.sshKey
      await expect.poll(libsPick, { timeout: SHOWN_WITHIN_MS }).toBe('works')
      expect(panel(k, lib)).toBeUndefined()
      expect(await koloftFetches(k, lib)).toMatchObject({ fetched: true })
      expect(publicKeyOf(app)).toBe(bobsKeyOnTheFirstMachine)

      await Promise.all([web, appElsewhere].map((at) => k.service.makeSshKey(at.ws)))
      for (const at of [web, appElsewhere]) expect(panel(k, at)).toEqual(showsTheKey(at, true))
      expect(new Set([app, web, appElsewhere].map(publicKeyOf)).size).toBe(3)
      expect(k.service.workspaceAccount(plain.ws)?.login).toBe('bob')
      expect(panel(k, plain)).toBeUndefined()

      thePlatformKnowsTheKeyAs('bob', web)
      await theKeyWorks(k, web)

      expect(await k.service.remove(bobOn('gitea'), MACHINE)).toEqual({ ok: true })
      expect(fs.readdirSync(path.dirname(keyFile(app))).sort()).toEqual(
        [keyFile(web), `${keyFile(web)}.pub`].map((f) => path.basename(f))
      )
      expect(k.service.workspaceAccount(app.ws)).toBeUndefined()
      expect((await inASessionThere(app, 'git config core.sshCommand')).code).toBe(1)
      await theKeyWorks(k, web)
      expect(panel(k, appElsewhere)).toEqual(showsTheKey(appElsewhere, true))
    },
    A_WHOLE_FLOW_MS
  )

  it(
    'over a broken link, or to a machine that wants a password first, making the key says it could not and why, and the offer stays; a check that cannot be made, for that, for a git server out of reach or unknown there, for a GIT_SSH_COMMAND of the machine that git prefers to the key, or for want of an SSH remote, says why and never blames the key, one that works included',
    async () => {
      const app = checkout('gitea', 'app')
      const k = launchKoloft(null, { runOnMachine })
      await bobIsPickedFor(k, app)
      await aFetchMakesThePanelOfferAKey(k, app)
      const couldNot = (what: string, why: string): unknown =>
        expect.stringContaining(`Koloft could not ${what} on ${MACHINE} (${why}`)

      for (const says of [LINK_IS_DOWN, WANTS_A_PASSWORD]) {
        linkSays = says
        expect(await k.service.makeSshKey(app.ws)).toEqual(couldNot('make an SSH key', says))
        expect(panel(k, app)).toEqual(OFFERS_A_KEY)
      }

      linkSays = undefined
      linkBreaksAt = { script: MACHINE_SSH_KEY, when: 'after', says: LINK_IS_DOWN }
      expect(await k.service.makeSshKey(app.ws)).toEqual(
        couldNot('check the SSH key', LINK_IS_DOWN)
      )
      expect(panel(k, app)).toEqual(showsTheKey(app, false))

      const aCheckOnlySays = async (why: string): Promise<void> => {
        expect(await k.service.checkSshKey(app.ws)).toEqual(couldNot('check the SSH key', why))
        expect(panel(k, app)).toEqual(showsTheKey(app, false))
      }
      for (const says of [LINK_IS_DOWN, WANTS_A_PASSWORD]) {
        linkSays = undefined
        linkBreaksAt = { script: SSH_GREETING, when: 'before', says }
        await aCheckOnlySays(says)
      }
      const itDidNotSayWhichRemotes = ''
      for (const at of [
        { script: REMOTE_URLS_OF_EACH, when: 'before' },
        { script: SYNC_FILES, when: 'after' }
      ] as const) {
        linkSays = undefined
        linkBreaksAt = { ...at, says: LINK_IS_DOWN }
        await aCheckOnlySays(itDidNotSayWhichRemotes)
      }
      linkSays = undefined
      linkBreaksAt = undefined

      thePlatformKnowsTheKeyAs('bob', app)
      const noConnection = path.join(sshServer('gitea'), NO_CONNECTION)
      for (const says of [GIT_SERVER_IS_DOWN, GIT_SERVER_IS_UNKNOWN]) {
        fs.writeFileSync(noConnection, `${says}\n`)
        await aCheckOnlySays(says)
      }
      fs.rmSync(noConnection)
      machineSets = "GIT_SSH_COMMAND='ssh -4' "
      await aCheckOnlySays('GIT_SSH_COMMAND is set there')
      machineSets = ''
      const originIs = (url: string): string =>
        git(machineHome, '-C', app.dir, 'remote', 'set-url', 'origin', url)
      const sshOrigin = git(machineHome, '-C', app.dir, 'remote', 'get-url', 'origin')
      originIs(`${forges.gitea.url}/acme/app.git`)
      await aCheckOnlySays('found no SSH remote')
      originIs(sshOrigin)

      await theKeyWorks(k, app)
      expect(await koloftFetches(k, app)).toMatchObject({ fetched: true })
      linkSays = WANTS_A_PASSWORD
      expect(await k.service.checkSshKey(app.ws)).toEqual(
        couldNot('check the SSH key', WANTS_A_PASSWORD)
      )
      expect(panel(k, app)).toBeUndefined()
      linkSays = undefined
      await theKeyWorks(k, app)
    },
    A_WHOLE_FLOW_MS
  )
})
