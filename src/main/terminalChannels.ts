import type { MainIpc } from '@core/ipc'
import { CH } from '@shared/ipcChannels'
import { parseRemoteKey } from '@shared/remoteKey'
import type { LaunchNotice } from '@shared/pickAgain'
import type {
  BackendId,
  CreateTabOptions,
  CreateTabResult,
  ScreenAnswer,
  TabCreateAnswer,
  UnexpectedExitScreen
} from '@shared/types'
import type { SleepingTabs } from '../plugins/sessions/main/sleepingTabs'
import type { TerminalOutput } from './flowControl'
import type { Host } from './host/host'
import type { OwnerInput } from './ownerInput'
import type { PtyManager } from './ptyManager'
import { ownerTyped, type ResourceGuard } from './resourceGuard'
import { usableSessionScreen } from './windowBounds'

export interface TerminalChannelDeps {
  ptyMgr: Pick<PtyManager, 'create' | 'paste' | 'resize' | 'sessionScreen'>
  terminalOutput: Pick<TerminalOutput, 'ack' | 'attach' | 'keepForAReload' | 'onScreen' | 'stats'>
  sleepers: Pick<SleepingTabs, 'heldPaste' | 'liveTabOf' | 'write'>
  ownerInput: Pick<OwnerInput, 'pasted' | 'typed'>
  guard(): Pick<ResourceGuard, 'free' | 'state'> | undefined
  hostOf(folder: string): Pick<Host, 'shell'>
  ownersLaunch(opts: CreateTabOptions): Promise<CreateTabOptions | { notice: LaunchNotice }>
  mayStartByHand(agent: BackendId, folder?: string): Promise<boolean>
  createSession(opts: CreateTabOptions): Promise<CreateTabResult>
  setupLine(): string | undefined
  typedOnMachine(host: string): void
  copy(text: string): void
  terminalsRunOn(): boolean
  killTab(tabId: string, restarting: boolean): void
  screenAsks: Map<string, (answer: ScreenAnswer) => void>
  logUnexpectedExit(screen: UnexpectedExitScreen): void
}

export function registerTerminalChannels(ipc: MainIpc, deps: TerminalChannelDeps): void {
  const { ptyMgr, terminalOutput, sleepers, ownerInput, guard } = deps
  ipc.handle(CH.terminal.create, async (opts: CreateTabOptions): Promise<TabCreateAnswer> => {
    if (opts.kind !== 'shell') {
      const own = await deps.ownersLaunch(opts)
      if ('notice' in own) return { ok: false, code: 'model', notice: own.notice }
      if (opts.byHand && !(await deps.mayStartByHand(opts.kind, opts.cwd)))
        return { ok: false, code: 'called-off' }
      return deps.createSession(own)
    }
    const requested = typeof opts.cwd === 'string' ? opts.cwd : ''
    const launch = deps.hostOf(requested).shell(requested)
    const handle = ptyMgr.create({
      kind: 'shell',
      koloftShim: true,
      cwd: launch.spawnCwd,
      shownCwd: launch.cwd,
      cols: opts.cols,
      rows: opts.rows,
      setupCommand: deps.setupLine(),
      launchCommand: launch.launchCommand,
      resized: launch.resized,
      shell: launch.shell,
      util: opts.util === true,
      utilMachine: opts.util === true ? parseRemoteKey(requested)?.host : undefined,
      ownerTabId: typeof opts.ownerTabId === 'string' ? opts.ownerTabId : undefined
    })
    if (handle.utilMachine) deps.typedOnMachine(handle.utilMachine)
    if (handle.util) terminalOutput.keepForAReload(handle.id)
    return { ok: true, id: handle.id, cwd: launch.cwd }
  })

  ipc.on(CH.terminal.write, (id: string, data: string) => {
    const live = sleepers.liveTabOf(id)
    if (ownerTyped(data)) void guard()?.free(live)
    ownerInput.typed(id, live, data)
    sleepers.write(id, data)
  })
  ipc.handle(CH.terminal.paste, (id: string, text: string, typedAfter?: string) => {
    const live = sleepers.liveTabOf(id)
    void guard()?.free(live)
    ownerInput.pasted(live, typedAfter)
    if (sleepers.heldPaste(id, text, typedAfter)) return
    return ptyMgr.paste(live, text, typedAfter)
  })
  ipc.handle(CH.machine.free, (tabId: string) => guard()?.free(sleepers.liveTabOf(tabId)) ?? false)
  ipc.handle(CH.machine.now, () => guard()?.state() ?? null)
  ipc.on(CH.terminal.copy, (text: unknown) => {
    if (typeof text === 'string' && text) deps.copy(text)
  })

  ipc.on(CH.terminal.ack, (id: string, ackedUtf16Units: unknown) =>
    terminalOutput.ack(id, ackedUtf16Units)
  )
  ipc.on(CH.terminal.attach, (id: string) => terminalOutput.attach(id))
  ipc.on(CH.terminal.onScreen, (id: unknown, onScreen: unknown) => {
    if (typeof id === 'string' && typeof onScreen === 'boolean')
      terminalOutput.onScreen(id, onScreen)
  })
  ipc.handle(CH.terminal.flowStats, () => terminalOutput.stats())

  ipc.on(CH.terminal.resize, (id: string, cols: number, rows: number, sessionScreen: unknown) => {
    ptyMgr.resize(id, cols, rows)
    const fitted = sessionScreen === true && usableSessionScreen({ cols, rows })
    if (fitted) ptyMgr.sessionScreen = fitted
  })
  ipc.onEvent(CH.terminal.sessionScreen, (e) => {
    e.returnValue = ptyMgr.sessionScreen ?? null
  })
  ipc.on(CH.terminal.kill, (id: string, restarting: unknown) => {
    if (!deps.terminalsRunOn()) deps.killTab(id, restarting === true)
  })

  ipc.on(CH.terminal.screenDone, (answer: unknown) => {
    const a = answer as ScreenAnswer
    if (!a || typeof a.requestId !== 'string') return
    const pending = deps.screenAsks.get(a.requestId)
    if (!pending) return
    deps.screenAsks.delete(a.requestId)
    pending(a)
  })
  ipc.on(CH.terminal.unexpectedExit, (screen: unknown) => {
    const s = screen as UnexpectedExitScreen
    if (!s || typeof s.id !== 'string' || !Array.isArray(s.lines)) return
    deps.logUnexpectedExit({ id: s.id, lines: s.lines.map(String) })
  })
}
