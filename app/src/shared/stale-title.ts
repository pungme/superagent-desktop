/**
 * Agent titles that no longer fit (2026-12-11, the person with a screenshot of two hand renames:
 * "conductor should also change the agent name from time to time where it make sense"; "i mean put
 * this in the conductor behavior!!!"). #380 kept "Desktop beta 2.1.5-beta.2 release" while it shipped
 * stable 2.1.6; #377 kept "Seamless Windows first run" while it worked on Claude setup.
 *
 * agent-title.ts renames PLACEHOLDERS once. This is the other half: a title that was good and went
 * stale. A check in the Conductor loop (the state block lists what it finds on every message,
 * always whole, until the agent is renamed) rather than a prompt line Main has to remember.
 * Pure; the wiring is `staleTitlesOf` in main/conductor-tools.ts.
 */
import { contentWords } from './boss-gate'

export interface TitleFacts {
  /** "#380" or "WD-299 (#142)": how Main names it. */
  name: string
  title: string
  /** The newest things said about the work: its summary, its latest line, the latest brief sent to it. */
  recent: string[]
  /** The person named it by hand: never touched. */
  byPerson?: boolean
  /** Open (not closed). */
  open: boolean
}

export interface StaleTitle {
  name: string
  title: string
  why: string
}

const VERSION = /\b\d+\.\d+(?:\.\d+)?(?:-(?:beta|rc|alpha)\.\d+)?\b/g
const KIND = /\b(beta|stable|rc|alpha|testflight)\b/gi

const norm = (v: string): string => v.toLowerCase()

/** Versions and release kinds in a text, newest-first order kept by position (later = newer). */
function releaseWords(t: string): { versions: string[]; kinds: string[] } {
  return {
    versions: [...t.matchAll(VERSION)].map((m) => norm(m[0])),
    kinds: [...t.matchAll(KIND)].map((m) => norm(m[1]))
  }
}

const MIN_RECENT_WORDS = 10

/** Whether one agent's title has gone stale, and the reason in a short sentence; null when it fits. */
export function staleTitleOf(f: TitleFacts): StaleTitle | null {
  if (!f.open || f.byPerson) return null
  const recentText = f.recent.filter(Boolean).join(' ')
  const recent = contentWords(recentText)
  if (recent.length < MIN_RECENT_WORDS) return null
  const base = { name: f.name, title: f.title }
  const tw = contentWords(f.title)

  // 1. A release title whose version or kind the work has moved past ("beta 2.1.5-beta.2" -> stable 2.1.6).
  const t = releaseWords(f.title)
  if (t.versions.length || t.kinds.length) {
    const r = releaseWords(recentText)
    const newest = r.versions[r.versions.length - 1]
    const titleHas = (v: string): boolean => t.versions.includes(v)
    const lastKind = r.kinds[r.kinds.length - 1]
    if (newest && t.versions.length && !titleHas(newest) && !r.versions.some(titleHas))
      return { ...base, why: `its work is about ${newest} now, the title says ${t.versions[0]}` }
    if (newest && t.versions.length && !titleHas(newest) && r.versions.filter((v) => !titleHas(v)).length >= 2 && r.versions.filter(titleHas).length <= 1)
      return { ...base, why: `its latest messages talk about ${newest}, not ${t.versions[0]}` }
    if (t.kinds.length && lastKind && !t.kinds.includes(lastKind) && r.kinds.filter((k) => k === lastKind).length >= 2)
      return { ...base, why: `the title says ${t.kinds[0]}, the work is ${lastKind} now` }
  }

  // 2. The words of the title are nowhere in what the agent does now (it changed topic or its work grew).
  if (tw.length >= 2) {
    const have = new Set(recent)
    const stem = (w: string): string => w.slice(0, Math.max(4, w.length - 2))
    const stems = new Set(recent.map(stem))
    const hit = tw.filter((w) => have.has(w) || stems.has(stem(w))).length
    if (hit === 0) return { ...base, why: 'none of the title\'s words appear in what it is doing now' }
  }
  return null
}

/** The lines for the state block: one per stale title, with what to do. Empty when all fit. */
export function staleTitleLines(items: TitleFacts[]): string[] {
  const out: string[] = []
  for (const f of items) {
    const s = staleTitleOf(f)
    if (s) out.push(`${s.name} "${s.title}": ${s.why}`)
  }
  return out.slice(0, 8)
}

export const STALE_TITLES_HEADER =
  'STALE TITLES (the work of these agents is not what their title says; rename each now with conductor_rename_session, 3 to 6 word noun phrase that names the work as it is now, then say in one line "Renamed #N: old -> new". Do it in this turn, before anything else you were going to say):'
