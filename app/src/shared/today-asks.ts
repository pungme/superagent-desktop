import { isKeyTool } from './decisions'
import type { TodayAgent } from './today-agents'

/**
 * Where Today answers a request, pure (2026-12-30, "its always feel double that we ask 2 places"): a
 * Conductor's and its agents' only in that Conductor's one card, a key and a saved login only on their own
 * card in the chat, anything else on Today itself. Not yet known whose it is: no answer here.
 */
export interface TodayAsk {
  requestId: string
  workspaceId: string
  sessionId: string
  toolName: string
  preview: string
  kind?: string
}

/** Whose chat it is, as main says (`today:chat-refs`). */
export interface AskChat {
  id: string
  title: string
  /** The Main chat of the Conductor this chat is, or works for. */
  conductor?: string
  /** Open brings its project back from the Archive. */
  projectArchived?: boolean
}

/** One row that leads to the card: a chat of a Conductor, with how much of it waits. */
export interface AskPointerRow {
  chatId: string
  workspaceId: string
  /** The Conductor itself, not one of its agents. */
  main: boolean
  title: string
  ask: TodayAsk
  count: number
}

export type AnswerPlace = 'here' | 'own-card'

/** About a key or a saved login: only its own card takes the answer (KeyCard.tsx, GuardAsks.tsx). */
export function answerPlace(a: Pick<TodayAsk, 'kind' | 'toolName'>, chat: AskChat | null | undefined): AnswerPlace {
  if (chat === undefined || chat?.conductor) return 'own-card'
  return a.kind === 'key' || a.kind === 'login' || isKeyTool(a.toolName) ? 'own-card' : 'here'
}

/**
 * `chats`: by the request's session; null when main knows no such chat, undefined until it has answered.
 * `listed`: the agents that have a row of their own under Needs you already.
 */
export function splitAsks<A extends TodayAsk>(
  asks: readonly A[],
  chats: Readonly<Record<string, AskChat | null | undefined>>,
  listed: ReadonlySet<string>
): { rows: A[]; pointers: AskPointerRow[]; countOf: Map<string, number> } {
  const rows: A[] = []
  const pointers = new Map<string, AskPointerRow>()
  const countOf = new Map<string, number>()
  for (const a of asks) {
    const chat = chats[a.sessionId]
    const id = chat?.id ?? a.sessionId
    if (chat?.conductor || listed.has(id)) {
      countOf.set(id, (countOf.get(id) ?? 0) + 1)
      if (listed.has(id) || !chat) continue
      const had = pointers.get(id)
      if (had) had.count++
      else
        pointers.set(id, {
          chatId: id,
          workspaceId: a.workspaceId,
          main: chat.conductor === id,
          title: chat.title,
          ask: a,
          count: 1
        })
    } else rows.push(a)
  }
  return { rows, pointers: [...pointers.values()], countOf }
}

/**
 * The agents under Needs you, without what is over: their list is read a moment after a request ends, and its
 * row must not name it till then. It names the newest one that still waits, else its question, else it goes.
 */
export function liveAgents<A extends TodayAsk>(
  agents: readonly TodayAgent[],
  asks: readonly A[],
  chats: Readonly<Record<string, AskChat | null | undefined>>,
  over: (requestId: string) => boolean,
  lineOf: (a: A) => string
): TodayAgent[] {
  return agents.flatMap((a) => {
    if (!a.s.approval || !over(a.s.approval.requestId)) return [a]
    const next = asks.filter((x) => (chats[x.sessionId]?.id ?? x.sessionId) === a.s.chatId && !over(x.requestId)).at(-1)
    const approval = next && { requestId: next.requestId, preview: next.preview, toolName: next.toolName, line: lineOf(next) }
    return approval || a.s.ask ? [{ ...a, s: { ...a.s, approval } }] : []
  })
}
