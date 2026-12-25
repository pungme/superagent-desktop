import { describe, expect, it } from 'vitest'
import { actNote, deferralsIn, delegatedOnlyNote, escalationIn, isActTool, mainOrderIn, mainOrderOpen, offerNote, pushForwardNote, unseenStateNote } from './act-now'
import { JUDGEMENT_PROMPT, conductorPrompt } from './conductor'
import { finishReportText } from './conductor-finish'

// The real chat of 2026-12-10 15:33 (wepush Conductor).
describe('escalation', () => {
  it.each([
    'what about the slide over? its a fucking frontend',
    'can we just do it?????',
    'im tired of typing',
    'oh my god you fucking deep shit',
    'again, preview is not working',
    'i said this so many times why are you ignoring it',
    'i hate conductor so much why is it so bad',
    'why are you such a useless piece of shit ?'
  ])('%s', (m) => expect(escalationIn(m)).not.toBeNull())
  it('a plain request or a notice is not', () => {
    expect(escalationIn('put the slide over profile live please')).toBeNull()
    expect(escalationIn('[Superagent] heartbeat again')).toBeNull()
  })
})

describe('describing instead of doing', () => {
  const said =
    "Passed to #225, and I wrote it down as a promise so I'll follow it up. #225 still has to build and check that in a browser, then put it live. Nothing is live yet."
  it('finds the put-off sentences', () => {
    expect(deferralsIn(said).length).toBeGreaterThan(0)
    expect(deferralsIn("It's queued behind #225's release step, and once it's live I'll check the filter bar.").length).toBeGreaterThan(0)
  })
  it('flags a deferral with no spawn / send call', () => {
    expect(actNote(said, ['mcp__x__conductor_inspect_session'])).toMatch(/WITHOUT RECORDING/)
    expect(actNote(said, [])).toMatch(/DESCRIBED INSTEAD OF DOING/)
  })
  // The real Conductor turns of 2026-12-11 15:06-15:11 (#373 / #377, Windows): each set a watch and
  // looked (verify / inspect), said "I'll check the live page myself when #373 reports", and was
  // flagged "described instead of doing", which forced another visible reply repeating the status.
  describe('a recorded watch is the doing (2026-12-11)', () => {
    const real = [
      "- Report: I'll check the live page and the download myself and tell you when it's up.",
      "I checked both agents again just now. I've set a check on the Windows landing page agent (#373), so I'll look at the live page and the download myself as soon as it reports.",
      "I also set a check on the independent reviewer (#378). I'll check the live download size myself when #373 reports."
    ]
    it.each(real)('watch alone is fine: %s', (t) => {
      expect(actNote(t, ['mcp__x__conductor_verify', 'mcp__x__conductor_watch'])).toBe('')
      expect(actNote(t, ['mcp__x__conductor_watch'])).toBe('')
      expect(actNote(t, ['mcp__x__conductor_promise'])).toBe('')
    })
    it('a look alone, without a watch, asks for the watch only and may stay quiet', () => {
      const n = actNote(real[0], ['mcp__x__conductor_inspect_session'])
      expect(n).toMatch(/set no conductor_watch/)
      expect(n).toMatch(/\[quiet\]/)
    })
  })
  it('flags work started but later work not recorded (no promise + watch)', () => {
    expect(actNote(said, ['mcp__x__conductor_send_to_session'])).toMatch(/WITHOUT RECORDING/)
    expect(actNote(said, ['mcp__x__conductor_send_to_session', 'mcp__x__conductor_promise', 'mcp__x__conductor_watch'])).toBe('')
    expect(actNote(said, ['mcp__x__conductor_send_to_session', 'mcp__x__conductor_watch'])).toBe('')
  })
  it('a reply that defers nothing is fine', () => {
    expect(actNote('Sent #227 the order to go live.', ['mcp__x__conductor_send_to_session'])).toBe('')
    expect(isActTool('mcp__cove-browser__conductor_spawn_session')).toBe(true)
  })
})

describe('a finish report must push forward', () => {
  it('flags a report that only reports', () => {
    expect(pushForwardNote('#216 is done. All checks passed.', [], true)).toMatch(/ONLY REPORTED/)
  })
  it('is fine with an ask, an action, or nothing left', () => {
    expect(pushForwardNote('Done.\n```ask\n{"question":"Merge?"}\n```', [], true)).toBe('')
    expect(pushForwardNote('Sent the fix back.', ['x__conductor_send_to_session'], true)).toBe('')
    expect(pushForwardNote('#216 is done and on main. Nothing is left.', [], true)).toBe('')
    expect(pushForwardNote('hello', [], false)).toBe('')
  })
  it('the finish message and the prompt say it, safety rules intact', () => {
    const t = finishReportText([
      { chatId: 'c', title: 'T', ticket: 5, kind: 'done', reply: 'Done.', images: [], at: 1 }
    ])
    expect(t).toMatch(/End the turn with the NEXT step done or asked/)
    expect(JUDGEMENT_PROMPT).toContain('Act now, never park')
    expect(JUDGEMENT_PROMPT).toContain('queued behind X')
    expect(JUDGEMENT_PROMPT).toContain('ask-first actions stay ask-first')
    const p = conductorPrompt('confirm')
    expect(p).toContain('start its own agent now, never park it behind the busy one')
    expect(p).toContain('production release')
  })
})

describe('offering instead of doing (WD-323, 2026-12-10 15:43)', () => {
  const reply =
    "I can't confirm that. WD-323 isn't in my memory, my agent list or the board, and I have no record of any agent working on it. Saying \"done\" now would be a guess.\n\nIf you want, I'll have an agent read the ticket in the portal and tell you what it says and what has shipped."
  it('flags the offer and the missing lookups', () => {
    const n = offerNote(reply, ['mcp__x__conductor_recall', 'mcp__x__board_list', 'Terminal'.replace('Terminal', 'x__Terminal')])
    expect(n).toMatch(/OFFERED INSTEAD OF DOING/)
    expect(n).toMatch(/if you want, I'll have an agent read the ticket/i)
  })
  it('flags "can\'t confirm" with only recall + board_list', () => {
    const n = offerNote("I can't confirm that. WD-323 isn't in my memory.", ['x__conductor_recall', 'x__board_list'])
    expect(n).toMatch(/COULD NOT CONFIRM WITHOUT LOOKING FURTHER/)
  })
  it('fine after real lookups, or when asking with an ask block', () => {
    expect(offerNote('WD-323 is in Doing; #301 has it, 2 commits not on main.', ['x__browser_navigate'])).toBe('')
    expect(offerNote('Release?\n```ask\n{"question":"Release v1?"}\n```\nShall I go on?', [])).toBe('')
  })
  it('prompt carries the rule', () => {
    expect(JUDGEMENT_PROMPT).toContain('"I can\'t confirm" is said only after you looked in memory')
    expect(JUDGEMENT_PROMPT).toContain('Ask only for the ask-first actions')
  })
})

import { releaseOrderIn, releaseOrderNote } from './act-now'
describe('a release order is followed now, with the newest kind (2026-12-11)', () => {
  it.each([
    ['Release a beta', 'beta'],
    ['just cut the stable release', 'stable'],
    ['stable release plaese', 'stable'],
    ['not a beta, stable please, release it', 'stable'],
    ['i told you to always release it why are you ignoring me', null]
  ])('%s', (m, kind) => expect(releaseOrderIn(m)).toEqual({ kind }))
  it('not an order: a notice, a question about releases, a hold', () => {
    expect(releaseOrderIn('[Superagent] Finished: #347 release done')).toBeNull()
    expect(releaseOrderIn("don't release yet")).toBeNull()
    expect(releaseOrderIn('how is the weather')).toBeNull()
  })
  it('the note starts it in this turn and never re-asks', () => {
    const n = releaseOrderNote({ kind: 'stable' })
    expect(n).toMatch(/STABLE/)
    expect(n).toMatch(/THIS turn/)
    expect(n).toMatch(/do not ask what kind/)
  })
  it('the prompt carries follow-up as mechanical', () => {
    expect(JUDGEMENT_PROMPT).toMatch(/conductor_watch AND a conductor_promise/)
    expect(JUDGEMENT_PROMPT).toMatch(/NEWEST words win/)
  })
})

import { unjudgedNote } from './act-now'
describe('the Conductor judges before it forwards (boss, 2026-12-11)', () => {
  const said = '#112 finished the book. It is 133 pages. Screenshots attached.'
  it('a finish answer with no look at the work is sent back to be judged', () => {
    expect(unjudgedNote(said, [], true)).toMatch(/NOT JUDGED/)
    expect(unjudgedNote(said, [], true)).toMatch(/That's on me/)
  })
  it('fine after a done check, a read of the pictures or a send-back; quiet and non-finish turns are fine', () => {
    expect(unjudgedNote(said, ['mcp__x__conductor_verify'], true)).toBe('')
    expect(unjudgedNote(said, ['Read'], true)).toBe('')
    expect(unjudgedNote(said, ['mcp__x__conductor_send_to_session'], true)).toBe('')
    expect(unjudgedNote('[quiet]', [], true)).toBe('')
    expect(unjudgedNote(said, [], false)).toBe('')
  })
  it('the prompt carries the boss rule', () => {
    expect(JUDGEMENT_PROMPT).toMatch(/boss, not the messenger/)
    expect(JUDGEMENT_PROMPT).toMatch(/Never forward a report you have not judged/)
  })
})

describe('a fix ordered straight onto main is done, not delegated (wepush WD-513, 2026-12-11)', () => {
  const at = Date.now()
  it('reads the real orders', () => {
    expect(mainOrderIn('just merge directly to main!!!!')).toBe(true)
    expect(mainOrderIn('NO STUPID PR!!!')).toBe(true)
    expect(mainOrderIn('u can merge to main thanks')).toBe(true)
    expect(mainOrderIn('did u merge ios to main as well?')).toBe(false)
    expect(mainOrderIn('if the ios is good, can you merge to main?')).toBe(false)
    expect(mainOrderIn('conductor can also decide that things should be merge to main etc. ask user of course')).toBe(false)
    expect(mainOrderIn("don't merge to main yet")).toBe(false)
  })
  it('the order stands when the person pushes on it', () => {
    const earlier = [{ text: 'just merge directly to main!!!!', at: at - 600_000 }]
    expect(mainOrderOpen('FIX IT NOW', earlier, at)).toBe(true)
    expect(mainOrderOpen('FUCKING HELL', earlier, at)).toBe(true)
    expect(mainOrderOpen('FIX IT NOW', [], at)).toBe(false)
    expect(mainOrderOpen('what is the weather', earlier, at)).toBe(false)
  })
  const said = "I told #240 to push the fix straight to admin main. It isn't live yet. I set a 2-minute watch on it, so I'll come back to you when it reports."
  it('flags I-told-X-and-waited to a pressing person, passes git work', () => {
    expect(delegatedOnlyNote(said, ['mcp__x__conductor_send_to_session'], true)).toMatch(/HANDED IT TO AN AGENT/)
    expect(delegatedOnlyNote(said, ['Bash'], true)).toBe('')
    expect(delegatedOnlyNote(said, [], false)).toBe('')
  })
  it('flags "not live yet" said without looking', () => {
    expect(unseenStateNote("It isn't live yet.", ['mcp__x__conductor_inspect_session'])).toMatch(/WITHOUT LOOKING/)
    expect(unseenStateNote("It isn't live yet.", ['Bash'])).toBe('')
    expect(unseenStateNote('The fix is live on admin.', [])).toBe('')
  })
})
