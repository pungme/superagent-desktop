import { describe, it, expect } from 'vitest'
import { askImagesIn, galleryOf, isTall, withOptions } from './agent-images'
import { askedIn, askThread } from './ask-link'
import { foldStatusRows, type AgentStatusCall, type EventRow } from './agent-status'
import { threadRows } from '../main/asks'

// #240's message, 2026-12-01: a mockup agent asked "build this design?" with its mockups in the
// same message, and the card showed one 52px thumbnail and "+6", far from the question.
const M = '/Users/me/p/.superagent/mock/'
const MOCKUP = [
  "I've made the mockup. Saved a draft at /Users/me/p/.superagent/mock/draft.png earlier.",
  '',
  `![Before: header and chat apart](${M}before.png)`,
  `![After: one card](${M}after.png)`,
  '',
  `Dark: ![](${M}after-dark.png)`,
  '',
  '```ask',
  '{"question":"Header + chat as one card: build this design in the app?","options":[{"label":"Build it as shown"},{"label":"Change the mockup first"}]}',
  '```'
].join('\n')

// #233's message, 2026-12-01: older perf screenshots on the card, a question with no picture.
const BETA = [
  'Beta.88 built and published as a prerelease at 11:15 local time, with all 5 downloads.',
  '',
  '```ask',
  '{"question":"Beta.88 (the CPU work) is out. Restart Superagent into it so I can measure on your Mac?","options":[{"label":"I\'ll restart now"},{"label":"Later today"}]}',
  '```'
].join('\n')

describe('the pictures that go with a question: only the asking message', () => {
  it('its markdown pictures in the order written, with alt text; a path in its prose is not one', () => {
    expect(askImagesIn(MOCKUP)).toEqual([
      { src: `${M}before.png`, alt: 'Before: header and chat apart' },
      { src: `${M}after.png`, alt: 'After: one card' },
      { src: `${M}after-dark.png` }
    ])
  })

  it('#233: a question whose message has no picture has none', () => {
    expect(askImagesIn(BETA)).toEqual([])
  })

  it('a picture the ask block itself names counts', () => {
    const text =
      'Two layouts.\n```ask\n{"question":"Which one, /m/a.png or /m/b.png?","options":[{"label":"A","hint":"/m/a.png"},{"label":"B"}]}\n```'
    expect(askImagesIn(text)).toEqual([{ src: '/m/a.png' }, { src: '/m/b.png' }])
  })

  it('each picture once (keeping an alt given later), no code, no data: addresses, capped', () => {
    expect(askImagesIn('![](/a/x.png) ![X before](/a/x.png)')).toEqual([
      { src: '/a/x.png', alt: 'X before' }
    ])
    expect(askImagesIn('```\n![a](/a/in-code.png)\n```\n![](data:image/png;base64,AAA)')).toEqual(
      []
    )
    const many = Array.from({ length: 20 }, (_, i) => `![](/a/${i}.png)`).join('\n')
    expect(askImagesIn(many, 8)).toHaveLength(8)
  })

  it('the viewer steps through the question’s pictures, then the agent’s others, once each', () => {
    expect(galleryOf(['/b.png', '/a.png'], ['/a.png', '/c.png'])).toEqual([
      '/b.png',
      '/a.png',
      '/c.png'
    ])
  })
})

// 2027-01-01, #892: the report with four pictures and the question, agent_status with the same question, then
// "Pick A, B, C or D above". The card asked without a picture.
describe('the same question put again keeps the pictures it was asked with', () => {
  const ASK = {
    question: 'Which card should I build?',
    options: [{ label: 'A: Projects', hint: 'Recommended' }, { label: 'B: Progress' }]
  }
  const OTHER = { question: 'Merge it into main?', options: [{ label: 'Merge' }, { label: 'Not yet' }] }
  const block = (a: object): string => '```ask\n' + JSON.stringify(a) + '\n```'
  const PICTURES = '![All, dark](/m/dark.png)\n![All, light](/m/light.png)\n\n'
  let seq = 0
  const row = (kind: string, data: object): EventRow => ({ seq: ++seq, ts: 1000 * seq, kind, data: JSON.stringify({ kind, ...data }) })
  const said = (text: string): EventRow => row('assistant', { text })
  const person = (text: string): EventRow => row('user', { text })
  const status = (agentStatus: AgentStatusCall): EventRow => row('tool', { name: 'mcp__cove-browser__agent_status', agentStatus })
  const shown = (...rows: EventRow[]): string[] => {
    const thread = askThread(threadRows(foldStatusRows(rows)))
    for (const text of askedIn(thread)) {
      const found = askImagesIn(text)
      if (found.length) return found.map((im) => im.src)
    }
    return []
  }
  const call: AgentStatusCall = { state: 'needs_you', summary: 'Pick one', ask: ASK }

  it('#892: a closing line after agent_status does not take them away', () => {
    const rows = [person('build it'), said(PICTURES + block(ASK)), status(call), said('Pick A or B above and I build it.')]
    expect(shown(...rows)).toEqual(['/m/dark.png', '/m/light.png'])
  })

  it('a label or question that agent_status cut is still the same', () => {
    const long = { question: 'Which one? ' + 'word '.repeat(100), options: [{ label: 'x'.repeat(140) }, { label: 'B' }] }
    const cut = { question: long.question.slice(0, 400), options: [{ label: 'x'.repeat(120) }, { label: 'B' }] }
    expect(shown(said(PICTURES + block(long)), status({ ...call, ask: cut }), said('Pick above.'))).toHaveLength(2)
  })

  it('asked again in a later turn, with new pictures: only the new ones', () => {
    expect(shown(said(PICTURES + block(ASK)), said('![New](/m/new.png)\n' + block(ASK)))).toEqual(['/m/new.png'])
  })

  it('the person asked something back: it is the same question when it is put again', () => {
    expect(shown(said(PICTURES + block(ASK)), person('what does B show?'), said('Two jobs.\n\n' + block(ASK)))).toHaveLength(2)
  })

  it('never the pictures of another question, of an answered one, or from before one', () => {
    expect(shown(said(PICTURES + block(OTHER)), said('Next.\n\n' + block(ASK)))).toEqual([])
    expect(shown(said(PICTURES + block(ASK)), person('A: Projects'), said('Built.\n\n' + block(ASK)))).toEqual([])
    expect(shown(said(PICTURES + block(ASK)), person('make them smaller first'), said('Done.\n\n' + block(ASK)))).toEqual([])
    expect(shown(said(PICTURES + block(ASK)), status({ state: 'working', summary: 'x', withdraw_ask: true }), person('go on'), said(block(ASK)))).toEqual([])
    expect(shown(said(PICTURES + block(ASK)), said(block(OTHER)), said(block(ASK)))).toEqual([])
    expect(shown(said(PICTURES + 'Just a report.'), said(block(ASK)))).toEqual([])
  })
})

describe('each option with its own picture', () => {
  const of = (alts: (string | undefined)[], labels: string[]): (number | undefined)[] =>
    withOptions(alts.map((alt, i) => ({ src: `/m/${i}.png`, alt })), labels.map((label) => ({ label }))).map((im) => im.option)

  it('the caption is the label, or only the letter or number it goes by', () => {
    expect(of(['B: Who asks first', 'a', 'All of them'], ['A: Projects', 'B: Who asks first'])).toEqual([1, 0, undefined])
    expect(of(['The tall one', 'The short one'], ['The short one', 'The tall one'])).toEqual([1, 0])
    expect(of(['Option 1', '2) Blue'], ['1. Red', '2. Blue'])).toEqual([0, 1])
  })

  it('a caption that says something else than its option is not put over it', () => {
    const none = [undefined, undefined]
    expect(of(['1. Before', '2. After'], ['1. Merge', '2. Wait'])).toEqual(none)
    expect(of(['A: Keep everything', 'B: Delete all'], ['A: Delete all', 'B: Keep everything'])).toEqual(none)
    expect(of(['A, B and C together', 'B'], ['A: Projects', 'B: Progress'])).toEqual(none)
    expect(of(['A: Keep', 'B'], ['A: Keep nothing', 'B: Wait'])).toEqual(none)
    expect(of(['Delete, later', 'Keep'], ['Delete', 'Keep'])).toEqual(none)
  })

  it('a web address is no option\u2019s picture: nothing can show it there', () => {
    const images = [{ src: 'https://x.test/a.png', alt: 'A' }, { src: '/m/b.png', alt: 'B' }]
    expect(withOptions(images, [{ label: 'A' }, { label: 'B' }])).toEqual(images)
  })

  it('stays above the question when an option has none or two, or the captions say nothing', () => {
    expect(of(['A', 'Something'], ['A: Projects', 'B: Progress'])).toEqual([undefined, undefined])
    expect(of(['A, dark', 'A, light', 'B'], ['A: Projects', 'B: Progress'])).toEqual([undefined, undefined, undefined])
    // #892's real captions: one sheet shows all four.
    expect(of(['A to D, dark', 'A to D, light'], ['A: Projects', 'B: Who', 'C: Progress', 'D: Day'])).toEqual([undefined, undefined])
    expect(of(['Before', 'After'], ['Merge', 'Not yet'])).toEqual([undefined, undefined])
    expect(of([undefined, 'A new design'], ['A: Projects', 'B: Progress'])).toEqual([undefined, undefined])
  })

  it('tall is a phone screen or a sheet, never one of unknown size', () => {
    expect([isTall({ w: 1791, h: 3718 }), isTall({ w: 2880, h: 1800 }), isTall({ w: 900, h: 900 }), isTall({})]).toEqual([true, false, false, false])
  })
})
