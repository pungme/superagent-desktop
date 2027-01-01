import type { Session } from 'electron'

type Details = Electron.OnBeforeRequestListenerDetails
/** True: this request does not leave. One that throws: neither does it. */
type Rule = (d: Details) => boolean | void | Promise<boolean | void>

/**
 * Electron keeps ONE `onBeforeRequest` listener for a browser session: a second one silently takes the first one's
 * place, and taking it away leaves none. The person's browser has two that must not switch each other off: what a
 * signed-in site closes to agents (browser-http-auth.ts) and a page that may send nothing (own-page.ts). Both go here.
 * `first`: asked before the others; what it stops never left, so the others do not hear of it.
 */
const rules = new Map<Session, Rule[]>()

/** What went wrong, never for which address: an error can carry it in its words. */
const failed = (what: string, e: unknown): void => console.error(`[page-requests] ${what}`, e instanceof Error ? e.name : typeof e)

/** Whether this request stays here. A guard that cannot say so stops it. */
function stopped(ses: Session, d: Details): boolean | Promise<boolean> {
  // A copy: a rule may take itself away meanwhile. Preserve order even when one must wait.
  const all = [...(rules.get(ses) ?? [])]
  const failure = (e: unknown): true => {
    failed('a rule failed, so the request was stopped', e)
    return true
  }
  const next = (at: number): boolean | Promise<boolean> => {
    try {
      for (let i = at; i < all.length; i++) {
        const result = all[i](d)
        if (result instanceof Promise) return result.then((stop) => stop === true || next(i + 1), failure)
        if (result === true) return true
      }
      return false
    } catch (e) {
      return failure(e)
    }
  }
  return next(0)
}

/** Returns what takes it away again, which never throws. Throws itself when the browser takes no listener: then nothing is kept. */
export function onPageRequest(ses: Session, rule: Rule, first = false): () => void {
  let all = rules.get(ses)
  if (!all) {
    ses.webRequest.onBeforeRequest((d, answer) => {
      const stop = stopped(ses, d)
      if (stop instanceof Promise) void stop.then((cancel) => answer(cancel ? { cancel: true } : {}))
      else answer(stop ? { cancel: true } : {})
    })
    rules.set(ses, (all = []))
  }
  // Each its own, also when the same function is given twice.
  const mine: Rule = (d) => rule(d)
  if (first) all.unshift(mine)
  else all.push(mine)
  return () => {
    const now = rules.get(ses)
    const at = now?.indexOf(mine) ?? -1
    if (!now || at < 0) return
    now.splice(at, 1)
    if (now.length) return
    rules.delete(ses)
    try {
      ses.webRequest.onBeforeRequest(null)
    } catch (e) {
      // The browser session is gone, or keeps a listener that lets everything through. The next one takes its place.
      failed('the listener could not be taken away', e)
    }
  }
}
