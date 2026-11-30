import { describe, it, expect } from 'vitest'
import {
  noticeLine,
  quietReply,
  quietPlan,
  applyQuiet,
  PhoneQuiet,
  lastVisibleText,
  isWakeNotice,
  type QuietRow
} from './quiet-turns'
import { heartbeatDecision } from './conductor-watch'

// The heartbeat the WePush Conductor showed on the phone on 2026-11-30 at 23:46, word for word.
const HEARTBEAT =
  '[Superagent] heartbeat: nothing happened for 10 min. #103 "Downpayment flow" waits on deploy; #105 "CPM based campaign" waits on not finished; #106 "analytics" waits on your answer; #119 "WD-375 Billing address per team" waits on your check; #120 "new wepush tech and product team" waits on not finished; #121 "WD-255 Reference videos" waits on the existing dead videos being replaced (on the next review or stats run, or Zoltan running the recheck script in a prod pod); #126 "WD-368 Separate creation/caption feedback" waits on your answer; #139 "WD-429 Order payin ownership fix" waits on the final development deploy on Hetzner dev (test-file merge); #142 "WD-299 Backend latency fix" waits on a full day of CPU data on Ingenia test (daily routine, next run tomorrow); #145 "Android XSS fix Play review" waits on Google Play review of 8.2.16 (262536051). The load is 20.4. Check whether what they wait on is true now and send them on if it is; if it is not, set a conductor_watch for it. Say nothing to the person unless something changed for them.'
const NOTHING_NEW_REPLY =
  'Nothing new for you. Two things still need your answer: the merge of the 40 changes that remove the prod button from test builds (#143), and WD-368 (#126).'

const clock = (ms: number): string => {
  const d = new Date(ms)
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`
}
const T = (h: number, m: number): number => Date.UTC(2026, 10, 30, h, m)
const notice = (text: string, at?: number): QuietRow => ({
  role: 'user',
  text,
  source: 'superagent',
  at
})
const me = (text: string, at?: number): QuietRow => ({ role: 'user', text, at })
const reply = (text: string, at?: number, streaming = false): QuietRow => ({
  role: 'assistant',
  text,
  at,
  streaming
})
const step: QuietRow = { role: 'other' }

/** What a chat draws: each row's text (a notice as its line), hidden rows left out. */
function drawn(rows: QuietRow[]): string[] {
  const plan = quietPlan(rows, clock)
  const out: string[] = []
  rows.forEach((r, i) => {
    const f = plan.get(i)
    if (f && 'hide' in f) return
    out.push(f && 'line' in f ? `· ${f.line}` : r.role === 'other' ? '[step]' : (r.text ?? ''))
  })
  return out
}

describe('noticeLine: one human line, never the instructions', () => {
  it('turns the real heartbeat into a short line with no list, load or rules', () => {
    const line = noticeLine(HEARTBEAT)
    expect(line).toBe('Let me check on the agents…')
    expect(line).not.toMatch(/load|Say nothing|#103|conductor_watch/)
  })

  it('every kind of notice reads as one short first-person line', () => {
    const cases: [string, RegExp][] = [
      [
        '[Superagent] Watch "#142 idle 10 min" fired: #142 has been idle 12 min. You said you would: send it on.',
        /^Checking on #142…$/
      ],
      [
        '[Superagent] Watch "#135, #136 idle or done" fired: #135, #136 are all idle or done. You said you would: x.',
        /^Checking on #135 and #136…$/
      ],
      [
        '[Superagent] Watch "load < 30" fired: the load is 12.0. You said you would: start the run.',
        /room now/
      ],
      [
        '[Superagent] Finished: #212 "Conductor scroll" done.\n\nlong report',
        /^#212 finished, let me look$/
      ],
      [
        '[Superagent] Finished: 3 agents. #212 "A" done; #207 "B" needs the person; #3 "C" done.\n\nx',
        /^#212, #207 and #3 finished, let me look$/
      ],
      [
        '[Superagent] Reminder: #195 "Phone sync" finished and you have not told the person yet. Tell them now.',
        /^#195 finished, let me tell you$/
      ],
      [
        '[Superagent] The session "BidBrief candidate demo" went idle and Conductor did not send it on. Needs you: it needs a decision from you. Tell the person.',
        /^"BidBrief candidate demo" needs you, let me look$/
      ],
      [
        '[Superagent] "Agents layout" (#182) just finished a turn. You promised: land it. Check whether.',
        /^#182 finished a turn, let me check…$/
      ],
      [
        '[Superagent] #207 hit its usage limit; moving it to another account.',
        /^Moving #207 to another account$/
      ],
      [
        '[Conductor] Continue from where you stopped: tests were running.',
        /^Told it to pick up where it stopped$/
      ],
      [
        '[Superagent] Something brand new the app learns to say one day. With rules.',
        /^Looking at something Superagent flagged$/
      ]
    ]
    for (const [text, want] of cases) {
      const line = noticeLine(text)
      expect(line, text).toMatch(want)
      expect(line.length, text).toBeLessThanOrEqual(70)
      expect(line, text).not.toMatch(/\[Superagent\]|Tell the person|You said|Say nothing/)
    }
  })

  it('only wake-ups end in "…" (the phone keys on it)', () => {
    expect(noticeLine(HEARTBEAT).endsWith('…')).toBe(true)
    expect(noticeLine('[Superagent] Finished: #212 "X" done.').endsWith('…')).toBe(false)
    expect(isWakeNotice({ text: HEARTBEAT })).toBe(true)
    expect(isWakeNotice({ text: '[Superagent] Finished: #212 "X" done.' })).toBe(false)
    expect(
      isWakeNotice({
        text: '[Superagent] Watch "load < 30" never came true in 24 h and was removed.'
      })
    ).toBe(false)
  })

  it('the heartbeat the app writes today reads the same', () => {
    const d = heartbeatDecision({
      now: T(23, 46),
      lastActivity: T(23, 30),
      lastSig: '',
      mainBusy: false,
      typing: false,
      load1: 20.4,
      promises: [],
      waiting: [{ ticket: 103, title: 'Downpayment flow', why: 'deploy' }]
    } as never)
    expect(d.send).toBe(true)
    if (d.send) {
      expect(d.text).toContain('[quiet]')
      expect(noticeLine(d.text)).toBe('Let me check on the agents…')
    }
  })
})

describe('quietReply', () => {
  it('the [quiet] mark anywhere, "nothing new" only after a wake-up', () => {
    expect(quietReply('[quiet]', false)).toBe(true)
    expect(quietReply(NOTHING_NEW_REPLY, true)).toBe(true)
    expect(quietReply(NOTHING_NEW_REPLY, false)).toBe(false)
    expect(quietReply('#212 is done: the scroll sticks to the bottom now.', true)).toBe(false)
    expect(quietReply('[qu', false, true)).toBe(true)
    expect(quietReply('[Image of the result]', false, true)).toBe(false)
  })
})

describe('quietPlan: what the chat draws', () => {
  it('the screenshot: heartbeat + "Nothing new…" reply fold into one quiet line', () => {
    expect(
      drawn([
        me('status?', T(23, 0)),
        reply('#103 waits on deploy.', T(23, 1)),
        notice(HEARTBEAT, T(23, 46)),
        step,
        reply(NOTHING_NEW_REPLY, T(23, 56))
      ])
    ).toEqual(['status?', '#103 waits on deploy.', '· Checked on the agents at 23:56, nothing new'])
  })

  it("the app's own line after the turn ended is not the check's answer", () => {
    const end: QuietRow = {
      role: 'assistant',
      text: NOTHING_NEW_REPLY,
      at: T(23, 56),
      endsTurn: true
    }
    expect(
      drawn([
        notice(HEARTBEAT, T(23, 46)),
        end,
        reply('Freed the folders of 3 finished agents.', T(0, 14))
      ])
    ).toEqual([
      '· Checked on the agents at 23:56, nothing new',
      'Freed the folders of 3 finished agents.'
    ])
  })

  it('a heartbeat that finds news shows the line and the news', () => {
    expect(
      drawn([notice(HEARTBEAT, T(1, 0)), step, reply('#142 is done and on main.', T(1, 2))])
    ).toEqual(['· Let me check on the agents…', '[step]', '#142 is done and on main.'])
  })

  it('a running check shows only its line', () => {
    expect(drawn([notice(HEARTBEAT, T(1, 0)), step])).toEqual(['· Let me check on the agents…'])
    expect(drawn([notice(HEARTBEAT, T(1, 0)), step, reply('[qu', undefined, true)])).toEqual([
      '· Let me check on the agents…'
    ])
  })

  it('quiet checks in a row collapse into one line with the latest time', () => {
    const rows = [
      me('go on', T(22, 0)),
      notice(HEARTBEAT, T(22, 40)),
      reply('[quiet]', T(22, 41)),
      notice(HEARTBEAT, T(23, 10)),
      step,
      reply('[quiet]', T(23, 11)),
      notice(HEARTBEAT, T(23, 46)),
      reply(NOTHING_NEW_REPLY, T(23, 56))
    ]
    expect(drawn(rows)).toEqual([
      'go on',
      '· Checked on the agents at 23:56, nothing new (3 checks since 22:40)'
    ])
  })

  it('something drawn between two quiet checks keeps both', () => {
    const rows = [
      notice(HEARTBEAT, T(22, 40)),
      reply('[quiet]', T(22, 41)),
      me('thanks', T(22, 50)),
      notice(HEARTBEAT, T(23, 10)),
      reply('[quiet]', T(23, 11))
    ]
    expect(drawn(rows)).toEqual([
      '· Checked on the agents at 22:41, nothing new',
      'thanks',
      '· Checked on the agents at 23:11, nothing new'
    ])
  })

  it("a finish notice keeps Main's report, its line short", () => {
    expect(
      drawn([
        notice('[Superagent] Finished: #212 "Scroll" done.\n\nreport…'),
        reply('#212 Scroll: done, on main.')
      ])
    ).toEqual(['· #212 finished, let me look', '#212 Scroll: done, on main.'])
  })

  it('applyQuiet sets the line and keeps the array when nothing changes', () => {
    const items = [{ t: 'hi', role: 'user' as const }]
    expect(
      applyQuiet(
        items,
        (i) => ({ role: i.role, text: i.t }),
        (i) => i,
        clock
      )
    ).toBe(items)
    const withNotice = [{ t: HEARTBEAT, role: 'user' as const, line: '' }]
    const out = applyQuiet(
      withNotice,
      (i) => ({ role: i.role, text: i.t }),
      (i, line) => ({ ...i, line }),
      clock
    )
    expect(out[0].line).toBe('Let me check on the agents…')
  })

  it('thousands of rows with hundreds of heartbeats stay fast', () => {
    const rows: QuietRow[] = []
    for (let i = 0; i < 3000; i++) {
      if (i % 10 === 0) rows.push(notice(HEARTBEAT, T(0, 0) + i * 60_000))
      else if (i % 10 === 1) rows.push(reply('[quiet]', T(0, 0) + i * 60_000))
      else if (i % 10 === 5) rows.push(me('ok ' + i))
      else rows.push(i % 3 ? step : reply('work ' + i))
    }
    const t0 = performance.now()
    const out = drawn(rows)
    expect(performance.now() - t0).toBeLessThan(200)
    expect(out.join('\n')).not.toMatch(/Say nothing|\[quiet\]|heartbeat:/)
  })
})

describe('PhoneQuiet: what the phone receives', () => {
  it('a heartbeat goes as its line, the quiet turn as hidden', () => {
    const q = new PhoneQuiet()
    expect(q.view('c', { kind: 'user', text: HEARTBEAT, source: 'superagent' })).toEqual({
      notice: 'Let me check on the agents…'
    })
    expect(q.holdsDelta('c', 'Nothing new')).toBe(true)
    expect(q.view('c', { kind: 'tool' })).toBe('hidden')
    expect(q.view('c', { kind: 'assistant', text: NOTHING_NEW_REPLY })).toBe('hidden')
    expect(q.view('c', { kind: 'turn_end' })).toBe('as-is')
    // The person writes: back to normal.
    expect(q.view('c', { kind: 'user', text: 'status?' })).toBe('as-is')
    expect(q.holdsDelta('c', 'Here')).toBe(false)
    expect(q.view('c', { kind: 'tool' })).toBe('as-is')
    expect(q.view('c', { kind: 'assistant', text: 'Nothing new for you.' })).toBe('as-is')
  })

  it('an old message from the prefix alone, and news after a heartbeat, reach the phone', () => {
    const q = new PhoneQuiet()
    expect(q.view('c', { kind: 'user', text: HEARTBEAT })).toEqual({
      notice: 'Let me check on the agents…'
    })
    expect(q.view('c', { kind: 'assistant', text: '#142 is on main.' })).toBe('as-is')
  })

  it('a streamed [quiet] never shows', () => {
    const q = new PhoneQuiet()
    q.view('c', { kind: 'user', text: 'hi' })
    expect(q.holdsDelta('c', '[qu')).toBe(true)
    expect(q.holdsDelta('c', 'iet]')).toBe(true)
    expect(q.view('c', { kind: 'assistant', text: '[quiet]' })).toBe('hidden')
  })
})

describe('lastVisibleText (chat-list preview)', () => {
  it('reads the folded line, never the prompt or the quiet reply', () => {
    expect(
      lastVisibleText(
        [me('hi'), notice(HEARTBEAT, T(23, 46)), reply(NOTHING_NEW_REPLY, T(23, 56))],
        clock
      )
    ).toBe('Checked on the agents at 23:56, nothing new')
  })
})
