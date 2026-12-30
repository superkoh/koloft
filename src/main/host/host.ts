import type {
  BackendId,
  BaseChoice,
  ContentHit,
  DirChangeListener,
  DirEntry,
  EditCreateResult,
  EditOpenResult,
  EditWriteResult,
  GitChanges,
  SearchHit,
  SkillSuggestion
} from '@shared/types'
import type { FreshnessRunner } from '../gitFreshness'
import type { DiffResult, GitDiffResult } from '../gitStatus'
import type { GithubRepos } from '../githubRepos'
import type { GitRunResult } from '../gitSteps'
import type { GitOut } from '@core/worktree'

export interface ShowIgnored {
  showIgnored?: boolean
}

export interface ShellLaunch {
  spawnCwd: string
  cwd: string
  shell?: string
  launchCommand?: (tabId: string) => string
  resized?: (tabId: string, cols: number, rows: number) => void
}

export interface RemoteTab {
  host: string
  projectsRoot: string
  tmuxName: string
}

export interface Host {
  listDir(dir: string, opts?: ShowIgnored): Promise<DirEntry[]>
  listDirOrThrow(dir: string, opts?: ShowIgnored): Promise<DirEntry[]>
  dirExists(dir: string): Promise<boolean>
  dirExistsOrThrow(dir: string): Promise<boolean>
  makeDir(dir: string): Promise<boolean>
  search(
    root: string,
    q: string,
    opts?: ShowIgnored
  ): Promise<{ hits: SearchHit[]; truncated: boolean }>
  searchContent(
    root: string,
    q: string,
    opts?: ShowIgnored
  ): Promise<{ hits: ContentHit[]; truncated: boolean }>
  gitChanges(root: string, base: BaseChoice): Promise<GitChanges>
  gitDiff(root: string, base?: string): Promise<GitDiffResult>
  gitFileDiff(file: string, base?: string, untracked?: boolean): Promise<DiffResult>
  gitFileDiffFull(file: string, base?: string, untracked?: boolean): Promise<DiffResult>
  fileExists(file: string): Promise<boolean>
  realPath(p: string): Promise<string>
  readText(file: string): Promise<string>
  readBytes(file: string, maxBytes?: number): Promise<Buffer>
  openForEdit(file: string): Promise<EditOpenResult>
  writeText(
    file: string,
    text: string,
    expect: unknown,
    opts?: { force?: unknown; eol?: unknown }
  ): Promise<EditWriteResult>
  createFile(dir: string, name: string, bytes?: Buffer): Promise<EditCreateResult>
  watchDir(
    root: string,
    onChange: DirChangeListener,
    reportsWhatChangedWhileUnwatched?: boolean
  ): Promise<boolean>
  unwatchDir(root: string): void
  watchFile(
    file: string,
    onChange: (file: string, fp: { mtimeMs: number; size: number }) => void
  ): void
  unwatchFile(file: string): void
  shell(cwd: string): ShellLaunch
  listSkills(root: string, backend: BackendId): Promise<SkillSuggestion[]>
  keyed(p: string): string
  gitOut: GitOut
  gitRun(root: string, args: string[], network?: boolean): Promise<GitRunResult>
  reveal(p: string): void
  osOpen(p: string): void
  github: GithubRepos
  freshness: FreshnessRunner
}
