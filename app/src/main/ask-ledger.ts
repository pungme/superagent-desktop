/**
 * The answers to ask blocks, wherever the question shows (shared/ask-link.ts has the rules). One
 * record per question (`askKey`: chat + words + options), kept across restarts, and the link from a
 * copy the Conductor relayed into Main's chat to the agent's question it is. Every click on any copy
 * goes through `answer`, which claims the question before anything is sent: a second click, on the
 * same copy or another, finds it answered and sends nothing. No Electron here: the store, the agent
 * chats and delivery are handed in (`createAskLedger(deps)`), so the rules are unit-tested.
 */
import type { ChoiceSpec } from '../shared/ask-block'
import {
  askKey,
  askSig,
  askView,
  choiceIn,
  leadTicket,
  matchRelayed,
  parseAskRef,
  mayAnswer,
  type AgentRef,
  receiptFor,
  recordCovers,
  wordsSig,
  type AskRecord,
  type AskVia,
  type AskView,
  type SourceAsk,
  type SourceNow
} from '../shared/ask-link'
import { askRisk } from '../shared/ask-answer'

/** One ask block in a chat's recent history, with the first message the chat got after it. */
export interface AskInChat {
  spec: ChoiceSpec
  at: number
  /** The person's message that PICKED its options (shared/ask-link.ts `askThread`). */
  nextText?: string
  /** Closed: picked, superseded by a newer ask, or closed by the agent. Absent = still open. */
  closed?: 'answer' | 'superseded' | 'resolved'
  /** When it closed (the message that closed it). */
  closedAt?: number
}

/** An agent of the Conductor, as the ledger reads it. */
export type Worker = AgentRef & { closed: boolean; closedAt?: number }

export interface LedgerDeps {
  load(): LedgerData
  save(data: LedgerData): void
  /** The agents of the Conductor whose Main this chat is; null when it is not a Main. */
  workersOf(chatId: string): Worker[] | null
  /** The ask blocks in a chat's recent history, oldest first. */
  asksIn(chatId: string): AskInChat[]
  /** The question the chat's agent waits on right now (its latest words, unanswered). */
  openAsk(chatId: string): ChoiceSpec | undefined
  /** A question as a window or a phone sends it back: long ones cut, empty options left out. */
  asSent?(spec: ChoiceSpec): ChoiceSpec
  /** Send the answer to an agent as the person's message. */
  deliver(chatId: string, text: string): Promise<{ ok: true } | { ok: false; error: string }>
  /** These chats' questions changed: windows and phones look again. */
  changed(chatIds: string[]): void
  /**
   * The person answered an agent's question. `copied`: the Conductor had put a copy of it in its own chat,
   * which now shows the answer by itself.
   */
  answered?(a: { chatId: string; text: string; via: AskVia; copied: boolean }): void
  /** Whether this chat is given an earlier answer when it asks again (a Conductor's agent); else one is never kept for that. */
  handsBack?(chatId: string): boolean
  /**
   * Whether anyone wrote to this chat since `since`, beyond the delivery of `answer` itself. Unknown counts as
   * yes: a "stop" must never lose to an older answer. Absent: nothing is ever handed back.
   */
  heardSince?(chatId: string, since: number, answer: string): boolean
  now(): number
}

/** An agent that still asks after this many reminders gets the person: something else is the matter. */
export const MAX_HANDED = 2

export interface LedgerData {
  records: Record<string, AskRecord>
  /** A relayed copy (Main's `askKey`) → the agent's question it is (the agent's `askKey`). */
  links: Record<string, string>
}

/** A copy's time (the window's message) and the agent's (the chat log) come from the same clock but
 *  are stamped at different moments: an ask up to this much after a copy may still be its source. */
export const RELAY_SLACK_MS = 5_000

/** Kept at most: the oldest records go first (an answered question months old needs no record). */
export const MAX_RECORDS = 2000

export interface AskRequest {
  chatId: string
  /** When the message with the ask was written; null when the window does not know (an older
   *  transcript row with no time, 2026-12-01 #224): the chat log's latest copy of it is used. */
  at: number | null
  spec: ChoiceSpec
  /** The agent's OPEN question (its card, a phone answering the card): nothing came after it. */
  open?: boolean
}

export type AnswerResult =
  | { ok: true; route: 'agent' | 'self'; view: AskView }
  | { ok: false; view: AskView; error?: string }

export function createAskLedger(deps: LedgerDeps): {
  viewOf(req: AskRequest): AskView
  viewsOf(reqs: AskRequest[]): AskView[]
  answer(
    req: AskRequest,
    answer: string | { aside: boolean },
    opts: { via: AskVia; deliver?: boolean; why?: string }
  ): Promise<AnswerResult>
  /** The answer recorded for a chat's own question since `since` (a click, "Other…"), or none. */
  answeredRecord(chatId: string, spec: ChoiceSpec, since: number): AskRecord | undefined
  /**
   * The agent asked again what the person answered for this exact scope: `give` hands it that answer. Only
   * when it arrived is this asking settled; until then, and when it did not arrive, it is the person's.
   */
  handBack(chatId: string, spec: ChoiceSpec, give: (r: AskRecord) => Promise<boolean>): Promise<AskRecord | undefined>
  /** Records whose question lives in one of these chats, answered since `since`. */
  answeredIn(chatIds: string[], since: number): (AskRecord & { chatId: string })[]
  /** The agent's question a relayed copy is, or null (for tests and the phone). */
  sourceOf(req: AskRequest): { chatId: string; key: string } | null
  /** When a relayed copy's question was answered or closed at its agent (card, phone, its chat); undefined while open or when it is Main's own. */
  closedElsewhere(req: AskRequest): number | undefined
} {
  let data: LedgerData | null = null
  const get = (): LedgerData => {
    if (!data) {
      try {
        const d = deps.load()
        data = { records: d.records ?? {}, links: d.links ?? {} }
      } catch {
        data = { records: {}, links: {} }
      }
    }
    return data
  }
  const save = (): void => {
    const d = get()
    const keys = Object.keys(d.records)
    if (keys.length > MAX_RECORDS) {
      keys
        .sort((a, b) => d.records[a].at - d.records[b].at)
        .slice(0, keys.length - MAX_RECORDS)
        .forEach((k) => delete d.records[k])
    }
    const links = Object.keys(d.links)
    if (links.length > MAX_RECORDS)
      links.slice(0, links.length - MAX_RECORDS).forEach((k) => delete d.links[k])
    try {
      deps.save(d)
    } catch {
      // a record that could not be written still holds for this run
    }
  }
  const chatOf = (key: string): string => key.slice(0, key.indexOf('#'))
  /** The person said something newer to this agent: no older answer is given to it again. */
  const forgetOlder = (chatId: string): void => {
    for (const [k, r] of Object.entries(get().records)) if (chatOf(k) === chatId) delete r.until
  }

  /**
   * A phone sends a question back without the scope it cannot read: it is the chat's question with the same
   * words. When several scopes used those words and nothing says which one was read, it stays as it
   * came and matches none: a go never lands on a scope the person may not have seen.
   */
  const whole = (req: AskRequest): AskRequest => {
    const same = deps.asksIn(req.chatId).filter((a) => wordsSig(a.spec) === wordsSig(req.spec))
    if (req.spec.scope) {
      // A window cuts long hints: taken for the chat's question only when it is exactly that one, cut.
      const sig = askSig(req.spec)
      if (!deps.asSent || same.some((a) => askSig(a.spec) === sig)) return req
      const cut = same.find((a) => askSig(deps.asSent!(a.spec)) === sig)
      return cut ? { ...req, spec: { ...req.spec, options: cut.spec.options, next: cut.spec.next, question: cut.spec.question } } : req
    }
    if (!same.some((a) => a.spec.scope)) return req
    const at = req.at
    const near = at == null ? same : same.filter((a) => Math.abs(a.at - at) <= RELAY_SLACK_MS)
    if (!near.length || new Set(near.map((a) => askSig(a.spec))).size > 1) return req
    const { agent, ask } = req.spec as { agent?: unknown; ask?: unknown }
    return {
      ...req,
      spec: { ...near[near.length - 1].spec, ...(agent != null ? { agent } : {}), ...(ask != null ? { ask } : {}) } as ChoiceSpec
    }
  }

  /**
   * Whether an agent's ask may be the source of a copy written at `copyAt`. A copy is written after
   * the agent asked (an ask newer than the copy is another question) and while it was still open:
   * a question the agent had already closed, or an agent already closed, when Main wrote its block
   * makes that block Main's OWN question, even with the same words (2026-12-21, opencrew: the
   * Conductor's "Deploy the landing to opencrew.eu now?" at 15:34 was tied to #387's alike ask of
   * 09:33, closed hours before, and greyed out "No longer open: #387 moved on" unanswered).
   * Main's hidden reference (`"ask": "387/…"`) is a relay by its own word and always counts.
   */
  const mayBeSource = (
    a: AskInChat,
    w: Worker,
    copyAt: number | null,
    byRef: boolean
  ): boolean => {
    if (copyAt == null) return true
    if (a.at > copyAt + RELAY_SLACK_MS) return false
    if (byRef) return true
    if (a.closedAt != null && a.closedAt < copyAt - RELAY_SLACK_MS) return false
    if (w.closedAt != null && w.closedAt < copyAt - RELAY_SLACK_MS) return false
    return true
  }

  /** The agent's question a copy in Main's chat relays: the saved link, else a fresh match. */
  const linkOf = (req: AskRequest, ownKey: string): { key: string; agent: Worker } | null => {
    const workers = deps.workersOf(req.chatId)
    if (!workers || !workers.length) return null
    const d = get()
    const ref = parseAskRef((req.spec as { ask?: unknown }).ask)
    const saved = d.links[ownKey]
    if (saved) {
      const w = workers.find((x) => x.chatId === chatOf(saved))
      if (w) {
        // The link is kept per question, not per copy: a later copy with the same words that Main
        // wrote after the agent's ask had closed is Main's own question (the check above).
        const sig = saved.slice(saved.indexOf('#') + 1)
        const asks = deps.asksIn(w.chatId).filter((a) => askSig(a.spec) === sig)
        const inTime = req.at == null ? asks : asks.filter((a) => a.at <= req.at! + RELAY_SLACK_MS)
        const last = inTime[inTime.length - 1]
        // An ask that scrolled out of the chat's tail is judged by the agent alone.
        const ok = last
          ? mayBeSource(last, w, req.at, !!ref)
          : !!ref || req.at == null || w.closedAt == null || w.closedAt >= req.at - RELAY_SLACK_MS
        if (ok) return { key: saved, agent: w }
        return null
      }
    }
    const named = ref?.ticket ?? leadTicket(req.spec)
    const pool = named != null ? workers.filter((w) => w.ticket === named) : workers
    const sources: SourceAsk[] = []
    // An agent closed before this copy was written cannot be its source (mayBeSource says no to each
    // of its asks), so its messages are not read: that was 300 of every closed agent's, ~400 ms at the
    // first question looked at after a start.
    const gone = (w: Worker): boolean =>
      !ref && req.at != null && w.closedAt != null && w.closedAt < req.at - RELAY_SLACK_MS
    for (const w of pool)
      for (const a of gone(w) ? [] : deps.asksIn(w.chatId))
        if (mayBeSource(a, w, req.at, !!ref))
          sources.push({
            chatId: w.chatId,
            ticket: w.ticket,
            title: w.title,
            spec: a.spec,
            at: a.at
          })
    const hit = matchRelayed(req.spec, sources)
    if (!hit) return null
    const key = askKey(hit.chatId, hit.spec)
    d.links[ownKey] = key
    save()
    return { key, agent: workers.find((w) => w.chatId === hit.chatId)! }
  }

  const sourceNow = (
    key: string,
    agent: Worker,
    copyAt: number | null
  ): SourceNow | null => {
    const sig = key.slice(key.indexOf('#') + 1)
    const asks = deps.asksIn(agent.chatId).filter((a) => askSig(a.spec) === sig)
    // The ask this copy relays: the newest one asked before the copy was written. An agent that
    // asks the same thing again later has a NEW question; the old copy keeps the old one.
    const before = copyAt == null ? asks : asks.filter((a) => a.at <= copyAt + RELAY_SLACK_MS)
    const first = before[before.length - 1]
    const ref: AgentRef = { chatId: agent.chatId, ticket: agent.ticket, title: agent.title }
    if (!first) return { agent: ref, at: 0, open: false, closed: agent.closed }
    // The agent asking the very same question again, with nothing in between (its next ask block
    // replaced it word for word), is still that question: the copy follows it. 2026-12-21, #590
    // re-asked "Update them too?" after a side task and the relayed copy read "#590 moved on"
    // while its card still asked. A question answered and then asked again stays two questions.
    const all = deps.asksIn(agent.chatId)
    let i = all.indexOf(first)
    while (
      i >= 0 &&
      all[i].closed === 'superseded' &&
      i + 1 < all.length &&
      askSig(all[i + 1].spec) === sig
    )
      i++
    const last = i >= 0 ? all[i] : first
    const newest = last === asks[asks.length - 1]
    const open =
      newest &&
      !last.closed &&
      !agent.closed &&
      (() => {
        const o = deps.openAsk(agent.chatId)
        return !!o && askSig(o) === sig
      })()
    return {
      agent: ref,
      at: last.at,
      open,
      ...(last.nextText != null ? { answerText: last.nextText } : {}),
      ...(agent.closed ? { closed: true } : {})
    }
  }

  const resolve = (
    asked: AskRequest
  ): { view: AskView; ownKey: string; sourceKey?: string; agentChat?: string } => {
    // No time given (a card, a phone answering the agent's open question): it is the latest ask of
    // that question in the chat, so an answer to an earlier, identical question does not count.
    let req = whole(asked)
    if (req.at == null) {
      const sig0 = askSig(req.spec)
      const latest = deps
        .asksIn(req.chatId)
        .filter((a) => askSig(a.spec) === sig0)
        .pop()
      if (latest) req = { ...req, at: latest.at }
    }
    const cardLike = asked.open === true
    const ownKey = askKey(req.chatId, req.spec)
    const d = get()
    const own = d.records[ownKey]
    const link = linkOf(req, ownKey)
    if (link) {
      const source = sourceNow(link.key, link.agent, req.at)
      const view = askView({
        spec: req.spec,
        at: req.at,
        own,
        ...(source ? { source } : {}),
        sourceRecord: d.records[link.key]
      })
      return { view, ownKey, sourceKey: link.key, agentChat: link.agent.chatId }
    }
    // An ask in its own chat: the message after it, when the chat says.
    let nextText: string | undefined
    const sig = askSig(req.spec)
    const mine = deps.asksIn(req.chatId).filter((a) => askSig(a.spec) === sig)
    const near =
      req.at == null
        ? mine[mine.length - 1]
        : mine.reduce<AskInChat | undefined>(
            (best, a) =>
              !best || Math.abs(a.at - req.at!) < Math.abs(best.at - req.at!) ? a : best,
            undefined
          )
    if (near && (req.at == null || Math.abs(near.at - req.at) < 5 * 60_000))
      nextText = near.nextText
    // A card asks about the agent's OPEN question: nothing after it yet by definition.
    if (cardLike) nextText = undefined
    return {
      view: askView({ spec: req.spec, at: req.at, own, ...(nextText != null ? { nextText } : {}) }),
      ownKey
    }
  }

  /**
   * An answer that goes straight to the agent (a card, a phone, a notification) names the question the person
   * read. If that one is over (answered in words, or the agent asked something newer), a bare "Yes" would
   * reach the next question instead: it is refused. The very same question asked again, with nothing in
   * between, is still that question.
   */
  const overtaken = (req: AskRequest): boolean => {
    const sigOf = (s: ChoiceSpec): string => askSig(deps.asSent?.(s) ?? s)
    const sig = sigOf(req.spec)
    const now = deps.openAsk(req.chatId)
    if (now) return sigOf(now) !== sig
    const all = deps.asksIn(req.chatId)
    const same = all.filter((a) => sigOf(a.spec) === sig)
    const at = req.at
    const near =
      at == null ? same[same.length - 1] : same.reduce<AskInChat | undefined>((b, a) => (!b || Math.abs(a.at - at) < Math.abs(b.at - at) ? a : b), undefined)
    if (!near) return false
    let i = all.indexOf(near)
    while (all[i].closed === 'superseded' && i + 1 < all.length && sigOf(all[i + 1].spec) === sig) i++
    return !!all[i].closed
  }

  return {
    viewOf: (req) => resolve(req).view,
    viewsOf: (reqs) => reqs.map((r) => resolve(r).view),
    sourceOf(req) {
      const r = resolve(req)
      return r.sourceKey && r.agentChat ? { chatId: r.agentChat, key: r.sourceKey } : null
    },
    closedElsewhere(req) {
      const r = resolve(req)
      if (!r.sourceKey || !r.agentChat || r.view.state === 'open' || r.view.state === 'aside') return undefined
      const rec = get().records[r.sourceKey]
      if (rec && !rec.aside && rec.at >= (req.at ?? 0) - 2_000) return rec.at
      const sig = r.sourceKey.slice(r.sourceKey.indexOf('#') + 1)
      return deps.asksIn(r.agentChat).filter((a) => askSig(a.spec) === sig).pop()?.closedAt
    },
    async answer(asked, answer, opts) {
      const req = whole(asked)
      const r = resolve(req)
      const d = get()
      const now = deps.now()
      const target = r.sourceKey ?? r.ownKey
      const touched = [req.chatId, ...(r.agentChat ? [r.agentChat] : [])]
      if (typeof answer !== 'string') {
        if (answer.aside) {
          if (r.view.state !== 'open') return { ok: false, view: r.view }
          forgetOlder(chatOf(target))
          d.records[target] = { aside: true, at: now, via: opts.via, q: short(req.spec) }
        } else {
          for (const k of [target, r.ownKey]) if (d.records[k]?.aside) delete d.records[k]
        }
        save()
        deps.changed(touched)
        return { ok: true, route: 'self', view: resolve(req).view }
      }
      const text = answer.trim()
      // The no-double-answer rule: claimed here, before any await, so two clicks cannot both send.
      if (!text || !mayAnswer(r.view)) return { ok: false, view: r.view }
      if (!r.sourceKey && (req.open || opts.deliver) && overtaken(req)) return { ok: false, view: { state: 'gone' } }
      const picked = choiceIn(text, req.spec)
      const rec: AskRecord = {
        choice: picked.length ? picked : [text],
        at: now,
        // A click on Main's relayed copy reads "in the Conductor" on the agent's own copies.
        via: r.sourceKey && opts.via === 'chat' ? 'conductor' : opts.via,
        q: short(req.spec),
        ...(opts.via === 'auto' && opts.why ? { why: opts.why.slice(0, 300) } : {})
      }
      const before = {
        own: d.records[r.ownKey],
        src: r.sourceKey ? d.records[r.sourceKey] : undefined
      }
      forgetOlder(chatOf(target))
      d.records[r.ownKey] = rec
      if (r.sourceKey) d.records[r.sourceKey] = rec
      save()
      deps.changed(touched)
      const to = r.agentChat ?? (opts.deliver ? req.chatId : null)
      const tell = (): void =>
        deps.answered?.({
          chatId: r.agentChat ?? req.chatId,
          text,
          via: rec.via!,
          copied: Object.values(d.links).includes(target)
        })
      const hold = (): void => {
        // The Conductor's own answer is never told as the person's; one overtaken while it was sent holds nothing.
        if (rec.via === 'auto' || d.records[target] !== rec || !deps.handsBack?.(chatOf(target))) return
        Object.assign(rec, receiptFor(req.spec, picked, !!askRisk(req.spec), now))
        save()
      }
      if (!to) {
        hold()
        tell()
        return { ok: true, route: 'self', view: resolve(req).view }
      }
      let sent: { ok: true } | { ok: false; error: string }
      try {
        sent = await deps.deliver(to, text)
      } catch (e) {
        sent = { ok: false, error: e instanceof Error ? e.message : 'could not send' }
      }
      if (!sent.ok) {
        // Not delivered: the question is open again, as it was.
        const put = (k: string, v: AskRecord | undefined): void => {
          if (v) d.records[k] = v
          else delete d.records[k]
        }
        put(r.ownKey, before.own)
        if (r.sourceKey) put(r.sourceKey, before.src)
        save()
        deps.changed(touched)
        return { ok: false, view: resolve(req).view, error: sent.error }
      }
      hold()
      tell()
      return { ok: true, route: 'agent', view: resolve(req).view }
    },
    answeredRecord(chatId, spec, since) {
      const r = get().records[askKey(chatId, spec)]
      return r && !r.aside && recordCovers(r, since) ? r : undefined
    },
    async handBack(chatId, spec, give) {
      const key = askKey(chatId, spec)
      const r = get().records[key]
      const at = deps.asksIn(chatId).filter((a) => askSig(a.spec) === askSig(spec)).pop()?.at
      // Answered after it asked: an ordinary answer, already delivered.
      if (!r || r.aside || r.until == null || at == null || r.at >= at - 2_000 || at > r.until) return undefined
      // Judged on the agent's own words too: the copy the person answered may have been worded more mildly.
      if (!receiptFor(spec, r.choice ?? [], !!askRisk(spec), r.at)) return undefined
      if ((r.handed ?? 0) >= MAX_HANDED || (deps.heardSince?.(chatId, r.at, (r.choice ?? []).join(', ')) ?? true)) {
        delete r.until
        save()
        return undefined
      }
      if (!(await give(r).catch(() => false))) return undefined
      // Answered afresh on its card meanwhile: that answer stands by itself.
      if (get().records[key] !== r) return get().records[key]
      r.handed = (r.handed ?? 0) + 1
      r.handedFor = at
      save()
      deps.changed([chatId])
      return r
    },
    answeredIn(chatIds, since) {
      const want = new Set(chatIds)
      const d = get()
      return Object.entries(d.records)
        .filter(([k, v]) => want.has(chatOf(k)) && v.at >= since && !v.aside)
        .map(([k, v]) => ({ ...v, chatId: chatOf(k) }))
        .sort((a, b) => b.at - a.at)
    }
  }
}

function short(spec: ChoiceSpec): string {
  const q = (spec.question ?? '').replace(/\s+/g, ' ').trim()
  return q.length > 140 ? q.slice(0, 137) + '…' : q
}
