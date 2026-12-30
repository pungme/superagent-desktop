import { plainWhy } from '../shared/routing-outcome'
import type { DiffHunk, WireEventData, TaskInfo } from '../shared/companion-protocol'
import { friendlyFailure, isNetworkFailure } from '../shared/network-failure'
import { authFailureIn } from '../shared/auth-expired'
import { isTodosTool, parseTodosCall } from '../shared/agent-todos'
import { isStatusTool, parseStatusCall, withoutProtocol } from '../shared/agent-status'
import { answersPerson, isProgressUpdate } from '../shared/progress-update'
import { withoutAgentNudge } from '../shared/agent-nudge'

/**
 * Turns Claude Code's stream-json into the companion's event vocabulary.
 *
 * The renderer has its own projection of the same stream (EasyChat's
 * handleEvent) tuned for the UI; this one is the stable wire format the phone
 * subscribes to. Pure and Electron-free so it can be tested from captures.
 *
 * One instance per agent session — it remembers which blocks it has already
 * emitted, because the CLI can re-send an `assistant` message as it grows.
 */

export interface Projection {
  /** Sequenced, persisted. */
  persist: WireEventData[]
  /** Streaming text that is never stored; the phone renders it transiently. */
  delta?: string
  /**
   * Raw bytes for any inline images a persisted entry above carries — kept
   * beside the log via keepThumbnails, never inside it (attachments.ts), the
   * same store a user's own sent pictures use. Keyed by the id/toolId the
   * matching WireEventData carries, so chat.image can find them later.
   */
  images?: { id: string; images: { mediaType: string; data: string }[] }[]
}

const NO_OUTPUT: Projection = { persist: [] }

export class TranscriptProjector {
  private emitted = new Set<string>()
  /** Row ids given out: two rows with one id are one row to every reader. */
  private rows = new Set<string>()
  /** Text streamed so far for the block the CLI is currently writing. */
  private streamed = ''
  /** Input + cache tokens of the newest request — the live context size. */
  private liveContext?: number

  project(raw: Record<string, unknown>): Projection {
    const type = raw.type as string
    if (type === 'system' && raw.subtype === 'model_recovery' && typeof raw.message === 'string') {
      // Offline: the phone gets the first line and the back-online line, not every recount.
      if (raw.offline === true && raw.update === true) return NO_OUTPUT
      return { persist: [{ kind: 'notice', text: raw.message }] }
    }
    if (type === 'system' && raw.subtype === 'init') {
      const sid = raw.session_id as string | undefined
      if (!sid) return NO_OUTPUT
      const commands = Array.isArray(raw.slash_commands)
        ? (raw.slash_commands as unknown[]).filter((c): c is string => typeof c === 'string')
        : undefined
      const models = Array.isArray(raw.models)
        ? (raw.models as unknown[]).flatMap((value) => {
            if (!value || typeof value !== 'object') return []
            const model = value as Record<string, unknown>
            return typeof model.id === 'string' &&
              typeof model.label === 'string' &&
              typeof model.hint === 'string'
              ? [{ id: model.id, label: model.label, hint: model.hint }]
              : []
          })
        : undefined
      return {
        persist: [
          {
            kind: 'session',
            claudeSessionId: sid,
            model: raw.model as string | undefined,
            ...(commands?.length ? { commands } : {}),
            ...(models?.length ? { models } : {})
          }
        ]
      }
    }
    if (type === 'stream_event') {
      const ev = raw.event as Record<string, unknown> | undefined
      if (ev?.type === 'content_block_start') this.streamed = ''
      if (ev?.type === 'content_block_delta') {
        const delta = ev.delta as Record<string, unknown> | undefined
        if (delta?.type === 'text_delta' && typeof delta.text === 'string') {
          this.streamed += delta.text
          return { persist: [], delta: delta.text }
        }
      }
      return NO_OUTPUT
    }
    if (type === 'assistant') return this.assistant(raw)
    if (type === 'user') return this.toolResults(raw)
    if (type === 'result') {
      const usage = raw.usage as Record<string, number> | undefined
      const tokens = usage
        ? (usage.input_tokens ?? 0) +
          (usage.cache_read_input_tokens ?? 0) +
          (usage.cache_creation_input_tokens ?? 0) +
          (usage.output_tokens ?? 0)
        : undefined
      // What the turn added (fresh input, cache writes, replies) — the rest of `tokens` is the
      // conversation re-read from cache at every step, which is why the total runs into billions.
      const tokensNew = usage
        ? (usage.input_tokens ?? 0) +
          (usage.cache_creation_input_tokens ?? 0) +
          (usage.output_tokens ?? 0)
        : undefined
      this.streamed = ''
      return {
        persist: [
          // A phone has no renderer stderr/result handler. Persist the provider's
          // reason before the terminal event, otherwise it only sees the spinner
          // stop. This is a notice, never an assistant answer to the user's ask.
          // A refused sign-in is not theirs to retry: the message is sent again by itself.
          ...(raw.is_error === true && typeof raw.result === 'string' && raw.result.trim()
            ? [
                {
                  kind: 'notice' as const,
                  text: `⚠ ${friendlyFailure(raw.result) ?? raw.result} Your message is still in this conversation.${authFailureIn(raw.result) && !isNetworkFailure(raw.result) ? '' : ' Check the error and retry.'}`
                }
              ]
            : []),
          {
            kind: 'turn_end',
            ok: raw.is_error !== true,
            ...(raw.paused === true ? { paused: true } : {}),
            subtype: typeof raw.subtype === 'string' ? raw.subtype : 'success',
            ...(typeof raw.total_cost_usd === 'number' ? { costUsd: raw.total_cost_usd } : {}),
            ...(tokens ? { tokens } : {}),
            ...(tokens && tokensNew !== undefined ? { tokensNew } : {}),
            ...(this.liveContext ? { contextTokens: this.liveContext } : {})
          }
        ]
      }
    }
    return NO_OUTPUT
  }

  private assistant(raw: Record<string, unknown>): Projection {
    const msg = raw.message as Record<string, unknown> | undefined
    // Same reading the desktop gauge takes: this message's prompt size IS the
    // live context (the result event's usage sums every request in the turn).
    const usage = msg?.usage as Record<string, number> | undefined
    if (usage) {
      const live =
        (usage.input_tokens ?? 0) +
        (usage.cache_read_input_tokens ?? 0) +
        (usage.cache_creation_input_tokens ?? 0)
      if (live > 0) this.liveContext = live
    }
    const content = (msg?.content as Record<string, unknown>[] | undefined) ?? []
    const msgId = (msg?.id as string | undefined) ?? `m-${Date.now()}`
    const isApiError = msg?.isApiErrorMessage === true
    const out: WireEventData[] = []
    content.forEach((block, i) => {
      const key = `${msgId}:${i}:${block.type}`
      // The CLI sends one block per event, so `i` is 0 for each: a second update of one message is told
      // apart by its words, and every row gets an id of its own.
      const rowId = (): string => {
        const base = `${msgId}-${i}`
        let id = base
        for (let n = 2; this.rows.has(id); n++) id = `${base}.${n}`
        this.rows.add(id)
        return id
      }
      if (block.type === 'text') {
        // The phone shows what the window shows: no CLI nudge (agent-nudge.ts).
        const text = withoutAgentNudge(typeof block.text === 'string' ? block.text : '')
        if (!text.trim() || this.emitted.has(key)) return
        this.emitted.add(key)
        out.push(
          isApiError
            ? { kind: 'notice', text: friendlyFailure(text) ?? text }
            : { kind: 'assistant', id: rowId(), text }
        )
      } else if (block.type === 'thinking') {
        const text = typeof block.thinking === 'string' ? block.thinking : ''
        const update = isProgressUpdate(raw, i)
        const seen = update ? `${key}:${text.trim()}` : key
        if (!text.trim() || this.emitted.has(seen)) return
        this.emitted.add(seen)
        // An answer that Claude sends as thinking (shared/progress-update.ts).
        out.push(
          update && answersPerson(raw)
            ? { kind: 'assistant', id: rowId(), text: text.trim() }
            : { kind: 'thinking', id: rowId(), text }
        )
      } else if (block.type === 'tool_use') {
        const id = typeof block.id === 'string' ? block.id : `${msgId}-${i}`
        if (this.emitted.has(id)) return
        this.emitted.add(id)
        const name = typeof block.name === 'string' ? block.name : 'tool'
        const diff = toolDiff(name, id, block.input)
        const task = taskInfo(name, block.input)
        const detail = toolDetail(block.input)
        const about = toolAbout(block.input, detail)
        const route = conductorRoute(name, block.input)
        const agentStatus = isStatusTool(name) ? parseStatusCall(block.input) : null
        out.push(
          diff ?? {
            kind: 'tool',
            id,
            name,
            detail,
            ...(task ? { task } : {}),
            ...(about ? { about } : {}),
            ...(route ? { route } : {}),
            ...(agentStatus ? { agentStatus } : {})
          }
        )
      }
    })
    if (out.length) this.streamed = ''
    return { persist: out }
  }

  private toolResults(raw: Record<string, unknown>): Projection {
    const content = (raw.message as { content?: unknown } | undefined)?.content
    if (!Array.isArray(content)) return NO_OUTPUT
    const out: WireEventData[] = []
    const images: { id: string; images: { mediaType: string; data: string }[] }[] = []
    for (const block of content as Record<string, unknown>[]) {
      if (block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue
      const key = `r:${block.tool_use_id}`
      if (this.emitted.has(key)) continue
      this.emitted.add(key)
      const pics = resultImages(block.content)
      out.push({
        kind: 'tool_result',
        toolId: block.tool_use_id,
        ok: block.is_error !== true,
        summary: plainWhy(clipKeepingAgent(resultText(block.content))) ?? '',
        ...(pics.length
          ? { images: pics.map((p) => ({ mediaType: p.mediaType, size: base64Bytes(p.data) })) }
          : {})
      })
      if (pics.length) images.push({ id: block.tool_use_id, images: pics })
    }
    return { persist: out, ...(images.length ? { images } : {}) }
  }
}

/**
 * A result's first 400 characters. A routing result names its agent at the END ("[agent:<id>]",
 * shared/conductor.ts), so a long one keeps that mark: the receipt reads the outcome from it.
 */
function clipKeepingAgent(text: string): string {
  if (text.length <= 400) return text
  const mark = /\s*(\[agent:[^\]\s]+\])\s*$/.exec(text)
  return mark ? `${text.slice(0, 400 - mark[1].length - 1)} ${mark[1]}` : text.slice(0, 400)
}

function resultText(c: unknown): string {
  if (typeof c === 'string') return c
  if (Array.isArray(c))
    return (c as Record<string, unknown>[])
      .map((p) => (typeof p.text === 'string' ? p.text : ''))
      .join('\n')
  return ''
}

/** A screenshot tool's own picture, or one Claude's Read opened on an image file. */
function resultImages(c: unknown): { mediaType: string; data: string }[] {
  if (!Array.isArray(c)) return []
  const out: { mediaType: string; data: string }[] = []
  for (const p of c as Record<string, unknown>[]) {
    if (p.type !== 'image') continue
    const source = p.source as Record<string, unknown> | undefined
    if (
      source?.type === 'base64' &&
      typeof source.data === 'string' &&
      typeof source.media_type === 'string'
    ) {
      out.push({ mediaType: source.media_type, data: source.data })
    }
  }
  return out
}

/** Decoded byte length of a base64 string, without pulling in Buffer. */
function base64Bytes(b64: string): number {
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0
  return Math.floor((b64.length * 3) / 4) - padding
}

/** The one-line "what this tool does" — same rule the desktop transcript uses. */
export function toolDetail(input: unknown): string {
  if (!input || typeof input !== 'object') return ''
  const o = input as Record<string, unknown>
  const pick = o.query ?? o.url ?? o.pattern ?? o.command ?? o.prompt ?? o.description ?? o.text
  if (typeof pick === 'string') return pick.replace(/\s+/g, ' ').trim().slice(0, 70)
  if (typeof o.file_path === 'string') return o.file_path.split('/').pop() ?? ''
  return ''
}

/**
 * The step in plain words: the `description` Claude's Bash and Agent calls
 * carry, and Antigravity's run_command summary (translated into the same
 * field). Undefined when there is none or it only repeats `detail`.
 */
export function toolAbout(input: unknown, detail = toolDetail(input)): string | undefined {
  if (!input || typeof input !== 'object') return undefined
  const d = (input as Record<string, unknown>).description
  if (typeof d !== 'string') return undefined
  const about = d.replace(/\s+/g, ' ').trim().slice(0, 100)
  return about && about !== detail ? about : undefined
}

/**
 * Which session a Conductor routing call names, for the phone's receipt ("Sent to Fix the header #107").
 * The call's own text stays in `detail`; this is the target. Undefined for every other tool.
 */
export function conductorRoute(
  name: string,
  input: unknown
): { ticket?: number; chatId?: string; title?: string } | undefined {
  if (!/^mcp__[a-z0-9-]+__conductor_(send_to|spawn|merge|close)_session$/i.test(name))
    return undefined
  if (!input || typeof input !== 'object') return undefined
  const o = input as Record<string, unknown>
  const route: { ticket?: number; chatId?: string; title?: string } = {}
  if (typeof o.ticket === 'number') route.ticket = o.ticket
  if (typeof o.chatId === 'string' && o.chatId) route.chatId = o.chatId.slice(0, 100)
  if (typeof o.title === 'string' && o.title.trim()) route.title = o.title.trim().slice(0, 100)
  return Object.keys(route).length ? route : undefined
}

/** The plan a planning tool call carries; undefined for every other tool. */
export function taskInfo(name: string, input: unknown): TaskInfo | undefined {
  if (!input || typeof input !== 'object') return undefined
  const o = input as Record<string, unknown>
  const str = (v: unknown): string | undefined =>
    typeof v === 'string' && v.trim() ? v.trim() : undefined
  if (isTodosTool(name)) {
    const todos = parseTodosCall(input)
    return todos ? { todos } : undefined
  }
  if (name === 'TodoWrite' && Array.isArray(o.todos)) {
    const todos = o.todos
      .map((t) => {
        const r = (t ?? {}) as Record<string, unknown>
        const text = str(r.content) ?? str(r.activeForm)
        return text ? { text: text.slice(0, 200), status: str(r.status) ?? 'pending' } : null
      })
      .filter((t): t is { text: string; status: string } => !!t)
    return todos.length ? { todos } : undefined
  }
  if (name === 'TaskCreate') {
    const subject = str(o.subject)
    return subject
      ? { subject: subject.slice(0, 200), description: str(o.description)?.slice(0, 500) }
      : undefined
  }
  if (name === 'TaskUpdate') {
    const taskId = str(o.taskId) ?? (typeof o.taskId === 'number' ? String(o.taskId) : undefined)
    const status = str(o.status)
    return taskId || status ? { taskId, status, subject: str(o.subject)?.slice(0, 200) } : undefined
  }
  return undefined
}

function trimCommon(removed: string[], added: string[]): DiffHunk {
  let start = 0
  while (start < removed.length && start < added.length && removed[start] === added[start]) start++
  let endR = removed.length
  let endA = added.length
  while (endR > start && endA > start && removed[endR - 1] === added[endA - 1]) {
    endR--
    endA--
  }
  return { removed: removed.slice(start, endR), added: added.slice(start, endA) }
}

/**
 * What the user actually typed. The window wraps a message sent mid-turn in a
 * course-correction instruction before handing it to claude (EasyChat.tsx) —
 * that wrapper is addressed to the agent, and the desktop's own chat never
 * shows it. Anything reading the transcript (a phone, the stored items of an
 * unowned session) should see the same clean message.
 */
export function userDisplayText(text: string): string {
  return withoutProtocol(text).replace(
    /^\[The user sent this WHILE you are still working on the previous request\.[\s\S]*?\]\n\n/,
    ''
  )
}

/** A diff card from an Edit/Write/MultiEdit input; null for any other tool. */
export function toolDiff(
  name: string,
  id: string,
  input: unknown
): Extract<WireEventData, { kind: 'diff' }> | null {
  if (!input || typeof input !== 'object') return null
  const o = input as Record<string, unknown>
  const file = typeof o.file_path === 'string' ? (o.file_path.split('/').pop() ?? '') : ''
  const lines = (s: unknown): string[] =>
    typeof s === 'string' && s ? s.replace(/\n$/, '').split('\n') : []
  if (name === 'Edit' && (o.old_string || o.new_string)) {
    return { kind: 'diff', id, file, hunks: [trimCommon(lines(o.old_string), lines(o.new_string))] }
  }
  if (name === 'Write' && o.content) {
    return { kind: 'diff', id, file, hunks: [{ removed: [], added: lines(o.content) }] }
  }
  if (name === 'MultiEdit' && Array.isArray(o.edits)) {
    const hunks = (o.edits as Record<string, unknown>[]).map((e) =>
      trimCommon(lines(e.old_string), lines(e.new_string))
    )
    return { kind: 'diff', id, file, hunks }
  }
  return null
}

// --- Legacy transcripts -----------------------------------------------------

/** The renderer's saved transcript shape (chats.data). Only what we read. */
export type LegacyItem =
  | {
      kind: 'msg'
      msg: {
        id: string
        role: 'user' | 'assistant'
        text: string
        system?: boolean
        /** Sent by Superagent itself (see shared/system-notice.ts). */
        source?: 'superagent'
        /** Written by the Conductor and routed to this agent (not the person). */
        via?: 'conductor' | 'agent'
        images?: string[]
        /** Pictures whose bytes are not here: ask `chat:image` for them. */
        imageCount?: number
        /** The message this one answers, drawn as a quote chip. */
        replyTo?: { role: 'user' | 'assistant'; text: string }
      }
    }
  | {
      kind: 'tool'
      tool: {
        id: string
        name: string
        detail: string
        /** A Conductor routing call's target and result (main/legacy-routing.ts). */
        ref?: { ticket?: number; chatId?: string; title?: string }
        outcome?: 'pending' | 'ok' | 'failed'
        why?: string
        /** A spawn Superagent sent to the agent that already had it (routing-outcome isRedirectResult). */
        redirected?: boolean
        /** A worker's agent_status call (shared/agent-status.ts). */
        agentStatus?: import('../shared/agent-status').AgentStatusCall
      }
    }
  | { kind: 'diff'; diff: { id: string; file: string; hunks: DiffHunk[] } }
  | { kind: 'thinking'; id: string; text: string }

/**
 * Chats that predate the event log: project the saved transcript once so the
 * phone can show them. Lossy by design (no tool results, no turn ends).
 */
export function projectLegacyItems(items: LegacyItem[]): WireEventData[] {
  const out: WireEventData[] = []
  for (const it of items) {
    if (!it || typeof it !== 'object') continue
    if (it.kind === 'msg' && it.msg) {
      if (it.msg.system && it.msg.source)
        out.push({
          kind: 'user',
          id: it.msg.id,
          text: it.msg.text ?? '',
          from: 'desktop',
          source: it.msg.source
        })
      else if (it.msg.system) out.push({ kind: 'notice', text: it.msg.text ?? '' })
      else if (it.msg.role === 'user')
        out.push({
          kind: 'user',
          id: it.msg.id,
          text: it.msg.text ?? '',
          from: 'desktop',
          ...(it.msg.images?.length
            ? { images: it.msg.images.map((u) => ({ mediaType: dataUrlType(u), size: u.length })) }
            : {}),
          ...(it.msg.replyTo ? { replyTo: it.msg.replyTo } : {}),
          ...(it.msg.via ? { via: it.msg.via } : {})
        })
      else out.push({ kind: 'assistant', id: it.msg.id, text: it.msg.text ?? '' })
    } else if (it.kind === 'tool' && it.tool) {
      out.push({ kind: 'tool', id: it.tool.id, name: it.tool.name, detail: it.tool.detail ?? '' })
    } else if (it.kind === 'diff' && it.diff) {
      out.push({ kind: 'diff', id: it.diff.id, file: it.diff.file, hunks: it.diff.hunks ?? [] })
    } else if (it.kind === 'thinking') {
      out.push({ kind: 'thinking', id: it.id, text: it.text ?? '' })
    }
  }
  return out
}

function dataUrlType(u: string): string {
  const m = /^data:([^;,]+)/.exec(u)
  return m ? m[1] : 'image/png'
}

/**
 * The reverse: wire events → the renderer's Item[] shape, so a turn that ran
 * while no window was open still shows up in the desktop transcript.
 */
export function toLegacyItems(events: WireEventData[]): LegacyItem[] {
  const out: LegacyItem[] = []
  for (const e of events) {
    if (e.kind === 'user')
      out.push({
        kind: 'msg',
        msg: {
          id: e.id,
          role: 'user',
          text: e.text,
          // The bytes went to the agent, not into the log. Say how many there
          // were so the window can fetch the thumbnails and draw them.
          ...(e.images?.length ? { imageCount: e.images.length } : {}),
          ...(e.replyTo ? { replyTo: e.replyTo } : {}),
          // A notice from Superagent keeps its mark in the saved transcript, and counts as an
          // app-generated row (never "the last thing the person said").
          ...(e.source ? { source: e.source, system: true } : {}),
          ...(e.via ? { via: e.via } : {})
        }
      })
    else if (e.kind === 'assistant')
      out.push({ kind: 'msg', msg: { id: e.id, role: 'assistant', text: e.text } })
    else if (e.kind === 'notice')
      out.push({
        kind: 'msg',
        msg: {
          id: `sys-${Date.now()}-${out.length}`,
          role: 'assistant',
          text: e.text,
          system: true
        }
      })
    else if (e.kind === 'tool')
      out.push({
        kind: 'tool',
        tool: {
          id: e.id,
          name: e.name,
          detail: e.detail,
          ...(e.agentStatus ? { agentStatus: e.agentStatus } : {})
        }
      })
    else if (e.kind === 'diff')
      out.push({ kind: 'diff', diff: { id: e.id, file: e.file, hunks: e.hunks } })
    else if (e.kind === 'thinking') out.push({ kind: 'thinking', id: e.id, text: e.text })
  }
  return out
}
