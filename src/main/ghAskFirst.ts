import { GH_ASK_EXIT_NOT_ALLOWED, GH_ASK_VERB } from '@core/command'

// PLATFORM§32 ADR-0068
export const GH_ROUGH_LOOK_FN = `gh_may_need_a_yes() {
  words="" skip=""
  for a in "$@"; do
    if [ -n "$skip" ]; then skip=""; continue; fi
    case "$a" in
      --*=*) ;;
      --*|-?) skip=1 ;;
      -*) ;;
      *) words="$words $a"
        case "$words" in " repo deploy-key") ;; " api"|" "*" "*) break ;; esac ;;
    esac
  done
  case "$words" in
    " api") ;;
    " repo edit")
      for a in "$@"; do [ "$a" = --help ] && return 1; done
      for a in "$@"; do case "$a" in --visibility|--visibility=*) return 0 ;; esac; done
      return 1 ;;
    " repo delete"|" repo deploy-key add"|" repo deploy-key delete"|\\
    " secret set"|" secret delete"|" secret remove"|" variable set"|" variable delete"|" variable remove"|\\
    " ssh-key add"|" ssh-key delete"|" gpg-key add"|" gpg-key delete"|\\
    " issue delete"|" release delete"|" release delete-asset"|" project delete")
      for a in "$@"; do case "$a" in -h|--help) return 1 ;; esac; done
      return 0 ;;
    *) return 1 ;;
  esac
  flag="" method="" endpoint="" fields="" visibility="" deletes=""
  for a in "$@"; do
    value="$a"
    if [ -z "$flag" ]; then
      case "$a" in -i?*) a="-\${a#-i}" ;; esac
      case "$a" in
        -[XFfHqtp]|--method|--field|--raw-field|--header|--jq|--template|--preview|--input|--cache|--hostname|--account) flag="$a"; continue ;;
        --*=*) flag="\${a%%=*}" value="\${a#*=}" ;;
        -X=*|-[Ff]=*) flag="\${a%%=*}" value="\${a#-?=}" ;;
        -X*) flag=-X value="\${a#-X}" ;;
        -[Ff]*) flag=-f value="\${a#-?}" ;;
        -h|--help) return 1 ;;
        -*) continue ;;
        *) [ -n "$endpoint" ] || [ "$a" = api ] || endpoint="$a"; continue ;;
      esac
    fi
    case "$flag" in
      -X|--method) method="$value" ;;
      --input) fields=1 ;;
      -[Ff]|--field|--raw-field)
        fields=1
        case "$value" in
          private=*|visibility=*) visibility=1 ;;
          query=*deleteIssue[!A-Za-z0-9_]*|query=*deleteProjectV2[!A-Za-z0-9_]*) deletes=1 ;;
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
  case "$method" in ''|GET|HEAD) return 1 ;; esac
  case "$endpoint" in
    repos/*/*/*) under="\${endpoint#repos/*/*/}" ;;
    repositories/*/*|orgs/*/*) under="\${endpoint#*/*/}" ;;
    user/*) under="\${endpoint#user/}" ;;
    repos/*/*|repositories/*) [ "$method" = DELETE ] || [ -n "$visibility" ]; return ;;
    *) return 1 ;;
  esac
  case "$under" in
    actions/secrets/*|agents/secrets/*|codespaces/secrets/*|dependabot/secrets/*|environments/*/secrets/*) return 0 ;;
    actions/variables|actions/variables/*|agents/variables|agents/variables/*|environments/*/variables|environments/*/variables/*) return 0 ;;
    keys|keys/*|gpg_keys|gpg_keys/*|ssh_signing_keys|ssh_signing_keys/*) return 0 ;;
    releases/*) [ "$method" = DELETE ] ;;
    *) return 1 ;;
  esac
}
`

export const GH_NOT_ASKED_SO_NOT_RUN =
  'koloft: this needs a yes from the owner and Koloft could not be asked, so gh did not run. Do not retry on your own, and do not bypass this using another shell command.'

const API_FIELDS_THE_DIALOG_READS = 'query=*|name=*|private=*|visibility=*'

export const GH_ASK_WITHOUT_SENDING_VALUES_FN = `gh_ask() {
  n=$# next=""
  while [ "$n" -gt 0 ]; do
    a="$1"
    shift
    n=$((n - 1))
    if [ "$next" = drop ]; then next=""; continue; fi
    if [ "$next" = field ]; then next="" field="$a"
    else
      case "$words$a" in " api-i"?*) a="-\${a#-i}" ;; esac
      case "$words$a" in
        " api-H"|" api--header") next=drop; continue ;;
        " api-H"*|" api--header="*) continue ;;
        " api-"[Ff]|" api--field"|" api--raw-field") next=field; continue ;;
        " api--field="*|" api--raw-field="*) field="\${a#*=}" ;;
        " api-"[Ff]=*) field="\${a#-?=}" ;;
        " api-"[Ff]*) field="\${a#-?}" ;;
        " secret set-b"|" secret set--body"|" variable set-b"|" variable set--body") next=drop; continue ;;
        " secret set-ub") next=drop; set -- "$@" -u; continue ;;
        " secret set-ub"*) set -- "$@" -u; continue ;;
        " secret set-b"*|" secret set--body="*|" variable set-b"*|" variable set--body="*) continue ;;
        " secret set"[!-]*=*|" variable set"[!-]*=*) set -- "$@" "\${a%%=*}"; continue ;;
        *) set -- "$@" "$a"; continue ;;
      esac
    fi
    case "$field" in ${API_FIELDS_THE_DIALOG_READS}) ;; *) field="\${field%%=*}=" ;; esac
    set -- "$@" -f "$field"
  done
  [ -n "$GH_REPO" ] && set -- --repo "$GH_REPO" "$@"
  "$self/koloft" ${GH_ASK_VERB} "$@" </dev/null
}
`

export const ASK_THE_OWNER_FIRST = `if [ -n "$KOLOFT_TAB_ID" ] && [ "$KOLOFT_UTIL" != 1 ] && [ -x "$self/koloft" ] \\
  && [ "$KOLOFT_GH_HANDED_OFF_PID" != "$$" ] && gh_may_need_a_yes "$@"; then
  gh_ask "$@"
  case $? in
    0) ;;
    ${GH_ASK_EXIT_NOT_ALLOWED}) exit 1 ;;
    *) echo "${GH_NOT_ASKED_SO_NOT_RUN}" >&2; exit 1 ;;
  esac
fi
`
