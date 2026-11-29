import { useEffect, useState } from 'react'
import type { ConductorSession } from '../../../shared/conductor'
import type { AgentDetails } from '../../../shared/agent-card'

/**
 * The details of expanded agent cards, read from main when a card opens and again when the agent
 * moves (its `updatedAt`). Never fetched for a closed list or a card nobody opened.
 */
export function useCardDetails(
  sessions: ConductorSession[],
  open: Set<string>
): Record<string, AgentDetails | null> {
  const [got, setGot] = useState<Record<string, AgentDetails | null>>({})
  const wanted = sessions
    .filter((s) => open.has(s.chatId))
    .map(
      (s) =>
        `${s.chatId}:${s.updatedAt}:${s.latestAt ?? 0}:${s.unmerged ?? 0}:${s.slot?.ahead ?? ''}`
    )
    .join('|')
  useEffect(() => {
    if (!wanted) return
    let live = true
    for (const part of wanted.split('|')) {
      const chatId = part.split(':')[0]
      void window.cove.conductorDetails(chatId).then((d) => {
        if (live) setGot((g) => ({ ...g, [chatId]: d }))
      })
    }
    return () => {
      live = false
    }
  }, [wanted])
  return got
}
