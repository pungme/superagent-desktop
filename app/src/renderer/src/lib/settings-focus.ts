/**
 * A link that opens Settings at one setting ("Change" on top of Closed → the cleanup's days): the
 * link asks, the setting takes the ask once it is drawn and scrolls itself into view.
 */
let wanted: string | null = null

export function askSettingFocus(id: string): void {
  wanted = id
}

/** True once for the setting that was asked for. */
export function takeSettingFocus(id: string): boolean {
  if (wanted !== id) return false
  wanted = null
  return true
}
