import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { execFileSync, spawnSync } from 'child_process'
import fs from 'fs'
import https from 'https'
import os from 'os'
import path from 'path'
import tls from 'tls'

vi.mock('electron', () => ({ app: {}, dialog: {} }))

import {
  changedNativeFiles,
  nativeDigestsIn,
  restoreNodeVariables
} from '../../src/main/packagedLocks'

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

describe('before anything else, the packaged app', () => {
  it('reads the digest of each native file the build wrote into Info.plist, and finds a file that no longer matches it', () => {
    fs.mkdirSync(path.join(dir, 'unpacked', 'a'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'unpacked', 'a', 'same.node'), 'same')
    fs.writeFileSync(path.join(dir, 'unpacked', 'a', 'changed.node'), 'changed')
    const plist = `<plist version="1.0"><dict>
    <key>KoloftNativeDigests</key>
    <dict>
      <key>a/same.node</key>
      <string>0967115f2813a3541eaef77de9d9d5773f1c0c04314b0bbfe4ff3b3b1c55b5d5</string>
      <key>a/changed.node</key>
      <string>0967115f2813a3541eaef77de9d9d5773f1c0c04314b0bbfe4ff3b3b1c55b5d5</string>
      <key>a/missing.node</key>
      <string>0967115f2813a3541eaef77de9d9d5773f1c0c04314b0bbfe4ff3b3b1c55b5d5</string>
    </dict>
  </dict></plist>`
    expect(changedNativeFiles(path.join(dir, 'unpacked'), nativeDigestsIn(plist))).toEqual([
      'a/changed.node',
      'a/missing.node'
    ])
    expect(
      changedNativeFiles(path.join(dir, 'unpacked'), nativeDigestsIn('<plist/>'))
    ).toHaveLength(1)
  })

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
