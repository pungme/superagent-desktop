import { create } from 'zustand'
import { readStripApps, STRIP_APPS_KEY, withApp, type StripApps } from '../../../shared/strip-apps'

// Runs before onboarding. Persist once so completing onboarding cannot turn a fresh install
// into an upgrade. Existing user-made apps remain added unless explicitly removed.
const initial = readStripApps(
  localStorage.getItem(STRIP_APPS_KEY),
  localStorage.getItem('cove.onboarded') === '1',
  localStorage.getItem('apps.buildsHidden') === '1'
)
localStorage.setItem(STRIP_APPS_KEY, JSON.stringify(initial))
export const useStripApps = create<StripApps>(() => initial)
export function setAppAdded(id: string, added: boolean, builtin = false): void {
  const next = withApp(useStripApps.getState(), id, added, builtin)
  localStorage.setItem(STRIP_APPS_KEY, JSON.stringify(next))
  useStripApps.setState(next)
}
window.addEventListener('storage', (e) => {
  if (e.key === STRIP_APPS_KEY) useStripApps.setState(readStripApps(e.newValue, false))
})
