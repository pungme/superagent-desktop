/**
 * Handing a simulator from one agent to the next (the rules and words are shared/sim-handoff.ts).
 *
 *  - `releaseAtTurnEnd`: an agent's turn ended and nothing runs on its simulator: shut it down and let go of
 *    the claim at once (not after 3 minutes, not after 30). A pane that still shows it keeps it booted.
 *  - `waitForSimulator`: another agent wants a device that is held. A holder that runs nothing hands it
 *    over; a working one or one running a test makes the asker wait in a visible queue (the Mac popover and
 *    Conductor cards show the wait; the line is also recorded for the Conductor's state block).
 *  - `simHolds` / `freeSimulatorOf`: what the Conductor's state block lists, and its tool to free a holder.
 */
import { EventEmitter } from 'events'
import { getChat, getDb } from './store'
import {
  chatsOnSimulator,
  isMirroring,
  releaseSimulatorClaims,
  simOwners
} from './simulator'
import {
  chatFacts,
  clearSimWaiting,
  idleRulesOn,
  isAgentBusy,
  namedByCommands,
  noteSimWaiting,
  scanSimulators,
  shutDown
} from './sim-cleanup'
import { healthLog } from './health'
import { LOAD_POLICY } from '../shared/load-policy'
import {
  deviceWord,
  handOff,
  holdLines,
  holderKind,
  type HandoffResult,
  type Holder,
  type SimHold
} from '../shared/sim-handoff'

/** "#201 Wrapped 2026 build + launch", as the Conductor names an agent. */
export function agentLabel(chatId: string): string {
  try {
    const r = getDb()
      .prepare('SELECT title, ticketNumber AS t FROM chats WHERE id = ?')
      .get(chatId) as { title: string | null; t: number | null } | undefined
    const label = [r?.t != null ? `#${r.t}` : '', (r?.title ?? '').slice(0, 40)].filter(Boolean).join(' ')
    return label || getChat(chatId)?.title || 'another agent'
  } catch {
    return 'another agent'
  }
}

/** Who waits for which device right now: chatId → { udid, line, since }. */
const waiters = new Map<string, { udid: string; device: string; since: number; line: string; holder: string }>()
export const simHandoffBus = new EventEmitter()

/** The holder of `udid` that matters: the busiest of everyone on it (owner and sharers), not the asker. */
export async function holderOf(udid: string, askerChatId: string | null): Promise<Holder | null> {
  const chats = chatsOnSimulator(udid).filter((c) => c !== askerChatId)
  if (!chats.length) return null
  const named = (await namedByCommands([udid])).has(udid.toUpperCase())
  const holders = chats.map((chatId): Holder => {
    const f = chatFacts(chatId)
    return {
      chatId,
      name: agentLabel(chatId),
      kind: holderKind({
        generating: isAgentBusy(chatId),
        named,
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
  healthLog(`simulator ${udid.slice(0, 8)} handed over from chat ${h.chatId.slice(0, 8)} (${h.kind})`)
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
      waiters.set(askerChatId, { udid: udid.toUpperCase(), device: device.name, since, line, holder: h.name })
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
  const udids = new Set<string>([...simOwners.entries().map(([u]) => u.toUpperCase()), ...[...waiters.values()].map((w) => w.udid)])
  for (const udid of udids) {
    const d = byUdid.get(udid)
    if (!d) continue
    const h = await holderOf(udid, null)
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
export async function freeSimulatorOf(chatId: string): Promise<{ freed: string[]; kept: string[] }> {
  const devices = await scanSimulators().catch(() => [])
  const freed: string[] = []
  const kept: string[] = []
  for (const [udid, o] of simOwners.entries()) {
    if (o.chatId !== chatId) continue
    const d = devices.find((x) => x.udid.toUpperCase() === udid.toUpperCase())
    const h = await holderOf(udid, null)
    if (h && h.kind !== 'idle' && h.kind !== 'finished' && h.kind !== 'gone') {
      kept.push(`${deviceWord(d?.name ?? 'simulator')} (${h.kind === 'testing' ? 'running a test' : 'its agent is working'})`)
      continue
    }
    if (d?.state === 'Booted' && !isMirroring(udid)) await shutDown(d.udid, 'the Conductor freed it', devices)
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
  const mine = simOwners.entries().filter(([, o]) => o.chatId === chatId).map(([u]) => u)
  if (!mine.length) return []
  const devices = await scanSimulators().catch(() => [])
  const named = await namedByCommands(mine)
  const out: string[] = []
  for (const udid of mine) {
    if (named.has(udid.toUpperCase())) continue
    // Another conversation sharing it, mid-turn: not ours to stop.
    if (chatsOnSimulator(udid).some((c) => c !== chatId && isAgentBusy(c))) continue
    const d = devices.find((x) => x.udid.toUpperCase() === udid.toUpperCase())
    if (!d) continue
    if (isMirroring(udid)) continue
    if (d.state === 'Booted') await shutDown(d.udid, 'its agent finished a turn and runs nothing on it', devices)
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
