export const WORKBENCH_CATEGORIES = [
  { command: 'show-web', category: 'web', digit: '1', label: 'Web pages', menuLabel: 'Web Pages' },
  {
    command: 'show-changes',
    category: 'changes',
    digit: '2',
    label: 'Changes',
    menuLabel: 'Changes'
  },
  { command: 'show-files', category: 'files', digit: '3', label: 'Files', menuLabel: 'Files' },
  {
    command: 'show-terminal',
    category: 'terminal',
    digit: '4',
    label: 'Terminal',
    menuLabel: 'Terminal'
  }
] as const

export type WorkbenchCategoryRow = (typeof WORKBENCH_CATEGORIES)[number]

export type WorkbenchCategory = WorkbenchCategoryRow['category']

export type ShowCategoryShortcut = WorkbenchCategoryRow['command']

export const COMMAND_OF_DIGIT: ReadonlyMap<string, ShowCategoryShortcut> = new Map(
  WORKBENCH_CATEGORIES.map((c) => [c.digit, c.command])
)

export const CATEGORY_OF_COMMAND = Object.fromEntries(
  WORKBENCH_CATEGORIES.map((c) => [c.command, c.category])
) as Record<ShowCategoryShortcut, WorkbenchCategory>
