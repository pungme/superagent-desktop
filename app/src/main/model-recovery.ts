import type {
  AgentBackend,
  AgentImage,
  AgentStartOptions,
  SessionContext,
  SessionHost
} from './agent-backend'
import {
  backOnlineLine,
  friendlyFailure,
  isNetworkFailure,
  offlineLine
} from '../shared/network-failure'
import { isModelFailure } from '../shared/model-failure'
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

export type SessionStarter = (
  opts: AgentStartOptions,
  ctx: SessionContext,
  host: SessionHost
) => void

/** One retry boundary for every CLI: only real limits finish a failed turn. */
export function startWithModelRecovery(
  start: SessionStarter,
  opts: AgentStartOptions,
  ctx: SessionContext,
  host: SessionHost
): void {
  let backend: AgentBackend | undefined
  let generation = 0
  let stopped = false
  let interrupted = false
  let attempts = 0
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let limitSeen = false
  let announced = false
  let repairModel = false
  let resume = opts.resumeSessionId
  let producedOutput = false
  let hasReply = false
  let pending: { text: string; images: AgentImage[]; paths: string[] }[] = []
  // While the API is unreachable: one notice, rewritten in place with the count, and no relaunch
  // until a cheap DNS check says the network is back (2026-12-22, ~30 identical error bubbles).
  let offlineSince = 0
  let offlineTries = 0
  let offlineChecks = 0
  let offlineNotice = ''
  /** The CLI's "API Error: Can't reach…" line of the try in flight, held until its result. */
  let held: Record<string, unknown> | undefined
  const flushHeld = (): void => {
    const h = held
    held = undefined
    if (h) host.event(h)
  }
  const sayOffline = (): void => {
    const first = !offlineNotice
    if (first) offlineNotice = `offline-${Date.now()}`
    host.event({
      type: 'system',
      subtype: 'model_recovery',
      offline: true,
      noticeId: offlineNotice,
      update: !first,
      message: offlineLine(offlineTries)
    })
  }
  const backOnline = (): void => {
    if (!offlineSince) return
    host.event({
      type: 'system',
      subtype: 'model_recovery',
      offline: false,
      noticeId: offlineNotice,
      update: true,
      message: backOnlineLine(offlineTries, Date.now() - offlineSince)
    })
    offlineSince = 0
    offlineTries = 0
    offlineChecks = 0
    offlineNotice = ''
  }
  const proxy: AgentBackend = {
    get pid() {
      return backend?.pid
    },
    get writable() {
      return !stopped && (backend?.writable ?? true)
    },
    send(text, images, paths) {
      if (stopped) return false
      interrupted = false
      const entry = { text, images, paths }
      pending.push(entry)
      const accepted = backend ? backend.send(text, images, paths) : true
      if (!backend && !retryTimer)
        queueMicrotask(() => {
          if (!stopped && !backend && pending.length)
            launch({
              ...opts,
              resumeSessionId: resume,
              ...(repairModel ? { model: 'default' } : {})
            })
        })
      if (!accepted) pending = pending.filter((p) => p !== entry)
      return accepted
    },
    interrupt() {
      interrupted = true
      pending = []
      if (retryTimer) {
        clearTimeout(retryTimer)
        retryTimer = undefined
        host.event({ type: 'result', subtype: 'success', is_error: false, result: 'interrupted' })
      }
      offlineSince = 0
      offlineNotice = ''
      backend?.interrupt()
    },
    async hardInterrupt() {
      interrupted = true
      pending = []
      if (retryTimer) {
        clearTimeout(retryTimer)
        retryTimer = undefined
        host.event({ type: 'result', subtype: 'success', is_error: false, result: 'interrupted' })
      }
      offlineSince = 0
      offlineNotice = ''
      return backend ? backend.hardInterrupt() : true
    },
    kill() {
      stopped = true
      generation++
      pending = []
      if (retryTimer) clearTimeout(retryTimer)
      backend?.kill()
    },
    reconnectMcp(name) {
      return backend?.reconnectMcp?.(name) ?? false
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
  const relaunch = (): void => {
    if (!stopped)
      launch({ ...opts, resumeSessionId: resume, ...(repairModel ? { model: 'default' } : {}) })
  }
  /** Look at the network every few seconds; relaunch the CLI only once it answers. */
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
    }, offlineProbeMs(offlineChecks))
  }
  const recover = (reason: unknown, networkHint = false): boolean => {
    if (stopped || interrupted || limitSeen || isUsageStop(reason)) return false
    if (networkHint || (typeof reason === 'string' && isNetworkFailure(reason))) {
      generation++
      const old = backend
      backend = undefined
      old?.kill()
      offlineTries++
      offlineSince ||= Date.now()
      sayOffline()
      if (producedOutput && resume && pending.length)
        pending = [
          {
            text: 'Continue the pending user request from where you stopped. Do not repeat completed actions.',
            images: [],
            paths: []
          }
        ]
      if (retryTimer) clearTimeout(retryTimer)
      waitForNetwork()
      return true
    }
    const badModel = isModelFailure(reason)
    repairModel ||= badModel
    const delay =
      badModel && attempts === 0 ? 0 : Math.min(30_000, 1000 * 2 ** Math.min(attempts, 5))
    attempts++
    generation++ // Late exits/results from the old process must not end the replacement.
    const old = backend
    backend = undefined
    old?.kill()
    if (!announced) {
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
    if (producedOutput && resume && pending.length)
      pending = [
        {
          text: 'Continue the pending user request from where you stopped. Do not repeat completed actions.',
          images: [],
          paths: []
        }
      ]
    retryTimer = setTimeout(() => {
      retryTimer = undefined
      if (!stopped)
        launch({ ...opts, resumeSessionId: resume, ...(repairModel ? { model: 'default' } : {}) })
    }, delay)
    return true
  }
  const launch = (next: AgentStartOptions): void => {
    const own = ++generation
    const live = () => !stopped && own === generation
    try {
      start(next, ctx, {
        ready(b) {
          if (!live()) {
            b.kill()
            return
          }
          backend = b
          // The proxy remains registered; startup sends and messages during the repair retain order.
          for (const p of pending) b.send(p.text, p.images, p.paths)
        },
        event(event) {
          if (!live()) return
          if (
            event.type === 'system' &&
            event.subtype === 'init' &&
            typeof event.session_id === 'string'
          )
            resume = event.session_id
          const failed =
            event.type === 'result' &&
            (event.is_error || (event.subtype && event.subtype !== 'success'))
          const reason = [event.result, ...(Array.isArray(event.errors) ? event.errors : [])]
            .filter((r) => typeof r === 'string')
            .join('; ')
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
            event.type === 'assistant' ||
            event.type === 'stream_event' ||
            (event.type === 'system' && event.subtype === 'compact_boundary')
          ) {
            producedOutput = true
            backOnline()
          }
          if (event.type === 'result' && !failed) backOnline()
          if (event.type === 'result') {
            pending = []
            producedOutput = false
            hasReply = false
            attempts = 0
            announced = false
            limitSeen = false
          }
          host.event(event)
        },
        stderr(text) {
          if (live()) host.stderr(text)
        },
        exit(code, reason) {
          if (!live()) return
          const network = !!held
          if (
            (code !== 0 || pending.length > 0) &&
            recover(reason ?? 'Provider disconnected before a reply', network)
          ) {
            held = undefined
            return
          }
          flushHeld()
          stopped = true
          host.exit(code, reason)
        },
        resumeLost() {
          if (live()) host.resumeLost()
        },
        limit(limit) {
          if (live()) {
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
  launch(opts)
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
