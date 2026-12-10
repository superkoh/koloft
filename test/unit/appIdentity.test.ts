import { describe, it, expect, beforeAll } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync, spawnSync } from 'child_process'
import { createRequire } from 'module'

const repo = path.resolve(__dirname, '../..')
const requireCjs = createRequire(__filename)
const { giveAppItsOwnUuid, assertAppIdentity } = requireCjs(
  path.join(repo, 'scripts/app-identity.cjs')
) as {
  giveAppItsOwnUuid: (app: string) => void
  assertAppIdentity: (app: string, electronBinary?: string) => void
}
const electronBinary = path.join(
  repo,
  'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'
)

function uuid(file: string): string {
  return execFileSync('dwarfdump', ['--uuid', file], { encoding: 'utf8' }).split(' ')[1]
}

let fx: string

function packedApp(name: string, info: Record<string, string>): string {
  const app = path.join(fx, `${name}.app`)
  fs.mkdirSync(path.join(app, 'Contents/MacOS'), { recursive: true })
  fs.copyFileSync(electronBinary, path.join(app, 'Contents/MacOS/Koloft'))
  const plist = path.join(app, 'Contents/Info.plist')
  execFileSync('plutil', ['-create', 'xml1', plist])
  for (const [key, value] of Object.entries({ CFBundleExecutable: 'Koloft', ...info })) {
    execFileSync('plutil', ['-insert', key, '-string', value, plist])
  }
  return app
}

const DESCRIBED = { NSLocalNetworkUsageDescription: 'Koloft reaches your network.' }

beforeAll(() => {
  fx = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-app-identity-'))
})

describe('app-identity.cjs: the packed app is told apart from every other Electron app by macOS Local Network', () => {
  it("gives the main executable a UUID that is not Electron's, the same on every build of one bundle id, and another for the beta's", () => {
    const first = packedApp('first', { CFBundleIdentifier: 'ai.koloft.app', ...DESCRIBED })
    const again = packedApp('again', { CFBundleIdentifier: 'ai.koloft.app', ...DESCRIBED })
    const beta = packedApp('beta', { CFBundleIdentifier: 'ai.koloft.app.beta', ...DESCRIBED })
    for (const app of [first, again, beta]) giveAppItsOwnUuid(app)

    const own = uuid(path.join(first, 'Contents/MacOS/Koloft'))
    expect(own).not.toBe(uuid(electronBinary))
    expect(uuid(path.join(again, 'Contents/MacOS/Koloft'))).toBe(own)
    expect(uuid(path.join(beta, 'Contents/MacOS/Koloft'))).not.toBe(own)
    for (const app of [first, beta])
      expect(() => assertAppIdentity(app, electronBinary)).not.toThrow()
  })

  it('leaves the main executable signed so an unsigned build still starts', () => {
    const app = path.join(fx, 'runs.app')
    execFileSync('cp', ['-cR', path.resolve(electronBinary, '../../..'), app])
    giveAppItsOwnUuid(app)
    const run = spawnSync(path.join(app, 'Contents/MacOS/Electron'), ['--version'], {
      encoding: 'utf8'
    })
    expect(run.status).toBe(0)
  })

  it("the check refuses an app still carrying Electron's UUID", () => {
    const app = packedApp('stock', { CFBundleIdentifier: 'ai.koloft.app', ...DESCRIBED })
    expect(() => assertAppIdentity(app, electronBinary)).toThrow(/LC_UUID/)
  })

  it('the check refuses an app whose Info.plist lacks the Local Network sentence', () => {
    const app = packedApp('silent', { CFBundleIdentifier: 'ai.koloft.app' })
    giveAppItsOwnUuid(app)
    expect(() => assertAppIdentity(app, electronBinary)).toThrow(/NSLocalNetworkUsageDescription/)
  })
})

describe('the check runs on every packed app and again on the signed release app', () => {
  it('make-dmg.sh checks the final Koloft.app', () => {
    const sh = fs.readFileSync(path.join(repo, 'scripts/make-dmg.sh'), 'utf8')
    expect(sh).toMatch(/node scripts\/app-identity\.cjs "\$APP"/)
  })

  it('electron-builder.yml gives the app its Local Network sentence', () => {
    const yml = fs.readFileSync(path.join(repo, 'electron-builder.yml'), 'utf8')
    expect(yml).toMatch(/^\s+NSLocalNetworkUsageDescription: \S/m)
  })
})
