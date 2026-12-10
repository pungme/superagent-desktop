/**
 * One draft request makes one draft. The same recipients, subject, body and
 * attachments asked again within the window (a repeated tool call, a retry
 * after a slow answer) share the first call's result instead of saving
 * another copy.
 */
export const DRAFT_DEDUPE_MS = 120_000

interface Entry {
  at: number
  result: Promise<unknown>
}

export function draftKey(msg: Record<string, unknown>): string {
  const norm = (v: unknown): unknown =>
    Array.isArray(v) ? v.map((x) => String(x).trim().toLowerCase()).sort() : v
  return JSON.stringify([
    norm(msg.to),
    norm(msg.cc),
    norm(msg.bcc),
    msg.subject,
    msg.body,
    msg.html,
    msg.attachments,
    msg.from,
    msg.signature
  ])
}

export function createDraftDeduper(now: () => number = Date.now) {
  const seen = new Map<string, Entry>()
  return function once(key: string, run: () => Promise<unknown>): Promise<unknown> {
    for (const [k, e] of seen) if (now() - e.at > DRAFT_DEDUPE_MS) seen.delete(k)
    const hit = seen.get(key)
    if (hit) return hit.result.then((r) => ({ ...(r as object), duplicate: true }))
    const result = run()
    seen.set(key, { at: now(), result })
    // A plain failure made no draft, so a retry may run. A timeout may have
    // saved one: keep the entry so a retry does not make a second.
    result.catch((e: Error) => {
      if (!/timeout/i.test(e.message)) seen.delete(key)
    })
    return result
  }
}
