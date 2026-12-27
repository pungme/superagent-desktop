/**
 * Which background commands just ended, by the id of the call that started them. Pure.
 *
 * The heavy-job gate knows a build by its tool call, the CLI says a task ended by its task id (and
 * sometimes only by leaving it out of the live list), so the two are matched here (shapes: bg-tasks.ts).
 */
import type { LiveTask } from './bg-tasks'

const OVER = new Set(['completed', 'failed', 'killed', 'stopped'])

export interface TaskEvent {
  type?: unknown
  subtype?: unknown
  task_id?: unknown
  tool_use_id?: unknown
  patch?: { status?: unknown }
  tasks?: unknown
}

/** One per agent process: task ids are the process's own. */
export class BackgroundEnds {
  private toolOf = new Map<string, string>()
  /** Seen in a live list, so missing from a later one means it ended (not: not listed yet). */
  private listed = new Set<string>()

  /** The tool calls whose background work this event ends. */
  event(e: TaskEvent | null | undefined): string[] {
    if (e?.type !== 'system') return []
    const task = typeof e.task_id === 'string' ? e.task_id : ''
    const tool = typeof e.tool_use_id === 'string' ? e.tool_use_id : ''
    switch (e.subtype) {
      case 'task_started':
        if (task && tool) this.toolOf.set(task, tool)
        return []
      case 'task_notification':
        return this.end(task, tool)
      case 'task_updated':
        return OVER.has(String(e.patch?.status ?? '')) ? this.end(task, tool) : []
      case 'background_tasks_changed': {
        if (!Array.isArray(e.tasks)) return []
        const live = new Set((e.tasks as LiveTask[]).map((t) => t?.task_id))
        const gone = [...this.listed].filter((t) => !live.has(t)).flatMap((t) => this.end(t, ''))
        for (const t of live) if (t && this.toolOf.has(t)) this.listed.add(t)
        return gone
      }
      default:
        return []
    }
  }

  private end(task: string, tool: string): string[] {
    const call = tool || this.toolOf.get(task)
    this.toolOf.delete(task)
    this.listed.delete(task)
    return call ? [call] : []
  }
}
