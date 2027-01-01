import { WATCH_CARD_LINE, isWatchTurn, watchWhy } from './watch-turn'
import type { WatchAct } from './watch-acts'

/**
 * For Superagent's own tools, whoever calls them (Claude, Codex, Antigravity): may this go on? Yes at
 * once in any turn but one an Apple Watch message started (`chats`: the caller's, and whose work it is
 * about); there the person says so on the guard card, each time.
 */
export async function watchYes(
  chats: (string | null | undefined)[],
  workspaceId: string,
  tool: string,
  what: string,
  act: WatchAct
): Promise<boolean> {
  if (!chats.some((c) => isWatchTurn(c))) return true
  // Imported late: hooks.ts and conductor-tools.ts may not import each other at start-up.
  const { requestApproval } = await import('./hooks')
  return requestApproval(workspaceId, chats[0] ?? '', `mcp__cove-browser__${tool}`, WATCH_CARD_LINE + what, 'guardrail', undefined, false, {
    why: watchWhy(act)
  })
}
