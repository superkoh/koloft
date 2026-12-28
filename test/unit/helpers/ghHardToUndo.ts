export const THE_VALUE = 'hunter2'
export const REPO_OF_THE_FOLDER = 'acme/app'
const YOUR_ACCOUNT = 'your GitHub account'
const ACME = 'the acme organization'
const REPO_42 = 'the repository with GitHub id 42'

export interface AskedCommand {
  words: string[]
  dialogNames: string
  target?: string
}

const asked = (words: string[], dialogNames: string, target?: string): AskedCommand => ({
  words,
  dialogNames,
  target
})

const inTheFolder = (words: string[], dialogNames: string): AskedCommand =>
  asked(words, dialogNames, REPO_OF_THE_FOLDER)

const api = (words: string, dialogNames: string, target?: string): AskedCommand =>
  asked(['api', ...words.split(' ')], dialogNames, target)

const DELETE_ISSUE = 'mutation{deleteIssue(input:{issueId:"I_kw1"}){clientMutationId}}'
const DELETE_PROJECT = `mutation {
  deleteProjectV2 (input: {projectId: "PVT_kw1"}) { clientMutationId }
}`
const DELETE_ISSUE_BY_VARIABLE =
  'mutation($id:ID!){deleteIssue(input:{issueId:$id}){clientMutationId}}'

export const ASKED_COMMANDS: AskedCommand[] = [
  asked(['repo', 'delete', 'o/r', '--yes'], 'delete repository', 'o/r'),
  asked(['repo', 'delete', '--yes', 'o/r'], 'delete repository', 'o/r'),
  inTheFolder(['repo', 'delete'], 'delete repository'),
  asked(['repo', 'edit', 'o/r', '--visibility', 'private'], 'repository private', 'o/r'),
  asked(['repo', 'edit', '--visibility=public', 'o/r'], 'repository public', 'o/r'),
  asked(
    ['repo', 'edit', '-h', 'https://example.com', 'o/r', '--visibility', 'public'],
    'repository public',
    'o/r'
  ),
  asked(['--visibility=public', 'repo', 'edit', 'o/r'], 'repository public', 'o/r'),
  inTheFolder(
    ['repo', 'edit', '--accept-visibility-change-consequences', '--visibility', 'private'],
    'repository private'
  ),

  inTheFolder(['secret', 'set', 'NPM_TOKEN'], 'set secret NPM_TOKEN'),
  inTheFolder(['secret', 'set', '-b', THE_VALUE, 'NPM_TOKEN'], 'set secret NPM_TOKEN'),
  asked(
    ['secret', 'set', 'NPM_TOKEN', '--body', THE_VALUE, '-R', 'o/r'],
    'set secret NPM_TOKEN',
    'o/r'
  ),
  asked(['secret', 'set', 'NPM_TOKEN', `-b${THE_VALUE}`, '-Ro/r'], 'set secret NPM_TOKEN', 'o/r'),
  asked(['-R', 'o/r', 'secret', 'set', 'NPM_TOKEN'], 'set secret NPM_TOKEN', 'o/r'),
  asked(['-Ro/r', 'secret', 'set', 'NPM_TOKEN'], 'set secret NPM_TOKEN', 'o/r'),
  asked(['--repo', 'o/r', 'secret', 'set', 'NPM_TOKEN'], 'set secret NPM_TOKEN', 'o/r'),
  asked(['--repo=o/r', 'secret', 'set', 'NPM_TOKEN'], 'set secret NPM_TOKEN', 'o/r'),
  asked(['secret', '-R', 'o/r', 'set', 'NPM_TOKEN'], 'set secret NPM_TOKEN', 'o/r'),
  inTheFolder(
    ['secret', 'set', 'NPM_TOKEN', '--env', 'production'],
    'set secret NPM_TOKEN environment production'
  ),
  asked(['secret', 'set', 'NPM_TOKEN', '--org', 'acme'], 'set secret NPM_TOKEN', ACME),
  asked(['secret', 'set', '-oacme', 'NPM_TOKEN'], 'set secret NPM_TOKEN', ACME),
  asked(['secret', '--org', 'acme', 'delete', 'NPM_TOKEN'], 'delete secret NPM_TOKEN', ACME),
  asked(['secret', 'set', 'NPM_TOKEN', '--user'], 'set secret NPM_TOKEN', YOUR_ACCOUNT),
  asked(['secret', 'set', 'NPM_TOKEN', '-ub', THE_VALUE], 'set secret NPM_TOKEN', YOUR_ACCOUNT),
  inTheFolder(['secret', 'set', '-f', '.env'], 'set secrets .env'),
  inTheFolder(['secret', 'set', '--env-file=.env'], 'set secrets .env'),
  inTheFolder(['secret', 'delete', 'NPM_TOKEN'], 'delete secret NPM_TOKEN'),
  inTheFolder(['secret', 'remove', 'NPM_TOKEN'], 'delete secret NPM_TOKEN'),
  inTheFolder(['secret', 'delete', '--app', 'dependabot', 'NPM_TOKEN'], 'delete secret NPM_TOKEN'),
  asked(['secret', 'delete', 'NPM_TOKEN', '-u'], 'delete secret NPM_TOKEN', YOUR_ACCOUNT),
  inTheFolder(['variable', 'set', 'REGION', '--body', THE_VALUE], 'set variable REGION'),
  inTheFolder(
    ['variable', 'set', 'REGION', `--body=${THE_VALUE}`, '-e', 'staging'],
    'set variable REGION environment staging'
  ),
  asked(['variable', 'delete', 'REGION', '--org=acme'], 'delete variable REGION', ACME),
  asked(['variable', 'remove', 'REGION', '-R=o/r'], 'delete variable REGION', 'o/r'),

  asked(['ssh-key', 'add', 'key.pub', '--title', 'laptop'], 'add SSH key laptop', YOUR_ACCOUNT),
  asked(['ssh-key', 'add', 'key.pub'], 'add SSH key key.pub', YOUR_ACCOUNT),
  asked(['ssh-key', 'delete', '123', '-y'], 'delete SSH key 123', YOUR_ACCOUNT),
  asked(['gpg-key', 'add', 'key.asc'], 'add GPG key key.asc', YOUR_ACCOUNT),
  asked(['gpg-key', 'delete', 'ABCD1234', '--yes'], 'delete GPG key ABCD1234', YOUR_ACCOUNT),
  inTheFolder(['repo', 'deploy-key', 'add', 'key.pub', '-w', '-t', 'ci'], 'add deploy key ci'),
  asked(['repo', 'deploy-key', 'delete', '77', '-R', 'o/r'], 'delete deploy key 77', 'o/r'),
  asked(['repo', '-R', 'o/r', 'deploy-key', 'delete', '77'], 'delete deploy key 77', 'o/r'),

  inTheFolder(['issue', 'delete', '12', '--yes'], 'delete issue #12'),
  inTheFolder(['issue', 'delete', '#12'], 'delete issue #12'),
  asked(['issue', 'delete', '-yR', 'o/r', '12'], 'delete issue #12', 'o/r'),
  asked(['issue', 'delete', 'https://github.com/o/r/issues/12'], 'delete issue #12', 'o/r'),
  inTheFolder(['release', 'delete', 'v1.2.0', '--cleanup-tag', '-y'], 'delete release v1.2.0'),
  asked(
    ['release', 'delete-asset', 'v1.2.0', 'app.dmg', '-R', 'o/r'],
    'delete file app.dmg release v1.2.0',
    'o/r'
  ),
  asked(['project', 'delete', '3', '--owner', 'acme'], 'delete project 3', 'acme'),
  asked(['project', 'delete', '3', '--owner=@me'], 'delete project 3', YOUR_ACCOUNT),
  asked(['project', 'delete', '3'], 'delete project 3', YOUR_ACCOUNT),

  api('-X DELETE repos/o/r', 'delete repository', 'o/r'),
  api('-XDELETE repos/o/r', 'delete repository', 'o/r'),
  api('-X=DELETE repos/o/r', 'delete repository', 'o/r'),
  api('-iXDELETE repos/o/r', 'delete repository', 'o/r'),
  api('repos/o/r --method DELETE --silent', 'delete repository', 'o/r'),
  api('--method=DELETE /repos/o/r', 'delete repository', 'o/r'),
  api('--method delete repos/o/r', 'delete repository', 'o/r'),
  asked(['--method=DELETE', 'api', 'repos/o/r'], 'delete repository', 'o/r'),
  api('-X DELETE https://api.github.com/repos/o/r', 'delete repository', 'o/r'),
  api('-X DELETE repos/{owner}/{repo}', 'delete repository', REPO_OF_THE_FOLDER),
  api('-X DELETE repos/:owner/:repo', 'delete repository', REPO_OF_THE_FOLDER),
  api('-X PATCH repos/o/r -f private=true', 'repository private', 'o/r'),
  api('-X PATCH repos/o/r -fprivate=true', 'repository private', 'o/r'),
  api('-X PATCH repos/o/r -F private=false', 'repository public', 'o/r'),
  api('-X PATCH repos/o/r -f=private=false', 'repository public', 'o/r'),
  api('--field=private=true repos/o/r --method=PATCH', 'repository private', 'o/r'),
  api('-X PATCH repos/o/r --raw-field visibility=public', 'repository public', 'o/r'),
  api(
    `-X PUT repos/o/r/actions/secrets/NPM_TOKEN -f encrypted_value=${THE_VALUE} -f key_id=1`,
    'set secret NPM_TOKEN',
    'o/r'
  ),
  api('-X DELETE repos/o/r/actions/secrets/NPM_TOKEN', 'delete secret NPM_TOKEN', 'o/r'),
  api('-X DELETE repos/o/r/dependabot/secrets/NPM_TOKEN', 'delete secret NPM_TOKEN', 'o/r'),
  api('-X DELETE orgs/acme/actions/secrets/NPM_TOKEN', 'delete secret NPM_TOKEN', ACME),
  api('-X DELETE user/codespaces/secrets/NPM_TOKEN', 'delete secret NPM_TOKEN', YOUR_ACCOUNT),
  api(
    '-X DELETE repos/o/r/environments/production/secrets/NPM_TOKEN',
    'delete secret NPM_TOKEN environment production',
    'o/r'
  ),
  api('-X DELETE repositories/42', 'delete repository', REPO_42),
  api('-X PATCH repositories/42 -F private=true', 'repository private', REPO_42),
  api('-X DELETE repositories/42/keys/77', 'delete deploy key 77', REPO_42),
  api('-X DELETE repositories/42/releases/5', 'delete release 5', REPO_42),
  api(
    '-X DELETE repositories/42/environments/production/secrets/NPM_TOKEN',
    'delete secret NPM_TOKEN environment production',
    REPO_42
  ),
  api(
    `repos/o/r/actions/variables -f name=REGION -f value=${THE_VALUE}`,
    'set variable REGION',
    'o/r'
  ),
  api(
    `-X PATCH orgs/acme/actions/variables/REGION -F value=${THE_VALUE}`,
    'set variable REGION',
    ACME
  ),
  api(
    '-X DELETE repos/o/r/environments/staging/variables/REGION',
    'delete variable REGION environment staging',
    'o/r'
  ),
  api('user/keys -f title=laptop -f key=AAAA', 'add SSH key', YOUR_ACCOUNT),
  api('-X DELETE user/keys/123', 'delete SSH key 123', YOUR_ACCOUNT),
  api('-X DELETE user/ssh_signing_keys/123', 'delete SSH key 123', YOUR_ACCOUNT),
  api('-X DELETE user/gpg_keys/9', 'delete GPG key 9', YOUR_ACCOUNT),
  api('repos/o/r/keys -f title=ci -f key=AAAA', 'add deploy key', 'o/r'),
  api('-X DELETE repos/o/r/keys/77', 'delete deploy key 77', 'o/r'),
  api('-X DELETE repos/o/r/releases/5', 'delete release 5', 'o/r'),
  api('-X DELETE repos/o/r/releases/assets/9', 'delete release file 9', 'o/r'),
  asked(['api', 'graphql', '-f', `query=${DELETE_ISSUE}`], 'delete issue', 'GitHub id I_kw1'),
  asked(['api', 'graphql', `-f=query=${DELETE_ISSUE}`], 'delete issue', 'GitHub id I_kw1'),
  asked(
    ['api', 'graphql', `--raw-field=query=${DELETE_PROJECT}`],
    'delete project',
    'GitHub id PVT_kw1'
  ),
  asked(
    ['api', 'graphql', '-F', 'id=I_kw1', '-f', `query=${DELETE_ISSUE_BY_VARIABLE}`],
    'delete issue',
    'named in a variable of the query'
  )
]

const TALKS_ABOUT_IT = 'Please delete the keys, then set private=true and rotate the secret'

export const NEVER_ASKED_COMMANDS: string[][] = [
  ['pr', 'create', '--title', 'x', '--body', TALKS_ABOUT_IT],
  ['pr', 'edit', '5', '--add-label', 'secret'],
  ['pr', 'merge', '5', '--squash', '--delete-branch'],
  ['pr', 'close', '5'],
  ['pr', 'comment', '5', '--body', TALKS_ABOUT_IT],
  ['pr', 'view', '5', '--json', 'state'],
  ['issue', 'create', '-t', 'x', '-b', TALKS_ABOUT_IT],
  ['issue', 'edit', '5', '--remove-label', 'bug'],
  ['issue', 'close', '5'],
  ['issue', 'comment', '5', '--body', TALKS_ABOUT_IT],
  ['issue', 'comment', '5', '--body', 'delete'],
  ['issue', 'list', '--search', 'delete'],
  ['issue', 'create', '--title', 'add', '--body', 'x'],
  ['-R', 'o/r', 'issue', 'list', '--search', 'private=true'],
  ['label', 'delete', 'bug', '--yes'],
  ['release', 'create', 'v1.2.0', 'app.dmg', '--notes', TALKS_ABOUT_IT],
  ['release', 'edit', 'v1.2.0', '--draft=false'],
  ['release', 'upload', 'v1.2.0', 'app.dmg', '--clobber'],
  ['run', 'rerun', '7', '--failed'],
  ['run', 'delete', '7'],
  ['workflow', 'run', 'ci.yml'],
  ['repo', 'rename', 'new-name', '--yes'],
  ['repo', 'archive', 'o/r', '--yes'],
  ['repo', 'create', 'o/r', '--public'],
  ['repo', 'edit', '--description', 'x', '--delete-branch-on-merge'],
  ['repo', 'edit', 'o/r', '--description', 'delete'],
  ['repo', 'view', 'o/r', '--json', 'visibility'],
  ['repo', 'list', '--visibility=public'],
  ['repo', 'deploy-key', 'list'],
  ['secret', 'list', '--env', 'production'],
  ['variable', 'get', 'REGION'],
  ['ssh-key', 'list'],
  ['project', 'item-delete', '3', '--id', 'PVTI_1'],
  ['gist', 'delete', 'abc'],
  ['search', 'issues', 'secret', 'set'],
  ['repo', 'delete', '--help'],
  ['repo', 'delete', '-h'],
  ['secret', 'set', '-h'],
  ['secret', 'set', '--help'],
  ['api', '-X', 'DELETE', 'repos/o/r', '--help'],
  ['api', '-h', '-X', 'DELETE', 'repos/o/r'],
  ['--version'],
  [],
  ['api', 'repos/o/r'],
  ['api', 'repos/o/r/actions/secrets/NPM_TOKEN'],
  ['api', '-X', 'HEAD', 'repos/o/r/actions/variables/REGION'],
  ['api', 'repos/o/r/keys', '--paginate', '-q', '.[].title'],
  ['api', '-X', 'GET', 'repos/o/r', '-f', 'private=true'],
  ['api', 'repos/o/r/issues/5/comments', '-f', `body=${TALKS_ABOUT_IT}`],
  ['api', 'repos/o/r/issues/5/comments', '-f', 'body=private=true'],
  ['api', '-X', 'PATCH', 'repos/o/r/issues/5', '-f', 'state=closed'],
  ['api', '-X', 'DELETE', 'repos/o/r/git/refs/heads/fix'],
  ['api', '-X', 'DELETE', 'repos/o/r/git/refs/heads/keys'],
  ['api', '-X', 'DELETE', 'repos/o/r/issues/5/labels/keys'],
  ['api', '-X', 'PUT', 'repos/o/r/contents/src/keys/a.ts', '-f', 'content=eA==', '-f', 'message=x'],
  ['api', '-X', 'PATCH', 'repos/o/r', '-f', 'name=new-name'],
  ['api', '-X', 'PATCH', 'repos/o/r', '-F', 'archived=true'],
  ['api', 'repos/o/r/releases', '-f', 'tag_name=v1.2.0'],
  ['api', '-X', 'PATCH', 'repos/o/r/releases/5', '-F', 'draft=false'],
  ['api', '-X', 'PATCH', 'repos/o/r', '--input', 'body.json'],
  ['api', '-X', 'PATCH', 'repos/o/r', '--input', '-'],
  ['api', 'graphql', '--input', 'body.json'],
  ['api', 'graphql', '-F', 'query=@delete.graphql'],
  ['api', 'graphql', '-f', 'query={viewer{login}}'],
  [
    'api',
    'graphql',
    '-f',
    'query=mutation($b:String!){addComment(input:{subjectId:"I_1",body:$b}){clientMutationId}}',
    '-f',
    'b=deleteIssue(x)'
  ]
]
