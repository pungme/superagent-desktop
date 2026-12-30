import { describe, expect, it } from 'vitest'
import { conductorPrompt, judgementPrompt } from './conductor'
import { finishReportText } from './conductor-finish'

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
  it("an agent's question stays the person's, in the headline and the nudging rule (switch off)", () => {
    const p = judgementPrompt(false)
    const head = p.slice(0, p.indexOf('Everything else you decide and do'))
    expect(head).toContain('never answer a question an agent asks the person (it is already in front of them, do not repeat it)')
    const all = conductorPrompt('auto')
    expect(all).toContain("answer it with checked facts only; a choice is the person's")
    expect(all).not.toContain("answer it yourself if the project's memory")
  })
  it.each([false, true])('kept after the review: running work, notes, the safety floor, selfAnswer %s', (selfAnswer) => {
    const p = judgementPrompt(selfAnswer)
    expect(p).toContain('already running, say so with the proof you just looked at and never start it twice')
    expect(p).toContain("check the agents' notes too before you ask")
    expect(p).toContain('never waives an ask-first action')
  })
  it('a finish never tells it to close an agent the person has not seen', () => {
    const t = finishReportText([
      { chatId: 'c', title: 'T', ticket: 5, kind: 'done', reply: 'Done.', images: [], at: 1 }
    ])
    expect(t).toContain('mark it done but do not close it')
    expect(t).not.toContain('conductor_close_session')
  })
})
