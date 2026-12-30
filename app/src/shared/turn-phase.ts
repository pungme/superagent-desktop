import { MAKING_ROOM_LINE, READ_LINE } from './interjection'

/**
 * What a chat's agent is doing right now, kept by main from the first event of its run (2026-12-25: a window
 * that joined a running turn knew neither the step nor the compaction, and showed "Working 89s" and nothing
 * else). The window asks for it once a second while it has something to say; it keeps no copy of its own.
 */
export type Phase = 'starting' | 'idle' | 'sent' | 'thinking' | 'writing' | 'between' | 'compacting'
export interface PhaseCall {
  id: string
  name: string
  what: string
  since: number
}
export type Retry = 'offline' | 'overloaded' | 'refused'
export interface PhaseInfo {
  phase: Phase
  /** When this phase began. */
  since: number
  /** When the newest model request began. */
  requestAt: number
  /** The answer to it has begun. */
  answering?: boolean
  /** The turn's open calls in order; the first one runs. */
  calls: PhaseCall[]
  /** When the first of them was made: a message sent since then waits for all of them. */
  callsFrom: number
  inTurn: boolean
  /** When this turn began. */
  turnAt?: number
  /** Codex, Antigravity and Apple's model never say when they ask the model: whether a message was read is not known. */
  readUnknown?: boolean
  /** The model could not be reached and is tried again. */
  retry?: Retry
  /** A quick answer is being looked for since then. */
  quickSince?: number
  /** The Mac is short of memory, or overloaded. */
  pressure?: 'memory' | 'busy'
}

export class TurnPhase {
  phase: Phase = 'starting'
  since: number
  requestAt = 0
  callsFrom = 0
  turnAt = 0
  retry?: Retry
  answering = false
  /** `tellsRead`: it says when a model request begins (Claude). */
  constructor(now = Date.now(), readonly tellsRead = true) {
    this.since = now
  }

  private to(phase: Phase, now: number): void {
    if (this.phase === phase) return
    // It woke by itself (a background build ended): this turn begins here, not with the last message.
    if (this.phase === 'idle') this.turnAt = now
    this.phase = phase
    this.since = now
  }

  /** A message was given to it. Mid-turn that changes nothing. */
  sent(midTurn: boolean, now = Date.now()): void {
    if (midTurn) return
    this.turnAt = now
    if (this.phase !== 'starting') this.to('sent', now)
  }

  event(e: Record<string, unknown>, open: number, now = Date.now()): void {
    if (e.parent_tool_use_id) return
    if (e.type === 'system' && e.subtype === 'model_recovery' && typeof e.offline === 'boolean') {
      this.retry = e.offline === false ? undefined : 'offline'
      return
    }
    if (e.type === 'system' && e.subtype === 'api_retry') {
      const code = e.error_status
      this.answering = false
      this.retry = typeof code !== 'number' ? 'offline' : code >= 500 ? 'overloaded' : 'refused'
      return
    }
    if (['stream_event', 'assistant', 'result'].includes(String(e.type)) || e.subtype === 'status') this.retry = undefined
    if (e.type === 'result') return this.to('idle', now)
    if (this.phase === 'starting' && e.type !== 'system') this.to('sent', now)
    if (e.type === 'system') {
      if (e.subtype === 'init' && this.phase === 'starting') this.to('idle', now)
      if (e.subtype !== 'status') return
      // The CLI says `requesting` and `compacting` in one breath: nothing is asked until there is room.
      if (e.status === 'compacting') {
        this.requestAt = 0
        this.to('compacting', now)
      } else if (e.status === 'requesting') {
        this.requestAt = now
        this.answering = false
        this.to('thinking', now)
      } else if (this.phase === 'compacting') this.to('between', now)
      return
    }
    if (this.phase === 'compacting') return
    if (this.phase === 'idle' && (e.type === 'assistant' || e.type === 'stream_event')) this.to('sent', now)
    if (e.type === 'stream_event') {
      this.answering = true
      const ev = e.event as { type?: string; delta?: { type?: string } } | undefined
      if (ev?.type === 'message_start' && this.phase !== 'thinking') {
        this.requestAt = now
        this.to('thinking', now)
      }
      if (ev?.delta?.type === 'text_delta') this.to('writing', now)
      return
    }
    const content = (e.message as { content?: unknown } | undefined)?.content
    const has = (type: string): boolean => Array.isArray(content) && content.some((b) => (b as { type?: string })?.type === type)
    if (e.type === 'assistant' && has('tool_use') && open <= 1) this.callsFrom = now
    if (e.type === 'user' && has('tool_result') && open === 0) this.to('between', now)
  }
}

const PRESSURE = { memory: 'This Mac is short of memory, so everything takes longer.', busy: 'This Mac is very busy, so everything takes longer.' }
export const QUIET_LINE = 'Superagent is busy. Your message is safe'
export const STARTING_LINE = 'Starting the agent, then it reads your message'
export const SENT_ONLY_LINE = 'Sent. No answer yet'
export const SENT_LINE = 'Sent. Waiting for the agent to read it'
const QUICK_WHY = 'Looking for a quick answer meanwhile.'
export const WRITING_LINE = 'Your message was read. It is writing'
const RETRY = {
  offline: 'No connection to the model. Trying again',
  overloaded: 'The model is overloaded. Trying again',
  refused: 'The model turned the request down. Trying again'
}
/** Said from the first minute on: "" before, and once the answer has begun. */
const silence = (info: PhaseInfo, now: number): string => {
  const min = info.requestAt && info.phase === 'thinking' && !info.answering && !info.calls.length ? Math.floor((now - info.requestAt) / 60_000) : 0
  return min ? `No answer from the model for ${min} min` : ''
}
const ROOM_WHY = 'The conversation got long. This takes one to three minutes.'
const SLOW_WHY = 'The model takes longer than usual to answer. The cause is not known yet.'

/**
 * What to say about a message without an answer: never nothing. `info` null: the agent has no run yet;
 * undefined: main did not answer. Null only while the row about the running step says it all.
 */
export function waitingLine(
  info: PhaseInfo | null | undefined,
  o: { askedAt: number; now: number; stepShown: boolean }
): { line: string; why?: string } | null {
  const slow = info?.pressure && o.now - o.askedAt > 5000 ? PRESSURE[info.pressure] : undefined
  const say = (line: string, why?: string): { line: string; why?: string } => ({ line, ...((why ?? slow) ? { why: [why, slow].filter(Boolean).join(' ') } : {}) })
  if (info === undefined) return say(QUIET_LINE)
  if (info?.retry) {
    const quiet = info.retry === 'offline' && silence(info, o.now)
    return { line: quiet ? `${quiet}. Trying again` : RETRY[info.retry] }
  }
  if (info === null || info.phase === 'starting') return say(STARTING_LINE)
  const quick = info.quickSince !== undefined
  if (info.phase === 'compacting') return say(MAKING_ROOM_LINE, quick ? `${ROOM_WHY} ${QUICK_WHY}` : ROOM_WHY)
  if (o.stepShown) return null
  const step = info.calls[0]
  if (step) return say(`A step runs: ${step.what.replace(/\s+/g, ' ').slice(0, 60)}`)
  if (info.readUnknown) return say(SENT_ONLY_LINE)
  if (info.requestAt > o.askedAt) {
    if (info.phase === 'writing') return say(WRITING_LINE)
    return say(READ_LINE, silence(info, o.now) ? `${silence(info, o.now)}. The cause is not known yet.` : o.now - info.requestAt > 20_000 ? SLOW_WHY : undefined)
  }
  return say(SENT_LINE, quick ? QUICK_WHY : undefined)
}

/** The same in a few words, beside "Working" when nobody waits for an answer. A running step has its own words. */
export function phaseWords(info: PhaseInfo, now = Date.now()): string | null {
  const quiet = silence(info, now).replace(/^No/, 'no')
  if (info.retry === 'offline' && quiet) return `${quiet}. Trying again`
  if (info.retry) return RETRY[info.retry].replace(/^(No|The)/, (w) => w.toLowerCase())
  if (info.phase === 'compacting') return 'tidying up its memory'
  if (info.calls.length) return `running ${info.calls[0].what.replace(/\s+/g, ' ').slice(0, 60)}`
  if (info.phase === 'starting') return 'starting'
  if (info.phase === 'writing') return 'writing'
  if (info.phase === 'idle' || info.readUnknown) return null
  return quiet || 'waiting for the model'
}
