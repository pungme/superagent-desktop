import type { RpcResult } from './rpc'

/**
 * Phone work package E. This Mac and your day: settings, statistics, calendar, routines (rows 8, 13, 19, 21, 22, 23, 26, 27).
 * rpc.ts asks here first, so a new method needs no change there: add its name to `MacSettingsMethod` in
 * shared/companion-protocol.ts and a case in mac-settings.ts.
 *
 * What stays at the Mac, and is refused or absent here on purpose: computer use, remote control, the sealed
 * settings, saved logins and keys, adding an account, macOS's own password for the lid.
 *
 * `MAC_SETTINGS_LEVEL` is `WireMachine.packages.macSettings`: 0 = not told to the phone, which then shows nothing of it.
 * 1 = every method of `MacSettingsMethod` (2026-12-27).
 * 2 = `mac.updateCheck`, and `mac.update` says where the update stands (2026-12-29).
 */
export const MAC_SETTINGS_LEVEL: number = 2

/** The answer to one of this package's methods, or null when the method is not one it answers. */
export async function macSettingsRpc(method: string, params: unknown): Promise<RpcResult | null> {
  if (!method.startsWith('mac.')) return null
  return (await import('./mac-settings')).answerMacSettings(method, params)
}
