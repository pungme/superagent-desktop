/**
 * A page the person just filled with a saved login (login-hand.ts). The password
 * sits in that page until it is sent, so from the fill until the page is gone (or
 * emptied and loaded fresh) no agent tool runs on that chat's browser, and no
 * computer_* tool runs at all. Its own module with no imports, like sign-in-seal.ts.
 */
export const HELD_MESSAGE =
  'The person is signing in here with a saved login right now. Wait until they are through, then try again.'

export interface Hold {
  since: number
}
/** One per filled page, by base pane (`ws::chat`): the chat's pane and all its tabs. Never empty sets. */
export const heldPages = new Map<string, Set<Hold>>()

export function holdPage(base: string, h: Hold): void {
  const all = heldPages.get(base)
  if (all) all.add(h)
  else heldPages.set(base, new Set([h]))
}

/** This page is through; the chat stays closed while another of its pages is held. */
export function letGo(base: string, h: Hold): void {
  const all = heldPages.get(base)
  all?.delete(h)
  if (all && !all.size) heldPages.delete(base)
}

/** `ws::chat::t2` → `ws::chat`. */
export function basePaneOf(paneId: string): string {
  return paneId.split('::').slice(0, 2).join('::')
}

export function isHeld(paneId: string): boolean {
  return heldPages.has(basePaneOf(paneId))
}

/** Filled in by login-hand.ts. */
export const holdHooks = {
  /** End this chat's holds the person is through with (empties and reloads those pages first). */
  settle: async (base: string): Promise<void> => void base,
  /** A computer_* tool is about to run, or just ended: the offer keeps off the screen. */
  computerUsed: (): void => {}
}

let acting = 0
/** A computer_* tool is running now, however long it takes (or waits for the person's yes). */
export function computerActing(): boolean {
  return acting > 0
}

/** Around every computer_* tool: runs it, or says why not when a page is held. */
export async function asComputerTool<T>(
  run: () => Promise<T>,
  refused: (why: string) => T
): Promise<T> {
  acting++
  try {
    holdHooks.computerUsed()
    await Promise.all([...heldPages.keys()].map((base) => holdHooks.settle(base)))
    return heldPages.size ? refused(HELD_MESSAGE) : await run()
  } finally {
    acting--
    holdHooks.computerUsed()
  }
}
