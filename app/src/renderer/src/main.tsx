import './assets/main.css'
import './assets/polish.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { startOverlayGuard, startAutoOverlayLock } from './overlay-guard'
import { ErrorBoundary } from './components/ErrorBoundary'
import { useStore, applyAccent, applySavedIcon, type Accent } from './state'
import { isMainOwnedKey } from '../../shared/kv-owned'

/**
 * Animations pause while nobody can see the window: minimized, hidden, or
 * covered by other windows (the page reports that as hidden). A working chat's
 * spinners otherwise drew frames all day for an empty screen.
 */
function watchSight(): void {
  let shown = true
  const apply = (): void => {
    document.documentElement.classList.toggle('app-asleep', !shown || document.hidden)
  }
  document.addEventListener('visibilitychange', apply)
  window.electron?.ipcRenderer?.on?.('app:window-visible', (_e: unknown, v: boolean) => {
    shown = v
    apply()
  })
  apply()
}
watchSight()

/**
 * Durable UI state: localStorage is the fast synchronous layer the whole app
 * reads, but it lives in a Chromium leveldb that an unclean shutdown can
 * corrupt — and Chromium then resets it wholesale (2026-08-06: onboarding
 * reappeared, pane state gone). SQLite (cove.db, WAL) is the source of truth:
 * 1. Before first render, restore any key SQLite has that localStorage lost.
 * 2. Mirror every write/remove through to SQLite from then on.
 */
async function hydrateStorage(): Promise<void> {
  try {
    // Copies of main's own settings left here by an older build are dropped:
    // written back by the seeding below, they overrode what main had saved.
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i)
      if (k && isMainOwnedKey(k)) localStorage.removeItem(k)
    }
    const durable = await window.cove.kvAll()
    for (const [k, v] of Object.entries(durable)) {
      if (localStorage.getItem(k) === null) localStorage.setItem(k, v)
    }
    // Seed keys that predate the mirror (first run after this feature ships).
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)!
      if (durable[k] !== localStorage.getItem(k)) window.cove.kvSet(k, localStorage.getItem(k)!)
    }
  } catch {
    // No mirror (e.g. tests, stale main) — plain localStorage still works.
  }
  const origSet = Storage.prototype.setItem
  const origRemove = Storage.prototype.removeItem
  Storage.prototype.setItem = function (k: string, v: string) {
    origSet.call(this, k, v)
    if (this === window.localStorage && !isMainOwnedKey(k)) window.cove.kvSet?.(k, v)
  }
  Storage.prototype.removeItem = function (k: string) {
    origRemove.call(this, k)
    if (this === window.localStorage && !isMainOwnedKey(k)) window.cove.kvDel?.(k)
  }
}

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
  if (location.hash === '#dot') {
    document.documentElement.classList.add('dot-window')
    // Always the dark palette: its panel is dark whatever the app is set to,
    // and an answer drawn with the light theme's ink on it could not be read.
    document.documentElement.setAttribute('data-theme', 'dark')
    // Its own chunk, and the app's is never fetched: the tile is on screen all
    // day, and should not carry the whole app's code to draw itself.
    const { Dot } = await import('./dot/Dot')
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <Dot />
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
