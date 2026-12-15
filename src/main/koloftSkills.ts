export const SKILLS = 'skills'
export const KOLOFT_SKILL = 'koloft'
export const KOLOFT_DOCS_SKILL = 'koloft-docs'

export function pluginSkillDir(skill: string): string {
  return `${SKILLS}/${skill}`
}
