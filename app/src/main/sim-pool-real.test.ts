import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { madeByAgents, prunePlan, type PoolDevice } from '../shared/sim-pool'

/**
 * Opt-in (REAL_PRUNE=1, REAL_PRUNE_OUT=<folder>): prune THIS Mac's simulators to the pool once, with the
 * same rules the app runs every ten minutes (shared/sim-pool.ts): one iPhone 17, one iPad Pro 11, one
 * iPhone Duo. Reads the app's store read-only (claims, Keep marks, recent chat activity). A device whose
 * conversation was active in the last 5 minutes, or that is booted, or marked Keep, stays.
 */
const on = process.env.REAL_PRUNE === '1'
const out = process.env.REAL_PRUNE_OUT ?? '/tmp/sim-prune'
const DB = join(homedir(), 'Library/Application Support/SuperAgent/cove.db')

const sh = (cmd: string, args: string[]): string => {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', timeout: 180_000, maxBuffer: 32 * 1024 * 1024 })
  } catch (e) {
    return String((e as { stdout?: string }).stdout ?? '')
  }
}
const kv = (key: string): string => sh('/usr/bin/sqlite3', ['-readonly', DB, `select value from kv where key='${key}'`]).trim()

interface Raw {
  udid: string
  name: string
  state: string
  deviceTypeIdentifier?: string
  runtime?: string
  lastBootedAt?: string
}
function list(): Raw[] {
  const j = JSON.parse(sh('xcrun', ['simctl', 'list', 'devices', '--json'])) as { devices: Record<string, Raw[]> }
  return Object.entries(j.devices).flatMap(([rt, l]) => l.map((d) => ({ ...d, runtime: rt })))
}

describe.skipIf(!on)('real prune of this Mac’s simulators', () => {
  it('leaves one iPhone 17, one iPad Pro 11 and one iPhone Duo, none booted', () => {
    mkdirSync(out, { recursive: true })
    const lines: string[] = []
    const say = (l: string): void => void (lines.push(l), console.log(l))
    const before = list()
    say(`BEFORE: ${before.length} simulators, ${before.filter((d) => d.state !== 'Shutdown').length} booted`)
    for (const d of before) say(`  ${d.udid.slice(0, 8)} ${d.state.padEnd(8)} ${d.name}`)

    const types = (JSON.parse(sh('xcrun', ['simctl', 'list', 'devicetypes', '--json'])) as { devicetypes: { name: string }[] }).devicetypes
    const stock = new Set(types.map((t) => t.name.trim().toLowerCase()))
    const created = new Set(((JSON.parse(kv('sim.created') || '[]') as string[]).map((u) => u.toUpperCase())))
    const kept = new Set(((JSON.parse(kv('sim.keep') || '[]') as string[]).map((u) => u.toUpperCase())))
    const owners = JSON.parse(kv('sim.owners') || '{}') as Record<string, { chatId: string; at: number }>
    // chats active in the last 5 minutes keep their devices
    const now = Date.now()
    const active = new Set<string>()
    for (const [udid, o] of Object.entries(owners)) {
      const last = Number(sh('/usr/bin/sqlite3', ['-readonly', DB, `select max(ts) from chat_events where chatId='${o.chatId}'`]).trim()) || 0
      if (now - last < 5 * 60_000) active.add(udid.toUpperCase())
    }
    const inUse = new Set<string>([...kept, ...active, ...before.filter((d) => d.state !== 'Shutdown').map((d) => d.udid.toUpperCase())])
    const lastUsed = (u: string): number => owners[u]?.at ?? owners[u.toUpperCase()]?.at ?? 0
    const devs: PoolDevice[] = before.map((d) => ({ udid: d.udid, name: d.name, state: d.state, runtime: d.runtime, deviceTypeIdentifier: d.deviceTypeIdentifier }))
    const plan = prunePlan(devs, (d) => madeByAgents(d, created, stock), inUse, lastUsed)
    say(`PLAN: delete ${plan.remove.length}: ${plan.remove.map((d) => d.name).join(', ')}`)
    say(`PLAN: rename ${plan.rename.length}: ${plan.rename.map((r) => `${r.udid.slice(0, 8)} -> ${r.name}`).join(', ')}`)
    say(`kept by activity/keep: ${[...inUse].map((u) => u.slice(0, 8)).join(' ') || 'none'}`)

    let freed = 0
    for (const d of plan.remove) {
      sh('xcrun', ['simctl', 'delete', d.udid])
      freed++
    }
    for (const r of plan.rename) sh('xcrun', ['simctl', 'rename', r.udid, r.name])
    const after = list()
    say(`AFTER: ${after.length} simulators, ${after.filter((d) => d.state !== 'Shutdown').length} booted (deleted ${freed})`)
    for (const d of after) say(`  ${d.udid} ${d.state.padEnd(8)} ${d.name}`)
    writeFileSync(join(out, 'sim-prune.txt'), lines.join('\n') + '\n')
    expect(after.filter((d) => d.state !== 'Shutdown')).toEqual([])
  }, 600_000)
})
