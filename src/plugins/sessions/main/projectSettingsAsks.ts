import { createHash, randomUUID } from 'crypto'
import type { BackendId } from '@shared/types'
import type {
  AgreedTo,
  ProjectSetting,
  ProjectSettingsAnswers,
  ProjectSettingsQuestion,
  ProjectSettingsQuestions
} from '@core/projectSettings'
import type { InstructionAsks } from './instructionAsks'
import { asksAboutProjectSettings, type InstructionAskView } from '../shared/instructionAsks'
import type { ProjectSettingsAsk } from '../shared/projectSettingsAsk'

export interface ProjectSettingsAsksDeps {
  asks: Pick<InstructionAsks, 'views' | 'askAboutAProject' | 'endAnsweredElsewhere'>
  saved(): ProjectSettingsAnswers
  save(all: ProjectSettingsAnswers): void
  projectOf(workspace: string): { key: string; name: string }
  broughtBy(workspace: string): Promise<{ agent: BackendId; question: ProjectSettingsQuestion }[]>
}

const hashOf = ({ kind, from, text }: ProjectSetting): string =>
  createHash('sha256')
    .update(JSON.stringify([kind, from, text]))
    .digest('hex')

// ADR-0068
export class ProjectSettingsAsks implements ProjectSettingsQuestions {
  private projectOfAsk = new Map<string, string>()
  private askedFromTheMenu = new Map<string, (agreed: boolean) => void>()

  constructor(private d: ProjectSettingsAsksDeps) {}

  agreedTo(workspace: string, agent: BackendId, settings: ProjectSetting[]): AgreedTo {
    const answers = this.answersOf(this.d.projectOf(workspace).key, agent)
    const given = settings.map((setting) => answers[hashOf(setting)])
    if (given.includes(undefined)) return 'not answered'
    return given.includes(false) ? 'no' : 'yes'
  }

  ask(tabId: string, workspace: string, agent: BackendId, question: ProjectSettingsQuestion): void {
    const { key, name } = this.d.projectOf(workspace)
    const answers = this.answersOf(key, agent)
    const settings = question.settings.filter((setting) => answers[hashOf(setting)] !== true)
    const shown = JSON.stringify(settings)
    for (const ask of this.asksOn(tabId)) {
      if (JSON.stringify(ask.settings) === shown) return
      this.d.asks.endAnsweredElsewhere(ask.id)
    }
    const id = this.d.asks.askAboutAProject(
      { ...question, settings, tabId, agent, project: name, usesThem: false },
      (agreed) => this.answered(workspace, agent, settings, agreed)
    )
    this.projectOfAsk.set(id, key)
  }

  async ofWorkspace(workspace: string): Promise<InstructionAskView[]> {
    const brought = await this.d.broughtBy(workspace)
    this.askedFromTheMenu.clear()
    return brought.map(({ agent, question }) => {
      const id = randomUUID()
      const { settings } = question
      this.askedFromTheMenu.set(id, (agreed) => this.answered(workspace, agent, settings, agreed))
      const usesThem = this.agreedTo(workspace, agent, settings) === 'yes'
      const project = this.d.projectOf(workspace).name
      return { ...question, id, tabId: '', agent, project, usesThem }
    })
  }

  answerFromTheMenu(id: string, agreed: boolean): void {
    this.askedFromTheMenu.get(id)?.(agreed)
    this.askedFromTheMenu.delete(id)
  }

  hasAnswersFor(workspace: string): boolean {
    return this.d.projectOf(workspace).key in this.d.saved()
  }

  private answersOf(project: string, agent: BackendId): Record<string, boolean | undefined> {
    return this.d.saved()[project]?.[agent] ?? {}
  }

  private answered(
    workspace: string,
    agent: BackendId,
    settings: ProjectSetting[],
    agreed: boolean
  ): void {
    const { key } = this.d.projectOf(workspace)
    const all = this.d.saved()
    const given = Object.fromEntries(settings.map((setting) => [hashOf(setting), agreed]))
    const kept = { ...all[key]?.[agent], ...given }
    this.d.save({ ...all, [key]: { ...all[key], [agent]: kept } })
    const open = this.d.asks.views()
    for (const [id, project] of this.projectOfAsk) {
      const ask = open.find((a) => a.id === id)
      if (!ask) this.projectOfAsk.delete(id)
      else if (
        project === key &&
        asksAboutProjectSettings(ask) &&
        ask.agent === agent &&
        this.agreedTo(workspace, agent, ask.settings) !== 'not answered'
      )
        this.d.asks.endAnsweredElsewhere(id)
    }
  }

  private asksOn(tabId: string): (ProjectSettingsAsk & { id: string })[] {
    return this.d.asks
      .views()
      .flatMap((ask) => (asksAboutProjectSettings(ask) && ask.tabId === tabId ? [ask] : []))
  }
}
