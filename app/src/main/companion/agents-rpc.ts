import type { AgentsMethod } from '../../shared/companion-protocol'
import type { RpcResult } from './rpc'

/**
 * Phone work package A. Agents: run a whole Conductor from the phone (rows 3, 4, 5, 11, 12, 17, 18).
 * rpc.ts asks here first, so a new method needs no change there: add its name to `AgentsMethod` in
 * shared/companion-protocol.ts and a case below.
 *
 * `AGENTS_LEVEL` is `WireMachine.packages.agents`: 0 = not told to the phone, which then shows nothing of it.
 * Raise it in the commit that makes the methods work, and once more for each later addition.
 */
export const AGENTS_LEVEL: number = 0

/** The answer to one of this package's methods, or null when the method is not one it answers. */
export async function agentsRpc(method: string, params: unknown): Promise<RpcResult | null> {
  void params // read by the first method added here
  switch (method as AgentsMethod) {
    default:
      return null
  }
}
