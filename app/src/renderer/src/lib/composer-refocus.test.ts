import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { refocus } from './composer-autofocus'

class El {
  isConnected = true
  isContentEditable = false
  type = 'text'
  focus = vi.fn()
}
class Input extends El {}
class Area extends El {}

beforeEach(() => {
  vi.stubGlobal('HTMLElement', El)
  vi.stubGlobal('HTMLInputElement', Input)
  vi.stubGlobal('HTMLTextAreaElement', Area)
  vi.stubGlobal('HTMLSelectElement', class {})
})
afterEach(() => vi.unstubAllGlobals())

const go = (el: El, active: El | null): boolean =>
  refocus(el as unknown as HTMLElement, { activeElement: active } as unknown as Document)

describe('refocus after something finished', () => {
  it('returns the keyboard to the box from a button or the page', () => {
    const box = new Area()
    expect(go(box, new El())).toBe(true)
    expect(go(box, null)).toBe(true)
    expect(box.focus).toHaveBeenCalledTimes(2)
  })
  it('never takes it from another field the person moved to', () => {
    const box = new Area()
    expect(go(box, new Input())).toBe(false)
    expect(box.focus).not.toHaveBeenCalled()
  })
})
