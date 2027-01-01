import type { Session } from 'electron'

type Details = Electron.OnBeforeRequestListenerDetails
/** True: this request does not leave. */
type Rule = (d: Details) => boolean | void

/**
 * Electron keeps ONE `onBeforeRequest` listener for a browser session: a second one silently takes the first one's
 * place, and taking it away leaves none. The person's browser has two that must not switch each other off: what a
 * signed-in site closes to agents (browser-http-auth.ts) and a page that may send nothing (own-page.ts). Both go here.
 * `first`: asked before the others; what it stops never left, so the others do not hear of it.
 */
const rules = new Map<Session, Rule[]>()

/** Returns what takes it away again. */
export function onPageRequest(ses: Session, rule: Rule, first = false): () => void {
  let all = rules.get(ses)
  if (!all) {
    rules.set(ses, (all = []))
    ses.webRequest.onBeforeRequest((d, answer) => answer(rules.get(ses)?.some((r) => r(d) === true) ? { cancel: true } : {}))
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
    ses.webRequest.onBeforeRequest(null)
  }
}
