import { setOwnTime } from './user-apps'
import { create } from 'zustand'
import { readStripApps, STRIP_APPS_KEY, withApp, type StripApps } from '../../../shared/strip-apps'

// Main resolves and persists migration before this module loads. If main is unavailable,
// preserve navigation in memory only; the next successful startup can recover the saved choice.
const initial = readStripApps(localStorage.getItem(STRIP_APPS_KEY), true)
export const useStripApps = create<StripApps>(() => initial)
export function setAppAdded(id: string, added: boolean, builtin = false): void {
  const next = withApp(useStripApps.getState(), id, added, builtin)
  localStorage.setItem(STRIP_APPS_KEY, JSON.stringify(next))
  useStripApps.setState(next)
  // Out of the way must not mean at work out of sight.
  if (!added && !builtin) void setOwnTime(id, null)
}
window.addEventListener('storage', (e) => {
  if (e.key === STRIP_APPS_KEY) useStripApps.setState(readStripApps(e.newValue, false))
})
