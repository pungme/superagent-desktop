import { describe, expect, it } from 'vitest'
import {
  decisionsOnTopic,
  isReleaseWork,
  leftOutNote,
  overlappingDecisions,
  pickPersonWords,
  priorityChange,
  withPersonWords
} from './person-words'
import { claimsIn, unverifiedNote } from './claim-check'
import { JUDGEMENT_PROMPT, conductorPrompt } from './conductor'
import type { MemoryRow } from './conductor-state-block'

// The real cases of the wepush Conductor chat, 2026-12-01 .. 2026-12-10 (data_copy 2026-12-10).
describe('the person\'s own words lead the brief', () => {
  it('quotes the message verbatim, above the brief', () => {
    const msg = 'i want it for test ingenia for fuck sake'
    const out = withPersonWords('Put WD-79 on Ingenia test after the compatibility check.', [msg])
    expect(out.startsWith("The person's own words (verbatim)")).toBe(true)
    expect(out).toContain(`> ${msg}`)
    expect(out.indexOf(msg)).toBeLessThan(out.indexOf('after the compatibility check'))
  })

  it('does not double a message the brief already quotes', () => {
    const msg = 'put ticket number for creator discovery session please'
    const brief = `The person said: "${msg}". Rename it.`
    expect(withPersonWords(brief, [msg])).toBe(brief)
  })

  it('quotes nothing for a bare yes or when the person wrote nothing', () => {
    expect(withPersonWords('Merge it.', ['yes'])).toBe('Merge it.')
    expect(withPersonWords('Merge it.', [])).toBe('Merge it.')
  })

  it('picks the messages that belong to the brief when several are pending', () => {
    const got = pickPersonWords(
      ['the +2 tile on releases is broken', 'ios 8.4.0 ready to submit?'],
      'Fix the +2 tile on the Releases page'
    )
    expect(got).toEqual(['the +2 tile on releases is broken'])
  })

  it('a priority change is the first line', () => {
    const msg = 'drop the log analysis, remove the cover gate so every harvester creator shows'
    expect(priorityChange(msg)).toBeTruthy()
    const out = withPersonWords('Remove the cover gate.', [msg])
    expect(out.split('\n')[0]).toMatch(/^PRIORITY CHANGE from the person: "drop the log analysis/)
    expect(out).toContain("The person's own words")
  })

  it('an ordinary request is not a priority change', () => {
    expect(priorityChange('status of 231?')).toBeNull()
    expect(withPersonWords('Report.', ['status of 231?']).startsWith('PRIORITY')).toBe(false)
  })
})

describe("a send carries the person's words only when it is about them (2026-12-25, #593)", () => {
  const cpu = 'What use so much cpu right now?'
  const merge = 'Merge note: origin/main moved (8315813d). Merge main into your branch, run your targeted tests, push. Do not release.'
  const to = { agent: '#593' }

  it('an unrelated question stays with the Conductor, which is told so', () => {
    expect(withPersonWords(merge, [cpu], to)).toBe(merge)
    expect(leftOutNote([cpu], merge, to)).toContain('"What use so much cpu right now?" was not passed along')
    // Nor on top of an unrelated new agent's brief.
    expect(withPersonWords(merge, [cpu])).toBe(merge)
  })

  const ALSO =
    'The person also wrote this turn; follow it if it is about your work. A release, deploy, merge, deletion or mail named here is a go only if this brief gives you that step:'

  // The review of 62855bb6: orders main passed along were lost, some of them without a word.
  it.each([
    'no, revert that please',
    'cancel everything',
    "it's still broken",
    'do NOT touch the database!!',
    'I said landscape, not portrait',
    'Diagnose whats wrong maybe and fix it',
    'its not going away',
    'can you revert that please?',
    'Why are you doing stuff that i didnt ask? I said focus on go port only?',
    'theres a weird ghosting here?',
    'The totals are wrong again. Why?',
    'when you finish, submit it to review',
    'stop everything, urgent: the login is down'
  ])('a lone order without a shared word goes along, as what it is: %s', (said) => {
    const out = withPersonWords('Set the header spacing to 8 px.', [said], to)
    expect(out).toBe(`${ALSO}\n> ${said}\n\nSet the header spacing to 8 px.`)
    expect(leftOutNote([said], 'Set the header spacing to 8 px.', to)).toBe('')
  })

  it.each([
    'actually no, cancel that',
    'lets not throw this if its from test env please',
    'and monitor and be careful please',
    'and also submit to review',
    'if theres anything just hide it',
    'why is the chart empty?'
  ])('nothing written after a related message is left out: %s', (said) => {
    const related = 'fix the PDF totals'
    for (const t of [to, {}]) {
      const out = withPersonWords('Fix the totals in the PDF export.', [related, said], t)
      expect(out).toContain(`their words win:\n> ${related}`)
      expect(out.indexOf(`> ${said}`)).toBeGreaterThan(out.indexOf(`> ${related}`))
      expect(leftOutNote([related, said], 'Fix the totals in the PDF export.', t)).toBe('')
    }
  })

  it('an unrelated order goes along without the power to win or to come first', () => {
    const out = withPersonWords(merge, ['drop everything, release the beta right now'], to)
    expect(out).not.toContain('their words win')
    expect(out).not.toContain('PRIORITY')
    expect(out.startsWith(ALSO)).toBe(true)
  })

  it('names every message left out, also when others went along', () => {
    const asks = [cpu, 'whats the weather in Berlin?', 'fix the PDF totals', 'cancel the header job']
    const brief = 'Fix the totals in the PDF export.'
    const note = leftOutNote(asks, brief, to)
    expect(note).toContain(`"${cpu}", "whats the weather in Berlin?"`)
    expect(note).not.toContain('header job')
    // Every message is in the send or in the note, whatever the mix.
    for (const t of [to, {}])
      for (const msgs of [asks, [...asks].reverse(), asks.slice(0, 2), asks.slice(1, 3)])
        for (const m of msgs)
          expect(withPersonWords(brief, msgs, t).includes(`> ${m}`) !== leftOutNote(msgs, brief, t).includes(`"${m}"`), m).toBe(true)
  })

  it('a long turn is cut short, never cut off', () => {
    const long = ['a', 'b', 'c', 'd'].map((x) => `header ${x} ${'spacing '.repeat(200)}`)
    const out = withPersonWords('Set the header spacing.', long, to)
    for (const m of long) expect(out).toContain(`> ${m.slice(0, 200)}`)
  })

  it.each([
    ['the same question to the agent that looks at it', cpu, 'Find out which process has the CPU at 100%.'],
    ['a priority change', 'stop the log analysis, fix the login page first of all', 'Fix the login page now.'],
    ['the agent by its number', 'tell 593 to hurry, right now', 'Please finish the last step.'],
    ['a ticket by its bare number', 'look at 231', 'Check what is built for WD-231.'],
    ['words with other endings', 'my messages vanish on the phone', 'Never lose a message when a send fails.'],
    ['everyday words only', 'merge it to main', 'Merge to main now, the checks are green.'],
    ['no topic of its own', 'do it again, properly!!', 'Redo the header spacing.'],
    ['a script this cannot split', 'แก้ให้หน่อย', 'Fix the header spacing.']
  ])('%s: passed on', (_n, said, brief) => {
    expect(withPersonWords(brief, [said], to)).toContain(`> ${said}`)
    expect(leftOutNote([said], brief, to)).toBe('')
  })

  it('a short answer is about what it replies to', () => {
    const m = { text: 'the second one, but smaller', replyTo: 'Which header spacing do you want?' }
    expect(withPersonWords('Set the header spacing to 8 px.', [m], to)).toContain('> the second one')
    expect(withPersonWords(merge, [m], to)).toContain(ALSO)
  })

  // The re-review of e08bb4c3: an answer about #236 was pending when #254 got a send.
  it('an answer about another agent says what it answered, and is no go here', () => {
    const m = { text: 'Merge into main', replyTo: '#236 Space lag and late sound: merge it into main?' }
    const brief = 'The sidebar rows jump on hover. Fix it, merge main into your branch, then push the branch.'
    const out = withPersonWords(brief, [m], { agent: '#254' })
    expect(out).toBe(`${ALSO}\n> (in reply to: "${m.replyTo}")\n> Merge into main\n\n${brief}`)
    // To the agent it was about, it is their word.
    expect(withPersonWords('Land your branch now.', [m], { agent: '#236' })).toContain(
      `their words win:\n> (in reply to: "${m.replyTo}")\n> Merge into main`
    )
  })

  it('shows a long reply or a question block in one short line', () => {
    const block = 'Two things.\n```ask\n{"question": "Merge \\"Solo\\" (#116) into main?", "options": [{"label": "Yes"}]}\n```'
    expect(withPersonWords(merge, [{ text: 'the first one', replyTo: block }], to)).toContain(
      '> (in reply to: "Merge "Solo" (#116) into main?")\n> the first one'
    )
    const long = withPersonWords(merge, [{ text: 'the first one', replyTo: `**Header**\n\n${'spacing '.repeat(90)}` }], to)
    const line = long.split('\n').find((l) => l.includes('in reply to'))!
    expect(line).toContain('"Header spacing')
    expect(line.length).toBeLessThan(200)
  })

  it.each([
    ['actually no, cancel that'],
    ['no, landscape'],
    ['nah forget it']
  ])('a new agent never gets a lone "%s" without what it is about', (said) => {
    const order = 'add a quick dashboard to the landing'
    const brief = 'Rotate the keys.'
    const out = withPersonWords(brief, [order, said])
    expect(out).toContain(`> ${order}`)
    expect(out.indexOf(`> ${said}`)).toBeGreaterThan(out.indexOf(`> ${order}`))
    expect(leftOutNote([order, said], brief)).toBe('')
  })

  it('a lone take-back stays with the Conductor, which is told so', () => {
    expect(withPersonWords('Rotate the keys.', ['actually no, cancel that'])).toBe('Rotate the keys.')
    expect(leftOutNote(['actually no, cancel that'], 'Rotate the keys.')).toContain('"actually no, cancel that"')
  })

  it("a new agent's note does not invite another job's words into it", () => {
    const note = leftOutNote(['fix the PDF totals', 'move the header left'], 'Fix the totals in the PDF export.')
    expect(note).toBe('')
    const other = leftOutNote(['move the header left', 'fix the PDF totals'], 'Fix the totals in the PDF export.')
    expect(other).toBe(
      ' Not given to this new agent, as it looks to be about other work: "move the header left". Pass it on only if it belongs to this job.'
    )
  })

  it.each(['how about making it blue?', 'why not make the logo bigger?', 'any chance to have it in German?', 'have the header blue?'])(
    'a request in the shape of a question goes along: %s',
    (said) => expect(withPersonWords('Rotate the keys.', [said], to)).toContain(`${ALSO}\n> ${said}`)
  )

  it('a new agent still gets an order its brief says in other words', () => {
    const said = 'the phone keeps eating what i type'
    expect(withPersonWords('Never lose text when a send fails on iOS.', [said])).toContain(`> ${said}`)
  })

  it('"right now" in a question is not a priority change; in an order it is', () => {
    expect(priorityChange(cpu)).toBeNull()
    expect(priorityChange('fix the login page right now')).toBe('right now')
    expect(priorityChange('can you do this first?')).toBe('do this first')
  })
})

describe('release work carries an acceptance check', () => {
  it('detects releases, deploys and submissions', () => {
    for (const t of ['cut rc16 for Ingenia test', 'deploy v8.13.16 to prod', 'submit 8.4.0 to the App Store', 'merge it into main'])
      expect(isReleaseWork(t), t).toBe(true)
    expect(isReleaseWork('rename the session')).toBe(false)
  })
})

const row = (key: string, text: string, at: string, kind = 'decision'): MemoryRow => ({
  key,
  kind,
  text,
  updatedAt: Date.parse(at)
})
const decisions: MemoryRow[] = [
  row(
    'discovery-harvester-covers',
    'Pung on grey Discovery cards (Harvester creators had no video covers): chose "Fetch covers on demand, list only creators with covers until then".',
    '2026-12-07'
  ),
  row(
    'discovery-show-all-harvester-covers-on-demand',
    'Pung: Creator Discovery shows ALL Harvester creators; covers load ON DEMAND. No cover gate in the search list.',
    '2026-12-10'
  ),
  row('dev-smp-key-separate', 'never put a prod secret on the Hetzner dev box', '2026-12-03')
]

describe('saved decisions on the topic', () => {
  it('lists the matching decisions newest first, with dates', () => {
    const out = decisionsOnTopic(decisions, 'Fix the Harvester creators covers in Discovery')
    expect(out).toContain('2026-12-10 discovery-show-all-harvester-covers-on-demand')
    expect(out.indexOf('2026-12-10')).toBeLessThan(out.indexOf('2026-12-07'))
    expect(out).not.toContain('dev-smp-key')
  })

  it('names the older decision a new one overlaps (the cover-gate contradiction)', () => {
    const near = overlappingDecisions(
      decisions.slice(0, 1),
      'discovery-show-all-harvester',
      'Creator Discovery shows ALL Harvester creators, covers load on demand'
    )
    expect(near.map((r) => r.key)).toEqual(['discovery-harvester-covers'])
  })

  it('stays silent for an unrelated topic', () => {
    expect(decisionsOnTopic(decisions, 'rename the sidebar')).toBe('')
  })
})

describe('claims without verification', () => {
  const said =
    "#222 (the TikTok video fix) is done. It's on main as 4d40f5c68 and deployed to manager.wepush.com. I couldn't read git for it myself."
  it('finds the unchecked done claim', () => {
    expect(claimsIn(said).map((c) => c.ref)).toEqual(['#222'])
  })
  it('does not flag hedged or negative sentences', () => {
    expect(claimsIn("#222 isn't done yet. #109 says the fix is live, per its own word.")).toEqual([])
    expect(claimsIn('The fix is on main as abc123 once #217 merges.')).toEqual([])
    expect(claimsIn('**#123 (WD-231) is still working.** It runs the numbers.')).toEqual([])
    expect(claimsIn('WD-255 (reference videos) is partly live and partly open.')).toEqual([])
    expect(claimsIn('The security audit (#133) is almost finished: 8 of its 9 parts are done.')).toEqual([])
  })
  it('asks Main to verify, and is silent once conductor_verify ran for that agent', () => {
    expect(unverifiedNote(said, new Set(), false)).toMatch(/CHECK YOUR LAST MESSAGE[\s\S]*#222/)
    expect(unverifiedNote(said, new Set(['#222']), true)).toBe('')
  })
})

describe("Main's prompt", () => {
  it('carries the follow-the-person rules and keeps the safety rules', () => {
    expect(JUDGEMENT_PROMPT).toContain('Do what the person said, in their order')
    expect(JUDGEMENT_PROMPT).toContain('acceptance check')
    expect(JUDGEMENT_PROMPT).toContain('"not verified"')
    const p = conductorPrompt('confirm')
    expect(p).toContain('production release')
    expect(p).toContain('Never pick an option')
  })
})

describe('tool names never reach the person (2026-12-11)', () => {
  it('rewrites a tool name, in code formatting or not', async () => {
    const { plainToolWords, toolNameNote } = await import('./claim-check')
    const said = '`conductor_verify` says #109 is done. See conductor_inspect_session and conductor_other_thing.'
    const out = plainToolWords(said)
    expect(out).not.toMatch(/conductor_/)
    expect(out).toContain('the done check says #109 is done')
    expect(toolNameNote(said)).toContain('conductor_verify')
    expect(toolNameNote('I checked git: it is on main.')).toBe('')
  })

  it('the prompt and the finish instructions show no tool name as example wording to the person', async () => {
    const { CHECK_BEFORE_REPORTING } = await import('./finish-audit')
    expect(CHECK_BEFORE_REPORTING).not.toMatch(/Checked: [^"]*conductor_/)
    expect(JUDGEMENT_PROMPT).toContain('Never write a tool name')
  })
})
