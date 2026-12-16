/**
 * "This conversation (or project) no longer exists": a tiny hub so store.ts can say it without
 * importing the terminal (which pulls in node-pty and the window code). terminal.ts listens.
 */
const listeners: Array<(desk: string) => void> = []
export function onDeskGone(fn: (desk: string) => void): void {
  listeners.push(fn)
}
export function deskGone(desk: string): void {
  for (const fn of listeners) {
    try {
      fn(desk)
    } catch {
      // a listener must not block a delete
    }
  }
}
