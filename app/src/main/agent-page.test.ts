import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'events'

const s = vi.hoisted(() => ({ browser: 'brave' as string | null, told: [] as string[] }))
vi.mock('./external-browser', () => ({
  externalBrowserForPane: () => s.browser,
  browserName: () => 'Brave'
}))
vi.mock('./browser', async () => {
  const { EventEmitter: E } = await import('events')
  const browserBus = new E()
  browserBus.on('state', ({ paneId }: { paneId: string }) => s.told.push(paneId))
  return { browserBus, openPanes: () => [] }
})

import {
  _resetAgentPages,
  agentActs,
  agentPage,
  agentPagePicture,
  agentWorksOn,
  openAgentPages,
  phonePage
} from './agent-page'
import { sealedPanes } from './sign-in-seal'

/** A tab: where it is, and what it tells. */
class Tab extends EventEmitter {
  browser = 'brave'
  closedNow = false
  gone: (() => void)[] = []
  constructor(public url: string) {
    super()
  }
  session = {
    on: (fn: (m: string, p: unknown) => void) => this.on('cdp', fn),
    onClosed: (fn: () => void) => this.gone.push(fn)
  } as { on: unknown; onClosed: unknown; closed?: boolean }
  executeJavaScript = async (): Promise<unknown> => [this.url, 'Title of ' + this.url]
  targetId = 'top'
  asks(p: object = {}): void {
    this.emit('cdp', 'Page.frameRequestedNavigation', {
      frameId: 'top',
      disposition: 'currentTab',
      ...p
    })
  }
  go(url: string): void {
    this.url = url
    this.emit('cdp', 'Page.frameNavigated', { frame: { url } })
  }
}
const tab = (url: string): Tab => new Tab(url)
const works = async (t: Tab, pane = 'w::c'): Promise<void> => {
  agentWorksOn(pane, t as never)
  await new Promise((r) => setTimeout(r))
}
const wire = (chatId = 'c'): never =>
  ({
    chatId,
    open: true,
    url: 'https://built-in.example',
    title: 'Built in',
    canGoBack: true,
    canGoForward: false,
    loading: false
  }) as never

beforeEach(() => {
  vi.useRealTimers()
  _resetAgentPages()
  sealedPanes.clear()
  s.browser = 'brave'
  s.told = []
})

describe('the page of an agent in the person’s own browser', () => {
  it('is one only once a tool of the agent’s ran on it', async () => {
    expect(agentPage('w::c')).toBeNull()
    expect(phonePage(wire(), 'w', true)).toMatchObject({ open: false, url: '', title: '' })
    await works(tab('https://shop.example/cart'))
    expect(agentPage('w::c')?.url).toBe('https://shop.example/cart')
    expect(openAgentPages()).toEqual(['w::c'])
    expect(phonePage(wire(), 'w', true)).toMatchObject({
      open: true,
      url: 'https://shop.example/cart',
      app: 'Brave',
      canGoBack: false
    })
    expect(s.told).toEqual(['w::c'])
  })
  it('leaves a chat on the built-in browser as it was, and tells an older phone of no page', async () => {
    await works(tab('https://shop.example/'))
    expect(phonePage(wire(), 'w', false)).toMatchObject({ open: false, url: '' })
    s.browser = null
    expect(phonePage(wire(), 'w', false)).toEqual(wire())
    expect(agentPage('w::c')).toBeNull()
  })
  it('is another conversation’s to no one', async () => {
    await works(tab('https://shop.example/'))
    expect(agentPage('w::other')).toBeNull()
  })
  it('follows the agent from site to site, and stops when the person takes the tab elsewhere', async () => {
    const t = tab('https://shop.example/')
    await works(t)
    await agentActs(t as never, true, async () => t.go('https://pay.example/'))
    expect(agentPage('w::c')?.url).toBe('https://pay.example/')
    t.go('https://pay.example/receipt')
    expect(agentPage('w::c')?.url).toBe('https://pay.example/receipt')
    // Typed in the address bar a moment after the agent's step: nothing in the page asked for it.
    t.go('https://bank.example/me')
    expect(agentPage('w::c')).toBeNull()
    expect(phonePage(wire(), 'w', true)).toMatchObject({
      open: false,
      url: '',
      title: ''
    })
    // The agent acts there again: it is its page again.
    await works(t)
    expect(agentPage('w::c')?.url).toBe('https://bank.example/me')
  })
  it('follows a link the agent clicked, also when the page arrives after the click', async () => {
    const t = tab('https://shop.example/')
    await works(t)
    await agentActs(t as never, false, async () => t.asks())
    t.go('https://pay.example/')
    expect(agentPage('w::c')?.url).toBe('https://pay.example/')
  })
  it('does not take the person’s own click for the agent’s, nor an address typed while it works', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = tab('https://shop.example/')
    await works(t)
    await agentActs(t as never, false, async () => t.go('https://mail.example/typed'))
    expect(agentPage('w::c')).toBeNull()
    t.go('https://shop.example/')
    vi.advanceTimersByTime(2_000)
    t.asks()
    t.go('https://mail.example/clicked')
    expect(agentPage('w::c')).toBeNull()
  })
  it('lets nothing in that a frame in the page or a new tab asked for', async () => {
    const t = tab('https://shop.example/')
    await works(t)
    await agentActs(t as never, false, async () => {
      t.asks({ frameId: 'ad' })
      t.asks({ disposition: 'newTab' })
    })
    t.go('https://mail.example/')
    expect(agentPage('w::c')).toBeNull()
  })
  it('shows nothing that is not a web page, and nothing during a sign-in', async () => {
    await works(tab('about:blank'))
    expect(agentPage('w::c')).toBeNull()
    await works(tab('https://shop.example/'))
    sealedPanes.set('w::c', 1)
    expect(agentPage('w::c')).toBeNull()
  })
  it('goes when the tab does', async () => {
    const t = tab('https://shop.example/')
    await works(t)
    s.told = []
    t.gone.forEach((f) => f())
    expect(agentPage('w::c')).toBeNull()
    expect(s.told).toEqual(['w::c'])
  })
  it('does not send a picture of a page the person moved while it was taken', async () => {
    const t = tab('https://shop.example/')
    await works(t)
    const good = await agentPagePicture('w::c', async () => Buffer.from('jpeg'))
    expect(good).toMatchObject({ url: 'https://shop.example/', app: 'Brave' })
    const moved = await agentPagePicture('w::c', async () => {
      t.url = 'https://bank.example/me' // the event is not here yet
      return Buffer.from('jpeg')
    })
    expect(moved).toBeNull()
  })
})
