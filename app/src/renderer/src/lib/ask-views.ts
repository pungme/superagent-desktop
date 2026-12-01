import { useEffect, useState } from 'react'
import type { ChoiceSpec } from '../../../shared/ask-block'
import { askSig, type AskView } from '../../../shared/ask-link'

/**
 * What each copy of a question on screen shows (main/asks.ts decides; shared/ask-link.ts has the
 * rules). Questions mounted at the same moment are asked for in ONE call; all of them look again
 * when an answer is recorded anywhere (`asks:changed`) or an agent's state moves
 * (`conductor:changed`: the agent got its answer some other way). Only mounted questions are
 * asked about, and a long chat mounts only the rows near the screen.
 */
export interface AskReq {
  chatId: string
  at: number | null
  spec: ChoiceSpec
  /** The agent's open question (its card). */
  open?: boolean
}

const reqKey = (r: AskReq): string =>
  `${r.chatId}|${r.at ?? ''}|${r.open ? 'open' : ''}|${askSig(r.spec)}`

const views = new Map<string, AskView>()
const mounted = new Map<string, { req: AskReq; subs: Set<() => void> }>()
let queued = new Set<string>()
let timer: ReturnType<typeof setTimeout> | null = null
let wired = false

function flush(): void {
  timer = null
  const keys = [...queued].filter((k) => mounted.has(k))
  queued = new Set()
  if (!keys.length || !window.cove?.asksViews) return
  const reqs = keys.map((k) => mounted.get(k)!.req)
  void window.cove
    .asksViews(reqs)
    .then((got) => {
      keys.forEach((k, i) => {
        const v = got[i]
        if (!v) return
        const old = views.get(k)
        views.set(k, v)
        if (JSON.stringify(old) !== JSON.stringify(v)) mounted.get(k)?.subs.forEach((f) => f())
      })
    })
    .catch(() => undefined)
}

function ask(keys: Iterable<string>, wait = 0): void {
  for (const k of keys) queued.add(k)
  if (timer) return
  timer = setTimeout(flush, wait)
}

function wire(): void {
  if (wired || !window.cove) return
  wired = true
  // Coalesced: a burst of changes is one look.
  window.cove.onAsksChanged?.(() => ask(mounted.keys(), 60))
  window.cove.onConductorChanged?.(() => ask(mounted.keys(), 250))
}

/** A view main just answered with (after a click): shown at once, no round trip. */
export function putAskView(req: AskReq, view: AskView): void {
  const k = reqKey(req)
  views.set(k, view)
  mounted.get(k)?.subs.forEach((f) => f())
}

/** What this copy of a question shows; undefined until main has answered once. */
export function useAskView(req: AskReq | null): AskView | undefined {
  const k = req ? reqKey(req) : ''
  const [, bump] = useState(0)
  useEffect(() => {
    if (!req) return
    wire()
    let m = mounted.get(k)
    if (!m) {
      m = { req, subs: new Set() }
      mounted.set(k, m)
    }
    const f = (): void => bump((n) => n + 1)
    m.subs.add(f)
    ask([k])
    return () => {
      const mm = mounted.get(k)
      if (!mm) return
      mm.subs.delete(f)
      if (!mm.subs.size) mounted.delete(k)
    }
    // The key holds everything the request is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [k])
  return req ? views.get(k) : undefined
}
