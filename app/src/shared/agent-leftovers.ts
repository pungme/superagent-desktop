/**
 * What an agent leaves running, and whose it is. Pure (no Electron, no `ps`), so every rule about
 * ownership and every trigger is tested (agent-leftovers.test.ts); main/agent-reclaim.ts samples the
 * process table, kills and shuts simulators down.
 *
 * Why: on 2026-11-30 the Mac hit load 430–610 on 18 cores twice. Agents had left iOS simulators
 * booted (iPhone, iPad Pro, Duo with their widget extensions), Electron test apps, dev servers,
 * watchers and xcodebuild processes, sometimes after the agent had finished or gone idle.
 *
 * Ownership is a ledger of processes seen under an agent's own process while it ran (pid + start
 * time, so a reused pid is never mistaken for it). A process is the agent's only when it was seen
 * as a descendant of THAT agent's backend; one claimed by another agent, Superagent itself, its
 * ancestors, the agent's own tool servers and anything never seen under the agent are never killed.
 */

export interface Proc {
  pid: number
  ppid: number
  pgid: number
  /** `ps` lstart text: with the pid it identifies one process for ever. */
  start: string
  cpu: number
  args: string
}

/** `ps -axo pid=,ppid=,pgid=,lstart=,pcpu=,args=` → rows. */
export function parseProcs(text: string): Proc[] {
  const out: Proc[] = []
  const re = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]{8}\s+\d{4})\s+([\d.]+)\s+(.*)$/
  for (const line of text.split('\n')) {
    const m = re.exec(line)
    if (m) out.push({ pid: +m[1], ppid: +m[2], pgid: +m[3], start: m[4], cpu: parseFloat(m[5]) || 0, args: m[6] })
  }
  return out
}

export const procKey = (p: { pid: number; start: string }): string => `${p.pid}@${p.start}`

/** Every process under `rootPid` (children, their children…), not the root itself. */
export function descendants(procs: Proc[], rootPid: number): Proc[] {
  const kids = new Map<number, Proc[]>()
  for (const p of procs) {
    const a = kids.get(p.ppid)
    if (a) a.push(p)
    else kids.set(p.ppid, [p])
  }
  const out: Proc[] = []
  const seen = new Set<number>([rootPid])
  const stack = [rootPid]
  while (stack.length) {
    for (const k of kids.get(stack.pop()!) ?? []) {
      if (seen.has(k.pid)) continue
      seen.add(k.pid)
      out.push(k)
      stack.push(k.pid)
    }
  }
  return out
}

/** The agent's own plumbing (tool servers, the CLI itself): never recorded, never killed. */
const INFRA =
  /(?:^|[\s/])(?:claude|codex|antigravity|caffeinate)(?:\s|$)|mcp|--stdio|stdio-server|superagent-tools|\.superagent-tools|SuperAgent\.app|Superagent\.app|ssh-agent/i

export function isInfra(args: string): boolean {
  return INFRA.test(args)
}

/**
 * A local stand-in for a cloud service that a test starts and leaves: the Firebase / Firestore, Pub/Sub,
 * Datastore… emulators and DynamoDB Local (2026-12-24: a Firestore one reached 11 GB, eight ran at once, one
 * sat unused for 10 hours, and all were taken for "other"). Only the program itself counts, never a shell
 * line, a grep or an agent's prompt that mentions one.
 */
export function isServiceEmulator(args: string): boolean {
  const exe = (args.trim().split(/\s+/)[0] ?? '').replace(/^.*\//, '')
  if (exe === 'java')
    return /cloud-(?:firestore|datastore|bigtable|spanner)-emulator|firebase-database-emulator|pubsub-emulator|cloud-storage-rules-runtime|DynamoDBLocal/i.test(args)
  if (!/^(?:node|firebase|bun|npx)$/.test(exe)) return false
  const words = args.trim().split(/\s+/).slice(0, 12)
  return (
    words.slice(0, 5).some((w) => /(?:^|\/)firebase(?:-tools)?(?:\.js)?$/.test(w)) &&
    words.some((w) => w === 'emulators:start' || w === 'emulators:exec')
  )
}

export type LeftoverKind =
  | 'electron'
  | 'playwright'
  | 'simulator tool'
  | 'build'
  | 'server'
  | 'watcher'
  | 'emulator'
  | 'other'

export function classify(args: string): LeftoverKind {
  if (isServiceEmulator(args)) return 'emulator'
  if (/playwright|chromium|chrome-headless|headless_shell|puppeteer/i.test(args)) return 'playwright'
  if (/electron|\.app\/Contents\/MacOS\/(?:Electron|SuperAgent)/i.test(args)) return 'electron'
  if (/xcodebuild|XCBBuildService|swift-frontend|swift-build|xcrun simctl|simctl/i.test(args)) return 'build'
  if (/--watch|\bwatch\b|nodemon|chokidar|tsc\b.*-w\b|vitest(?!\s+run)/i.test(args)) return 'watcher'
  if (/\b(?:vite|next|webpack-dev-server|http-server|serve|uvicorn|flask|rails|gunicorn|npm run dev|npm start|yarn dev|pnpm dev|python3? -m http\.server|node .*server)\b/i.test(args))
    return 'server'
  return 'other'
}

/** "Firestore emulator", "Vite", "node": what to call a process to a person. */
export function processName(args: string): string {
  const m = /cloud-(firestore|datastore|bigtable|spanner)-emulator|(firebase-database)-emulator|(pubsub)-emulator|(cloud-storage-rules)|(DynamoDBLocal)/i.exec(args)
  if (m) {
    const n = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? 'dynamodb local').replace(/-/g, ' ')
    return `${n[0].toUpperCase()}${n.slice(1)} emulator`
  }
  if (isServiceEmulator(args)) return 'Firebase emulators'
  if (/qemu-system/.test(args)) return 'Android emulator'
  const words = args.trim().split(/\s+/)
  const exe = (words[0] ?? '').replace(/^.*\//, '')
  const script = words.slice(1).find((w) => !w.startsWith('-'))?.replace(/^.*\//, '')
  return script && /^(?:node|python[\d.]*|java|ruby|bun|deno)$/i.test(exe) ? `${exe} ${script}`.slice(0, 50) : exe
}

/** Seen under an agent. Kept per chat; a pid claimed by one chat is never another's. */
export class Ledger {
  private byChat = new Map<string, Map<string, { pid: number; start: string; args: string }>>()
  private owner = new Map<string, string>()

  ownerOf(p: { pid: number; start: string }): string | null {
    return this.owner.get(procKey(p)) ?? null
  }

  /** The first agent to be seen over a process keeps it. Returns how many were newly recorded. */
  claim(chatId: string, procs: Proc[]): number {
    let n = 0
    let mine = this.byChat.get(chatId)
    for (const p of procs) {
      const k = procKey(p)
      const o = this.owner.get(k)
      if (o) continue
      if (!mine) this.byChat.set(chatId, (mine = new Map()))
      mine.set(k, { pid: p.pid, start: p.start, args: p.args })
      this.owner.set(k, chatId)
      n++
    }
    return n
  }

  of(chatId: string): { pid: number; start: string; args: string }[] {
    return [...(this.byChat.get(chatId)?.values() ?? [])]
  }

  /** Processes that are gone leave the ledger (checked against a fresh listing). */
  prune(chatId: string, live: Proc[]): void {
    const alive = new Set(live.map(procKey))
    const mine = this.byChat.get(chatId)
    if (!mine) return
    for (const k of [...mine.keys()])
      if (!alive.has(k)) {
        mine.delete(k)
        this.owner.delete(k)
      }
    if (!mine.size) this.byChat.delete(chatId)
  }

  forget(chatId: string): void {
    for (const k of this.byChat.get(chatId)?.keys() ?? []) this.owner.delete(k)
    this.byChat.delete(chatId)
  }

  chats(): string[] {
    return [...this.byChat.keys()]
  }
}

/**
 * While an agent runs: record what is under its backend `rootPid` now. `baseline` is what was
 * there when it started (its own plumbing); infra and baseline are never recorded. Pure apart from
 * the ledger it fills.
 */
export function recordUnder(
  ledger: Ledger,
  chatId: string,
  rootPid: number,
  procs: Proc[],
  baseline: ReadonlySet<string>
): number {
  const mine = descendants(procs, rootPid).filter(
    (p) => !baseline.has(procKey(p)) && !isInfra(p.args)
  )
  return ledger.claim(chatId, mine)
}

/** Pids that must never be killed: Superagent, everything above it, init. */
export function protectedPids(procs: Proc[], selfPid: number): Set<number> {
  const byPid = new Map(procs.map((p) => [p.pid, p]))
  const out = new Set<number>([0, 1, selfPid])
  for (let p = byPid.get(selfPid), i = 0; p && i < 64; p = byPid.get(p.ppid), i++) out.add(p.pid)
  return out
}

/**
 * What to kill for this agent: processes of its ledger that are still alive (same pid AND start
 * time), and what they have since started — minus Superagent and its ancestors, the agent's own
 * plumbing, whatever another agent owns, and `keep` (what the agent still waits on). Leaves first.
 */
export function reclaimTargets(input: {
  chatId: string
  ledger: Ledger
  live: Proc[]
  selfPid: number
  keep?: ReadonlySet<number>
  /** Only roots (and what they started) passing this: e.g. just the test apps. */
  only?: (p: { args: string }) => boolean
  /** Left alone, with everything it started and everything that started it (stopping a parent stops the child). */
  spare?: (p: { args: string }) => boolean
}): Proc[] {
  const { chatId, ledger, live, selfPid } = input
  const safe = protectedPids(live, selfPid)
  const mine = new Set(ledger.of(chatId).map(procKey))
  // A recorded root that is Superagent, an ancestor of it or the agent's plumbing is dropped with
  // everything under it: its tree holds other agents' processes.
  const roots = live.filter(
    (p) => mine.has(procKey(p)) && !safe.has(p.pid) && !isInfra(p.args) && (!input.only || input.only(p))
  )
  const spared = new Set<number>()
  if (input.spare) {
    const byPid = new Map(live.map((p) => [p.pid, p]))
    for (const s of live.filter((p) => input.spare!(p))) {
      for (const d of descendants(live, s.pid)) spared.add(d.pid)
      for (let p: Proc | undefined = s, n = 0; p && n < 64; p = byPid.get(p.ppid), n++) spared.add(p.pid)
    }
  }
  const picked = new Map<number, Proc>()
  const add = (p: Proc): void => {
    if (safe.has(p.pid) || spared.has(p.pid) || input.keep?.has(p.pid) || isInfra(p.args)) return
    const o = ledger.ownerOf(p)
    if (o && o !== chatId) return
    picked.set(p.pid, p)
  }
  for (const r of roots) {
    add(r)
    for (const d of descendants(live, r.pid)) add(d)
  }
  // Children before parents, so a parent does not respawn what was just stopped.
  const depth = (p: Proc): number => {
    let n = 0
    const byPid = new Map(live.map((x) => [x.pid, x]))
    for (let q = byPid.get(p.ppid); q && n < 64; q = byPid.get(q.ppid)) n++
    return n
  }
  return [...picked.values()].sort((a, b) => depth(b) - depth(a))
}

/** What an agent's turn leaves that nobody needs once it ends: test apps, browsers, dev servers, watchers. Not a
 *  service emulator: that one gets 30 quiet minutes (idle-sweep.ts), as the person was told. */
export function isTestApp(args: string): boolean {
  const k = classify(args)
  return k === 'electron' || k === 'playwright' || k === 'server' || k === 'watcher'
}

export type ReclaimReason = 'closed' | 'exited' | 'done' | 'idle'

export const RECLAIM_IDLE_MS = 5 * 60_000

/**
 * Whether an agent's leftovers go now, and why. Closed always goes. Otherwise nothing goes while its
 * turn runs, or while it waits on something live (a Monitor / background task, an open approval, a
 * build slot it asked for). Then: its process is gone (turn killed, or it exited), the Conductor
 * calls it Done, or it has been idle RECLAIM_IDLE_MS.
 */
export function dueReason(c: {
  closed: boolean
  generating: boolean
  /** Its agent process is gone. */
  exited: boolean
  done: boolean
  /** Background tasks, an open approval, or a queued build slot: something it still waits on. */
  waitingOn: number
  /** When its last turn ended (ms), or null if unknown. */
  idleSince: number | null
  now: number
  idleMs?: number
}): ReclaimReason | null {
  if (c.closed) return 'closed'
  if (c.generating || c.waitingOn > 0) return null
  if (c.exited) return 'exited'
  if (c.done) return 'done'
  if (c.idleSince != null && c.now - c.idleSince >= (c.idleMs ?? RECLAIM_IDLE_MS)) return 'idle'
  return null
}

/** The simulators a shell command boots: `xcrun simctl boot <UDID>` (also `bootstatus … -b`). */
export function simulatorsBootedBy(command: string): string[] {
  const out = new Set<string>()
  const re = /simctl\s+boot(?:status)?\s+([0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12})/gi
  for (const m of command.matchAll(re)) out.add(m[1].toUpperCase())
  return [...out]
}

export interface Freed {
  sims: number
  procs: number
}

export const noFreed = (): Freed => ({ sims: 0, procs: 0 })

/** "Freed: 1 simulator, 3 processes" (null when nothing). */
export function freedLine(f: Freed | null | undefined): string | null {
  if (!f || (!f.sims && !f.procs)) return null
  const parts: string[] = []
  if (f.sims) parts.push(`${f.sims} simulator${f.sims === 1 ? '' : 's'}`)
  if (f.procs) parts.push(`${f.procs} process${f.procs === 1 ? '' : 'es'}`)
  return `Freed: ${parts.join(', ')}`
}

export interface Held {
  who: string
  sims: number
  procs: number
  kinds: LeftoverKind[]
}

/** Main's state block: what finished agents still hold (one line; none when nothing leaks). */
export function leakLines(held: Held[]): string[] {
  const rows = held.filter((h) => h.sims || h.procs)
  if (!rows.length) return []
  const one = (h: Held): string => {
    const bits: string[] = []
    if (h.sims) bits.push(`${h.sims} simulator${h.sims === 1 ? '' : 's'}`)
    if (h.procs) {
      const k = [...new Set(h.kinds.filter((x) => x !== 'other'))].slice(0, 3)
      bits.push(`${h.procs} process${h.procs === 1 ? '' : 'es'}${k.length ? ` (${k.join(', ')})` : ''}`)
    }
    return `${h.who} ${bits.join(' + ')}`
  }
  const shown = rows.slice(0, 6).map(one).join('; ')
  return [
    `Leaks: finished agents still hold ${shown}${rows.length > 6 ? `; +${rows.length - 6} more` : ''}. Superagent frees them itself; if one stays, tell the person.`
  ]
}
