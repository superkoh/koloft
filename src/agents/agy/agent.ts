import type { AgentManifest } from '@core/agent/manifest'
import {
  AGY_ARTIFACT_SIDECAR,
  AGY_LOGS_FOLDER,
  AGY_SCRATCH_FOLDER,
  AGY_UPLOADS_FOLDER
} from './shared/agyBrain'
import { AGY_MODEL_IDS_START_WITH, agyEffortsAModelTakes } from './shared/agyEfforts'
import { AGY_INSTALLER_URL } from './shared/agyInstaller'
import { agyInputBoxDraft, agyRefusedTheCommandLeftInItsBox } from './shared/inputBox'
import { geminiPricing } from './shared/agyPrices'
import { EMPTY_THE_BOX, ESC } from '@shared/lineEditKeys'
import { SLOT_ADDITIONS, SLOT_FILLS } from './prompts/text'

export const agent = {
  id: 'agy',
  name: 'Antigravity',
  productName: 'Antigravity CLI',
  shortProductName: 'Antigravity',
  maker: 'Google',
  command: 'agy',
  // AGY§5
  signInCommand: 'agy',
  // AGY§3
  installCommand: `curl -fsSL ${AGY_INSTALLER_URL} | bash`,
  nodePackageFolderNames: [],
  wordsThatNameMe: {
    anyCase: ['agy', 'antigravity', 'google', 'gemini'],
    wholeWord: [
      'ask_question',
      'run_command',
      'invoke_subagent',
      '--csrf_token',
      '--prompt-interactive',
      '--conversation',
      '--print-timeout'
    ],
    quoted: []
  },
  // AGY§31
  skillPrefix: '/',
  // AGY§31
  skillFolders: {
    inTheWorkspace: { skills: ['.agent/skills', '.agents/skills', '_agents/skills'], commands: [] },
    inTheHome: { skills: ['.gemini/config/skills'], commands: [] }
  },
  // AGY§31
  subagentFolders: ['.agent/agents', '.agents/agents', '_agents/agents'],
  // AGY§32
  memoryFoldersItsFileToolsWrite: [],
  // AGY§13 AGY§14
  questionToolName: 'ask_question',
  // AGY§2 AGY§32
  instructionFileNames: ['AGENTS.md', 'GEMINI.md'],
  // AGY§32
  instructionFolders: [],
  // AGY§5
  trustQuestion: 'Do you trust the contents of this project?',
  // AGY§8
  ownLogFolderNames: [AGY_LOGS_FOLDER],
  tabFilesItsLaterProcessesRead: [],
  // AGY§8 AGY§19
  atTopOfSessionFolder: {
    internalNames: [AGY_LOGS_FOLDER, AGY_UPLOADS_FOLDER],
    internalNameEndings: [AGY_ARTIFACT_SIDECAR],
    foldersMadeEmptyAhead: [AGY_SCRATCH_FOLDER]
  },
  // AGY§9 AGY§25
  envOfItsSessionThatMisleadsWhatStartsInside: {
    named: [],
    startingWith: ['ANTIGRAVITY_', 'KOLOFT_AGY_']
  },
  // AGY§25
  envNameOfItsSessionIdInCommandsItRuns: 'ANTIGRAVITY_CONVERSATION_ID',
  // AGY§21
  normalTaskFamilyEveryAccountHas: 'hydrogen',
  strongestModelFamily: 'carbon',
  // AGY§21
  namedModels: [
    { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', notOnEveryAccount: true },
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon', notOnEveryAccount: true },
    { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' }
  ],
  brandWordStartingItsModelIds: AGY_MODEL_IDS_START_WITH,
  // AGY§21
  modelsSomeAccountsNoLongerList: ['gemini-4-argon', 'gemini-3.8-flash', 'gemini-3.1-pro'],
  // AGY§21
  picksByTaskTier: {
    'very simple': { model: 'hydrogen', effort: 'low' },
    normal: { model: 'neon', effort: 'high' },
    'very hard': { model: 'neon', effort: 'xhigh' }
  },
  // AGY§21
  smallJobModels: {
    smallAndQuick: { model: 'gemini-4-hydrogen', effort: 'low' },
    picksFromAList: { model: 'gemini-4-hydrogen', effort: 'low' }
  },
  ownSettings: {},
  slotFills: SLOT_FILLS,
  slotAdditions: SLOT_ADDITIONS,
  // AGY§23
  inputBoxKeys: {
    clearALeftoverCommand: [],
    makeEnterRunTheTypedText: [],
    backToAnEmptyBox: [ESC, EMPTY_THE_BOX]
  },
  // AGY§13
  howToStopItsBackgroundTasks:
    'Stop them in the Antigravity session (/tasks lists them) to free the resources.',
  // AGY§26
  flagsThatSkipItsPermissionPrompts: ['--dangerously-skip-permissions'],
  flags: {
    // AGY§5
    resumeCanWaitOnAQuestionBeforeAnySign: false,
    // AGY§8
    conversationStartsAtFirstPrompt: true,
    // AGY§15
    pasteKeepsItsLastLineFeeds: false,
    // AGY§15 AGY§16
    passedOnMessageShowsAsFromAnotherSession: false,
    sessionsOfItsKindOnOneMachineTalkWithTheirOwnTool: false,
    // AGY§16
    mightNotTakeAMessageWhileItsTurnRuns: true,
    // AGY§15 AGY§16
    aMessageSentDuringATurnWaitsForATurnOfItsOwn: true,
    // AGY§25
    commandsItRunsCanHaveATerminalOfTheirOwn: true,
    // AGY§25
    runsCommandsInASandboxWhereSudoCannotStart: false,
    // AGY§14
    questionToolTakesNoOptionDescriptions: true,
    // AGY§35
    removesItsWorktreeAsItExits: false,
    turnEndCanComeBeforeItsReplyIsWritten: false,
    // AGY§23
    writesWhatASlashCommandPrintsToItsTranscript: false,
    // AGY§31
    typesASkillOnlyByTheNameInItsFile: true,
    // AGY§31
    refusesATypedSkillMarkedNotUserInvocable: false,
    // AGY§21
    listsTheModelsAnAccountCanRun: true,
    // AGY§21
    marksItsDefaultInItsModelList: false,
    // AGY§14
    aMouseClickCanAnswerItsDialog: false,
    // AGY§29
    itsSessionOnAnotherMachineRunsItsProgramOnThisMacToo: false,
    // AGY§21
    aOneShotRunSometimesAnswersLate: false,
    // AGY§30
    aNewSessionInItsTabGetsNewMcpServersWhileTheOldOnesStayConnected: false,
    // AGY§36
    endsEachTurnAskingWhenTold: true,
    // AGY§37
    asksWhatTheOwnerMustDecideWhenItsTaskSaysTo: true
  },
  pureFunctions: {
    effortsAModelTakes: agyEffortsAModelTakes,
    draftInItsInputBox: agyInputBoxDraft,
    refusedTheCommandLeftInItsBox: agyRefusedTheCommandLeftInItsBox,
    priceOf: geminiPricing
  },
  // AGY§5 AGY§6
  accountKinds: [
    {
      id: 'agy-home',
      keychainServiceSuffix: '-agy-home',
      isASignInFolder: true,
      signsInThroughABrowser: true,
      storesAPastedKeyItself: false,
      takesAnEndpoint: false,
      asksItsFirstRunQuestionsForEachAccount: true,
      isATokenItsSignInPrints: false,
      canHaveAnAllowanceThatFillsAndResets: true
    }
  ]
} as const satisfies AgentManifest
