import type { AgentManifest } from '@core/agent/manifest'
import { CRON_EFFORTS } from '@shared/efforts'
import { EMPTY_THE_BOX, ESC } from '@shared/lineEditKeys'
import { SLOT_ADDITIONS, SLOT_FILLS } from './prompts/text'
import { codexComposerDraft, codexRefusedTheCommandLeftInItsComposer } from './shared/inputBox'
import { codexPriceOf } from './shared/codexPrices'
import { permissionFlags, PERMISSIONS } from './shared/permissions'

// CODEX§21
const CLOSE_PAGER = 'q'

// CODEX§15
const MODEL_EVERY_ACCOUNT_TAKES = 'gpt-6-luna'

export const agent = {
  id: 'codex',
  name: 'Codex',
  productName: 'Codex',
  shortProductName: 'Codex',
  maker: 'OpenAI',
  command: 'codex',
  // CODEX§15
  signInCommand: 'codex login',
  // CODEX§22
  installCommand: 'curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh',
  nodePackageFolderNames: ['codex'],
  wordsThatNameMe: {
    anyCase: ['codex', 'openai', 'gpt'],
    wholeWord: [
      'request_user_input',
      'spawn_agent',
      '--skip-git-repo-check',
      '--ephemeral',
      '--ask-for-approval',
      '--sandbox',
      '--ignore-user-config',
      '--ignore-rules'
    ],
    quoted: []
  },
  // CODEX§17
  skillPrefix: '$',
  // CODEX§17
  skillFolders: {
    inTheWorkspace: { skills: ['.agents/skills', '.codex/skills'], commands: [] },
    inTheHome: { skills: ['.agents/skills'], commands: [] }
  },
  // CODEX§17
  subagentFolders: ['.codex/agents'],
  // CODEX§15
  memoryFoldersItsFileToolsWrite: [],
  questionToolName: 'request_user_input',
  // CODEX§17
  instructionFileNames: ['AGENTS.md'],
  // CODEX§17
  instructionFolders: [],
  // CODEX§11
  trustQuestion: 'Trust this folder?',
  ownLogFolderNames: [],
  tabFilesItsLaterProcessesRead: [],
  atTopOfSessionFolder: { internalNames: [], internalNameEndings: [], foldersMadeEmptyAhead: [] },
  // CODEX§10 CODEX§38
  envOfItsSessionThatMisleadsWhatStartsInside: {
    named: [
      'CODEX_APP_TOOLS_PIPE_PATH',
      'CODEX_INTERNAL_ORIGINATOR_OVERRIDE',
      'CODEX_MCP_NODE_PATH',
      'CODEX_PERMISSION_PROFILE',
      'CODEX_SAGE_BACKFILL_TRACKER_TAB_REUSE',
      'CODEX_THREAD_ID',
      'CODEX_SESSION_ID',
      'CODEX_SHELL',
      'CODEX_CI',
      'KOLOFT_CODEX_SAID',
      'KOLOFT_CODEX_DISCORD_SAID',
      'KOLOFT_CODEX_REPLY_LANGUAGE'
    ],
    startingWith: []
  },
  // CODEX§10
  envNameOfItsSessionIdInCommandsItRuns: 'CODEX_THREAD_ID',
  modelEveryAccountTakes: MODEL_EVERY_ACCOUNT_TAKES,
  strongestModelFamily: 'astra',
  // CODEX§14
  namedModels: [
    { id: 'gpt-6.1-sol', label: 'GPT-6.1-Sol' },
    { id: 'gpt-6-astra', label: 'GPT-6-Astra' },
    { id: 'gpt-6-luna', label: 'GPT-6-Luna' }
  ],
  // CODEX§13 CODEX§14
  earlierDefaultModels: ['gpt-6.1-sol', 'gpt-6.2-sol'],
  // CODEX§14
  brandWordStartingItsModelIds: 'gpt',
  // CODEX§14
  picksByTaskTier: {
    'very simple': { model: 'luna', effort: 'low' },
    normal: { model: 'sol', effort: 'high' },
    'very hard': { model: 'sol', effort: 'max' }
  },
  // CODEX§15
  smallJobModels: {
    smallAndQuick: { model: MODEL_EVERY_ACCOUNT_TAKES, effort: 'low' },
    picksFromAList: { model: 'gpt-6.1-sol', effort: 'low' }
  },
  ownSettings: {},
  slotFills: SLOT_FILLS,
  slotAdditions: SLOT_ADDITIONS,
  // CODEX§21
  inputBoxKeys: {
    clearALeftoverCommand: [EMPTY_THE_BOX],
    makeEnterRunTheTypedText: [ESC],
    backToAnEmptyBox: [ESC, CLOSE_PAGER, EMPTY_THE_BOX]
  },
  howToStopItsBackgroundTasks: 'Stop these tasks in the Codex session to free the resources.',
  // CODEX§11
  flagsThatSkipItsPermissionPrompts: permissionFlags(PERMISSIONS.bypass),
  flags: {
    // CODEX§9
    resumeCanWaitOnAQuestionBeforeAnySign: true,
    conversationStartsAtFirstPrompt: false,
    pasteKeepsItsLastLineFeeds: true,
    // CODEX§17
    passedOnMessageShowsAsFromAnotherSession: false,
    sessionsOfItsKindOnOneMachineTalkWithTheirOwnTool: false,
    // CODEX§17
    mightNotTakeAMessageWhileItsTurnRuns: false,
    // CODEX§17
    aMessageSentDuringATurnWaitsForATurnOfItsOwn: true,
    // CODEX§12
    commandsItRunsCanHaveATerminalOfTheirOwn: true,
    // CODEX§12
    runsCommandsInASandboxWhereSudoCannotStart: true,
    // CODEX§20
    questionToolTakesNoOptionDescriptions: false,
    // CODEX§6
    removesItsWorktreeAsItExits: false,
    turnEndCanComeBeforeItsReplyIsWritten: false,
    // CODEX§21
    writesWhatASlashCommandPrintsToItsTranscript: false,
    // CODEX§17
    typesASkillOnlyByTheNameInItsFile: false,
    // CODEX§17
    refusesATypedSkillMarkedNotUserInvocable: false,
    // CODEX§14
    listsTheModelsAnAccountCanRun: true,
    // CODEX§14
    marksItsDefaultInItsModelList: true,
    // CODEX§20
    aMouseClickCanAnswerItsDialog: false,
    // ADR-0039 CODEX§16
    itsSessionOnAnotherMachineRunsItsProgramOnThisMacToo: true,
    // CODEX§15
    aOneShotRunSometimesAnswersLate: true,
    // CODEX§26
    aNewSessionInItsTabGetsNewMcpServersWhileTheOldOnesStayConnected: true,
    // CODEX§40
    endsEachTurnAskingWhenTold: false,
    // CODEX§41
    asksWhatTheOwnerMustDecideWhenItsTaskSaysTo: false
  },
  pureFunctions: {
    effortsAModelTakes: () => CRON_EFFORTS,
    draftInItsInputBox: codexComposerDraft,
    refusedTheCommandLeftInItsBox: codexRefusedTheCommandLeftInItsComposer,
    priceOf: codexPriceOf
  },
  // CODEX§15
  accountKinds: [
    {
      id: 'codex-home',
      keychainServiceSuffix: '-codex-home',
      isASignInFolder: true,
      signsInThroughABrowser: true,
      storesAPastedKeyItself: true,
      takesAnEndpoint: false,
      asksItsFirstRunQuestionsForEachAccount: false,
      isATokenItsSignInPrints: false,
      canHaveAnAllowanceThatFillsAndResets: true
    }
  ]
} as const satisfies AgentManifest
