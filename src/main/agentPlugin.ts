import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import type { BackendId } from '@shared/types'
import { agentGuide, agentSkillDescription } from '@shared/agentGuide'
import { koloftPrompt } from '@plugins/sessions/api'
import { docsWritingOn } from '@plugins/docs-writing/api'
import { writePrivateAtomically } from '@core/privateFile'
import type { AgentsMain, SkillPackage } from '@core/agent/agentsMain'
import { KOLOFT_DOCS_SKILL, KOLOFT_SKILL, pluginSkillDir, SKILLS } from './koloftSkills'
import DOCS_SKILL_MD from './docsSkill/SKILL.md?raw'
import CORE_MD from './docsSkill/references/core.md?raw'
import DIAGRAMS_MD from './docsSkill/references/diagrams.md?raw'
import GENERAL_MD from './docsSkill/references/general.md?raw'
import PRODUCT_MD from './docsSkill/references/product.md?raw'
import SYSTEM_DESIGN_MD from './docsSkill/references/system-design.md?raw'
import TECHNICAL_MD from './docsSkill/references/technical.md?raw'
import UI_DESIGN_MD from './docsSkill/references/ui-design.md?raw'

export const KOLOFT_SKILLS = [KOLOFT_DOCS_SKILL, KOLOFT_SKILL]

type Files = Record<string, string>

const DOCS_SKILL_FILES: Files = {
  'SKILL.md': DOCS_SKILL_MD,
  'references/core.md': CORE_MD,
  'references/diagrams.md': DIAGRAMS_MD,
  'references/general.md': GENERAL_MD,
  'references/product.md': PRODUCT_MD,
  'references/system-design.md': SYSTEM_DESIGN_MD,
  'references/technical.md': TECHNICAL_MD,
  'references/ui-design.md': UI_DESIGN_MD
}

export function pluginSkills(pluginDir: string): string {
  return path.join(pluginDir, SKILLS)
}

function holdsExactly(dir: string, files: Files): boolean {
  let names: string[]
  try {
    names = fs
      .readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .filter((name) => fs.statSync(path.join(dir, name)).isFile())
  } catch {
    return false
  }
  return (
    names.length === Object.keys(files).length &&
    names.every((name) => {
      const text = files[name.split(path.sep).join('/')]
      return text !== undefined && fs.readFileSync(path.join(dir, name), 'utf8') === text
    })
  )
}

function keepFolder(dir: string, files: Files): void {
  if (holdsExactly(dir, files)) return
  const next = `${dir}.new-${process.pid}`
  fs.rmSync(next, { recursive: true, force: true })
  for (const [rel, text] of Object.entries(files)) {
    const file = path.join(next, rel)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
  }
  fs.rmSync(dir, { recursive: true, force: true })
  fs.renameSync(next, dir)
}

const skillsCheckedThisRun = new Set<string>()

export function checkSkillsAgain(): void {
  skillsCheckedThisRun.clear()
}

function keepSkill(dir: string, files: () => Files): void {
  if (skillsCheckedThisRun.has(dir) && fs.existsSync(path.join(dir, 'SKILL.md'))) return
  keepFolder(dir, files())
  skillsCheckedThisRun.add(dir)
}

function keepSkillWhile(on: boolean, dir: string, files: () => Files): void {
  if (on) return keepSkill(dir, files)
  fs.rmSync(dir, { recursive: true, force: true })
  skillsCheckedThisRun.delete(dir)
}

export function keepSkillsIn(skillsDir: string, koloftOn: boolean): void {
  keepSkillWhile(docsWritingOn(), path.join(skillsDir, KOLOFT_DOCS_SKILL), () => DOCS_SKILL_FILES)
  keepSkillWhile(koloftOn, path.join(skillsDir, KOLOFT_SKILL), koloftSkillFiles)
}

function koloftSkillFiles(): Files {
  return {
    'SKILL.md': `---\nname: koloft\ndescription: ${JSON.stringify(agentSkillDescription())}\n---\n\n${agentGuide()}\n`
  }
}

// CC§13
function packageFiles(agents: AgentsMain, pkg: SkillPackage, skill: Files): Files {
  const files: Files = {}
  for (const [rel, text] of Object.entries(skill))
    files[`${pluginSkillDir(pkg.name)}/${rel}`] = text
  return { ...files, ...agents.filesBesideTheSkills(pkg) }
}

export function agentPluginFiles(agents: AgentsMain): Files {
  return packageFiles(
    agents,
    {
      name: KOLOFT_SKILL,
      description: 'Lets this session use Koloft, the app it runs in.',
      koloftPromptFor: (agent, quietTurnEnds) => koloftPrompt(agent, undefined, quietTurnEnds)
    },
    koloftSkillFiles()
  )
}

export function docsPluginFiles(agents: AgentsMain): Files {
  return packageFiles(
    agents,
    {
      name: KOLOFT_DOCS_SKILL,
      description: 'How this session writes documents for its owner.',
      koloftPromptFor: null
    },
    DOCS_SKILL_FILES
  )
}

export const projectPrompt = (agent: BackendId, rules: string, quietTurnEnds?: boolean): string =>
  `${koloftPrompt(agent, rules, quietTurnEnds)}\n`

export function projectPromptFile(
  agent: BackendId,
  folder: string,
  rules: string,
  quietTurnEnds?: boolean
): string | undefined {
  const text = projectPrompt(agent, rules, quietTurnEnds)
  const name = crypto.createHash('sha256').update(text).digest('hex').slice(0, 16)
  const file = path.join(folder, PROMPT_FILES_DIR, `${name}.md`)
  if (fs.existsSync(file)) {
    try {
      const now = new Date()
      fs.utimesSync(file, now, now)
    } catch (err) {
      console.error('[koloft] could not mark the project prompt as used', err)
    }
    return file
  }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    writePrivateAtomically(file, text)
    return file
  } catch (err) {
    console.error('[koloft] could not write the project prompt', err)
    return undefined
  }
}

const PROMPT_FILES_DIR = 'agent-prompts'
const A_PROMPT_FILE_UNUSED_FOR_MS = 24 * 60 * 60 * 1000

// CC§5
export async function removeUnusedPromptFiles(folder: string): Promise<void> {
  const dir = path.join(folder, PROMPT_FILES_DIR)
  const names = await fs.promises.readdir(dir).catch(() => [])
  const now = Date.now()
  for (const name of names) {
    const file = path.join(dir, name)
    try {
      if (now - (await fs.promises.stat(file)).mtimeMs > A_PROMPT_FILE_UNUSED_FOR_MS)
        await fs.promises.rm(file)
    } catch (err) {
      console.error('[koloft] could not remove an old project prompt', err)
    }
  }
}

export function writeAgentPlugin(userData: string, agents: AgentsMain): string {
  const dir = path.join(userData, 'agent-plugin')
  keepFolder(dir, agentPluginFiles(agents))
  return dir
}

export function writeDocsPlugin(userData: string, agents: AgentsMain): string {
  const dir = path.join(userData, 'docs-plugin')
  keepFolder(dir, docsPluginFiles(agents))
  return dir
}
