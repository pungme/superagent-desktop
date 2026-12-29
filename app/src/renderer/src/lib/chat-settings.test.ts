import { describe, expect, it } from 'vitest'
import { UNTIL_DONE_OFF } from '../../../shared/keep-until-done'
import { namesThatFit, notableSettings, untilDoneHint, type ChatSettingsState } from './chat-settings'

const base: ChatSettingsState = {
  mode: 'bypassPermissions',
  untilDone: UNTIL_DONE_OFF,
  routing: null,
  selfAnswer: null,
  ownBrowser: null
}
const texts = (s: Partial<ChatSettingsState>): string[] =>
  notableSettings({ ...base, ...s }).map((n) => n.text)

describe('what the settings button names', () => {
  it('always says the mode, Full access included, and nothing else at the defaults', () => {
    expect(texts({})).toEqual(['Full access'])
    expect(texts({ routing: 'confirm', selfAnswer: false })).toEqual(['Full access'])
    expect(texts({ mode: 'plan' })).toEqual(['Plan only'])
  })
  it('names every setting that is not at its default', () => {
    expect(
      texts({ untilDone: { on: true, count: 2, startedAt: 1, note: '' }, routing: 'auto', selfAnswer: true, ownBrowser: 'Brave' })
    ).toEqual(['Full access', 'Until done 2/50', 'Answers obvious', 'Auto routing', 'Brave'])
  })
  it('never says Full access where the agent is shut into an app somebody else made', () => {
    for (const mode of ['bypassPermissions', 'ask', 'plan'] as const)
      expect(texts({ mode, confined: true, ownBrowser: 'Brave' })).toEqual(['Only this app'])
  })
  it('marks only what was changed (named on the hover card of the folded logo)', () => {
    expect(notableSettings(base).some((n) => n.changed)).toBe(false)
    expect(notableSettings({ ...base, mode: 'ask' }).some((n) => n.changed)).toBe(true)
    expect(notableSettings({ ...base, untilDone: { ...UNTIL_DONE_OFF, on: true } }).some((n) => n.changed)).toBe(true)
  })
})

describe('namesThatFit', () => {
  it('shows all when they fit, without room kept for +N', () => {
    expect(namesThatFit(180, [60, 60, 60], 20)).toBe(3)
  })
  it('keeps room for +N once something is left out', () => {
    expect(namesThatFit(179, [60, 60, 60], 20)).toBe(2)
    expect(namesThatFit(139, [60, 60, 60], 20)).toBe(1)
  })
  it('never drops the mode', () => {
    expect(namesThatFit(0, [60, 60], 20)).toBe(1)
  })
})

describe('what "Until done" promises', () => {
  const chat = { main: false, costKnown: true, mode: 'bypassPermissions' as const }
  it('is no guarantee: it can miss a step that is the person’s, and it approves nothing', () => {
    for (const main of [true, false])
      for (const mode of ['bypassPermissions', 'ask', 'acceptEdits', 'plan'] as const) {
        const hint = untilDoneHint({ main, costKnown: true, mode })
        expect(hint).toMatch(/can miss one/)
        expect(hint).toMatch(/It approves nothing: Mode and a Conductor’s Auto-allow decide what asks you first/)
        expect(hint).not.toMatch(/wait for you|always|never/i)
      }
  })
  it('says that Full access asks for little, and what the Conductor goes on with', () => {
    expect(untilDoneHint(chat)).toMatch(/Full access runs most commands without asking$/)
    expect(untilDoneHint({ ...chat, mode: 'ask' })).not.toMatch(/Full access/)
    expect(untilDoneHint(chat)).not.toMatch(/merge or release/)
    expect(untilDoneHint({ ...chat, main: true })).toMatch(/A merge or release it says is next does not stop it/)
    expect(untilDoneHint({ ...chat, costKnown: false })).not.toMatch(/\$/)
  })
})
