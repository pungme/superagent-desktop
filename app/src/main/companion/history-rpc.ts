import type { HistoryMethod } from '../../shared/companion-protocol'
import type { RpcResult } from './rpc'

/**
 * Phone work package B. Chat: nothing in a chat needs the Mac (rows 2, 7, 10, 25).
 * rpc.ts asks here first, so a new method needs no change there: add its name to `HistoryMethod` in
 * shared/companion-protocol.ts and a case below.
 *
 * `HISTORY_LEVEL` is `WireMachine.packages.history`: 0 = not told to the phone, which then shows nothing of it.
 * Raise it in the commit that makes the methods work, and once more for each later addition.
 */
export const HISTORY_LEVEL: number = 0

/** The answer to one of this package's methods, or null when the method is not one it answers. */
export async function historyRpc(method: string, params: unknown): Promise<RpcResult | null> {
  void params // read by the first method added here
  switch (method as HistoryMethod) {
    default:
      return null
  }
}
