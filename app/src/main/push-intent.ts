import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { getDb } from './store'
import { conductorOfWorker } from './conductor-store'
import {
  NOTIFY_TOOL,
  NOTIFY_TOOL_DESCRIPTION,
  notifyText,
  isRepeatNotice
} from '../shared/push-digest'

/**
 * The agent's own say on what reaches the phone (shared/push-digest.ts): `notify_person`, for a
 * significant outcome the person would want to hear now. The call is kept for the chat's turn and
 * read when the turn ends (companion/index.ts `noteTurnEnd`); a turn without it, and without a
 * question for the person, pushes nothing.
 */

const pending = new Map<string, { text: string; at: number }>()
/** What each chat last sent, so the same news twice is refused. */
const lastSent = new Map<string, { text: string; at: number }>()

/** The turn's notice, taken once (the turn ended). */
export function takeNotice(chatId: string): string | null {
  const n = pending.get(chatId)
  pending.delete(chatId)
  return n?.text ?? null
}

/** The person wrote in this chat: a notice from the turn before is no longer news. */
export function dropNotice(chatId: string): void {
  pending.delete(chatId)
}

/** For tests: a notice as the tool records it. Returns why it was refused, or null. */
export function recordNotice(chatId: string, raw: string, now = Date.now()): string | null {
  const text = notifyText(raw)
  if (!text) return 'Not sent: say what happened in one short sentence.'
  if (isRepeatNotice(lastSent.get(chatId), text, now))
    return 'Not sent: you already told the person this. Send only news.'
  pending.set(chatId, { text, at: now })
  lastSent.set(chatId, { text, at: now })
  return null
}

/**
 * Every chat but a Conductor's worker (its Conductor decides what reaches the person) and a
 * routine (nobody is waiting on it) gets the tool.
 */
export function registerNotifyTool(server: McpServer, ctx: { chatId: string | null }): void {
  const chatId = ctx.chatId
  if (!chatId) return
  try {
    if (conductorOfWorker(getDb(), chatId)) return
  } catch {
    return
  }
  server.registerTool(
    NOTIFY_TOOL,
    {
      description: NOTIFY_TOOL_DESCRIPTION,
      inputSchema: {
        text: z
          .string()
          .min(1)
          .max(200)
          .describe(
            'One sentence, what happened, as the person reads it on the lock screen: "2.1.36 beta is out", "The SEO change failed its review: it clashes with the security fix"'
          )
      }
    },
    async (input) => {
      const why = recordNotice(chatId, String(input.text ?? ''))
      return {
        ...(why ? { isError: true } : {}),
        content: [
          {
            type: 'text' as const,
            text:
              why ??
              "Noted: it goes to the person's phone when your turn ends (grouped with the project's other news). Do not also repeat it as a question."
          }
        ]
      }
    }
  )
}
