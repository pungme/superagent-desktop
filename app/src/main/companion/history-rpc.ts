import { z } from 'zod'
import type {
  HistoryMethod,
  RpcErrorCode,
  WireEvent,
  WireEventData,
  WireHistoryPage,
  WirePin,
  WireUntilDone
} from '../../shared/companion-protocol'
import { PhoneQuiet } from '../../shared/quiet-turns'
import { isSystemNotice } from '../../shared/system-notice'
import {
  addChatCut,
  chatCuts,
  chatCwd,
  chatEventsBefore,
  getChat,
  getChatProvider,
  getWorkspacePath,
  lastChatEventSeq,
  tailChatTexts,
  type ChatEventRow
} from '../store'
import { listProjectFilesShared } from '../files'
import { chatHistoryBus } from '../chat-history-bus'
import { transcriptRequest } from '../transcripts'
import { broadcastToWindows } from '../util'
import { eventForPhone } from './event-view'
import { clipForPhone, isGenerating, record } from './log'
import { sealedLength } from './fit-frame'
import type { RpcResult } from './rpc'

/**
 * Phone work package B. Chat: nothing in a chat needs the Mac (rows 2, 7, 10, 25).
 * rpc.ts asks here first, so a new method needs no change there: add its name to `HistoryMethod` in
 * shared/companion-protocol.ts and a case below.
 *
 * `HISTORY_LEVEL` is `WireMachine.packages.history`: 0 = not told to the phone, which then shows nothing of it.
 * 1 = every method of `HistoryMethod` (2026-12-28).
 */
export const HISTORY_LEVEL: number = 1

/**
 * Whether this call is one of this package's: they read and change whole chats, so only the app itself
 * may make them, after its hello. session.ts refuses the share sheet's link and one that said nothing yet.
 */
export const isHistoryMethod = (method: string): boolean => method.startsWith('history.')

/** The most events in one page of older ones. */
export const PAGE_EVENTS = 400
/** And its size on the wire: a third of what a link takes, so an answer to a tap is not long behind it. */
export const PAGE_BYTES = 330_000
/** How many files an @ offers. */
const FILES_SHOWN = 30
/** How far back past a page its first turn's beginning is looked for. */
const OPENER_LOOK = 1500

const id = z.string().min(1).max(200)
const chatParam = z.object({ chatId: id })
const beforeParams = z.object({ chatId: id, before: z.number().int().min(1) })
const untilDoneParams = z.object({ chatId: id, on: z.boolean().optional() })
const filesParams = z.object({ chatId: id, query: z.string().max(200) })
const pinParams = z
  .object({
    chatId: id,
    seq: z.number().int().min(1).optional(),
    id: id.optional(),
    on: z.boolean()
  })
  .refine((p) => p.seq || p.id, 'seq or id')
const editParams = z.object({
  chatId: id,
  /** The number of the message being edited. */
  seq: z.number().int().min(1),
  text: z
    .string()
    .max(200_000)
    .refine((t) => t.trim().length > 0, 'text'),
  /** The phone's name for this send: also the new message's id. The same one again does nothing twice. */
  localId: z.string().min(1).max(80),
  model: z.string().max(60).optional(),
  permissionMode: z.enum(['bypassPermissions', 'acceptEdits', 'plan', 'ask']).optional()
})

const ok = (result: unknown = {}): RpcResult => ({ ok: true, result })
const fail = (code: RpcErrorCode, message: string): RpcResult => ({
  ok: false,
  error: { code, message }
})

const eventOf = (r: ChatEventRow): WireEvent => ({
  chatId: r.chatId,
  seq: r.seq,
  ts: r.ts,
  data: JSON.parse(r.data) as WireEventData
})

/** The events before number `before`, newest ones first in reach, as many as one small answer holds. */
export function pageBefore(chatId: string, before: number): WireHistoryPage {
  const cuts = chatCuts(chatId)
  const rows: WireEvent[] = []
  let bytes = 0
  let more = false
  let past = 0
  /** What the page's first events belong to: a wake-up's steps are hidden from its notice to its end. */
  let opens: WireEvent | null = null
  for (const r of chatEventsBefore(chatId, before)) {
    if (more) {
      if (++past > OPENER_LOOK) break
      if (r.kind !== 'user' && r.kind !== 'turn_end') continue
      opens = r.kind === 'user' ? eventOf(r) : null
      break
    }
    let e = clipForPhone(eventOf(r))
    if (cuts.some((c) => r.seq >= c.from && r.seq < c.to))
      e = { ...e, data: { kind: 'hidden' } as never }
    let size = sealedLength(JSON.stringify(e))
    // One event no page could carry (an enormous edit): its place stays, in words.
    if (size > PAGE_BYTES) {
      e = {
        ...e,
        data: { kind: 'notice', text: 'A step too large to show here. It is on the Mac.' }
      }
      size = 200
    }
    if (rows.length && (rows.length >= PAGE_EVENTS || bytes + size > PAGE_BYTES)) {
      more = true
      // This one opens the page's first turn when it is a message; else look further back.
      if (r.kind === 'user' || r.kind === 'turn_end') {
        opens = r.kind === 'user' ? eventOf(r) : null
        break
      }
      continue
    }
    rows.push(e)
    bytes += size
  }
  rows.reverse()
  const quiet = new PhoneQuiet()
  if (opens) quiet.view(chatId, opens.data)
  return { events: rows.map((e) => eventForPhone(quiet, e)), atStart: !more }
}

/** The person's last message in the log that still stands: the one the window offers Edit on. */
function lastOwnMessage(chatId: string): number | null {
  const cuts = chatCuts(chatId)
  for (const r of tailChatTexts(chatId, 400).reverse()) {
    if (r.kind !== 'user' || cuts.some((c) => r.seq >= c.from && r.seq < c.to)) continue
    const d = JSON.parse(r.data) as { text?: string; source?: string; via?: string }
    if (isSystemNotice(d)) continue
    // Edit is not offered on what the Conductor wrote, and nothing before it is the last message.
    return d.via ? null : r.seq
  }
  return null
}

/** The messages logged from number `from` on, by id, oldest first. */
function messagesFrom(chatId: string, from: number): string[] {
  const ids: string[] = []
  for (const r of chatEventsBefore(chatId, Number.MAX_SAFE_INTEGER)) {
    if (r.seq < from) break
    if (r.kind === 'user') ids.unshift((JSON.parse(r.data) as { id: string }).id)
  }
  return ids
}

type EditParams = z.infer<typeof editParams>
/** One at a time per send: a repeat that comes while the first is on its way hears what becomes of it. */
const editing = new Map<string, Promise<RpcResult>>()

/**
 * The window's Edit, then its Send: the message and all after it go from the saved conversation, from
 * every open window and from the phones, and the new words are sent. The agent's own memory is not
 * rewound, as it is not on the Mac.
 *
 * "All after it" ends at what the log held when it was checked: the Mac can send in this chat while the
 * worker cuts, and that message stays everywhere (`to`, `newer`). One that is logged before the worker
 * gets to it makes the worker refuse.
 */
async function editResend(p: EditParams): Promise<RpcResult> {
  const send = async (): Promise<RpcResult> => {
    const { sendToChat } = await import('./rpc')
    return sendToChat({
      chatId: p.chatId,
      text: p.text,
      localId: p.localId,
      ...(p.model !== undefined ? { model: p.model } : {}),
      ...(p.permissionMode ? { permissionMode: p.permissionMode } : {})
    })
  }
  // Cut already, and the answer was lost or the send failed: only the sending is left, and that is
  // taken once per id.
  if (chatCuts(p.chatId).some((c) => c.key === p.localId)) return send()
  if (isGenerating(p.chatId))
    return fail(
      'unavailable',
      'the agent is working. Stop it or wait until it is done, then try again. Nothing was removed.'
    )
  if (lastOwnMessage(p.chatId) !== p.seq)
    return fail(
      'unavailable',
      'this is not your last message any more, so nothing was removed. Send it as a new message instead.'
    )
  const to = lastChatEventSeq(p.chatId) + 1
  const cut = await transcriptRequest<{ id: string } | null>('cut', p.chatId, { seq: p.seq, to })
  if (!cut)
    return fail(
      'unavailable',
      'the chat on the Mac has moved on, so nothing was removed. Send it as a new message instead.'
    )
  const newer = messagesFrom(p.chatId, to)
  record(p.chatId, { kind: 'cut', from: p.seq, to })
  addChatCut(p.chatId, { from: p.seq, to, key: p.localId })
  broadcastToWindows('chat:marked', { chatId: p.chatId, id: cut.id, cut: true, newer })
  return send()
}

/** Files of the chat's folder whose path has these words, as the window's @ menu finds them. */
async function filesFor(chatId: string, query: string): Promise<string[]> {
  const chat = getChat(chatId)
  const root = chatCwd(chatId) ?? (chat ? getWorkspacePath(chat.workspaceId) : undefined)
  if (!root) return []
  const q = query.toLowerCase()
  const files = (await listProjectFilesShared(root)).filter((f) => !f.endsWith('/'))
  const hits = q ? files.filter((f) => f.toLowerCase().includes(q)) : files
  // The window lists them as they come. A phone shows fewer, so a match in the name goes first.
  const inName = (f: string): boolean =>
    f
      .slice(f.lastIndexOf('/') + 1)
      .toLowerCase()
      .includes(q)
  return [...hits.filter(inName), ...hits.filter((f) => !inName(f))].slice(0, FILES_SHOWN)
}

async function untilDone(chatId: string, on?: boolean): Promise<RpcResult> {
  const { setKeepGoingUntilDone, untilDoneOf } = await import('../conductor-tools')
  const { limitsText, MAX_CONTINUES } = await import('../../shared/keep-until-done')
  if (on !== undefined && !setKeepGoingUntilDone(chatId, on))
    return fail('unavailable', 'That did not work. Nothing was changed.')
  const s = untilDoneOf(chatId)
  return ok({
    on: s.on,
    count: s.count,
    max: MAX_CONTINUES,
    note: s.note,
    hint: `Sent on when it stops, until it says it is done: at most ${limitsText(getChatProvider(chatId) === 'claude')}. It waits when it spots a question or a step that is yours, but can miss one. It approves nothing.`
  } satisfies WireUntilDone)
}

/** The answer to one of this package's methods, or null when the method is not one it answers. */
export async function historyRpc(method: string, params: unknown): Promise<RpcResult | null> {
  if (!isHistoryMethod(method)) return null
  const named = chatParam.safeParse(params)
  if (!named.success) return fail('bad-params', named.error.message)
  if (!getChat(named.data.chatId)) return fail('not-found', 'no such chat')
  switch (method as HistoryMethod) {
    case 'history.before': {
      const p = beforeParams.safeParse(params)
      if (!p.success) return fail('bad-params', p.error.message)
      return ok(pageBefore(p.data.chatId, p.data.before))
    }
    case 'history.untilDone': {
      const p = untilDoneParams.safeParse(params)
      if (!p.success) return fail('bad-params', p.error.message)
      return untilDone(p.data.chatId, p.data.on)
    }
    case 'history.files': {
      const p = filesParams.safeParse(params)
      if (!p.success) return fail('bad-params', p.error.message)
      return ok({ files: await filesFor(p.data.chatId, p.data.query.trim()) })
    }
    case 'history.pins':
      return ok({ pins: await transcriptRequest<WirePin[]>('pins', named.data.chatId) })
    case 'history.pin': {
      const p = pinParams.safeParse(params)
      if (!p.success) return fail('bad-params', p.error.message)
      const { chatId, seq, id: own, on } = p.data
      const done = await transcriptRequest<string | null>('pin', chatId, { seq, id: own, on })
      if (!done)
        return fail(
          'not-found',
          'This message is not in the chat on the Mac, so it was not pinned.'
        )
      broadcastToWindows('chat:marked', { chatId, id: done, pinned: on })
      chatHistoryBus.emit('changed', chatId)
      return ok({ pins: await transcriptRequest<WirePin[]>('pins', chatId) })
    }
    case 'history.editResend': {
      const p = editParams.safeParse(params)
      if (!p.success) return fail('bad-params', p.error.message)
      const key = `${p.data.chatId} ${p.data.localId}`
      const first = editing.get(key)
      if (first) return first
      const run = editResend(p.data).finally(() => editing.delete(key))
      editing.set(key, run)
      return run
    }
    default:
      return null
  }
}
