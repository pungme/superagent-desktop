/**
 * What runs on the Mac on behalf of Superagent's agents, for the Conductor to look at and act on
 * (`conductor_list_processes` / `conductor_stop_processes`) and for the reclaimer's own idle sweep. Pure:
 * main/agent-reclaim.ts samples `ps` and `lsof`.
 *
 * Ownership is the reclaimer's ledger (agent-leftovers.ts): a process seen under an agent's own process.
 * Flags:
 *  - idle: it used no CPU time for IDLE_PROC_MS (its cumulative CPU time did not move);
 *  - owner-done: its agent is Done or closed;
 *  - orphan: its parent died (re-parented to launchd) while its agent was gone or idle.
 * Stops on its own only what is the agents' AND (owner done/closed, or orphan and idle). A server on a port
 * that no agent's ledger holds is never stopped, only listed ("unclaimed").
 */

import { classify, type LeftoverKind } from './agent-leftovers'

export const IDLE_PROC_MS = 30 * 60_000

export interface ProcRow {
  pid: number
  ppid: number
  start: string
  cpu: number
  /** Resident memory, KB. */
  rssKb: number
  /** Cumulative CPU seconds. */
  cpuSec: number
  /** Seconds since it started. */
  ageSec: number
  args: string
}

/** `ps -axo pid=,ppid=,lstart=,pcpu=,rss=,cputime=,etime=,args=` → rows. */
export function parseProcRows(text: string): ProcRow[] {
  const out: ProcRow[] = []
  const re =
    /^\s*(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]{8}\s+\d{4})\s+([\d.]+)\s+(\d+)\s+([\d:.-]+)\s+([\d:-]+)\s+(.*)$/
  for (const line of text.split('\n')) {
    const m = re.exec(line)
    if (m)
      out.push({
        pid: +m[1],
        ppid: +m[2],
        start: m[3],
        cpu: parseFloat(m[4]) || 0,
        rssKb: +m[5],
        cpuSec: clockSec(m[6]),
        ageSec: clockSec(m[7]),
        args: m[8]
      })
  }
  return out
}

/** "1-02:03:04", "02:03:04", "03:04", "1:02.50" → seconds. */
export function clockSec(s: string): number {
  const [d, rest] = s.includes('-') ? s.split('-') : ['0', s]
  const parts = rest.split(':').map((x) => parseFloat(x) || 0)
  let sec = 0
  for (const p of parts) sec = sec * 60 + p
  return Math.round(sec + (parseInt(d, 10) || 0) * 86400)
}

/** `lsof -nP -iTCP -sTCP:LISTEN -Fpn` → pid → ports. */
export function parseListeners(text: string): Map<number, number[]> {
  const out = new Map<number, number[]>()
  let pid = 0
  for (const line of text.split('\n')) {
    if (line.startsWith('p')) pid = parseInt(line.slice(1), 10) || 0
    else if (line.startsWith('n') && pid) {
      const port = parseInt(line.slice(line.lastIndexOf(':') + 1), 10)
      if (!Number.isFinite(port)) continue
      const a = out.get(pid) ?? []
      if (!a.includes(port)) a.push(port)
      out.set(pid, a)
    }
  }
  return out
}

export interface Connection {
  pid: number
  local: string
  remote: string
}

/** `lsof -nP -iTCP -sTCP:ESTABLISHED -Fpn` → who is connected to what ("127.0.0.1:5000->127.0.0.1:8080"). */
export function parseConnections(text: string): Connection[] {
  const out: Connection[] = []
  let pid = 0
  for (const line of text.split('\n')) {
    if (line.startsWith('p')) pid = parseInt(line.slice(1), 10) || 0
    else if (line.startsWith('n') && pid) {
      const [local, remote] = line.slice(1).split('->')
      if (remote) out.push({ pid, local, remote })
    }
  }
  return out
}

/** Remembers when each process last used CPU time, across samples. */
export class IdleClock {
  private seen = new Map<string, { cpuSec: number; at: number }>()
  /** Feed a sample; returns ms each process has been idle (0 when it just used CPU). */
  update(rows: ProcRow[], now: number): Map<string, number> {
    const idle = new Map<string, number>()
    const live = new Set<string>()
    for (const r of rows) {
      const k = `${r.pid}@${r.start}`
      live.add(k)
      const prev = this.seen.get(k)
      if (!prev || r.cpuSec > prev.cpuSec) this.seen.set(k, { cpuSec: r.cpuSec, at: now })
      idle.set(k, now - (this.seen.get(k)?.at ?? now))
    }
    for (const k of [...this.seen.keys()]) if (!live.has(k)) this.seen.delete(k)
    return idle
  }
}

export interface ListedProc {
  pid: number
  /** "#181 Fix the header", or "unclaimed". */
  owner: string
  ownerChatId: string | null
  kind: LeftoverKind
  ageSec: number
  cpu: number
  memMb: number
  ports: number[]
  idleMin: number
  flags: ('idle' | 'owner-done' | 'orphan' | 'unclaimed')[]
  /** What the Conductor's sweep would do: stop it, or only list it. */
  verdict: 'stop' | 'keep' | 'list'
  command: string
  /** Its working folder (for the ones nobody of ours started). */
  folder?: string
}

/**
 * A developer runtime: node, python (also Xcode's Python.app, which serves \`python3 -m http.server\`), ruby,
 * bun, deno, php, java, uvicorn… Anything else inside an app bundle is that app's own and never listed.
 */
export function devRuntime(args: string): boolean {
  const exe = args.split(/\s+/)[0] ?? ''
  if (/Python\.app\/Contents\/MacOS\/Python$/.test(exe)) return true
  if (/\.app\/Contents\//.test(exe) || /^\/(?:System|usr\/libexec|usr\/sbin|sbin)\//.test(exe)) return false
  return /(?:^|\/)(?:node|python[\d.]*|ruby|bun|deno|php|java|uvicorn|gunicorn|rails|npm|npx|pnpm|yarn|vite|next|webpack|http-server|serve|tsx|ts-node)$/.test(exe)
}

/** "~/HOBBY/wepush/…/creator-manager" → its last two parts. */
export function shortPath(p: string): string {
  const parts = p.split('/').filter(Boolean)
  return parts.slice(-2).join('/') || p
}

/** A folder's label for the person: the project it is in, an agent copy of it, or the temp folder. */
export function folderLabel(
  cwd: string,
  projects: { name: string; path: string }[],
  tmpRoots: string[] = ['/tmp', '/private/tmp']
): string | null {
  const hit = projects
    .filter((p) => cwd === p.path || cwd.startsWith(p.path + '/'))
    .sort((a, b) => b.path.length - a.path.length)[0]
  if (hit) {
    const rest = cwd.slice(hit.path.length)
    return /\/\.worktrees\//.test(rest + '/') ? `${hit.name} (agent folder ${shortPath(cwd)})` : hit.name
  }
  if (/\/\.worktrees\//.test(cwd)) return `agent folder ${shortPath(cwd)}`
  const tmp = tmpRoots.find((t) => cwd === t || cwd.startsWith(t.replace(/\/$/, '') + '/'))
  if (tmp) return `temp folder ${shortPath(cwd)}`
  return null
}

/**
 * The listing: every process an agent of `chats` owns (alive now), plus listening servers nobody owns
 * that run from one of the project's folders (`roots`), never anything else.
 */
export function listProcesses(input: {
  rows: ProcRow[]
  ownerOf: (p: { pid: number; start: string }) => string | null
  /** Agents in scope (this project), with names and states. */
  chats: Map<string, { name: string; finished: boolean; working: boolean }>
  listeners: Map<number, number[]>
  /** Working folder per pid (only asked for dev runtimes nobody owns). */
  cwdOf?: (pid: number) => string | null
  /** "WePush Creator Manager", "Superagent agent folder", "temp folder"… for a known folder, else null. */
  labelOf?: (cwd: string) => string | null
  /** Superagent's own process tree (its agents' plumbing): never listed as someone else's. */
  ours?: ReadonlySet<number>
  roots?: string[]
  idleMs: Map<string, number>
  selfPid: number
  idleLimitMs?: number
}): ListedProc[] {
  const limit = input.idleLimitMs ?? IDLE_PROC_MS
  const out: ListedProc[] = []
  const pids = new Set(input.rows.map((r) => r.pid))
  for (const r of input.rows) {
    if (r.pid === input.selfPid || r.pid <= 1) continue
    const key = `${r.pid}@${r.start}`
    const owner = input.ownerOf(r)
    const ports = input.listeners.get(r.pid) ?? []
    const idle = input.idleMs.get(key) ?? 0
    const base = {
      pid: r.pid,
      kind: classify(r.args),
      ageSec: r.ageSec,
      cpu: r.cpu,
      memMb: Math.round(r.rssKb / 1024),
      ports,
      idleMin: Math.floor(idle / 60_000),
      command: r.args.slice(0, 160)
    }
    if (owner) {
      const c = input.chats.get(owner)
      if (!c) continue // another project's agent: not ours to show here
      const flags: ListedProc['flags'] = []
      if (idle >= limit) flags.push('idle')
      if (c.finished) flags.push('owner-done')
      // Its parent died, and its agent is not mid-turn (a working agent may still be using it).
      const orphan = (r.ppid === 1 || !pids.has(r.ppid)) && !c.working
      if (orphan) flags.push('orphan')
      const stop = c.finished || (orphan && idle >= limit)
      out.push({ ...base, owner: c.name, ownerChatId: owner, flags, verdict: stop ? 'stop' : 'keep' })
    } else if (input.cwdOf && !input.ours?.has(r.pid) && devRuntime(r.args)) {
      // Not started by an agent Superagent saw: listed for the person, never stopped without their click.
      const cwd = input.cwdOf(r.pid)
      if (!cwd) continue
      const label = input.labelOf?.(cwd) ?? null
      if (!ports.length && !label) continue // a quiet script in a folder nobody knows: not ours to show
      // No port, not a server or watcher, and still busy: a helper of something running, not a leftover.
      if (!ports.length && base.kind === 'other' && idle < limit) continue
      const flags: ListedProc['flags'] = ['unclaimed']
      if (idle >= limit) flags.push('idle')
      out.push({
        ...base,
        owner: label ?? shortPath(cwd),
        ownerChatId: null,
        flags,
        verdict: 'list',
        folder: cwd
      })
    }
  }
  return out.sort((a, b) => (a.owner === b.owner ? b.memMb - a.memMb : a.owner.localeCompare(b.owner)))
}

/** The pids a stop request may touch: only listed ones the agents own (never "unclaimed"). */
export function stoppable(list: ListedProc[], pids: number[] | 'idle'): ListedProc[] {
  const owned = list.filter((p) => p.ownerChatId)
  return pids === 'idle' ? owned.filter((p) => p.verdict === 'stop') : owned.filter((p) => pids.includes(p.pid))
}

/**
 * Processes nobody of ours started may be stopped only on the person's own word: their last message (in
 * the last 10 minutes) names the pid, or says "stop all idle" (then only the idle ones). Never an agent's
 * say-so: a Conductor message or a [Superagent] notice does not count.
 */
export function personApproved(
  list: ListedProc[],
  pids: number[] | 'idle',
  said: { text: string; at: number } | undefined,
  now: number
): ListedProc[] {
  if (!said || now - said.at > 10 * 60_000) return []
  const text = said.text.toLowerCase()
  const others = list.filter((p) => !p.ownerChatId)
  const allIdle = /stop all idle/.test(text)
  const want = pids === 'idle' ? others.filter((p) => p.flags.includes('idle')).map((p) => p.pid) : pids
  return others.filter(
    (p) =>
      want.includes(p.pid) &&
      (new RegExp(`(^|\\D)${p.pid}(\\D|$)`).test(text) || (allIdle && p.flags.includes('idle')))
  )
}

/** The ask block the Conductor shows the person: one Stop per server, and Stop all idle. */
export function stopChoices(list: ListedProc[]): { label: string; hint: string }[] {
  // Idle ones first, then the oldest: those are the likely leftovers.
  const others = list
    .filter((p) => !p.ownerChatId)
    .sort((a, b) => Number(b.flags.includes('idle')) - Number(a.flags.includes('idle')) || b.ageSec - a.ageSec)
  const opts = others.slice(0, 3).map((p) => ({
    label: `Stop ${p.pid}${p.ports.length ? ` :${p.ports[0]}` : ''} ${shortName(p)}`.slice(0, 60),
    hint: `${p.folder ? shortPath(p.folder) : p.owner} · up ${ageWords(p.ageSec)} · ${p.cpu.toFixed(0)}% CPU${p.flags.includes('idle') ? ' · idle' : ''}`
  }))
  if (others.some((p) => p.flags.includes('idle')))
    opts.push({ label: 'Stop all idle', hint: `${others.filter((p) => p.flags.includes('idle')).length} servers that used no CPU for 30 min` })
  return opts
}

function shortName(p: ListedProc): string {
  return p.owner.split(' (')[0]
}

export function ageWords(sec: number): string {
  if (sec >= 86_400) return `${Math.floor(sec / 86_400)} d`
  if (sec >= 3600) return `${Math.floor(sec / 3600)} h`
  return `${Math.max(1, Math.floor(sec / 60))} min`
}

const WORD: Partial<Record<LeftoverKind, [string, string]>> = {
  server: ['dev server', 'dev servers'],
  electron: ['Electron test app', 'Electron test apps'],
  playwright: ['Playwright browser', 'Playwright browsers'],
  watcher: ['watcher', 'watchers'],
  emulator: ['test emulator', 'test emulators'],
  build: ['build process', 'build processes']
}

/** "Stopped 3 idle dev servers from #181" (and the other kinds), one line. */
export function stoppedNote(stopped: ListedProc[], idle = true): string | null {
  if (!stopped.length) return null
  const byOwner = new Map<string, ListedProc[]>()
  for (const p of stopped) byOwner.set(p.owner, [...(byOwner.get(p.owner) ?? []), p])
  const parts: string[] = []
  for (const [owner, ps] of byOwner) {
    const kinds = new Map<string, number>()
    for (const p of ps) {
      const w = WORD[p.kind] ?? ['process', 'processes']
      kinds.set(w.join('|'), (kinds.get(w.join('|')) ?? 0) + 1)
    }
    const what = [...kinds]
      .map(([w, n]) => {
        const [one, many] = w.split('|')
        return `${n} ${idle ? 'idle ' : ''}${n === 1 ? one : many}`
      })
      .join(', ')
    parts.push(`${what} from ${owner.split(' ')[0]}`)
  }
  return `Stopped ${parts.join('; ')}`
}

/** For the tool's answer: one line per process. */
export function processLine(p: ListedProc): string {
  const age = ageWords(p.ageSec)
  return `${p.pid} ${p.owner}${p.folder ? ` · ${p.folder}` : ''} · ${p.kind} · up ${age} · ${p.cpu.toFixed(0)}% CPU · ${p.memMb} MB${p.ports.length ? ` · port ${p.ports.join(',')}` : ''}${p.flags.length ? ` · ${p.flags.join(', ')}` : ''} → ${p.verdict} · ${p.command.slice(0, 80)}`
}

/** The ports of pages on this Mac among these addresses. */
export function localPorts(urls: string[]): Set<number> {
  const out = new Set<number>()
  for (const u of urls) {
    const m = /^https?:\/\/(?:localhost|[\w-]+\.localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1?\]):(\d+)/i.exec(u)
    if (m) out.add(Number(m[1]))
  }
  return out
}
