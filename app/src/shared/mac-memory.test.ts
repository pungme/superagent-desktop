import { describe, expect, it } from 'vitest'
import { agentRoom } from './load-policy'
import { availableMbFromVmStat, memoryText, parseVmStat, pressureFromLevel } from './mac-memory'

/** vm_stat as macOS prints it (16 KB pages on Apple silicon). */
const vmStat = (p: {
  free: number
  active: number
  inactive: number
  speculative: number
  wired: number
  purgeable: number
  fileBacked: number
  anonymous: number
  compressor: number
}): string => `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                    ${p.free}.
Pages active:                                ${p.active}.
Pages inactive:                              ${p.inactive}.
Pages speculative:                               ${p.speculative}.
Pages throttled:                                   0.
Pages wired down:                             ${p.wired}.
Pages purgeable:                               ${p.purgeable}.
"Translation faults":                     8329696844.
Pages copy-on-write:                       790568614.
Pages zero filled:                        3988099008.
Pages reactivated:                         141608866.
Pages purged:                               24713666.
File-backed pages:                            ${p.fileBacked}.
Anonymous pages:                             ${p.anonymous}.
Pages stored in compressor:                   633698.
Pages occupied by compressor:                 ${p.compressor}.
Decompressions:                             72030281.
Compressions:                              144440076.
Pageins:                                   219553665.
Pageouts:                                      74695.
Swapins:                                       34761.
Swapouts:                                     168065.
`

const GB = 65_536 // 16 KB pages per GB

/**
 * The person's Mac on 2026-12-03, when Superagent held an agent with "0.2 GB free": 48 GB, Activity
 * Monitor's Memory Used 37.17 GB, Cached Files 11.55 GB, swap 1.12 GB, pressure green.
 */
const personsMac = vmStat({
  free: Math.round(0.2 * GB),
  active: Math.round(19 * GB),
  inactive: Math.round(18 * GB),
  speculative: 600,
  wired: Math.round(4.7 * GB),
  purgeable: Math.round(0.55 * GB),
  fileBacked: Math.round(11 * GB),
  anonymous: Math.round(26 * GB),
  compressor: Math.round(3.9 * GB)
})

/** A Mac really out of room: little free, little cache left, the kernel at critical. */
const squeezedMac = vmStat({
  free: 3000,
  active: Math.round(28 * GB),
  inactive: Math.round(4 * GB),
  speculative: 100,
  wired: Math.round(6 * GB),
  purgeable: 1000,
  fileBacked: 30_000,
  anonymous: Math.round(32 * GB),
  compressor: Math.round(9 * GB)
})

const calm = { load1: 4, cores: 18 }
const room = (mem: ReturnType<typeof availableMbFromVmStat>, level: string) =>
  agentRoom({
    active: 4,
    ceiling: 12,
    sample: calm,
    holdBack: true,
    memory: mem == null ? null : { availableMb: mem, pressure: pressureFromLevel(level) }
  })

describe('available memory, the way macOS counts it', () => {
  it('reads vm_stat: page size and counters', () => {
    const v = parseVmStat(personsMac)!
    expect(v.pageSize).toBe(16384)
    expect(v.pages.free).toBe(Math.round(0.2 * GB))
    expect(v.pages['file-backed pages']).toBe(Math.round(11 * GB))
    expect(v.pages.purgeable).toBe(Math.round(0.55 * GB))
  })

  it("the person's Mac (0.2 GB free, 11.5 GB cached, green) has about 11.8 GB available and does NOT hold", () => {
    const mb = availableMbFromVmStat(personsMac)!
    expect(mb / 1024).toBeGreaterThan(11.5)
    expect(mb / 1024).toBeLessThan(12)
    // Activity Monitor: 48 − 37.17 used ≈ 10.8 GB, cached files 11.55 GB: the same order, never 0.2.
    expect(memoryText({ availableMb: mb, pressure: 'normal' })).toBe('11.8 GB available')
    expect(room(mb, '1')).toEqual({ ok: true })
  })

  it('a squeezed Mac (critical pressure, under 1 GB available) holds, and says why with the real number', () => {
    const mb = availableMbFromVmStat(squeezedMac)!
    expect(mb).toBeLessThan(1024)
    const r = room(mb, '4')
    expect(r).toMatchObject({ ok: false, kind: 'memory', short: 'memory pressure' })
    expect(!r.ok && r.why).toBe(`Mac under memory pressure (critical): ${(mb / 1024).toFixed(1)} GB available`)
  })

  it('low available memory alone holds, with green pressure', () => {
    const r = room(availableMbFromVmStat(squeezedMac), '1')
    expect(r).toMatchObject({ ok: false, kind: 'memory', short: 'low memory' })
    expect(!r.ok && r.why).toMatch(/^Mac low on memory: 0\.\d GB available, an agent needs about 250 MB$/)
  })

  it('warn pressure holds even with cache left', () => {
    expect(room(availableMbFromVmStat(personsMac), '2')).toMatchObject({ ok: false, short: 'memory pressure' })
  })

  it('no file-backed line (older macOS): inactive + speculative stand in for the cache', () => {
    const old = personsMac.replace(/^File-backed pages:.*\n/m, '')
    const mb = availableMbFromVmStat(old)!
    expect(mb / 1024).toBeGreaterThan(18)
  })

  it('unreadable text is unknown (no memory gate), not zero', () => {
    expect(availableMbFromVmStat('')).toBeNull()
    expect(availableMbFromVmStat('vm_stat: command not found')).toBeNull()
  })

  it('pressure levels: 1 normal, 2 warn, 4 critical, anything else unknown', () => {
    expect(pressureFromLevel('1\n')).toBe('normal')
    expect(pressureFromLevel(2)).toBe('warn')
    expect(pressureFromLevel('4')).toBe('critical')
    expect(pressureFromLevel('')).toBeNull()
    expect(pressureFromLevel(undefined)).toBeNull()
  })

  it('the shown text adds the pressure only when it is not normal', () => {
    expect(memoryText({ availableMb: 13 * 1024 })).toBe('13.0 GB available')
    expect(memoryText({ availableMb: 2048, pressure: 'warn' })).toBe('2.0 GB available, memory pressure warn')
  })
})
