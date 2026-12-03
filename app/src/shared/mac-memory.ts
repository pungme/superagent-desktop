/**
 * How much memory the Mac really has to give, the way macOS itself counts it (pure: main/conductor-load.ts
 * runs vm_stat and sysctl and hands the text in).
 *
 * macOS keeps "free" pages near zero on purpose and fills the rest with cache, so free alone always reads
 * low (2026-12-03: "Mac low on memory: 0.2 GB free" on a 48 GB Mac with 11.5 GB of cached files and the
 * pressure green). What can be handed to a new process at once is:
 *   free + file-backed (Activity Monitor's "Cached Files": clean file pages, dropped on demand; it
 *   already holds the speculative read-ahead) + purgeable (memory apps marked as throw-away).
 * Inactive anonymous pages are not counted: freeing them means compressing or swapping.
 * The kernel's own verdict is `kern.memorystatus_vm_pressure_level`: 1 normal, 2 warn, 4 critical.
 */

export type MemoryPressure = 'normal' | 'warn' | 'critical'

export interface MacMemory {
  /** MB a new process can have at once. */
  availableMb: number
  /** The kernel's pressure level, when known. */
  pressure?: MemoryPressure | null
}

/** vm_stat's counters by name ("Pages free" → "free", "File-backed pages" → "file-backed pages"), and the page size. */
export function parseVmStat(text: string): { pageSize: number; pages: Record<string, number> } | null {
  const size = /page size of (\d+) bytes/.exec(text)
  if (!size) return null
  const pages: Record<string, number> = {}
  for (const line of text.split('\n')) {
    const m = /^\s*"?([^":]+?)"?:\s+(\d+)\.?\s*$/.exec(line)
    if (!m) continue
    pages[m[1].toLowerCase().replace(/^pages\s+/, '')] = Number(m[2])
  }
  return { pageSize: Number(size[1]), pages }
}

/** MB available now (see the top of this file), or null when vm_stat's text is not readable. */
export function availableMbFromVmStat(text: string): number | null {
  const v = parseVmStat(text)
  if (!v || v.pages.free == null) return null
  const p = v.pages
  const fileBacked = p['file-backed pages']
  // Older systems without the file-backed line: inactive + speculative stand in for the cache.
  const cache = fileBacked != null ? fileBacked : (p.inactive ?? 0) + (p.speculative ?? 0)
  const pagesAvail = p.free + cache + (p.purgeable ?? 0)
  return Math.round((pagesAvail * v.pageSize) / (1024 * 1024))
}

/** `sysctl -n kern.memorystatus_vm_pressure_level` → the level (1 normal, 2 warn, 4 critical). */
export function pressureFromLevel(raw: string | number | null | undefined): MemoryPressure | null {
  const n = typeof raw === 'number' ? raw : parseInt(String(raw ?? '').trim(), 10)
  if (n === 1) return 'normal'
  if (n === 2) return 'warn'
  if (n === 4) return 'critical'
  return null
}

/** "13.0 GB available", plus the pressure when it is not normal: for the held message and load lines. */
export function memoryText(m: MacMemory): string {
  const gb = `${(Math.max(0, m.availableMb) / 1024).toFixed(1)} GB available`
  return m.pressure && m.pressure !== 'normal' ? `${gb}, memory pressure ${m.pressure}` : gb
}
