interface FolderOnTheMachine {
  from: string
  to: string
}

export interface FolderOfUsage extends FolderOnTheMachine {
  holds: 'usage'
  flags: string[]
}

export interface FolderOfEverySession extends FolderOnTheMachine {
  holds: 'records'
  flags: string[]
  flagsForSessions(sessionIds: string[]): string[]
}

export interface FolderSplitByWorkspace extends FolderOnTheMachine {
  holds: 'records'
  subfolderOf(workspacePath: string): string
  flagsFor(subfolders: string[]): string[]
  flagsForSessions(subfolders: string[], sessionIds: string[]): string[]
}

export type MirrorFolder = FolderOfUsage | FolderOfEverySession | FolderSplitByWorkspace
