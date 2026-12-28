import type { MacSettingsMethod } from '../../shared/companion-protocol'
import type { RpcResult } from './rpc'

/**
 * Phone work package E. This Mac and your day: settings, statistics, calendar, routines (rows 8, 13, 19, 21, 22, 23, 26, 27).
 * rpc.ts asks here first, so a new method needs no change there: add its name to `MacSettingsMethod` in
 * shared/companion-protocol.ts and a case below.
 *
 * `MAC_SETTINGS_LEVEL` is `WireMachine.packages.macSettings`: 0 = not told to the phone, which then shows nothing of it.
 * Raise it in the commit that makes the methods work, and once more for each later addition.
 */
export const MAC_SETTINGS_LEVEL: number = 0

/** The answer to one of this package's methods, or null when the method is not one it answers. */
export async function macSettingsRpc(method: string, params: unknown): Promise<RpcResult | null> {
  void params // read by the first method added here
  switch (method as MacSettingsMethod) {
    default:
      return null
  }
}
