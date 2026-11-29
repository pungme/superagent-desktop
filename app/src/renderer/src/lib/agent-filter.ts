import { useCallback, useSyncExternalStore } from 'react'
import { isAgentFilter, type AgentFilter } from '../../../shared/conductor'

const KEY = (ws: string): string => `cove.conductor.filter:${ws}`
const EVENT = 'cove:agent-filter'

function readFilter(ws: string): AgentFilter {
  try {
    const v = localStorage.getItem(KEY(ws))
    return isAgentFilter(v) ? v : 'active'
  } catch {
    return 'active'
  }
}

function subscribe(on: () => void): () => void {
  window.addEventListener(EVENT, on)
  window.addEventListener('storage', on)
  return () => {
    window.removeEventListener(EVENT, on)
    window.removeEventListener('storage', on)
  }
}

/**
 * The agents list's filter, remembered per project on this Mac: All (`active`) until one is
 * picked. The full list and the compact column read the same pick, so switching layouts keeps it.
 */
export function useAgentFilter(workspaceId: string): [AgentFilter, (f: AgentFilter) => void] {
  const filter = useSyncExternalStore(subscribe, () => readFilter(workspaceId))
  const pick = useCallback(
    (f: AgentFilter) => {
      try {
        localStorage.setItem(KEY(workspaceId), f)
      } catch {
        /* storage unavailable: nothing to remember it in */
      }
      window.dispatchEvent(new Event(EVENT))
    },
    [workspaceId]
  )
  return [filter, pick]
}
