import { basename } from './preview'
import type { WorkspaceRows } from './types'

export function workspaceName(ws: WorkspaceRows['workspace']): string {
  return basename(ws.remote?.path ?? ws.path)
}

export function workspacePlace(ws: WorkspaceRows['workspace']): string {
  const name = workspaceName(ws)
  return ws.remote ? `${ws.remote.host}:${name}` : name
}
