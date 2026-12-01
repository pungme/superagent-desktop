import { describe, it, expect } from 'vitest'
import { askImagesIn, galleryOf } from './agent-images'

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
