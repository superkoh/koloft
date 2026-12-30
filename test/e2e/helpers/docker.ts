import { execFile, execFileSync, spawnSync } from 'child_process'
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { promisify } from 'util'
import { shq } from '../../../src/shared/shellQuote'
import { addKeychainEntry, seedSettings, type E2EEnv } from './env'
import { portFreeOnTheMac } from './fixtureServer'
import { writeExec } from './remote'
import { MODEL_ASKING_SEVERAL_AT_ONCE, everyFileToRead } from './severalAsks'
import { recordingGh } from './writeAsks'

const FIXTURES = path.join(__dirname, '..', 'fixtures')
const IMAGE_SOURCES = ['sshd.Dockerfile', 'sshd-entrypoint.sh', 'fake-claude.js']
const OLD_GIT_IMAGE_SOURCES = ['sshd-oldgit.Dockerfile']
const NO_NODE_IMAGE_SOURCES = ['sshd-nonode.Dockerfile', 'fake-claude.js']
const DOCKER_OFF_THE_PLAYWRIGHT_PATH = [
  'docker',
  '/opt/homebrew/bin/docker',
  '/usr/local/bin/docker'
]
const SSH = '/usr/bin/ssh'
const LAB_LABEL = 'koloft-e2e-ssh-lab'
const TEST_WORKER_LABEL = `${LAB_LABEL}.test-worker`
const LAB_READY_DEADLINE_MS = 30_000
const LAB_POLL_MS = 250
const KOLOFT_MASTER_SOCKETS = ['%C', '%C-spill']

export const LAB_ALIASES = [
  'kt-jump',
  'kt-key',
  'kt-pw',
  'kt-tcsh',
  'kt-fish',
  'kt-dash',
  'kt-ksh',
  'kt-mksh',
  'kt-noisy',
  'kt-few',
  'kt-remotecmd',
  'kt-newhost',
  'kt-proxycmd',
  'kt-agent',
  'kt-oldgit',
  'kt-nonode'
] as const
export type LabAlias = (typeof LAB_ALIASES)[number]

export const LAB_PASSWORD = 'koloft-pw'

export interface SshLab {
  network: string
  bastion: string
  target: string
  oldGit: string
  noNode: string
  port: number
  config: string
  key: string
  knownHosts: string
  hopDir: string
}

let dockerBin: string | null | undefined

function docker(): string {
  if (dockerBin === undefined) {
    dockerBin =
      DOCKER_OFF_THE_PLAYWRIGHT_PATH.find(
        (bin) =>
          spawnSync(bin, ['info', '--format', '{{.ServerVersion}}'], { timeout: 10_000 }).status ===
          0
      ) ?? null
  }
  if (!dockerBin) throw new Error('docker is not available')
  return dockerBin
}

export function dockerAvailable(): boolean {
  try {
    docker()
    return true
  } catch {
    return false
  }
}

function dk(args: string[]): string {
  return execFileSync(docker(), args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

const linesOf = (out: string): string[] => out.split('\n').filter(Boolean)

function logsOf(container: string): string {
  const r = spawnSync(docker(), ['logs', container], { encoding: 'utf8' })
  return `${r.stdout}${r.stderr}`
}

function startTimeOf(pid: string): string {
  return spawnSync('/bin/ps', ['-o', 'lstart=', '-p', pid], {
    encoding: 'utf8',
    env: { TZ: 'UTC', LC_ALL: 'C' }
  }).stdout.trim()
}

function labelsOfALabThisTestWorkerBuilds(): string[] {
  if (process.env.TEST_WORKER_INDEX === undefined) return []
  const pid = String(process.pid)
  const started = startTimeOf(pid)
  return started ? ['--label', `${TEST_WORKER_LABEL}=${pid}@${started}`] : []
}

function testWorkerIsGone(worker: string): boolean {
  const [pid, started] = worker.split('@')
  try {
    process.kill(Number(pid), 0)
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ESRCH'
  }
  const startedNow = startTimeOf(pid)
  return startedNow !== '' && startedNow !== started
}

function removeLabsOfGoneTestWorkers(): void {
  const listed = ['--filter', `label=${TEST_WORKER_LABEL}`]
  const worker = ['--format', `{{.Label "${TEST_WORKER_LABEL}"}}`]
  const workers = new Set([
    ...linesOf(dk(['ps', '-a', ...listed, ...worker])),
    ...linesOf(dk(['network', 'ls', ...listed, ...worker]))
  ])
  for (const gone of [...workers].filter(testWorkerIsGone)) {
    const itsOwn = ['-q', '--filter', `label=${TEST_WORKER_LABEL}=${gone}`]
    const containers = linesOf(dk(['ps', '-a', ...itsOwn]))
    if (containers.length) spawnSync(docker(), ['rm', '-f', ...containers], { stdio: 'ignore' })
    const networks = linesOf(dk(['network', 'ls', ...itsOwn]))
    if (networks.length) spawnSync(docker(), ['network', 'rm', ...networks], { stdio: 'ignore' })
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function ensureImage(name: string, sources: string[]): string {
  const h = crypto.createHash('sha256')
  for (const source of sources) {
    h.update(source)
    h.update('\0')
    h.update(fs.readFileSync(path.join(FIXTURES, source)))
    h.update('\0')
  }
  const image = `${name}:${h.digest('hex').slice(0, 12)}`
  if (spawnSync(docker(), ['image', 'inspect', image], { stdio: 'ignore' }).status === 0) {
    return image
  }
  dk(['build', '-q', '-t', image, '-f', path.join(FIXTURES, sources[0]), FIXTURES])
  return image
}

// PLATFORM§73
function labExec(container: string, command: string[], execFlags: string[] = []): string[] {
  return ['exec', ...execFlags, container, 'sh', '-c', 'umask 022 && exec "$@"', 'sh', ...command]
}

async function hostKeyOf(container: string): Promise<string> {
  const deadline = Date.now() + LAB_READY_DEADLINE_MS
  for (;;) {
    const r = spawnSync(
      docker(),
      labExec(container, ['cat', '/etc/ssh/ssh_host_ed25519_key.pub']),
      {
        encoding: 'utf8'
      }
    )
    const [type, key] = (r.stdout ?? '').trim().split(/\s+/)
    if (r.status === 0 && key) return `${type} ${key}`
    if (Date.now() > deadline) throw new Error(`no host key in ${container}: ${r.stderr}`)
    await sleep(LAB_POLL_MS)
  }
}

function labConfig(lab: SshLab, emptyKnownHosts: string, agentOnlyPub: string): string {
  const q = (s: string): string => JSON.stringify(s)
  return [
    'Host kt-oldgit',
    `  HostName ${lab.oldGit}`,
    '  User kuser',
    'Host kt-nonode',
    `  HostName ${lab.noNode}`,
    '  User kuser',
    'Host kt-jump',
    '  HostName 127.0.0.1',
    `  Port ${lab.port}`,
    '  User kuser',
    'Host kt-key kt-remotecmd kt-newhost kt-proxycmd kt-agent',
    '  User kuser',
    'Host kt-pw',
    '  User puser',
    '  PubkeyAuthentication no',
    'Host kt-tcsh',
    '  User tuser',
    'Host kt-fish',
    '  User fuser',
    'Host kt-dash',
    '  User duser',
    'Host kt-ksh',
    '  User kshuser',
    'Host kt-mksh',
    '  User mkuser',
    'Host kt-noisy',
    '  User nuser',
    'Host kt-few',
    '  User muser',
    'Host kt-remotecmd',
    '  RemoteCommand echo from-config',
    '  RequestTTY force',
    'Host kt-newhost',
    `  UserKnownHostsFile ${q(emptyKnownHosts)}`,
    'Host kt-proxycmd',
    '  ProxyCommand kt-hop %h %p',
    'Host kt-agent',
    `  IdentityFile ${q(agentOnlyPub)}`,
    '  IdentityAgent SSH_AUTH_SOCK',
    'Host kt-* !kt-jump',
    `  HostName ${lab.target}`,
    'Host kt-* !kt-jump !kt-proxycmd',
    '  ProxyJump kt-jump',
    'Host kt-* !kt-agent',
    `  IdentityFile ${q(lab.key)}`,
    '  IdentityAgent none',
    'Host kt-*',
    '  IdentitiesOnly yes',
    `  UserKnownHostsFile ${q(lab.knownHosts)}`,
    '  GlobalKnownHostsFile /dev/null',
    ''
  ].join('\n')
}

function sshFailure(lab: SshLab, alias: LabAlias): string | undefined {
  const r = spawnSync(
    SSH,
    ['-F', lab.config, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=3', alias, 'true'],
    { encoding: 'utf8', stdio: ['ignore', 'ignore', 'pipe'], timeout: 10_000 }
  )
  if (r.status === 0) return undefined
  return `ssh ${alias} (${r.error?.message ?? `exit ${r.status}`}): ${r.stderr}`
}

function firstSshFailure(lab: SshLab, aliases: LabAlias[]): string | undefined {
  for (const alias of aliases) {
    const failure = sshFailure(lab, alias)
    if (failure) return failure
  }
  return undefined
}

export async function startSshLab(
  env: E2EEnv,
  opts: { oldGit?: boolean; noNode?: boolean; targetCanMakeASandbox?: boolean } = {}
): Promise<SshLab> {
  const dir = path.join(env.home, 'ssh-lab')
  fs.mkdirSync(dir, { recursive: true })
  removeLabsOfGoneTestWorkers()
  const labels = ['--label', LAB_LABEL, ...labelsOfALabThisTestWorkerBuilds()]
  const image = ensureImage('koloft-e2e-sshd', IMAGE_SOURCES)
  const id = `${process.pid}-${crypto.randomBytes(3).toString('hex')}`
  const lab: SshLab = {
    network: `koloft-lab-${id}`,
    bastion: `kl-bastion-${id}`,
    target: `kl-target-${id}`,
    oldGit: `kl-oldgit-${id}`,
    noNode: `kl-nonode-${id}`,
    port: 0,
    config: path.join(dir, 'config'),
    key: path.join(dir, 'id_lab'),
    knownHosts: path.join(dir, 'known_hosts'),
    hopDir: path.join(dir, 'hop')
  }
  execFileSync('/usr/bin/ssh-keygen', [
    '-q',
    '-t',
    'ed25519',
    '-N',
    '',
    '-C',
    LAB_LABEL,
    '-f',
    lab.key
  ])
  const agentOnlyPub = path.join(dir, 'agent-only', 'id_lab.pub')
  fs.mkdirSync(path.dirname(agentOnlyPub), { recursive: true })
  fs.copyFileSync(`${lab.key}.pub`, agentOnlyPub)
  fs.chmodSync(agentOnlyPub, 0o600)
  const pub = fs.readFileSync(`${lab.key}.pub`, 'utf8').trim()
  try {
    dk(['network', 'create', ...labels, lab.network])
    const run = (name: string, extra: string[], from = image): string =>
      dk([
        'run',
        '-d',
        ...labels,
        '--name',
        name,
        '--hostname',
        name,
        '--network',
        lab.network,
        '-e',
        `LAB_PUBKEY=${pub}`,
        ...extra,
        from
      ])
    run(lab.target, opts.targetCanMakeASandbox ? ['--privileged'] : [])
    if (opts.oldGit)
      run(lab.oldGit, [], ensureImage('koloft-e2e-sshd-oldgit', OLD_GIT_IMAGE_SOURCES))
    if (opts.noNode)
      run(lab.noNode, [], ensureImage('koloft-e2e-sshd-nonode', NO_NODE_IMAGE_SOURCES))
    // PLATFORM§94
    lab.port = await portFreeOnTheMac()
    run(lab.bastion, ['-p', `127.0.0.1:${lab.port}:22`])
    const [bastionKey, targetKey] = await Promise.all([
      hostKeyOf(lab.bastion),
      hostKeyOf(lab.target)
    ])
    const oldGitKey = opts.oldGit ? `${lab.oldGit} ${await hostKeyOf(lab.oldGit)}\n` : ''
    const noNodeKey = opts.noNode ? `${lab.noNode} ${await hostKeyOf(lab.noNode)}\n` : ''
    fs.writeFileSync(
      lab.knownHosts,
      `[127.0.0.1]:${lab.port} ${bastionKey}\n${lab.target} ${targetKey}\n${oldGitKey}${noNodeKey}`
    )
    const emptyKnownHosts = path.join(dir, 'known_hosts_first_contact')
    fs.writeFileSync(emptyKnownHosts, '')
    fs.writeFileSync(lab.config, labConfig(lab, emptyKnownHosts, agentOnlyPub))
    fs.mkdirSync(lab.hopDir, { recursive: true })
    writeExec(
      path.join(lab.hopDir, 'kt-hop'),
      `#!/bin/sh\nexec ${SSH} -F ${JSON.stringify(lab.config)} -W "$1:$2" kt-jump\n`
    )
    const machines: [LabAlias, string][] = [['kt-key', lab.target]]
    if (opts.oldGit) machines.push(['kt-oldgit', lab.oldGit])
    if (opts.noNode) machines.push(['kt-nonode', lab.noNode])
    const aliases = machines.map(([alias]) => alias)
    const deadline = Date.now() + LAB_READY_DEADLINE_MS
    let failure: string | undefined
    while ((failure = firstSshFailure(lab, aliases))) {
      if (Date.now() > deadline) {
        const logs = [lab.bastion, ...machines.map(([, container]) => container)].map(
          (container) => `${container} logged:\n${logsOf(container)}`
        )
        throw new Error(`ssh lab never came up: ${[failure, ...logs].join('\n')}`)
      }
      await sleep(LAB_POLL_MS)
    }
    return lab
  } catch (err) {
    stopSshLab(lab)
    throw err
  }
}

// PLATFORM§2
export function installLabSsh(env: E2EEnv, lab: SshLab): void {
  for (const dir of [env.fakeBin, env.shimDir]) {
    fs.mkdirSync(dir, { recursive: true })
    writeExec(
      path.join(dir, 'ssh'),
      `#!/bin/sh\nexec ${SSH} -F ${JSON.stringify(lab.config)} "$@"\n`
    )
  }
}

export function closeLabMasters(lab: SshLab, controlDir: string): void {
  for (const alias of LAB_ALIASES) {
    for (const socket of KOLOFT_MASTER_SOCKETS) {
      spawnSync(
        SSH,
        ['-F', lab.config, '-o', `ControlPath=${controlDir}/${socket}`, '-O', 'exit', alias],
        { stdio: 'ignore', timeout: 5_000 }
      )
    }
  }
}

export function stopSshLab(lab: SshLab, controlDir?: string): void {
  if (controlDir) closeLabMasters(lab, controlDir)
  spawnSync(docker(), ['rm', '-f', lab.bastion, lab.target, lab.oldGit, lab.noNode], {
    stdio: 'ignore'
  })
  spawnSync(docker(), ['network', 'rm', lab.network], { stdio: 'ignore' })
}

export function stopMachine(lab: SshLab): void {
  dk(['stop', '-t', '1', lab.target])
}

export function freezeMachine(lab: SshLab): void {
  dk(['pause', lab.target])
}

export function thawMachine(lab: SshLab): void {
  dk(['unpause', lab.target])
}

function asUserIn(container: string, user: string, script: string): string[] {
  return labExec(container, ['sh', '-c', script], ['-u', user, '-w', `/home/${user}`])
}

export function runOnTarget(
  lab: SshLab,
  user: string,
  script: string,
  container = lab.target
): string {
  return dk(asUserIn(container, user, script))
}

export async function runOnTargetWhileServing(
  lab: SshLab,
  user: string,
  script: string,
  container = lab.target
): Promise<string> {
  const { stdout } = await promisify(execFile)(docker(), asUserIn(container, user, script))
  return stdout
}

export function runOnBastion(lab: SshLab, user: string, script: string): string {
  return dk(asUserIn(lab.bastion, user, script))
}

export function runOnTargetAsRoot(lab: SshLab, script: string, container = lab.target): string {
  return dk(labExec(container, ['sh', '-c', script]))
}

const LEAVE_THE_PACKAGE_LISTS_EMPTY = 'rm -rf /var/lib/apt/lists/*'

export function letKuserInstallWithNoPassword(lab: SshLab, container = lab.target): void {
  runOnTargetAsRoot(
    lab,
    [
      'set -e',
      'apt-get update -qq',
      'DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends sudo',
      "printf 'kuser ALL=(ALL) NOPASSWD:ALL\\n' > /etc/sudoers.d/kuser",
      LEAVE_THE_PACKAGE_LISTS_EMPTY
    ].join('\n'),
    container
  )
}

export function takePackagesAway(lab: SshLab, packages: string[], container = lab.target): void {
  runOnTargetAsRoot(
    lab,
    `DEBIAN_FRONTEND=noninteractive apt-get purge -y -qq --autoremove ${packages.join(' ')} && ${LEAVE_THE_PACKAGE_LISTS_EMPTY}`,
    container
  )
}

export function leaveTheNoNodeMachineBare(lab: SshLab): void {
  takePackagesAway(lab, ['tmux', 'rsync', 'git', 'curl', 'ca-certificates'], lab.noNode)
  const psWhosePackageTheSshServerNeeds = '/usr/bin/ps'
  runOnTargetAsRoot(lab, `rm ${psWhosePackageTheSshServerNeeds}`, lab.noNode)
}

export function fakeClaudeOnTheNoNodeMachineNeedsNoNodeAsTheRealOne(lab: SshLab): void {
  const own = '/usr/local/lib/fake-claude'
  const node = path.join(path.dirname(lab.config), 'node-of-the-fake-claude')
  dk(['cp', `${lab.target}:/usr/local/bin/node`, node])
  runOnTargetAsRoot(
    lab,
    `mkdir ${own} && mv /usr/local/bin/claude ${own}/fake-claude.js`,
    lab.noNode
  )
  dk(['cp', node, `${lab.noNode}:${own}/node`])
  fs.rmSync(node)
  runOnTargetAsRoot(
    lab,
    `printf '#!/bin/sh\\nexec ${own}/node ${own}/fake-claude.js "$@"\\n' > /usr/local/bin/claude && chmod 755 /usr/local/bin/claude ${own}/node`,
    lab.noNode
  )
}

export const OLD_SESSIONS_ON_TARGET = 120
const OLD_SESSION_IDS_SORT_FIRST = '00000000-0000-4000-8000-'
const RANDOM_BYTES_IN_EACH_OLD_SESSION = 3_000_000
const COPIES_FROM_TARGET_KB_PER_S = 2500

// PLATFORM§34
export function giveTargetOldSessionsThatTakeManyCopies(
  lab: SshLab,
  transcriptOf: (sessionId: string) => string
): void {
  runOnTargetAsRoot(
    lab,
    `mv /usr/bin/rsync /usr/bin/rsync.real && printf '#!/bin/sh\\nserver="$1"; shift\\nexec /usr/bin/rsync.real "$server" --bwlimit=${COPIES_FROM_TARGET_KB_PER_S} "$@"\\n' > /usr/bin/rsync && chmod 755 /usr/bin/rsync`
  )
  const transcripts = Array.from({ length: OLD_SESSIONS_ON_TARGET }, (_, i) =>
    transcriptOf(`${OLD_SESSION_IDS_SORT_FIRST}${String(i).padStart(12, '0')}`)
  )
  runOnTarget(
    lab,
    'kuser',
    [
      'set -e',
      `{ printf '{"type":"old","text":"'; head -c ${RANDOM_BYTES_IN_EACH_OLD_SESSION} /dev/urandom | base64 -w 0; printf '"}\\n'; } > /tmp/old-session`,
      ...transcripts.flatMap((file) => [
        `mkdir -p ${path.posix.dirname(file)}`,
        `cp /tmp/old-session ${file}`
      ])
    ].join('\n')
  )
}

export function oldSessionsCopiedFromTarget(env: E2EEnv): number {
  return fs
    .readdirSync(path.join(env.userData, 'remote'), { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.jsonl') && f.includes(OLD_SESSION_IDS_SORT_FIRST)).length
}

export function installCurlThatNeverAnswersOnTarget(lab: SshLab): void {
  runOnTargetAsRoot(
    lab,
    `printf '#!/bin/sh\\nexec sleep 600\\n' > /usr/local/bin/curl && chmod 755 /usr/local/bin/curl`
  )
}

export function installOnTarget(lab: SshLab, file: string, at: string): void {
  dk(['cp', file, `${lab.target}:${at}`])
  dk(labExec(lab.target, ['chmod', '755', at]))
}

const GH_THE_LAB_MACHINE_HAS = '/usr/local/bin/gh'

export function installRecordingGhOnTarget(env: E2EEnv, lab: SshLab): void {
  const script = path.join(env.home, 'gh-for-the-machine')
  writeExec(script, recordingGh('/tmp').script)
  installOnTarget(lab, script, GH_THE_LAB_MACHINE_HAS)
}

export function installFakeCodexOnTarget(lab: SshLab): void {
  const dir = '/usr/local/lib/fake-codex'
  dk(labExec(lab.target, ['mkdir', '-p', `${dir}/node_modules`]))
  dk(['cp', path.join(FIXTURES, 'fake-codex.js'), `${lab.target}:${dir}/fake-codex.js`])
  dk([
    'cp',
    path.dirname(require.resolve('ws/package.json')),
    `${lab.target}:${dir}/node_modules/ws`
  ])
  dk(
    labExec(lab.target, [
      'sh',
      '-c',
      `printf '#!/bin/sh\\nexec node ${dir}/fake-codex.js "$@"\\n' > /usr/local/bin/codex && chmod 755 /usr/local/bin/codex`
    ])
  )
}

export function installCurlOnTarget(lab: SshLab): void {
  dk(
    labExec(lab.target, [
      'sh',
      '-c',
      'apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends curl'
    ])
  )
}

// CC§44 CC§45
export function onlyThisClaudeDownloadsOnTarget(env: E2EEnv, lab: SshLab, version: string): void {
  const fake = fs.readFileSync(path.join(FIXTURES, 'fake-claude.js'), 'utf8')
  const program = fake
    .replace(
      /^#!.*$/m,
      "#!/usr/local/bin/node\nif (process.argv[2] === 'doctor') {\n  console.log('Auto-updates: enabled')\n  process.exit(0)\n}"
    )
    .replace(/(?<=VERSION_ABOVE_ANY_MINIMUM = ')[^']+/, version)
  const arm = /^(aarch64|arm64)$/.test(runOnTarget(lab, 'kuser', 'uname -m').trim())
  const platform = arm ? 'linux-arm64' : 'linux-x64'
  const manifest = {
    version,
    platforms: {
      [platform]: {
        binary: 'claude',
        checksum: crypto.createHash('sha256').update(program).digest('hex'),
        size: Buffer.byteLength(program)
      }
    }
  }
  const releases = '/home/kuser/claude-code-releases'
  runOnTarget(lab, 'kuser', `mkdir -p ${releases}/${version}/${platform} .local/bin`)
  const put = (text: string, at: string): void => {
    const file = path.join(env.home, 'for-the-machine')
    fs.writeFileSync(file, text)
    installOnTarget(lab, file, at)
  }
  put(JSON.stringify(manifest, null, 2), `${releases}/${version}/manifest.json`)
  put(program, `${releases}/${version}/${platform}/claude`)
  put(
    `#!/bin/sh
out= url=
while [ $# -gt 0 ]; do
  case "$1" in -o) out="$2"; shift ;; https://*) url="$1" ;; esac
  shift
done
exec cp "${releases}/\${url#https://downloads.claude.ai/claude-code-releases/}" "$out"
`,
    '/home/kuser/.local/bin/curl'
  )
}

// AGY§43
export function onlyThisAgyDownloadsOnTarget(env: E2EEnv, lab: SshLab, version: string): void {
  const program = fs
    .readFileSync(path.join(FIXTURES, 'fake-agy.js'), 'utf8')
    .replace(/^#!.*$/m, '#!/usr/local/bin/node')
    .replace(/(?<=\.trim\(\) : ')[^']+/, version)
  const arm = /^(aarch64|arm64)$/.test(runOnTarget(lab, 'kuser', 'uname -m').trim())
  const name = `agy_cli_linux_${arm ? 'arm64' : 'x64'}.tar.gz`
  const made = path.join(env.home, 'for-the-machine')
  fs.mkdirSync(made)
  writeExec(path.join(made, 'antigravity'), program)
  const archive = path.join(made, name)
  execFileSync('tar', ['-czf', archive, '-C', made, 'antigravity'], {
    env: { ...process.env, COPYFILE_DISABLE: '1' }
  })
  const digest = `sha256:${crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex')}`
  const release = path.join(made, 'release.json')
  fs.writeFileSync(
    release,
    JSON.stringify({ tag_name: version, assets: [{ name, label: '', digest }] }, null, 2)
  )
  const releases = '/home/kuser/agy-releases'
  runOnTarget(lab, 'kuser', `mkdir -p ${releases}/${version} .local/bin`)
  installOnTarget(lab, archive, `${releases}/${version}/${name}`)
  installOnTarget(lab, release, `${releases}/${version}/release.json`)
  const curl = path.join(made, 'curl')
  writeExec(
    curl,
    `#!/bin/sh
out= url=
while [ $# -gt 0 ]; do
  case "$1" in -o) out="$2"; shift ;; https://*) url="$1" ;; esac
  shift
done
case "$url" in
  https://api.github.com/*/releases/tags/*) file="\${url##*/tags/}/release.json" ;;
  *) file="\${url##*/releases/download/}" ;;
esac
exec cp "${releases}/$file" "$out"
`
  )
  installOnTarget(lab, curl, '/home/kuser/.local/bin/curl')
}

export const FAKE_RESPONSES_PORT = 8090

export function startFakeResponsesOnTarget(
  lab: SshLab,
  command: string,
  log: string,
  thenCommands: string[] = []
): void {
  const at = '/usr/local/lib/fake-responses.js'
  dk(['cp', path.join(FIXTURES, 'fake-responses.js'), `${lab.target}:${at}`])
  dk(
    labExec(
      lab.target,
      ['node', at, String(FAKE_RESPONSES_PORT), command, log, ...thenCommands],
      ['-d', '-u', 'kuser']
    )
  )
}

export const FAKE_MESSAGES_PORT = 8092

export function startFakeMessagesOnTarget(lab: SshLab, log: string, commands: string[]): void {
  const at = '/usr/local/lib/fake-messages-running-commands.js'
  dk(['cp', path.join(FIXTURES, 'fake-messages-running-commands.js'), `${lab.target}:${at}`])
  dk(
    labExec(
      lab.target,
      ['node', at, String(FAKE_MESSAGES_PORT), log, ...commands],
      ['-d', '-u', 'kuser']
    )
  )
}

export const OUTSIDE_THE_PROJECT_ON_TARGET = '/home/kuser/outside'

export function startModelAskingSeveralAtOnceOnTarget(lab: SshLab, port: number): void {
  const at = '/usr/local/lib/fake-model-asking-several-at-once.js'
  const files = everyFileToRead().map(([file, text]) => `printf '%s' '${text}' > ${file}`)
  runOnTarget(
    lab,
    'kuser',
    [
      `mkdir ${OUTSIDE_THE_PROJECT_ON_TARGET}`,
      `cd ${OUTSIDE_THE_PROJECT_ON_TARGET}`,
      ...files
    ].join(' && ')
  )
  dk(['cp', MODEL_ASKING_SEVERAL_AT_ONCE, `${lab.target}:${at}`])
  dk(
    labExec(
      lab.target,
      ['node', at, String(port), OUTSIDE_THE_PROJECT_ON_TARGET],
      ['-d', '-u', 'kuser']
    )
  )
}

export function codexConversationOnTarget(
  lab: SshLab,
  { prompt, approver = '' }: { prompt: string; approver?: string }
): string {
  const at = '/usr/local/lib/codex-conversation.js'
  dk(['cp', path.join(FIXTURES, 'codex-conversation.js'), `${lab.target}:${at}`])
  return runOnTarget(
    lab,
    'kuser',
    `cd proj && PATH="$HOME/.koloft/codex-cli/bin:$PATH" CODEX_HOME="$HOME/.koloft/codex-home" node ${at} codex "$HOME/proj" '${prompt}' '${approver}'`
  )
}

export const FAKE_GEMINI_PORT = 8091

export function startFakeGeminiOnTarget(
  lab: SshLab,
  says: { title: string; reply: string },
  log: string,
  turnTakesMs: number
): void {
  const at = '/usr/local/lib/fake-gemini.js'
  dk(['cp', path.join(FIXTURES, 'fake-gemini.js'), `${lab.target}:${at}`])
  dk(
    labExec(
      lab.target,
      ['node', at, String(FAKE_GEMINI_PORT), says.title, says.reply, log, String(turnTakesMs)],
      ['-d', '-u', 'kuser']
    )
  )
}

export function everyLoginOnTargetGets(lab: SshLab, name: string, value: string): void {
  dk(
    labExec(lab.target, [
      'sh',
      '-c',
      `printf '%s=%s\\n' "$1" "$2" >> /etc/environment`,
      'sh',
      name,
      value
    ])
  )
}

// AGY§5 AGY§8
export function agyTrustsTheProjectAndFindsKoloftsNode(
  lab: SshLab,
  user: string,
  ownersOtherSettings: Record<string, unknown> = {}
): void {
  const settings = { trustedWorkspaces: [`/home/${user}/proj`], ...ownersOtherSettings }
  runOnTarget(
    lab,
    user,
    [
      'mkdir -p .gemini/antigravity-cli .koloft/node/bin',
      `printf '%s' ${shq(JSON.stringify(settings))} > .gemini/antigravity-cli/settings.json`,
      'ln -s "$(command -v node)" .koloft/node/bin/node'
    ].join(' && ')
  )
}

export function servePageOnTarget(
  lab: SshLab,
  port: number,
  html: string,
  host = '127.0.0.1'
): void {
  const server = `require('http').createServer((q, s) => s.end(${JSON.stringify(html)})).listen(${port}, '${host}')`
  dk(labExec(lab.target, ['node', '-e', server], ['-d', '-u', 'kuser']))
}

export function loginsAccepted(lab: SshLab, user: string): number {
  return linesOf(logsOf(lab.target)).filter((l) => l.includes(`Accepted publickey for ${user} `))
    .length
}

export function remoteKeyFor(alias: LabAlias, user: string): string {
  return `ssh://${alias}/home/${user}/proj`
}

export function keychainSecret(service: string, account: string): string {
  return execFileSync('security', ['find-generic-password', '-s', service, '-a', account, '-w'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore']
  }).replace(/\n$/, '')
}

function claudeTokenFromKeychain(): string {
  const account = process.env.KOLOFT_SMOKE_ACCOUNT
  if (!account) return ''
  try {
    return keychainSecret(
      process.env.KOLOFT_SMOKE_KEYCHAIN_SERVICE ?? 'test-koloft-claude-oauth',
      account
    )
  } catch {
    return ''
  }
}

export const LINUX_CLAUDE = process.env.KOLOFT_SMOKE_CLAUDE_LINUX ?? ''
const CLAUDE_TOKEN = process.env.KOLOFT_SMOKE_OAUTH_TOKEN || claudeTokenFromKeychain()
export const HAVE_LINUX_CLAUDE_BINARY = fs.existsSync(LINUX_CLAUDE)
export const NEEDS_LINUX_CLAUDE_BINARY =
  'set KOLOFT_SMOKE_CLAUDE_LINUX (a Linux claude binary for the lab machine’s CPU)'
export const HAVE_LINUX_CLAUDE = HAVE_LINUX_CLAUDE_BINARY && !!CLAUDE_TOKEN
export const NEEDS_LINUX_CLAUDE =
  'set KOLOFT_SMOKE_CLAUDE_LINUX (a Linux claude binary for the lab machine’s CPU) and KOLOFT_SMOKE_OAUTH_TOKEN or KOLOFT_SMOKE_ACCOUNT'

export function installClaudeOnTheMachine(
  lab: SshLab,
  binary: string,
  alsoTrusted: string[] = [],
  alsoInClaudeJson: Record<string, unknown> = {}
): void {
  installOnTarget(lab, binary, '/usr/local/bin/claude')
  // CC§9 CC§10
  runOnTarget(
    lab,
    'kuser',
    `printf '%s' ${JSON.stringify(
      JSON.stringify({
        ...alsoInClaudeJson,
        hasCompletedOnboarding: true,
        projects: Object.fromEntries(
          ['/home/kuser/proj', ...alsoTrusted].map((dir) => [dir, { hasTrustDialogAccepted: true }])
        )
      })
    )} > .claude.json`
  )
}

export function useRealClaudeOnTheMachine(
  env: E2EEnv,
  lab: SshLab,
  alsoTrusted: string[] = []
): void {
  installClaudeOnTheMachine(lab, LINUX_CLAUDE, alsoTrusted)
  seedSettings(env, {
    skipPermissions: true,
    accounts: [
      { name: 'alpha', kind: 'oauth', enabled: true, fable: 'unknown', status: 'ok', addedAt: 1 }
    ]
  })
  const keychain = fs.existsSync(env.keychainFile)
    ? (JSON.parse(fs.readFileSync(env.keychainFile, 'utf8')) as Record<string, unknown>)
    : {}
  keychain['koloft-dev-claude-oauth'] = { alpha: CLAUDE_TOKEN }
  fs.writeFileSync(env.keychainFile, JSON.stringify(keychain))
}

const PLAYWRIGHT_MCP = '@playwright/mcp@0.0.88'
export const PLAYWRIGHT_MCP_THE_OWNER_ADDED = {
  playwright: { command: 'playwright-mcp', args: [] as string[] }
}
export const FAKE_MODEL_SAYS_ONCE_ITS_TOOL_ANSWERED = 'the page is open'

// CC§7 CC§22
export function useRealClaudeWithPlaywrightMcpAndAFakeModelOnTheMachine(
  env: E2EEnv,
  lab: SshLab
): void {
  installClaudeOnTheMachine(lab, LINUX_CLAUDE, [], { mcpServers: PLAYWRIGHT_MCP_THE_OWNER_ADDED })
  runOnTargetAsRoot(lab, `npm install -g --no-audit --no-fund ${PLAYWRIGHT_MCP}`)
  const asksBeforeAToolNoRuleAllows = {
    permissions: { defaultMode: 'default' },
    env: { ENABLE_TOOL_SEARCH: 'false' }
  }
  runOnTarget(
    lab,
    'kuser',
    `mkdir -p .claude && printf '%s' ${shq(JSON.stringify(asksBeforeAToolNoRuleAllows))} > .claude/settings.json`
  )
  const at = '/usr/local/lib/fake-messages.js'
  dk(['cp', path.join(FIXTURES, 'fake-messages.js'), `${lab.target}:${at}`])
  dk(
    labExec(
      lab.target,
      [
        'node',
        at,
        String(FAKE_MESSAGES_PORT),
        'mcp__playwright__browser_navigate',
        FAKE_MODEL_SAYS_ONCE_ITS_TOOL_ANSWERED
      ],
      ['-d', '-u', 'kuser']
    )
  )
  addKeychainEntry(env, 'koloft-dev-custom-endpoint', 'fake-model', 'a-made-up-token')
  seedSettings(env, {
    accounts: [
      {
        name: 'fake-model',
        kind: 'custom',
        enabled: true,
        fable: 'unknown',
        status: 'ok',
        addedAt: 1,
        baseUrl: `http://127.0.0.1:${FAKE_MESSAGES_PORT}`
      }
    ]
  })
}

export function transcriptOnTarget(lab: SshLab, sessionId: string): string {
  try {
    return runOnTarget(lab, 'kuser', `cat .claude/projects/*/${sessionId}.jsonl`)
  } catch {
    return ''
  }
}
