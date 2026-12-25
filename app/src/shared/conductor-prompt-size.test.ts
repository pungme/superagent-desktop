import { describe, expect, it } from 'vitest'
import { conductorPrompt, judgementPrompt } from './conductor'

/** Audit F1: it grew from 25 to 63 KB in four weeks, one paragraph per incident. */
describe("the Conductor's standing text stays short", () => {
  it.each([false, true])('selfAnswer %s', (selfAnswer) => {
    expect(judgementPrompt(selfAnswer).length).toBeLessThan(12_500)
    expect(conductorPrompt('auto', { selfAnswer }).length).toBeLessThan(49_000)
  })
  it.each([false, true])('the ask-first actions are listed whole, selfAnswer %s', (selfAnswer) => {
    const p = judgementPrompt(selfAnswer)
    const list = p.slice(0, p.indexOf('The ask-first actions stay ask-first'))
    for (const w of [
      'a release', 'TestFlight', 'a deploy', 'a merge to main', 'deleting', 'destructive', 'mail',
      'a ticket change', 'a payment', 'a credential', 'a setting', 'a permission'
    ])
      expect(list, w).toContain(w)
  })
})
