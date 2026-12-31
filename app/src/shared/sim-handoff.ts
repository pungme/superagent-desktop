/**
 * Who holds a simulator, and when another agent may have it. Pure: main/sim-handoff.ts feeds it the facts.
 *
 * 2026-12-08: #202 could not start its iOS check because #201 and #109 were finished and still held the
 * iPhone simulator ("another agent's right now ... wait for it"). Ownership was enough to refuse, and it was
 * released only after 30 minutes. The rule now:
 *
 *  - an agent running a turn, or a command (xcodebuild test, simctl launch) that names the device = busy:
 *    the device is never taken from it, the next agent waits in a visible queue;
 *  - except (2026-12-22) an agent mid-turn whose device no command uses and that is switched off, or that itself
 *    waits for the asker's device (each would wait for the other for good): that device is idle and goes;
 *  - and (2026-12-25) an agent mid-turn that has not used it for UNUSED_MS, runs no command and no background work,
 *    while others are in line: 73 of the 135 hours agents waited for one, its holder did something else;
 *  - anything else (its turn ended, it finished, its conversation closed or is gone) = free to hand over at
 *    once. A pane that still shows the device does not hold it: the pane follows the new holder.
 */

/** Mid-turn, a device its agent has not touched for this long goes to the next in line. */
export const UNUSED_MS = 10 * 60_000

export type HolderKind = 'working' | 'testing' | 'idle' | 'finished' | 'gone'

export interface HolderFacts {
  /** The holder's agent is in the middle of a turn. */
  generating: boolean
  /** A running command really uses the device (an xcodebuild test the agent left in the background). */
  named: boolean
  /** The device is switched off. */
  off?: boolean
  /** The holder itself waits for a device the asker holds. */
  waitsForAsker?: boolean
  /** Not used for UNUSED_MS, and its agent has nothing running at all. */
  unused?: boolean
  /** Its conversation is closed or no longer exists. */
  gone: boolean
  /** Its agent finished (the Conductor's Done). */
  done: boolean
}

export function holderKind(f: HolderFacts): HolderKind {
  if (f.gone) return 'gone'
  if (f.generating && (f.named || !(f.off || f.waitsForAsker || f.unused))) return 'working'
  if (f.named) return 'testing'
  return f.done ? 'finished' : 'idle'
}

/** Another agent may have the device now. Never while the holder works or runs a test. */
export function canTakeOver(k: HolderKind): boolean {
  return k === 'idle' || k === 'finished' || k === 'gone'
}

/** The holder, in the words of a status line. */
export function holderPhrase(k: HolderKind): string {
  switch (k) {
    case 'working':
      return 'working'
    case 'testing':
      return 'running a test'
    case 'idle':
      return 'idle, freeing'
    case 'finished':
      return 'finished, freeing'
    case 'gone':
      return 'closed, freeing'
  }
}

/** "iPhone" for "iPhone 17", "iPad Pro" … : the kind of device, as a person says it. */
export function deviceWord(name: string): string {
  if (/duo/i.test(name)) return 'iPhone Duo'
  if (/ipad/i.test(name)) return 'iPad Pro'
  if (/iphone/i.test(name)) return 'iPhone'
  return name
}

/** What a waiting agent and the Conductor read: never a bare "occupied". */
export function waitingLine(device: string, holder: string, k: HolderKind): string {
  return `waiting for the ${deviceWord(device)} simulator, held by ${holder} (${holderPhrase(k)})`
}

/** What the agent that took a device over is told. */
export function takeoverNote(device: string, holder: string, k: HolderKind): string {
  return `Took over the ${deviceWord(device)} simulator from ${holder} (${k === 'gone' ? 'its conversation is closed' : k === 'finished' ? 'finished' : 'idle'}, running nothing).`
}

/** The answer when waiting ran out, in words that say what to do. */
export function waitGaveUp(device: string, holder: string, k: HolderKind, seconds: number): string {
  return `Waited ${seconds} s for the ${deviceWord(device)} simulator, still ${holderPhrase(k)} at ${holder}. Superagent keeps one iPhone, one iPad Pro and one iPhone Duo and never takes a simulator from an agent that works or runs a test. Do other work and try again, or use a different kind of device.`
}

/** What an agent reads at its next simulator call or shell command after its unused device went on. */
export function wentOnText(device: string, udid: string, to: string): string {
  return `The ${deviceWord(device)} simulator went to ${to}: you had not used it for ${Math.round(UNUSED_MS / 60_000)} minutes and it was waited for. Call sim_boot with ${udid} to get in line for it again; your app may have to be installed again.`
}

/** One simulator as the line knows it, in chat ids (two agents can share a name, and ticket numbers repeat). */
export interface SimQueue {
  device: string
  holder: string | null
  kind: HolderKind | null
  booted: boolean
  /** Who waits, the next one first; never the holder. */
  waiting: string[]
}

/** One simulator as one project's Conductor reads it. */
export interface SimHold {
  device: string
  /** Display name of the holder ("#201 Wrapped 2026 build"), or null when nobody holds it. */
  holder: string | null
  kind: HolderKind | null
  booted: boolean
  /** Display names of agents waiting for it, the next one first. */
  waiting: string[]
  /** Those of them that are this project's agents. */
  ownWaiting?: string[]
  /** The holder is not this project's agent: its Conductor cannot free it. */
  foreignHolder?: boolean
}

/**
 * What one project's Conductor may read of the lines: its own agents by name. Anybody else's never by a ticket
 * number, which every project counts from #101 (a "#102" of another project read as its own).
 */
export function holdsFor(
  queues: readonly SimQueue[],
  whose: (chatId: string) => { name: string; own: boolean } | null
): SimHold[] {
  const other = "another project's agent"
  return queues.map((q) => ({
    device: q.device,
    kind: q.kind,
    booted: q.booted,
    holder: q.holder ? (whose(q.holder)?.name ?? other) : null,
    foreignHolder: !!q.holder && !whose(q.holder)?.own,
    waiting: q.waiting.map((c) => whose(c)?.name ?? other),
    ownWaiting: q.waiting.flatMap((c) => {
      const w = whose(c)
      return w?.own ? [w.name] : []
    })
  }))
}

/** "iPhone", or the whole name when two devices of that kind are listed. */
export function holdWord(h: SimHold, all: readonly SimHold[]): string {
  const word = deviceWord(h.device)
  return all.filter((x) => deviceWord(x.device) === word).length > 1 ? h.device : word
}

/**
 * The Conductor's state-block lines: who holds each simulator, a finished or idle holder flagged, who waits.
 * Devices nobody holds and nobody waits for are left out.
 */
export function holdLines(holds: SimHold[]): string[] {
  const out: string[] = []
  for (const h of holds) {
    if (!h.holder && !h.waiting.length) continue
    const dev = holdWord(h, holds)
    const waits = h.waiting.length ? ` · waiting: ${h.waiting.join(', ')}; next: ${h.waiting[0]}` : ''
    if (!h.holder || !h.kind) {
      out.push(`${dev} simulator: free${waits}`)
      continue
    }
    const free = canTakeOver(h.kind)
    const flag = free
      ? h.waiting.length
        ? ` — FREE TO TAKE: ${h.holder} runs nothing; Superagent hands it to ${h.waiting[0]} now${h.foreignHolder ? '' : ' (conductor_free_simulator does it at once)'}`
        : ' — runs nothing; Superagent frees it for the next agent'
      : h.waiting.length
        ? ` — in use; ${h.waiting.join(', ')} wait${h.waiting.length === 1 ? 's' : ''} for it`
        : ''
    const next = h.waiting.length > 1 ? ` · next: ${h.waiting[0]}` : ''
    out.push(`${dev} simulator: held by ${h.holder} (${holderPhrase(h.kind)})${flag}${next}`)
  }
  return out
}

export interface Holder {
  chatId: string
  name: string
  kind: HolderKind
}

export interface HandoffDeps {
  /** Who holds the device now (not the asker), or null when nobody does. */
  holder: () => Promise<Holder | null>
  /** Release the holder's claims so the asker can take the device. */
  takeOver: (h: Holder) => Promise<void>
  /** Called on every look while waiting: the visible queue entry ("waiting for … held by …"). */
  waiting: (line: string, since: number, h: Holder) => void
  /** Called once when the wait is over, either way. */
  finished: () => void
  /** Set once the asker need not wait any more (another agent runs its tests): the answer it gets. */
  cancelled?: () => string | null
  sleep: (ms: number) => Promise<void>
  now: () => number
  timeoutMs: number
  pollMs: number
}

export type HandoffResult =
  | { took: true; note: string; waitedMs: number }
  | { took: false; text: string; waitedMs: number }

/**
 * The asker wants `device` and someone holds it. A holder that runs nothing hands it over at once; one that
 * works or runs a test makes the asker wait in the queue (visible through `waiting`) until it stops, up to
 * `timeoutMs`. Never an error that only says "occupied", and never a take from a busy holder.
 */
export async function handOff(device: string, d: HandoffDeps): Promise<HandoffResult> {
  const since = d.now()
  try {
    for (;;) {
      const h = await d.holder()
      const waited = d.now() - since
      const off = d.cancelled?.()
      if (off) return { took: false, text: off, waitedMs: waited }
      if (!h) return { took: true, note: '', waitedMs: waited }
      if (canTakeOver(h.kind)) {
        await d.takeOver(h)
        return { took: true, note: takeoverNote(device, h.name, h.kind), waitedMs: waited }
      }
      d.waiting(waitingLine(device, h.name, h.kind), since, h)
      if (waited >= d.timeoutMs)
        return { took: false, text: waitGaveUp(device, h.name, h.kind, Math.round(waited / 1000)), waitedMs: waited }
      await d.sleep(d.pollMs)
    }
  } finally {
    d.finished()
  }
}
