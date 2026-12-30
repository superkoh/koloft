export interface MovedRow {
  from: string
  to: string
}

export function movedPath(p: string, { from, to }: MovedRow): string {
  return p === from || p.startsWith(`${from}/`) ? to + p.slice(from.length) : p
}
