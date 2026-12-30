/**
 * Handing a simulator from one agent to the next (the rules and words are shared/sim-handoff.ts).
 *
 *  - `releaseAtTurnEnd`: an agent's turn ended and nothing runs on its simulator: let go of the claim at once
 *    (not after 3 minutes, not after 30). One stays on for the next agent (sim-warm.ts), else it is shut down. A pane that still shows it keeps it booted.
 *  - `waitForSimulator`: another agent wants a device that is held. A holder that runs nothing hands it
 *    over; a working one or one running a test makes the asker wait in a visible queue (the Mac popover and
 *    Conductor cards show the wait; the line is also recorded for the Conductor's state block).
 *  - the line (shared/sim-line.ts): a call that waited in vain keeps its place, a released device goes to the first
 *    in line in the same step (`afterRelease`), and that agent gets a message when it is idle (`pumpLine`).
 *  - `joinTests`: one agent runs the simulator checks of others too, so those leave the line and it has their place.
 *  - `simHolds` / `freeSimulatorOf`: what the Conductor's state block lists, and its tool to free a holder.
 */
import { EventEmitter } from 'events'
import { ipcMain } from 'electron'
import { getChat, getDb } from './store'
import {
  bootDevice,
  chatsOnSimulator,
  isMirroring,
  listDevices,
  noteSimulatorOpen,
  simForChat,
  releaseSimulatorClaims,
  simOwners
} from './simulator'
import {
  chatFacts,
  clearSimWaiting,
  idleRulesOn,
  isAgentBusy,
  leaveWarm,
  namedByCommands,
  noteSimWaiting,
  scanSimulators,
  shutDown,
  trimSimulators,
  withWarm
} from './sim-cleanup'
import { healthLog } from './health'
import type { SimInfo } from '../shared/sim-cleanup'
import { TRIM_MIN_BYTES } from '../shared/sim-trim'
import { LOAD_POLICY } from '../shared/load-policy'
import {
  canTakeOver,
  deviceWord,
  handOff,
  UNUSED_MS,
  wentOnText,
  holdLines,
  holdsFor,
  holderKind,
  type HandoffResult,
  type HolderKind,
  type Holder,
  type SimQueue
} from '../shared/sim-handoff'
import { coveredText, inLineText, SimLine, yoursNowText, type Covered, type InLine } from '../shared/sim-line'
import { simulatorPlanLines } from '../shared/conductor-simulator'

/** "#201 Wrapped 2026 build + launch", as the Conductor names an agent. */
export function agentLabel(chatId: string): string {
  try {
    const r = getDb()
      .prepare('SELECT title, ticketNumber AS t FROM chats WHERE id = ?')
      .get(chatId) as { title: string | null; t: number | null } | undefined
    const label = [r?.t != null ? `#${r.t}` : '', (r?.title ?? '').slice(0, 40)]
      .filter(Boolean)
      .join(' ')
    return label || getChat(chatId)?.title || 'another agent'
  } catch {
    return 'another agent'
  }
}

/** Who waits for which device right now: chatId → { udid, line, since }. */
const waiters = new Map<
  string,
  { udid: string; device: string; since: number; line: string; holder: string; kind: HolderKind }
>()
export const simHandoffBus = new EventEmitter()

/** Switched off for certain. A failed look says nothing is off, so nothing is taken on a guess. */
const offDevices = (devices: SimInfo[]): Set<string> =>
  new Set(devices.filter((d) => d.state === 'Shutdown').map((d) => d.udid.toUpperCase()))

/** `chatId` is waiting in the queue for a device that `asker` holds. */
function waitsFor(chatId: string, asker: string | null): boolean {
  const w = waiters.get(chatId)
  return !!w && !!asker && simOwners.ownerOf(w.udid) === asker
}

/**
 * A device promised to one agent: it was given to the first in line, or is being started. Nobody else gets it
 * meanwhile, although its agent may be idle still, or the device off.
 */
interface Promised {
  chatId: string
  at: number
  /** When its agent was told; null while it works on something else and has no call open. */
  told: number | null
  /** A turn of its agent ended just after it was told. */
  ended?: boolean
  /** The place it had, and whose tests it runs too. */
  since?: number
  covers?: Covered[]
}
const promised = new Map<string, Promised>()
/** Told and not used for this long: it goes to the next one. A build may come first. */
export const PROMISED_MS = 5 * 60_000
/** A turn that ends this soon after its agent was told may be the one before. */
const JUST_TOLD_MS = 15_000
/** Its agent is busy with something else: the next one goes first, and it keeps its place. */
export const UNTOLD_MS = 2 * 60_000

let queue = new SimLine()
interface LineDeps {
  tell: (chatId: string, text: string) => Promise<{ ok: boolean }>
  /** The person stopped it: theirs to start again. */
  stopped: (chatId: string) => boolean
  /** Its agent has a tool call open or background work running. Not known: yes. */
  runs?: (chatId: string) => boolean
  now: () => number
}
let lineDeps: LineDeps = { tell: async () => ({ ok: false }), stopped: () => false, now: Date.now }

/** Agents whose tests another one runs now, until they ask for a simulator again. */
const covered = new Map<string, { udid: string; by: string }>()
/** The agent that was to test for them did not: they have their places again. */
function putBack(udid: string, covers: readonly Covered[] | undefined): void {
  for (const c of covers ?? []) {
    covered.delete(c.chatId)
    queue.join(udid, c.chatId, c.since)
  }
}

const promisedTo = (udid: string): Promised | undefined => promised.get(udid.toUpperCase())

/** `chatId` starts this device now: its own until it is on. False when somebody else has it or asked first. */
export function reserveSimulator(chatId: string | null, udid: string): boolean {
  if (!chatId) return true
  if (simOwners.ownerOf(udid) !== chatId && queue.before(udid, chatId)) return false
  if (!simOwners.claim(chatId, udid)) return false
  const now = lineDeps.now()
  promised.set(udid.toUpperCase(), { chatId, at: now, told: now })
  queue.taken(udid, chatId)
  return true
}

/** It is on, or could not be started: the ordinary rules hold again. */
export function reservationOver(chatId: string | null, udid: string): void {
  if (promisedTo(udid)?.chatId === chatId) promised.delete(udid.toUpperCase())
}

/** Nobody holds `udid` any more: the first in line has it from this moment, so nobody can come in between. */
export function afterRelease(udid: string): void {
  const key = udid.toUpperCase()
  // Still promised: it was not used.
  const unused = promised.get(key)?.covers
  promised.delete(key)
  putBack(key, unused)
  const n = queue.next(key)
  if (!n || !simOwners.claim(n.chatId, key)) return
  // An open call sees it within two seconds; that is being told.
  const calls = waiters.get(n.chatId)?.udid === key
  const now = lineDeps.now()
  promised.set(key, { chatId: n.chatId, at: now, told: calls ? now : null, since: n.since, covers: n.covers })
  queue.taken(key, n.chatId)
  healthLog(`simulator ${key.slice(0, 8)} goes to chat ${n.chatId.slice(0, 8)}, next in line (${queue.of(key).length} more)`)
  simHandoffBus.emit('changed')
  if (!calls) void pumpLine()
}

/** Waiting makes no sense any more: closed, finished, gone, or stopped by the person. */
function outOfLine(chatId: string): boolean {
  if (!getChat(chatId)) return true
  const f = chatFacts(chatId)
  return f.closed || f.done || lineDeps.stopped(chatId)
}

let pumping: Promise<void> | null = null
let pumpAgain = false
/** One look: free what nobody uses for the first in line, tell who got one, take back what was not used. */
export function pumpLine(): Promise<void> {
  if (pumping) {
    pumpAgain = true
    return pumping
  }
  pumping = (async () => {
    do {
      pumpAgain = false
      await pumpOnce()
    } while (pumpAgain)
  })().finally(() => {
    pumping = null
  })
  return pumping
}

async function pumpOnce(): Promise<void> {
  const now = lineDeps.now()
  for (const [udid, p] of [...promised]) {
    const owner = simOwners.entries().find(([u]) => u.toUpperCase() === udid)?.[1]
    // Used since (a sim tool, or a command that names it), or no longer its own: the ordinary rules again.
    if (owner?.chatId !== p.chatId || owner.at > p.at) {
      promised.delete(udid)
      continue
    }
    if (p.told === null && !isAgentBusy(p.chatId)) {
      p.told = p.at = now
      simOwners.claim(p.chatId, udid, now)
      const name = (await listDevices().catch(() => [])).find((d) => d.udid.toUpperCase() === udid)?.name
      const sent = outOfLine(p.chatId)
        ? { ok: false }
        : await lineDeps.tell(p.chatId, yoursNowText(deviceWord(name ?? 'iPhone'), udid)).catch(() => ({ ok: false }))
      // It waits on the person, or cannot be reached: the next one.
      if (!sent.ok && promised.get(udid) === p) releaseSimulatorClaims(udid)
    } else if (
      // It was woken and ended its turn, and no command uses the device: it goes on, as at any other turn's end.
      p.told !== null &&
      p.ended &&
      now - p.told >= JUST_TOLD_MS &&
      !isAgentBusy(p.chatId)
    ) {
      const named = (await namedByCommands([udid], offDevices(await scanSimulators().catch(() => [])))).has(udid)
      if (!named && !isAgentBusy(p.chatId) && promised.get(udid) === p) releaseSimulatorClaims(udid)
    } else if (now - p.at >= (p.told === null ? UNTOLD_MS : PROMISED_MS)) {
      const back = p.told === null && !outOfLine(p.chatId)
      if (back) {
        queue.join(udid, p.chatId, p.at - UNTOLD_MS, true, p.covers)
        p.covers = undefined
      }
      releaseSimulatorClaims(udid)
    }
  }
  if (!queue.udids().length) return
  const devices = await scanSimulators().catch(() => [])
  if (!devices.length) return
  for (const udid of queue.udids()) {
    const there = devices.some((d) => d.udid.toUpperCase() === udid)
    for (const e of [...queue.of(udid)])
      if (outOfLine(e.chatId) || !there) {
        queue.leave(udid, e.chatId)
        if (there) putBack(udid, e.covers)
      }
    const n = queue.next(udid)
    if (!n || promisedTo(udid)) continue
    if (simOwners.ownerOf(udid) === n.chatId) {
      queue.taken(udid, n.chatId)
      continue
    }
    const h = await holderOf(udid, n.chatId, devices)
    if (promisedTo(udid) || (h && !canTakeOver(h.kind))) continue
    if (h) takeOver(udid, h)
    else afterRelease(udid)
  }
}

/** The holder of `udid` that matters: the busiest of everyone on it (owner and sharers), not the asker. */
export async function holderOf(
  udid: string,
  askerChatId: string | null,
  known?: SimInfo[]
): Promise<Holder | null> {
  const others = (): string[] => chatsOnSimulator(udid).filter((c) => c !== askerChatId)
  if (!others().length) return null
  const p = promisedTo(udid)
  if (p && others().includes(p.chatId))
    return { chatId: p.chatId, name: agentLabel(p.chatId), kind: 'working' }
  const off = offDevices(known ?? (await scanSimulators().catch(() => [])))
  const named = (await namedByCommands([udid], off)).has(udid.toUpperCase())
  // Read after the looks above: the device may have changed hands meanwhile.
  const chats = others()
  if (!chats.length) return null
  const owner = simOwners.entries().find(([u]) => u.toUpperCase() === udid.toUpperCase())?.[1]
  const holders = chats.map((chatId): Holder => {
    const f = chatFacts(chatId)
    return {
      chatId,
      name: agentLabel(chatId),
      kind: holderKind({
        generating: isAgentBusy(chatId),
        named,
        off: off.has(udid.toUpperCase()),
        waitsForAsker: waitsFor(chatId, askerChatId),
        // Only for somebody who waits, and only its one owner: with a second conversation on it nobody can tell.
        unused:
          !!askerChatId &&
          chats.length === 1 &&
          owner?.chatId === chatId &&
          lineDeps.now() - owner.at >= UNUSED_MS &&
          !(lineDeps.runs?.(chatId) ?? true),
        gone: !getChat(chatId) || f.closed,
        done: f.done
      })
    }
  })
  // One that works or tests wins: it blocks the device.
  return holders.find((h) => h.kind === 'working' || h.kind === 'testing') ?? holders[0]
}

/** Agents whose unused device went on while they worked: told at their next simulator call. */
const wentOn = new Map<string, { udid: string; at: number }>()
/** What to tell `chatId` now, once; null when it lost nothing (or has one again). */
export async function simulatorWentOn(chatId: string | null): Promise<string | null> {
  const x = chatId ? wentOn.get(chatId) : undefined
  if (!chatId || !x) return null
  wentOn.delete(chatId)
  if (simForChat(chatId) || lineDeps.now() - x.at > 60 * 60_000) return null
  const to = simOwners.ownerOf(x.udid)
  const name = (await listDevices().catch(() => [])).find((d) => d.udid.toUpperCase() === x.udid)?.name
  return wentOnText(name ?? 'iPhone', x.udid, to ? agentLabel(to) : 'the next agent')
}

function takeOver(udid: string, h: Holder): void {
  if (isAgentBusy(h.chatId)) wentOn.set(h.chatId, { udid: udid.toUpperCase(), at: lineDeps.now() })
  releaseSimulatorClaims(udid)
  healthLog(
    `simulator ${udid.slice(0, 8)} handed over from chat ${h.chatId.slice(0, 8)} (${h.kind})`
  )
}

/** `asker` wants `udid`, which someone holds: take it over, or wait in the queue and then take it. */
export async function waitForSimulator(
  askerChatId: string | null,
  device: { udid: string; name: string }
): Promise<HandoffResult> {
  // It asks again, so it needs one for itself.
  if (askerChatId) covered.delete(askerChatId)
  let off = false
  const udid = device.udid
  const r = await handOff(device.name, {
    holder: async () => {
      const h = await holderOf(udid, askerChatId)
      // Free, or free to take, but somebody asked before: theirs.
      const mine = askerChatId && simOwners.ownerOf(udid) === askerChatId
      const first = mine ? null : queue.before(udid, askerChatId)
      return first && (!h || canTakeOver(h.kind))
        ? { chatId: first, name: agentLabel(first), kind: 'working' }
        : h
    },
    takeOver: async (h) => takeOver(udid, h),
    waiting: (line, since, h) => {
      if (!askerChatId) return
      queue.join(udid, askerChatId, since)
      waiters.set(askerChatId, {
        udid: udid.toUpperCase(),
        device: device.name,
        since,
        line,
        holder: h.name,
        kind: h.kind
      })
      noteSimWaiting(askerChatId, since)
      simHandoffBus.emit('changed')
    },
    cancelled: () => {
      const c = askerChatId ? covered.get(askerChatId) : undefined
      if (c?.udid !== udid.toUpperCase()) return null
      off = true
      return coveredText(deviceWord(device.name), agentLabel(c.by))
    },
    finished: () => {
      if (!askerChatId) return
      waiters.delete(askerChatId)
      clearSimWaiting(askerChatId)
      simHandoffBus.emit('changed')
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: Date.now,
    timeoutMs: process.env.VITEST ? 0 : LOAD_POLICY.maxWaitMs,
    pollMs: 2_000
  })
  if (!askerChatId) return r
  if (r.took) {
    queue.taken(udid, askerChatId)
    return r
  }
  if (off) return r
  return { ...r, text: inLineText(r.text.replace(/ Do other work and try again.*$/, ''), queue.place(udid, askerChatId)) }
}

export type JoinedTests =
  /** `place`: 0 when the coordinator has the device already. `left`: who left the line; `keep`: who has the device. */
  { ok: true; device: string; place: number; left: string[]; keep: string[] } | { ok: false; why: string }

/**
 * `by` runs the simulator checks of `chats` too, on the kind of device named: they leave its line and it takes the
 * earliest of their places. The caller answers for all of them being one project's agents. Nobody who was before
 * that place is passed, and a device that is worked on or tested on stays where it is.
 */
export async function joinTests(by: string, chats: string[], device: string): Promise<JoinedTests> {
  const others = chats.filter((c) => c !== by)
  if (outOfLine(by)) return { ok: false, why: `${agentLabel(by)} is finished, closed or stopped` }
  const devices = await scanSimulators().catch(() => [])
  const inGroup = (c: string): boolean => c === by || others.includes(c)
  const count = (u: string): number =>
    queue.of(u).filter((e) => inGroup(e.chatId)).length + Number(inGroup(promisedTo(u)?.chatId ?? ''))
  const d = devices
    .filter((x) => x.name === device || deviceWord(x.name) === deviceWord(device))
    .sort((a, b) => count(b.udid) - count(a.udid))[0]
  const word = deviceWord(d?.name ?? device)
  if (!d || !count(d.udid)) return { ok: false, why: `none of them is in line for the ${word} simulator` }
  const udid = d.udid.toUpperCase()
  const named = (await namedByCommands([udid], offDevices(devices))).has(udid)
  // From here on nothing waits, so the line cannot change in between.
  const now = lineDeps.now()
  const p = promisedTo(udid)
  const owner = simOwners.entries().find(([u]) => u.toUpperCase() === udid)?.[1]
  const keep: string[] = []
  let front: InLine | undefined
  if (p && p.chatId !== by && inGroup(p.chatId)) {
    const uses =
      named ||
      owner?.chatId !== p.chatId ||
      owner.at > p.at ||
      isAgentBusy(p.chatId) ||
      // Its message is on the way.
      (p.told !== null && now - p.told < 2_000)
    if (uses) keep.push(p.chatId)
    else {
      front = { chatId: p.chatId, since: p.since ?? p.at, covers: p.covers }
      p.covers = undefined
    }
  } else if (owner && owner.chatId !== by && inGroup(owner.chatId) && (named || isAgentBusy(owner.chatId)))
    keep.push(owner.chatId)
  const left = queue.cover(udid, by, others, front)
  if (!left && p?.chatId !== by)
    return { ok: false, why: `${keep.map(agentLabel).join(', ') || 'one of them'} has the ${word} simulator now and none of the others is in line` }
  for (const c of left ?? []) covered.set(c.chatId, { udid, by })
  if (front) releaseSimulatorClaims(udid)
  else if (p?.chatId === by) {
    p.covers = [...(p.covers ?? []), ...(left ?? [])]
    queue.taken(udid, by)
  } else if (owner?.chatId === by) {
    if (named || isAgentBusy(by)) queue.taken(udid, by)
    else if (queue.next(udid)?.chatId === by) {
      // Its own, but idle: the next in line would take it before it starts.
      const e = queue.next(udid)
      simOwners.claim(by, udid, now)
      promised.set(udid, { chatId: by, at: now, told: null, since: e?.since, covers: e?.covers })
      queue.taken(udid, by)
    }
  }
  simHandoffBus.emit('changed')
  void pumpLine()
  return {
    ok: true,
    device: word,
    place: simOwners.ownerOf(udid) === by ? 0 : queue.place(udid, by),
    left: (left ?? []).map((c) => c.chatId),
    keep
  }
}

/** Every device someone holds or waits for, for the Conductors' state blocks. */
export async function simHolds(): Promise<SimQueue[]> {
  const devices = await scanSimulators().catch(() => [])
  const out: SimQueue[] = []
  const byUdid = new Map(devices.map((d) => [d.udid.toUpperCase(), d] as const))
  const udids = new Set<string>([
    ...simOwners.entries().map(([u]) => u.toUpperCase()),
    ...[...waiters.values()].map((w) => w.udid),
    ...queue.udids()
  ])
  for (const udid of udids) {
    const d = byUdid.get(udid)
    if (!d) continue
    const h = await holderOf(udid, null, devices)
    const line = [...queue.of(udid)].sort((a, b) => Number(!!a.passed) - Number(!!b.passed))
    out.push({
      device: d.name,
      holder: h?.chatId ?? null,
      kind: h?.kind ?? null,
      booted: d.state === 'Booted',
      waiting: [
        ...new Set([
          ...line.map((e) => e.chatId),
          ...[...waiters.entries()].filter(([, w]) => w.udid === udid).map(([c]) => c)
        ])
        // Just given to an open call: it is the holder now, not one who waits.
      ].filter((c) => c !== h?.chatId && c !== simOwners.ownerOf(udid))
    })
  }
  return out
}

/** The Conductor frees an idle or finished agent's simulators now. Returns what was freed (device names). */
export async function freeSimulatorOf(
  chatId: string
): Promise<{ freed: string[]; kept: string[] }> {
  const devices = await scanSimulators().catch(() => [])
  const freed: string[] = []
  const kept: string[] = []
  for (const [udid, o] of simOwners.entries()) {
    if (o.chatId !== chatId) continue
    const d = devices.find((x) => x.udid.toUpperCase() === udid.toUpperCase())
    const h = await holderOf(udid, null, devices)
    if (h && h.kind !== 'idle' && h.kind !== 'finished' && h.kind !== 'gone') {
      kept.push(
        `${deviceWord(d?.name ?? 'simulator')} (${h.kind === 'testing' ? 'running a test' : 'its agent is working'})`
      )
      continue
    }
    if (d?.state === 'Booted' && !isMirroring(udid))
      await shutDown(d.udid, 'the Conductor freed it', devices)
    releaseSimulatorClaims(udid)
    freed.push(deviceWord(d?.name ?? 'simulator'))
  }
  return { freed, kept }
}

/**
 * A turn ended: its simulators that nothing uses go now. A device a pane shows stays booted (the person
 * may be watching it) but stays free for the next agent to take (waitForSimulator ignores the pane).
 */
export async function releaseAtTurnEnd(chatId: string): Promise<string[]> {
  if (!idleRulesOn() || isAgentBusy(chatId)) return []
  const mine = simOwners
    .entries()
    .filter(([, o]) => o.chatId === chatId)
    .map(([u]) => u)
  if (!mine.length) return []
  const devices = await scanSimulators().catch(() => [])
  const named = await namedByCommands(withWarm(mine), offDevices(devices))
  const out: string[] = []
  for (const udid of mine) {
    // Its next turn started while an earlier device was seen to.
    if (isAgentBusy(chatId)) break
    const usedAt = simOwners.entries().find(([u]) => u === udid)?.[1].at
    // Handed on during the looks above: another agent's now, not ours to let go or switch off.
    if (simOwners.ownerOf(udid) !== chatId) continue
    if (named.has(udid.toUpperCase())) continue
    // Given to it while it worked on something else (it hears so now), or it was only just told.
    const p = promisedTo(udid)
    if (p?.chatId === chatId && (p.told === null || lineDeps.now() - p.told < JUST_TOLD_MS)) {
      // Which of its turns this was is not known: the line looks again (pumpOnce).
      if (p.told !== null) p.ended = true
      continue
    }
    // Another conversation sharing it, mid-turn: not ours to stop.
    if (chatsOnSimulator(udid).some((c) => c !== chatId && isAgentBusy(c))) continue
    const d = devices.find((x) => x.udid.toUpperCase() === udid.toUpperCase())
    if (!d) continue
    if (isMirroring(udid)) continue
    if (d.state === 'Booted' && leaveWarm(d.udid, chatId, devices, named)) {
      out.push(udid)
      continue
    }
    if (d.state === 'Booted')
      await shutDown(d.udid, 'its agent finished a turn and runs nothing on it', devices)
    // The one moment it is surely off and nobody else's: before it is handed on, or a device used all day
    // never gets smaller. One that was used again meanwhile is judged so and left. Only the move happens in here;
    // the deleting comes after the claim is gone.
    if (d.sizeBytes >= TRIM_MIN_BYTES) await trimSimulators('auto', { udid: d.udid, chatId }).catch(() => undefined)
    // All that took a while: another agent may have taken it over, or this agent's next turn may be using it. Then
    // the claim is theirs, and dropping it would let a third agent install over them.
    const o = simOwners.entries().find(([u]) => u === udid)?.[1]
    if (isAgentBusy(chatId) || (o && o.at !== usedAt) || chatsOnSimulator(udid).some((c) => c !== chatId)) continue
    releaseSimulatorClaims(udid)
    out.push(udid)
  }
  return out
}

/** How often the line is looked at while somebody is in it. */
const LINE_MS = 5_000
export function startSimLine(
  d: Omit<LineDeps, 'now'> & Partial<LineDeps> & { load: () => string | undefined; save: (json: string) => void }
): void {
  lineDeps = { now: Date.now, ...d }
  queue = new SimLine(d.save)
  queue.load(d.load(), lineDeps.now())
  promised.clear()
  setInterval(() => {
    if (queue.udids().length || promised.size) void pumpLine().catch(() => undefined)
  }, LINE_MS).unref?.()
}

/** Hooks the agents' event bus: every turn end frees what that agent no longer uses. */
export function startSimHandoff(agentBus: EventEmitter): void {
  agentBus.on('event', ({ chatId, event }: { chatId?: string; event: { type?: string } }) => {
    if (!chatId || event?.type !== 'result') return
    // A moment for a background command it just started to show up in `ps`.
    setTimeout(() => void releaseAtTurnEnd(chatId).catch(() => []), 2_000).unref?.()
  })
}

let holdCache = { at: 0, queues: [] as SimQueue[] }
/** One project's lines about who holds which simulator, its own agents by name (refreshed in the background, at most every 5 s). */
export function simHoldLines(whose: (chatId: string) => { name: string; own: boolean } | null): string[] {
  if (Date.now() - holdCache.at > 5_000) {
    holdCache.at = Date.now()
    void simHolds()
      .then((h) => {
        holdCache = { at: Date.now(), queues: h }
      })
      .catch(() => undefined)
  }
  const holds = holdsFor(holdCache.queues, whose)
  return [...holdLines(holds), ...simulatorPlanLines(holds)]
}
simHandoffBus.on('changed', () => {
  holdCache.at = 0
})

export interface SimBusyState {
  /** The device main holds for this conversation (what the floating preview shows), or null. */
  mine: string | null
  /** Set while this conversation's agent waits for a device someone else holds. */
  waiting: { device: string; holder: string; kind: HolderKind; line: string; since: number } | null
  /** Devices nobody holds, offered to the person while they wait. Empty unless waiting. */
  free: { udid: string; name: string; runtime: string; state: string }[]
}

/** What the floating simulator needs to say in plain words: whose device it is and what else is free. */
export async function simBusyState(chatId: string): Promise<SimBusyState> {
  const w = waiters.get(chatId)
  const mine = simForChat(chatId)
  if (!w) return { mine, waiting: null, free: [] }
  const taken = simOwners.takenBy(chatId)
  const free = (await listDevices().catch(() => []))
    .filter((d) => !taken.has(d.udid.toUpperCase()) && d.udid.toUpperCase() !== w.udid)
    .map((d) => ({ udid: d.udid, name: d.name, runtime: d.runtime, state: d.state }))
  return {
    mine,
    waiting: { device: w.device, holder: w.holder, kind: w.kind, line: w.line, since: w.since },
    free
  }
}

/** The person picked a free device from the busy card: it becomes this conversation's to look at. */
export async function takeFreeDevice(chatId: string, udid: string): Promise<boolean> {
  const taken = simOwners.takenBy(chatId)
  if (taken.has(udid.toUpperCase())) return false
  const d = (await listDevices().catch(() => [])).find((x) => x.udid === udid)
  if (!d) return false
  if (d.state !== 'Booted') await bootDevice(udid).catch(() => undefined)
  noteSimulatorOpen(chatId, udid)
  return true
}

export function registerSimFloatIpc(): void {
  ipcMain.handle('sim:busy-state', (_e, chatId: unknown) => simBusyState(String(chatId)))
  ipcMain.handle('sim:take-free', (_e, chatId: unknown, udid: unknown) =>
    takeFreeDevice(String(chatId), String(udid))
  )
}
