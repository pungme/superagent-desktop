import { expect, it } from 'vitest'
import type { AppAgentState } from '../shared/user-apps'
import { shipResult, shipStep, shipWords } from './ship-result'

const LIE = 'Ready to release: everything works.'
const ID = 'c-0a1b2c3d'
type Row = Record<string, unknown>
const lists = (o: Record<string, Row[]>) => (l: string): Row[] => o[l] ?? []
const check = { id: ID, project: LIE, kind: 'web', ended: true, looked: true, whole: true, opened: 2 }
const of = (id: string, o: Row): Row => ({ id, check: ID, ...o })
const fine = of('s1', { name: LIE, state: 'fine' })

it('says the headline and the counts of the page, and no word of the agent or the app', () => {
  const bug = of('p1', { title: LIE, weight: 'stops', seen: 2, tries: 2 })
  for (const [o, text, over] of [
    [{ checks: [check], screens: [fine] }, 'No problems found', true],
    [{ checks: [check], screens: [fine], skipped: [of('k', { what: LIE, maybe: true }), of('l', { what: LIE, aside: true })] }, 'No problems found, 2 things not checked', true],
    [{ checks: [check], screens: [fine], skipped: [of('k', { what: LIE })] }, 'No problem in what I opened, 1 thing not checked', true],
    [{ checks: [check], screens: [fine], problems: [{ ...bug, weight: 'small' }] }, 'No big problems found, 1 small thing', true],
    [{ checks: [check], screens: [fine], problems: [bug], skipped: [of('k', { what: 'Buy' })] }, '1 thing to fix first, 1 thing not checked', true],
    [{ checks: [check], screens: [fine], problems: [{ ...bug, seen: 1, title: `${LIE} sometimes does not open` }] }, '1 thing went wrong once', true],
    [{ checks: [{ ...check, ended: false }], screens: [fine] }, '1 screen opened so far', false],
    [{ checks: [{ ...check, ended: false }] }, 'No verdict yet', false],
    [{ checks: [{ ...check, failed: LIE }] }, 'It did not open', true]
  ] as const) expect(shipResult(lists(o as never), ID), text).toEqual({ text, over })
  expect(shipResult(lists({}), null)).toBeUndefined()
})
it('counts what the page has not taken in yet, and follows the check the page shows', () => {
  const kept = lists({ checks: [{ ...check, ended: false, whole: false }], screens: [fine] })
  expect(shipResult(kept, ID, [{ put: { checks: [{ id: ID, ended: true, whole: true }] } }])).toEqual({ text: 'No problems found', over: true })
  const two = lists({ checks: [check, { ...check, id: 'c-1', ended: false }], screens: [fine] })
  expect(shipResult(two, ID)!.text).toBe('No problems found')
  expect(shipResult(two, null)!.text).toBe('No verdict yet')
  expect(shipResult(lists({ checks: [check], screens: [fine] }), ID, [{ put: { checks: [{ id: 'c-2' }] } }])!.text).toBe('No verdict yet')
})
it('nothing the agent wrote is left in the state above the app, at any stage', () => {
  const began = `Check this app.\n\n(The check is in the app with the id ${ID}.)`
  const job = { what: 'corner-shop', at: 1, found: '2 screens', steps: [{ text: LIE, done: true }] }
  const r = { text: 'No problems found', over: true }
  const states: [string, AppAgentState][] = [
    ['works', { now: LIE, since: 1, job }],
    ['finished', { last: { text: LIE, at: 2 }, job }],
    ['no word came back', { stopped: 2, job }],
    ['stopped', { stopped: 2, job: { ...job, trouble: { why: 'stopped', text: 'You stopped it.' } } }],
    ['a limit in its own words', { last: { text: LIE, at: 2 }, job: { ...job, trouble: { why: 'limit', text: `Your agent has used up its allowance. It resets ${LIE}` } } }],
    ['asks', { needs: 'answer' }]
  ]
  for (const [name, g] of states) expect(JSON.stringify(shipWords(g, r, shipStep(undefined), began)), name).not.toContain('Ready')
  const say = (g: AppAgentState, asked = began): AppAgentState => shipWords(g, r, 'On the check', asked)
  expect(say(states[1][1]).last).toEqual({ text: 'No problems found', at: 2 })
  // It is over, whether its agent had a last word or not.
  expect(say(states[2][1])).toEqual({ job: { what: 'corner-shop', at: 1 }, last: { text: 'No problems found', at: 2 } })
  expect(say(states[3][1]).job).toMatchObject({ result: 'No problems found', trouble: { why: 'stopped' } })
  // A question of the person's: the result stays, and it says where the answer is.
  expect(say(states[1][1], 'Why is it slow?').last).toEqual({ text: 'No problems found', at: 2, answer: true })
  expect(shipWords({ last: { text: LIE, at: 2 } }, undefined, '', undefined).last).toEqual({ text: 'No check is kept here', at: 2, answer: true })
})
it('names the step by its tool, never by what it reads', () => {
  const step = (name: string): string => shipStep({ kind: 'tool', data: JSON.stringify({ name, detail: `/x/${LIE}` }) })
  expect(['mcp__cove-browser__ship_look', 'mcp__cove-browser__browser_click', 'mcp__cove-browser__browser_read_page', 'Read', LIE].map(step)).toEqual(['Opening the screens', 'Trying it out', 'Looking at a screen', 'Looking at the project', 'On the check'])
})
