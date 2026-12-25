/**
 * Handing a simulator from one agent to the next (the rules and words are shared/sim-handoff.ts).
 *
 *  - `releaseAtTurnEnd`: an agent's turn ended and nothing runs on its simulator: let go of the claim at once
 *    (not after 3 minutes, not after 30). One stays on for the next agent (sim-warm.ts), else it is shut down. A pane that still shows it keeps it booted.
 *  - `waitForSimulator`: another agent wants a device that is held. A holder that runs nothing hands it
 *    over; a working one or one running a test makes the asker wait in a visible queue (the Mac popover and
 *    Conductor cards show the wait; the line is also recorded for the Conductor's state block).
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
  deviceWord,
  handOff,
  holdLines,
  holderKind,
  type HandoffResult,
  type HolderKind,
  type Holder,
  type SimHold
} from '../shared/sim-handoff'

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

/** The holder of `udid` that matters: the busiest of everyone on it (owner and sharers), not the asker. */
export async function holderOf(
  udid: string,
  askerChatId: string | null,
  known?: SimInfo[]
): Promise<Holder | null> {
  const others = (): string[] => chatsOnSimulator(udid).filter((c) => c !== askerChatId)
  if (!others().length) return null
  const off = offDevices(known ?? (await scanSimulators().catch(() => [])))
  const named = (await namedByCommands([udid], off)).has(udid.toUpperCase())
  // Read after the looks above: the device may have changed hands meanwhile.
  const chats = others()
  if (!chats.length) return null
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
        gone: !getChat(chatId) || f.closed,
        done: f.done
      })
    }
  })
  // One that works or tests wins: it blocks the device.
  return holders.find((h) => h.kind === 'working' || h.kind === 'testing') ?? holders[0]
}

function takeOver(udid: string, h: Holder): void {
  releaseSimulatorClaims(udid)
  healthLog(
    `simulator ${udid.slice(0, 8)} handed over from chat ${h.chatId.slice(0, 8)} (${h.kind})`
  )
}

/** `asker` wants `udid`, which someone holds: take it over, or wait in the queue and then take it. */
export function waitForSimulator(
  askerChatId: string | null,
  device: { udid: string; name: string }
): Promise<HandoffResult> {
  const udid = device.udid
  return handOff(device.name, {
    holder: () => holderOf(udid, askerChatId),
    takeOver: async (h) => takeOver(udid, h),
    waiting: (line, since, h) => {
      if (!askerChatId) return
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
}

/** The waiting line of an agent, or null: "waiting for the iPhone simulator, held by #201 (working)". */
export function simWaitLine(chatId: string): string | null {
  return waiters.get(chatId)?.line ?? null
}

/** Every device someone holds or waits for, for the Conductor's state block. */
export async function simHolds(): Promise<SimHold[]> {
  const devices = await scanSimulators().catch(() => [])
  const out: SimHold[] = []
  const byUdid = new Map(devices.map((d) => [d.udid.toUpperCase(), d] as const))
  const udids = new Set<string>([
    ...simOwners.entries().map(([u]) => u.toUpperCase()),
    ...[...waiters.values()].map((w) => w.udid)
  ])
  for (const udid of udids) {
    const d = byUdid.get(udid)
    if (!d) continue
    const h = await holderOf(udid, null, devices)
    out.push({
      device: d.name,
      holder: h?.name ?? null,
      kind: h?.kind ?? null,
      booted: d.state === 'Booted',
      waiting: [...waiters.entries()].filter(([, w]) => w.udid === udid).map(([c]) => agentLabel(c))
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
    if (named.has(udid.toUpperCase())) continue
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

/** Hooks the agents' event bus: every turn end frees what that agent no longer uses. */
export function startSimHandoff(agentBus: EventEmitter): void {
  agentBus.on('event', ({ chatId, event }: { chatId?: string; event: { type?: string } }) => {
    if (!chatId || event?.type !== 'result') return
    // A moment for a background command it just started to show up in `ps`.
    setTimeout(() => void releaseAtTurnEnd(chatId).catch(() => []), 2_000).unref?.()
  })
}

let holdCache = { at: 0, lines: [] as string[] }
/** The Conductor's lines about who holds which simulator (refreshed in the background, at most every 5 s). */
export function simHoldLines(): string[] {
  if (Date.now() - holdCache.at > 5_000) {
    holdCache.at = Date.now()
    void simHolds()
      .then((h) => {
        holdCache = { at: Date.now(), lines: holdLines(h) }
      })
      .catch(() => undefined)
  }
  return holdCache.lines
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
