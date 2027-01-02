import { createCipheriv, createDecipheriv, randomBytes } from 'crypto'
import type { WireBattery } from '../../shared/companion-protocol'

/**
 * The iPhone's Live Activity while the app is closed: is Superagent still working?
 *
 * ActivityKit pushes go straight to the card, so no extension can open them first, and what is in
 * them is readable by the relay and Apple. So the state travels sealed: the phone makes a random key
 * for each activity, hands it over the encrypted link together with the activity's push token, and
 * the card opens the state itself. Apple and the relay see "update", a time and a sealed blob.
 *
 *   blob = base64( nonce(12, random) ‖ ciphertext ‖ tag(16) )   AES-256-GCM, AAD "sa-activity"
 *
 * Only counts, times, the Mac's battery, project ids and the ids a tap opens are in it: never a question or a command, and an agent's
 * title only for a phone whose person turned titles on for the card (`titles` at registration).
 * The Swift side is Shared/WorkActivityAttributes.swift; both suites open the same fixture.
 */
export interface WorkFacts {
  needsYou: number
  working: number
  ready: number
  /** When the Mac looked (ms). */
  at: number
  /** After this (ms) nothing may be called "working" any more without news. */
  until: number
  /** Since when something has been running without a break (ms). Absent when not known. */
  since?: number
  /** Nothing runs and nothing waits, since then (ms). */
  finishedAt?: number
  /** The Mac is going to sleep or Superagent was quit. */
  away?: true
  /** Steps of the one agent that works. */
  done?: number
  total?: number
  /** What a tap opens. */
  chat?: string
  request?: string
  /** For the taller card. An older phone ignores it and shows its small card. */
  more?: WorkMore
  /** Only when nothing runs and nobody asks. An older phone ignores it and says "Finished" as it always did. */
  rest?: WorkRest
  /**
   * The computer itself, as of `at`. Its presence says this Mac will speak again, so the card may call it
   * online until `until`: the last word on a card (`end`) leaves it out. An older phone ignores it.
   */
  mac?: WorkMac
  /** Where the agents run and where somebody waits, as they add up to the two numbers above. Only its steps are a reason to push (`moreGapMs`), never its CPU. */
  by?: WorkBy
}

/**
 * The projects that matter most, by id: the phone has their pictures and names itself, so neither travels.
 */
export interface WorkBy {
  list: WorkProject[]
  /** How many more projects there are. */
  more: number
  /** This Mac has the list of every session that a tap opens (`activity.sessions`). */
  tap?: true
}
/** One project: what its Conductor has under way. */
export interface WorkProject {
  id: string
  /** Agents at work. */
  n: number
  /** Things that wait for the person. */
  q: number
  /** Steps done of all, of its agents at work or waiting that keep a list. Absent: none of them does. */
  d?: number
  t?: number
  /** Percent of the whole Mac its agents' and its Conductor's processes use (agent-cpu.ts). Absent: not known. */
  c?: number
}
/** Before the percent is there. */
export type WorkCounts = Map<string, Omit<WorkProject, 'id'>>
export const PROJECTS = 4

/** Who waits for the person first, then the busiest, then always the same way round. */
export function byProject(counts: WorkCounts, cpu: (project: string) => number | undefined = () => undefined): WorkBy {
  const all = [...counts]
    .filter(([, c]) => c.n || c.q)
    .map(([id, c]) => ({ id, ...c }))
    .sort((a, b) => Number(!!b.q) - Number(!!a.q) || b.n - a.n || b.q - a.q || (a.id < b.id ? -1 : 1))
  const list = all.slice(0, PROJECTS).map((p) => {
    const c = cpu(p.id)
    return { ...p, ...(c !== undefined ? { c } : {}) }
  })
  return { list, more: Math.max(0, all.length - PROJECTS), tap: true }
}

/** For a card nobody may correct any more, and for the last word before a sleep: nothing about the computer as it is now. */
export function withoutComputer(f: WorkFacts): WorkFacts {
  const plain = <T extends { c?: number }>(l: T[]): T[] => l.map((x) => ({ ...x, c: undefined }))
  return {
    ...f,
    mac: undefined,
    ...(f.by ? { by: { ...f.by, list: plain(f.by.list) } } : {}),
    ...(f.more?.rows ? { more: { ...f.more, rows: plain(f.more.rows) } } : {})
  }
}

export interface WorkMac {
  /** Absent: this Mac has none, or it was not read lately. */
  battery?: WireBattery
  /**
   * How busy it is, all cores together, 0 to 100: the average of the half minute before `at`. Only while something
   * runs. It is never a reason to push: it goes along with what is sent anyway.
   */
  cpu?: number
}

/** At this percent without a charger the work may soon stop. The phone says "low" from the same number. */
export const LOW_BATTERY = 20

/** What about the battery is worth a push of its own: the charger, and running low. Never a percent. */
const powerOf = (f: WorkFacts): string => {
  const b = f.mac?.battery
  return b ? (b.pluggedIn ? 'charger' : b.percent <= LOW_BATTERY ? 'low' : 'battery') : 'none'
}

/** Nothing runs: is it finished? */
export interface WorkRest {
  /** Agents that wait for something other than the person. */
  waits: number
  /** Every one of them waits for CI or a review. */
  checks?: true
  /** Since when it is finished (ms). Absent when the last work was stopped, failed or left open, or nobody saw it. */
  finished?: number
}

/** The summary under the counts. Without titles it names nobody. */
export interface WorkMore {
  /** In how many projects something runs now. A chat outside any project is in none. */
  projects: number
  /** What waits for the person, when every one of them is known. */
  questions?: number
  permissions?: number
  /** Accounts to sign in to again. With one of these the two above stay away: they would not add up to `needsYou`. */
  signIns?: number
  /** Since when the first of them waits (ms). Absent when not known. */
  asked?: number
  /** Since when the one that is longest at work runs (ms). Absent when not known. */
  longest?: number
  /** When an agent last finished (ms): ready or done, or an ordinary chat whose turn ended by itself. */
  last?: number
  /**
   * How many agents and chats finished since `from` (ms), each once and only if it is not at work again. While something
   * runs that is the last hour, or less when nobody watched for so long; when all is over, everything since the card's
   * Mac began to watch. Never a reason to push.
   */
  finished?: { n: number; from: number }
  /** The few that matter most, only for a phone with titles on. */
  rows?: WorkRow[]
}
export interface WorkRow {
  title: string
  state: 'ask' | 'work' | 'done'
  /** Asked, began or finished (ms). */
  at?: number
  done?: number
  total?: number
  /** As a project's. Never a reason to push. */
  c?: number
}

/** One agent or chat that works or waits, as the Mac sees it now. Stays on the Mac. */
export interface WorkItem {
  chat: string
  project: string
  title: string
  state: 'ask' | 'work'
  kind?: 'question' | 'permission'
  /** Since when, where it is known (ms). Otherwise from the look that saw it begin. */
  at?: number
  done?: number
  total?: number
  /** The Conductor's own chat: it answers every agent's end, so its good end says nothing of theirs. */
  main?: true
}

/** One thing the person has to do, from the same list a tap opens. Stays on the Mac until a tap asks for it. */
export interface WorkNeed {
  chat: string
  project: string
  title: string
  kind?: 'question' | 'permission' | 'signIn'
  at?: number
  /** As the phone's list of decisions names it. */
  id?: string
  request?: string
  main?: true
  /** A chat of its own, in no Conductor's list. */
  plain?: true
}

export const ROWS = 3
const HOUR = 3600_000
const TITLE = 60

/** Follows who works and who waits from look to look: since when, and who finished last. */
export class WorkSpans {
  /** `sure`: the time is known, not just that of the first look after a while. */
  private seen = new Map<string, { item: WorkItem; at: number; sure: boolean; gone?: number }>()
  private last: { at: number; chat: string; title: string } | undefined
  /** Who finished when, since `from`. */
  private done = new Map<string, number>()
  private from = 0
  private looked: number | undefined
  /** How the last work of this stretch ended; several in one look count as one. */
  private ended: { at: number; chats: string[]; main: boolean; ok: boolean } | undefined

  /** `finished`: did this chat's work really end, asked once it is off the list for good. */
  see(items: WorkItem[], now: number, finished: (chat: string, since: number) => boolean): void {
    // Nobody looked for a while (no card up, the Mac slept): what happened in between has no time.
    const blind = this.looked === undefined || now < this.looked || now - this.looked > WORK.blindMs
    this.looked = now
    if (blind) {
      this.seen.clear()
      this.last = undefined
      this.ended = undefined
      this.done.clear()
      this.from = now
    }
    // Work begins after a rest: how the time before ended says nothing about it.
    if (items.length && !this.seen.size) this.ended = undefined
    const here = new Set(items.map((i) => i.chat))
    for (const item of items) {
      const old = this.seen.get(item.chat)
      const same = old?.item.state === item.state
      this.seen.set(item.chat, {
        item,
        at: Math.min(item.at ?? (same ? old!.at : now), now),
        sure: item.at !== undefined || (same ? old!.sure : !blind)
      })
    }
    for (const [chat, s] of this.seen) {
      if (here.has(chat)) continue
      s.gone ??= now
      // A pause between two turns is not an end.
      if (now - s.gone < WORK.settleMs) continue
      this.seen.delete(chat)
      // Off the list is also who waits for CI, was stopped or was closed.
      const ok = finished(chat, s.gone)
      // The Conductor's own turns end all the time.
      if (ok && s.item.state === 'work' && !s.item.main) this.done.set(chat, s.gone)
      if (ok && s.item.state === 'work' && s.gone >= (this.last?.at ?? 0))
        this.last = { at: s.gone, chat, title: s.item.title }
      this.end(chat, s.gone, !!s.item.main, ok)
    }
    // What waited for CI may be ready by now. A yes stays: a finished agent may be closed later.
    const e = this.ended
    if (e && !e.ok && !this.seen.size) e.ok = e.chats.every((c) => finished(c, e.at))
  }

  private end(chat: string, at: number, main: boolean, ok: boolean): void {
    const e = this.ended
    if (e && (main !== e.main ? main : at < e.at)) return
    if (e && main === e.main && at === e.at) {
      e.chats.push(chat)
      e.ok &&= ok
    } else this.ended = { at, chats: [chat], main, ok }
  }

  /** Somebody left the list a moment ago: a pause or an end is not known yet. */
  get settling(): boolean {
    return [...this.seen.values()].some((s) => s.gone !== undefined)
  }
  /** The last work was seen to finish. */
  get finished(): boolean {
    return !this.seen.size && !!this.ended?.ok
  }

  /** `needs`: everything that waits for the person. Without it the items stand for it. */
  more(needs?: Pick<WorkNeed, 'kind' | 'at'>[], cpu?: (chat: string) => number | undefined): WorkMore {
    const here = [...this.seen.values()].filter((s) => s.gone === undefined)
    const of = (state: WorkItem['state']): typeof here =>
      here.filter((s) => s.item.state === state).sort((a, b) => a.at - b.at)
    const asks = of('ask')
    const work = of('work')
    // The first of them is only known when each one's time is.
    const first = (l: typeof here): number | undefined =>
      l.length && l.every((s) => s.sure) ? l[0].at : undefined
    const waits: Pick<WorkNeed, 'kind' | 'at'>[] =
      needs ?? asks.map((s) => ({ kind: s.item.kind, at: s.sure ? s.at : undefined }))
    const asked =
      waits.length && waits.every((n) => n.at !== undefined)
        ? Math.min(...waits.map((n) => n.at!))
        : undefined
    const longest = first(work)
    const kinds = (k: WorkNeed['kind']): number => waits.filter((n) => n.kind === k).length
    const questions = kinds('question')
    const permissions = kinds('permission')
    const signIns = kinds('signIn')
    const now = this.looked ?? 0
    const from = Math.max(this.from, now - (here.length ? HOUR : WORK.forgetMs))
    const again = new Set(here.map((s) => s.item.chat))
    const n = [...this.done].filter(([chat, at]) => at >= from && !again.has(chat)).length
    const row = (s: (typeof here)[number], c = cpu?.(s.item.chat)): WorkRow => ({
      title: short(s.item.title),
      state: s.item.state,
      ...(s.sure ? { at: s.at } : {}),
      ...(s.item.total && s.item.done !== undefined
        ? { done: s.item.done, total: s.item.total }
        : {}),
      ...(c !== undefined ? { c } : {})
    })
    const rows = [...asks, ...work].slice(0, ROWS).map((s) => row(s))
    // At work again: once is enough.
    if (this.last && rows.length < ROWS && !here.some((s) => s.item.chat === this.last!.chat))
      rows.push({ title: short(this.last.title), state: 'done', at: this.last.at })
    return {
      projects: new Set(work.map((s) => s.item.project).filter(Boolean)).size,
      ...(waits.length && questions + permissions === waits.length ? { questions, permissions } : {}),
      ...(signIns ? { signIns } : {}),
      ...(asked !== undefined ? { asked } : {}),
      ...(longest !== undefined ? { longest } : {}),
      ...(this.last ? { last: this.last.at } : {}),
      ...(n ? { finished: { n, from } } : {}),
      rows
    }
  }
}
/** Never half a pair: the phone cannot read a list with one in it. */
export const short = (t: string, most = TITLE): string => {
  // Control characters and halves of a pair take six bytes each in JSON, and show nothing.
  const c = [...t.replace(/[\s\p{Cc}\p{Cs}]+/gu, ' ').trim()]
  return c.length > most
    ? c
        .slice(0, most - 1)
        .join('')
        .trimEnd() + '…'
    : c.join('')
}

/** The summary without what changes by itself as time goes on. */
const toldOf = (m?: WorkMore): string =>
  JSON.stringify({ ...m, finished: undefined, rows: m?.rows?.map((r) => ({ ...r, c: undefined })) })

/** The steps each project on the card has done. In the order of their ids: that two change places is no news. */
const stepsOf = (b?: WorkBy): string =>
  JSON.stringify((b?.list ?? []).filter((p) => p.t !== undefined).map((p) => [p.id, p.d, p.t]).sort((x, y) => (x[0]! < y[0]! ? -1 : 1)))

/** What one phone may be told: titles only by its person's choice. */
export function forPhone(f: WorkFacts, titles: boolean | undefined): WorkFacts {
  if (!f.more || titles) return f
  const more = { ...f.more }
  delete more.rows
  return { ...f, more }
}

/** What was counted, before the clock is added. */
export type WorkCount = Pick<
  WorkFacts,
  'needsYou' | 'working' | 'ready' | 'done' | 'total' | 'chat' | 'request'
> & { waits?: Omit<WorkRest, 'finished'> }

export interface WorkRegistration {
  device: string
  token: string
  env: 'production' | 'sandbox'
  /** base64, 32 bytes */
  key: string
  at: number
  /** When the card began (the phone's clock, never later than now): iOS counts its eight hours from here. */
  startedAt?: number
  /** The person turned agent titles on for the card (the phone's Settings). */
  titles?: boolean
}

/**
 * A phone whose app is closed and that wants a card when work begins (ActivityKit's push-to-start).
 * A start push carries the card's attributes in the clear, so they never hold the key: the phone makes it
 * beforehand, gives it here over the encrypted link, and keeps it where its card can read it. The push names `id`.
 */
export interface WorkStandby {
  device: string
  /** The push-to-start token: not a card's address. */
  token: string
  env: 'production' | 'sandbox'
  /** What the phone calls the key. */
  id: string
  /** base64, 32 bytes */
  key: string
  /**
   * A card that may be on the phone and whose address is not here, since then (ms): started by a push that nobody
   * answered yet, or by the app just before it was left. Until it is heard of there is no other start.
   */
  card?: number
  /** The person swiped the card of this run of work away (its `since`): no push brings it back. */
  hold?: number
  /** When the Mac first heard of that swipe (ms). */
  heldAt?: number
  /** No start before this (ms). */
  quiet?: number
  /** When the phone last spoke of it (ms). */
  heard?: number
}

/** The same, and what only counts while Superagent runs. */
type Waiting = WorkStandby & {
  /** When the app was last on that phone's screen. */
  seen?: number
  /** A start of ours nobody answered yet; `again`: it was the second try. */
  sent?: { at: number; again: boolean }
}

const AAD = Buffer.from('sa-activity', 'utf8')
const PAD = 256
/** With the summary: one size for one agent and for forty, and far below the 4 KB Apple allows. */
const MORE_PAD = 1024
/** With agents' titles (`rows`, also an empty list): they and the projects differ by more than a kilobyte. */
const TITLES_PAD = 2048

export function sealWork(key: Buffer, facts: WorkFacts, nonce: Buffer = randomBytes(12)): string {
  const raw = Buffer.from(JSON.stringify(facts), 'utf8')
  const pad = facts.more?.rows ? TITLES_PAD : facts.more ? MORE_PAD : PAD
  const pt = Buffer.concat([
    raw,
    Buffer.alloc(Math.ceil(raw.length / pad) * pad - raw.length, 0x20)
  ])
  const c = createCipheriv('aes-256-gcm', key, nonce)
  c.setAAD(AAD)
  return Buffer.concat([nonce, c.update(pt), c.final(), c.getAuthTag()]).toString('base64')
}

/** The test suite's half of the round trip; the phone has its own. */
export function openWork(key: Buffer, blob: string): WorkFacts | null {
  try {
    const b = Buffer.from(blob, 'base64')
    const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12))
    d.setAAD(AAD)
    d.setAuthTag(b.subarray(b.length - 16))
    return JSON.parse(
      Buffer.concat([d.update(b.subarray(12, b.length - 16)), d.final()]).toString('utf8')
    )
  } catch {
    return null
  }
}

export const WORK = {
  /** News is sent at least this often while a card is up. */
  heartbeatMs: 4 * 60_000,
  /** Two missed heartbeats and some slack: then the card says "Last seen". */
  freshMs: 10 * 60_000,
  /** A pause this short between two turns is not "finished" (the Conductor hands work on). */
  settleMs: 20_000,
  /** Looked at once a minute at least while a card is up: after a longer silence nothing is dated. */
  blindMs: 90_000,
  /** How long a finished card stays in the Dynamic Island, ready to go on; then it ends. */
  keepFinishedMs: 10 * 60_000,
  /** And after that on the Lock Screen. */
  keepEndedMs: 30 * 60_000,
  /**
   * A change of state other than a new "needs you": this long after the last push, then the newest
   * state. Work that goes back and forth would otherwise use up what Apple delivers at once.
   */
  moveGapMs: 60_000,
  /** Only a number changed: not more often than this. */
  countGapMs: 30_000,
  /** Only the summary under them changed (steps, another agent finished). */
  moreGapMs: 60_000,
  /** iOS itself ends an activity after eight hours. */
  forgetMs: 8 * 3600_000,
  /** So the Mac ends it before that, with words that stay true on a card nothing can change any more. */
  endMs: 8 * 3600_000 - 5 * 60_000,
  /** iOS has a budget for starts of its own (not documented; about ten in a row were reported). */
  startGapMs: 10 * 60_000,
  /**
   * A card nobody answered for: eight hours until iOS ends it, four more until iOS takes it off the Lock Screen.
   * After a force quit the app is not woken, so nobody could take the old one away.
   */
  unheardMs: 12 * 3600_000,
  /** A phone that has not spoken for this long was perhaps removed while this Mac was off: no more starts for it. */
  standbyMs: 3 * 24 * 3600_000,
  /** How long a swipe counts when the work it was about has lost its name: `since` is new after a restart. */
  holdMs: 2 * 3600_000,
  /** Between the last word on a card after eight hours and the start of the next: pushes may overtake each other. */
  againMs: 30_000,
  /** What left this shortly before a new relay link may have gone into the dead one. */
  lostMs: 2 * 60_000,
  /** A link that comes and goes repeats nothing more often than this. */
  relinkGapMs: 30_000,
  /** After the Mac slept: awake this long before it vouches for anything (dark wakes are shorter). */
  awakeMs: 90_000
}

type Phase = 'needs' | 'working' | 'finished' | 'away'
const phaseOf = (f: WorkFacts): Phase =>
  f.away ? 'away' : f.needsYou > 0 ? 'needs' : f.working > 0 ? 'working' : 'finished'

export interface WorkPush {
  token: string
  env: 'production' | 'sandbox'
  pushType: 'liveactivity'
  /** 10 for a change of state; 5 (no budget at Apple) for the rest. */
  priority: 5 | 10
  payload: Record<string, unknown>
}

/** The APNs request for one card. Everything readable in it is a time. */
export function workPush(
  reg: WorkRegistration,
  facts: WorkFacts,
  event: 'update' | 'end',
  priority: 5 | 10,
  /** With `end`: off the Lock Screen at once, another card follows. */
  replaced = false
): WorkPush {
  const s = (ms: number): number => Math.floor(ms / 1000)
  // After this nobody corrects the card any more, and it may lie there for half an hour: nothing "online".
  if (event === 'end') facts = withoutComputer(facts)
  return {
    token: reg.token,
    env: reg.env,
    pushType: 'liveactivity',
    priority,
    payload: {
      aps: {
        timestamp: s(facts.at),
        event,
        'content-state': { sealed: sealWork(Buffer.from(reg.key, 'base64'), facts) },
        'stale-date': s(Math.max(facts.until, facts.at)),
        ...(event === 'end'
          ? { 'dismissal-date': s(replaced ? facts.at - 60_000 : facts.at + WORK.keepEndedMs) }
          : {})
      }
    }
  }
}

/** Swift's default coding of a Date: seconds since 2001. */
const SWIFT_EPOCH = 978_307_200

/**
 * The push that puts a card on the phone. Apple wants the attributes and an alert with it. Readable in it: that a
 * card starts, times, and the name of a key. The alert says the same whatever runs, and makes no sound.
 */
export function startPush(r: WorkStandby, facts: WorkFacts): WorkPush {
  const s = (ms: number): number => Math.floor(ms / 1000)
  // After a force quit nobody can follow this card: it ends as "Last seen", not as "Mac offline".
  const first = withoutComputer(forPhone(facts, false))
  return {
    token: r.token,
    env: r.env,
    pushType: 'liveactivity',
    priority: 10,
    payload: {
      aps: {
        timestamp: s(facts.at),
        event: 'start',
        'content-state': { sealed: sealWork(Buffer.from(r.key, 'base64'), first) },
        'stale-date': s(facts.until),
        'attributes-type': 'WorkActivityAttributes',
        attributes: { ready: r.id, startedAt: s(facts.at) - SWIFT_EPOCH },
        'input-push-token': 1,
        alert: { title: 'Superagent', body: 'Open for the latest' }
      }
    }
  }
}

export interface WorkActivityDeps {
  count(): WorkCount
  /** Who works and who waits, as of the last count(). */
  items?(): WorkItem[]
  /** Everything that waits for the person, as of the last count(). */
  needs?(): WorkNeed[]
  /** Both by project, as of the last count(). */
  by?(): WorkBy
  /** This chat stopped working then: did it finish (and not wait, fail, or get stopped or closed)? */
  finished?(chat: string, at: number): boolean
  /** The Mac's battery now; null: it has none; undefined: not known. Without this nothing is said of the Mac. */
  battery?(): WireBattery | null | undefined
  /** How busy the Mac is now, in percent; undefined: not known. */
  cpu?(): number | undefined
  /** The share of it that is this chat's. */
  cpuOf?(chat: string): number | undefined
  /** False when it could not leave (no relay link): it is tried again at the next look. */
  push(p: WorkPush): boolean
  /** Still paired? A removed phone hears nothing more. */
  paired(device: string): boolean
  /** The app is on this phone's screen: it starts its own card. */
  open?(device: string): boolean
  save(regs: WorkRegistration[]): void
  saveStandby?(regs: WorkStandby[]): void
  now?(): number
}

/** Follows the work and tells each registered card. `look()` is called on every change and on a slow tick. */
export class WorkActivity {
  private regs = new Map<
    string,
    WorkRegistration & { sent?: WorkFacts; sentAt?: number; unsure?: boolean }
  >()
  private waitingPhones = new Map<string, Waiting>()
  /** When this run of Superagent began: a `since` from before it means nothing any more. */
  private born: number
  private spans = new WorkSpans()
  private since: number | undefined
  private idleSince: number | undefined
  /** Somebody was waited for at the last look; and when a look first saw that this was over. */
  private waiting = false
  private waitEnded = 0
  /** Agents waited for CI or the like at the last look. */
  private resting = false
  private restEnded = 0
  private linkedAt = 0
  private asleep = false
  private awakeFrom = 0
  private now: () => number

  constructor(
    private d: WorkActivityDeps,
    saved: WorkRegistration[] = [],
    standby: WorkStandby[] = []
  ) {
    this.now = d.now ?? Date.now
    for (const r of saved) this.regs.set(r.device, { ...r })
    this.born = this.now()
    for (const r of standby) if (d.paired(r.device)) this.waitingPhones.set(r.device, { ...r })
    if (standby.length) this.saveStandby()
    // Just started: the agents that were cut off are only now being sent on.
    if (saved.length || standby.length) this.jumped()
  }

  get active(): boolean {
    return this.regs.size > 0
  }

  private mac(working = false): Pick<WorkFacts, 'mac'> {
    if (!this.d.battery) return {}
    const battery = this.d.battery()
    const cpu = working ? this.d.cpu?.() : undefined
    return { mac: { ...(battery ? { battery } : {}), ...(cpu !== undefined ? { cpu } : {}) } }
  }

  /** The clock was set back: a beginning or an end in the future is none. */
  private notAhead(now: number): void {
    if (this.since !== undefined && this.since > now) this.since = now
    if (this.idleSince !== undefined && this.idleSince > now) this.idleSince = now
  }

  /** Something runs (or stopped): keeps "since when", card or not. */
  note(running: boolean): void {
    const now = this.now()
    this.notAhead(now)
    if (running) {
      if (this.idleSince !== undefined && now - this.idleSince >= WORK.settleMs)
        this.since = undefined
      this.since ??= now
      this.idleSince = undefined
    } else this.idleSince ??= now
  }

  /** What is true now. */
  facts(): WorkFacts {
    const now = this.now()
    const { waits, ...c } = this.d.count()
    this.note(c.working > 0)
    // Work stops when an agent begins to wait, but nothing is finished before the person answered.
    if (!c.needsYou && this.waiting) this.waitEnded = now
    this.waiting = c.needsYou > 0
    // Nor before what an agent waited for is through. `finishedAt` stays what older phones know.
    if (!waits?.waits && this.resting) this.restEnded = now
    this.resting = !!waits?.waits
    const items = this.d.items?.()
    if (items) this.spans.see(items, now, (c, at) => this.d.finished?.(c, at) ?? false)
    const finishedAt = Math.max(this.idleSince ?? now, this.waitEnded)
    const finished = !waits?.waits && this.spans.finished
    return {
      ...c,
      ...(items ? { more: this.spans.more(this.d.needs?.(), this.d.cpuOf) } : {}),
      ...this.mac(c.working > 0),
      ...(this.d.by && (c.working || c.needsYou) ? { by: this.d.by() } : {}),
      at: now,
      until: now + WORK.freshMs,
      ...(c.working > 0 && this.since !== undefined ? { since: this.since } : {}),
      ...(c.working === 0 && c.needsYou === 0
        ? {
            finishedAt,
            ...(waits && items
              ? {
                  rest: {
                    ...waits,
                    ...(finished ? { finished: Math.max(finishedAt, this.restEnded) } : {})
                  }
                }
              : {})
          }
        : {})
    }
  }

  register(r: Omit<WorkRegistration, 'at'>): void {
    // The card is heard of: the next start is free once this one is over.
    const waits = this.waitingPhones.get(r.device)
    if (waits) {
      delete waits.card
      delete waits.sent
      waits.heard = this.now()
      this.saveStandby()
    }
    const old = this.regs.get(r.device)
    // The phone says it again at every sync: the same card keeps its place.
    if (old && old.token === r.token && old.key === r.key && old.env === r.env) {
      if (!!old.titles === !!r.titles) return
      // Titles turned on or, above all, off: the card is told now.
      old.titles = r.titles
      if (old.sent) old.sent = forPhone(old.sent, r.titles)
      old.unsure = true
      this.save()
      this.look()
      return
    }
    const now = this.now()
    this.regs.set(r.device, { ...r, at: now, startedAt: Math.min(r.startedAt ?? now, now) })
    this.save()
    this.look()
  }

  /** The phone wants a card when work begins. It says this at every sync, and whether a card is there now. */
  standby(r: WorkStandby): void {
    if (!this.d.paired(r.device)) return
    const now = this.now()
    const old = this.waitingPhones.get(r.device)
    this.waitingPhones.set(r.device, {
      ...r,
      // One that is followed already is not missing: its end is known here.
      card:
        r.card === undefined || this.regs.has(r.device) ? undefined : Math.min(r.card, now),
      ...(old?.quiet !== undefined ? { quiet: old.quiet } : {}),
      // The same swipe told again is not a new one.
      ...(r.hold !== undefined
        ? { heldAt: old?.hold === r.hold ? (old.heldAt ?? now) : now }
        : {}),
      heard: now,
      // It speaks, so its app runs: a card it just started may not have its address yet.
      seen: now
    })
    this.saveStandby()
  }

  /** Is there a phone to start a card on now? Asked every few seconds, so nothing is counted for it. */
  startDue(): boolean {
    return this.toStart().length > 0
  }

  /** The card of the work that runs now was swiped away. */
  private held(r: WorkStandby, since = this.since): boolean {
    if (r.hold === undefined) return false
    if (r.hold === since) return true
    // Swiped before a restart: it may well be the same work, so time decides.
    return r.hold < this.born && this.now() - (r.heldAt ?? 0) < WORK.holdMs
  }

  /** Forgets phones that fell silent, and times that a clock set back has left in the future. */
  private tidy(now: number): void {
    if (this.awakeFrom > now + WORK.awakeMs) this.awakeFrom = 0
    this.notAhead(now)
    let changed = false
    for (const r of [...this.waitingPhones.values()]) {
      if (now - (r.heard ?? 0) >= WORK.standbyMs) {
        this.waitingPhones.delete(r.device)
        changed = true
        continue
      }
      for (const k of ['heard', 'heldAt', 'card', 'seen'] as const) {
        if (r[k] === undefined || r[k] <= now) continue
        r[k] = now
        changed = true
      }
      if (r.quiet !== undefined && r.quiet > now + WORK.startGapMs) {
        delete r.quiet
        changed = true
      }
    }
    if (changed) this.saveStandby()
  }

  private toStart(): Waiting[] {
    const now = this.now()
    this.tidy(now)
    const open = new Set<string>()
    for (const r of this.waitingPhones.values()) {
      if (!this.d.open?.(r.device)) continue
      r.seen = now
      open.add(r.device)
    }
    if (this.asleep || now < this.awakeFrom) return []
    // Something runs, for longer than a short turn.
    if (this.since === undefined || this.idleSince !== undefined) return []
    if (now - this.since < WORK.settleMs) return []
    const due: Waiting[] = []
    for (const r of [...this.waitingPhones.values()]) {
      if (this.regs.has(r.device) || open.has(r.device) || this.held(r)) continue
      if (r.card !== undefined && now - r.card < WORK.unheardMs) continue
      if (now - (r.seen ?? 0) < WORK.settleMs || now < (r.quiet ?? 0)) continue
      if (this.d.paired(r.device)) due.push(r)
      else this.forget(r.device, undefined, true)
    }
    return due
  }

  /** True when a start could not leave. */
  private startCards(known?: WorkFacts): boolean {
    let again = false
    for (const r of this.toStart()) {
      const facts = (known ??= this.facts())
      // The count has the last word: what runs may only wait for the person.
      if (!facts.working || this.held(r, facts.since)) continue
      if (!this.d.push(startPush(r, facts))) {
        again = true
        continue
      }
      r.card = facts.at
      r.sent = { at: facts.at, again: r.sent !== undefined }
      r.quiet = facts.at + WORK.startGapMs
      this.saveStandby()
    }
    return again
  }

  /** Without a token: whatever card this phone had. With one: only that card. `all`: and no new one either. */
  forget(device: string, token?: string, all = false): void {
    if (all && this.waitingPhones.delete(device)) this.saveStandby()
    const r = this.regs.get(device)
    if (!r || (token && r.token !== token)) return
    this.regs.delete(device)
    this.save()
  }

  /** True when something is still to be said: look again soon. */
  look(): boolean {
    if (this.asleep || (!this.regs.size && !this.startDue())) return false
    const now = this.now()
    if (now < this.awakeFrom) return true
    let again = false
    let all: WorkFacts | undefined
    for (const r of [...this.regs.values()]) {
      const age = now - (r.startedAt ?? r.at)
      if (!this.d.paired(r.device) || age > WORK.forgetMs) {
        this.forget(r.device)
        continue
      }
      all ??= this.facts()
      const facts = forPhone(all, r.titles)
      const phase = phaseOf(facts)
      const was = r.sent && phaseOf(r.sent)
      const idleFor = facts.finishedAt === undefined ? 0 : now - facts.finishedAt
      if (age >= WORK.endMs) {
        const done = phase === 'finished' && idleFor >= WORK.settleMs
        const waits = this.waitingPhones.get(r.device)
        // Work goes on and the next card can be started from here: the two do not lie there together.
        const next = !!waits && facts.working > 0 && !this.held(waits, facts.since)
        // `until: 0`: over on any clock, so the card reads "Last seen" from the start.
        if (this.d.push(workPush(r, done ? facts : { ...facts, until: 0 }, 'end', 10, next))) {
          if (next) waits.quiet = now + WORK.againMs
          this.forget(r.device)
        } else again = true
        continue
      }
      if (
        phase === 'finished' &&
        was !== 'finished' &&
        (idleFor < WORK.settleMs || this.spans.settling)
      ) {
        again = true
        continue
      }
      if (phase === 'finished' && idleFor >= WORK.keepFinishedMs) {
        if (this.d.push(workPush(r, facts, 'end', 10))) this.forget(r.device)
        else again = true
        continue
      }
      const quiet = now - (r.sentAt ?? 0)
      const moved = phase !== was
      // More agents need the person than the card says: never held back.
      const asks = facts.needsYou > (r.sent && was === 'needs' ? r.sent.needsYou : 0)
      // As many as before, but another one asks: the words stay, a tap must open the right one.
      const other =
        !moved &&
        phase === 'needs' &&
        (r.sent!.request !== facts.request || r.sent!.chat !== facts.chat)
      if (moved && was && was !== 'away' && !asks && quiet < WORK.moveGapMs) {
        again = true
        continue
      }
      const counted =
        !!r.sent &&
        (['needsYou', 'working', 'ready', 'done', 'total', 'chat', 'request'] as const).some(
          (k) => r.sent![k] !== facts[k]
        )
      // "Finished" or "Nothing running", and who waits: the words at the top, so like a number.
      const rested = !!r.sent && JSON.stringify(r.sent.rest) !== JSON.stringify(facts.rest)
      const told = !!r.sent && (toldOf(r.sent.more) !== toldOf(facts.more) || stepsOf(r.sent.by) !== stepsOf(facts.by))
      // The charger in or out, or running low. At priority 5: no budget, and every later word carries it too.
      const power = !!r.sent && powerOf(r.sent) !== powerOf(facts)
      if (
        !r.unsure &&
        !moved &&
        !asks &&
        !other &&
        !((counted || rested) && quiet >= WORK.countGapMs) &&
        !((told || power) && quiet >= WORK.moreGapMs) &&
        quiet < WORK.heartbeatMs
      )
        continue
      if (this.d.push(workPush(r, facts, 'update', moved || asks || r.unsure ? 10 : 5))) {
        r.sent = facts
        r.sentAt = now
        r.unsure = false
      } else again = true
    }
    return this.startCards(all) || again
  }

  /** The Mac sleeps or Superagent quits: say so now, there is no later. */
  leaving(): void {
    if (this.asleep) return
    this.asleep = true
    const now = this.now()
    for (const r of this.regs.values()) {
      if (!this.d.paired(r.device)) continue
      // What it last knew, not a fresh count: the agents are being stopped as this runs.
      const last = forPhone(r.sent ?? this.facts(), r.titles)
      const facts: WorkFacts = { ...withoutComputer(last), ...this.mac(), at: now, until: now + WORK.freshMs, away: true }
      if (this.d.push(workPush(r, facts, 'update', 10))) {
        r.sent = facts
        r.sentAt = now
      }
    }
  }

  /** Back for good (a real wake). True: look again soon, as `look()`. */
  back(): boolean {
    this.asleep = false
    this.awakeFrom = 0
    return this.look()
  }

  /** The relay link is new. After a sleep the first words went into the old, dead one: say them again. */
  linked(): void {
    const now = this.now()
    // A start may have gone there too: free for one more, after the usual gap. If the first did arrive, the
    // phone has answered by then.
    let freed = false
    for (const r of this.waitingPhones.values()) {
      if (!r.sent || r.sent.again || r.card !== r.sent.at || now - r.sent.at >= WORK.lostMs) continue
      delete r.card
      freed = true
    }
    if (freed) this.saveStandby()
    if (now - this.linkedAt < WORK.relinkGapMs) return
    this.linkedAt = now
    for (const r of this.regs.values())
      if (r.sentAt !== undefined && now - r.sentAt < WORK.lostMs) r.unsure = true
  }

  /** The clock jumped: the Mac slept without saying so. Vouch for nothing until it stays awake. */
  jumped(): void {
    this.awakeFrom = this.now() + WORK.awakeMs
  }

  private save(): void {
    this.d.save(
      [...this.regs.values()].map(({ device, token, env, key, at, startedAt, titles }) => ({
        device,
        token,
        env,
        key,
        at,
        startedAt,
        ...(titles ? { titles } : {})
      }))
    )
  }

  /** The phone repeats itself at every sync: only what changed is written, and that it spoke once an hour. */
  private savedStandby = ''
  private saveStandby(): void {
    const all: WorkStandby[] = [...this.waitingPhones.values()].map(
      ({ device, token, env, id, key, card, hold, heldAt, quiet, heard }) => ({
        device,
        token,
        env,
        id,
        key,
        ...(card !== undefined ? { card } : {}),
        ...(hold !== undefined ? { hold, heldAt } : {}),
        ...(quiet !== undefined ? { quiet } : {}),
        heard
      })
    )
    const hour = (ms = 0): number => Math.floor(ms / 3600_000)
    const text = JSON.stringify(all.map((r) => ({ ...r, heard: hour(r.heard) })))
    if (text === this.savedStandby) return
    this.savedStandby = text
    this.d.saveStandby?.(all)
  }
}
