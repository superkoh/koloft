// ADR-0054
import type { CronEffort } from '@shared/efforts'
import type { PriceList } from '@shared/pricing'
import type { ModelAndEffort } from '../assistModels'
import type { SettingKey } from '../settings'

export interface AgentWords {
  anyCase: readonly string[]
  wholeWord: readonly string[]
  quoted: readonly string[]
}

export interface AtTopOfSessionFolder {
  internalNames: readonly string[]
  internalNameEndings: readonly string[]
  foldersMadeEmptyAhead: readonly string[]
}

export interface EnvNames {
  named: readonly string[]
  startingWith: readonly string[]
}

export interface NamedModel {
  id: string
  label: string
  notOnEveryAccount?: true
}

export const TASK_TIERS = ['very simple', 'normal', 'very hard'] as const
export type TaskTier = (typeof TASK_TIERS)[number]

export interface ModelPick {
  model: string
  effort: CronEffort
}

export type OwnSetting = Pick<SettingKey<boolean>, 'default' | 'keptOnReset'>

export interface AgentFlags {
  resumeCanWaitOnAQuestionBeforeAnySign: boolean
  conversationStartsAtFirstPrompt: boolean
  pasteKeepsItsLastLineFeeds: boolean
  passedOnMessageShowsAsFromAnotherSession: boolean
  sessionsOfItsKindOnOneMachineTalkWithTheirOwnTool: boolean
  mightNotTakeAMessageWhileItsTurnRuns: boolean
  aMessageSentDuringATurnWaitsForATurnOfItsOwn: boolean
  commandsItRunsCanHaveATerminalOfTheirOwn: boolean
  runsCommandsInASandboxWhereSudoCannotStart: boolean
  questionToolTakesNoOptionDescriptions: boolean
  removesItsWorktreeAsItExits: boolean
  turnEndCanComeBeforeItsReplyIsWritten: boolean
  writesWhatASlashCommandPrintsToItsTranscript: boolean
  typesASkillOnlyByTheNameInItsFile: boolean
  refusesATypedSkillMarkedNotUserInvocable: boolean
  listsTheModelsAnAccountCanRun: boolean
  marksItsDefaultInItsModelList: boolean
  aMouseClickCanAnswerItsDialog: boolean
  itsSessionOnAnotherMachineRunsItsProgramOnThisMacToo: boolean
  aOneShotRunSometimesAnswersLate: boolean
  aNewSessionInItsTabGetsNewMcpServersWhileTheOldOnesStayConnected: boolean
  endsEachTurnAskingWhenTold: boolean
  asksWhatTheOwnerMustDecideWhenItsTaskSaysTo: boolean
}

export interface SkillFolderNames {
  skills: readonly string[]
  commands: readonly string[]
}

export interface SkillFolders {
  inTheWorkspace: SkillFolderNames
  inTheHome: SkillFolderNames
}

export interface InputBoxKeys {
  clearALeftoverCommand: readonly string[]
  makeEnterRunTheTypedText: readonly string[]
  backToAnEmptyBox: readonly string[]
}

export type SmallJobKind = 'smallAndQuick' | 'picksFromAList'

export interface AgentPureFunctions {
  effortsAModelTakes(model: string | undefined): readonly CronEffort[]
  draftInItsInputBox(screen: string[]): string | undefined
  refusedTheCommandLeftInItsBox(screen: string[], typed: string): boolean
  priceOf: PriceList
}

export interface AccountKindFacts {
  id: string
  keychainServiceSuffix: string
  isASignInFolder: boolean
  signsInThroughABrowser: boolean
  storesAPastedKeyItself: boolean
  takesAnEndpoint: boolean
  asksItsFirstRunQuestionsForEachAccount: boolean
  isATokenItsSignInPrints: boolean
  canHaveAnAllowanceThatFillsAndResets: boolean
}

export interface AgentManifest {
  id: string
  name: string
  productName: string
  shortProductName: string
  maker: string
  command: string
  signInCommand: string
  installCommand: string
  nodePackageFolderNames: readonly string[]
  wordsThatNameMe: AgentWords
  skillPrefix: string
  skillFolders: SkillFolders
  subagentFolders: readonly string[]
  memoryFoldersItsFileToolsWrite: readonly string[]
  questionToolName: string
  instructionFileNames: readonly string[]
  instructionFolders: readonly string[]
  trustQuestion: string
  textItsMessagesCannotHold?: string
  ownLogFolderNames: readonly string[]
  tabFilesItsLaterProcessesRead: readonly string[]
  atTopOfSessionFolder: AtTopOfSessionFolder
  envOfItsSessionThatMisleadsWhatStartsInside: EnvNames
  envNameOfItsSessionIdInCommandsItRuns: string
  modelEveryAccountTakes?: string
  normalTaskFamilyEveryAccountHas?: string
  strongestModelFamily: string
  namedModels: readonly NamedModel[]
  brandWordStartingItsModelIds: string
  modelsSomeAccountsNoLongerList?: readonly string[]
  earlierDefaultModels?: readonly string[]
  picksByTaskTier: Readonly<Record<TaskTier, ModelPick>>
  pickEveryAccountRunsBelowItsCostlierOwnDefault?: ModelPick
  smallJobModels: Readonly<Record<SmallJobKind, ModelAndEffort>>
  ownSettings: Readonly<Record<string, OwnSetting>>
  slotFills: Readonly<Record<string, string>>
  slotAdditions: Readonly<Record<string, string>>
  inputBoxKeys: InputBoxKeys
  commandWithItsChoiceAfterIt?: string
  howToStopItsBackgroundTasks: string
  flagsThatSkipItsPermissionPrompts: readonly string[]
  flags: AgentFlags
  pureFunctions: AgentPureFunctions
  accountKinds: readonly AccountKindFacts[]
}
