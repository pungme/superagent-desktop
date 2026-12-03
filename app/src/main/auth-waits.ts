import { EventEmitter } from 'events'
import type { AgentProvider } from '../shared/agent-provider'

/**
 * Chats that stopped because their account's sign-in expired and no other
 * account could take them (2026-12-03). One entry per chat; it goes when the
 * account is signed in again (the message is sent again then), when the chat is
 * moved, or when the person writes to it. No Electron here: conductor-tools and
 * the phone read it, agent.ts writes it.
 */
export interface AuthWait {
  chatId: string
  accountId: string
  provider: AgentProvider
  /** The account's email, else its name: what the card says. */
  who: string
  /** The CLI's own line, for the log and Settings. */
  reason: string
  since: number
  /** What to send again once it is signed in. */
  carry?: { text: string; images: { mediaType: string; data: string }[]; quiet: boolean } | null
}

const waits = new Map<string, AuthWait>()
/** 'changed' (chatId, wait | null) whenever one starts or ends. */
export const authWaitBus = new EventEmitter()

export function setAuthWait(w: AuthWait): void {
  const had = waits.get(w.chatId)
  waits.set(w.chatId, w)
  if (!had || had.accountId !== w.accountId) authWaitBus.emit('changed', w.chatId, w)
}

export function authWaitOf(chatId: string): AuthWait | undefined {
  return waits.get(chatId)
}

export function clearAuthWait(chatId: string): AuthWait | undefined {
  const w = waits.get(chatId)
  if (!w) return undefined
  waits.delete(chatId)
  authWaitBus.emit('changed', chatId, null)
  return w
}

/** Every chat that waits on this account, taken off the list. */
export function takeAuthWaitsFor(accountId: string): AuthWait[] {
  const out = [...waits.values()].filter((w) => w.accountId === accountId)
  for (const w of out) clearAuthWait(w.chatId)
  return out
}

export function allAuthWaits(): AuthWait[] {
  return [...waits.values()]
}

/** Tests. */
export function _resetAuthWaits(): void {
  waits.clear()
}
