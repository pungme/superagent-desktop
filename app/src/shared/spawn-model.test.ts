import { describe, it, expect } from 'vitest'
import { spawnModelFor, liftCheckModel, CHECK_MODEL } from './spawn-model'

const base = { provider: 'claude', appModel: '' }

describe('read-only check agents start on Sonnet (token audit 2026-12-18, item 4)', () => {
  it('checks, monitors, reviews and audits that ask for no change', () => {
    for (const title of [
      'Check TestFlight build 246 is valid',
      'Monitor CI run for beta.12',
      'Audit token usage',
      'WD-470 closeout',
      'Verify the live landing page',
      'Review: header wrap'
    ])
      expect(
        spawnModelFor({
          ...base,
          title,
          brief: 'Look at it and report what you find, with evidence.'
        })
      ).toBe(CHECK_MODEL)
    expect(spawnModelFor({ ...base, reviewer: true, title: 'Review: x', brief: '' })).toBe('sonnet')
    expect(
      spawnModelFor({
        ...base,
        role: 'reviewer',
        title: 'Second look',
        brief: 'Independent look at #212'
      })
    ).toBe('sonnet')
    expect(
      spawnModelFor({
        ...base,
        title: 'Duo fold check',
        brief: 'You are an INDEPENDENT reviewer. Never edit code; do not push. Verify the fix.'
      })
    ).toBe('sonnet')
    // A researcher stays (3 of 25 wrote in the real week), unless it is a plain check with no change word.
    expect(
      spawnModelFor({ ...base, role: 'researcher', title: 'Why is it slow', brief: 'Investigate' })
    ).toBeNull()
  })

  it('anything that edits, merges or releases keeps the usual model', () => {
    expect(
      spawnModelFor({ ...base, title: 'Check and fix the header', brief: 'Fix it if broken' })
    ).toBeNull()
    expect(spawnModelFor({ ...base, title: 'Review: header wrap fix', brief: 'look' })).toBeNull()
    expect(
      spawnModelFor({ ...base, title: 'Check copy', brief: 'and update the README' })
    ).toBeNull()
    expect(
      spawnModelFor({ ...base, title: 'Verify release', brief: 'Release 2.1.29-beta.1 once green' })
    ).toBeNull()
    expect(
      spawnModelFor({
        ...base,
        title: 'Audit the deps',
        brief: 'Then commit the upgrades and push'
      })
    ).toBeNull()
    expect(spawnModelFor({ ...base, role: 'builder', title: 'Check', brief: 'look' })).toBeNull()
    expect(
      spawnModelFor({ ...base, role: 'release', title: 'Check TestFlight', brief: 'look' })
    ).toBeNull()
    // Not a check at all.
    expect(
      spawnModelFor({ ...base, title: 'Pricing page redesign', brief: 'Make the cards wider' })
    ).toBeNull()
    expect(
      spawnModelFor({ ...base, title: 'Why is the sidebar slow', brief: 'Investigate' })
    ).toBeNull()
  })

  it('any change word keeps the usual model, even beside "do not touch": a wrong guess costs quality', () => {
    expect(
      spawnModelFor({
        ...base,
        title: 'Check the header',
        brief: 'Read-only. Do not change anything.'
      })
    ).toBe('sonnet')
    expect(
      spawnModelFor({
        ...base,
        title: 'Check the merge',
        brief: 'Read-only: tell me whether the merge to main landed.'
      })
    ).toBeNull()
    expect(
      spawnModelFor({
        ...base,
        title: 'Check spacing',
        brief: "Don't touch the header. Fix the footer gap."
      })
    ).toBeNull()
  })

  it('only Claude, and only down from Default / Fable / Opus', () => {
    const c = { title: 'Check CI', brief: 'look' }
    expect(spawnModelFor({ ...c, provider: 'codex', appModel: '' })).toBeNull()
    expect(spawnModelFor({ ...c, provider: 'claude', appModel: 'haiku' })).toBeNull()
    expect(spawnModelFor({ ...c, provider: 'claude', appModel: 'claude-sonnet-5-5' })).toBeNull()
    expect(spawnModelFor({ ...c, provider: 'claude', appModel: 'opus[1m]' })).toBe('sonnet')
    expect(spawnModelFor({ ...c, provider: 'claude', appModel: 'claude-fable-5-2' })).toBe('sonnet')
    expect(spawnModelFor({ ...c, provider: 'claude', appModel: 'default' })).toBe('sonnet')
  })

  it('a later message that asks for a change lifts the agent back', () => {
    expect(liftCheckModel('Please fix the two findings and push')).toBe(true)
    expect(liftCheckModel('Any update? What did CI say?')).toBe(false)
    expect(liftCheckModel('Is the landing page live now?')).toBe(false)
    expect(liftCheckModel('Go ahead and update the docs, then commit')).toBe(true)
    expect(liftCheckModel('Do not change anything, just re-run the check')).toBe(false)
    expect(liftCheckModel("Don't push yet")).toBe(true) // any change word: the usual model, to be safe
  })
})
