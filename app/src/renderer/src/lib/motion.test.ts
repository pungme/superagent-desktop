import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'

const hooks = vi.hoisted(() => ({ ref: null as { current: unknown } | null, cleanup: undefined as (() => void) | undefined }))
vi.mock('react', () => ({
  useRef: (value: unknown) => hooks.ref ??= { current: value },
  useLayoutEffect: (run: () => (() => void) | undefined) => {
    hooks.cleanup?.()
    hooks.cleanup = run()
  }
}))
import { useMotionChange } from './motion'

const cancel = vi.fn()
const animate = vi.fn(() => ({ cancel, id: '' }))
const visible = vi.fn(() => true)
const element = { animate, checkVisibility: visible } as unknown as HTMLElement
const ref = { current: element }
let hidden = false
let asleep = false
let reduced = false
beforeEach(() => {
  hooks.ref = null
  hooks.cleanup = undefined
  hidden = asleep = reduced = false
  visible.mockReturnValue(true)
  animate.mockClear()
  cancel.mockClear()
  vi.stubGlobal('document', { get hidden() { return hidden }, documentElement: { classList: { contains: () => asleep } } })
  vi.stubGlobal('matchMedia', () => ({ matches: reduced }))
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: (key: string) => key === '--motion-normal' ? '180ms' : 'cubic-bezier(0.22, 0.8, 0.24, 1)' }))
})
afterEach(() => vi.unstubAllGlobals())

describe('finite change feedback', () => {
  it('does nothing on first load, remount or an unchanged value', () => {
    useMotionChange(ref, 'general')
    useMotionChange(ref, 'general')
    hooks.ref = null
    useMotionChange(ref, 'general')
    expect(animate).not.toHaveBeenCalled()
  })
  it('reveals new content immediately, fades only, and cancels an interrupted change', () => {
    useMotionChange(ref, 'general')
    useMotionChange(ref, 'advanced')
    expect(animate).toHaveBeenCalledWith([{ opacity: 0.72 }, { opacity: 1 }], {
      duration: 180, easing: 'cubic-bezier(0.22, 0.8, 0.24, 1)'
    })
    useMotionChange(ref, 'about')
    expect(cancel).toHaveBeenCalledOnce()
    hooks.cleanup?.()
    expect(cancel).toHaveBeenCalledTimes(2)
  })
  it.each(['hidden', 'asleep', 'offscreen', 'reduced'])('skips %s changes and does not replay them', (mode) => {
    useMotionChange(ref, 'general')
    hidden = mode === 'hidden'
    asleep = mode === 'asleep'
    reduced = mode === 'reduced'
    visible.mockReturnValue(mode !== 'offscreen')
    useMotionChange(ref, 'about')
    hidden = asleep = reduced = false
    visible.mockReturnValue(true)
    useMotionChange(ref, 'about')
    expect(animate).not.toHaveBeenCalled()
  })
})

it('keeps the shared CSS finite, compositor-only and reduced-motion aware', () => {
  const css = readFileSync(new URL('../assets/motion.css', import.meta.url), 'utf8')
  expect(css).toContain('@media (prefers-reduced-motion: reduce)')
  expect(css).toContain('--motion-special: 0ms')
  expect(css).not.toMatch(/infinite|animation-timeline|transition:\s*(all|height|width|box-shadow)/)
  const card = readFileSync(new URL('../components/card-motion.css', import.meta.url), 'utf8')
  expect(card).not.toMatch(/box-shadow|filter|blur/)
})
