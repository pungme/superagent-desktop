import { isSystemNotice } from './system-notice'
import type { Keyed } from './transcript-merge'

/** What a phone did to a message of a chat this window has open (main/companion/history-rpc.ts). */
export interface ChatMark {
  /** The message's own id in the saved conversation. */
  id: string
  pinned?: boolean
  /** Edit & resend: it and what followed it are gone. */
  cut?: true
  /** With `cut`: messages that came while it was being cut. They and all after them stay. */
  newer?: string[]
}

interface Msg {
  id: string
  role: string
  text?: string
  system?: boolean
  source?: string
  via?: string
  pinned?: boolean
}
const msgOf = (it: Keyed): Msg | null => (it.kind === 'msg' ? (it.msg as Msg) : null)

/**
 * The conversation after it. A cut ends at the next message written in this chat: the edited one was the
 * last when the Mac checked, so a later one was sent meanwhile, and may not even have reached the Mac's
 * log yet. Dropping it lost what the person had just sent from this window (2026-12-28).
 */
export function withMark<T extends Keyed>(items: readonly T[], m: ChatMark): T[] {
  const at = items.findIndex((it) => msgOf(it)?.id === m.id)
  if (at < 0) return items as T[]
  if (!m.cut)
    return items.map((it, i) =>
      i === at ? { ...it, msg: { ...msgOf(it), pinned: m.pinned } } : it
    )
  const newer = new Set(m.newer)
  const next = items.findIndex((it, i) => {
    const msg = i > at ? msgOf(it) : null
    return (
      !!msg && (newer.has(msg.id) || (msg.role === 'user' && !msg.system && !isSystemNotice(msg)))
    )
  })
  return next < 0 ? items.slice(0, at) : [...items.slice(0, at), ...items.slice(next)]
}
