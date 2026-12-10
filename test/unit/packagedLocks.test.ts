import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { execFileSync, spawnSync } from 'child_process'
import fs from 'fs'
import https from 'https'
import os from 'os'
import path from 'path'

vi.mock('electron', () => ({ app: {}, dialog: {} }))

import {
  changedNativeFiles,
  nativeDigestsIn,
  restoreExtraCaCerts
} from '../../src/main/packagedLocks'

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

  it('takes back the NODE_EXTRA_CA_CERTS launchd gave it, for its own https and for every program it starts', async () => {
    const server = https.createServer(
      {
        key: fs.readFileSync(path.join(dir, 'leaf.key')),
        cert: fs.readFileSync(path.join(dir, 'leaf.pem'))
      },
      (_req, res) => res.end('ok')
    )
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const { port } = server.address() as { port: number }
    const before = process.env.NODE_EXTRA_CA_CERTS
    delete process.env.NODE_EXTRA_CA_CERTS
    try {
      expect(await get(port)).toBe('UNABLE_TO_VERIFY_LEAF_SIGNATURE')
      restoreExtraCaCerts(() => path.join(dir, 'ca.pem'))
      expect(await get(port)).toBe('200')
      expect(
        spawnSync('/usr/bin/printenv', ['NODE_EXTRA_CA_CERTS'], { encoding: 'utf8' }).stdout.trim()
      ).toBe(path.join(dir, 'ca.pem'))
    } finally {
      server.close()
      if (before === undefined) delete process.env.NODE_EXTRA_CA_CERTS
      else process.env.NODE_EXTRA_CA_CERTS = before
    }
  })
})
