import { agentBus, listSessions, stopAgent } from '../agent'
import { isGenerating, logBus } from './log'
import { isActive } from '../../shared/conductor-state'
import { type LiveTask } from '../../shared/bg-tasks'
import { pollOf, type Poll } from '../../shared/bg-poll'
import {
  orderRunning,
  runningItem,
  type RunningItem,
  type TrackedLive
} from '../../shared/running-mini'
import {
  SLEEP_KEY,
  sleepAfterMs,
  sleepReason,
  sleepVerdict,
  type SleepFacts
} from '../../shared/agent-sleep'

/**
 * Idle agents go to sleep (shared/agent-sleep.ts has the rule). Agents no window owns (the
 * Conductor's agents, the phone's chats, routines, the dot) are stopped here once idle for the
 * Settings → Agents time (10 min by default); the window puts its own off-screen chats to sleep.
 * The next send resumes the same conversation (`sendToChat` → `startAgent` with its session id).
 */
const lastActivity = new Map<string, number>()
/**
 * Background jobs (sub-agents included) each session has running, as its
 * last `background_tasks_changed` said. A sub-agent can work for a long time
 * without a word to the main stream; idle by events is not idle then.
 */
// Keep identities, not separate counters: a finish notification and a replacement
// list must remove the same child, even when no further parent output arrives.
const liveTasks = new Map<string, Map<string, TrackedLive>>()
const taskAliases = new Map<string, Map<string, string>>()
/**
 * The command of each Bash / Monitor call, by tool_use id, per session (the newest 64): a task's
 * system events carry only its description, and whether it is a timed poll (shared/bg-poll.ts)
 * needs the command too.
 */
const toolCommands = new Map<string, Map<string, string>>()
const COMMANDS_KEPT = 64

function rememberCommands(id: string, event: Record<string, unknown>): void {
  const content = (event.message as { content?: unknown } | undefined)?.content
  if (!Array.isArray(content)) return
  for (const b of content as { type?: string; id?: string; name?: string; input?: unknown }[]) {
    if (b?.type !== 'tool_use' || !b.id || (b.name !== 'Bash' && b.name !== 'Monitor')) continue
    const i = (b.input ?? {}) as { command?: unknown }
    if (typeof i.command !== 'string') continue
    const m = toolCommands.get(id) ?? new Map<string, string>()
    m.set(b.id, i.command.slice(0, 4000))
    while (m.size > COMMANDS_KEPT) m.delete(m.keys().next().value as string)
    toolCommands.set(id, m)
  }
}
let timer: ReturnType<typeof setInterval> | null = null

let tracking = false
/**
 * Follow each session's background tasks and sub-agents. Started by the reaper, and by itself for
 * the Conductor's states (`backgroundOfChat`), whether or not a phone is paired.
 */
export function trackBackground(): void {
  if (tracking) return
  tracking = true
  agentBus.on(
    'event',
    ({ id, chatId, event }: { id: string; chatId?: string; event?: Record<string, unknown> }) => {
      if (!event) return
      if (event.type === 'assistant') return rememberCommands(id, event)
      if (event.type !== 'system') return
      const tasks = liveTasks.get(id) ?? new Map<string, TrackedLive>()
      const aliases = taskAliases.get(id) ?? new Map<string, string>()
      const task = typeof event.task_id === 'string' ? event.task_id : undefined
      const tool = typeof event.tool_use_id === 'string' ? event.tool_use_id : undefined
      const desc = typeof event.description === 'string' ? event.description : undefined
      if (event.subtype === 'background_tasks_changed') {
        // Replace semantics, but a task that was already live keeps its start time, its tool id
        // and its name: the cards show how long it has run and open its pill.
        const before = new Map(tasks)
        tasks.clear()
        for (const t of (event.tasks as LiveTask[] | undefined) ?? []) {
          if (!t.task_id) continue
          const was = before.get(t.task_id)
          tasks.set(t.task_id, {
            kind: t.task_type ?? was?.kind,
            tool: was?.tool,
            description: t.description || was?.description,
            ...(was?.command ? { command: was.command } : {}),
            startedAt: was?.startedAt ?? Date.now()
          })
        }
      } else if (event.subtype === 'task_started' && (task || tool)) {
        const key = task ?? tool!
        if (tool) aliases.set(tool, key)
        const was = tasks.get(key)
        const command = (tool && toolCommands.get(id)?.get(tool)) || was?.command
        tasks.set(key, {
          kind: String(event.task_type ?? ''),
          tool,
          description: desc || was?.description,
          ...(command ? { command } : {}),
          startedAt: was?.startedAt ?? Date.now()
        })
      } else if (event.subtype === 'task_notification' && (task || tool)) {
        tasks.delete(task ?? aliases.get(tool!) ?? tool!)
        if (tool) aliases.delete(tool)
      } else return
      liveTasks.set(id, tasks)
      taskAliases.set(id, aliases)
      const chat = chatId ?? listSessions().find((s) => s.id === id)?.chatId
      if (chat) logBus.emit('busy', { chatId: chat })
    }
  )
  agentBus.on('exit', ({ id, chatId }: { id: string; chatId?: string }) => {
    liveTasks.delete(id)
    taskAliases.delete(id)
    toolCommands.delete(id)
    if (chatId) logBus.emit('busy', { chatId })
  })
}

/** What the sleeper cannot see from here, handed in by index.ts (no imports: tests mock agent/log). */
export interface SleepProbes {
  /** Minutes setting, raw ('cove.agentSleepMin'). */
  setting: () => string | null | undefined
  approval: (chatId: string) => boolean
  slot: (chatId: string) => boolean
  waitsOnLoad: (chatId: string) => boolean
  shown: (chatId: string) => boolean
  resuming: (chatId: string) => boolean
  /**
   * The chats among these whose agent still runs a shell command of its own (one `ps`, only when
   * some agent is about to sleep; shared/agent-sleep.ts `runsOwnShell`).
   */
  ownShells?: (chatIds: string[]) => Promise<Set<string>>
  /** Test runs only (COVE_E2E_SLEEP_MS): the idle time in ms, over the setting's minutes. */
  afterMs?: () => number | null
  log?: (line: string) => void
}
let probes: SleepProbes = {
  setting: () => null,
  approval: () => false,
  slot: () => false,
  waitsOnLoad: () => false,
  shown: () => false,
  resuming: () => false
}
export function setSleepProbes(p: Partial<SleepProbes>): void {
  probes = { ...probes, ...p }
}
export { SLEEP_KEY }

/** Put every idle agent no window owns to sleep. Returns the chats put to sleep (tests, logs). */
export async function sleepIdleAgents(now = Date.now()): Promise<string[]> {
  const afterMs = probes.afterMs
    ? safe(() => probes.afterMs!(), null)
    : sleepAfterMs(safe(() => probes.setting(), null))
  if (afterMs === null) return []
  const due = (s: { id: string; owned: boolean; chatId?: string }, at: number): boolean => {
    if (s.owned) return false // the window's own: it sleeps them when they leave the screen
    if (sleptIds.has(s.id)) return false // stopped already, its exit on the way
    const chat = s.chatId
    const facts: SleepFacts = {
      generating: chat ? isGenerating(chat) : false,
      background: liveTasks.get(s.id)?.size ?? 0,
      approval: chat ? safe(() => probes.approval(chat), true) : false,
      slot: chat ? safe(() => probes.slot(chat), true) : false,
      waitsOnLoad: chat ? safe(() => probes.waitsOnLoad(chat), true) : false,
      shown: chat ? safe(() => probes.shown(chat), true) : false,
      resuming: chat ? safe(() => probes.resuming(chat), true) : false,
      lastActivity: lastActivity.get(s.id) ?? at
    }
    if (!lastActivity.has(s.id)) lastActivity.set(s.id, at)
    return sleepVerdict(facts, at, afterMs).sleep
  }
  const candidates = listSessions().filter((s) => due(s, now))
  if (!candidates.length) return []
  // Its own shell commands still running (a background run the CLI did not list): stays awake.
  let shells = new Set<string>()
  if (probes.ownShells) {
    try {
      shells = await probes.ownShells(
        candidates.map((s) => s.chatId).filter((c): c is string => !!c)
      )
    } catch {
      return [] // could not look: never stop an agent on a guess
    }
  }
  const slept: string[] = []
  for (const s of candidates) {
    if (s.chatId && shells.has(s.chatId)) continue
    // Looked again after the wait: a message or a turn may have come in meanwhile.
    const still = listSessions().find((x) => x.id === s.id)
    if (!still || !due(still, now)) continue
    sleptIds.add(s.id)
    lastActivity.delete(s.id)
    stopAgent(s.id, sleepReason(afterMs))
    if (s.chatId) slept.push(s.chatId)
  }
  if (slept.length)
    probes.log?.(
      `sleep: ${slept.length} idle agent(s) asleep (${slept.map((c) => c.slice(0, 8)).join(' ')})`
    )
  return slept
}

/** Sessions put to sleep whose exit has not come yet (never stopped twice). */
const sleptIds = new Set<string>()

/** A probe that throws counts as "keep it awake": never stop an agent on a guess. */
function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn()
  } catch {
    return fallback
  }
}

export function startReaper(): void {
  if (timer) return
  trackBackground()
  const touch = ({ id }: { id: string }): void => {
    lastActivity.set(id, Date.now())
  }
  agentBus.on('started', touch)
  agentBus.on('event', touch)
  agentBus.on('user', touch)
  agentBus.on('resend', touch)
  agentBus.on('exit', ({ id }: { id: string }) => {
    lastActivity.delete(id)
    sleptIds.delete(id)
  })
  // A test run looks more often (COVE_E2E_SLEEP_TICK_MS; stripped from a packaged build).
  timer = setInterval(
    () => void sleepIdleAgents(),
    Number(process.env.COVE_E2E_SLEEP_TICK_MS) || 60_000
  )
  timer.unref?.()
}

/**
 * Background tasks and sub-agents still live for a chat's agent: the Conductor counts an agent
 * with a build or deploy running in the background as Working, not idle or done.
 */
export function backgroundOfChat(chatId: string): number {
  let n = 0
  for (const s of listSessions()) if (s.chatId === chatId) n += liveTasks.get(s.id)?.size ?? 0
  return n
}

/**
 * Sub-agents of this chat running in the background: its turn may have ended while they do its
 * work, which the Conductor shows as Working, not Waiting.
 */
export function subAgentsOfChat(chatId: string): number {
  let n = 0
  for (const s of listSessions())
    if (s.chatId === chatId)
      n += [...(liveTasks.get(s.id)?.values() ?? [])].filter((t) => t.kind === 'local_agent').length
  return n
}

/**
 * The same live tasks by name, for the cards' mini "running" row (shared/running-mini.ts): sub-agents
 * first, then background tasks and Monitors, oldest first.
 */
export function runningOfChat(chatId: string): RunningItem[] {
  const now = Date.now()
  const out: RunningItem[] = []
  for (const s of listSessions())
    if (s.chatId === chatId)
      for (const [id, t] of liveTasks.get(s.id) ?? []) out.push(runningItem(id, t, now))
  return orderRunning(out)
}

/**
 * The live tasks of this chat's agent that only wait on something outside (a timed poll, a CI
 * watch): the card shows Waiting for them, not Working (shared/bg-poll.ts).
 */
export function pollsOfChat(chatId: string): Poll[] {
  const out: Poll[] = []
  for (const s of listSessions())
    if (s.chatId === chatId)
      for (const t of liveTasks.get(s.id)?.values() ?? []) {
        const p = pollOf(t)
        if (p) out.push(p)
      }
  return out
}

/** Anything of this chat's agent running (turn or sub-agents): shared/conductor-state.ts `isActive`. */
export function isChatActive(chatId: string): boolean {
  return isActive({
    generating: isGenerating(chatId),
    subAgents: subAgentsOfChat(chatId),
    background: backgroundOfChat(chatId)
  })
}

/** Tests only: a fresh reaper, on whatever clock the test runs. */
export function _resetReaperForTests(): void {
  if (timer) clearInterval(timer)
  timer = null
  tracking = false
  agentBus.removeAllListeners()
  lastActivity.clear()
  sleptIds.clear()
  liveTasks.clear()
  toolCommands.clear()
  probes = {
    setting: () => null,
    approval: () => false,
    slot: () => false,
    waitsOnLoad: () => false,
    shown: () => false,
    resuming: () => false
  }
  taskAliases.clear()
}
