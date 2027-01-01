import { randomBytes } from 'node:crypto'
import {
  GAP, isOpen, notReady, replyNote, unprovenNote,
  type Card, type InboxDid, type InboxRun, type InboxState, type InboxStyle, type InboxTrouble, type QuietMail, type Unanswered
} from '../../shared/inbox'
import {
  alarmOf, asksSecret, bulkOf, cardOf, DAY, draftOf, FINDER_SYSTEM, finderPrompt, foundOf, habitOf, inOrder, isLoginCode, joined, namesOf, nudgePrompt, oneLine,
  ownPart, plain, READER_SYSTEM, readerPrompt, readingOf, rewritePrompt, sameTalk, styleOf, whoNeverAnswered, WRITER_SYSTEM,
  type Mail, type MailHead, type Passage, type Reading, type SentMail
} from '../../shared/inbox-read'
import { MailError } from '../mail-draft'
import type { Said } from './agent'

/**
 * Inbox at work. Everything it touches is handed in, so the whole of it runs in a test on a made-up
 * mailbox. The one way to a model is `ask`, which is started without tools; the one way out is `send`,
 * which asks the person each time.
 */
export interface Kept {
  cards: Card[]
  unanswered: Unanswered[]
  quiet: QuietMail[]
  done?: InboxState['done']
  /** Mails read, by Mail's number, with when they came: never read twice. */
  known: Record<string, number>
  /** How the person's own mails and changes open and close. No sentences. */
  habits: InboxStyle[]
  style: InboxStyle
  /** The person cleared it: what older sent mails show no longer counts. */
  styleSince?: number
  projects: { name: string; path: string }[]
  /** The names the person's own accounts go by: only these may stand under a learned sign-off. */
  names: string[]
  /** When a card file could not be opened (cards-file.ts). Until the person has seen it. */
  lost?: number
  /** Where reading goes on, when that is earlier than the last round's start. */
  from?: number
}
export const EMPTY: Kept = { cards: [], unanswered: [], quiet: [], known: {}, habits: [], style: {}, projects: [], names: [] }

export interface InboxMail {
  addresses(): Promise<string[]>
  list(since: number, max: number): Promise<{ total: number; mails: MailHead[] }>
  mails(ids: number[]): Promise<(Omit<Mail, keyof MailHead> & { id: number })[]>
  heard(since: number): Promise<{ address: string; at: number }[]>
  /** `me.name` is what Mail sends as the person's own name. */
  sent(since: number, max: number): Promise<SentMail[]>
  save(m: OutMail): Promise<void>
  /** Shows the person the whole mail and sends it only after their yes. `signal`: Inbox was deleted, so the question goes and nothing is sent. */
  send(m: OutMail, signal: AbortSignal): Promise<'sent' | 'no'>
}
export interface OutMail {
  to: string[]
  from: string
  subject: string
  body: string
  /** Said on the send question only: the mail asks for its answers to go elsewhere, or its sender is in doubt. */
  careful?: string
}
export interface EngineDeps {
  mail: InboxMail
  ask: (system: string, prompt: string, signal: AbortSignal) => Promise<Said>
  passages: (question: string, words: string[], projects: Kept['projects'], signal: AbortSignal) => Promise<Passage[]>
  load: () => Kept
  keep: (k: Kept) => void
  /** The earlier cards put together with these, once a file that could not be opened can be (cards-file.ts). */
  back?: (k: Kept) => Kept | null
  changed: () => void
  language: string
  now?: () => number
}

/** Read one by one in a round; the rest is said, never dropped and never filed. */
export const ONE_ROUND = 60
/** As many newsletters and notices again, after the people: each is a question to the model too. */
export const AUTO_ROUND = 60
const LISTED = 400
const AT_ONCE = 5
const BATCH = 8
export const FIRST_DAYS = 3
const QUIET_KEPT = 400
/** A card nobody touched goes after this, with its draft; one with a date still to come stays until then. The first screen says so. */
export const KEPT_DAYS = 45

type Did = InboxDid
const no = (why: string): Did => ({ ok: false, why })
const OK: Did = { ok: true }
const GONE = 'That agent is gone.'

export class Inbox {
  private k: Kept
  run?: InboxRun
  trouble?: InboxTrouble
  addresses: string[] = []
  busy: InboxState['busy'] = {}
  private stopper?: AbortController
  /** Ends with `close`: what is done to a card stops. */
  private life = new AbortController()
  private mark = (): string => randomBytes(8).toString('hex')
  private now: () => number

  constructor(private d: EngineDeps) {
    this.k = { ...structuredClone(EMPTY), ...d.load() }
    this.now = d.now ?? Date.now
    this.prune()
  }

  view(): Pick<InboxState, 'run' | 'done' | 'trouble' | 'lost' | 'cards' | 'unanswered' | 'quiet' | 'style' | 'projects' | 'busy' | 'addresses'> {
    this.takeBack()
    this.prune()
    const { cards, unanswered, quiet, style, projects, done, lost } = this.k
    return {
      cards: inOrder(cards, this.now()), unanswered, quiet, style, projects, busy: { ...this.busy }, addresses: this.addresses,
      ...(done ? { done } : {}), ...(lost ? { lost } : {}), ...(this.run ? { run: { ...this.run, now: [...this.run.now] } } : {}), ...(this.trouble ? { trouble: this.trouble } : {})
    }
  }
  /** Not while something is read or done to a card: what it holds would be another one. */
  private takeBack(): void {
    if (this.run || this.life.signal.aborted || Object.keys(this.busy).length) return
    const all = this.d.back?.(this.k)
    if (!all) return
    this.k = all
    this.save_()
  }
  private tell(save = true): void {
    this.takeBack()
    if (save) this.save_()
    this.d.changed()
  }
  private today(): string {
    return new Date(this.now()).toLocaleDateString('en-GB', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })
  }

  stop(): void {
    this.stopper?.abort()
  }
  /** Deleted: from here on it starts nothing, sends nothing and writes nothing to the disk. */
  close(): void {
    this.life.abort()
    this.stop()
  }
  /** It could not be deleted after all: it goes on, with everything it had. */
  reopen(): void {
    this.life = new AbortController()
    this.tell()
  }
  private save_(): void {
    if (!this.life.signal.aborted) this.d.keep(this.k)
  }

  /** The one action. `days`: look further back than since the last time. */
  async read(o: { days?: number; own?: true } = {}): Promise<Did> {
    if (this.life.signal.aborted) return no(GONE)
    if (this.run) return no('It is reading already.')
    const at = this.now()
    const last = this.k.done && !this.k.done.left && !o.days ? this.k.done.at - 60 * 60_000 : this.k.done?.since
    const since = o.days ? at - o.days * DAY : Math.min(at, Math.max(Math.min(last ?? at - FIRST_DAYS * DAY, this.k.from ?? at), at - 30 * DAY))
    // Going on where it ended, stopped or at the end of a round, is the same reading: its count goes on too.
    const before = !o.days && this.k.done?.left ? this.k.done.read : 0
    const stopper = (this.stopper = new AbortController())
    const { signal } = stopper
    const run: InboxRun = (this.run = { at, of: 0, read: 0, since, now: [] })
    this.trouble = undefined
    this.tell(false)
    try {
      this.addresses = (await this.d.mail.addresses()).map((a) => a.toLowerCase())
      this.k.names = [...new Set([...this.addresses.flatMap((address) => namesOf({ name: '', address })), ...this.k.names])].slice(0, 40)
      if (!this.addresses.length) throw new MailError('script', 'Apple Mail has no mail account yet. Add one in Mail, then read again.')
      // What was read already does not take the place of what was not.
      const had = Object.values(this.k.known).filter((x) => x > since).length
      const { total, mails } = await this.d.mail.list(since, LISTED + had)
      this.settleAnswered(mails)
      const mine = new Set(this.addresses)
      const fresh = mails.filter((m) => !this.k.known[m.id] && !mine.has(m.from.address))
      for (const m of fresh.filter((m) => m.answered)) this.quiet(m, 'answered')
      const open = fresh.filter((m) => !m.answered)
      const beyond = Math.max(0, total - mails.length)
      run.of = open.length
      this.tell()
      const others = this.whoWaits(at, signal).catch((e) => console.error('[inbox] who never answered', e))
      const rest = await this.readAll(open, run, signal)
      const left = rest.left + beyond
      await others
      if (this.trouble) return OK
      if (signal.aborted) {
        this.trouble = { why: 'stopped', text: 'You stopped it.' }
        return OK
      }
      if (!o.days || since <= (this.k.from ?? since)) delete this.k.from
      this.k.done = { at, since, read: before + run.read, of: before + open.length + beyond, left, ...(rest.auto ? { leftAuto: rest.auto } : {}), ...(o.own ? { own: true as const } : {}) }
      return OK
    } catch (e) {
      this.trouble = mailTrouble(e)
      return no(this.trouble.text)
    } finally {
      // Stopped half way, the next round starts at the same day and skips what is known.
      if (this.trouble && run.of) this.k.done = { at, since, read: before + run.read, of: before + run.of, left: Math.max(1, run.of - run.read) }
      this.run = undefined
      this.stopper = undefined
      this.forgetOld()
      this.tell()
    }
  }

  /** Answered in Mail itself meanwhile: its card is done. */
  private settleAnswered(mails: MailHead[]): void {
    const answered = new Set(mails.filter((m) => m.answered).map((m) => m.id))
    for (const c of this.k.cards) if (isOpen(c) && answered.has(c.mail)) Object.assign(c, { state: 'done', stateAt: this.now() })
  }
  private quiet(m: MailHead, kind: QuietMail['kind']): void {
    this.k.quiet.push({ id: `m${m.id}`, kind, who: m.from.name, subject: oneLine(m.subject, 140), at: m.at })
    this.k.known[m.id] = m.at
  }

  /**
   * Fetches in batches and reads several at once: people and what sounds urgent first, then newsletters and notices.
   * Says how many were left for another round, and how many of those are automatic.
   */
  private async readAll(open: MailHead[], run: InboxRun, signal: AbortSignal): Promise<{ left: number; auto: number }> {
    const waiting: Mail[] = []
    const automatic: Mail[] = []
    let next = 0
    let fetching: Promise<void> | null = null
    let given = 0
    let autos = 0
    let left = 0
    let auto = 0
    let failed: unknown
    const fetchMore = (): Promise<void> =>
      (fetching ??= (async () => {
        const heads = open.slice(next, (next += BATCH))
        try {
          const got = new Map((await this.d.mail.mails(heads.map((h) => h.id))).map((m) => [m.id, m]))
          for (const h of heads) {
            const m = got.get(h.id)
            // Moved or deleted since: nothing to answer here.
            if (!m) {
              run.read++
              this.k.known[h.id] = h.at
              continue
            }
            const mail: Mail = { ...h, ...m }
            // Only a bare sign-in code is put away unread. The rest of what machines send is the reader's to judge:
            // no list of words knows every way to say that a payment failed. The words only say who comes first.
            if (isLoginCode(mail)) {
              run.read++
              this.quiet(h, 'notice')
            } else if (bulkOf(mail) && !alarmOf(mail, true) && !asksSecret(`${mail.subject}\n${plain(mail.body)}`)) {
              if (autos < AUTO_ROUND) {
                autos++
                automatic.push(mail)
              } else {
                left++
                auto++
              }
            } else if (given < ONE_ROUND) {
              given++
              waiting.push(mail)
            } else left++
          }
          this.tell(false)
        } catch (e) {
          failed = e
        } finally {
          fetching = null
        }
      })())
    const one = async (): Promise<void> => {
      while (!signal.aborted && !this.trouble && !failed) {
        const fetched = next >= open.length && !fetching
        const m = waiting.shift() ?? (fetched ? automatic.shift() : undefined)
        if (!m) {
          if (fetched) return
          await fetchMore()
          continue
        }
        if (waiting.length < AT_ONCE && next < open.length) void fetchMore()
        run.now.push(m.from.name)
        this.tell(false)
        const r = await this.readOne(m, signal)
        run.now.splice(run.now.indexOf(m.from.name), 1)
        if (r === 'stop') return
        run.read++
        const c = cardOf(m, r)
        if ('quiet' in c) this.quiet(m, bulkOf(m) ?? c.quiet)
        else {
          this.k.cards = joined([...this.k.cards.filter((x) => x.id !== c.card.id), c.card], Object.keys(this.busy))
          this.k.known[m.id] = m.at
        }
        this.tell()
      }
    }
    await Promise.all(Array.from({ length: AT_ONCE }, one))
    if (failed && !signal.aborted) throw failed
    return { left, auto }
  }

  private async readOne(m: Mail, signal: AbortSignal): Promise<Reading | null | 'stop'> {
    for (let tries = 0; tries < 2; tries++) {
      const said = await this.d.ask(READER_SYSTEM, readerPrompt(m, { today: this.today(), language: this.d.language, style: this.k.style, mark: this.mark() }), signal)
      if (signal.aborted) return 'stop'
      if (said.ok) {
        const r = readingOf(said.text, m, this.now())
        if (r) return r
      } else if (said.why !== 'failed') {
        this.trouble ??= { why: said.why, text: said.text }
        return 'stop'
      }
    }
    return null
  }

  private async whoWaits(at: number, signal: AbortSignal): Promise<void> {
    const sent = await this.d.mail.sent(at - 21 * DAY, 80)
    if (signal.aborted) return
    this.k.names = [...new Set([...this.k.names, ...sent.flatMap((s) => namesOf({ name: s.name ?? '', address: s.me }))])].slice(0, 40)
    const mine = sent.filter((s) => s.at > (this.k.styleSince ?? 0)).map((s) => habitOf(s.body, undefined, this.k.names))
    // What the person changed here counts before what their other mails look like.
    this.k.style = { ...styleOf(mine), ...styleOf(this.k.habits) }
    // An answer sent from Mail itself settles its card.
    for (const c of this.k.cards)
      if (isOpen(c) && c.kind === 'answer' && sent.some((s) => s.at > c.at && sameTalk(s.subject, c.subject) && s.to.some((p) => p.address === c.from.address || p.address === c.to))) Object.assign(c, { state: 'done', stateAt: at })
    if (!sent.length) return this.tell()
    const heard = await this.d.mail.heard(at - 21 * DAY)
    if (signal.aborted) return
    const have = new Map(this.k.unanswered.map((u) => [u.id, u]))
    const now = whoNeverAnswered(sent, heard, this.addresses, at)
    const last = new Map(heard.map((h) => [h.address, h.at]))
    this.k.unanswered = [
      ...now.map((u) => have.get(u.id) ?? u),
      // Dealt with, or with a draft in hand, it stays; answered since, it goes.
      ...this.k.unanswered.filter((u) => !now.some((n) => n.id === u.id) && (!isOpen(u) || u.draft) && !((last.get(u.to.address) ?? 0) > u.at))
    ]
    this.tell()
  }

  private forgetOld(): void {
    const now = this.now()
    const old = now - KEPT_DAYS * DAY
    const today = new Date(now).toISOString().slice(0, 10)
    const stays = (c: Card): boolean => (isOpen(c) ? c.at > old || (!!c.by && c.by >= today) : (c.stateAt ?? 0) > now - 14 * DAY)
    for (const [id, at] of Object.entries(this.k.known)) if (at < old) delete this.k.known[id]
    this.k.cards = this.k.cards.filter(stays)
    for (const c of this.k.cards) if (c.also) c.also = c.also.filter((a) => a.at > old)
    this.k.unanswered = this.k.unanswered.filter((c) => (isOpen(c) ? c.at > old : (c.stateAt ?? 0) > now - 30 * DAY))
    this.k.quiet = this.k.quiet.filter((q) => q.at > now - 7 * DAY).slice(-QUIET_KEPT)
  }
  /** What is too old goes when it is looked at, not only after a reading, and from the disk too. Not under a card that is busy. */
  private prune(): void {
    if (this.run || Object.keys(this.busy).length) return
    const size = (): number =>
      this.k.cards.length + this.k.unanswered.length + this.k.quiet.length + this.k.cards.reduce((n, c) => n + (c.also?.length ?? 0), 0)
    const before = size()
    this.forgetOld()
    if (size() !== before) this.save_()
  }

  // ---------- one card ----------

  private at(id: string): Card | Unanswered | undefined {
    return this.k.cards.find((c) => c.id === id) ?? this.k.unanswered.find((u) => u.id === id)
  }
  /** One thing at a time per card, and the window sees which. */
  private async on(id: string, what: InboxState['busy'][string], work: (c: Card | Unanswered, signal: AbortSignal) => Promise<Did>): Promise<Did> {
    const { signal } = this.life
    if (signal.aborted) return no(GONE)
    const c = this.at(id)
    if (!c) return no('That one is no longer here.')
    if (this.busy[id]) return no('It is still busy with this one.')
    this.busy[id] = what
    this.tell(false)
    try {
      return await work(c, signal)
    } catch (e) {
      return no(mailTrouble(e).text)
    } finally {
      delete this.busy[id]
      this.tell()
    }
  }

  private async mailOf(c: Card): Promise<Mail | null> {
    const m = (await this.d.mail.mails([c.mail]))[0]
    return m ? { answered: false, from: c.from, subject: c.subject, at: c.at, ...m } : null
  }
  async text(id: string): Promise<{ text: string } | { why: string }> {
    const c = this.at(id)
    if (!c) return { why: 'That one is no longer here.' }
    try {
      const body = 'mail' in c ? (await this.mailOf(c))?.body : (await this.d.mail.sent(c.at - 60_000, 200)).find((s) => `s${s.id}` === c.id)?.body
      if (body === undefined) return { why: 'It is no longer in your inbox: it was moved or deleted in Mail.' }
      return { text: plain(body).trim() || 'This mail has no text, only pictures or attachments. Open it in Mail.' }
    } catch (e) {
      return { why: mailTrouble(e).text }
    }
  }

  keep(id: string, draft: string): Did {
    const c = this.at(id)
    if (!c) return no('That one is no longer here.')
    c.draft = plain(draft).slice(0, 20_000)
    if ('fact' in c && c.fact && !c.fact.found && !c.draft.includes(GAP)) delete c.fact
    this.tell()
    return OK
  }

  rewrite(id: string, words: string, draft: string): Promise<Did> {
    return this.on(id, 'draft', async (c, signal) => {
      if ('kind' in c && c.kind === 'warn') return no('No answer is written to this one.')
      const mark = this.mark()
      let said: Said
      let source: string
      if (!('mail' in c) && !c.draft) {
        const mine = (await this.d.mail.sent(c.at - 60_000, 200)).find((s) => `s${s.id}` === c.id)
        if (!mine) return no('Your mail to them is no longer in Sent.')
        source = ownPart(plain(mine.body))
        said = await this.d.ask(WRITER_SYSTEM, nudgePrompt(c, source, { today: this.today(), style: this.k.style, mark }), signal)
      } else {
        // A fact from the person's files is in this draft: from then on the stranger's mail is not shown beside it.
        const looked = 'mail' in c && !!c.looked
        const m = 'mail' in c && !looked ? await this.mailOf(c) : null
        source = `${m ? `${m.subject}\n${plain(m.body)}` : ''}\n${draft}\n${words}`
        said = await this.d.ask(WRITER_SYSTEM, rewritePrompt({ mail: m ? plain(m.body) : looked ? '(not shown to you)' : '(none)', draft: draft || '(nothing yet: write the answer)', words: words || 'Write the answer.', style: this.k.style, mark }), signal)
      }
      if (!said.ok) return no(said.text)
      const next = draftOf(said.text, draft, source)
      if (!next) return no('That gave no usable text. Your draft is as it was.')
      c.draft = next
      c.wrote ??= next
      return OK
    })
  }

  look(id: string): Promise<Did> {
    return this.on(id, 'look', async (c, signal) => {
      const f = 'fact' in c ? c.fact : undefined
      if (!f) return no('Nothing is missing here.')
      if (!this.k.projects.length) return no('Choose a project to look in first.')
      const passages = await this.d.passages(f.question, f.words ?? [], this.k.projects, signal)
      const where = this.k.projects.map((p) => p.name).join(', ')
      delete f.nothing
      if (passages.length) {
        const said = await this.d.ask(FINDER_SYSTEM, finderPrompt(f.question, passages, this.mark()), signal)
        if (!said.ok) return no(said.text)
        const found = foundOf(said.text, passages)
        if (found) {
          f.found = found
          return OK
        }
      }
      f.nothing = `Nothing in ${where} answers this.`
      return OK
    })
  }
  found(id: string, use: boolean): Did {
    const c = this.at(id)
    const f = c && 'fact' in c ? c.fact : undefined
    if (!c || !f?.found) return no('There is nothing to use.')
    if (use) {
      const { text } = f.found
      c.draft = c.draft?.includes(GAP) ? c.draft.replace(GAP, () => text) : `${c.draft ?? ''}\n\n${text}`.trim()
      ;(c as Card).looked = text
      delete (c as Card).fact
    } else delete f.found
    this.tell()
    return OK
  }
  /** The person's choice of where an answer goes, between who wrote the mail and the one other address it names. */
  answerThere(id: string, there: boolean): Did {
    const c = this.at(id)
    if (!c || !('mail' in c) || c.kind === 'warn' || c.elsewhere?.length !== 1) return no('There is no other address to choose here.')
    if (this.busy[id]) return no('It is still busy with this one.')
    c.to = there ? c.elsewhere[0] : c.from.address
    this.tell()
    return OK
  }
  /** An earlier mail under this card is a card of its own again, with the draft it had. */
  apart(id: string, earlier: string): Did {
    const c = this.k.cards.find((x) => x.id === id)
    const a = c?.also?.find((x) => x.card.id === earlier)
    if (!c || !a) return no('That one is no longer here.')
    c.also = c.also!.filter((x) => x !== a)
    this.k.cards.push({ ...a.card, apart: true })
    this.tell()
    return OK
  }

  /** The mail as it would go out: who it goes to is the card's, never the window's or the text's. */
  private out(c: Card | Unanswered, draft: string): OutMail | string {
    const wait = notReady(draft, 'fact' in c ? c.fact : undefined)
    if (wait) return wait
    if ('kind' in c && c.kind === 'warn') return 'No answer goes to this one from here.'
    const to = 'mail' in c ? c.to : c.to.address
    if (!to) return 'This mail names no address to answer to.'
    const careful = 'mail' in c ? [replyNote({ ...c, draft }), unprovenNote(c)].filter(Boolean).join(' ') : ''
    return { ...(careful ? { careful } : {}), to: [to], from: c.me, subject: /^\s*(re|aw|antw|sv)\s*:/i.test(c.subject) ? c.subject : `Re: ${c.subject}`, body: plain(draft).trim() }
  }
  private went(c: Card | Unanswered, body: string, state: 'saved' | 'sent'): void {
    this.k.habits = [...this.k.habits, ...(c.wrote && c.wrote.trim() !== body ? [habitOf(body, c.wrote, this.k.names)] : [])].slice(-12)
    this.k.style = { ...this.k.style, ...styleOf(this.k.habits) }
    Object.assign(c, { state, stateAt: this.now(), draft: body })
  }
  save(id: string, draft: string): Promise<Did> {
    return this.on(id, 'save', async (c) => {
      const m = this.out(c, draft)
      if (typeof m === 'string') return no(m)
      c.draft = m.body
      await this.d.mail.save(m)
      this.went(c, m.body, 'saved')
      return OK
    })
  }
  send(id: string, draft: string): Promise<Did> {
    return this.on(id, 'send', async (c, signal) => {
      const m = this.out(c, draft)
      if (typeof m === 'string') return no(m)
      c.draft = m.body
      if ((await this.d.mail.send(m, signal)) === 'no') return no('Not sent. The draft is still here.')
      this.went(c, m.body, 'sent')
      return OK
    })
  }
  mark_(id: string, state: Card['state']): Did {
    const c = this.at(id)
    // Saved and sent are facts, not something the window may claim.
    if (!c || !['open', 'done', 'unimportant'].includes(state)) return no('That one is no longer here.')
    c.state = state
    c.stateAt = this.now()
    if ('mail' in c) {
      // What was put away is this mail. The earlier ones under it were not, and it may not even be from the same person.
      const under = state === 'open' ? [] : (c.also ?? [])
      if (under.length) delete c.also
      this.k.cards = joined([...this.k.cards, ...under.map((a) => a.card)], Object.keys(this.busy))
    }
    this.tell()
    return OK
  }
  lostSeen(): Did {
    delete this.k.lost
    this.tell()
    return OK
  }
  setProjects(projects: Kept['projects']): Did {
    this.k.projects = projects.slice(0, 5)
    this.tell()
    return OK
  }
  forgetStyle(): Did {
    this.k.style = {}
    this.k.habits = []
    this.k.styleSince = this.now()
    this.tell()
    return OK
  }
}

export function mailTrouble(e: unknown): InboxTrouble {
  if (e instanceof MailError) {
    if (e.kind === 'permission') return { why: 'mail-permission', text: e.message }
    return { why: 'mail', text: e.message }
  }
  return { why: 'mail', text: (e as Error)?.message ? oneLine((e as Error).message, 200) : 'Mail did not answer.' }
}
