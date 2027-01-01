import {
  browserFor,
  allowBrowserReopen,
  browserSelectionVersion,
  browserName,
  retryBrowserForAgent,
  switchBrowser,
  yourBrowser,
  INCOGNITO_BROWSER
} from './external-browser'
import {
  decideBrowserUse,
  browserNeedsClarification,
  consumeBrowserClarification,
  browserPreferenceVersion,
  clearBrowserPreference,
  browserPreference,
  paneText,
  refusedText,
  switchedText,
  switchLine
} from './browser-ask'
import { namesIncognito } from './incognito-ids'
import { broadcastToWindows } from './util'

const pendingClarifications = new Set<string>()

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
  if (pendingClarifications.has(scope))
    return 'Not switched: waiting for your answer to the browser request already shown in this chat.'
  if (namesIncognito(scope)) return INCOGNITO_BROWSER
  const id = current !== 'builtin' ? current : yourBrowser()
  if (!id) return "Brave, Chrome and Edge aren't installed. The built-in browser is available."
  const name = browserName(id)
  const clarify = async (): Promise<string | null> => {
    if (!chatId) return 'Not switched: choose the browser in the Browser setting for this chat.'
    const selection = browserSelectionVersion(scope)
    const preference = browserPreferenceVersion(chatId)
    pendingClarifications.add(scope)
    // Consume this request before awaiting: an unrelated message must not revive
    // a declined/expired card, and simultaneous callers must not show duplicates.
    consumeBrowserClarification(chatId, current)
    try {
      const { requestApprovalOutcome } = await import('./hooks')
      const answer = await requestApprovalOutcome(
        scope.split('::')[0],
        chatId,
        `Use ${name}`,
        `Use ${name} in this chat? Your previous browser choice stays in place unless you approve this request.`,
        'permission',
        undefined,
        false,
        undefined,
        undefined,
        undefined,
        'This answer applies only to this browser choice.'
      )
      if (
        browserSelectionVersion(scope) !== selection ||
        browserPreferenceVersion(chatId) !== preference
      )
        return 'Not switched: your browser instruction changed while the question was open. Kept the newer choice.'
      if (answer !== 'yes')
        return 'Not switched: kept your previous browser instruction. You can answer a new browser request or choose it in the Browser setting.'
      clearBrowserPreference(chatId)
      allowBrowserReopen(id)
      return null
    } finally {
      pendingClarifications.delete(scope)
    }
  }
  if (browserNeedsClarification(chatId)) {
    const stopped = await clarify()
    if (stopped) return stopped
  }
  const decision = decideBrowserUse({ current, lastUserText: browserPreference(chatId) })
  if (decision === 'pane') return paneText()
  if (decision === 'refused') return refusedText(name)
  if (decision === 'ask') {
    const stopped = await clarify()
    if (stopped) return stopped
  }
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
  if (browserNeedsClarification(chatId)) {
    const stopped = await clarify()
    if (stopped) return stopped
  }
  const latest = decideBrowserUse({
    current: browserFor(scope),
    lastUserText: browserPreference(chatId)
  })
  if (latest === 'pane') return paneText()
  if (latest === 'refused') return refusedText(name)
  if (latest === 'ask') {
    const stopped = await clarify()
    if (stopped) return stopped
  }
  if (current !== id) {
    const result = await switchBrowser(scope, id)
    if (!result.ok) return result.error
  }
  if (current !== id) say(switchLine(name, site))
  else if (retried) say(`${name} is connected again`)
  return switchedText(name)
}
