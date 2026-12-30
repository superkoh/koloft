export const VERSION_AT_LEAST_AWK =
  'BEGIN { if (split(a, x, ".") != 3) exit 1; split(b, y, "."); for (i = 1; i <= 3; i++) if (x[i] + 0 != y[i] + 0) exit (x[i] + 0 < y[i] + 0); exit 0 }'

export const SAYS_ITS_VERSION_SED =
  '1s/^[^0-9]*\\([0-9][0-9]*\\.[0-9][0-9]*\\.[0-9][0-9]*\\).*/\\1/p'

export const isAtLeastFn = (tool: string): string => `${tool}_is_at_least() {
  kmin_v="$("$1" --version 2>/dev/null | sed -n '${SAYS_ITS_VERSION_SED}')"
  [ -z "$kmin_v" ] && return 0
  awk -v a="$kmin_v" -v b="$2" '${VERSION_AT_LEAST_AWK}'
}`

export function ensureMinimumFn(s: {
  tool: string
  product: string
  min: string
  update: string
  byHand: string
}): string {
  return `${isAtLeastFn(s.tool)}
ensure_${s.tool}_minimum() {
  ${s.tool}_is_at_least "$1" ${s.min} && return 0
  printf '[Koloft] ${s.product} %s is older than %s, the oldest this Koloft supports. Updating it now...\\n' "$kmin_v" "${s.min}" >&2
  ${s.update}
  ${s.tool}_is_at_least "$1" ${s.min} && return 0
  printf '[Koloft] ${s.product} is still older than %s. ${s.byHand}, then start the session again.\\n' "${s.min}" >&2
  return 1
}`
}
