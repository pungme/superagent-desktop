import { ReviewChip } from './ReviewChip'
import { useEffect, useState } from 'react'
import { AgentIcon } from './AgentIcon'
import { AgentRef } from './AgentRef'
import { openAgentImage } from './AgentThumbs'
import { loadThumb } from '../lib/thumb-load'
import {
  agentTopic,
  titleWithoutKey,
  type ConductorSession
} from '../../../shared/conductor'

/** What a Conductor routing call pointed at, read from its input and its result. */
export interface ReceiptRef {
  chatId?: string
  ticket?: number
  /** The title given in the call (a new agent's, or a rename's new one). */
  title?: string
  /** What an agent was called before a rename (from the result). */
  from?: string
  how?: string
}

/** The agent a receipt names, looked up by id so a later rename or close shows. */
export function findAgent(
  sessions: ConductorSession[],
  ref: ReceiptRef
): ConductorSession | undefined {
  return (
    (ref.chatId ? sessions.find((x) => x.chatId === ref.chatId) : undefined) ??
    (ref.ticket != null ? sessions.find((x) => x.ticket === ref.ticket) : undefined)
  )
}

export function useAgents(workspaceId: string): ConductorSession[] | null {
  const [sessions, setSessions] = useState<ConductorSession[] | null>(null)
  useEffect(() => {
    let live = true
    const load = (): void => {
      void window.cove.conductorGet(workspaceId).then((c) => {
        if (live && c) setSessions(c.sessions)
      })
    }
    load()
    const off = window.cove.onConductorChanged((p) => p.workspaceId === workspaceId && load())
    return () => {
      live = false
      off?.()
    }
  }, [workspaceId])
  return sessions
}

/** The agent's name in a receipt: its icon, its title and its number chip; opens it on click. */
export function AgentName({
  agent,
  fallback
}: {
  agent?: ConductorSession
  fallback?: string
}): React.JSX.Element {
  if (!agent)
    return (
      <span className="easy-receipt-agent plain" data-testid="receipt-agent">
        <span className="easy-receipt-title">{fallback || 'an agent'}</span>
      </span>
    )
  const closed = agent.status === 'closed'
  return (
    <button
      type="button"
      className="easy-receipt-agent"
      data-testid="receipt-agent"
      data-chat={agent.chatId}
      title={agent.title}
      onClick={() =>
        window.dispatchEvent(
          new CustomEvent('cove:conductor-inspect', { detail: { chatId: agent.chatId } })
        )
      }
    >
      <AgentIcon topic={agentTopic(agent)} size={16} />
      <AgentRef s={agent} className="easy-receipt-ref" />
      <span className="easy-receipt-title">{titleWithoutKey(agent.title) || 'Untitled'}</span>
      {closed && <span className="easy-receipt-closed">closed</span>}
      <ReviewChip review={agent.review} />
    </button>
  )
}

/** The message under the header: one quiet line, the whole text on a click. */
export function ReceiptPreview({ text }: { text: string }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <button
      type="button"
      className={`easy-receipt-preview${open ? ' open' : ''}`}
      data-testid="receipt-preview"
      onClick={() => setOpen((v) => !v)}
      title={open ? 'Show less' : 'Show all'}
    >
      {text}
    </button>
  )
}

/**
 * The pictures Main passed along with a send or a brief, under its receipt: small thumbnails, a
 * click opens the picture large. A file that is gone drops out.
 */
export function ReceiptPictures({
  paths,
  onOpen
}: {
  paths: string[]
  onOpen?: (src: string, origin?: string) => void
}): React.JSX.Element | null {
  const [urls, setUrls] = useState<Record<string, string | null>>({})
  useEffect(() => {
    let live = true
    for (const p of paths)
      void loadThumb(p, 240).then((u) => {
        if (live) setUrls((m) => ({ ...m, [p]: u }))
      })
    return () => {
      live = false
    }
  }, [paths])
  const shown = paths.filter((p) => urls[p] !== null)
  if (!shown.length) return null
  return (
    <span className="easy-receipt-pics" data-testid="receipt-pics">
      {shown.map((p) => (
        <button
          key={p}
          type="button"
          className={`easy-receipt-pic${urls[p] ? ' ready' : ''}`}
          data-testid="receipt-pic"
          data-src={p}
          title={p.split('/').pop() || 'Picture'}
          onClick={(e) => {
            e.stopPropagation()
            if (onOpen) void openAgentImage(p, (im) => onOpen(im.src, im.origin))
          }}
        >
          {urls[p] && <img src={urls[p]!} alt="" draggable={false} />}
        </button>
      ))}
    </span>
  )
}
