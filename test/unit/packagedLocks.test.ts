import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { execFileSync, spawnSync } from 'child_process'
import fs from 'fs'
import https from 'https'
import os from 'os'
import path from 'path'
import tls from 'tls'

vi.mock('electron', () => ({ app: {}, dialog: {} }))

import {
  restoreNodeVariables,
  terminalHostDigestsIn,
  terminalHostFilesNotAsBuilt
} from '../../src/main/packagedLocks'
// @ts-expect-error
import * as untypedDigests from '../../scripts/terminal-host-digests.cjs'

const { sealTerminalHostDigests, assertTerminalHostDigestsSealed } = untypedDigests as Record<
  'sealTerminalHostDigests' | 'assertTerminalHostDigestsSealed',
  (app: string) => void
>

const NODE_VARIABLES = ['NODE_OPTIONS', 'NODE_EXTRA_CA_CERTS'] as const
const NODE_HAS_DEFAULT_CA_SETTER = typeof tls.setDefaultCACertificates === 'function'

let dir: string

function openssl(args: string[]): void {
  execFileSync('openssl', args, { cwd: dir, stdio: 'ignore' })
}

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-packaged-locks-'))
  openssl([
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '2',
    '-subj',
    '/CN=Test Root',
    '-keyout',
    'ca.key',
    '-out',
    'ca.pem'
  ])
  openssl([
    'req',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-subj',
    '/CN=localhost',
    '-keyout',
    'leaf.key',
    '-out',
    'leaf.csr'
  ])
  fs.writeFileSync(path.join(dir, 'san.ext'), 'subjectAltName=IP:127.0.0.1\n')
  openssl([
    'x509',
    '-req',
    '-in',
    'leaf.csr',
    '-CA',
    'ca.pem',
    '-CAkey',
    'ca.key',
    '-CAcreateserial',
    '-days',
    '2',
    '-extfile',
    'san.ext',
    '-out',
    'leaf.pem'
  ])
})

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

function get(port: number): Promise<string> {
  return new Promise((resolve) => {
    https
      .get({ host: '127.0.0.1', port, path: '/' }, (res) => resolve(String(res.statusCode)))
      .on('error', (err: NodeJS.ErrnoException) => resolve(err.code ?? err.message))
  })
}

const TERMINAL_HOST_FILES = [
  'terminal-host/terminalHost.js',
  'terminal-host/node_modules/node-pty/lib/index.js',
  'terminal-host/node_modules/node-pty/build/Release/pty.node'
]

function anAppTheBuildSealed(name: string): {
  app: string
  resources: string
  notAsBuilt: () => string[]
} {
  const app = path.join(dir, name)
  const resources = path.join(app, 'Contents', 'Resources')
  for (const file of TERMINAL_HOST_FILES) {
    fs.mkdirSync(path.dirname(path.join(resources, file)), { recursive: true })
    fs.writeFileSync(path.join(resources, file), file)
  }
  const plist = path.join(app, 'Contents', 'Info.plist')
  fs.writeFileSync(
    plist,
    '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict/></plist>\n'
  )
  sealTerminalHostDigests(app)
  return {
    app,
    resources,
    notAsBuilt: () =>
      terminalHostFilesNotAsBuilt(resources, terminalHostDigestsIn(fs.readFileSync(plist, 'utf8')))
  }
}

describe('before anything else, the packaged app', () => {
  it('reads the digest of each file the build wrote into Info.plist, and finds a file that no longer matches it', () => {
    fs.mkdirSync(path.join(dir, 'resources', 'terminal-host'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'resources', 'terminal-host', 'same.node'), 'same')
    fs.writeFileSync(path.join(dir, 'resources', 'terminal-host', 'changed.node'), 'changed')
    const plist = `<plist version="1.0"><dict>
    <key>KoloftTerminalHostDigests</key>
    <dict>
      <key>terminal-host/same.node</key>
      <string>0967115f2813a3541eaef77de9d9d5773f1c0c04314b0bbfe4ff3b3b1c55b5d5</string>
      <key>terminal-host/changed.node</key>
      <string>0967115f2813a3541eaef77de9d9d5773f1c0c04314b0bbfe4ff3b3b1c55b5d5</string>
      <key>terminal-host/missing.node</key>
      <string>0967115f2813a3541eaef77de9d9d5773f1c0c04314b0bbfe4ff3b3b1c55b5d5</string>
    </dict>
  </dict></plist>`
    expect(
      terminalHostFilesNotAsBuilt(path.join(dir, 'resources'), terminalHostDigestsIn(plist))
    ).toEqual(['terminal-host/changed.node', 'terminal-host/missing.node'])
    expect(
      terminalHostFilesNotAsBuilt(path.join(dir, 'resources'), terminalHostDigestsIn('<plist/>'))
    ).toHaveLength(1)
  })

  it.skipIf(process.platform !== 'darwin')(
    "names a changed file of the terminal host, be it the host's own script, a script of node-pty or its native file, once the build has sealed them all",
    () => {
      const { resources, notAsBuilt } = anAppTheBuildSealed('Changed.app')
      expect(notAsBuilt()).toEqual([])
      for (const file of TERMINAL_HOST_FILES) {
        fs.appendFileSync(path.join(resources, file), 'changed')
        expect(notAsBuilt()).toEqual([file])
        fs.writeFileSync(path.join(resources, file), file)
      }
    }
  )

  it.skipIf(process.platform !== 'darwin')(
    'names a file or a link added to the terminal host folder after the build, one Node would load in place of node-pty too, and lets a file added anywhere else be',
    () => {
      const { resources, notAsBuilt } = anAppTheBuildSealed('Added.app')
      fs.writeFileSync(path.join(resources, 'added.js'), '')
      expect(notAsBuilt()).toEqual([])
      for (const file of [
        'terminal-host/node_modules/node-pty.js',
        'terminal-host/node_modules/node-pty/lib/added.js'
      ]) {
        fs.writeFileSync(path.join(resources, file), '')
        expect(notAsBuilt()).toEqual([file])
        fs.rmSync(path.join(resources, file))
      }
      const link = 'terminal-host/node_modules/node-pty.js'
      fs.symlinkSync(path.join(resources, 'added.js'), path.join(resources, link))
      expect(notAsBuilt()).toEqual([link])
    }
  )

  it.skipIf(process.platform !== 'darwin')(
    'does not start with a folder in the terminal host it cannot look into, and does with the .DS_Store Finder leaves in a folder it showed',
    () => {
      const { resources, notAsBuilt } = anAppTheBuildSealed('Finder.app')
      for (const folder of ['terminal-host', 'terminal-host/node_modules/node-pty'])
        fs.writeFileSync(path.join(resources, folder, '.DS_Store'), 'where its icons are')
      expect(notAsBuilt()).toEqual([])

      const closed = path.join(resources, 'terminal-host', 'node_modules', 'closed')
      fs.mkdirSync(closed)
      fs.chmodSync(closed, 0o111)
      try {
        expect(notAsBuilt()).toEqual([expect.stringMatching(/terminal-host.*cannot be read/)])
      } finally {
        fs.chmodSync(closed, 0o755)
      }
    }
  )

  it.skipIf(process.platform !== 'darwin')(
    'is refused by the release check for each file of the terminal host changed, added or gone since the build, and passes it untouched',
    () => {
      const { app, resources } = anAppTheBuildSealed('Release.app')
      const [script, library, native] = TERMINAL_HOST_FILES
      const added = 'terminal-host/node_modules/node-pty.js'
      expect(() => assertTerminalHostDigestsSealed(app)).not.toThrow()
      fs.writeFileSync(path.join(resources, added), '')
      expect(() => assertTerminalHostDigestsSealed(app)).toThrow(added)
      fs.rmSync(path.join(resources, added))
      fs.appendFileSync(path.join(resources, script), 'changed')
      fs.rmSync(path.join(resources, native))
      expect(() => assertTerminalHostDigestsSealed(app)).toThrow(`${script}\n${native}`)
      expect(() => assertTerminalHostDigestsSealed(app)).not.toThrow(library)
    }
  )

  it.skipIf(!NODE_HAS_DEFAULT_CA_SETTER)(
    'takes back the NODE_OPTIONS and NODE_EXTRA_CA_CERTS launchd gave it, the roots for its own https and both for every program it starts',
    async () => {
      const server = https.createServer(
        {
          key: fs.readFileSync(path.join(dir, 'leaf.key')),
          cert: fs.readFileSync(path.join(dir, 'leaf.pem'))
        },
        (_req, res) => res.end('ok')
      )
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
      const { port } = server.address() as { port: number }
      const launchd: Record<string, string> = {
        NODE_OPTIONS: '--max-old-space-size=4096',
        NODE_EXTRA_CA_CERTS: path.join(dir, 'ca.pem')
      }
      await withoutNodeVariables(async () => {
        expect(await get(port)).toBe('UNABLE_TO_VERIFY_LEAF_SIGNATURE')
        restoreNodeVariables((name) => launchd[name] ?? '')
        expect(await get(port)).toBe('200')
        for (const name of NODE_VARIABLES)
          expect(spawnSync('/usr/bin/printenv', [name], { encoding: 'utf8' }).stdout.trim()).toBe(
            launchd[name]
          )
      }).finally(() => server.close())
    }
  )

  it('still starts when the NODE_EXTRA_CA_CERTS file holds a certificate it cannot read', async () => {
    const bad = path.join(dir, 'bad.pem')
    fs.writeFileSync(bad, '-----BEGIN CERTIFICATE-----\nnot base64\n-----END CERTIFICATE-----\n')
    await withoutNodeVariables(async () => {
      expect(() =>
        restoreNodeVariables((name) => (name === 'NODE_EXTRA_CA_CERTS' ? bad : ''))
      ).not.toThrow()
      expect(process.env.NODE_EXTRA_CA_CERTS).toBe(bad)
    })
  })
})

async function withoutNodeVariables(body: () => Promise<void>): Promise<void> {
  const before = NODE_VARIABLES.map((name) => [name, process.env[name]] as const)
  for (const name of NODE_VARIABLES) delete process.env[name]
  try {
    await body()
  } finally {
    for (const [name, value] of before)
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
  }
}
