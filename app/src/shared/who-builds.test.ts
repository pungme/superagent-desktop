import { describe, expect, it } from 'vitest'
import { conductorPrompt, judgementPrompt } from './conductor'
import { MAIN_ORDER_NOTE, delegatedOnlyNote, mainOrderOpen, unseenStateNote } from './act-now'
import { cantNote } from './do-it-yourself'
import { HELD_SPAWN_RULE, startHeldHint } from './held-spawn'
import { weakRefusal } from './route-match'
import { GLOBAL_SCOPE, rulesSection } from './conductor-rules'
import { HAND_OVER_NOTE, WHO_BUILDS_RULE, editReminder, editedFile, handOverIn } from './who-builds'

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
    ['an agent that cannot', cantNote(["I can't do that."])]
  ])('no text tells it to do the work itself: %s', (_, t) => {
    expect(t).not.toBe('')
    expect(t).not.toMatch(/\b(?:do|run|build|fix) (?:it|(?:the|that|this) (?:\w+ )?(?:step|push|fix|job|work)) yourself\b/i)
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
    'why are you building it yourself?', 'let an agent do it', 'give it to an agent', 'never fix things yourself'
  ])('hands over: %s', (t) => expect(handOverIn(t)).toBe(true))
  it.each([
    'do it yourself', "why don't you do it yourself?", "don't ask me, do it yourself", 'dont ask me do it yourself',
    'Do this yourself, no agent', 'did you let an agent fix it?', "don't merge yet", '> dont do it yourself\nok, go on',
    '[Superagent] dont do it yourself'
  ])('does not: %s', (t) => expect(handOverIn(t)).toBe(false))
  it('is no push on an earlier order to merge', () => {
    const earlier = [{ text: 'just merge directly to main!!!!', at: 0 }]
    expect(mainOrderOpen('fix it now', earlier, 1000)).toBe(true)
    expect(mainOrderOpen('dont do it yourself', earlier, 1000)).toBe(false)
  })
  it('the note: this turn, where the changes are, never twice', () => {
    expect(HAND_OVER_NOTE).toMatch(/in THIS turn/)
    expect(HAND_OVER_NOTE).toMatch(/where your changes are/)
    expect(HAND_OVER_NOTE).toMatch(/do not send it twice/)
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
    expect(t).toMatch(/one small edit you may do, finish it/)
    expect(t).toMatch(/do not send it twice/)
  })
})
