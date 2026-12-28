import type { Locator, Page } from '@playwright/test'
import { agentManifest } from '../../../src/core/agent/registry'
import type { BackendId } from '../../../src/shared/types'

export const YES_DONT_ASK = 'Yes, don’t ask'
export const NO_ASK_ME_FIRST = 'No, ask me first'

export const skipAsksQuestion = (page: Page): Locator =>
  page.getByRole('dialog', { name: 'Before your first session' })

export const answerCard = (dialog: Locator, answer: string): Locator =>
  dialog.getByRole('button', { name: answer })

export const skipsAsks = (backend: BackendId, argv: string[]): boolean =>
  agentManifest(backend).flagsThatSkipItsPermissionPrompts.every((flag) => argv.includes(flag))
