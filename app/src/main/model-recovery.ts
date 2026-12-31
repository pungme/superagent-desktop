import type {
  AgentBackend,
  AgentImage,
  AgentStartOptions,
  SessionContext,
  SessionHost
} from './agent-backend'
import {
  friendlyFailure,
  isNetworkFailure,
  isSilentFailure
} from '../shared/network-failure'
import { isModelFailure } from '../shared/model-failure'
import { authFailureIn } from '../shared/auth-expired'
import { apiReachable } from './net-probe'

let probe: () => Promise<boolean> = apiReachable
/** Tests replace the reachability check. */
export function setReachabilityProbe(fn: () => Promise<boolean>): void {
  probe = fn
}

/** Seconds between reachability checks while offline: 2, 4, 8, 16, then every 30. */
export function offlineProbeMs(checks: number): number {
  return Math.min(30_000, 2000 * 2 ** Math.min(Math.max(0, checks), 4))
}

/** The text of an assistant event when all it says is the CLI's network error line. */
function networkLine(event: Record<string, unknown>): string | null {
  if (event.type !== 'assistant') return null
  const content = (event.message as { content?: { type?: string; text?: string }[] } | undefined)
    ?.content
  if (!Array.isArray(content) || content.length === 0) return null
  if (!content.every((part) => part.type === 'text')) return null
  const text = content.map((part) => part.text ?? '').join('')
  return isNetworkFailure(text) ? text : null
}

/**
 * The result of a turn we cut ourselves: over, its usage kept, never an error. `is_error` is left
 * out, so it is neither a failure nor proof that the account works.
 */
export const quietEnd = (event: Record<string, unknown>): Record<string, unknown> => ({
  ...event,
  subtype: 'success',
  is_error: undefined,
  errors: undefined,
  result: 'interrupted',
  interrupted: true
})

/** The CLI has no such conversation (its history file is gone): resuming it can never work. */
export function isMissingConversation(reason: unknown): boolean {
  return typeof reason === 'string' && /no conversation found/i.test(reason)
}

/** Failed starts in a row with nothing to answer, after which the process stays down. */
const IDLE_RETRIES = 5
const TRANSPORT_RETRIES = 5
/** Any other failure while somebody waits: about three minutes with the delays, room for an overloaded provider. */
const OTHER_RETRIES = 10
/**
 * The most the runs of one request may wait on the model together before recovery pauses, whatever the failure:
 * counting runs alone took half an hour with slow ones (a CLI run waits out its own limits, claude/retry-policy.ts).
 */
export const FAILED_MAX_MS = 5 * 60_000
/**
 * Claude's own program tries a silent connection again by itself, up to five times five minutes: a Conductor stood
 * still for 17 minutes (2026-12-30) before it gave up. One that says a try failed after this long without a word
 * is replaced there and then. Only at that moment: nothing is under way that could still be answered (healthy
 * first answers took up to 199 s that morning), and never while it holds work.
 */
export const SILENT_RUN_MS = 5 * 60_000
/** All silent runs of one request together, before recovery pauses: an outage of 17 minutes ends by itself. */
export const SILENT_MAX_MS = 30 * 60_000
/** Without a word for this long: the chat says so. */
export const SAY_SILENT_MS = 2 * 60_000
/**
 * Waiting is added up in short ticks. Two ticks further apart than GAP_MS mean the Mac slept or the app stood
 * still: that time is never counted. What the run waited before it is forgotten only after SLEPT_MS: forgotten at
 * every stall of the app, a silent outage took 49 minutes to pause. Electron's 'resume' would come too late: a
 * socket error on waking can be handled before it, and here the failure itself sees the gap.
 */
const TICK_MS = 5000
const GAP_MS = 3 * TICK_MS
const SLEPT_MS = 60_000
/** A process that would not end is looked at again this often, and at every new message or start. */
export const RECHECK_MS = 2 * 60_000

/** Two notices can begin in the same millisecond. */
let noticeSeq = 0
const noticeIdFor = (kind: string): string => `${kind}-${Date.now()}-${++noticeSeq}`

/** Whether anything of the process is still there. One that never had an id never was. */
function stillThere(pid: number | undefined): boolean {
  if (pid == null) return false
  for (const target of process.platform === 'win32' ? [pid] : [-pid, pid])
    try {
      process.kill(target, 0)
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') return true
    }
  return false
}

export type SessionStarter = (
  opts: AgentStartOptions,
  ctx: SessionContext,
  host: SessionHost
) => void

/** Per chat: the process being ended, until it is confirmed gone. */
interface Ending {
  gone: Promise<boolean>
  there: () => boolean
  /** Look again, and try to end it again. */
  recheck: () => Promise<boolean>
  /** The chat's lines that say it has not stopped, also those of an earlier start of the chat. */
  lines: string[]
}
const ending = new Map<string, Ending>()

/** One retry boundary for every CLI: only real limits finish a failed turn. */
export function startWithModelRecovery(
  start: SessionStarter,
  opts: AgentStartOptions,
  ctx: SessionContext,
  host: SessionHost
): void {
  let backend: AgentBackend | undefined
  let generation = 0
  let retiring: Promise<boolean> | undefined
  let terminationBlocked = false
  let lingering: Ending | undefined
  /** One line per block, however often it is said. */
  let blockedNotice = ''
  let recheckTimer: ReturnType<typeof setTimeout> | undefined
  let rechecking = false
  /** Given up until the next message; what was sent is still in `pending`. */
  let paused = false
  /** Between two processes: a Stop has to end the turn itself. */
  let relaunching = false
  /** How long this request's failed runs waited on the model since the last real output. */
  let failedMs = 0
  /** The part of it that was silence, which has its own limit. */
  let silentMs = 0
  /** How long this run has waited since it last said something, awake only. */
  let waited = 0
  let tickAt = Date.now()
  let ticker: ReturnType<typeof setInterval> | undefined
  /** Its open steps: a long build is no waiting on the model. */
  const steps = new Set<string>()
  /** Its background tasks and sub-agents: they would die with the process. */
  const background = new Set<string>()
  /** It makes room in its conversation: minutes without a word are normal, so it is not cut or called silent. */
  let compacting = false
  /** The answer has begun: a pause in it is thinking, until the CLI says otherwise. */
  let answering = false
  /** How long nothing has been heard, for the line in the chat; kept until that line is settled. */
  let quietFor = 0
  /** The line of the last pause: the next message gets one of its own, below it. */
  let pausedNotice = ''
  /** Somebody wrote since the line in `offlineNotice` was drawn: the pause is said below that. */
  let writtenSince = false
  /** It has paused for this request before. */
  let pausedBefore = false
  let freshTried = false
  let stopped = false
  let interrupted = false
  /** hardInterrupt is ending the process: nothing goes in, and nothing it says is a failure. */
  let cutting = false
  let cutSaid = false
  /** interrupt() cut a running turn: its failed result is still to come, and is no failure. */
  let cutTurn = false
  let attempts = 0
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let limitSeen = false
  let announced = false
  let repairModel = false
  let resume = opts.resumeSessionId
  let producedOutput = false
  let hasReply = false
  /** `own`: Superagent's own /compact. Nobody waits for it, so it is never sent again. */
  type Pending = { text: string; images: AgentImage[]; paths: string[]; uuid?: string; own?: boolean; continuation?: boolean }
  let pending: Pending[] = []
  // Only messages belonging to the request that produced output may be replaced by a
  // continuation. A later stdin write is not evidence that the CLI has read it.
  let request: Pending[] = []
  const stored = new Set<Pending>()
  let echoes = false
  const tick = (): void => {
    const now = Date.now()
    const gap = now - tickAt
    tickAt = now
    if (gap < 0 || gap > SLEPT_MS) waited = 0
    else if (gap <= GAP_MS && !steps.size) waited += gap
    if (waited) quietFor = silentMs + waited
  }
  const stopTicking = (): void => {
    if (ticker) clearInterval(ticker)
    ticker = undefined
  }
  /** The run said something, or begins: what it waited before does not count. */
  const sign = (): void => {
    waited = 0
    tickAt = Date.now()
    if (ticker || stopped || !pending.length) return
    ticker = setInterval(() => {
      if (stopped || !pending.length) return stopTicking()
      tick()
      if (waited >= SAY_SILENT_MS && !answering && !compacting && !ownRuns && !offlineNotice && (opts.provider ?? 'claude') === 'claude') saySilent()
    }, TICK_MS)
    ticker.unref?.()
  }
  const prepareResume = (): void => {
    if (!pending.length || !resume || (!producedOutput && !stored.size)) return
    const unread = pending.filter(p => !p.continuation && !stored.has(p))
    pending = [{
      text: 'Continue the pending user request from where you stopped. Do not repeat completed actions.',
      images: [], paths: [], continuation: true
    }, ...unread]
    stored.clear()
    request = []
    producedOutput = false
    hasReply = false
  }
  /** Ours was sent and has no result yet, also when an interrupt took it out of `pending`. */
  let ownRuns = false
  /** What the CLI says about a compaction since ours was sent. */
  let making: 'no' | 'runs' | 'over' = 'no'
  /** Behind ours when the person pressed Stop: the CLI may still begin them, and their failed results are no failures. */
  let stoppedBehind: Pending[] = []
  const give = (b: AgentBackend, p: Pending): boolean =>
    p.uuid ? b.send(p.text, p.images, p.paths, p.uuid) : b.send(p.text, p.images, p.paths)
  // While the API is unreachable: one notice, rewritten in place with the count, and no relaunch
  // until a cheap DNS check resolves the API name (2026-12-22, ~30 identical error bubbles).
  let offlineSince = 0
  let offlineTries = 0
  let transportFailures = 0
  let offlineChecks = 0
  let offlineNotice = ''
  /** The CLI's "API Error: Can't reach…" line of the try in flight, held until its result. */
  let held: Record<string, unknown> | undefined
  const flushHeld = (): void => {
    const h = held
    held = undefined
    if (h) host.event(h)
  }
  const minutes = (ms: number): string => `${Math.max(1, Math.floor(ms / 60_000))} min`
  /** Nothing failed yet, but the person sees why it takes so long. No `offline`: whether it is the connection is not known. */
  const saySilent = (): void => {
    offlineNotice = noticeIdFor('silent')
    writtenSince = false
    offlineSince ||= Date.now()
    host.event({ type: 'system', subtype: 'model_recovery', noticeId: offlineNotice,
      message: `No answer from Claude for ${minutes(quietFor)} yet. Superagent waits, and tries again by itself. Your messages are kept.` })
  }
  const sayOffline = (silent = false): void => {
    const first = !offlineNotice
    if (first) {
      offlineNotice = noticeIdFor('offline')
      writtenSince = false
    }
    host.event({
      type: 'system',
      subtype: 'model_recovery',
      offline: true,
      noticeId: offlineNotice,
      update: !first,
      message: `${silent ? `No answer from Claude for ${minutes(silentMs)}` : `Connection to ${(opts.provider ?? 'claude') === 'claude' ? 'Claude' : 'the model'} dropped`}. Trying again${transportFailures > 1 ? ` (${transportFailures} tries)` : ''}. Your messages are kept.`
    })
  }
  const backOnline = (): void => {
    if (!offlineSince) return
    host.event({
      type: 'system',
      subtype: 'model_recovery',
      offline: false,
      // Answered at the first try after a pause: that line says so.
      noticeId: offlineNotice || pausedNotice,
      update: true,
      message: offlineTries
        ? `Connection restored after ${offlineTries} ${offlineTries === 1 ? 'try' : 'tries'}. Carrying on.`
        : `Claude answered after ${minutes(quietFor)}. Carrying on.`
    })
    offlineSince = 0
    offlineTries = 0
    offlineChecks = 0
    offlineNotice = pausedNotice = ''
    quietFor = 0
  }
  /**
   * The chat stops saying it works; the messages stay in `pending`. `gaveUp`: the retries ran out, so only a new
   * message goes on. The watchdog (conductor-stall.ts) must know: read as a turn that ended well, it left the agent.
   */
  const pauseTurn = (message: string, noticeId?: string, gaveUp = true): void => {
    host.event({ ...quietEnd({ type: 'result' }), ...(gaveUp ? { paused: true } : {}) })
    host.event({ type: 'system', subtype: 'model_recovery', ...(noticeId ? { noticeId, update: true } : {}), message })
  }
  /** Rewrites a line that is no longer true; the phone, which cannot rewrite, gets nothing. */
  const settle = (noticeId: string, message: string): void =>
    host.event({ type: 'system', subtype: 'model_recovery', offline: true, noticeId, update: true, message })
  /** The line no longer says it tries. */
  const settleTrying = (): void => {
    if (offlineNotice)
      settle(offlineNotice, `Connection to ${(opts.provider ?? 'claude') === 'claude' ? 'Claude' : 'the model'} dropped.`)
    offlineNotice = ''
  }
  /** The pause goes below the newest message; a line above it no longer says it tries. */
  const noticeForPause = (): string => {
    if (writtenSince && offlineNotice) {
      settleTrying()
      offlineNotice = noticeIdFor('offline')
    }
    writtenSince = false
    return (pausedNotice = offlineNotice)
  }
  /** What both interrupts do: no retry of this turn, whatever happens to it. */
  const endTurn = (): void => {
    interrupted = true
    const between = !!retryTimer || relaunching
    relaunching = false
    paused = pausedBefore = false
    failedMs = silentMs = 0
    pending = []
    request = []
    stored.clear()
    if (retryTimer) clearTimeout(retryTimer)
    retryTimer = undefined
    if (between) {
      cutSaid = true
      host.event(quietEnd({ type: 'result' }))
    }
    offlineSince = 0
    offlineNotice = pausedNotice = ''
  }
  const proxy: AgentBackend = {
    get pid() {
      return backend?.pid
    },
    get writable() {
      return !stopped && !cutting && !terminationBlocked && (backend?.writable ?? true)
    },
    send(text, images, paths, uuid, own, news) {
      if (stopped || cutting || terminationBlocked) return false
      // Nothing of ours in front of what the person still waits for.
      if (own && !backend) return false
      interrupted = false
      // Said again below this message if it fails too, not in the old place above it.
      if (!news && !own) {
        if (paused) offlineNotice = ''
        writtenSince = true
      }
      paused = false
      const begins = !pending.length
      const entry: Pending = { text, images, paths, uuid, own }
      // Sent between two turns only: whatever is still listed was answered.
      if (own) { pending = []; request = []; stored.clear() }
      if (own) making = 'no'
      ownRuns ||= !!own
      if (!pending.length) request = [entry]
      pending.push(entry)
      if (begins) sign()
      const accepted = backend ? give(backend, entry) : true
      if (!backend && !retryTimer)
        queueMicrotask(() => {
          if (!stopped && !backend && pending.length) relaunch()
        })
      if (!accepted) pending = pending.filter((p) => p !== entry)
      return accepted
    },
    get blocked() {
      return terminationBlocked && !stopped && !cutting
    },
    get kept() {
      return (paused || terminationBlocked) && pending.length > 0
    },
    keep(text, images, paths, uuid, news) {
      if (!terminationBlocked || stopped || cutting) return false
      interrupted = false
      pending.push({ text, images, paths, uuid })
      if (!news) offlineNotice = blockedNotice = ''
      // At once: trying to end it again takes seconds, and nothing reads this message meanwhile.
      queueMicrotask(() => {
        if (terminationBlocked && !stopped && lingering?.there()) sayBlocked()
        lookAgain()
      })
      return true
    },
    takeKept() {
      if (!paused && !terminationBlocked) return []
      const left = pending.map(({ text, images, paths }) => ({ text, images, paths }))
      pending = []
      return left
    },
    interrupt() {
      cutTurn ||= !!backend && (pending.length > 0 || producedOutput)
      if (backend && (ownRuns || stoppedBehind.length)) stoppedBehind.push(...pending.filter((p) => !p.own))
      endTurn()
      backend?.interrupt()
    },
    async endStep() {
      if (stopped || cutting || !backend?.endStep) return false
      const was = { cutTurn, interrupted }
      // Set first: the failed result can come in the same breath as the answer.
      cutTurn ||= pending.length > 0 || producedOutput
      interrupted = true
      const ended = await backend.endStep()
      if (ended) { pending = []; request = []; stored.clear() }
      else ({ cutTurn, interrupted } = was)
      return ended
    },
    async hardInterrupt() {
      cutting = true
      cutSaid = false
      endTurn()
      const ended = terminationBlocked ? false : backend ? await backend.hardInterrupt() : retiring ? await retiring : true
      // The conversation goes on in a new session: this one must never start a process again.
      if (ended) stopped = true
      cutting = false
      return ended
    },
    kill() {
      stopped = true
      generation++
      pending = []
      if (retryTimer) clearTimeout(retryTimer)
      if (recheckTimer) clearTimeout(recheckTimer)
      stopTicking()
      backend?.kill()
    },
    reconnectMcp(name) {
      return backend?.reconnectMcp?.(name) ?? false
    },
    async backgroundStep(toolUseId) {
      if (stopped || cutting) return false
      return (await backend?.backgroundStep?.(toolUseId)) ?? false
    },
    async takeBack(uuid) {
      if (stopped || cutting || !backend) return false
      const took = (await backend.takeBack?.(uuid)) ?? false
      // A relaunch must not bring it back beside the one that replaces it.
      if (took) {
        pending = pending.filter((p) => p.uuid !== uuid)
        request = request.filter((p) => p.uuid !== uuid)
        for (const p of stored) if (p.uuid === uuid) stored.delete(p)
      }
      return took
    },
    async sideQuestion(question, history) {
      return stopped || cutting ? null : ((await backend?.sideQuestion?.(question, history)) ?? null)
    },
    setModel(model) {
      const took = backend?.setModel?.(model) ?? false
      // A relaunch (network, crash) starts on the model it runs now, not the one it was opened with.
      if (took) {
        opts = { ...opts, model: model ?? undefined }
        repairModel = false
      }
      return took
    }
  }
  const retire = (): void => {
    const old = backend
    backend = undefined
    stopTicking()
    if (!old) return
    const pid = old.pid
    // Every process-backed provider implements killAndWait. Legacy in-memory backends
    // may have no process; a PID without a termination contract must fail closed.
    retiring = old.killAndWait ? old.killAndWait().catch(() => false) : (() => {
      old.kill()
      return Promise.resolve(old.pid == null)
    })()
    const chat = opts.chatId
    const gone = retiring
    // One that could not be ended stays: nothing may start beside it. But it may have gone since.
    const end: Ending = {
      gone,
      lines: [],
      there: () => stillThere(pid),
      recheck: async () => {
        const ok = !end.there() || ((await old.killAndWait?.().catch(() => false)) ?? false)
        if (ok && chat && ending.get(chat) === end) ending.delete(chat)
        return ok
      }
    }
    lingering = end
    if (!chat) return
    ending.set(chat, end)
    void gone.then((ok) => {
      if (ok && ending.get(chat) === end) ending.delete(chat)
    })
  }
  /** Is the process that would not end gone by now? Then what waits goes to a new one. */
  const lookAgain = (): void => {
    if (rechecking || stopped || !lingering) return
    rechecking = true
    if (recheckTimer) clearTimeout(recheckTimer)
    void lingering.recheck()
      .catch(() => false)
      .then((gone) => {
        rechecking = false
        if (stopped || !terminationBlocked) return
        if (!gone) return blocked(false)
        terminationBlocked = false
        retiring = undefined
        settleBlocked()
        if (pending.length) relaunch()
      })
  }
  /** The process is gone: no line may still say that it has not stopped. */
  const settleBlocked = (): void => {
    const lines = lingering?.lines.splice(0) ?? []
    const newest = lines.pop()
    blockedNotice = ''
    if (!newest) return
    const gone = 'The previous agent process has stopped.'
    for (const id of lines) settle(id, gone)
    host.event({ type: 'system', subtype: 'model_recovery', offline: false, noticeId: newest, update: true,
      message: pending.length ? `${gone} Carrying on with your messages.` : gone })
    // How the connection goes on is said in that line too: it stands below the newest message.
    if (!offlineSince) return
    offlineNotice = newest
    writtenSince = false
  }
  const sayBlocked = (): void => {
    if (!blockedNotice) {
      if (writtenSince) settleTrying()
      blockedNotice = offlineNotice || noticeIdFor('blocked')
    }
    if (lingering && !lingering.lines.includes(blockedNotice)) lingering.lines.push(blockedNotice)
    pauseTurn(
      'The previous agent process has not stopped. No second one is started beside it; Superagent looks again every two minutes. Your messages are kept in this open chat and go in once it is gone.',
      blockedNotice,
      false
    )
  }
  const blocked = (say = true): void => {
    terminationBlocked = true
    relaunching = false
    if (say) sayBlocked()
    if (recheckTimer) clearTimeout(recheckTimer)
    recheckTimer = setTimeout(lookAgain, RECHECK_MS)
    recheckTimer.unref?.()
  }
  const relaunch = (): void => {
    const gen = generation
    const previous = retiring
    relaunching = true
    void (previous ?? Promise.resolve(true)).then(gone => {
      if (stopped || interrupted || gen !== generation) return
      if (retiring === previous) retiring = undefined
      if (!gone) return blocked()
      relaunching = false
      settleBlocked()
      launch({ ...opts, resumeSessionId: resume, ...(repairModel ? { model: 'default' } : {}) })
    })
  }
  /** DNS gates a retry, but does not prove that the API connection works. */
  const waitForNetwork = (): void => {
    retryTimer = setTimeout(() => {
      const gen = generation
      void probe()
        .catch(() => false)
        .then((up) => {
          if (stopped || interrupted || gen !== generation || !retryTimer) return
          retryTimer = undefined
          if (up) return relaunch()
          offlineChecks++
          waitForNetwork()
        })
    }, offlineProbeMs(Math.max(offlineChecks, transportFailures - 1)))
  }
  /** Our own /compact is over, however it ended. What was sent behind it is still to be answered. */
  const ownOver = (): void => {
    ownRuns = false
    // A Stop that came after the message is about its turn too, and that is still to come.
    cutTurn = stoppedBehind.length > 0
    for (const p of pending) if (p.own) stored.delete(p)
    pending = pending.filter(p => !p.own)
    request = request.filter(p => !p.own)
    held = undefined
    producedOutput = false
    hasReply = false
    limitSeen = false
  }
  const idsOf = (event: Record<string, unknown>): unknown[] | null =>
    Array.isArray(event.user_message_uuids) && event.user_message_uuids.length ? event.user_message_uuids : null
  const names = (ids: unknown[] | null, p: Pending): boolean => !!p.uuid && !!ids?.includes(p.uuid)
  /**
   * Ours never got a result, and the turn of a message sent behind it is here already: ours is over now, or that
   * turn's failure or limit would pass for ours, and the message would stay unanswered without a word. Never taken
   * from what may be the compaction's own: while it runs only a result that names the message tells.
   */
  const ownSkipped = (event: Record<string, unknown>): void => {
    if (!ownRuns || cutting || !pending.some((p) => !p.own)) return
    const ids = idsOf(event)
    const named = pending.some((p) => !p.own && names(ids, p))
    if (ids && !named) return
    const answers = event.type === 'stream_event' ||
      (event.type === 'assistant' && (event.message as { model?: string } | undefined)?.model !== '<synthetic>' && networkLine(event) === null)
    const asks = event.type === 'system' && event.subtype === 'status' && event.status === 'requesting'
    const itsResult = named && event.type === 'result'
    if (!itsResult && !(making !== 'runs' && answers) && !(making === 'over' && asks)) return
    // What was heard since is that turn's own; its words too, if its result is here.
    const was = { held, limitSeen, hasReply: itsResult && hasReply }
    ownOver()
    ;({ held, limitSeen, hasReply } = was)
    host.event(quietEnd({ type: 'result', own_skipped: true }))
  }
  /** One failed run more: whether they have waited long enough together. */
  const waitedOut = (reason: unknown): boolean => {
    if (!pending.length) return false
    const silent = isSilentFailure(reason) || (!!held && isSilentFailure(networkLine(held)))
    // Silence has already retried inside the CLI; other failures get one new process.
    const first = !transportFailures && !attempts && !silent
    tick()
    if (silent) silentMs += waited
    else failedMs += waited
    waited = 0
    return (failedMs >= FAILED_MAX_MS || silentMs >= SILENT_MAX_MS) && !first
  }
  /** "paused after …": the count agrees with the "(7 tries)" of the line before it. */
  const pausedAfter = (long: boolean, tries: number, first: string): string => {
    const said = `${pausedBefore ? 'again ' : ''}after ${
      long ? `${Math.round((failedMs + silentMs) / 60_000)} minutes` : pausedBefore ? `${tries} tries` : `${first} automatic retries (${tries} tries)`
    }`
    pausedBefore = paused = true
    failedMs = silentMs = 0
    return said
  }
  const recover = (reason: unknown, networkHint = false, quiet = false, gaveUpAtStart = true): boolean => {
    if (stopped || cutting || interrupted || limitSeen || isUsageStop(reason)) return false
    const network = networkHint || (typeof reason === 'string' && isNetworkFailure(reason))
    // A refused sign-in is agent.ts's (startAuthRecovery: renewed, another account, or the Sign in card).
    // Asked again here, the same account refused ten times and the chat paused without ever saying so.
    // A process that was already at work ended for another reason: its last line may be an MCP server's 401.
    if (!network && gaveUpAtStart && typeof reason === 'string' && authFailureIn(reason)) return false
    const long = waitedOut(reason)
    if (network) {
      generation++
      retire()
      offlineTries++
      transportFailures++
      offlineSince ||= Date.now()
      sayOffline(silentMs >= 60_000)
      prepareResume()
      if (retryTimer) clearTimeout(retryTimer)
      retryTimer = undefined
      if (transportFailures > TRANSPORT_RETRIES || long) {
        if (!pending.length) return true // nobody waits: the next message starts a new process
        const id = noticeForPause()
        pauseTurn(
          `Connection recovery paused ${pausedAfter(long, transportFailures, 'five')} without an answer. Your pending messages are kept in this open chat. Send a message to try again.`,
          id
        )
      } else waitForNetwork()
      return true
    }
    // Resumed again it fails the same way: four agents were started every 30 s for 41 hours (2026-12-23).
    // The request goes to a new conversation instead, once, and the chat says its history was lost.
    if (resume && !freshTried && !producedOutput && isMissingConversation(reason)) {
      freshTried = true
      resume = undefined
      host.resumeLost()
      if (pending[0] && host.startsOver) pending[0].text = host.startsOver(pending[0].text)
      generation++
      retire()
      if (!pending.length) return false
      queueMicrotask(relaunch)
      return true
    }
    // Nobody waits for an answer: do not keep starting a process that dies each time.
    if (!pending.length && attempts >= IDLE_RETRIES) return false
    const badModel = isModelFailure(reason)
    repairModel ||= badModel
    const delay =
      badModel && attempts === 0 ? 0 : Math.min(30_000, 1000 * 2 ** Math.min(attempts, 5))
    attempts++
    generation++ // Late exits/results from the old process must not end the replacement.
    retire()
    if (attempts > OTHER_RETRIES || long) {
      prepareResume()
      // An older "Trying again" is not true now, and nothing will say that the connection is back.
      settleTrying()
      offlineSince = offlineTries = 0
      pauseTurn(
        `${(typeof reason === 'string' && (friendlyFailure(reason) ?? reason.slice(0, 300))) || 'Provider disconnected.'} Paused ${pausedAfter(long, attempts, 'ten')}. Your pending messages are kept in this open chat. Send a message to try again.`
      )
      return true
    }
    if (!announced && !quiet) {
      announced = true
      const detail =
        typeof reason === 'string'
          ? (friendlyFailure(reason) ?? reason.slice(0, 500))
          : 'Provider disconnected.'
      host.event({
        type: 'system',
        subtype: 'model_recovery',
        message: `${detail} ${badModel ? 'The provider rejected the model. Switching to its default.' : 'The provider could not finish the turn.'} Reconnecting automatically (retry delay capped at 30 seconds). Your request is kept. You can stop this turn at any time.`
      })
    }
    // If tools or text already ran, continue the saved thread rather than repeating side effects.
    prepareResume()
    retryTimer = setTimeout(() => {
      retryTimer = undefined
      relaunch()
    }, delay)
    return true
  }
  const launch = (next: AgentStartOptions): void => {
    const own = ++generation
    steps.clear()
    background.clear()
    compacting = answering = false
    sign()
    // A new process owes no result of a turn that was stopped in the old one.
    if (stoppedBehind.length) cutTurn = false
    stoppedBehind = []
    const live = () => !stopped && own === generation
    /** This process got to work: it did not give up at the start. */
    let began = false
    try {
      start(next, ctx, {
        ready(b) {
          if (!live()) {
            b.kill()
            return
          }
          backend = b
          // The proxy remains registered; startup sends and messages during the repair retain order.
          request = pending.length ? [pending[0]] : []
          for (const p of pending) give(b, p)
        },
        event(event) {
          if (!live()) return
          if (event.parent_tool_use_id) { host.event(event); return }
          began ||= event.type === 'assistant' || event.type === 'stream_event' || (event.type === 'system' && event.subtype === 'init')
          // Retry frames are informational: one can arrive while newly started tasks or sub-agents still own
          // work. Only a terminal failure replaces the CLI, or a retry after a long silence of one that owns none.
          if (!event.parent_tool_use_id) {
            // --replay-user-messages echoes the message once the CLI stores it.
            // Consume only an exact UUID, never a tool result or matching text.
            if ((opts.provider ?? 'claude') === 'claude' && event.type === 'user' && typeof event.uuid === 'string') {
              const p = pending.find(p => p.uuid === event.uuid)
              const content = (event.message as { content?: unknown } | undefined)?.content
              const toolResult = Array.isArray(content) && content.some(c => c?.type === 'tool_result')
              if (p && !toolResult) {
                echoes = true
                stored.add(p)
                return // acknowledgement, not a second user bubble
              }
            }
            // Requesting is an API-call boundary, not proof that later stdin entries joined
            // this turn. Without result UUIDs only the oldest outstanding turn is proven.
          }
          if (
            event.type === 'system' &&
            event.subtype === 'init' &&
            typeof event.session_id === 'string'
          )
            resume = event.session_id
          if (cutting) {
            // The run we are ending: its turn (and any queued one the CLI starts on its way out)
            // reports an error. One quiet end goes through.
            if (event.type === 'result') {
              if (cutSaid) return
              cutSaid = true
              host.event(quietEnd(event))
              return
            }
            const model = (event.message as { model?: string } | undefined)?.model
            if (event.type === 'assistant' && model === '<synthetic>') return
          }
          const failed =
            event.type === 'result' &&
            (event.is_error || (event.subtype && event.subtype !== 'success'))
          const reason = [event.result, ...(Array.isArray(event.errors) ? event.errors : [])]
            .filter((r) => typeof r === 'string')
            .join('; ')
          ownSkipped(event)
          if (event.type === 'system' && event.subtype === 'status') {
            if (event.status === 'compacting') making = 'runs'
            // Its end says `null` with a `compact_result` (all 29 recorded ones); a change of permission mode says `null` too.
            else if (making === 'runs' && event.status === null && ('compact_result' in event || !('permissionMode' in event))) making = 'over'
          }
          // Also one we ended, whatever it reports: what was sent since is still to be answered, and stays pending.
          if (event.type === 'result' && ownRuns) {
            const cut = cutTurn
            const ids = idsOf(event)
            stoppedBehind = stoppedBehind.filter((p) => !names(ids, p))
            ownOver()
            if (!failed) backOnline()
            host.event(cut && failed ? quietEnd(event) : event)
            return
          }
          // The CLI's network error line: held, and dropped when the try is retried.
          if (networkLine(event) !== null) {
            held = event
            return
          }
          if (event.type === 'assistant') {
            const content = (
              event.message as { content?: { type?: string; text?: string }[] } | undefined
            )?.content
            hasReply ||=
              Array.isArray(content) &&
              content.some((part) => part.type === 'text' && !!part.text?.trim())
          }
          if (event.type === 'stream_event') {
            const delta = (event.event as { delta?: { text?: string } } | undefined)?.delta
            hasReply ||= !!delta?.text?.trim()
          }
          const compact =
            pending.length > 0 && pending.every((p) => /^\/compact(?:\s|$)/.test(p.text))
          const empty =
            event.type === 'result' &&
            !failed &&
            pending.length > 0 &&
            !hasReply &&
            !(typeof event.result === 'string' && event.result.trim()) &&
            !compact
          const network = !!held || isNetworkFailure(reason)
          // A retry frame, and the line that says it failed, are no sign of life.
          const said = event.message as { model?: string; content?: unknown } | undefined
          if (event.type === 'system') {
            if (event.subtype === 'status') {
              compacting = event.status === 'compacting'
              if (event.status === 'requesting') answering = false
            } else if (event.subtype === 'background_tasks_changed' && Array.isArray(event.tasks)) {
              background.clear()
              event.tasks.forEach((t: { task_id?: string }, i) => background.add(t?.task_id ?? `#${i}`))
            } else if (event.subtype === 'task_started' && typeof event.task_id === 'string') background.add(event.task_id)
            else if (event.subtype === 'task_notification' && typeof event.task_id === 'string') background.delete(event.task_id)
          } else answering = event.type === 'stream_event'
          if (event.subtype === 'api_retry') {
            answering = false
            tick()
            // A status code is an answer, and the CLI waits as the server asks. Silence has none.
            if (waited >= SILENT_RUN_MS && typeof event.error_status !== 'number' && pending.length && !ownRuns &&
              !steps.size && !background.size && !compacting) {
              host.event(event)
              if (recover('API Error: No response from API', true)) held = undefined
              return
            }
          }
          if (!failed && event.subtype !== 'api_retry' && event.subtype !== 'status' && said?.model !== '<synthetic>') sign()
          // Real progress: earlier waits are over. The number of tries stays, so one that prints a little and dies ends too.
          if (event.type === 'assistant' && said?.model !== '<synthetic>') failedMs = silentMs = 0
          for (const p of Array.isArray(said?.content) ? (said.content as { type?: string; id?: string; tool_use_id?: string }[]) : [])
            if (p?.type === 'tool_use' && p.id) steps.add(p.id)
            else if (p?.type === 'tool_result' && p.tool_use_id) steps.delete(p.tool_use_id)
          if (event.type === 'result') {
            const ids = idsOf(event)
            // Taken into one turn with a message that waits: that one is owed an answer, so it is no stopped turn.
            const stopped = !pending.some((p) => !p.own && names(ids, p)) && stoppedBehind.some((p) => names(ids, p))
            // It names one that waits: whatever was stopped before it is over, or was never begun.
            if (stoppedBehind.length && ids && !stopped) {
              stoppedBehind = []
              cutTurn = false
              if (!echoes && producedOutput) for (const p of request) stored.add(p)
            }
            stoppedBehind = ids ? stoppedBehind.filter((p) => !names(ids, p)) : stoppedBehind.slice(1)
            const cut = cutTurn && (failed || empty) && (stopped || !network)
            cutTurn = stoppedBehind.length > 0
            if (cut) {
              held = undefined
              // What was sent since the interrupt is still to be answered: it stays pending.
              producedOutput = false
              hasReply = false
              host.event(quietEnd(event))
              return
            }
          }
          if (
            (failed || empty) &&
            recover(
              empty && !network ? 'The provider ended the turn without a reply.' : reason,
              network
            )
          ) {
            held = undefined
            return
          }
          flushHeld()
          if (
            // The CLI's own error line is no output, and no proof that the connection is back.
            (event.type === 'assistant' && said?.model !== '<synthetic>') ||
            event.type === 'stream_event' ||
            (event.type === 'system' && event.subtype === 'compact_boundary')
          ) {
            if (!event.parent_tool_use_id) {
              producedOutput = true
              // What ours or a stopped turn still says is no proof that the message behind it was read.
              if (!echoes && !ownRuns && !cutTurn) for (const p of request) stored.add(p)
            }
            backOnline()
          }
          if (event.type === 'result' && !failed) {
            if (hasReply || (typeof event.result === 'string' && event.result.trim())) {
              transportFailures = failedMs = silentMs = 0
              pausedBefore = false
            }
            backOnline()
          }
          if (event.type === 'result') {
            const ids = Array.isArray(event.user_message_uuids) ? event.user_message_uuids : null
            // Codex and Antigravity steer into the running turn; retain their original
            // settlement contract. Claude's storage echo does NOT prove an answer.
            pending = (opts.provider ?? 'claude') !== 'claude' ? [] : pending.filter(p =>
              !p.continuation && (ids ? !ids.includes(p.uuid) : !request.includes(p)))
            for (const p of stored) if (!pending.includes(p)) stored.delete(p)
            request = pending.length ? [pending[0]] : []
            producedOutput = false
            hasReply = false
            attempts = 0
            freshTried = false
            announced = false
            limitSeen = false
          }
          host.event(event)
        },
        stderr(text) {
          if (live() && !cutting) host.stderr(text)
        },
        exit(code, reason) {
          if (!live()) return
          if (ownRuns) {
            interrupted = false
            // It died in our own /compact: that turn is over, and an empty process takes its place, once.
            ownOver()
            host.event(quietEnd({ type: 'result' }))
            if (recover('Provider disconnected', false, !pending.length)) return
          }
          const network = !!held
          if (
            (code !== 0 || pending.length > 0) &&
            recover(reason ?? 'Provider disconnected before a reply', network, false, !began && code < 128)
          ) {
            held = undefined
            return
          }
          flushHeld()
          stopped = true
          host.exit(code, reason)
        },
        resumeLost() {
          if (live() && !cutting) host.resumeLost()
        },
        limit(limit) {
          if (live() && !cutting) {
            limitSeen = true
            host.limit(limit)
          }
        },
        usage(usage) {
          if (live()) host.usage?.(usage)
        }
      })
    } catch (error) {
      if (live()) {
        const reason = error instanceof Error ? error.message : String(error)
        if (!recover(reason)) host.exit(1, reason)
      }
    }
  }
  host.ready(proxy)
  // An account switch can start this chat again while its last process is not yet confirmed gone.
  const prior = opts.chatId ? ending.get(opts.chatId) : undefined
  if (prior) {
    // One that could not be ended then may be gone by now.
    lingering = prior
    retiring = prior.gone.then((ok) => ok || prior.recheck())
    relaunch()
  } else launch(opts)
}

/** Provider-structured limit callbacks take precedence; text covers a failed compact's context limit. */
export function isUsageStop(reason: unknown): boolean {
  return (
    typeof reason === 'string' &&
    /(?:rate|usage|quota|token|context)[_ -]?(?:limit|exhausted)|insufficient_quota|context_length_exceeded|out of (?:tokens|credits)|too many tokens|maximum context length/i.test(
      reason
    )
  )
}
