// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { GuardrailAsk } from '../../../preload'
import { shortUse } from '../../../shared/keys'
import { KeyUseCard } from './KeyCard'

// "why i cant allow here?" (2027-01-02): the way from a locked card to a yes, with the command's end placed by the test.

const argv = ['/usr/bin/curl', ...Array.from({ length: 80 }, (_, i) => `word${i}`)]
const ask: GuardrailAsk = {
  requestId: 'gate-1',
  workspaceId: 'w',
  sessionId: 'c',
  toolName: 'mcp__cove-browser__run_with_key',
  kind: 'login',
  preview: `Use the key “k” in:\n${argv.join(' ')}\n\nRuns in an empty folder`,
  card: {
    note: 'n',
    says: 'a test',
    always: 'a',
    hour: 'h',
    short: shortUse([{ key: 'k', as: 'env', env: 'K' }], [{ argv, path: argv[0] }], null, { home: '/Users/x', code: false, always: 'program', hour: true })
  }
}
const YES = ['key-use-always', 'key-use-hour', 'key-use-once']
let root: Root
let host: HTMLElement
/** Where the command's last line ends, in a box 0 to 300 px tall; and where the buttons stand. */
let end = 0
let bar = 400
const answer = vi.fn()

const at = (id: string): HTMLElement | null => host.querySelector(`[data-testid="${id}"]`)
const off = (): boolean[] => YES.map((y) => (at(y) as HTMLButtonElement).disabled)
const wait = (ms: number): void => act(() => void vi.advanceTimersByTime(ms))

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
  end = 2000
  bar = 400
  answer.mockClear()
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.hasAttribute('data-key-end')) return new DOMRect(0, end - 1000, 300, 1000)
    if (this.classList.contains('easy-guard-actions')) return new DOMRect(0, bar, 300, 30)
    return new DOMRect(0, 0, 300, 300)
  })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  act(() => root.render(createElement(KeyUseCard, { ask, agentName: 'Claude', onAnswer: answer })))
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('locked with its reason, opened and still locked, and a yes only once the end is in view', () => {
  // Closed: no time and no place of the text gives a yes, and the card says why.
  end = 200
  wait(3000)
  expect(off()).toEqual([true, true, true])
  expect(at('key-use-gate')!.textContent).toBe('Show all of the commandSee all of it before you allow.')
  end = 2000

  // The button opens the text, and is gone. It is no answer and no look at the end.
  act(() => at('key-use-more')!.click())
  wait(3000)
  expect(at('key-use-what')!.textContent).toContain('word79')
  expect(off()).toEqual([true, true, true])
  expect(at('key-use-scroll-hint')!.textContent).toBe('Scroll to the end of the command to allow.')
  expect(host.textContent).not.toContain('See all of it')
  for (const y of YES) expect(document.getElementById(at(y)!.getAttribute('aria-describedby')!)).toBe(at('key-use-scroll-hint'))

  // A line that is half under the edge was not seen.
  end = 308
  wait(3000)
  expect(off()).toEqual([true, true, true])

  end = 300
  wait(200)
  expect(off()).toEqual([false, false, false])
  expect(at('key-use-scroll-hint')).toBeNull()
  // The words go, their place stays: no button moves as it lights up.
  expect(at('key-use-gate')!.textContent).toBe('')
  for (const y of YES) expect(at(y)!.hasAttribute('aria-describedby')).toBe(false)
  expect(answer).not.toHaveBeenCalled()
})

it('a card that moved takes no yes for the half second after, also once the end was seen', () => {
  act(() => at('key-use-more')!.click())
  end = 300
  wait(1000)
  expect(off()).toEqual([false, false, false])
  bar = 430
  wait(100)
  expect(off()).toEqual([true, true, true])
  wait(300)
  expect(off()).toEqual([true, true, true])
  wait(300)
  expect(off()).toEqual([false, false, false])
})

it('opened by a key, the keyboard goes on in the text; a press by a script answers nothing', () => {
  const b = at('key-use-more')!
  b.focus()
  // What Return on a focused button makes: a click that counts no clicks.
  act(() => void b.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 })))
  expect(document.activeElement).toBe(at('key-use-scroll'))
  end = 300
  wait(1000)
  act(() => at('key-use-once')!.click())
  expect(answer).not.toHaveBeenCalled()
  act(() => at('key-use-deny')!.click())
  expect(answer).toHaveBeenCalledWith(false)
})
