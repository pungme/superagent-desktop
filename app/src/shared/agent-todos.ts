/**
 * A worker's required to-do list: the `agent_todos` tool. One list per agent, replaced whole at each
 * call, with items pending / doing / done. It feeds the same store as TodoWrite and TaskCreate (the
 * card's "3/7" chip, the progress estimate, the phone's Tasks panel), mapped to their statuses.
 */
export const AGENT_TODOS_TOOL = 'agent_todos'

export function isTodosTool(name: string | undefined): boolean {
  return !!name && /(?:^|__)agent_todos$/.test(name)
}

export const TODO_STATES = ['pending', 'doing', 'done'] as const

const TO_STORE: Record<string, string> = { pending: 'pending', doing: 'in_progress', done: 'completed' }

/** The list an agent_todos input carries, in the store's statuses; undefined when it carries none. */
export function parseTodosCall(input: unknown): { text: string; status: string }[] | undefined {
  const list = (input as { items?: unknown } | null)?.items
  if (!Array.isArray(list)) return undefined
  const out: { text: string; status: string }[] = []
  for (const it of list.slice(0, 60)) {
    const r = (it ?? {}) as Record<string, unknown>
    const text = typeof r.text === 'string' ? r.text.replace(/\s+/g, ' ').trim().slice(0, 200) : ''
    if (!text) continue
    out.push({ text, status: TO_STORE[String(r.status)] ?? 'pending' })
  }
  return out.length ? out : undefined
}

/** The one to-do rule a worker gets: prompts.ts leaves its own (TaskCreate, Codex's plan) out when this is there. */
export const TODOS_TOOL_RULE =
  'Keep a to-do list with the agent_todos tool: at the start of your work call it with every step you plan (items: text + status pending | doing | done), and call it again with the whole list each time a step starts or finishes, so the person sees "3 of 7 done" on your card. Exactly one item is doing at a time. Add steps you find on the way; do not delete finished ones. If you have no agent_todos tool, keep the task list you do have, or end each reply with one line "Progress: <done>/<total> steps".'
