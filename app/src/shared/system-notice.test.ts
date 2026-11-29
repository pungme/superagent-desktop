import { describe, it, expect } from 'vitest'
import { describeNotice, isSystemNotice } from './system-notice'
import { verdictMessage, reviewRequestText, combinedRequestText } from './conductor-review'
import { toLegacyItems, projectLegacyItems } from '../main/transcript'

describe('system notices', () => {
  it('knows them by the mark, and by the prefix on old transcripts', () => {
    expect(isSystemNotice({ text: 'hello', source: 'superagent' })).toBe(true)
    expect(isSystemNotice({ text: '[Superagent] The session finished.' })).toBe(true)
    expect(isSystemNotice({ text: '[Conductor] Yes, continue.' })).toBe(true)
    expect(isSystemNotice({ text: 'please [Superagent] fix this' })).toBe(false)
    expect(isSystemNotice({ text: 'fix the header' })).toBe(false)
  })

  it('reads an idle session that needs the person', () => {
    const v = describeNotice(
      '[Superagent] The session "Conductor on the iPhone app" went idle and Conductor did not send it on. Needs you: it needs a decision from you. Tell the person in a sentence or two what it is waiting for. Do not start or message anything for it.'
    )
    expect(v.kind).toBe('needs-you')
    expect(v.title).toBe('Conductor on the iPhone app')
    expect(v.label).toBe('went idle and needs you: it needs a decision from you')
    expect(v.detail.startsWith('The session')).toBe(true)
  })

  it('reads a stop, a landing, a review and a promise', () => {
    expect(
      describeNotice(
        '[Superagent] The session "A" went idle and Conductor did not send it on. Stopped: it kept stopping. Tell the person x'
      ).kind
    ).toBe('stopped')
    const ready = describeNotice(
      '[Superagent] "Fix header" (#101) finished and is ready to land: 3 commits on fix-header not on main, touching a.ts. No other agent'
    )
    expect(ready).toMatchObject({ kind: 'ready', title: 'Fix header', ticket: 101 })
    expect(ready.label).toContain('3 commits')
    const verdict = describeNotice(
      verdictMessage({
        title: 'Fix header',
        ticket: 101,
        verdict: 'pass-with-notes',
        summary: 'ok',
        target: 'branch',
        round: 1,
        authorAlive: true
      } as never)
    )
    expect(verdict).toMatchObject({ kind: 'verdict', title: 'Fix header', ticket: 101 })
    expect(verdict.label).toBe('review of its work: pass with notes')
    expect(
      describeNotice(
        reviewRequestText({ title: 'T', ticket: 5, unmerged: 1, files: ['a'], ui: false, round: 1 })
      )
    ).toMatchObject({ kind: 'review-needed', title: 'T', ticket: 5 })
    expect(
      describeNotice(combinedRequestText({ titles: ['A', 'B'], shared: ['x.css'] })).kind
    ).toBe('overlap')
    expect(
      describeNotice(
        '[Superagent] "Mail" just finished a turn. You promised: "x" (done when: y). Check'
      )
    ).toMatchObject({ kind: 'promise', title: 'Mail' })
  })

  it('a keep-going nudge is the Conductor, and anything else still reads short', () => {
    expect(describeNotice('[Conductor] Yes, continue.').kind).toBe('keep-going')
    const o = describeNotice('[Superagent] Something new happened. More words follow here.')
    expect(o.kind).toBe('other')
    expect(o.label).toBe('Something new happened.')
  })

  it('a spawn held for a busy Mac whose brief could not be sent', () => {
    expect(
      describeNotice(
        '[Superagent] "Fix header" (#107) was held while the Mac was busy, and its brief could not be sent now: gone. Send it again.'
      )
    ).toMatchObject({ title: 'Fix header', ticket: 107, label: expect.stringContaining('held while the Mac was busy') })
  })
})

describe('the mark survives the log and the saved transcript', () => {
  it('a marked user event is a system row in the saved transcript and a marked event for a phone', () => {
    const items = toLegacyItems([
      { kind: 'user', id: 'n1', text: '[Superagent] x', from: 'ios', source: 'superagent' },
      { kind: 'user', id: 'u1', text: 'hello', from: 'ios' }
    ])
    expect(items[0]).toMatchObject({ kind: 'msg', msg: { source: 'superagent', system: true } })
    expect((items[1] as { msg: { source?: string } }).msg.source).toBeUndefined()
    const back = projectLegacyItems(items)
    expect(back[0]).toMatchObject({ kind: 'user', source: 'superagent' })
    expect(back[1]).toMatchObject({ kind: 'user', text: 'hello' })
    expect((back[1] as { source?: string }).source).toBeUndefined()
  })
})
