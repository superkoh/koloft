import type { AgentManifest } from '@core/agent/manifest'
import { CRON_EFFORTS } from '@shared/efforts'
import { ESC } from '@shared/lineEditKeys'
import { SLOT_ADDITIONS, SLOT_FILLS } from './prompts/text'
import { inputBoxDraft } from './shared/inputBox'
import { claudePriceOf } from './shared/claudePrices'
import { FOR_KOLOFTS_COPY, WITH_THE_INTERRUPT_HOOK } from './shared/interruptHookSettings'
import { SAY_SETTINGS_FILES_NAMED_BY_JOBS_SH } from './shared/settingsFilesOfStoppedJobs'

export const agent = {
  id: 'claude',
  name: 'Claude',
  productName: 'Claude Code',
  shortProductName: 'Claude Code',
  maker: 'Anthropic',
  command: 'claude',
  // CC§7
  signInCommand: 'claude setup-token',
  nodePackageFolderNames: ['claude-code'],
  wordsThatNameMe: {
    anyCase: ['claude', 'anthropic', 'fable', 'opus', 'sonnet', 'haiku', 'sk-ant'],
    wholeWord: [
      'AskUserQuestion',
      'ExitPlanMode',
      'SendMessage',
      '--permission-mode',
      '--append-system-prompt',
      '--session-id',
      '--setting-sources',
      '--strict-mcp-config',
      '--mcp-config',
      '--no-session-persistence',
      '--fallback-model'
    ],
    quoted: ['oauth', 'custom']
  },
  // CC§9
  skillPrefix: '/',
  // CC§9
  skillFolders: {
    inTheWorkspace: { skills: ['.claude/skills'], commands: ['.claude/commands'] },
    inTheHome: { skills: ['.claude/skills'], commands: ['.claude/commands'] }
  },
  // CC§9
  subagentFolders: ['.claude/agents'],
  // CC§2
  memoryFoldersItsFileToolsWrite: ['.claude/projects/*/memory'],
  questionToolName: 'AskUserQuestion',
  // CC§30
  instructionFileNames: ['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md'],
  // CC§30
  instructionFolders: ['.claude/rules'],
  // CC§9
  trustQuestion: 'Trust this folder?',
  // CC§13
  textItsMessagesCannotHold: '</cross-session-message>',
  ownLogFolderNames: [],
  // CC§5
  tabFilesItsLaterProcessesRead: ['', FOR_KOLOFTS_COPY].flatMap((of) => [
    `${of}.json`,
    `${of}${WITH_THE_INTERRUPT_HOOK}`
  ]),
  shellSayingTabFilesItsJobsStartFromOrFailing: SAY_SETTINGS_FILES_NAMED_BY_JOBS_SH,
  // CC§2
  atTopOfSessionFolder: {
    internalNames: ['tasks'],
    internalNameEndings: [],
    foldersMadeEmptyAhead: []
  },
  // CC§9
  envOfItsSessionThatMisleadsWhatStartsInside: {
    named: ['CLAUDECODE', 'CLAUDE_EFFORT', 'CLAUDE_JOB_DIR', 'CLAUDE_PID', 'AI_AGENT'],
    startingWith: ['CLAUDE_CODE_']
  },
  // CC§9
  envNameOfItsSessionIdInCommandsItRuns: 'CLAUDE_CODE_SESSION_ID',
  // CC§44
  envNamesThatSwitchItsUpdates: [
    'DISABLE_AUTOUPDATER',
    'DISABLE_UPDATES',
    'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
    'FORCE_AUTOUPDATE_PLUGINS'
  ],
  // CC§5
  shellTestThatABackgroundCopyRunsTheCommand: `[ -n "$CLAUDE_JOB_DIR" ] && grep -qE '"(forkParentSessionId|originCwd)"' "$CLAUDE_JOB_DIR/state.json" 2>/dev/null`,
  namedModels: [
    { id: 'opus', label: 'Opus' },
    { id: 'sonnet', label: 'Sonnet' },
    { id: 'haiku', label: 'Haiku' },
    { id: 'fable', label: 'Fable' }
  ],
  brandWordStartingItsModelIds: 'claude',
  // CC§9
  smallJobModels: {
    smallAndQuick: { model: 'haiku' },
    picksFromAList: { model: 'sonnet', effort: 'low' },
    ranksForTheOwner: { model: 'opus', effort: 'low' }
  },
  ownSettings: { fablePriority: { default: true, keptOnReset: true } },
  slotFills: SLOT_FILLS,
  slotAdditions: SLOT_ADDITIONS,
  // CC§12
  inputBoxKeys: {
    clearALeftoverCommand: [],
    makeEnterRunTheTypedText: [ESC],
    backToAnEmptyBox: [ESC]
  },
  // CC§12
  commandWithItsChoiceAfterIt: '/model haiku',
  howToStopItsBackgroundTasks:
    'Stop them in the session (ctrl+b lists background tasks) to free the resources.',
  // CC§9
  flagsThatSkipItsPermissionPrompts: ['--dangerously-skip-permissions'],
  flags: {
    resumeCanWaitOnAQuestionBeforeAnySign: false,
    conversationStartsAtFirstPrompt: false,
    pasteKeepsItsLastLineFeeds: true,
    // CC§13
    passedOnMessageShowsAsFromAnotherSession: true,
    // CC§13
    sessionsOfItsKindOnOneMachineTalkWithTheirOwnTool: true,
    // CC§13
    mightNotTakeAMessageWhileItsTurnRuns: false,
    // CC§14
    aMessageKoloftCannotSeeMayRunAfterANo: true,
    // PLATFORM§58
    commandsItRunsCanHaveATerminalOfTheirOwn: false,
    // PLATFORM§58
    runsCommandsInASandboxWhereSudoCannotStart: false,
    asksBeforeEvenAPlainCommandWhenItMayEditFiles: false,
    // CC§14
    questionToolTakesNoOptionDescriptions: false,
    // CC§4
    removesItsWorktreeAsItExits: true,
    // CC§2
    turnEndCanComeBeforeItsReplyIsWritten: true,
    // CC§2
    writesWhatASlashCommandPrintsToItsTranscript: true,
    // CC§9
    typesASkillOnlyByTheNameInItsFile: false,
    // CC§20
    refusesATypedSkillMarkedNotUserInvocable: true,
    // CC§31
    listsTheModelsAnAccountCanRun: false,
    // CC§14
    aMouseClickCanAnswerItsDialog: true,
    itsSessionOnAnotherMachineRunsItsProgramOnThisMacToo: false,
    itsTabOnAnotherMachineOpensOnlyOnceItsSettingsThereAreRead: false,
    // CC§9
    aOneShotRunSometimesAnswersLate: false,
    // CC§32
    aNewSessionInItsTabGetsNewMcpServersWhileTheOldOnesStayConnected: false,
    // CC§37
    endsEachTurnAskingWhenTold: true,
    // CC§38
    asksWhatTheOwnerMustDecideWhenItsTaskSaysTo: true,
    exitsAsIfThePersonQuitWhenKilled: false
  },
  pureFunctions: {
    effortsAModelTakes: () => CRON_EFFORTS,
    draftInItsInputBox: inputBoxDraft,
    // CC§12
    refusedTheCommandLeftInItsBox: () => false,
    priceOf: claudePriceOf
  },
  // CC§7 CC§10
  accountKinds: [
    {
      id: 'oauth',
      keychainServiceSuffix: '-claude-oauth',
      isASignInFolder: false,
      signsInThroughABrowser: true,
      storesAPastedKeyItself: false,
      takesAnEndpoint: false,
      asksItsFirstRunQuestionsForEachAccount: false,
      isATokenItsSignInPrints: true,
      canHaveAnAllowanceThatFillsAndResets: true
    },
    {
      id: 'apikey',
      keychainServiceSuffix: '-anthropic-api',
      isASignInFolder: false,
      signsInThroughABrowser: false,
      storesAPastedKeyItself: false,
      takesAnEndpoint: false,
      asksItsFirstRunQuestionsForEachAccount: false,
      isATokenItsSignInPrints: false,
      canHaveAnAllowanceThatFillsAndResets: false
    },
    {
      id: 'custom',
      keychainServiceSuffix: '-custom-endpoint',
      isASignInFolder: false,
      signsInThroughABrowser: false,
      storesAPastedKeyItself: false,
      takesAnEndpoint: true,
      asksItsFirstRunQuestionsForEachAccount: false,
      isATokenItsSignInPrints: false,
      canHaveAnAllowanceThatFillsAndResets: false
    }
  ]
} as const satisfies AgentManifest
