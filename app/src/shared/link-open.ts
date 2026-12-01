/**
 * Where a link the person clicks opens, and which browser agents start on.
 *
 * The person decided (2026-12-01): "default should be superagent browser", for
 * agents and for links they click. A web link in a chat, an agent's report, the
 * Conductor's chat or an ask card opens in Superagent's browser pane beside the
 * chat; ⌘-click, the link's right-click "Open in default browser", or the
 * setting "Open links in: System browser" send it to the Mac's browser instead.
 * mailto:, file: and app deep links are not ours to route: they keep the
 * window's own handling (the system opens them).
 *
 * Pure: no Electron, no DOM, so the rule is unit-tested as it is.
 */

/** Settings → General → Browser, mirrored from localStorage to kv. */
export const LINK_TARGET_KEY = 'cove.linkTarget'
export const AGENT_BROWSER_KEY = 'cove.agentBrowser'

export type LinkTarget = 'pane' | 'system'
export type AgentBrowser = 'builtin' | 'yours'

/** Unset or anything unknown is the default: the Superagent browser. */
export function linkTargetOf(v: string | null | undefined): LinkTarget {
  return v === 'system' ? 'system' : 'pane'
}

/** Unset or anything unknown is the default: the built-in browser. */
export function agentBrowserOf(v: string | null | undefined): AgentBrowser {
  return v === 'yours' ? 'yours' : 'builtin'
}

/** A web address the pane can show (http/https, localhost and LAN previews included). */
export function isWebLink(href: string | null | undefined): boolean {
  if (!href) return false
  try {
    const u = new URL(href)
    return (u.protocol === 'http:' || u.protocol === 'https:') && !!u.hostname
  } catch {
    return false
  }
}

export type LinkAction =
  /** Leave the click alone: not a web link (mailto:, file:, a deep link, an in-page #anchor). */
  | 'default'
  /** Show it in the Superagent browser pane beside the chat. */
  | 'pane'
  /** Hand it to the Mac's default browser. */
  | 'system'

/**
 * What a click on a link does.
 * - `meta`: ⌘ held, the way out to the system browser.
 * - `hasPane`: the click came from somewhere with a project pane to show it in; without one
 *   (Settings, the start screen) it goes to the system browser as before.
 */
export function linkAction(o: {
  href: string | null | undefined
  meta: boolean
  target: LinkTarget
  hasPane: boolean
}): LinkAction {
  if (!isWebLink(o.href)) return 'default'
  if (o.meta || o.target === 'system' || !o.hasPane) return 'system'
  return 'pane'
}

/**
 * Plain text cut into text and web links, for an ask card's question: the
 * person can click an address the agent wrote instead of copying it. A link
 * ends before trailing punctuation ("see https://x.com/a." links x.com/a).
 */
export function splitLinks(text: string): { text: string; href?: string }[] {
  const out: { text: string; href?: string }[] = []
  const re = /https?:\/\/[^\s<>"'`]+/g
  let last = 0
  for (const m of text.matchAll(re)) {
    let url = m[0]
    // Closing punctuation belongs to the sentence, a ")" only when it has no "(" in the link.
    while (/[.,;:!?)\]}]$/.test(url) && !(url.endsWith(')') && url.includes('(')))
      url = url.slice(0, -1)
    const at = m.index ?? 0
    if (!isWebLink(url)) continue
    if (at > last) out.push({ text: text.slice(last, at) })
    out.push({ text: url, href: url })
    last = at + url.length
  }
  if (last < text.length) out.push({ text: text.slice(last) })
  return out
}
