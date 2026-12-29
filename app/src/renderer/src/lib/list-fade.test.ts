import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join } from 'path'
import { bottomFade, topFade, watchBottomFade, wireOpacity, FADE, LEAD } from './list-fade'

describe('bottomFade', () => {
  it('is the whole fade while more than its height is below', () => {
    expect(bottomFade(2000, 600, 0)).toBe(FADE)
    expect(bottomFade(2000, 600, 1400 - 29)).toBe(FADE)
  })
  it('shrinks over the last 28px of scroll and is gone at the end', () => {
    expect(bottomFade(2000, 600, 1400 - 10)).toBe(10)
    expect(bottomFade(2000, 600, 1400)).toBe(0)
    // The end on a fractional layout: scrollTop stops half a pixel short.
    expect(bottomFade(2000.5, 600, 1400)).toBe(0)
    // Overscroll / rounding past the end.
    expect(bottomFade(2000, 600, 1401.5)).toBe(0)
  })
  it('is none on a list that does not scroll', () => {
    expect(bottomFade(600, 600, 0)).toBe(0)
    expect(bottomFade(600.5, 600, 0)).toBe(0)
  })
})

describe('topFade', () => {
  it('is none at the start, grows over the first 28px of scroll, then stays whole', () => {
    expect(topFade(2000, 600, 0)).toBe(0)
    // Rubber-banding above the start.
    expect(topFade(2000, 600, -12)).toBe(0)
    expect(topFade(2000, 600, 10)).toBe(10)
    expect(topFade(2000, 600, 28)).toBe(FADE)
    expect(topFade(2000, 600, 1400)).toBe(FADE)
  })
  it('is none on a list that does not scroll', () => {
    expect(topFade(600, 600, 0)).toBe(0)
  })
})

describe('wireOpacity', () => {
  // The line 32px below the list's top (full list: 4 + 10 + 18), a 9px dot.
  const line = 100 + 32
  it('is whole until the dot comes within LEAD of the line', () => {
    expect(wireOpacity(line + LEAD + 50, line + LEAD + 59, line)).toBe(1)
    expect(wireOpacity(line + LEAD, line + LEAD + 9, line)).toBe(1)
  })
  it('fades across the band and is gone once the dot has crossed the line', () => {
    const mid = wireOpacity(line + 4, line + 13, line)
    expect(mid).toBeGreaterThan(0)
    expect(mid).toBeLessThan(1)
    expect(wireOpacity(line + 10, line + 19, line)).toBeGreaterThan(mid)
    expect(wireOpacity(line - 9, line, line)).toBe(0)
    expect(wireOpacity(line - 40, line - 31, line)).toBe(0)
  })
})

describe('watchBottomFade', () => {
  it('sets the fades at once and on every scroll, only when it changes, and lets go', () => {
    const sets: string[] = []
    let onScroll: (() => void) | null = null
    const el = {
      scrollHeight: 2000,
      clientHeight: 600,
      scrollTop: 0,
      children: [],
      querySelectorAll: () => [],
      style: { setProperty: (k: string, v: string) => sets.push(`${k}=${v}`) },
      addEventListener: (type: string, f: () => void) => {
        if (type === 'scroll') onScroll = f
      },
      removeEventListener: (type: string, f: () => void) => {
        if (type === 'scroll' && onScroll === f) onScroll = null
      }
    }
    const stop = watchBottomFade(el as unknown as HTMLElement)
    expect(sets).toEqual(['--fade-b=28px'])
    el.scrollTop = 100
    onScroll!()
    expect(sets).toEqual(['--fade-b=28px', '--fade-t=28px'])
    el.scrollTop = 1390
    onScroll!()
    el.scrollTop = 1400
    onScroll!()
    expect(sets.slice(2)).toEqual(['--fade-b=10px', '--fade-b=0px'])
    el.scrollTop = 0
    onScroll!()
    expect(sets.slice(4)).toEqual(['--fade-b=28px', '--fade-t=0px'])
    stop()
    expect(onScroll).toBeNull()
  })
})

/**
 * Blink walks every scroll-driven animation timeline of the page on every frame, and the ones of
 * elements that came and went pile up: the window sat at 95 % of a core doing only that after an
 * afternoon (2026-12-21). Scroll-linked effects are a scroll listener here (list-fade.ts).
 */
describe('no scroll-driven animation timelines', () => {
  const root = join(__dirname, '..')
  const files: string[] = []
  const walk = (d: string): void => {
    for (const n of readdirSync(d)) {
      const p = join(d, n)
      if (statSync(p).isDirectory()) walk(p)
      else if (/\.(css|tsx?)$/.test(n) && !n.endsWith('.test.ts')) files.push(p)
    }
  }
  walk(root)
  it('finds the renderer files', () => {
    expect(files.length).toBeGreaterThan(50)
  })
  it('no stylesheet or component uses scroll() / view() timelines', () => {
    const bad = files.filter((f) =>
      /animation-timeline\s*:[^;]*\b(scroll|view)\(|scroll-timeline|view-timeline|animationTimeline|new\s+(ScrollTimeline|ViewTimeline)/.test(
        readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
      )
    )
    expect(bad).toEqual([])
  })
})
