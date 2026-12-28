import type { Locator, Page } from '@playwright/test'
import { expect } from './app'

export interface HistLine {
  when: string
  job: string
  where: string
  state: string
  dot: string
  wt: string
  folder: string
}

export function cronDialog(page: Page): Locator {
  return page.locator('.modal.cronjobs')
}

function viewButton(dlg: Locator, name: 'Jobs' | 'History'): Locator {
  return dlg.getByRole('group', { name: 'View' }).getByRole('button', { name, exact: true })
}

export async function showRunHistory(dlg: Locator): Promise<void> {
  await viewButton(dlg, 'History').click()
  await expect(dlg.locator('.hist')).toBeVisible()
}

export async function showJobs(dlg: Locator): Promise<void> {
  await viewButton(dlg, 'Jobs').click()
  await expect(dlg.locator('.hist')).toHaveCount(0)
}

export async function shownHistLines(dlg: Locator): Promise<HistLine[]> {
  return dlg.locator('.hist-row').evaluateAll((rows) =>
    rows.map((r) => {
      const text = (selector: string): string => r.querySelector(selector)?.textContent ?? ''
      return {
        when: text('.hist-when').trim(),
        job: text('.hist-job').trim(),
        where: text('.hist-under').split(' · ')[0].trim(),
        state: text('.hist-state').trim(),
        dot: r.querySelector('.hist-state .dot')?.className ?? '',
        wt: text('.hist-wt'),
        folder: text('.hist-folder')
      }
    })
  )
}

export async function histLines(page: Page): Promise<HistLine[]> {
  const dlg = cronDialog(page)
  await showRunHistory(dlg)
  const lines = await shownHistLines(dlg)
  await showJobs(dlg)
  return lines
}
