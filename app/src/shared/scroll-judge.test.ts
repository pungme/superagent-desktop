import { describe, expect, it } from 'vitest'
import { blankOf, judgeScroll, type ScrollFrame } from '../../e2e/_scroll-judge'

/** The e2e specs trust this measure, so it is measured itself: what it must see, and what it must not. */

const VIEW = 800
const ROW = 100
const COUNT = 200

/** One frame of a list of 100 px rows, scrolled to `top`, with the rows around the view drawn. */
function at(i: number, top: number, wheel = 0, more: Partial<ScrollFrame> = {}): ScrollFrame {
  const rows: ScrollFrame['rows'] = {}
  for (let r = Math.max(0, Math.floor(top / ROW) - 3); r < Math.min(COUNT, (top + VIEW) / ROW + 3); r++)
    rows[`r${r}`] = [r * ROW - top, ROW - 4]
  return { t: i * 16.7, wheel, top, height: COUNT * ROW, view: VIEW, list: [-top, COUNT * ROW - top], other: [], rows, ...more }
}

/** A steady scroll; `extra` px are added from frame n on, the page hears of each step `heard` frames later. */
function scroll(n: number, by: number, extra: Record<number, number> = {}, heard = 0): ScrollFrame[] {
  let top = 9000
  return Array.from({ length: n }, (_, i) => {
    const asked = i - heard > 0 && i - heard < n ? by : 0
    if (i > 0) top += by + (extra[i] ?? 0)
    return at(i, top, asked)
  })
}

describe('blankOf', () => {
  it('a full view has no hole, the room between two rows is none', () => {
    expect(blankOf(at(0, 5000))).toBe(0)
  })
  it('no row at all is all blank', () => {
    expect(blankOf(at(0, 5000, 0, { rows: {} }))).toBe(800)
    expect(blankOf(at(0, 5000, 0, { rows: {}, list: null }))).toBe(800)
  })
  it('a hole at the bottom, at the top and in the middle', () => {
    expect(blankOf(at(0, 5000, 0, { rows: { a: [0, 100] } }))).toBe(700)
    expect(blankOf(at(0, 5000, 0, { rows: { a: [700, 100] } }))).toBe(700)
    expect(blankOf(at(0, 5000, 0, { rows: { a: [-50, 250], b: [500, 400] } }))).toBe(300)
  })
  it('the list ends in the view: its padding is no hole, more than that is', () => {
    const last = { a: [-100, 780] as [number, number] }
    expect(blankOf({ view: 800, list: [-9000, 680], other: [], rows: last })).toBe(0)
    expect(blankOf({ view: 800, list: [-9000, 400], other: [], rows: { a: [-100, 500] } })).toBe(400)
    expect(blankOf({ view: 800, list: [-9000, 400], other: [[410, 780]], rows: { a: [-100, 500] } })).toBe(0)
  })
  it('a chat that starts in the view', () => {
    expect(blankOf({ view: 800, list: [120, 9000], other: [], rows: { a: [120, 700] } })).toBe(0)
    expect(blankOf({ view: 800, list: [120, 9000], other: [], rows: { a: [320, 700] } })).toBe(200)
  })
})

describe('judgeScroll', () => {
  it('a steady wheel, up and down, is no jump', () => {
    for (const by of [60, -60]) {
      const v = judgeScroll(scroll(15, by))
      expect(v).toMatchObject({ asked: 14 * by, moved: 14 * by, wrong: 0, jumps: [], blank: 0, lost: 0, apart: 0 })
    }
  })
  it('300 px too much in one frame of a steady wheel (the review of 2026-12-30)', () => {
    const v = judgeScroll(scroll(15, 60, { 7: 300 }))
    expect(v.moved - v.asked).toBe(300)
    // What the next two frames ask for may be drawn early, so it shows there instead: all of it, once.
    expect(v.jumps.reduce((n, j) => n + j.wrong, 0)).toBe(300)
    expect(v.wrong).toBeGreaterThan(150)
  })
  it('a leap the other way, and one with no wheel at all', () => {
    expect(judgeScroll(scroll(15, -60, { 7: 472 })).wrong).toBe(412)
    expect(judgeScroll(scroll(15, 0, { 7: 25 })).jumps).toMatchObject([{ text: 25, wrong: 25 }])
  })
  it('two leaps that cancel each other out are two', () => {
    expect(judgeScroll(scroll(20, 0, { 5: 200, 9: -200 })).jumps).toHaveLength(2)
  })
  it('the page hears of the wheel two frames after it was drawn', () => {
    expect(judgeScroll([...scroll(15, 60, {}, 2), at(15, 9840, 60), at(16, 9840, 60)]).jumps).toEqual([])
  })
  it('three steps that wait for a held-up frame are late, not a jump', () => {
    const f = [at(0, 9000), at(1, 9000, 60), at(2, 9000, 60), at(3, 9000, 60), at(4, 9180), at(5, 9180)]
    expect(judgeScroll(f)).toMatchObject({ jumps: [], wrong: 0, undrawn: 0, wait: 50 })
  })
  it('steps never drawn do not pay for a leap later on', () => {
    const f = Array.from({ length: 40 }, (_, i) => at(i, i < 30 ? 0 : 300, i > 0 && i < 6 ? -60 : 0))
    const v = judgeScroll(f)
    expect(v.undrawn).toBe(300)
    expect(v.jumps).toMatchObject([{ text: 300, wrong: 300 }])
  })
  it('the wheel at either end of the list moves nothing', () => {
    const v = judgeScroll(Array.from({ length: 30 }, (_, i) => at(i, 0, -60)))
    expect(v).toMatchObject({ moved: 0, jumps: [] })
  })
  it('follows what is written at the end, but no further', () => {
    const end = (i: number, height: number, more = 0): ScrollFrame => {
      const x = at(i, COUNT * ROW - VIEW + (height - COUNT * ROW) + more)
      return { ...x, height: height + more }
    }
    expect(judgeScroll([end(0, 20000), end(1, 20024), end(2, 20048)]).jumps).toEqual([])
    const far = [end(0, 20000), { ...end(1, 20024), height: 20000 + 24 }]
    far[0] = { ...at(0, 18600), height: 20000 }
    expect(judgeScroll(far).wrong).toBeGreaterThan(500)
  })
  it('no row in common with the frame before', () => {
    const v = judgeScroll([at(0, 2000), at(1, 9000), at(2, 9000)])
    expect(v.lost).toBe(1)
    expect(v.wrong).toBe(800)
  })
  it('an empty frame between two is blank, and the leap behind it is still seen', () => {
    const v = judgeScroll([at(0, 5000), at(1, 5000, 0, { rows: {} }), at(2, 5200)])
    expect(v).toMatchObject({ blank: 1, maxBlank: 800, wrong: 200 })
  })
  it('a row that grows in the view pushes the ones below it', () => {
    const a = at(0, 5000)
    const b = at(1, 5000)
    for (const k of Object.keys(b.rows)) if (b.rows[k][0] > 300) b.rows[k][0] += 190
    b.rows['r53'][1] += 190
    expect(judgeScroll([a, b])).toMatchObject({ apart: 1, maxApart: 190 })
  })
  it('counts late frames against the usual one', () => {
    const f = scroll(10, 60)
    for (let i = 5; i < 10; i++) f[i].t += 33.4
    expect(judgeScroll(f)).toMatchObject({ late: 1, maxGap: 50.1, jumps: [] })
  })
})
