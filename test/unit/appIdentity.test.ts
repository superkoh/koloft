import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync, spawnSync } from 'child_process'
import { createRequire } from 'module'

const repo = path.resolve(__dirname, '../..')
const { giveAppItsOwnUuid, assertAppIdentity } = createRequire(__filename)(
  path.join(repo, 'scripts/app-identity.cjs')
) as {
  giveAppItsOwnUuid: (app: string) => void
  assertAppIdentity: (app: string) => void
}

function uuid(file: string): string {
  return execFileSync('dwarfdump', ['--uuid', file], { encoding: 'utf8' }).split(' ')[1]
}

let fx: string
let linked: string

function packedApp(name: string, info: Record<string, string>): string {
  const app = path.join(fx, `${name}.app`)
  fs.mkdirSync(path.join(app, 'Contents/MacOS'), { recursive: true })
  fs.copyFileSync(linked, path.join(app, 'Contents/MacOS/Koloft'))
  const plist = path.join(app, 'Contents/Info.plist')
  execFileSync('plutil', ['-create', 'xml1', plist])
  for (const [key, value] of Object.entries({ CFBundleExecutable: 'Koloft', ...info })) {
    execFileSync('plutil', ['-insert', key, '-string', value, plist])
  }
  return app
}

const executable = (app: string): string => path.join(app, 'Contents/MacOS/Koloft')
const DESCRIBED = { NSLocalNetworkUsageDescription: 'Sessions reach your network.' }

beforeAll(() => {
  fx = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-app-identity-'))
  linked = path.join(fx, 'linked')
  execFileSync('cc', ['-x', 'c', '-', '-o', linked], { input: 'int main(void) { return 0; }' })
})

afterAll(() => fs.rmSync(fx, { recursive: true, force: true }))

describe('app-identity.cjs: macOS Local Network tells the packed app apart from every other app built from the same Electron', () => {
  it("gives the main executable a UUID that is not the linker's, the same on every build of one bundle id, and another for the beta's", () => {
    const first = packedApp('first', { CFBundleIdentifier: 'ai.koloft.app', ...DESCRIBED })
    const again = packedApp('again', { CFBundleIdentifier: 'ai.koloft.app', ...DESCRIBED })
    const beta = packedApp('beta', { CFBundleIdentifier: 'ai.koloft.app.beta', ...DESCRIBED })
    for (const app of [first, again, beta]) giveAppItsOwnUuid(app)

    const own = uuid(executable(first))
    expect(own).not.toBe(uuid(linked))
    expect(uuid(executable(again))).toBe(own)
    expect(uuid(executable(beta))).not.toBe(own)
    for (const app of [first, beta]) expect(() => assertAppIdentity(app)).not.toThrow()
  })

  it('gives it once: packing the same app folder twice keeps the first UUID', () => {
    const app = packedApp('twice', { CFBundleIdentifier: 'ai.koloft.app', ...DESCRIBED })
    giveAppItsOwnUuid(app)
    const own = uuid(executable(app))
    giveAppItsOwnUuid(app)
    expect(uuid(executable(app))).toBe(own)
  })

  it('leaves the main executable signed, so an unsigned build still starts', () => {
    const app = packedApp('runs', { CFBundleIdentifier: 'ai.koloft.app', ...DESCRIBED })
    giveAppItsOwnUuid(app)
    expect(spawnSync(executable(app)).status).toBe(0)
  })

  it("the check refuses an app still carrying the linker's UUID", () => {
    const app = packedApp('stock', { CFBundleIdentifier: 'ai.koloft.app', ...DESCRIBED })
    expect(() => assertAppIdentity(app)).toThrow(/LC_UUID/)
  })

  it('the check refuses an app whose Info.plist lacks the Local Network sentence', () => {
    const app = packedApp('silent', { CFBundleIdentifier: 'ai.koloft.app' })
    giveAppItsOwnUuid(app)
    expect(() => assertAppIdentity(app)).toThrow(/NSLocalNetworkUsageDescription/)
  })
})
