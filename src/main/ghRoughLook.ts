// PLATFORM§32 ADR-0064
export const GH_ROUGH_LOOK_FN = `gh_may_need_a_yes() {
  for a in "$@"; do [ "$a" = --help ] && return 1; done
  while :; do
    case "$1" in
      -R|--repo) shift; [ "$#" -gt 0 ] && shift ;;
      -R*|--repo=*) shift ;;
      *) break ;;
    esac
  done
  case "$1" in
    repo|secret|variable|ssh-key|gpg-key|issue|release|project)
      shift
      for a in "$@"; do
        case "$a" in delete|delete-asset|remove|set|add|--visibility|--visibility=*) return 0 ;; esac
      done
      return 1 ;;
    api) shift ;;
    *) return 1 ;;
  esac
  flag="" method="" endpoint="" fields="" visibility="" deletes=""
  for a in "$@"; do
    value="$a"
    if [ -z "$flag" ]; then
      case "$a" in -i?*) a="-\${a#-i}" ;; esac
      case "$a" in
        -[XFfHqtp]|--method|--field|--raw-field|--header|--jq|--template|--preview|--input|--cache|--hostname) flag="$a"; continue ;;
        --*=*) flag="\${a%%=*}" value="\${a#*=}" ;;
        -[XFfHqtp]*) value="\${a#-?}"; flag="\${a%"$value"}"; value="\${value#=}" ;;
        -*) continue ;;
        *) [ -n "$endpoint" ] || endpoint="$a"; continue ;;
      esac
    fi
    case "$flag" in
      -X|--method) method="$value" ;;
      --input) fields=1 ;;
      -[Ff]|--field|--raw-field)
        fields=1
        case "$value" in
          private=*|visibility=*) visibility=1 ;;
          query=*deleteIssue[\\ \\(]*|query=*deleteProjectV2[\\ \\(]*) deletes=1 ;;
        esac ;;
    esac
    flag=""
  done
  [ -n "$method" ] || method="\${fields:+POST}"
  case "$method" in *[a-z]*) method="$(printf %s "$method" | tr a-z A-Z)" ;; esac
  endpoint="\${endpoint%%\\?*}"
  case "$endpoint" in *://*) endpoint="\${endpoint#*://*/}"; endpoint="\${endpoint#api/v3/}" ;; esac
  endpoint="\${endpoint#/}"
  endpoint="\${endpoint%/}"
  [ "$endpoint" = graphql ] && { [ -n "$deletes" ]; return; }
  case "$method" in ''|GET) return 1 ;; esac
  case "$endpoint" in
    */actions/secrets/*|*/agents/secrets/*|*/codespaces/secrets/*|*/dependabot/secrets/*|*/environments/*/secrets/*) return 0 ;;
    */actions/variables*|*/agents/variables*|*/environments/*/variables*) return 0 ;;
    user/keys*|user/gpg_keys*|user/ssh_signing_keys*|repos/*/*/keys|repos/*/*/keys/*) return 0 ;;
    repos/*/*/releases/*) [ "$method" = DELETE ] ;;
    repos/*/*/*) return 1 ;;
    repos/*/*) [ "$method" = DELETE ] || [ -n "$visibility" ] ;;
    *) return 1 ;;
  esac
}
`
