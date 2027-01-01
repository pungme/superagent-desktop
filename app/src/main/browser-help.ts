import { externalBrowserForPane, browserName, offerWithoutAgent } from './external-browser'
import { workspaceIdFromPane } from './util'
import { requestApprovalOutcome } from './hooks'

/** The actual browser_ask_user card, shared here so ownership is testable without an MCP server. */
export async function askBrowserHelp(
  pane: string,
  chatId: string,
  what: string,
  withoutAgent?: boolean
): Promise<'yes' | 'no' | 'expired'> {
  const external = externalBrowserForPane(pane)
  const takeBack = external && withoutAgent ? offerWithoutAgent(external, pane) : null
  try {
    const done = await requestApprovalOutcome(
      workspaceIdFromPane(pane),
      chatId,
      external ? browserName(external) : 'browser',
      what,
      'handoff'
    )
    if (done === 'yes') takeBack?.finish()
    return done
  } finally {
    takeBack?.()
  }
}
