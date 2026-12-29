import { app } from 'electron'

let drain: () => Promise<void> = () => Promise.resolve()
let pending: Promise<void> | null = null
let finished = false

/** Also awaited by the updater BEFORE it arms its forced-exit fallback. */
export function drainBeforeQuit(): Promise<void> {
  return (pending ??= drain().then(() => {
    finished = true
  }))
}

export function registerQuitDrain(task: () => Promise<void>): void {
  drain = task
  let quitting = false
  // A cancelled before-quit (unsaved window / Keep open) must not kill terminals.
  app.on('will-quit', (event) => {
    if (finished) return
    event.preventDefault()
    if (quitting) return
    quitting = true
    void drainBeforeQuit().then(() => app.quit())
  })
}
