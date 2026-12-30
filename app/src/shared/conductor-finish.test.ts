import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  alreadyReported,
  finishKind,
  finishReportText,
  finishSig,
  parseFinishHead,
  type FinishItem
} from './conductor-finish'
import { describeNotice } from './system-notice'
import { imagesInTexts } from './agent-images'

/** The real case: #123 ended its turn with DONE and three screenshots, Main had saved no promise. */
const wd231 = JSON.parse(
  readFileSync(join(__dirname, 'fixtures/finish-wd231-2026-11-30.json'), 'utf8')
) as {
  worker: { ticket: number; title: string; finishedAt: number; reply: string; progressNotes: string[] }
  main: { ts: number; kind: string; source?: string; text: string }[]
}

const item = (over: Partial<FinishItem> = {}): FinishItem => ({
  chatId: 'c123',
  title: wd231.worker.title,
  ticket: 123,
  kind: 'done',
  reply: wd231.worker.reply,
  images: imagesInTexts([wd231.worker.reply]).map((p) => `/wt/${p}`),
  at: wd231.worker.finishedAt,
  ...over
})

describe('finishKind: which finishes wake the Conductor', () => {
  it('WD-231: the DONE report with screenshots is reported, though no promise was saved', () => {
    expect(finishKind(wd231.worker.reply, { ok: true })).toMatchObject({ report: true, kind: 'done' })
  })

  it("WD-231: #123's progress notes during the same work are never reported", () => {
    for (const note of wd231.worker.progressNotes.slice(0, -1))
      expect(finishKind(note, { ok: true }).report, note).toBe(false)
  })

  it('an ask block or NEEDS YOU is reported as needing the person', () => {
    const ask =
      'Two ways to do the tiers.\n\n```ask\n{"question":"Which?","multiple":false,"options":[{"label":"A"},{"label":"B"}]}\n```\n\nNEEDS YOU: pick one'
    expect(finishKind(ask)).toMatchObject({ report: true, kind: 'needs-you' })
    expect(finishKind('I need the App Store password to continue.\n\nNEEDS YOU: the password')).toMatchObject({
      report: true,
      kind: 'needs-you'
    })
  })

  it('a finished report without a status line but with substance is a result', () => {
    const r =
      'The portal now shows the agent comments as "WePush Agent" with its own avatar. I checked it on portal.wepush.com with two tickets and the old comments read the same. Pushed to main.'
    expect(finishKind(r)).toMatchObject({ report: true, kind: 'result' })
  })

  it('chatter stays out: acks, mid-work notes, waits on a build, failed and limit turns', () => {
    expect(finishKind('OK, on it.').report).toBe(false)
    expect(finishKind('Now the pill itself.').report).toBe(false)
    expect(finishKind('Building again, then I will deploy:').report).toBe(false)
    expect(
      finishKind('The build runs in the background; I will report once it finishes.\n\nWAITING ON the build').report
    ).toBe(false)
    expect(finishKind(wd231.worker.reply, { ok: false }).report).toBe(false)
    expect(finishKind(wd231.worker.reply, { isLimit: true }).report).toBe(false)
    expect(finishKind('').report).toBe(false)
  })

  it('a WAITING ON the person is theirs', () => {
    expect(finishKind('Mockups are above.\n\nWAITING ON your pick of the tier names')).toMatchObject({
      report: true,
      kind: 'needs-you'
    })
  })
})

describe('finishReportText', () => {
  it('in short when the conversation has the whole order: every rule, the same agents', () => {
    const [whole, short] = [finishReportText([item()]), finishReportText([item()], true)]
    expect(short.length).toBeLessThan(whole.length - 2000)
    for (const w of ['screenshot', 'light and dark', 'conductor_verify', 'did not check', 'mark it done, do not close it', 'next step', 'ask block', 'back to the agent', 'no tool names'])
      expect(short).toContain(w)
    expect(short.split('\n\n')[0]).toBe(whole.split('\n\n')[0])
    expect(short.split('\n\n').slice(2)).toEqual(whole.split('\n\n').slice(2))
  })
  it('names the agent, carries its report and its screenshots inline', () => {
    const t = finishReportText([item()])
    expect(t).toMatch(/^\[Superagent\] Finished: #123 "WD-231 Recommendation score badge" done\./)
    expect(t).toMatch(/Tell the person now, on your own/)
    expect(t).toContain('![#123 WD-231 Recommendation score badge](/wt/.superagent/wd231/build2/01-list.png)')
    expect(t).toContain('/wt/.superagent/wd231/build2/04-how-calculated.png')
    expect(t).toMatch(/Advertisers now see reliability as a word/)
    // The image syntax itself is not repeated inside the excerpt.
    expect(t.split('](/wt/.superagent/wd231/build2/01-list.png)').length).toBe(2)
  })

  it('folds a promise in, so there is one message instead of two', () => {
    const t = finishReportText([item({ promises: ['"show the tier mockups" (done when: #123 sent them)'] })])
    expect(t).toMatch(/You promised: "show the tier mockups"/)
  })

  it('17 agents at once: one message, every agent named, long reports trimmed, ask blocks whole', () => {
    const ask = '```ask\n{"question":"Ship it?","multiple":false,"options":[{"label":"Yes"},{"label":"No"}]}\n```'
    const items = Array.from({ length: 17 }, (_, n) =>
      item({
        chatId: `c${n}`,
        ticket: 200 + n,
        title: `Agent ${n}`,
        kind: n % 3 ? 'done' : 'needs-you',
        reply: `${'Long output line. '.repeat(400)}\n\n${n % 3 ? 'DONE' : ask}`,
        images: Array.from({ length: 6 }, (_, k) => `/wt/${n}/${k}.png`)
      })
    )
    const t = finishReportText(items)
    expect(t).toMatch(/^\[Superagent\] Finished: 17 agents\./)
    for (let n = 0; n < 17; n++) expect(t).toContain(`#${200 + n} "Agent ${n}"`)
    expect(t.length).toBeLessThan(17 * 900 + 2000)
    expect(t.split('"question":"Ship it?"').length - 1).toBe(6)
    expect(t).toContain("(4 more: open the agent's report)")
  })
})

describe('alreadyReported', () => {
  it('WD-231: nothing Main said after the finish named #123, so it was not reported', () => {
    const since = wd231.main
      .filter((m) => m.ts >= wd231.worker.finishedAt && m.kind === 'assistant')
      .filter((m) => !/^WD-231 is done/.test(m.text)) // the answer the person had to ask for
      .map((m) => m.text)
    expect(alreadyReported(item(), since)).toBe(false)
    // With that answer, it was.
    expect(
      alreadyReported(
        item(),
        wd231.main.filter((m) => m.ts >= wd231.worker.finishedAt).map((m) => m.text)
      )
    ).toBe(true)
  })
})

describe('notice and signature', () => {
  it('shows as a quiet notice in Main', () => {
    const v = describeNotice(finishReportText([item()]))
    expect(v.kind).toBe('finished')
    expect(v.label).toBe('#123 WD-231 Recommendation score badge finished, so the Conductor reports it')
    expect(parseFinishHead(finishReportText([item(), item({ chatId: 'x', ticket: 9 })]).replace(/^\[Superagent\] /, ''))?.count).toBe(2)
  })

  it('the same words are the same finish', () => {
    expect(finishSig('a', 'x')).toBe(finishSig('a', 'x'))
    expect(finishSig('a', 'x')).not.toBe(finishSig('a', 'y'))
    expect(finishSig('a', 'x')).not.toBe(finishSig('b', 'x'))
  })
})
