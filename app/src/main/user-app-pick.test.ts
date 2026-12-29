import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ open: vi.fn() }))
vi.mock('electron', () => ({ dialog: { showOpenDialog: h.open } }))
import { acceptedTypes, pickForPage } from './user-app-pick'
import { disown } from './user-app-lock'

const wait = (): Promise<void> => new Promise((r) => setTimeout(r, 5))
const asked = { mode: 'selectSingle', backendNodeId: 7 }
function page(accept = '.csv'): { wc: never; ask: (p?: object) => void; sent: [string, object][] } {
  const sent: [string, object][] = []
  const dbg = Object.assign(new EventEmitter(), {
    sendCommand: async (m: string, p: object) => {
      sent.push([m, p])
      return m === 'DOM.describeNode'
        ? { node: { attributes: ['type', 'file', 'accept', accept] } }
        : {}
    }
  })
  return {
    wc: { debugger: dbg, isDestroyed: () => false } as never,
    ask: (p = asked) => dbg.emit('message', {}, 'Page.fileChooserOpened', p, ''),
    sent
  }
}
beforeEach(() => h.open.mockReset().mockResolvedValue({ filePaths: ['/x/a.csv'] }))

describe('a file for an app’s page', () => {
  it('hands over only what was picked', async () => {
    const p = page()
    pickForPage(p.wc, () => ({}) as never)
    p.ask()
    await wait()
    expect(h.open.mock.calls[0][1]).toEqual({
      properties: ['openFile'],
      filters: [{ name: 'Files', extensions: ['csv'] }]
    })
    expect(p.sent.at(-1)).toEqual([
      'DOM.setFileInputFiles',
      { files: ['/x/a.csv'], backendNodeId: 7 }
    ])
  })
  it('shows nothing for an app that is not on screen, and gives nothing on Cancel', async () => {
    const p = page()
    let on: object | null = null
    pickForPage(p.wc, () => on as never)
    p.ask()
    await wait()
    expect(h.open).not.toHaveBeenCalled()
    on = {}
    h.open.mockResolvedValue({ filePaths: [] })
    p.ask()
    await wait()
    expect(p.sent.map((s) => s[0])).toEqual(['DOM.describeNode'])
  })
  it('opens one window at a time', async () => {
    const p = page()
    let done: (v: object) => void = () => undefined
    h.open.mockReturnValue(new Promise((r) => (done = r)))
    pickForPage(p.wc, () => ({}) as never)
    p.ask()
    p.ask()
    await wait()
    expect(h.open).toHaveBeenCalledTimes(1)
    done({ filePaths: [] })
    await wait()
    p.ask()
    await wait()
    expect(h.open).toHaveBeenCalledTimes(2)
  })
  it('reads accept, and limits nothing it cannot tell', () => {
    expect(acceptedTypes('.CSV, .json')).toEqual(['csv', 'json'])
    expect(acceptedTypes('image/*')).toContain('png')
    expect(acceptedTypes('.csv,text/csv')).toEqual([])
    expect(acceptedTypes('')).toEqual([])
  })
})

describe('no owner window for an app’s page', () => {
  it('fails when the engine did not take it', () => {
    let owner: object | null = {}
    const wc = { _setOwnerWindow: (w: null) => (owner = w), getOwnerBrowserWindow: () => owner }
    expect(() => disown(wc as never)).not.toThrow()
    owner = {}
    expect(() => disown({ getOwnerBrowserWindow: () => owner } as never)).toThrow()
  })
})
