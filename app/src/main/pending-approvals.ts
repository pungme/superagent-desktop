/**
 * The permission prompts of the Conductor's agents that are really waiting for the person. An
 * agent is "Needs you" for a permission only while one of these is open (2026-11-30: "It open the
 * agent that says need you but inside it doesnt need anything from me"): it opens with the hook's
 * `approval` event and goes with its `approval-end`, and ALSO when the agent's turn ends, since a
 * prompt cannot outlive the turn that asked it (a killed process or a lost hook request used to
 * leave the card amber with nothing to answer). No Electron: unit-tested on its own.
 */
export interface PendingApproval {
  requestId: string
  chatId: string
  /** What it wants to do, as the hook described it. */
  preview: string
  /** The tool the gate held: what the card's words go by. */
  toolName?: string
  /** Why Auto-allow does not answer it (shared/auto-allow.ts heldReason), when it never does. */
  held?: string
  /** The injection check: one yes can cover the rest of the agent's turn. */
  turnTrust?: boolean
  /** The injection check held it: the card always says that this turn read web, email or app content. */
  guard?: boolean
  /** Why it asks, when it is not that the turn read web content. */
  why?: string
  /** About a key (keys.ts): answered on its own card in the agent's chat, which shows all of it. */
  openOnly?: boolean
  /** It stays up after the agent's turn ends (secure-ask.ts). */
  outlives?: boolean
  /** Not a command: a hand-off, or the person's own browser. */
  kind?: 'handoff' | 'browser'
  /** The project it belongs to, so the card says so only while that project's switch is on. */
  workspaceId?: string
  at: number
}

/**
 * A key box, and the use of a key or a login, stay open past the turn that asked (keys.ts,
 * secure-ask.ts): they end when they are answered or run out.
 */
const staysOpen = (a: PendingApproval): boolean => a.requestId.startsWith('key-') || !!a.outlives

export class PendingApprovals {
  private byId = new Map<string, PendingApproval>()

  open(
    requestId: string,
    chatId: string,
    preview: string,
    at = Date.now(),
    extra: Partial<
      Pick<PendingApproval, 'toolName' | 'held' | 'workspaceId' | 'turnTrust' | 'guard' | 'why' | 'openOnly' | 'outlives' | 'kind'>
    > = {}
  ): void {
    this.byId.set(requestId, { requestId, chatId, preview: preview.slice(0, 21_000), at, ...extra })
  }

  /** Answered, denied or expired: the chat it belonged to, if it was open. */
  end(requestId: string): string | undefined {
    const a = this.byId.get(requestId)
    this.byId.delete(requestId)
    return a?.chatId
  }

  /** The agent's turn ended: none of its prompts can still be waiting. True when one was dropped. */
  turnEnded(chatId: string): boolean {
    let dropped = false
    for (const [id, a] of this.byId)
      if (a.chatId === chatId && !staysOpen(a)) {
        this.byId.delete(id)
        dropped = true
      }
    return dropped
  }

  has(chatId: string): boolean {
    for (const a of this.byId.values()) if (a.chatId === chatId) return true
    return false
  }

  /** The newest open prompt of a chat: the one its card shows. */
  latest(chatId: string): PendingApproval | undefined {
    let found: PendingApproval | undefined
    for (const a of this.byId.values()) if (a.chatId === chatId) found = a
    return found
  }

  /** Every open prompt of a chat, oldest first. */
  allOf(chatId: string): PendingApproval[] {
    return [...this.byId.values()].filter((a) => a.chatId === chatId)
  }

  /** Chats with a prompt that stays open whether their turn runs or not. */
  staying(): string[] {
    return [...new Set([...this.byId.values()].filter(staysOpen).map((a) => a.chatId))]
  }

  get(requestId: string): PendingApproval | undefined {
    return this.byId.get(requestId)
  }
}

/** The one list of this Mac: conductor-tools.ts fills it. */
export const approvals = new PendingApprovals()
