/**
 * The ask ledger wired to the app (main/ask-ledger.ts has the rules): records in kv `askLedger`,
 * agents from the Conductor's rows, asks from the chat log, delivery like a click on a card, and
 * `asks:changed` to every window. IPC: `asks:views` (what each copy shows) and `asks:answer` (the
 * only way a click answers: claimed first, so a stale copy never sends a second answer).
 */
import { ipcMain } from 'electron'
import { type ChoiceSpec } from '../shared/ask-block'
import { askThread, type AskVia, type ThreadRow } from '../shared/ask-link'
import { answerLine } from '../shared/decisions'
import { createAskLedger, type AskInChat, type AskRequest, type LedgerData } from './ask-ledger'
import { conductorOfMain, conductorOfWorker, listSessions } from './conductor-store'
import { namesIncognito } from './incognito-ids'
import { getDb, kvGet, kvSet, glanceChatTexts, lastChatEventSeq, onChatsCleared } from './store'
import { broadcastToWindows } from './util'

const KV = 'askLedger'
/** How far back a chat's asks are read (messages, not tool rows). */
const TAIL = 300

let openAskProbe: (chatId: string) => ChoiceSpec | undefined = () => undefined
/** conductor-tools hands in `pendingAskOf` (no import: the cycle broke start-up once). */
export function setOpenAskProbe(fn: (chatId: string) => ChoiceSpec | undefined): void {
  openAskProbe = fn
}
let changedProbe: (workspaceId: string) => void = () => undefined
let forgetProbe: (chatId: string) => void = () => undefined
/** conductor-tools hands in its `changed` so cards look again too, and drops what it kept of a chat's open question. */
export function setAskChangedProbe(fn: (workspaceId: string) => void, forget: (chatId: string) => void): void {
  changedProbe = fn
  forgetProbe = forget
}

/** What a chat's messages say about its asks, good until its next event (its highest seq). */
const asksCache = new Map<string, { seq: number; asks: AskInChat[] }>()

/** A chat's message rows as the ask rule reads them (user / assistant, Superagent's notices marked). */
export function threadRows(rows: { ts: number; kind: string; data: string }[]): ThreadRow[] {
  const out: ThreadRow[] = []
  for (const row of rows) {
    if (row.kind !== 'user' && row.kind !== 'assistant') continue
    let d: { kind?: string; text?: string; source?: string; via?: string }
    try {
      d = JSON.parse(row.data)
    } catch {
      continue
    }
    const text = d.text ?? ''
    if (!text.trim()) continue
    out.push({
      kind: row.kind,
      text,
      at: row.ts,
      ...(row.kind === 'user' && (d.source === 'superagent' || /^\s*\[(?:Superagent|Conductor)\]/.test(text))
        ? { notice: true }
        : row.kind === 'user' && d.via === 'conductor'
          ? { conductor: true }
          : {})
    })
  }
  return out
}

/**
 * Whether the person or the Conductor wrote to a chat since `since`, beyond the one message that is `answer`.
 * Yes too when the answer itself is not there to be seen (cleared, scrolled out): then nobody can tell.
 */
export function heardSince(rows: { ts: number; kind: string; data: string }[], since: number, answer: string): boolean {
  let arrived = false
  for (const row of rows) {
    if (row.kind !== 'user' || row.ts < since) continue
    let d: { text?: string; source?: string }
    try {
      d = JSON.parse(row.data)
    } catch {
      return true
    }
    if (d.source === 'superagent') continue
    if (arrived || (d.text ?? '').trim() !== answer) return true
    arrived = true
  }
  return !arrived
}

/** The ask blocks in a chat's last messages and what became of each. */
export function asksInChat(chatId: string): AskInChat[] {
  let seq = -1
  let out: AskInChat[] = []
  try {
    seq = lastChatEventSeq(chatId)
    const hit = asksCache.get(chatId)
    if (hit && hit.seq === seq) return hit.asks
    // One rule for every copy (shared/ask-link.ts `askThread`): only a pick, a newer ask or the
    // agent closing it closes a question; follow-ups and questions back leave it open.
    out = askThread(threadRows(glanceChatTexts(chatId, TAIL))).map((a) => ({
      spec: a.spec,
      at: a.at,
      ...(a.answerText != null ? { nextText: a.answerText } : {}),
      ...(a.closed ? { closed: a.closed } : {}),
      ...(a.closedAt != null ? { closedAt: a.closedAt } : {})
    }))
  } catch {
    return [] // the store is gone (quitting)
  }
  asksCache.set(chatId, { seq, asks: out })
  return out
}

function workspaceOf(chatId: string): string | null {
  const db = getDb()
  return (
    conductorOfWorker(db, chatId)?.workspaceId ?? conductorOfMain(db, chatId)?.workspaceId ?? null
  )
}

export const ledger = createAskLedger({
  load: () => {
    const raw = kvGet(KV)
    return raw ? (JSON.parse(raw) as LedgerData) : { records: {}, links: {} }
  },
  save: (d) => {
    // The words of an incognito chat's questions stay in memory (`d` itself).
    const not = <T>(all: Record<string, T>): Record<string, T> =>
      Object.fromEntries(Object.entries(all).filter(([k, v]) => !namesIncognito(k) && !namesIncognito(JSON.stringify(v))))
    kvSet(KV, JSON.stringify({ records: not(d.records), links: not(d.links) }))
  },
  workersOf: (chatId) => {
    const db = getDb()
    const info = conductorOfMain(db, chatId)
    if (!info) return null
    return listSessions(db, info.workspaceId, { includeClosed: true }).map((r) => ({
      chatId: r.chatId,
      ticket: r.ticket,
      title: r.title,
      closed: r.closedAt != null,
      ...(r.closedAt != null ? { closedAt: r.closedAt } : {})
    }))
  },
  asksIn: asksInChat,
  openAsk: (chatId) => openAskProbe(chatId),
  asSent: (s) => spec(s) ?? s,
  deliver: async (chatId, text) => {
    const { askFromDot } = await import('./companion/rpc')
    return askFromDot(chatId, text.slice(0, 20_000))
  },
  changed: (chatIds) => {
    for (const id of chatIds) {
      asksCache.delete(id)
      forgetProbe(id)
    }
    broadcastToWindows('asks:changed', { chatIds })
    const seen = new Set<string>()
    for (const id of chatIds) {
      const ws = workspaceOf(id)
      if (ws && !seen.has(ws)) {
        seen.add(ws)
        changedProbe(ws)
      }
    }
  },
  answered: ({ chatId, text, via, copied }) => {
    if (copied || via === 'auto') return
    try {
      const w = conductorOfWorker(getDb(), chatId)
      if (!w) return
      const r = listSessions(getDb(), w.workspaceId).find((x) => x.chatId === chatId)
      const short = text.replace(/\s+/g, ' ')
      const line = answerLine({
        text: short.length > 160 ? short.slice(0, 157) + '…' : short,
        phone: via === 'phone',
        ticket: r?.ticket,
        title: r?.title
      })
      broadcastToWindows('chat:notice', { chatId: w.chatId, text: line })
      void import('./companion/log')
        .then(({ record }) => record(w.chatId, { kind: 'notice', text: line }))
        .catch(() => undefined)
    } catch {
      // the store is gone (quitting)
    }
  },
  handsBack: (chatId) => !!conductorOfWorker(getDb(), chatId),
  heardSince: (chatId, since, answer) => {
    try {
      return heardSince(glanceChatTexts(chatId, TAIL), since, answer)
    } catch {
      return true // the store is gone (quitting)
    }
  },
  now: () => Date.now()
})

/** A new message in a chat: its asks are read again on the next look. */
export function forgetAsksOf(chatId: string): void {
  asksCache.delete(chatId)
}

function spec(v: unknown): ChoiceSpec | null {
  if (!v || typeof v !== 'object') return null
  const o = v as {
    scope?: unknown
    next?: unknown
    question?: unknown
    multiple?: unknown
    options?: unknown
    agent?: unknown
    ask?: unknown
  }
  if (!Array.isArray(o.options) || !o.options.length) return null
  const options = o.options
    .filter(
      (x): x is { label: string; hint?: string } =>
        !!x && typeof (x as { label?: unknown }).label === 'string' && !!(x as { label: string }).label.trim()
    )
    .slice(0, 12)
    .map((x) => ({
      label: String(x.label).slice(0, 300),
      ...(x.hint ? { hint: String(x.hint).slice(0, 400) } : {})
    }))
  if (!options.length) return null
  return {
    ...(typeof o.question === 'string' ? { question: o.question.slice(0, 2000) } : {}),
    ...(typeof o.scope === 'string' ? { scope: o.scope } : {}),
    ...(typeof o.next === 'string' ? { next: o.next } : {}),
    multiple: o.multiple === true,
    options,
    ...(typeof o.agent === 'number' || typeof o.agent === 'string' ? { agent: o.agent } : {}),
    ...(typeof o.ask === 'string' ? { ask: o.ask.slice(0, 40) } : {})
  } as ChoiceSpec
}

/** A request from a window or a phone, checked: an unknown shape is no request. */
export function askRequest(v: unknown): AskRequest | null {
  if (!v || typeof v !== 'object') return null
  const o = v as { chatId?: unknown; at?: unknown; spec?: unknown; open?: unknown }
  const s = spec(o.spec)
  if (typeof o.chatId !== 'string' || !o.chatId || !s) return null
  const at = typeof o.at === 'number' && Number.isFinite(o.at) ? o.at : null
  return { chatId: o.chatId, at, spec: s, ...(o.open === true ? { open: true } : {}) }
}

const VIA: AskVia[] = ['card', 'chat', 'conductor', 'phone']

export function registerAskIpc(): void {
  // An emptied chat counts its events from 1 again, maybe up to the number kept here before anyone looks.
  onChatsCleared((chatIds) => chatIds.forEach(forgetAsksOf))
  ipcMain.handle('asks:views', (_e, reqs: unknown) => {
    if (!Array.isArray(reqs)) return []
    return reqs.slice(0, 200).map((r) => {
      const req = askRequest(r)
      try {
        return req ? ledger.viewOf(req) : { state: 'open' }
      } catch {
        return { state: 'open' }
      }
    })
  })
  ipcMain.handle('asks:answer', async (_e, r: unknown, answer: unknown, opts: unknown) => {
    const req = askRequest(r)
    if (!req) return { ok: false, view: { state: 'open' }, error: 'bad request' }
    const o = (opts ?? {}) as { via?: unknown; deliver?: unknown }
    const via = VIA.includes(o.via as AskVia) ? (o.via as AskVia) : 'chat'
    // Delivering to a chat itself is for an agent of a Conductor only (the card); a chat's own
    // window sends its answer through its composer.
    const deliver = o.deliver === true && !!conductorOfWorker(getDb(), req.chatId)
    const a =
      typeof answer === 'string'
        ? answer.slice(0, 20_000)
        : answer && typeof answer === 'object' && 'aside' in answer
          ? { aside: (answer as { aside: unknown }).aside === true }
          : null
    if (a == null) return { ok: false, view: ledger.viewOf(req), error: 'bad answer' }
    return ledger.answer(req, a, { via, deliver })
  })
}
