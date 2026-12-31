import { createCipheriv, createDecipheriv, randomBytes } from 'crypto'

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
 * Only counts, times and the ids a tap opens are in it: never a title, a question or a command.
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
}

/** What was counted, before the clock is added. */
export type WorkCount = Pick<
  WorkFacts,
  'needsYou' | 'working' | 'ready' | 'done' | 'total' | 'chat' | 'request'
>

export interface WorkRegistration {
  device: string
  token: string
  env: 'production' | 'sandbox'
  /** base64, 32 bytes */
  key: string
  at: number
}

const AAD = Buffer.from('sa-activity', 'utf8')
const PAD = 256

export function sealWork(key: Buffer, facts: WorkFacts, nonce: Buffer = randomBytes(12)): string {
  const raw = Buffer.from(JSON.stringify(facts), 'utf8')
  const pt = Buffer.concat([
    raw,
    Buffer.alloc(Math.ceil(raw.length / PAD) * PAD - raw.length, 0x20)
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
  /** iOS itself ends an activity after eight hours. */
  forgetMs: 8 * 3600_000,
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
  priority: 5 | 10
): WorkPush {
  const s = (ms: number): number => Math.floor(ms / 1000)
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
        'stale-date': s(facts.until),
        ...(event === 'end' ? { 'dismissal-date': s(facts.at + WORK.keepEndedMs) } : {})
      }
    }
  }
}

export interface WorkActivityDeps {
  count(): WorkCount
  /** False when it could not leave (no relay link): it is tried again at the next look. */
  push(p: WorkPush): boolean
  /** Still paired? A removed phone hears nothing more. */
  paired(device: string): boolean
  save(regs: WorkRegistration[]): void
  now?(): number
}

/** Follows the work and tells each registered card. `look()` is called on every change and on a slow tick. */
export class WorkActivity {
  private regs = new Map<string, WorkRegistration & { sent?: WorkFacts; sentAt?: number }>()
  private since: number | undefined
  private idleSince: number | undefined
  private asleep = false
  private awakeFrom = 0
  private now: () => number

  constructor(
    private d: WorkActivityDeps,
    saved: WorkRegistration[] = []
  ) {
    this.now = d.now ?? Date.now
    for (const r of saved) this.regs.set(r.device, { ...r })
    // Just started: the agents that were cut off are only now being sent on.
    if (saved.length) this.jumped()
  }

  get active(): boolean {
    return this.regs.size > 0
  }

  /** Something runs (or stopped): keeps "since when", card or not. */
  note(running: boolean): void {
    const now = this.now()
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
    const c = this.d.count()
    this.note(c.working > 0)
    return {
      ...c,
      at: now,
      until: now + WORK.freshMs,
      ...(c.working > 0 && this.since !== undefined ? { since: this.since } : {}),
      ...(c.working === 0 && c.needsYou === 0 ? { finishedAt: this.idleSince ?? now } : {})
    }
  }

  register(r: Omit<WorkRegistration, 'at'>): void {
    const old = this.regs.get(r.device)
    // The phone says it again at every sync: the same card keeps its place.
    if (old && old.token === r.token && old.key === r.key && old.env === r.env) return
    this.regs.set(r.device, { ...r, at: this.now() })
    this.save()
    this.look()
  }

  /** Without a token: whatever card this phone had. With one: only that card. */
  forget(device: string, token?: string): void {
    const r = this.regs.get(device)
    if (!r || (token && r.token !== token)) return
    this.regs.delete(device)
    this.save()
  }

  /** True when something is still to be said: look again soon. */
  look(): boolean {
    if (!this.regs.size || this.asleep) return false
    const now = this.now()
    if (now < this.awakeFrom) return true
    let again = false
    let facts: WorkFacts | undefined
    for (const r of [...this.regs.values()]) {
      if (!this.d.paired(r.device) || now - r.at > WORK.forgetMs) {
        this.forget(r.device)
        continue
      }
      facts ??= this.facts()
      const phase = phaseOf(facts)
      const was = r.sent && phaseOf(r.sent)
      const idleFor = facts.finishedAt === undefined ? 0 : now - facts.finishedAt
      if (phase === 'finished' && was !== 'finished' && idleFor < WORK.settleMs) {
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
          (k) => r.sent![k] !== facts![k]
        )
      if (
        !moved &&
        !asks &&
        !other &&
        !(counted && quiet >= WORK.countGapMs) &&
        quiet < WORK.heartbeatMs
      )
        continue
      if (this.d.push(workPush(r, facts, 'update', moved || asks ? 10 : 5))) {
        r.sent = facts
        r.sentAt = now
      } else again = true
    }
    return again
  }

  /** The Mac sleeps or Superagent quits: say so now, there is no later. */
  leaving(): void {
    if (this.asleep) return
    this.asleep = true
    const now = this.now()
    for (const r of this.regs.values()) {
      if (!this.d.paired(r.device)) continue
      // What it last knew, not a fresh count: the agents are being stopped as this runs.
      const last = r.sent ?? this.facts()
      const facts: WorkFacts = { ...last, at: now, until: now + WORK.freshMs, away: true }
      if (this.d.push(workPush(r, facts, 'update', 10))) {
        r.sent = facts
        r.sentAt = now
      }
    }
  }

  /** Back for good (a real wake). */
  back(): void {
    this.asleep = false
    this.awakeFrom = 0
    this.look()
  }

  /** The clock jumped: the Mac slept without saying so. Vouch for nothing until it stays awake. */
  jumped(): void {
    this.awakeFrom = this.now() + WORK.awakeMs
  }

  private save(): void {
    this.d.save(
      [...this.regs.values()].map(({ device, token, env, key, at }) => ({
        device,
        token,
        env,
        key,
        at
      }))
    )
  }
}
