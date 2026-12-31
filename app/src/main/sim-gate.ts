import { beforeSimAppUse, simAppRestarted } from './sim-app-activity'
/**
 * Clearing inside a simulator and starting it never overlap (review 2, 2026-12-24). The clear needs the device off
 * from its last look until the previews are moved out; a start that comes in between waits for that short move, and
 * a device that is being started is not cleared. Every start in the app goes through `starting`; an agent's own
 * `simctl boot` is announced by the hook before its command runs. No Electron, no simctl.
 */
const moving = new Map<string, Promise<void>>()
const inStart = new Map<string, number>()
const announced = new Map<string, number>()
/** From the hook's yes to the device being listed as on (the command may first wait for other things in its line). */
const ANNOUNCED_MS = 60_000

const key = (udid: string): string => udid.toUpperCase()

/** Done to a device just before it is started (main/sim-light.ts). */
let before: ((udid: string) => Promise<void>) | null = null
export function onStarting(fn: ((udid: string) => Promise<void>) | null): void {
  before = fn
}

/** Runs the last look and the move with every start held back; null when the device is being started already. */
export async function whileStaysOff<T>(udid: string, work: () => Promise<T>): Promise<T | null> {
  const k = key(udid)
  if (moving.has(k) || inStart.has(k) || (announced.get(k) ?? 0) > Date.now()) return null
  let done = (): void => undefined
  moving.set(k, new Promise<void>((r) => (done = r)))
  try {
    return await work()
  } finally {
    moving.delete(k)
    done()
  }
}

/** Start a device: after a move that is under way, and with none beginning until it is up. */
export async function starting<T>(udid: string, boot: () => Promise<T>): Promise<T> {
  const k = key(udid)
  await beforeSimAppUse(k)
  while (moving.has(k)) await moving.get(k)
  inStart.set(k, (inStart.get(k) ?? 0) + 1)
  try {
    await before?.(udid).catch(() => undefined)
    const result = await boot()
    simAppRestarted(k)
    return result
  } finally {
    const n = (inStart.get(k) ?? 1) - 1
    if (n) inStart.set(k, n)
    else inStart.delete(k)
  }
}

/** A shell command is about to start these: resolves once none is being moved. */
export async function aboutToStart(udids: string[]): Promise<void> {
  for (const k of udids.map(key)) {
    await beforeSimAppUse(k)
    while (moving.has(k)) await moving.get(k)
    announced.set(k, Date.now() + ANNOUNCED_MS)
    await before?.(k).catch(() => undefined)
  }
}
