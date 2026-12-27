/**
 * The calls of a run's turn that have no result yet, in the order the agent made them. Claude makes
 * several in one message and runs them one after the other, so the first is the one that runs and the
 * rest wait behind it. Taking the newest for the running one moved nothing and cut a deploy (2026-12-24).
 */
export interface OpenCall {
  id: string
  name: string
  /** The command, or the tool with the agent it names and its words. */
  what: string
  /** When it could start: the call before it had ended. */
  since: number
}

const wordsOf = (name: string, input: Record<string, unknown>): string => {
  if (typeof input.command === 'string') return input.command
  const who = input.ticket != null ? `#${input.ticket}` : (input.key ?? input.chatId ?? input.title ?? '')
  const text = input.text ?? input.task ?? input.query ?? input.file_path ?? ''
  return [name.replace(/^mcp__.*?__/, ''), String(who), text ? `"${String(text)}"` : ''].filter(Boolean).join(' ')
}

export class OpenCalls {
  private open = new Map<string, OpenCall>()

  event(e: Record<string, unknown>, now = Date.now()): void {
    if (e.type === 'result') return this.open.clear()
    if (e.parent_tool_use_id) return
    const content = (e.message as { content?: unknown } | undefined)?.content
    if (!Array.isArray(content)) return
    for (const b of content as Record<string, unknown>[]) {
      if (e.type === 'assistant' && b.type === 'tool_use' && typeof b.id === 'string') {
        if (this.open.has(b.id)) continue
        const name = String(b.name ?? '')
        const what = wordsOf(name, (b.input ?? {}) as Record<string, unknown>).slice(0, 700)
        this.open.set(b.id, { id: b.id, name, what, since: now })
      } else if (e.type === 'user' && b.type === 'tool_result' && typeof b.tool_use_id === 'string') {
        const first = this.running()?.id === b.tool_use_id
        this.open.delete(b.tool_use_id)
        const next = this.running()
        if (first && next) next.since = now
      }
    }
  }

  running(): OpenCall | undefined {
    return this.open.values().next().value
  }

  list(): OpenCall[] {
    return [...this.open.values()]
  }
}
