import { afterEach, describe, expect, it, vi } from 'vitest'
import { FIND_AGENTS, find } from './app-shortcuts'

/** ⌘F with a narrow agents list: that list's own box opens, not the quick search its icon opens. */
describe('find (⌘F)', () => {
  afterEach(() => vi.unstubAllGlobals())

  const page = (icon: unknown): void => {
    vi.stubGlobal('document', {
      activeElement: null,
      querySelectorAll: (q: string) => (q === '.cd-search-open' && icon ? [icon] : [])
    })
  }

  it('asks the agents list to open its own box', () => {
    const icon = {
      dispatchEvent: vi.fn(),
      offsetParent: {},
      isConnected: true,
      checkVisibility: () => true,
      getClientRects: () => [{}],
      getBoundingClientRect: () => ({ width: 26, height: 26, top: 0, left: 0, right: 26, bottom: 26 })
    }
    page(icon)
    const palette = vi.fn()
    find(palette)
    expect(icon.dispatchEvent.mock.calls[0][0].type).toBe(FIND_AGENTS)
    expect(palette).not.toHaveBeenCalled()
  })

  it('opens the quick search where there is nothing else to search', () => {
    page(null)
    const palette = vi.fn()
    find(palette)
    expect(palette).toHaveBeenCalledOnce()
  })
})
