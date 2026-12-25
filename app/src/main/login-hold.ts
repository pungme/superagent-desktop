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
/** By base pane (`ws::chat`): the chat's pane and all its tabs. */
export const heldPages = new Map<string, Hold>()

/** `ws::chat::t2` → `ws::chat`. */
export function basePaneOf(paneId: string): string {
  return paneId.split('::').slice(0, 2).join('::')
}

export function isHeld(paneId: string): boolean {
  return heldPages.has(basePaneOf(paneId))
}

/** Filled in by login-hand.ts. */
export const holdHooks = {
  /** End this page's hold if the person is through with it (empties and reloads it first). */
  settle: async (base: string): Promise<void> => void base,
  /** A computer_* tool is about to run: take the offer off the screen. */
  computerUsed: (): void => {}
}

/** Before every computer_* tool: null to go ahead, else what to tell the agent. */
export async function computerHeld(): Promise<string | null> {
  holdHooks.computerUsed()
  for (const base of [...heldPages.keys()]) await holdHooks.settle(base)
  return heldPages.size ? HELD_MESSAGE : null
}
