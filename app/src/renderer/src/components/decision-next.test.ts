// @vitest-environment jsdom
import { readFileSync } from 'fs'
import { join } from 'path'
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Settled } from '../../../shared/decisions'
import { Answered } from './DecisionCard'

/** "Next" stood in the card as the browser's raw, square button (2027-01-02, "something is broken"). */
/** jsdom knows no var() in a shorthand: any colour does, the shape is what counts. */
const css = (f: string): string => readFileSync(join(__dirname, f), 'utf8').replace(/var\((?:[^()]|\([^()]*\))*\)/g, 'red')
const ended: Settled = { text: 'No longer open', by: 'gone', at: 1 }

beforeEach(() => {
  const style = document.createElement('style')
  style.textContent = ['permission-buttons.css', 'decision-card.css'].map(css).join('\n')
  document.head.append(style)
})
afterEach(() => {
  document.head.innerHTML = document.body.innerHTML = ''
})

for (const more of [true, false])
  it(`"${more ? 'Next' : 'Close'}" has the shape of the card's other buttons`, () => {
    const line = renderToStaticMarkup(createElement(Answered, { s: ended, more, onNext: () => undefined }))
    document.body.innerHTML = `<div class="dec calm"><div class="dec-pane">${line}<span class="perm-btns"><button id="deny">Deny</button></span></div></div>`
    const shape = (q: string): string[] => {
      const s = getComputedStyle(document.querySelector(q)!)
      return [s.borderStyle, s.borderWidth, s.borderRadius, s.padding]
    }
    expect(document.querySelector('[data-testid="decision-next"]')!.textContent).toBe(more ? 'Next' : 'Close')
    expect(shape('[data-testid="decision-next"]')).toEqual(['solid', '1px', '999px', '3px 12px'])
    expect(shape('[data-testid="decision-next"]')).toEqual(shape('#deny'))
  })

it('goes on when pressed, and stands only on what was not answered here', () => {
  const button = (n: ReactNode): ReactElement<{ onClick: () => void }> | undefined => {
    if (Array.isArray(n)) return n.map(button).find(Boolean)
    if (!isValidElement<{ children?: ReactNode }>(n)) return undefined
    return n.type === 'button' ? (n as unknown as ReactElement<{ onClick: () => void }>) : button(n.props.children)
  }
  const onNext = vi.fn()
  button(Answered({ s: ended, more: true, onNext }))!.props.onClick()
  expect(onNext).toHaveBeenCalledOnce()
  expect(button(Answered({ s: { ...ended, by: 'here' }, more: true, onNext }))).toBeUndefined()
})
