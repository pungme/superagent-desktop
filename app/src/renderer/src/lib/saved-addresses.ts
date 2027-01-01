import { bareSaved } from '../../../shared/bare-address'

/** Saved tabs and pages from before names and passwords were taken out of addresses: take them out now. */
export function stripSavedAddresses(
  storage: Pick<Storage, 'length' | 'key' | 'getItem' | 'setItem'>
): void {
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)
    const value = key && storage.getItem(key)
    if (!key || !value) continue
    const bare = bareSaved(key, value)
    if (bare !== value) storage.setItem(key, bare)
  }
}
