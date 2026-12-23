export interface LaunchIdentity {
  role: string
  ownerText?: string
}

export const ownerPartsOver = (
  own: string | undefined,
  conductor: boolean,
  workspaceParts: readonly string[] | undefined
): string[] =>
  own ? [own] : takesTheOwnersInstructions(own, conductor) ? [...(workspaceParts ?? [])] : []

export const ownerTextOver = (
  own: string | undefined,
  conductor: boolean,
  workspaceParts: readonly string[] | undefined
): string | undefined => ownerPartsOver(own, conductor, workspaceParts).join('\n\n') || undefined

export const takesTheOwnersInstructions = (own: string | undefined, conductor: boolean): boolean =>
  own === undefined && !conductor

export const promptParts = (...parts: (string | false | undefined)[]): string[] =>
  parts.filter((part): part is string => !!part)
