import { describe, expect, it } from 'vitest'
import { conductorPrompt, judgementPrompt } from './conductor'
import { MAIN_ORDER_NOTE, delegatedOnlyNote, mainOrderOpen, unseenStateNote } from './act-now'
import { cantNote } from './do-it-yourself'
import { toolingNote } from './tooling-stuck'
import { relayOnlyNote } from './boss-gate'
import { mainContinueMessage } from './keep-until-done'
import { HELD_SPAWN_RULE, startHeldHint } from './held-spawn'
import { ALSO_WROTE, leftOutNote, withPersonWords } from './person-words'
import { weakRefusal } from './route-match'
import { GLOBAL_SCOPE, rulesSection } from './conductor-rules'
import { HAND_OVER_NOTE, WHO_BUILDS_RULE, editReminder, editedFile, handOverIn, onlyHandsOver } from './who-builds'

const said = "I told #240 to push the fix. I'll come back to you when it reports."

describe('a Conductor builds nothing itself', () => {
  it.each([false, true])('one limit, said once, selfAnswer %s', (selfAnswer) => {
    const p = conductorPrompt('auto', { selfAnswer })
    expect(p.split('You build nothing here').length).toBe(2)
    expect(p).not.toContain('Do not do heavy work here')
    for (const w of ['one small edit', 'a one-line fix', 'a quick look-up', 'git, pictures, reports']) expect(WHO_BUILDS_RULE).toContain(w)
    for (const w of ['statistics', 'a design', 'a build', 'a test run', 'a long search', 'in the same turn', 'who has it']) expect(WHO_BUILDS_RULE).toContain(w)
    expect(WHO_BUILDS_RULE).toMatch(/bigger halfway, stop and hand over .* where the changes are/)
    expect(WHO_BUILDS_RULE).toMatch(/held or refused: say so, never build it yourself/)
  })
  it("the person's own rule wins, stricter or looser", () => {
    expect(WHO_BUILDS_RULE).toMatch(/Unless a rule of your person sets another limit \(theirs wins/)
    const rule = 'Every change to a project, even a small one, goes to an agent.'
    const rules = rulesSection(
      [{ id: 'r', scope: GLOBAL_SCOPE, text: rule, enabled: true, position: 0, createdAt: 0 } as never], 'w', 'P'
    )
    expect(rules).toContain(rule)
    expect(rules).toContain("come before Superagent's defaults")
  })
  it.each([
    ['the principles', judgementPrompt(false)],
    ['the principles, answers on', judgementPrompt(true)],
    ['an order onto main', MAIN_ORDER_NOTE],
    ['told an agent and waited', delegatedOnlyNote(said, [], true)],
    ['not live yet', unseenStateNote("It isn't live yet.", [])],
    ['an agent that cannot', cantNote(["I can't do that."])],
    ['an agent stuck on a tool', toolingNote('zsh: command not found: gh')],
    ['only relayed', relayOnlyNote('It waits for something.', [], true)],
    ['until done', mainContinueMessage('left', 1)]
  ])('no text tells it to do the work itself: %s', (_, t) => {
    expect(t).not.toBe('')
    expect(t).not.toMatch(/\b(?:do|run|take|build|fix) (?:it|(?:the|that|this) (?:\w+ ){0,2}(?:step|push|fix|job|work)) yourself\b/i)
  })
  it('landing a finished commit stays its own job, repairing it does not', () => {
    expect(MAIN_ORDER_NOTE).toContain('land its finished commit')
    expect(MAIN_ORDER_NOTE).toMatch(/a conflict, or a fix that is not built yet, goes to the agent/)
  })
  it('a held or refused spawn is no reason to build', () => {
    for (const t of [HELD_SPAWN_RULE, startHeldHint('ticket 7'), weakRefusal([], 0)]) expect(t).toMatch(/(?:never|or) do (?:its|the) work yourself/i)
  })
})

describe('"dont do it yourself"', () => {
  it.each([
    'dont do it yourself', "don't do it yourself!", 'do not build this yourself', 'stop doing everything yourself',
    'why are you building it yourself?', 'let an agent do it', 'give it to an agent', 'never fix things yourself',
    "why don't you let an agent do it?", 'why dont u give it to an agent', 'ok let agents do it', 'let #840 do it', 'let WD-431 fix it',
    'use an agent for this', 'you should not do it yourself', "you shouldn't build that yourself", 'the header is broken dont do it yourself',
    'stop. let an agent do it', 'have another agent fix it', 'i said let an agent do it',
    'lets have an agent do it', "let's use an agent for this", 'i want an agent to do it', 'an agent should do it', 'use an agent', 'use an agent to fix this',
    'dont   do\tit  yourself', 'dont do the release yourself'
  ])('hands over: %s', (t) => expect(handOverIn(t)).toBe(true))
  it.each([
    'do it yourself', "why don't you do it yourself?", "don't ask me, do it yourself", 'dont ask me do it yourself',
    'Do this yourself, no agent', 'did you let an agent fix it?', "don't merge yet", '> dont do it yourself\nok, go on',
    '[Superagent] dont do it yourself',
    "don't let an agent do it", 'dont let an agent do it, do it yourself', 'do it yourself, dont give it to an agent', 'do not give it to an agent',
    'never let agents do it', 'stop, no need to let an agent do it', 'please dont use an agent for this', "why don't you do it, not an agent",
    'dont do that do it yourself', 'add a button that says let an agent do it', 'add a button that says dont do it yourself',
    'the text "dont do it yourself" is too long', 'change “let an agent do it” to “start”', 'let #840 finish first', 'send this to the agent',
    'use agents instead of apps', 'use agents as the title', 'use an agent icon for this row', 'use agents instead', 'i dont want an agent to do it',
    'an agent should make the card red', 'should an agent do it?'
  ])('does not: %s', (t) => expect(handOverIn(t)).toBe(false))
  it('is no push on an earlier order to merge', () => {
    const earlier = [{ text: 'just merge directly to main!!!!', at: 0 }]
    expect(mainOrderOpen('fix it now', earlier, 1000)).toBe(true)
    expect(mainOrderOpen('dont do it yourself', earlier, 1000)).toBe(false)
    expect(mainOrderOpen('you should not do it yourself', earlier, 1000)).toBe(false)
    expect(mainOrderOpen('merge directly to main, dont give it to an agent', [], 1000)).toBe(true)
  })
  it.each([
    ['dont do it yourself', 'bare'], ['ok, dont do it yourself!! let an agent do it please', 'bare'], ['stop doing everything yourself', 'bare'],
    ['use an agent for this', 'bare'], ['an agent should do it', 'bare'], ["don't build the login page yourself", 'limit'],
    ['dont do anything on prod yourself', 'limit'], ['dont do the release yourself', 'limit'], ['dont edit the ticket yourself', 'limit'],
    ['dont do it yourself, dont do the release yourself', 'limit'], ['dont do it yourself, and make the header blue', null],
    ['let an agent fix the header', null], ['let an agent build it and test it on the phone', null], ['do it yourself', null], ["don't let an agent do it", null]
  ])('says only that: %s = %s', (t, only) => expect(onlyHandsOver(t)).toBe(only))
  it("a limit on a named thing reaches the agent, never as its order, nor in an order's place", () => {
    const brief = 'Build the invoice export and its totals.'
    for (const to of [{}, { agent: '#254' }])
      for (const m of ['dont do anything on prod yourself', 'dont do the release yourself', 'dont edit the ticket yourself', 'dont build the invoice export yourself']) {
        expect(withPersonWords(brief, [m], to), m).toBe(`${ALSO_WROTE}\n> ${m}\n\n${brief}`)
        const both = withPersonWords(brief, ['make the header blue', m], to)
        expect(both).toContain('> make the header blue')
        expect(both.slice(both.indexOf(ALSO_WROTE))).toContain(`> ${m}`)
        expect(leftOutNote([m], brief, to)).toBe('')
      }
  })
  it('is never an order to the agent that gets the work, and the words around it are', () => {
    const brief = 'Build the invoice export and its totals.'
    for (const to of [{}, { agent: '#254' }]) {
      expect(withPersonWords(brief, ['dont do it yourself'], to)).toBe(brief)
      expect(withPersonWords(brief, ['add totals per month', 'stop doing it yourself'], to)).not.toMatch(/yourself|PRIORITY/)
      expect(withPersonWords(brief, ['add totals per month', 'stop doing it yourself'], to)).toContain('> add totals per month')
      expect(withPersonWords(brief, ['let an agent fix the header'], to)).toContain('> let an agent fix the header')
    }
  })
  it('the note: this turn, where the changes are, never twice', () => {
    expect(HAND_OVER_NOTE).toMatch(/in THIS turn/)
    expect(HAND_OVER_NOTE).toMatch(/where your changes are/)
    expect(HAND_OVER_NOTE).toMatch(/do not send it twice/)
  })
})

describe('no message can hold the app up', () => {
  const say = 'dont do it yourself\n'
  const long = (unit: string, end = ' foo'): string => unit.repeat(400).slice(0, 400 - end.length) + end
  const units = [' ', '\t', '\n', '\u00a0', '-', '.', ' .', '- ', '"', '" ', '`', '| ', 'you ', 'please ', 'no ', 'it ', 'i said ', 'i ', 'why not you ', 'can you ', 'stop ', 'stop you ', 'dont do ', 'dont do it ', 'do not ', 'let ', 'let an agent ', 'use an agent ', 'and ', ' and', "don't ", 'a', '#1', 'ab-1 ', '🙂', 'é ']
  const fast = (text: string): number => {
    let best = Infinity
    for (let i = 0; i < 5; i++) {
      const t = performance.now()
      onlyHandsOver(text)
      best = Math.min(best, performance.now() - t)
    }
    return best
  }
  it('60 spaces in a pasted table', () => {
    expect(fast(`${say}|${' '.repeat(60)}| foo`)).toBeLessThan(20)
  })
  it.each(units)('up to 400 characters of %j', (u) => {
    for (const t of [long(u), say + long(u).slice(say.length), `dont do it yourself ${long(u).slice(20)}`, `dont do ${long(u, ' yourself').slice(8)}`]) {
      expect(t.length).toBeLessThanOrEqual(400)
      expect(fast(t), JSON.stringify(t.slice(0, 60))).toBeLessThan(20)
    }
  })
})

describe('the reminder after several edits', () => {
  it('counts project files only', () => {
    expect(editedFile('Edit', { file_path: '/p/src/a.ts' })).toBe('/p/src/a.ts')
    expect(editedFile('NotebookEdit', { notebook_path: '/p/a.ipynb' })).toBe('/p/a.ipynb')
    expect(editedFile('Read', { file_path: '/p/src/a.ts' })).toBeNull()
    for (const f of ['/p/.superagent/plan.md', '/Users/x/.claude/projects/m.md', '/tmp/x.js', '/private/tmp/x.js']) expect(editedFile('Write', { file_path: f })).toBeNull()
  })
  it('names the files, lets a small fix finish, never sends twice', () => {
    const t = editReminder(['/p/a.ts', '/p/a.ts', '/p/b.ts'])
    expect(t).toContain('3 file edits')
    expect(t).toContain('(/p/a.ts, /p/b.ts)')
    expect(t).toMatch(/If your person's rules allow one small edit and this is still it, finish it/)
    expect(t).toMatch(/do not send it twice/)
  })
})
