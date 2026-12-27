import { describe, expect, it } from 'vitest'
import { UNTIL_DONE_OFF } from '../../../shared/keep-until-done'
import { namesThatFit, notableSettings, type ChatSettingsState } from './chat-settings'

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
