import { plainWhy } from '../../shared/routing-outcome'
import { EventEmitter } from 'events'
import { fallbackNotice } from '../../shared/model-fallback'
import { withoutProtocol } from '../../shared/agent-status'
import { isHousekeepingEvent } from '../../shared/housekeeping-event'
import { basename, extname, isAbsolute, relative } from 'path'
import { statSync } from 'fs'
import { agentBus, listSessions, getSessionOpts } from '../agent'
import { keepThumbnails } from './attachments'
import { hideReplyImages, keepReplyImages } from '../files'
import { getWorkspacePath, chatCwd } from '../store'
import { discoverSkills } from '../skills'
import { RoutingReceipts } from '../legacy-routing'
import {
  TranscriptProjector,
  projectLegacyItems,
  toLegacyItems,
  LegacyItem,
  userDisplayText
} from '../transcript'
import {
  appendChatEvent,
  isIncognitoChat,
  appendChatItems,
  chatEventTs,
  lastChatEventSeq,
  listChatEvents,
  loadChatItems,
  onChatsCleared,
  setChatSession
} from '../store'
import type { WireEvent, WireEventData } from '../../shared/companion-protocol'

/**
 * The companion's event log: listens to every agent session, projects the
 * stream into wire events, persists them per chat, and fans them out.
 *
 *  logBus 'event'  { event: WireEvent }            sequenced, persisted
 *  logBus 'delta'  { chatId, text }                ephemeral streaming text
 *  logBus 'reset'  { chatId }                      the chat was emptied
 *
 * Sessions without a window also get their turns written into the renderer's
 * saved transcript (chats.data), so the desktop shows what happened on the
 * phone when a window next opens the chat.
 */
export const logBus = new EventEmitter()
logBus.setMaxListeners(50)

const projectors = new Map<string, TranscriptProjector>()
// Main's own copy of Conductor receipts for chats no window shows (legacy-routing.ts).
const routingReceipts = new RoutingReceipts()
/** Last ~500 events per chat, so a reconnecting phone rarely touches SQLite. */
const ring = new Map<string, WireEvent[]>()
const RING_MAX = 500

function remember(ev: WireEvent): void {
  const buf = ring.get(ev.chatId) ?? []
  buf.push(ev)
  if (buf.length > RING_MAX) buf.shift()
  ring.set(ev.chatId, buf)
}

/** Persist + fan out one event. Returns the stored event. */
export function record(chatId: string, data: WireEventData): WireEvent {
  // An incognito chat is not on the phone: nothing is kept for it to catch up
  // from, and nothing is sent to it.
  if (isIncognitoChat(chatId)) return { chatId, seq: 0, ts: Date.now(), data }
  ensureBackfilled(chatId)
  const seq = appendChatEvent(chatId, data.kind, data)
  const ev: WireEvent = { chatId, seq, ts: Date.now(), data }
  remember(ev)
  logBus.emit('event', { event: ev })
  return ev
}

/**
 * The agent handing a file to the user: a generated PDF, an export, a report.
 * Kept in the transcript so it outlives the moment it was opened, and so the
 * phone gets it at all — the live nudge only reaches whoever is looking.
 *
 * The path is stored relative to the project when it sits inside one, because
 * that is what the phone's file RPCs take.
 */
export function recordFileHandover(chatId: string, workspaceId: string, abs: string): void {
  // The chat's own copy of the project when it has one: a file the agent just
  // wrote lives in the worktree, and a path relative to the project would not
  // find it.
  const root = chatCwd(chatId) ?? getWorkspacePath(workspaceId)
  const inside = root ? relative(root, abs) : ''
  const usable = inside && !inside.startsWith('..') && !isAbsolute(inside)
  let size: number | undefined
  try {
    size = statSync(abs).size
  } catch {
    // A file the agent is still writing, or one it named but never made. The
    // card is still worth keeping; it just will not say how big.
  }
  record(chatId, {
    kind: 'file',
    id: `file-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    path: usable ? inside : abs,
    name: basename(abs),
    workspaceId: usable ? workspaceId : undefined,
    size,
    mediaType: mediaTypeFor(abs)
  })
}

const MEDIA_TYPES: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.md': 'text/markdown',
  '.txt': 'text/plain',
  '.zip': 'application/zip'
}

function mediaTypeFor(abs: string): string | undefined {
  return MEDIA_TYPES[extname(abs).toLowerCase()]
}

/** A phone is sent at most this much of any one message; the Mac keeps all of it. */
const WIRE_TEXT_LIMIT = 60_000

/**
 * A message can be a megabyte (a pasted log, a whole file). Sent in full to a
 * phone, 400 of them was hundreds of megabytes to decode and lay out, and the
 * app was killed opening the conversation. The window still shows all of it.
 */
export function clipForPhone(e: WireEvent): WireEvent {
  // An old cleanup line: kept in the numbering, drawn as nothing (the phone skips unknown kinds).
  if (isHousekeepingEvent(e.data))
    return { ...e, data: { kind: 'housekeeping' } as unknown as WireEventData }
  let d = e.data as { kind?: string; text?: unknown }
  // Superagent's protocol for the agent is never drawn as the person's words (older rows held it).
  if (d.kind === 'user' && typeof d.text === 'string') {
    const shown = withoutProtocol(d.text)
    if (shown !== d.text) {
      e = { ...e, data: { ...(e.data as object), text: shown } as WireEventData }
      d = e.data as { kind?: string; text?: unknown }
    }
  }
  // Saved before 2026-12-25 with Claude's own words for a call that was cut (routing-outcome.ts).
  if (e.data.kind === 'tool_result' && !e.data.ok) {
    const summary = plainWhy(e.data.summary) ?? ''
    return summary === e.data.summary ? e : { ...e, data: { ...e.data, summary } }
  }
  if (
    (d.kind === 'user' || d.kind === 'assistant' || d.kind === 'thinking') &&
    typeof d.text === 'string'
  ) {
    const text = d.text
    if (text.length > WIRE_TEXT_LIMIT) {
      return {
        ...e,
        data: {
          ...(e.data as object),
          text: `${text.slice(0, WIRE_TEXT_LIMIT)}\n\n… [${(text.length - WIRE_TEXT_LIMIT).toLocaleString('en-US')} more characters, not sent to the phone]`
        } as WireEventData
      }
    }
  }
  return e
}

/**
 * Everything after `afterSeq`, from memory when possible. `hasMore` tells the
 * caller to page again (the phone asks with the last seq it got).
 */
export function eventsAfter(
  chatId: string,
  afterSeq: number,
  limit = 500
): {
  events: WireEvent[]
  hasMore: boolean
} {
  ensureBackfilled(chatId)
  const buf = ring.get(chatId)
  if (buf && buf.length && buf[0].seq <= afterSeq + 1) {
    const slice = buf.filter((e) => e.seq > afterSeq)
    // Only when the memory holds every number from there on. A line written straight to the
    // database (appendChatEvent, not record) is not in it, and serving the memory then sent the
    // phone a gap it asked about again and again, getting the same gap: the Conductor's chat
    // froze on the iPhone and its replies after that line never showed (2026-11-30).
    const last = slice.length ? slice[slice.length - 1].seq : afterSeq
    if (runsOn(slice, afterSeq) && last === lastChatEventSeq(chatId))
      return { events: slice.slice(0, limit).map(clipForPhone), hasMore: slice.length > limit }
  }
  const rows = listChatEvents(chatId, afterSeq, limit + 1)
  const events = rows.slice(0, limit).map((r) =>
    clipForPhone({
      chatId: r.chatId,
      seq: r.seq,
      ts: r.ts,
      data: JSON.parse(r.data) as WireEventData
    })
  )
  return { events, hasMore: rows.length > limit }
}

/** Whether these events number on from `afterSeq` with no hole. */
function runsOn(events: WireEvent[], afterSeq: number): boolean {
  let next = afterSeq + 1
  for (const e of events) {
    if (e.seq !== next) return false
    next++
  }
  return true
}

const backfilled = new Set<string>()

/**
 * A chat from before the log existed gets its saved transcript projected once,
 * so old conversations are readable on the phone without a startup migration.
 */
function ensureBackfilled(chatId: string): void {
  if (backfilled.has(chatId)) return
  backfilled.add(chatId)
  // Has it any event? The highest seq says so from the index; a COUNT walked the whole history.
  if (lastChatEventSeq(chatId) > 0) return
  const items = loadChatItems(chatId) as LegacyItem[]
  for (const data of projectLegacyItems(items)) {
    const seq = appendChatEvent(chatId, data.kind, data)
    remember({ chatId, seq, ts: Date.now(), data })
  }
}

let started = false

/**
 * A conversation was emptied. Drop what is held in memory for it, or the next
 * phone to subscribe is served the events the database no longer has.
 */
export function forgetChat(chatId: string): void {
  ring.delete(chatId)
  backfilled.delete(chatId)
}

/**
 * Whether a phone that says it has this chat up to `afterSeq` is holding a log
 * that is no longer this one. Clearing a conversation starts its numbering
 * again at 1, and a phone that kept the old events would then read every new
 * one as something it already has and drop it: messages sent from it vanished
 * the moment the Mac echoed them, and nothing the agent said arrived.
 *
 * Ahead of us is the sure sign. Once the new log has grown past where the
 * phone was, only the time of its last event tells them apart, which newer
 * phones send along.
 */
export function logDiverged(chatId: string, afterSeq: number, afterTs?: number): boolean {
  if (afterSeq <= 0) return false
  ensureBackfilled(chatId)
  if (afterSeq > lastChatEventSeq(chatId)) return true
  if (typeof afterTs !== 'number') return false
  const ts = chatEventTs(chatId, afterSeq)
  // A live event is stamped a moment after its row is, so not to the millisecond.
  return ts === undefined || Math.abs(ts - afterTs) > 2000
}

/**
 * Where to start a phone that holds nothing of this chat and asked for only
 * its last `tail` events: the sequence number to send after.
 */
export function tailStart(chatId: string, tail: number): number {
  ensureBackfilled(chatId)
  return Math.max(0, lastChatEventSeq(chatId) - Math.max(1, Math.floor(tail)))
}

/** Test hook: forget every cached chat so a fresh store reads as fresh. */
export function _resetLogForTests(): void {
  ring.clear()
  backfilled.clear()
  projectors.clear()
  generating.clear()
  generatingSession.clear()
  cancelledSessions.clear()
}

/**
 * Chats with a turn in flight: from the prompt going in until the `result`
 * event (or the process leaving). This is what the desktop's sidebar spinner
 * means by "working" — not "the claude process exists", which it does between
 * turns too.
 */
const generating = new Map<string, string | undefined>() // chatId → workspaceId
const generatingSession = new Map<string, string>() // chatId → session that owns the turn
/** Stopped sessions whose process may still say something on its way out: it starts no turn. */
const cancelledSessions = new Set<string>()
/** Another live session runs this chat now: `id` is an old process on its way out. */
function replacedBy(chatId: string, id: string): boolean {
  return listSessions().some((s) => s.chatId === chatId && s.id !== id)
}
/**
 * The agent's own words or tool calls (not a sub-agent's) arriving while no turn is flagged: a
 * turn that began without a prompt of ours. A finished background task or sub-agent wakes the
 * CLI, and a message queued behind the running turn starts its own once the first `result` has
 * cleared the flag. Either way it is working (2026-11-30: #133 read Waiting while it streamed
 * 800 tool calls). `result` clears it again.
 */
export function startsTurnByItself(event: Record<string, unknown>): boolean {
  if (event.type !== 'assistant' && event.type !== 'stream_event') return false
  return !event.parent_tool_use_id
}
export function isGenerating(chatId: string): boolean {
  return generating.has(chatId)
}
/** Every chat with a turn in flight, with its project. */
export function generatingChats(): [string, string | undefined][] {
  return [...generating]
}
export function generatingIn(workspaceId: string): boolean {
  for (const w of generating.values()) if (w === workspaceId) return true
  return false
}
function setGenerating(chatId: string, workspaceId: string | undefined, on: boolean, sessionId?: string): void {
  const was = generating.has(chatId)
  if (on) generating.set(chatId, workspaceId)
  else { generating.delete(chatId); generatingSession.delete(chatId) }
  if (on && sessionId) generatingSession.set(chatId, sessionId)
  if (was !== on) logBus.emit('busy', { chatId, workspaceId })
}

/** A chat whose agent was stopped for good: no exit is reported for a stop that was asked for. */
export function turnStopped(chatId: string, workspaceId: string): void {
  setGenerating(chatId, workspaceId, false)
}

export function startCompanionLog(): void {
  if (started) return
  started = true

  // However a conversation was emptied — its menu, the project's, Settings'
  // storage list — what is held for it here goes too, and every phone is told
  // to drop its copy.
  onChatsCleared((chatIds) => {
    for (const chatId of chatIds) {
      forgetChat(chatId)
      logBus.emit('reset', { chatId })
    }
  })

  agentBus.on('started', ({ id }: { id: string }) => {
    projectors.set(id, new TranscriptProjector())
  })

  agentBus.on(
    'event',
    ({
      id,
      chatId,
      workspaceId,
      event,
      owned
    }: {
      id: string
      chatId?: string
      workspaceId?: string
      event: Record<string, unknown>
      owned?: boolean
    }) => {
      if (!chatId) return
      if (event.type === 'result' && !event.parent_tool_use_id && !replacedBy(chatId, id))
        setGenerating(chatId, workspaceId, false)
      else if (startsTurnByItself(event) && !cancelledSessions.has(id) && !replacedBy(chatId, id))
        setGenerating(chatId, workspaceId, true, id)
      let p = projectors.get(id)
      if (!p) {
        p = new TranscriptProjector()
        projectors.set(id, p)
      }
      const out = p.project(event)
      if (out.delta) logBus.emit('delta', { chatId, text: out.delta })
      // Same store the user's own sent pictures use (see attachments.ts):
      // bytes stay off to the side, keyed by the id the wire event carries,
      // fetched over chat.image on whichever device looks.
      const secret = isIncognitoChat(chatId)
      for (const img of out.images ?? []) keepThumbnails(img.id, img.images, secret ? chatId : undefined)
      if (!out.persist.length) return
      const enriched = out.persist.map((data) => {
        // The CLI's own slash_commands only covers its built-ins; the renderer
        // separately scans the project/user skill folders and merges those in
        // (skillsList in EasyChat.tsx) so a user's own skills — /loop among
        // them — show up in its "/" menu too. The phone got only the narrower
        // wire list, so its menu was missing every one of those. Same merge,
        // here, so the phone's menu matches what the desktop shows.
        if (data.kind !== 'session') return data
        const cwd = chatCwd(chatId) ?? (workspaceId ? getWorkspacePath(workspaceId) : undefined)
        if (!cwd) return data
        const provider = getSessionOpts(id)?.provider
        const skillNames = discoverSkills(cwd, provider).map((s) => s.name)
        if (!skillNames.length) return data
        return { ...data, commands: Array.from(new Set([...(data.commands ?? []), ...skillNames])) }
      })
      const stored = enriched.map((data) => record(chatId, data))
      // Pictures a reply names are kept now, not when a window first draws
      // them: the agent's worktree, or its own cleanup of `.superagent/`, can
      // take the files away before anyone opens this chat (shown-images.ts).
      const named = stored.filter((e) => e.data.kind === 'assistant' && e.data.text.includes(']('))
      if (named.length) {
        const base = chatCwd(chatId) ?? (workspaceId ? getWorkspacePath(workspaceId) : undefined)
        // Of an incognito chat no copy is made, also not by the window that draws them.
        if (secret) for (const e of named) {
          if (e.data.kind === 'assistant') hideReplyImages(e.data.text, base)
        }
        else setImmediate(() => {
          for (const e of named)
            if (e.data.kind === 'assistant') void keepReplyImages(e.data.text, base)
        })
      }
      // No window is showing this chat: keep the desktop transcript in step,
      // and remember the session so it can be resumed later — with the backend
      // that issued it, since only that one can resume it.
      if (!isOwned(id, owned)) {
        // Routing calls wait for their result, so the receipt says what happened.
        const items = routingReceipts.take(
          chatId,
          stored.map((e) => e.data)
        )
        if (items.length) void appendChatItems(chatId, items).catch(console.error)
        for (const e of stored)
          if (e.data.kind === 'session')
            setChatSession(chatId, e.data.claudeSessionId, getSessionOpts(id)?.provider)
        // A window may be sitting on this chat with an older copy in memory,
        // which it would write back over what the phone just added.
        // appendChatItems broadcasts only after the durable commit.
      } else routingReceipts.drop(chatId)
    }
  )

  agentBus.on(
    'user',
    ({
      id,
      chatId,
      workspaceId,
      text,
      images,
      raw,
      from,
      localId,
      owned,
      replyTo,
      source,
      via
    }: {
      id: string
      chatId?: string
      workspaceId?: string
      text: string
      images: { mediaType: string; size: number }[]
      raw?: { mediaType: string; data: string }[]
      from: 'desktop' | 'ios'
      localId?: string
      owned?: boolean
      replyTo?: { role: 'user' | 'assistant'; text: string }
      source?: 'superagent'
      via?: 'conductor' | 'agent'
    }) => {
      if (!chatId) return
      setGenerating(chatId, workspaceId, true, id)
      const data: WireEventData = {
        kind: 'user',
        id: localId ?? `u-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        text: userDisplayText(text),
        from,
        ...(images.length ? { images } : {}),
        ...(replyTo ? { replyTo } : {}),
        ...(source ? { source } : {}),
        ...(via ? { via } : {})
      }
      const ev = record(chatId, data)
      // Keep a thumbnail under the id the event actually carries, so a device
      // that did not send this message can still show its pictures.
      if (raw?.length) keepThumbnails(data.id, raw, isIncognitoChat(chatId) ? chatId : undefined)
      if (!isOwned(id, owned)) {
        void appendChatItems(chatId, toLegacyItems([ev.data])).catch(console.error)
        // appendChatItems broadcasts only after the durable commit.
      }
    }
  )

  // An automatic resend (after an account/model/provider switch, reset, or retry): the
  // person's bubble is already in the log, so only mark the turn active again.
  agentBus.on('resend', ({ id, chatId, workspaceId }: { id: string; chatId?: string; workspaceId?: string }) => {
    if (chatId) setGenerating(chatId, workspaceId, true, id)
  })

  // The CLI tries the first-choice model again every turn, so this would
  // otherwise repeat on each one until the allowance is back.
  const saidFallback = new Map<string, number>()
  agentBus.on(
    'model-fallback',
    (f: {
      chatId?: string
      original: string
      fallback: string
      trigger: string
      pinnedMs?: number
    }) => {
      if (!f.chatId) return
      const key = `${f.chatId}:${f.original}>${f.fallback}`
      if (Date.now() - (saidFallback.get(key) ?? 0) < 30 * 60_000) return
      saidFallback.set(key, Date.now())
      record(f.chatId, { kind: 'notice', text: fallbackNotice(f, f.pinnedMs) })
    }
  )

  // Out of allowance in a chat no window has open: the phone hears where it carried on.
  agentBus.on('carry-on', ({ chatId, text }: { chatId?: string; text: string }) => {
    if (chatId) record(chatId, { kind: 'notice', text })
  })

  // A message held back until an account resets: no turn is running for it.
  agentBus.on('held', ({ chatId, workspaceId }: { chatId?: string; workspaceId?: string }) => {
    if (chatId) setGenerating(chatId, workspaceId, false)
  })

  agentBus.on('resume-lost', ({ chatId }: { chatId?: string }) => {
    if (chatId)
      record(chatId, {
        kind: 'notice',
        text: 'This conversation could not be resumed; the agent started fresh.'
      })
  })

  agentBus.on('turn-cancelled', ({ id, chatId, workspaceId }: { id: string; chatId?: string; workspaceId?: string }) => {
    if (!chatId) return
    cancelledSessions.add(id)
    if (generatingSession.get(chatId) === id) setGenerating(chatId, workspaceId, false)
  })

  agentBus.on(
    'exit',
    ({
      id,
      chatId,
      workspaceId,
      deliberate
    }: {
      id: string
      chatId?: string
      workspaceId?: string
      deliberate?: boolean
    }) => {
      projectors.delete(id)
      cancelledSessions.delete(id)
      // A process that was replaced (an account switch starts the new one before the old
      // one has exited) says nothing about the chat's turn: the new run is still working.
      // Clearing it here made #181-#183 read "Not finished" with the limit question on
      // their cards while they worked on the other account (2026-11-30).
      if (chatId && !replacedBy(chatId, id)) setGenerating(chatId, workspaceId, false)
      // And SAY so. The Mac window puts a banner up when an agent dies; the
      // phone was told only that the spinner had stopped. So a message sent
      // from the phone to a conversation whose agent cannot start — the wrong
      // CLI for that chat, a missing sign-in — sat there with no reply and
      // nothing to explain it, which reads as the app being broken.
      //
      // Not for a session stopped on purpose: an idle one is put away five
      // minutes after its last reply, and saying "the agent stopped" under
      // every finished answer read as a failure that had not happened.
      if (chatId && !deliberate) {
        record(chatId, {
          kind: 'notice',
          text: 'The agent stopped. Send again to start it, or check it on the Mac.'
        })
      }
    }
  )
}

// Ownership is asked lazily so a session adopted mid-turn is seen as owned.
function isOwned(id: string, hint?: boolean): boolean {
  if (typeof hint === 'boolean') return hint
  return listSessions().some((s) => s.id === id && s.owned)
}
