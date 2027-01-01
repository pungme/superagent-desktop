import {
  browserFor,
  browserSelectionVersion,
  browserName,
  retryBrowserForAgent,
  switchBrowser,
  yourBrowser,
  INCOGNITO_BROWSER
} from './external-browser'
import {
  decideBrowserUse,
  browserPreference,
  paneText,
  refusedText,
  switchedText,
  switchLine
} from './browser-ask'
import { namesIncognito } from './incognito-ids'
import { broadcastToWindows } from './util'

/** Shared by browser_use and the Conductor; authorization is the target chat's, not Main's. */
export async function useBrowserForChat(
  scope: string,
  chatId: string | null,
  which: 'yours' | 'built-in',
  site?: string
): Promise<string> {
  const current = browserFor(scope)
  const say = (line: string): void => {
    if (!chatId) return
    broadcastToWindows('chat:notice', { chatId, text: line })
    void import('./companion/log')
      .then(({ record }) => record(chatId, { kind: 'notice', text: line }))
      .catch(() => {})
  }
  if (which === 'built-in') {
    if (current !== 'builtin') {
      await switchBrowser(scope, 'builtin')
      say(switchLine(null, site))
    }
    return "Browser tools now drive Superagent's built-in browser pane."
  }
  if (namesIncognito(scope)) return INCOGNITO_BROWSER
  const id = current !== 'builtin' ? current : yourBrowser()
  if (!id) return "Brave, Chrome and Edge aren't installed. The built-in browser is available."
  const name = browserName(id)
  const decision = decideBrowserUse({ current, lastUserText: browserPreference(chatId) })
  if (decision === 'pane') return paneText()
  if (decision === 'refused') return refusedText(name)
  const version = browserSelectionVersion(scope)
  let retried = false
  // Check close/sign-in/retry protection before changing the visible setting.
  try {
    retried = await retryBrowserForAgent(id)
  } catch (error) {
    return (error as Error).message
  }
  if (browserSelectionVersion(scope) !== version)
    return 'The browser choice changed while starting. Kept the newer choice.'
  const latest = decideBrowserUse({
    current: browserFor(scope),
    lastUserText: browserPreference(chatId)
  })
  if (latest === 'pane') return paneText()
  if (latest === 'refused') return refusedText(name)
  if (current !== id) {
    const result = await switchBrowser(scope, id)
    if (!result.ok) return result.error
  }
  if (current !== id) say(switchLine(name, site))
  else if (retried) say(`${name} is connected again`)
  return switchedText(name)
}
