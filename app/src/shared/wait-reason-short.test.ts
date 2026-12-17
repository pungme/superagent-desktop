import { describe, expect, it } from 'vitest'
import { shortWhy, stateLabel, stateLabelShort } from './conductor'

// Real Waiting reasons from the person's wepush Conductor (data copy, 2026-12-14).
describe('a wait says why, short (2026-12-14, "it should also say why it is in waiting state?")', () => {
  it('drops the parentheses and keeps the reason', () => {
    expect(
      shortWhy('Prod digest runs 15 Dec 07:09 + 08:09 UTC (system clock still 14 Dec 16:32 UTC)')
    ).toBe('Prod digest runs 15 Dec')
    expect(shortWhy('1-hour prod error monitor (ends ~20:05 UTC)')).toBe('1-hour prod error monitor')
    expect(shortWhy('its own run (still working)')).toBe('it is still working, between steps')
  })

  it('keeps the first clause and cuts a long one on a word', () => {
    const w = shortWhy(
      "Crew United loop (agent: this chat, wakes in ~29 min); person's merge of research/munich-crew-graph into main"
    )
    expect(w).toBe('Crew United loop')
    const long = shortWhy(
      "Apple's public lookup still shows 1.0.12; the 'already happened' flag mixed up Superagent's own version"
    )
    expect(long).toBe("Apple's public lookup still shows 1.0.12")
    const cut = shortWhy('rerun of admin-users-money, money, campaign-product, cpm-campaign on the dev box')
    expect(cut.length).toBeLessThanOrEqual(45)
    expect(cut.endsWith('…')).toBe(true)
    expect(cut.startsWith('rerun of admin-users-money')).toBe(true)
  })

  it('reads like the other cards, the whole reason stays for the tooltip', () => {
    const s = {
      status: 'idle' as const,
      state: 'waiting' as const,
      stateWhy: 'Prod digest runs 15 Dec 07:09 + 08:09 UTC (system clock still 14 Dec 16:32 UTC)'
    }
    expect(stateLabelShort(s)).toBe('Waiting for Prod digest runs 15 Dec')
    expect(shortWhy('already happened: it is past 09:09')).toBe('already happened')
    expect(stateLabel(s)).toContain('system clock')
    expect(
      stateLabelShort({
        ...s,
        stateWhy: 'not on main yet: wepush-backend: 166 commits off main (abc1234 fix: payout uplift)'
      })
    ).toBe('Waiting · not on main yet: wepush-backend: 166 commits…')
    expect(stateLabelShort({ ...s, stateWhy: 'CI' })).toBe('Waiting for CI')
    expect(stateLabelShort({ ...s, stateWhy: 'already happened: it is past 09:09' })).toBe(
      'Waiting · already happened'
    )
    // Other states are unchanged.
    expect(stateLabelShort({ status: 'idle', state: 'done', stateWhy: 'x' })).toBe('Done · x')
  })
})

it('a too-long reason ends on its comma, not on half a date', () => {
  expect(shortWhy('the first prod run of the manager digest, 2026-12-17 ~08:02 UTC')).toBe('the first prod run of the manager digest…')
})

describe('meaningless reasons (2026-12-17)', () => {
  it('"its own run" says what is going on', () => {
    expect(shortWhy('its own run (still working)')).toBe('it is still working, between steps')
    expect(stateLabelShort({ status: 'idle', state: 'waiting', stateWhy: 'its own run (still working)' })).toBe(
      'Waiting · it is still working, between steps'
    )
  })
})
