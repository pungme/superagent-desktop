import { describe, expect, it, vi } from 'vitest'
import { createDraftDeduper, draftKey, DRAFT_DEDUPE_MS } from './mail-dedupe'

const msg = {
  to: ['A@x.invalid'],
  cc: [],
  bcc: [],
  subject: 's',
  body: 'b',
  html: '',
  attachments: []
}

describe('draft dedupe', () => {
  it('runs once for a repeat, in flight or done', async () => {
    const once = createDraftDeduper()
    const run = vi.fn(async () => ({ saved: true }))
    const [a, b] = await Promise.all([once(draftKey(msg), run), once(draftKey(msg), run)])
    expect(run).toHaveBeenCalledTimes(1)
    expect(a).toEqual({ saved: true })
    expect(b).toEqual({ saved: true, duplicate: true })
    await once(draftKey({ ...msg, to: ['a@x.invalid'] }), run)
    expect(run).toHaveBeenCalledTimes(1)
  })
  it('treats a different body or subject as a new draft', async () => {
    const once = createDraftDeduper()
    const run = vi.fn(async () => ({ saved: true }))
    await once(draftKey(msg), run)
    await once(draftKey({ ...msg, body: 'c' }), run)
    await once(draftKey({ ...msg, subject: 't' }), run)
    expect(run).toHaveBeenCalledTimes(3)
  })
  it('runs again after the window', async () => {
    let t = 0
    const once = createDraftDeduper(() => t)
    const run = vi.fn(async () => ({ saved: true }))
    await once(draftKey(msg), run)
    t = DRAFT_DEDUPE_MS + 1
    await once(draftKey(msg), run)
    expect(run).toHaveBeenCalledTimes(2)
  })
  it('retries after a plain failure but not after a timeout', async () => {
    const once = createDraftDeduper()
    const fail = vi.fn(async () => {
      throw new Error('Mail could not complete the request.')
    })
    await expect(once('k1', fail)).rejects.toThrow()
    await expect(once('k1', fail)).rejects.toThrow()
    expect(fail).toHaveBeenCalledTimes(2)
    const slow = vi.fn(async () => {
      throw new Error('Mail did not respond within 45 s (timeout).')
    })
    await expect(once('k2', slow)).rejects.toThrow()
    await expect(once('k2', slow)).rejects.toThrow()
    expect(slow).toHaveBeenCalledTimes(1)
  })
})
