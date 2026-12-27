/**
 * What Superagent leaves in the user's temp folder ($TMPDIR, /var/folders/…/T), and when it goes. Pure:
 * main/temp-cleanup.ts lists the folder, reads the Conductor's memory and removes.
 *
 * Why: on 2026-11-30 Finder sat at 70–95% CPU with that folder open: ~56,000 entries, ~6,600 of them
 * Superagent's (pasted images 53 MB, every test and e2e run's scratch folders: cove-*-data, agy-sidecar-,
 * sa-attach-…). Only names Superagent's own code makes are listed here; anything else (Xcode's
 * TemporaryDirectory.*, Brave, Playwright's own, other apps) is never touched.
 *
 *  - Runtime folders Superagent keeps (pasted images, phone uploads, prompt files): their FILES go after
 *    KEEP_FILE_DAYS, unless the Conductor's memory still names them.
 *  - Scratch of one run (a test, an e2e run, a screenshot, a mail attachment): the whole entry goes after
 *    SCRATCH_HOURS (no run lasts that long).
 */

export const KEEP_FILE_DAYS = 7
export const SCRATCH_HOURS = 3

/** Folders Superagent keeps in $TMPDIR; their files age out, the folder stays. */
export const KEPT_DIRS = ['superagent-pasted', 'superagent-uploads', 'superagent-prompts'] as const

const R6 = '[A-Za-z0-9]{6}'
/** Top-level names of one run's scratch, made by Superagent or its own tests (mkdtemp: a 6-char tail). */
const SCRATCH: RegExp[] = [
  new RegExp(`^cove-[a-z0-9-]+-${R6}$`),
  new RegExp(`^sa-[a-z0-9-]+-${R6}$`),
  new RegExp(`^agy-(?:sidecar|live|live-cwd|session)-${R6}$`),
  new RegExp(
    `^(?:shown|pdiag|relaunch|mail-att|cond-att|gdf|gdf-rel|simfold|hero-data|load|transcript-test|conductor-live|fake-agy)-${R6}$`
  ),
  new RegExp(
    `^superagent-(?:codex|mail-ui|mail-live|mail-agents|choices|pasted|uploads|prompts)-${R6}$`
  ),
  /^sim-\d{12,}\.png$/
]

export interface TempEntry {
  /** Name under $TMPDIR; for a kept folder's file, "<folder>/<file>". */
  name: string
  mtimeMs: number
  isDir: boolean
  /** A symbolic link is never followed, and never removed through. */
  isLink?: boolean
}

export type TempKind = 'kept-file' | 'scratch' | null

/** Whose an entry is: a kept folder's file, one run's scratch, or not Superagent's (null). */
export function kindOf(name: string): TempKind {
  const slash = name.indexOf('/')
  if (slash > 0) {
    const dir = name.slice(0, slash)
    const rest = name.slice(slash + 1)
    return (KEPT_DIRS as readonly string[]).includes(dir) && rest && !rest.includes('/')
      ? 'kept-file'
      : null
  }
  return SCRATCH.some((r) => r.test(name)) ? 'scratch' : null
}

/** Names (file or folder basenames) a piece of text mentions under the temp folder. */
export function referencedNames(texts: string[]): Set<string> {
  const out = new Set<string>()
  const re =
    /(?:superagent-(?:pasted|uploads|prompts)\/[^\s"'`)\]]+|(?:cove|sa|agy)-[A-Za-z0-9-]+|paste-\d+-[0-9a-f]+\.[a-z0-9]+|sim-\d{12,}\.png)/g
  for (const t of texts)
    for (const m of t.matchAll(re)) {
      const v = m[0]
      out.add(v)
      const base = v.split('/').pop()
      if (base) out.add(base)
    }
  return out
}

/** What goes now. Never a link, never a name that is not Superagent's, never one still referenced. */
export function tempToRemove(
  entries: TempEntry[],
  now: number,
  referenced: ReadonlySet<string> = new Set(),
  o: { keepFileDays?: number; scratchHours?: number } = {}
): TempEntry[] {
  const fileMs = (o.keepFileDays ?? KEEP_FILE_DAYS) * 86_400_000
  const scratchMs = (o.scratchHours ?? SCRATCH_HOURS) * 3_600_000
  return entries.filter((e) => {
    if (e.isLink) return false
    const kind = kindOf(e.name)
    if (!kind) return false
    const base = e.name.split('/').pop()!
    if (referenced.has(e.name) || referenced.has(base)) return false
    const age = now - e.mtimeMs
    return kind === 'kept-file' ? !e.isDir && age >= fileMs : age >= scratchMs
  })
}

/** Counts for the report: Superagent's entries (kept files + scratch) and the rest. */
export function tempCounts(entries: TempEntry[]): { ours: number; others: number } {
  let ours = 0
  for (const e of entries)
    if (kindOf(e.name) || (KEPT_DIRS as readonly string[]).includes(e.name)) ours++
  return { ours, others: entries.length - ours }
}
