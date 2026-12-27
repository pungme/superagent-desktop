import type { CleanupMode } from '../shared/cleanup-agent'
import { kvGet } from './store'

export const CLEANUP_MODE_KEY = 'cleanup.mode'

/** Settings → Advanced → Clean-up agent; null until the person has chosen. */
export function cleanupMode(): CleanupMode {
  const m = kvGet(CLEANUP_MODE_KEY)
  return m === 'auto' || m === 'ask' || m === 'off' ? m : null
}

/** The clean-up that came with the agent (clearing inside simulators) starts only after a yes to it. */
export const cleanupWanted = (): boolean => cleanupMode() === 'auto' || cleanupMode() === 'ask'
