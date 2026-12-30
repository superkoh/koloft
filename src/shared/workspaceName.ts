import { basename } from './preview'
import type { RemoteKey } from './remoteKey'

interface Place {
  path: string
  remote?: RemoteKey
}

export function workspaceName(ws: Place): string {
  return basename(ws.remote?.path ?? ws.path)
}

export function workspacePlace(ws: Place): string {
  const name = workspaceName(ws)
  return ws.remote ? `${ws.remote.host}:${name}` : name
}
