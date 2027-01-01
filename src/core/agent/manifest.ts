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
}

export type OwnSetting = Pick<SettingKey<boolean>, 'default' | 'keptOnReset'>

export interface AgentFlags {
  resumeCanWaitOnAQuestionBeforeAnySign: boolean
  conversationStartsAtFirstPrompt: boolean
  pasteKeepsItsLastLineFeeds: boolean
  passedOnMessageShowsAsFromAnotherSession: boolean
  sessionsOfItsKindOnOneMachineTalkWithTheirOwnTool: boolean
  mightNotTakeAMessageWhileItsTurnRuns: boolean
  aMessageKoloftCannotSeeMayRunAfterANo: boolean
  commandsItRunsCanHaveATerminalOfTheirOwn: boolean
  runsCommandsInASandboxWhereSudoCannotStart: boolean
  asksBeforeEvenAPlainCommandWhenItMayEditFiles: boolean
  questionToolTakesNoOptionDescriptions: boolean
  removesItsWorktreeAsItExits: boolean
  turnEndCanComeBeforeItsReplyIsWritten: boolean
  writesWhatASlashCommandPrintsToItsTranscript: boolean
  typesASkillOnlyByTheNameInItsFile: boolean
  refusesATypedSkillMarkedNotUserInvocable: boolean
  listsTheModelsAnAccountCanRun: boolean
  aMouseClickCanAnswerItsDialog: boolean
  itsSessionOnAnotherMachineRunsItsProgramOnThisMacToo: boolean
  itsTabOnAnotherMachineOpensOnlyOnceItsSettingsThereAreRead: boolean
  aOneShotRunSometimesAnswersLate: boolean
  aNewSessionInItsTabGetsNewMcpServersWhileTheOldOnesStayConnected: boolean
  endsEachTurnAskingWhenTold: boolean
  asksWhatTheOwnerMustDecideWhenItsTaskSaysTo: boolean
  exitsAsIfThePersonQuitWhenKilled: boolean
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

export interface ReportPage {
  title: string
  rowsByField: ReadonlyMap<string, string>
  cutOffByTheWindow: boolean
}

export interface ReportInPages {
  openedBy: string
  nextPageKey: string
  closeKey: string
  pageOn(screen: string[]): ReportPage | undefined
}

export type SmallJobKind = 'smallAndQuick' | 'picksFromAList' | 'ranksForTheOwner'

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
  shellSayingTabFilesItsJobsStartFromOrFailing: string
  atTopOfSessionFolder: AtTopOfSessionFolder
  envOfItsSessionThatMisleadsWhatStartsInside: EnvNames
  envNameOfItsSessionIdInCommandsItRuns: string
  envNamesThatSwitchItsUpdates: readonly string[]
  shellTestThatABackgroundCopyRunsTheCommand: string
  namedModels: readonly NamedModel[]
  brandWordStartingItsModelIds: string
  smallJobModels: Readonly<Record<SmallJobKind, ModelAndEffort>>
  ownSettings: Readonly<Record<string, OwnSetting>>
  slotFills: Readonly<Record<string, string>>
  slotAdditions: Readonly<Record<string, string>>
  inputBoxKeys: InputBoxKeys
  commandWithItsChoiceAfterIt?: string
  reportInPages?: ReportInPages
  howToStopItsBackgroundTasks: string
  flagsThatSkipItsPermissionPrompts: readonly string[]
  flags: AgentFlags
  pureFunctions: AgentPureFunctions
  accountKinds: readonly AccountKindFacts[]
}
