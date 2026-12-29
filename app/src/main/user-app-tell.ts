/**
 * Something beside an app's page changed, such as what its agent handed in. The page is told whether
 * it has the keyboard, or the chat beside it. A page that says it saw to it is not reloaded, keeps
 * what is being typed in it, and hears once more when the keyboard leaves it: what it held back for
 * that can come in then. Any other page is shown anew. No Electron here, so the tests can run it.
 */
export interface Told {
  alive: () => boolean
  /** The app has the keyboard: its window is in front, and the person is in the app, not the chat. */
  keys: () => boolean
  /** True when the page saw to it itself. */
  tell: (keys: boolean) => Promise<boolean>
  reload: () => void
}
const SOON = 100
const LOOK = 500
const ANSWER = 1000

export function teller(io: Told): { changed: () => void; stop: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined
  // A newer change, or the end, makes an older one's answer count for nothing.
  let turn = 0
  const stop = (): void => {
    turn++
    clearTimeout(timer)
  }
  const later = (ms: number, f: () => void): void => {
    clearTimeout(timer)
    timer = setTimeout(() => io.alive() && f(), ms)
  }
  const say = async (): Promise<void> => {
    const mine = ++turn
    const keys = io.keys()
    let late: ReturnType<typeof setTimeout> | undefined
    const seen = await Promise.race([
      io.tell(keys).catch(() => false),
      new Promise<false>((r) => (late = setTimeout(() => r(false), ANSWER)))
    ])
    clearTimeout(late)
    if (mine !== turn || !io.alive()) return
    if (!seen) io.reload()
    else if (keys) watch()
  }
  const watch = (): void => later(LOOK, () => (io.keys() ? watch() : void say()))
  const changed = (): void => {
    turn++
    later(SOON, () => void say())
  }
  return { changed, stop }
}
