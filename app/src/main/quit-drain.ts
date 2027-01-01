import { app } from 'electron'

let drain: () => Promise<void> = () => Promise.resolve()
let pending: Promise<void> | null = null
let finished = false
const last: (() => Promise<void>)[] = []

/** Something else to wait for before the app is gone, after the terminals. Each bounds its own time. */
export function alsoBeforeQuit(task: () => Promise<void>): void {
  last.push(task)
}

/** Also awaited by the updater BEFORE it arms its forced-exit fallback. */
export function drainBeforeQuit(): Promise<void> {
  return (pending ??= drain().then(async () => {
    for (const task of last) await task().catch(() => undefined)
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
    // With nothing to drain the promise settles inside this very event, where Electron
    // ignores app.quit() (it still counts as quitting) and the app stayed running with no
    // window (2.1.38-beta.7). Ask again only once the event is over.
    void drainBeforeQuit().then(() => setImmediate(() => app.quit()))
  })
}
