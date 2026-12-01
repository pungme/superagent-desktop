import { setPriority } from 'os'
import { LOAD_POLICY } from '../shared/load-policy'

/**
 * Give an agent's process a lower scheduling priority (LOAD_POLICY.agentNice); its children inherit it,
 * so its builds, test runs and e2e apps queue behind the window and the person's apps when the cores
 * are short, and run exactly as fast as before when they are not. Best-effort: never throws.
 */
export function lowerAgentPriority(pid: number | undefined): void {
  if (!pid || pid <= 1 || process.env.COVE_AGENT_NICE === '0') return
  try {
    setPriority(pid, LOAD_POLICY.agentNice)
  } catch {
    // gone already, or not ours to change
  }
}
