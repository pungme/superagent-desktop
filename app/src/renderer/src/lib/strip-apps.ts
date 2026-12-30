import { setOwnTime } from './user-apps'
import { create } from 'zustand'
import { moveApp, readStripApps, STRIP_APPS_KEY, withApp, type StripApps } from '../../../shared/strip-apps'

// Main resolves and persists migration before this module loads. If main is unavailable,
// preserve navigation in memory only; the next successful startup can recover the saved choice.
const initial = readStripApps(localStorage.getItem(STRIP_APPS_KEY), true)
export const useStripApps = create<StripApps>(() => initial)
function save(next: StripApps): void {
  localStorage.setItem(STRIP_APPS_KEY, JSON.stringify(next))
  useStripApps.setState(next)
}
/** `shown`: the strip's icons on screen; `to`: the place among them. */
export function moveStripApp(
  appIds: readonly string[],
  shown: readonly string[],
  id: string,
  to: number
): void {
  const before = useStripApps.getState()
  const next = moveApp(before, appIds, shown, id, to)
  if (next !== before) save(next)
}
export function setAppAdded(id: string, added: boolean, builtin = false): void {
  const next = withApp(useStripApps.getState(), id, added, builtin)
  save(next)
  // Out of the way must not mean at work out of sight.
  if (!added && !builtin) void setOwnTime(id, null)
}
window.addEventListener('storage', (e) => {
  if (e.key === STRIP_APPS_KEY) useStripApps.setState(readStripApps(e.newValue, false))
})
