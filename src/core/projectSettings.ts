import type { BackendId } from '@shared/types'
import { isRecord } from '@shared/workbenchState'

export interface ProjectSetting {
  kind: string
  from: string
  text: string
}

export interface ProjectSettingsQuestion {
  settings: ProjectSetting[]
  offWithoutThem: string
  startsAgainAfterANoToo: boolean
}

export type AgreedTo = 'yes' | 'no' | 'not answered'

export interface ProjectSettingsQuestions {
  agreedTo(workspace: string, agent: BackendId, settings: ProjectSetting[]): AgreedTo
  ask(tabId: string, workspace: string, agent: BackendId, question: ProjectSettingsQuestion): void
}

export type ProjectSettingsAnswers = Record<string, Record<string, Record<string, boolean>>>

const cleanOf = <T>(raw: unknown, clean: (value: unknown) => T | undefined): Record<string, T> =>
  Object.fromEntries(
    Object.entries(isRecord(raw) ? raw : {}).flatMap(([key, value]) => {
      const kept = clean(value)
      return kept === undefined ? [] : [[key, kept]]
    })
  )

export const cleanProjectSettingsAnswers = (raw: unknown): ProjectSettingsAnswers =>
  cleanOf(raw, (byAgent) =>
    cleanOf(byAgent, (answers) =>
      cleanOf(answers, (yes) => (typeof yes === 'boolean' ? yes : undefined))
    )
  )
