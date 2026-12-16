import type { AgentManifest } from '@core/agent/manifest'
import { CRON_EFFORTS } from '@shared/efforts'
import { ESC } from '@shared/lineEditKeys'
import { SLOT_ADDITIONS, SLOT_FILLS } from './prompts/text'
import { inputBoxDraft } from './shared/inputBox'
import { claudePriceOf } from './shared/claudePrices'

// CC§9
const MODEL_EVERY_ACCOUNT_TAKES = 'haiku'

export const agent = {
  id: 'claude',
  name: 'Claude',
  productName: 'Claude Code',
  shortProductName: 'Claude Code',
  maker: 'Anthropic',
  command: 'claude',
  // CC§7
  signInCommand: 'claude setup-token',
  // CC§10
  installCommand: 'curl -fsSL https://claude.ai/install.sh | bash',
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
  trustQuestion: 'Quick safety check: Is this a project you created or one you trust?',
  // CC§13
  textItsMessagesCannotHold: '</cross-session-message>',
  ownLogFolderNames: [],
  // CC§5
  tabFilesItsLaterProcessesRead: ['.json'],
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
  modelEveryAccountTakes: MODEL_EVERY_ACCOUNT_TAKES,
  strongestModelFamily: 'fable',
  namedModels: [
    { id: 'opus', label: 'Opus' },
    { id: 'sonnet', label: 'Sonnet' },
    { id: 'haiku', label: 'Haiku' },
    { id: 'fable', label: 'Fable' }
  ],
  brandWordStartingItsModelIds: 'claude',
  picksByTaskTier: {
    'very simple': { model: 'sonnet', effort: 'low' },
    normal: { model: 'opus', effort: 'high' },
    'very hard': { model: 'opus', effort: 'max' }
  },
  pickEveryAccountRunsBelowItsCostlierOwnDefault: { model: 'opus', effort: 'high' },
  // CC§9
  smallJobModels: {
    smallAndQuick: { model: MODEL_EVERY_ACCOUNT_TAKES },
    picksFromAList: { model: 'sonnet', effort: 'low' }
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
    // CC§13
    aMessageSentDuringATurnWaitsForATurnOfItsOwn: false,
    // PLATFORM§58
    commandsItRunsCanHaveATerminalOfTheirOwn: false,
    // PLATFORM§58
    runsCommandsInASandboxWhereSudoCannotStart: false,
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
    // CC§31
    marksItsDefaultInItsModelList: false,
    // CC§14
    aMouseClickCanAnswerItsDialog: true,
    itsSessionOnAnotherMachineRunsItsProgramOnThisMacToo: false,
    // CC§9
    aOneShotRunSometimesAnswersLate: false,
    // CC§32
    aNewSessionInItsTabGetsNewMcpServersWhileTheOldOnesStayConnected: false,
    // CC§37
    endsEachTurnAskingWhenTold: true,
    // CC§38
    asksWhatTheOwnerMustDecideWhenItsTaskSaysTo: true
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
