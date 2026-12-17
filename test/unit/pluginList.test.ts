import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import type { PluginManifest } from '@core/plugin'
import { PLUGINS } from '@plugins/list'
import { ASSIST_JOBS } from '@core/assistJobs'

const PLUGIN_FOLDERS = path.join(__dirname, '..', '..', 'src', 'plugins')

const byId = new Map(PLUGINS.map((p) => [p.id, p]))
const place = new Map(PLUGINS.map((p, i) => [p.id, i]))

describe('the list of plugins', () => {
  it('holds the manifest of every plugin folder once, and each manifest carries its folder name as its id', async () => {
    const folders = fs
      .readdirSync(PLUGIN_FOLDERS, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
    expect(PLUGINS).toHaveLength(folders.length)
    for (const folder of folders) {
      const { plugin } = (await import(path.join(PLUGIN_FOLDERS, folder, 'plugin.ts'))) as {
        plugin: PluginManifest
      }
      expect(plugin.id).toBe(folder)
      expect(PLUGINS).toContain(plugin)
    }
  })

  it('the list of starts holds the start of every plugin with main-process code, and of no other', () => {
    const starts = fs.readFileSync(path.join(PLUGIN_FOLDERS, 'starts.ts'), 'utf8')
    const started = [...starts.matchAll(/from '\.\/([\w-]+)\/main\/start'/g)].map((m) => m[1])
    const withMain = PLUGINS.map((p) => p.id).filter((id) =>
      fs.existsSync(path.join(PLUGIN_FOLDERS, id, 'main'))
    )
    expect(started).toEqual(withMain)
  })

  it('lists every plugin after all the plugins it needs, so none needs itself and going down the list never meets a missing one', () => {
    for (const p of PLUGINS)
      for (const need of p.needs)
        expect(place.get(need) ?? Infinity, `${p.id} needs ${need}`).toBeLessThan(place.get(p.id)!)
  })

  it('a mandatory plugin needs only mandatory plugins, so turning one off never takes it down', () => {
    for (const p of PLUGINS.filter((q) => q.mandatory))
      for (const need of p.needs)
        expect(byId.get(need)?.mandatory, `${p.id} needs ${need}`).toBe(true)
  })

  it('no two Assist jobs share an id, since the code that runs a job asks Assist by it', () => {
    const ids = ASSIST_JOBS.map((job) => job.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})
