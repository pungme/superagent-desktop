export interface HttpChallenge {
  isProxy: boolean
  host: string
  port: number
  realm: string
  scheme: string
}
export interface HttpPrompt {
  origin: string
  proxy: boolean
  insecure: boolean
  key: string
}
/** Chromium suppresses cross-origin subresource prompts. Realm is intentionally never displayed. */
export function httpPrompt(url: string, top: string, auth: HttpChallenge): HttpPrompt | null {
  try {
    const request = new URL(url),
      page = new URL(top)
    if (!['http:', 'https:'].includes(request.protocol)) return null
    if (!auth.isProxy && request.origin !== page.origin) return null
    const host =
      auth.host.includes(':') && !auth.host.startsWith('[') ? `[${auth.host}]` : auth.host
    if (
      auth.isProxy &&
      (!host ||
        /[\s/@?#\\]/.test(host) ||
        !Number.isInteger(auth.port) ||
        auth.port < 1 ||
        auth.port > 65535)
    )
      return null
    const origin = auth.isProxy ? `${host}:${auth.port}` : request.origin
    return {
      origin,
      proxy: auth.isProxy,
      insecure: auth.isProxy || request.protocol !== 'https:',
      key: JSON.stringify([auth.isProxy, origin, auth.scheme.toLowerCase(), auth.realm])
    }
  } catch {
    return null
  }
}

interface Box {
  x: number
  y: number
  width: number
  height: number
}
/** The least height that shows it all: side by side the fields take less than one above the other. */
export const promptMinHeight = (width: number): number => (width < 396 ? 450 : 320)
/**
 * Where the prompt goes: over its page, and never wider than it (another pane may be beside it). A page shown
 * as a small preview is too low for the form, so there it grows up and down into the space around, in the window.
 * Never above `top`: a pop-up's bar says whose page it is.
 */
export function promptBox(page: Box, windowHeight: number, top = 0): Box {
  const height = Math.min(Math.max(page.height, promptMinHeight(page.width)), windowHeight - top)
  const y = Math.round(page.y + (page.height - height) / 2)
  return { ...page, height, y: Math.max(top, Math.min(y, windowHeight - height)) }
}

/** How much a page may ask of the person. Per pane, the windows its page opened included. */
export const PROMPT_LIMITS = {
  /** Different questions waiting at once. */
  waiting: 4,
  /** Requests waiting on one question. */
  callbacks: 32,
  /** Wrong passwords for one challenge before the site's own answer shows. */
  attempts: 3,
  /** Questions one site may put within `windowMs`, and all sites of the pane together. */
  perSite: 6,
  perPane: 10,
  windowMs: 5 * 60_000,
  /** After Cancel the site may not ask again for this long. */
  pauseMs: 60_000
}

/**
 * The count of questions a pane's pages have put. A navigation does not start it over, because a page
 * navigates itself; only the person going somewhere from the address bar, or Reload, does.
 */
export class PromptBudget {
  private asked: { site: string; at: number }[] = []
  private paused = new Map<string, number>()

  /** May this site put one more question now? Counts it when it may. */
  ask(site: string, now: number): boolean {
    this.asked = this.asked.filter((a) => now - a.at < PROMPT_LIMITS.windowMs)
    for (const [s, until] of this.paused) if (until <= now) this.paused.delete(s)
    if (this.paused.has(site)) return false
    if (this.asked.length >= PROMPT_LIMITS.perPane) return false
    if (this.asked.filter((a) => a.site === site).length >= PROMPT_LIMITS.perSite) return false
    this.asked.push({ site, at: now })
    return true
  }
  cancelled(site: string, now: number): void {
    this.paused.set(site, now + PROMPT_LIMITS.pauseMs)
  }
  /** The person asked for a page themselves. */
  personRetry(): void {
    this.asked = []
    this.paused.clear()
  }
}
