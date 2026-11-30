import { agentBus, listSessions, stopAgent } from '../agent'
import { isGenerating, logBus } from './log'
import { isActive } from '../../shared/conductor-state'
import { type LiveTask } from '../../shared/bg-tasks'

/**
 * Sessions the phone started have no window to close them. The renderer reaps
 * its own idle chats after five minutes; this does the same for ownerless
 * ones, a little later, so a quick follow-up from the train still lands on a
 * warm session.
 */
const IDLE_MS = 10 * 60 * 1000
const lastActivity = new Map<string, number>()
/**
 * Background jobs (sub-agents included) each session has running, as its
 * last `background_tasks_changed` said. A sub-agent can work for a long time
 * without a word to the main stream; idle by events is not idle then.
 */
// Keep identities, not separate counters: a finish notification and a replacement
// list must remove the same child, even when no further parent output arrives.
const liveTasks = new Map<string, Map<string, { kind?: string; tool?: string }>>()
const taskAliases = new Map<string, Map<string, string>>()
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
      if (!event || event.type !== 'system') return
      const tasks = liveTasks.get(id) ?? new Map<string, { kind?: string; tool?: string }>()
      const aliases = taskAliases.get(id) ?? new Map<string, string>()
      const task = typeof event.task_id === 'string' ? event.task_id : undefined
      const tool = typeof event.tool_use_id === 'string' ? event.tool_use_id : undefined
      if (event.subtype === 'background_tasks_changed') {
        tasks.clear()
        for (const t of (event.tasks as LiveTask[] | undefined) ?? [])
          if (t.task_id) tasks.set(t.task_id, { kind: t.task_type })
      } else if (event.subtype === 'task_started' && (task || tool)) {
        const key = task ?? tool!
        if (tool) aliases.set(tool, key)
        tasks.set(key, { kind: String(event.task_type ?? ''), tool })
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
    if (chatId) logBus.emit('busy', { chatId })
  })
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
  agentBus.on('exit', ({ id }: { id: string }) => {
    lastActivity.delete(id)
  })
  timer = setInterval(() => {
    const now = Date.now()
    for (const s of listSessions()) {
      if (
        s.owned ||
        (liveTasks.get(s.id)?.size ?? 0) > 0 ||
        // A turn in progress is not idle however quiet it is: a long deploy or build prints
        // nothing for many minutes, and the session was stopped under it.
        (s.chatId ? isGenerating(s.chatId) : false)
      )
        continue
      const last = lastActivity.get(s.id) ?? now
      if (now - last > IDLE_MS) {
        stopAgent(s.id, 'started from the phone and idle for ten minutes')
        lastActivity.delete(s.id)
      }
    }
  }, 60_000)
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
  liveTasks.clear()
  taskAliases.clear()
}
