import { describe, expect, it, vi } from 'vitest'
import { createRetitler, type RetitleRow } from './agent-retitle'
import { TITLE_AUTO_KEY, TITLE_BY_KEY } from '../shared/agent-title'

// #197 on the person's Mac (data copy 2026-12-07): Main's brief and the agent's first report.
const BRIEF =
  'Pung: "can you check WD-470?"\n\n1. Read Product ticket WD-470 on portal.wepush.com: its description, comments, attachments and linked branches.'
const REPORT =
  'WD-470 (#197) is about the advertiser\'s review list. Robert\'s screenshot shows every creator in review saying "No auto approval".'

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
function setup(title: string, opts: { suggest?: string | null; report?: string | null } = {}) {
  const row: RetitleRow = { title, closed: false, workspaceId: 'ws', cwd: '/tmp' }
  const kv = new Map<string, string>()
  const suggest = vi.fn(async () =>
    opts.suggest === undefined ? 'Waiting time in creator review' : opts.suggest
  )
  const changed = vi.fn()
  const r = createRetitler({
    row: () => ({ ...row }),
    brief: () => BRIEF,
    report: () => (opts.report === undefined ? REPORT : opts.report),
    suggest,
    setTitle: (_id, t) => {
      row.title = t
    },
    kvGet: (k) => kv.get(k),
    kvSet: (k, v) => void kv.set(k, v),
    changed
  })
  return { r, row, kv, suggest, changed }
}

describe('createRetitler', () => {
  it('names a WD-470-style placeholder after its first report, key in front', async () => {
    const { r, row, kv, changed } = setup('WD-470 Check ticket')
    r.markBy('c', 'conductor')
    expect(await r.afterTurn('c')).toBe('WD-470 Waiting time in creator review')
    expect(row.title).toBe('WD-470 Waiting time in creator review')
    expect(kv.get(TITLE_BY_KEY + 'c')).toBe('auto')
    expect(changed).toHaveBeenCalledWith('ws', 'c')
  })

  it('renames only once: later turns leave it alone', async () => {
    const { r, suggest } = setup('WD-470 Check ticket')
    await r.afterTurn('c')
    await r.afterTurn('c')
    await r.afterTurn('c')
    expect(suggest).toHaveBeenCalledTimes(1)
  })

  it("takes the agent's own title first, without a one-shot run", async () => {
    const { r, row, suggest, kv } = setup('WD-470 Check ticket')
    expect(r.fromAgent('c', 'Show waiting days in review')).toBe(
      'WD-470 Show waiting days in review'
    )
    expect(row.title).toBe('WD-470 Show waiting days in review')
    expect(kv.get(TITLE_BY_KEY + 'c')).toBe('agent')
    expect(await r.afterTurn('c')).toBeNull()
    expect(suggest).not.toHaveBeenCalled()
  })

  it('never renames a title the person set by hand', async () => {
    const { r, row, suggest } = setup('WD-470 Check ticket')
    r.markBy('c', 'person')
    expect(await r.afterTurn('c')).toBeNull()
    expect(r.fromAgent('c', 'Anything')).toBeNull()
    expect(row.title).toBe('WD-470 Check ticket')
    expect(suggest).not.toHaveBeenCalled()
  })

  it('leaves a good title alone', async () => {
    const { r, suggest } = setup('WD-375 Billing address per team')
    expect(await r.afterTurn('c')).toBeNull()
    expect(suggest).not.toHaveBeenCalled()
  })

  it('uses the ticket title the report quotes, no one-shot run', async () => {
    const { r, suggest } = setup('WD-470 Check ticket', {
      report: 'Read WD-470 "Show how long creators wait in review". Nothing built yet.'
    })
    expect(await r.afterTurn('c')).toBe('WD-470 Show how long creators wait in review')
    expect(suggest).not.toHaveBeenCalled()
  })

  it('a failed one-shot keeps the title and counts a try', async () => {
    const { r, row, kv } = setup('WD-470 Check ticket', { suggest: null })
    expect(await r.afterTurn('c')).toBeNull()
    expect(row.title).toBe('WD-470 Check ticket')
    expect(JSON.parse(kv.get(TITLE_AUTO_KEY + 'c')!)).toMatchObject({ topic: 'WD-470', tries: 1 })
  })

  it('a rename while the one-shot ran wins', async () => {
    const { r, row, suggest } = setup('WD-470 Check ticket')
    suggest.mockImplementationOnce(async () => {
      row.title = 'WD-470 The person named it'
      return 'Waiting time in creator review'
    })
    expect(await r.afterTurn('c')).toBeNull()
    expect(row.title).toBe('WD-470 The person named it')
  })

  it('names it again when a new brief moves the work to another ticket', async () => {
    const { r, row } = setup('WD-470 Check ticket')
    await r.afterTurn('c')
    r.onMessage('c', 'WD-480: same screen, other list')
    expect(await r.afterTurn('c', { report: 'Done with the other list.' })).toBe(
      'WD-480 Waiting time in creator review'
    )
    expect(row.title).toBe('WD-480 Waiting time in creator review')
  })

  it('waits for a report before naming', async () => {
    const { r, suggest } = setup('WD-470 Check ticket', { report: null })
    expect(await r.afterTurn('c')).toBeNull()
    expect(suggest).not.toHaveBeenCalled()
  })
})
