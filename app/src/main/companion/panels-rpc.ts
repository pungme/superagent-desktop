import type { PanelsMethod } from '../../shared/companion-protocol'
import type { RpcResult } from './rpc'

/**
 * Phone work package D. Project panels: files, board, contacts, browser and simulator (rows 14, 15, 16, 20, 24).
 * rpc.ts asks here first, so a new method needs no change there: add its name to `PanelsMethod` in
 * shared/companion-protocol.ts and a case below.
 *
 * `PANELS_LEVEL` is `WireMachine.packages.panels`: 0 = not told to the phone, which then shows nothing of it.
 * Raise it in the commit that makes the methods work, and once more for each later addition.
 */
export const PANELS_LEVEL: number = 0

/** The answer to one of this package's methods, or null when the method is not one it answers. */
export async function panelsRpc(method: string, params: unknown): Promise<RpcResult | null> {
  void params // read by the first method added here
  switch (method as PanelsMethod) {
    default:
      return null
  }
}
