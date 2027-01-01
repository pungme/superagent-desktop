import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { usePressPause } from './press-pause'

const src = readFileSync(join(__dirname, '../components/EasyChat.tsx'), 'utf8')

it('a chat’s own request cards wait before they take a press: each stands in a box with the pause', () => {
  expect(src).toContain('usePressPause(visible && guardHere ? guardHere.requestId : null)')
  for (const card of ['PermissionButtons', 'LoginAsk', 'BrowserAsk', 'HandoffAsk']) {
    const at = [...src.matchAll(new RegExp(`<${card}\\n`, 'g'))].map((m) => m.index)
    expect(at, card).toHaveLength(1)
    const box = src.lastIndexOf('<div', at[0])
    expect(src.slice(box, at[0]), card).toContain('{...guardPause.handlers}')
  }
  // The keys too: ⌘↩ meant for something else allows nothing.
  expect(src).toMatch(/if \(!guardId \|\| !guardPause\.ready\(\)\) return\n\s+if \(a === 'approve'\) resolveGuardrailAsk/)
})

it('a press the moment a card is up is stopped before its button hears of it', () => {
  let pause!: ReturnType<typeof usePressPause>
  renderToStaticMarkup(createElement(() => ((pause = usePressPause('gate-1')), null)))
  const e = { detail: 1, preventDefault: vi.fn(), stopPropagation: vi.fn() }
  pause.handlers.onPointerDownCapture()
  pause.handlers.onClickCapture(e as unknown as React.MouseEvent)
  expect(e.stopPropagation).toHaveBeenCalledOnce()
  expect(e.preventDefault).toHaveBeenCalledOnce()
  expect(pause.ready()).toBe(false)
})
