/**
 * Idle agents go to sleep: Superagent stops an agent's CLI process once it has had nothing to do
 * for a while, and the next message resumes the same conversation (`claude --resume <session>`),
 * the path every send to a chat with no live agent already takes (companion/rpc.ts `sendToChat`,
 * the same one the resume after a restart uses). Each `claude` holds about 250-350 MB; twenty idle
 * ones were 5 GB on a Mac down to 0.2 GB free (research #228, #237).
 *
 * Sleeping is not a state: a Done agent stays Done, a Waiting one Waiting. Its card only shows a
 * quiet "sleeping" hint (`sleepingHint`).
 *
 * The rule is here, without Electron, so it is unit-tested whole. main/companion/reaper.ts applies
 * it to agents no window owns; a window's own chats (EasyChat) sleep after `windowSleepMs`.
 */

/** The localStorage / kv key of the setting (Settings → Agents), in minutes; '0' = never. */
export const SLEEP_KEY = 'cove.agentSleepMin'
export const SLEEP_DEFAULT_MIN = 10
/** What the Settings menu offers (0 = never). */
export const SLEEP_CHOICES_MIN = [2, 5, 10, 20, 30, 60, 0] as const
/**
 * A chat the person left in the window (mounted, off screen) has slept after two minutes since
 * 2026-11: it is the cheap case (its transcript is on screen state already). The setting can make
 * it sooner, never later, and Never turns it off too.
 */
export const WINDOW_SLEEP_MAX_MS = 2 * 60_000

/** The setting as stored: minutes, 0 for never; anything unreadable is the default. */
export function sleepMinutes(raw: string | null | undefined): number {
  if (raw == null || raw === '') return SLEEP_DEFAULT_MIN
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0) return SLEEP_DEFAULT_MIN
  return n === 0 ? 0 : Math.max(1, Math.round(n))
}

/** After how long an idle agent no window owns sleeps, or null for never. */
export function sleepAfterMs(raw: string | null | undefined): number | null {
  const m = sleepMinutes(raw)
  return m === 0 ? null : m * 60_000
}

/** After how long a window's off-screen idle chat sleeps, or null for never. */
export function windowSleepMs(raw: string | null | undefined): number | null {
  const ms = sleepAfterMs(raw)
  return ms === null ? null : Math.min(ms, WINDOW_SLEEP_MAX_MS)
}

/** The setting's words: "10 minutes", "1 hour", "Never". */
export function sleepLabel(min: number): string {
  if (min === 0) return 'Never'
  if (min % 60 === 0) return min === 60 ? '1 hour' : `${min / 60} hours`
  return min === 1 ? '1 minute' : `${min} minutes`
}

/** What is known about one live agent when the sleeper looks at it. */
export interface SleepFacts {
  /** A turn is running (from the message in until its `result`): a tool call in flight is inside it. */
  generating: boolean
  /** Background tasks, Monitors and sub-agents of its own still alive. */
  background: number
  /** A permission prompt (or any approval) of its waits for the person. */
  approval: boolean
  /** It holds or waits for a heavy-job slot (build, tests, install). */
  slot: boolean
  /** Its last word was that it waits for the Mac's load or a build slot (the Conductor sends it on). */
  waitsOnLoad: boolean
  /** A window shows its chat right now. */
  shown: boolean
  /** Picked to be resumed (after a restart) and not yet started on it. */
  resuming: boolean
  /** When it last did anything: started, said something, or was sent something. */
  lastActivity: number
}

export type SleepVerdict = { sleep: true } | { sleep: false; why: string }

/** Whether an agent should go to sleep now. The first reason to keep it wins. */
export function sleepVerdict(f: SleepFacts, now: number, afterMs: number | null): SleepVerdict {
  if (afterMs === null) return { sleep: false, why: 'sleep is off' }
  if (f.generating) return { sleep: false, why: 'working' }
  if (f.approval) return { sleep: false, why: 'a permission request is open' }
  if (f.background > 0) return { sleep: false, why: 'background work running' }
  if (f.slot) return { sleep: false, why: 'on a build slot' }
  if (f.waitsOnLoad) return { sleep: false, why: 'waiting on the load' }
  if (f.shown) return { sleep: false, why: 'open on screen' }
  if (f.resuming) return { sleep: false, why: 'being resumed' }
  if (now - f.lastActivity < afterMs) return { sleep: false, why: 'active recently' }
  return { sleep: true }
}

/** The `why` an agent put to sleep is stopped with (agents.log); also how a sleep is told apart. */
export function sleepReason(afterMs: number): string {
  return afterMs < 60_000
    ? `asleep: idle ${Math.round(afterMs / 1000)} s`
    : `asleep: idle ${Math.round(afterMs / 60_000)} min`
}

/**
 * Whether a card shows the "sleeping" hint: an agent of a Conductor that is not closed and not at
 * work, has a conversation to resume, and has no live process (put to sleep, or not woken since
 * Superagent started). Working, held or resuming agents never say it.
 */
export function sleepingHint(a: {
  live: boolean
  resumable: boolean
  closed: boolean
  state: string | undefined
}): boolean {
  if (a.live || a.closed || !a.resumable) return false
  return a.state !== 'working'
}

/** One row of `ps -axo pid=,ppid=,args=`. */
export interface PsRow {
  pid: number
  ppid: number
  args: string
}

export function parsePsRows(out: string): PsRow[] {
  const rows: PsRow[] = []
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)
    if (m) rows.push({ pid: Number(m[1]), ppid: Number(m[2]), args: m[3] })
  }
  return rows
}

/**
 * A shell command of the agent's own is still running under its CLI process: a Bash call sent to
 * the background (`run_in_background`), a `sleep 30` watch loop, a build or test run. Claude Code runs
 * every Bash command as `zsh -c "source …/shell-snapshots/snapshot-…"`, so those shells are what to
 * look for; a stdio MCP server the person configured is not a shell and does not keep it awake.
 * Seen in production on 2026-12-01: an agent stopped for being idle while its `run_in_background`
 * test run still ran ("Background shell command didn't finish before the previous session ended"):
 * the CLI never listed that shell as a background task.
 */
export function runsOwnShell(rows: PsRow[], rootPids: number[]): boolean {
  const kids = new Map<number, PsRow[]>()
  for (const r of rows) {
    const a = kids.get(r.ppid)
    if (a) a.push(r)
    else kids.set(r.ppid, [r])
  }
  const seen = new Set<number>(rootPids)
  const stack = [...rootPids]
  while (stack.length) {
    for (const k of kids.get(stack.pop()!) ?? []) {
      if (seen.has(k.pid)) continue
      seen.add(k.pid)
      // "(zsh)": a shell already exiting (a zombie waiting to be reaped) is not work.
      if (!k.args.startsWith('(') && /shell-snapshots\/snapshot-/.test(k.args)) return true
      stack.push(k.pid)
    }
  }
  return false
}
