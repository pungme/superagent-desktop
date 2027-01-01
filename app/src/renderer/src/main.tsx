import './assets/motion.css'
import { STRIP_APPS_KEY } from '../../shared/strip-apps'
import './assets/main.css'
import './assets/polish.css'
import './assets/settings-agents.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { markPlatform, translateKeyHints } from './lib/platform'
import { startOverlayGuard, startAutoOverlayLock } from './overlay-guard'
import { ErrorBoundary } from './components/ErrorBoundary'
import { useStore, adoptSplits, applyAccent, applySavedIcon, type Accent } from './state'
import { isMainOwnedKey, isSharedKey } from '../../shared/kv-owned'
import { watchIntervals, watchSight } from './lib/sight'
import { installIncognitoStorage, noteIncognito } from './lib/incognito-storage'
import { installAgentGuard } from './lib/agent-guard'
import { stripSavedAddresses } from './lib/saved-addresses'

// Animations pause while nobody can see the window or another app is in front (lib/sight.ts).
watchSight()
installAgentGuard()
if (import.meta.env.DEV) watchIntervals()

/**
 * Durable UI state: localStorage is the fast synchronous layer the whole app
 * reads, but it lives in a Chromium leveldb that an unclean shutdown can
 * corrupt — and Chromium then resets it wholesale (2026-08-06: onboarding
 * reappeared, pane state gone). SQLite (cove.db, WAL) is the source of truth:
 * 1. Before first render, restore any key SQLite has that localStorage lost.
 * 2. Mirror every write/remove through to SQLite from then on.
 */
async function hydrateStorage(): Promise<void> {
  // First of all: what names an incognito chat is never written to the file below.
  window.cove.onIncognitoChat?.(noteIncognito)
  try {
    for (const id of await window.cove.incognitoIds()) noteIncognito(id)
  } catch {
    // stale main: as before
  }
  // Heard once the two copies agree (step 2).
  let mirroring = false
  installIncognitoStorage(localStorage, {
    set: (k, v) => void (mirroring && !isMainOwnedKey(k) && window.cove.kvSet?.(k, v)),
    del: (k) => void (mirroring && !isMainOwnedKey(k) && window.cove.kvDel?.(k))
  })
  try {
    // Before the seeding below, which would copy them back into SQLite.
    stripSavedAddresses(localStorage)
    // Copies of main's own settings left here by an older build are dropped:
    // written back by the seeding below, they overrode what main had saved.
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i)
      if (k && isMainOwnedKey(k)) localStorage.removeItem(k)
    }
    const durable = await window.cove.kvAll()
    for (const [k, v] of Object.entries(durable)) {
      if (k === STRIP_APPS_KEY) continue // resolved independently by main below
      const mine = localStorage.getItem(k)
      if (mine === null || (isSharedKey(k) && mine !== v)) {
        localStorage.setItem(k, v)
        // The store read its copy when it was loaded, before this.
        if (k === 'cove.splits') adoptSplits(v, true)
      }
    }
    // Seed keys that predate the mirror (first run after this feature ships).
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)!
      if (k !== STRIP_APPS_KEY && durable[k] !== localStorage.getItem(k))
        window.cove.kvSet(k, localStorage.getItem(k)!)
    }
  } catch {
    // No mirror (e.g. tests, stale main) — plain localStorage still works.
  }
  try {
    const raw = await window.cove.stripAppsStartup(localStorage.getItem(STRIP_APPS_KEY))
    localStorage.setItem(STRIP_APPS_KEY, raw)
  } catch {
    // Unknown startup state: keep a saved choice, or show legacy tools in memory only.
    // Do not turn a failed/empty settings read into a permanently empty membership.
  }
  mirroring = true
}

markPlatform()
translateKeyHints()

void hydrateStorage().then(async () => {
  // Apply the saved theme before first paint to avoid a dark→light flash.
  const saved = localStorage.getItem('cove.theme') || 'system'
  const resolved =
    saved === 'system'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light'
      : saved
  document.documentElement.setAttribute('data-theme', resolved)
  // Alongside the theme and for the same reason: applied before the first paint,
  // so the app never flashes the default accent on the way to the chosen one.
  const storedAccent = (localStorage.getItem('cove.accent') as Accent) || 'default'
  applyAccent(storedAccent)
  // The store initialised at import time, BEFORE hydration restored anything —
  // so after a storage wipe it says 'default' while the app is visibly blue,
  // and the Settings picker rings the wrong swatch. Tell it what hydration
  // found.
  useStore.setState({ accent: storedAccent })
  // The Dock icon is the app's own, per launch — a chosen one has to be put back.
  void applySavedIcon()

  // The dot is a second window on the same page (main/dot.ts): a tile and its
  // panel, not the app. None of the app's own start-up applies to it.
  if (location.hash === '#dot' || location.hash === '#dot-bar') {
    const bar = location.hash === '#dot-bar'
    document.documentElement.classList.add('dot-window')
    // Always the dark palette: its panel is dark whatever the app is set to,
    // and an answer drawn with the light theme's ink on it could not be read.
    document.documentElement.setAttribute('data-theme', 'dark')
    // Its own chunk, and the app's is never fetched: the tile is on screen all
    // day, and should not carry the whole app's code to draw itself.
    const { Dot } = await import('./dot/Dot')
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <Dot bar={bar} />
      </StrictMode>
    )
    return
  }

  // Browser first: the chat floating over the page, in a view of its own
  // (main/float-chat.ts). Transparent, and only the chat's own parts.
  if (location.hash === '#float') {
    document.documentElement.classList.add('float-window')
    const { FloatChat } = await import('./float/FloatChat')
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <FloatChat />
      </StrictMode>
    )
    return
  }

  const { default: App } = await import('./App')
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ErrorBoundary scope="app">
        <App />
      </ErrorBoundary>
    </StrictMode>
  )

  // Dev only, and a no-op in a build: shouts if an overlay mounts over a browser
  // pane without taking the lock, which is the one mistake CSS cannot warn about.
  startOverlayGuard(() => useStore.getState().overlayCount > 0)
  // In every build: a tooltip or menu that reaches over a browser pane takes the
  // lock for as long as it is there, so it is drawn over the page, not under it.
  startAutoOverlayLock(
    () => useStore.getState().enterOverlay(),
    () => useStore.getState().exitOverlay()
  )
})
