import { describe, expect, it } from 'vitest'
import { auditFinish, auditText, TINY_IMAGE_BYTES } from './finish-audit'
import { finishReportText, plainFinishLine, type FinishItem } from './conductor-finish'

const report = (extra = '') =>
  `Done. The manager monitoring panel layout now shows a Watch on TikTok link in the video box.\n\nTests: all 42 tests pass. Not verified: the page on a phone. I couldn't run the e2e spec here.${extra}`

describe('finish audit', () => {
  it('repeats the admitted gaps and the test claim', () => {
    const a = auditFinish(report(), [], [])
    expect(a.notVerified.join(' ')).toMatch(/Not verified: the page on a phone/)
    expect(a.notVerified.join(' ')).toMatch(/couldn't run the e2e spec/)
    expect(a.testClaims[0]).toMatch(/42 tests pass/)
  })

  it('a visible change with no screenshot is a problem', () => {
    expect(auditFinish(report(), []).problems.join(' ')).toMatch(/no screenshot/)
  })

  it('flags a missing file, a stub, no dark mode and no real data', () => {
    const a = auditFinish(report(), ['/wt/a.png', '/wt/b.png'], [
      { path: '/wt/a.png', bytes: null },
      { path: '/wt/b.png', bytes: TINY_IMAGE_BYTES - 1 }
    ])
    const t = a.problems.join(' ')
    expect(t).toMatch(/a\.png is named in the report but is not on disk/)
    expect(t).toMatch(/b\.png is only/)
    expect(t).toMatch(/dark mode/)
    expect(t).toMatch(/real-data/)
    expect(a.toView).toEqual(['/wt/a.png', '/wt/b.png'])
  })

  it('a thorough report has no problems', () => {
    const a = auditFinish(
      'Done. The panel layout is fixed. Checked in light and dark with a copy of the real stores (COVE_PERF_DATA).',
      ['/wt/shot.png'],
      [{ path: '/wt/shot.png', bytes: 250_000 }]
    )
    expect(a.problems).toEqual([])
    expect(a.notVerified).toEqual([])
  })
})

describe('the finish message', () => {
  const item = (o: Partial<FinishItem> = {}): FinishItem => ({
    chatId: 'c',
    title: 'Manager monitoring videos',
    ticket: 222,
    kind: 'done',
    reply: report(),
    images: ['/wt/shot.png'],
    imageFacts: [{ path: '/wt/shot.png', bytes: 1200 }],
    at: 1,
    ...o
  })

  it('tells Main to look at the pictures, check the work and say what it checked', () => {
    const t = finishReportText([item()])
    expect(t).toMatch(/Check the work BEFORE you tell the person/)
    expect(t).toMatch(/Open every screenshot listed with Read/)
    expect(t).toMatch(/what you checked and what you did not/)
    expect(t).toMatch(/do NOT report success/)
    expect(t).toMatch(/correction in the person's own words/)
    expect(t).toContain('Open with Read before you answer: /wt/shot.png')
    expect(t).toMatch(/Not verified: the page on a phone/)
    expect(t).toMatch(/\/wt\/shot\.png is only 1200 bytes/)
    // the safety rules of the old message stay
    expect(t).toMatch(/already has that question in their decision card: do not repeat it/)
  })

  it('the app\'s own fallback line says it was not checked', () => {
    expect(plainFinishLine(item())).toMatch(/Not checked by the Conductor/)
  })

  it('auditText is empty when there is nothing to check', () => {
    expect(auditText({ notVerified: [], testClaims: [], problems: [], handoffs: [], toView: [] })).toBe('')
  })
})
