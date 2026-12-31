import { describe, expect, it } from 'vitest'
import { pendingFromEvents, rowsWithAnswers } from '../main/pending-person-messages'
import { forbidsStep, isAgent, isBareGo, withRelayed } from './answered-by'
import { guardBrief, guardSend, personMessages } from './conductor-guard'
import { sameBrief } from './held-spawn'
import { ALSO_WROTE, leftOutNote, pickPersonWords, sortPersonWords, withPersonWords } from './person-words'

type Row = { kind: string; text?: string; replyTo?: { text: string }; from?: string; ok?: boolean }
const turn = (...rows: Row[]) => pendingFromEvents(rows.map((r, i) => ({ data: JSON.stringify(r), ts: i + 1 })))
const main = (text: string): Row => ({ kind: 'assistant', text })
const said = (text: string, replyTo?: string): Row => ({ kind: 'user', text, ...(replyTo ? { replyTo: { text: replyTo } } : {}) })
const ask = (question: string, options: string[], more: object = {}): Row =>
  main(`Some words.\n\n\`\`\`ask\n${JSON.stringify({ question, multiple: false, ...more, options: options.map((label) => ({ label })) })}\n\`\`\``)
const q819 = '#819 Finish the Inbox app: merge the one exact commit into main?'
const merge = ['Merge into main', 'Not yet']
const watch = 'X1 to X3 are settled in the Inbox and Watch review. Merge origin/main into your own branch. Nothing onto main, no release.'
const to = { agent: '#796 #796' }

/** For another agent: passed as no go; for a new one: not at all; for its own: their word. */
const onlyFor = (messages: ReturnType<typeof turn>, text: string, agent = '#819'): void => {
  const other = withPersonWords(watch, messages, to)
  expect(other).not.toContain('their words win')
  expect(other.startsWith(ALSO_WROTE)).toBe(true)
  expect(other).toContain(`> ${text}\n> (This was said to ${agent}, not to you)`)
  expect(withPersonWords(watch, messages)).toBe(watch)
  expect(leftOutNote(messages, watch)).toContain(`"${text}"`)
  expect(pickPersonWords(messages, 'Join main now.', { agent })).toEqual([text])
}

describe('a pick belongs to the agent whose question it answered (2026-12-31)', () => {
  it.each([
    ['on the newest question, stored without a quote', turn(ask(q819, merge, { agent: 819 }), said('Merge into main'))],
    ['on an older question, quoted', turn(ask(q819, merge, { agent: 819 }), main('Working on it.'), said('Merge into main', q819))],
    ['named by the question only', turn(ask(q819, merge), said('Merge into main'))],
    ['from the phone, after more words of Main', turn(ask(q819, merge, { agent: 819 }), main('Looking.'), said('Merge into main'))],
    ['after another pick with the same button', turn(ask('#756 Agents: merge into main?', merge, { agent: 756 }), said('Merge into main'), ask(q819, merge, { agent: 819 }), said('Merge into main')).slice(1)]
  ])('%s', (_n, messages) => onlyFor(messages, 'Merge into main'))

  it('the same button under two open questions, not quoted: no go for anyone', () => {
    const m = turn(ask('#756 Agents: merge into main?', merge), ask(q819, merge), main('Looking.'), said('Merge into main'))
    for (const agent of ['#756', '#819', '#796']) expect(sortPersonWords(m, watch, { agent }).also).toHaveLength(1)
  })

  it('a question that names no agent: a merge is passed as no go, a plain choice about this work still wins', () => {
    const live = turn(ask('Put the start and end time per day live on the web?', ['Yes, merge and deploy web', 'Not yet']), said('Yes, merge and deploy web'))
    const brief = 'Show the start and end time on the iPhone too.'
    for (const t of [{ agent: '#167' }, {}]) expect(sortPersonWords(live, brief, t)).toMatchObject({ own: [], also: [{ text: 'Yes, merge and deploy web' }] })
    const look = turn(ask('Which header spacing?', ['Compact', 'Wide']), said('Compact'))
    expect(pickPersonWords(look, 'Set the header spacing.', to)).toEqual(['Compact'])
    expect(pickPersonWords(look, 'Set the header spacing.')).toEqual(['Compact'])
  })
})

describe('a bare go in words is read the same way', () => {
  it.each(['merge it', 'Yes, merge it into main now please', 'release it', 'yes do it', 'ok push it to main'])('%s', (text) => {
    onlyFor(turn(ask(q819, merge, { agent: 819 }), said(text)), text)
    onlyFor(turn(main('#819 Inbox is ready. Shall I merge it into main?'), said(text)), text)
    onlyFor(turn(main('Two are still running.'), said(text, q819)), text)
  })
  it('one that names its agent', () => onlyFor(turn(main('#796 and #819 are ready.'), said('merge 819 into main')), 'merge 819 into main'))
  it('a brief that forbids the step is not overruled by a go nobody can place', () => {
    const m = turn(said('merge it to main'))
    expect(sortPersonWords(m, watch, to)).toMatchObject({ own: [], also: [{ text: 'merge it to main' }] })
    expect(pickPersonWords(m, 'Merge to main now, the checks are green.', to)).toEqual(['merge it to main'])
  })
  it('knows a go from an order with a subject', () => {
    for (const t of ['merge it', 'yes, merge both', 'go ahead', 'Merge into main']) expect(isBareGo(t), t).toBe(true)
    // What it is about, unless the question asked just that.
    for (const t of ['yes, release a beta', 'ok push it to testflight']) {
      expect(isBareGo(t), t).toBe(false)
      expect(isBareGo(t, '#819 is on main. Release a beta to TestFlight with it?'), t).toBe(true)
    }
    for (const t of ['Release a beta', 'push to testflight please', 'release 2.1.38-beta.15 now', 'merge everything', 'merge the header fix', 'do not merge it', 'merge it?', 'stop', 'please thanks']) expect(isBareGo(t), t).toBe(false)
    expect(forbidsStep('Merge origin/main into your branch and push it.')).toBe(false)
    expect(isAgent('#79', '#796 WD-231')).toBe(false)
    expect(isAgent('#231', '#796 WD-231', true)).toBe(true)
    expect(isAgent('#231', '#796 WD-231')).toBe(false)
  })
})

describe('real orders still go along whole', () => {
  it('an order in the same turn as a pick keeps its place, and never vanishes', () => {
    const m = turn(ask(q819, merge, { agent: 819 }), said('Merge into main'), said('the Watch review text is too small'), said('and be careful please'))
    const s = sortPersonWords(m, watch, to)
    expect(s.own.map((x) => x.text)).toEqual(['the Watch review text is too small'])
    expect(s.also.map((x) => x.text)).toEqual(['Merge into main', 'and be careful please'])
    expect(s.out).toEqual([])
  })
  it('an answer with more than a go in it is not tied away', () => {
    const m = turn(ask(q819, merge, { agent: 819 }), said('merge it, and make the Watch review text bigger'))
    expect(pickPersonWords(m, watch, to)).toEqual(['merge it, and make the Watch review text bigger'])
  })
  it('an order that says what it wants is not tied to the agent Main just mentioned', () => {
    const m = turn(main('#819 is done.'), said('release a beta please'))
    expect(m[0].answers).toBeUndefined()
    expect(pickPersonWords(m, 'ROLE: release hand. Cut the beta.')).toEqual(['release a beta please'])
  })
  it('a take-back of a pick never brings the pick to a new agent', () => {
    const m = turn(ask(q819, merge, { agent: 819 }), said('Merge into main'), said('actually no, cancel that'))
    expect(withPersonWords('Rotate the keys.', m)).toBe('Rotate the keys.')
  })
})

it('a held brief keeps the pick marked as no go, and is still known as the same brief', () => {
  const brief = 'Check the Watch guard again and write the findings into the review file of this project, with one line for each point that is still open.'
  const held = withPersonWords(brief, turn(ask(q819, merge, { agent: 819 }), said('Merge into main')), to)
  expect(held).toContain('not to you')
  expect(sameBrief(held, brief)).toBe(true)
})

it('relayed words count for a message that is nothing else, written before', () => {
  const r = [{ quote: 'the second one', agent: '#819', question: 'Which?', at: 5 }]
  const [a, b, c] = withRelayed([{ text: 'The second one.', at: 4 }, { text: 'the second one', at: 6 }, { text: 'the second one, and stop #796', at: 4 }], r) as { answers?: unknown }[]
  expect(a.answers).toEqual({ agent: '#819', question: 'Which?', binds: true })
  expect(b.answers).toBeUndefined()
  expect(c.answers).toBeUndefined()
})

it('a malformed ask block never loses the message', () => {
  const m = turn(main('```ask\n{"question":"Merge?","options":[null]}\n```'), said('merge the header fix'))
  expect(m.map((x) => x.text)).toEqual(['merge the header fix'])
})

describe('the send guard counts a go only for the agent it was given to', () => {
  const brief = 'The review passed. Now merge your branch into main.'
  const guard = (rows: Row[], ref: string | undefined, text = brief) => {
    const events = rowsWithAnswers(rows.map((r, i) => ({ data: JSON.stringify(r), ts: i + 1 }))).flatMap(({ d, answers }) =>
      d.kind === 'user' ? [{ text: d.text!, replyTo: d.replyTo, answers }] : []
    )
    const all = personMessages(events)
    const r = guardSend(text, events, ref).verdict
    // Never looser than the check it stands on.
    if (r.ok) expect(guardBrief(text, all.join('\n'), all).ok).toBe(true)
    return r
  }
  it.each([
    ['a pick', [ask(q819, merge, { agent: 819 }), said('Merge into main')]],
    ['a quoted pick', [ask(q819, merge), main('Working.'), said('Merge into main', q819)]],
    ['a bare go', [ask(q819, merge), said('yes, merge it')]],
    ['a bare go to a question in words', [main('#819 Inbox passed. Merge #819 into main?'), said('yes, merge it')]],
    ['a quoted go', [main('Two run.'), said('merge it please', q819)]]
  ])('%s: refused for another and a new agent, passed for its own', (_n, rows) => {
    for (const ref of ['#796 #796', undefined]) {
      const r = guard(rows, ref)
      expect(r.ok).toBe(false)
      expect(!r.ok && r.why).toContain("answered #819's question and is a go for #819 only")
    }
    expect(guard(rows, '#819 #819').ok).toBe(true)
  })

  it.each([
    ['an order of their own', [ask(q819, merge), said('Merge into main'), said('and merge the watch app too')]],
    ['an order that names an agent', [main('#819 and #796 are ready.'), said('merge 796 into main')]],
    ['an order that says what it wants', [main('Shall #819 wait?'), said('merge everything to main')]],
    ['a go after a report, not a question', [main('All pushed. #819 is still running.'), said('merge it')]],
    ['a pick on a question that names no agent', [ask('Merge the watch app into main?', merge), said('Merge into main')]],
    ['a pick for several, with one number on the question', [ask('Four fixes: merge and deploy all four?', ['Merge + deploy all four', 'No'], { agent: 819 }), said('Merge + deploy all four')]],
    ['a pick on a question that names this agent too', [ask('#819 Inbox, with the Watch app (#796): merge into main?', merge, { agent: 819 }), said('Merge into main')]]
  ])('counts as before: %s', (_n, rows) => expect(guard(rows, '#796 #796').ok).toBe(true))

  it('a ticket key is no one agent: the brief that does that ticket has the go', () => {
    const rows = [ask('WD-583 VAT wording: put the fix live?', ['Yes, deploy it', 'No']), said('Yes, deploy it')]
    expect(guard(rows, '#362', 'WD-583: deploy it now.').ok).toBe(true)
    expect(guard(rows, '#362', 'The header is ready: deploy it now.').ok).toBe(false)
  })

  it('what was refused stays refused: a go for another version', () => {
    const rows = [ask('#5 Phone: submit it?', ['Release 1.0.5', 'No'], { agent: 5 }), said('Release 1.0.5'), said('ship the beta notes')]
    expect(guard(rows, '#796', 'Release 1.0.6 to everyone.').ok).toBe(false)
  })

  it('a pick for several goes along without "no go for you"', () => {
    const m = turn(ask('Four fixes: merge and deploy all four?', ['Merge + deploy all four', 'No'], { agent: 819 }), said('Merge + deploy all four'))
    const out = withPersonWords('Merge the iPhone menu fix and deploy it.', m, to)
    expect(out.startsWith(ALSO_WROTE)).toBe(true)
    expect(out).not.toContain('not to you')
  })
})

// The review of 34628368 (#847): real gos refused, and two that reached the wrong agent.
describe('whose go it is, case by case', () => {
  const q756 = '#756 Agents page: merge into main?'
  const two = [ask(q756, merge, { agent: 756 }), ask(q819, merge, { agent: 819 })]
  const own = 'The review passed. Now merge your branch into main.'
  const read = (rows: Row[], closed?: (question: string) => number | undefined) =>
    rowsWithAnswers(rows.map((r, i) => ({ data: JSON.stringify(r), ts: i + 1 })), closed && ((spec) => closed(spec.question ?? '')))
      .flatMap(({ d, at, answers }) => (d.kind === 'user' ? [{ text: d.text!, at, replyTo: d.replyTo, answers }] : []))
  const passes = (said: ReturnType<typeof read>, ref: string | undefined, text = own): boolean => {
    const all = personMessages(said)
    const ok = guardSend(text, said, ref).verdict.ok
    if (ok) expect(guardBrief(text, all.join('\n'), all).ok).toBe(true)
    return ok
  }

  describe('1: another agent carries the step out', () => {
    const go = read([ask('#819 Inbox: merge into main and release a beta with it?', ['Merge it, into this beta', 'Not yet'], { agent: 819 }), said('Merge it, into this beta')])
    it.each([
      'The person gave the go for #819: merge it into main.',
      "Merge #819's branch (16fb3922) into main.",
      '#819 Inbox passed its review and has the go. Then cut a beta.',
      'The person just picked:\n\n> Merge it, into this beta\n\nThat is the go to merge 16fb3922, and not #819\'s newer work.\n\n1. Merge it into main.\n2. Then cut the beta.'
    ])('passes, to an agent and to a new one: %s', (text) => {
      for (const ref of ['#900 #900', undefined]) expect(passes(go, ref, text)).toBe(true)
    })
    it.each([
      '#819 is on main now. Merge your branch into main.',
      'The person gave the go for #819. Your branch passed. Merge it into main.',
      'As with #819: merge #796 into main.',
      'Merge #819 into main, and #796 with it.',
      'After #819 landed, merge it into main.',
      '#819 is already on main. Merge it into main.',
      'The person gave the go for #819. Merge branch watch-app into main.',
      'The person gave the go for #8191: merge it into main.',
      'The review passed. Merge it into main.'
    ])('widens nothing: %s', (text) => {
      for (const ref of ['#796 #796', undefined]) expect(passes(go, ref, text)).toBe(false)
    })
    it('a ticket key counts as a whole word only', () => {
      const key = read([ask('WD-23 VAT: merge into main?', merge), said('Merge into main')])
      expect(passes(key, '#362 #362', 'The go for WD-23: merge it into main.')).toBe(true)
      expect(passes(key, '#362 #362', 'The go for WD-231: merge it into main.')).toBe(false)
    })
  })

  it.each(['yes both', 'yes, merge both', 'yes merge them all', 'yes merge everything', 'merge them both', 'ship them', 'merge these'])(
    '2: "%s" is for every agent that waits, and for no other',
    (t) => {
      const m = turn(...two, said(t))
      for (const agent of ['#756', '#819']) expect(sortPersonWords(m, own, { agent }).own, agent).toHaveLength(1)
      expect(withPersonWords(own, m, { agent: '#900' })).toContain('(This was said to #756 and #819, not to you)')
      if (t === 'yes both' || t === 'ship them') return // no merge in the words themselves: refused on main too
      for (const ref of ['#756 #756', '#819 #819']) expect(passes(read([...two, said(t)]), ref)).toBe(true)
      expect(passes(read([...two, said(t)]), '#900 #900')).toBe(false)
    }
  )
  it('2: "both" with three waiting is nobody’s until the person says which', () => {
    const rows = [ask('#7 Icons: merge into main?', merge), ...two, said('yes, merge both')]
    for (const ref of ['#7', '#756', '#819']) expect(passes(read(rows), ref)).toBe(false)
  })
  it.each(['yes release a beta', 'ok push it to testflight'])('2: "%s" after a merge question is an order, not its answer', (t) => {
    const cut = t.includes('beta') ? 'Cut a beta from main.' : 'Upload it to TestFlight.'
    for (const ref of ['#900 #900', undefined]) expect(passes(read([ask(q819, merge, { agent: 819 }), said(t)]), ref, cut)).toBe(true)
    // The question asked just that: its answer.
    const asked = read([ask('#819 is on main. Release a beta to TestFlight with it?', ['Yes', 'No'], { agent: 819 }), said(t)])
    expect(passes(asked, '#900 #900', cut)).toBe(false)
    expect(passes(asked, '#819 #819', cut)).toBe(true)
  })

  it('3: words relayed to two agents are a go for both', () => {
    const said3 = read([main('Two are ready.'), said('merge it')])
    const relays = ['#819', '#756'].map((agent, i) => ({ quote: 'merge it', agent, question: `${agent}: merge?`, at: 10 + i }))
    const out = withRelayed(said3, relays)
    const words = out.map(({ text, answers }) => ({ text, answers }))
    for (const ref of ['#819 #819', '#756 #756']) expect(passes(out, ref)).toBe(true)
    expect(passes(out, '#900 #900')).toBe(false)
    expect(withPersonWords(own, words, { agent: '#819' })).toContain('their words win')
  })
  it('3: an order of its own stays an order when it was relayed', () => {
    const out = withRelayed(read([said('release a beta please')]), [{ quote: 'release a beta please', agent: '#819', question: 'Merge?', at: 9 }])
    expect(passes(out, '#900 #900', 'Cut a beta from main.')).toBe(true)
  })

  it('4: a go for agent #231 is none for the agent on ticket WD-231', () => {
    const rows = [ask('#231 Sidebar: merge into main?', merge, { agent: 231 }), said('Merge into main')]
    expect(passes(read(rows), '#362 WD-231 (#362)')).toBe(false)
    expect(withPersonWords(own, turn(...rows), { agent: '#362 WD-231 (#362)' })).toContain('(This was said to #231, not to you)')
    expect(passes(read(rows), '#231 #231')).toBe(true)
    // A number the person typed may be either.
    expect(sortPersonWords(turn(said('merge 231')), own, { agent: '#362 WD-231 (#362)' }).own).toHaveLength(1)
  })

  it('5: a go typed again never moves to an older question', () => {
    for (const again of ['Merge into main', 'merge into main', 'merge it']) {
      const rows = [...two, said('Merge into main'), said(again)]
      expect(passes(read(rows), '#756 #756'), again).toBe(false)
      expect(passes(read(rows), '#819 #819'), again).toBe(true)
      expect(sortPersonWords(turn(...rows), own, { agent: '#756' }).own).toEqual([])
      const later = [...two, said('Merge into main'), main('Working on it.'), said(again)]
      expect(passes(read(later), '#756 #756'), again).toBe(false)
    }
  })
  it.each(['merge to main please', 'just merge this to main please', 'yeah you can merge everything'])(
    'an order with no question before it counts as before, whatever still waits: %s',
    (t) => {
      const rows = [...two, said('looks odd on my phone'), main('Fixed on its branch.'), said(t)]
      for (const ref of ['#124 #124', '#756 #756', undefined]) expect(passes(read(rows), ref)).toBe(true)
    }
  )
  it('2: an old question nobody answered does not make "both" unclear', () => {
    const rows = [ask('#7 Icons: merge into main?', merge), said('the logo is too small'), ...two, said('yes, merge both')]
    for (const ref of ['#756', '#819']) expect(passes(read(rows), ref)).toBe(true)
    expect(passes(read(rows), '#7')).toBe(false)
  })
  it('2: "yes to all" does not answer the questions of days ago', () => {
    const at = [0, 1, 90 * 3600_000, 90 * 3600_000 + 1]
    const [, last] = pendingFromEvents([two[0], said('looks odd'), two[1], said('yes to all')].map((r, i) => ({ data: JSON.stringify(r), ts: at[i] })))
    expect(last.answers).toMatchObject({ agent: '#819' })
    expect(last.answers?.also).toBeUndefined()
  })
  it('5: a question answered on its own card is closed here too', () => {
    const rows = [...two, main('Looking.'), said('Merge into main')]
    expect(read(rows)[0].answers).toMatchObject({ agent: null, unclear: true })
    // #756 was answered on its card before the person wrote, so only #819 can be meant.
    expect(read(rows, (q) => (q === q756 ? 2 : undefined))[0].answers).toMatchObject({ agent: '#819', binds: true })
    // Closed afterwards, by this very answer: it was open then.
    expect(read(rows, (q) => (q === q756 ? 9 : undefined))[0].answers).toMatchObject({ unclear: true })
  })
  it('two questions in one message with the same button: nobody’s', () => {
    const both = main([two[0].text, two[1].text].join('\n'))
    const rows = [both, said('Merge into main')]
    for (const ref of ['#756 #756', '#819 #819', '#900 #900', undefined]) expect(passes(read(rows), ref)).toBe(false)
    expect(guardSend(own, read(rows), '#756 #756').verdict).toMatchObject({ why: expect.stringContaining('ask the person which one they mean') })
    expect(withPersonWords(own, turn(...rows), { agent: '#756' })).toContain("(It is not clear whose question this answered: nobody's go)")
    expect(passes(read([both, said('Merge into main', q756)]), '#756 #756')).toBe(true)
  })

  it('a button that names another agent is a go for that one', () => {
    const rows = [ask('#819 Inbox and the Agents page clash: which one?', ['Merge #819 into main', 'Merge #756 into main instead'], { agent: 819 }), said('Merge #756 into main instead')]
    expect(passes(read(rows), '#756 #756')).toBe(true)
    expect(passes(read(rows), '#819 #819')).toBe(false)
    const once = [ask(q819, ['Merge once #756 is in', 'Not yet'], { agent: 819 }), said('Merge once #756 is in')]
    expect(passes(read(once), '#819 #819')).toBe(true)
    expect(passes(read(once), '#756 #756')).toBe(false)
  })
  it('"all of the tests pass" in the question does not make it a question for several', () => {
    const rows = [ask('#819 Inbox: all of the tests pass. Merge into main?', merge, { agent: 819 }), said('Merge into main')]
    expect(passes(read(rows), '#900 #900')).toBe(false)
    expect(passes(read(rows), '#819 #819')).toBe(true)
  })
  it('a PR number the question spoke of is no agent', () => {
    expect(turn(ask('#819 Inbox: merge PR 132 into main?', merge, { agent: 819 }), said('merge 132'))[0].answers).toMatchObject({ agent: '#819', binds: true })
  })

  // The second look at d8abb595.
  describe('A: "them" reaches only questions about the same step', () => {
    const camp = '#756 Test campaigns: delete the three test campaigns now?'
    const del = ['Delete', 'Keep']
    const wins = (rows: Row[], agent: string): boolean => withPersonWords('Fix the header.', turn(...rows), { agent }).includes('their words win')
    it.each([
      ['another step', [ask(q819, merge, { agent: 819 }), ask(camp, del, { agent: 756 })], 'yes delete them'],
      ['another step, "all"', [ask(q819, merge, { agent: 819 }), ask(camp, del, { agent: 756 })], 'yes remove all'],
      ['a question that says "them" itself', [ask(q819, merge, { agent: 819 }), ask('#756 Five work apps: merge them into main?', ['Yes', 'No'], { agent: 756 })], 'yes merge them'],
      ['the other step only in the lead-in', [ask(q819, merge, { agent: 819 }), ask('#756 is merged. Delete the three test campaigns now?', del, { agent: 756 })], 'yes delete them'],
      ['yes to all, other subjects', [ask('#819 Inbox: which colour?', ['Red', 'Blue'], { agent: 819 }), ask(camp, del, { agent: 756 })], 'Yes to all']
    ])('%s', (_n, asks, text) => {
      expect(wins([...asks, said(text)], '#819')).toBe(false)
      expect(wins([...asks, said(text)], '#756')).toBe(true)
    })
    it('two questions in one message: only the one whose step the words name', () => {
      const both = main([ask(q819, merge, { agent: 819 }).text, ask(camp, del, { agent: 756 }).text].join('\n'))
      expect(wins([both, said('yes delete them')], '#819')).toBe(false)
      expect(wins([both, said('yes delete them')], '#756')).toBe(true)
      for (const agent of ['#819', '#756']) expect(wins([both, said('yes to all')], agent)).toBe(true)
    })
  })

  describe('B: a hidden [quiet] row is not Main’s newest message', () => {
    const beat = { kind: 'user', source: 'superagent', text: '[Superagent] heartbeat' }
    it.each(['Merge into main', 'merge it', 'yes merge it'])('%s', (t) => {
      const rows = [...two, beat, main('[quiet]'), said(t)]
      expect(passes(read(rows), '#819 #819')).toBe(true)
      expect(passes(read(rows), '#756 #756')).toBe(false)
    })
    it('a pick on Main’s own question', () => {
      const rows = [ask('#756 Agents: release a beta?', ['Release a beta', 'No'], { agent: 756 }), ask('Four changes are on main. Release a beta?', ['Release a beta', 'No']), beat, main('[quiet]'), said('Release a beta')]
      for (const ref of ['#900 #900', undefined]) expect(passes(read(rows), ref, 'Cut a beta from main.')).toBe(true)
    })
  })

  describe('C: typed words that match an old button are not its pick', () => {
    const old = ask(q756, ['Merge into main', 'Merge it', 'Not yet'], { agent: 756 })
    const logo = said('the logo is too small')
    it.each([
      ['asked in words', [old, logo, main('#124 fixed the logo. Merge #124 into main?')]],
      ['asked in words that name the old one too', [old, logo, main('#124 fixed the logo, on top of #756. Merge #124 into main?')]],
      ['asked in a block with other buttons', [old, logo, ask('#124 Logo: merge into main?', ['Yes, merge', 'Not yet'], { agent: 124 })]]
    ])('%s', (_n, rows) => {
      for (const t of ['merge into main', 'merge it']) {
        expect(passes(read([...rows, said(t)]), '#124 #124'), t).toBe(true)
        expect(passes(read([...rows, said(t)]), '#756 #756'), t).toBe(false)
        expect(sortPersonWords(turn(...rows, said(t)), own, { agent: '#756' }).own, t).toEqual([])
      }
    })
    it('another agent only spoken of, the old question still open: nobody’s', () => {
      const rows = [old, logo, main('#124 has fixed the logo on its branch.'), said('merge into main')]
      for (const ref of ['#124', '#756', '#900', undefined]) expect(passes(read(rows), ref)).toBe(false)
    })
    it.each(['#124 fixed the logo. Merge #124 into main?', '#124 has fixed the logo on its branch.'])('the old question answered long ago: about the agent just named, "%s"', (now) => {
      const rows = [old, said('Merge into main'), main('Done.'), { kind: 'turn_end', ok: true }, logo, main(now), said('merge into main')]
      expect(read(rows).at(-1)!.answers).toMatchObject({ agent: '#124' })
      expect(passes(read(rows), '#124')).toBe(true)
      expect(sortPersonWords(turn(...rows), own, { agent: '#756' }).own).toEqual([])
    })
    it('its own agent spoken of, or a quote: still that question’s', () => {
      for (const rows of [[old, main('#756 is still green.'), said('Merge into main')], [old, logo, main('#124 fixed it. Merge #124 into main?'), said('Merge into main', q756)]])
        expect([passes(read(rows), '#756'), passes(read(rows), '#124')]).toEqual([true, false])
    })
  })
})
