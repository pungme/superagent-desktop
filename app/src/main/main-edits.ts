import type { EventEmitter } from 'node:events'
import { getChatIdBySession, getDb } from './store'
import { conductorOfMain } from './conductor-store'
import { REMIND_AT, editReminder, editedFile } from '../shared/who-builds'

/** Per Main chat: the project files it edited in the running turn. */
const edits = new Map<string, string[]>()

export function mainTurnOver(chatId: string): void {
  edits.delete(chatId)
}

/** A Stop ends the process and no `turn_end` comes: the count ends with it. */
export function watchMainEdits(agentBus: EventEmitter): void {
  agentBus.on('exit', ({ chatId }: { chatId?: string }) => chatId && mainTurnOver(chatId))
}

/**
 * PreToolUse, after the call was allowed: '' or, once per turn at a Conductor's third file edit, words
 * that Claude reads beside the tool's result. No permission decision is in it, so the call goes on as
 * it would have. An agent's edits, and those of a helper inside the turn, are never counted.
 */
export function mainEditNote(body: Record<string, unknown>): string {
  try {
    const file = editedFile(String(body.tool_name ?? ''), body.tool_input)
    if (!file || body.agent_id || typeof body.session_id !== 'string') return ''
    const chatId = getChatIdBySession(body.session_id)
    if (!chatId || !conductorOfMain(getDb(), chatId)) return ''
    const files = [...(edits.get(chatId) ?? []), file]
    edits.set(chatId, files)
    if (files.length !== REMIND_AT) return ''
    return JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: editReminder(files) }
    })
  } catch {
    return '' // a help, never a blocker
  }
}
