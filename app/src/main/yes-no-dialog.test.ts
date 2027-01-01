import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { yesNoButtons } from './yes-no-dialog'

it('the yes is on the right: macOS puts the first button there, Windows the last', () => {
  const mac = yesNoButtons("Don't allow", ['Allow'], 'darwin')
  expect(mac.options).toEqual({ buttons: ['Allow', "Don't allow"], defaultId: 1, cancelId: 1 })
  expect([0, 1, 2, -1].map(mac.picked)).toEqual([0, -1, -1, -1])
  const win = yesNoButtons("Don't allow", ['Allow'], 'win32')
  expect(win.options).toEqual({ buttons: ["Don't allow", 'Allow'], defaultId: 0, cancelId: 0 })
  expect([0, 1, 2, -1].map(win.picked)).toEqual([-1, 0, -1, -1])
})

it('one yes per display: each answer is its own display, and Return and Esc stay a no', () => {
  for (const os of ['darwin', 'win32'] as const) {
    const ask = yesNoButtons("Don't allow", ['Allow on A', 'Allow on B'], os)
    expect(ask.options.buttons.map(ask.options.buttons.indexOf, ask.options.buttons).map(ask.picked).filter((i) => i >= 0)).toEqual([0, 1])
    expect(ask.options.buttons[ask.options.defaultId]).toBe("Don't allow")
    expect(ask.picked(ask.options.cancelId)).toBe(-1)
    for (const i of [0, 1]) expect(ask.picked(ask.options.buttons.indexOf(`Allow on ${'AB'[i]}`))).toBe(i)
  }
})

it('the dialogs that ask for an Allow use it', () => {
  for (const f of ['remote-control/banner.ts', 'remote-control/index.ts', 'sim-cleanup.ts'])
    expect(readFileSync(join(__dirname, f), 'utf8'), f).toContain('...ask.options')
})
