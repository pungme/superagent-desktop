import { expect, it, vi } from 'vitest'

/** One tab of the other browser, with a pretend connection: no browser is started. */
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] }
}))
vi.mock('./store', () => ({ kvByPrefix: () => new Map(), kvDel: vi.fn(), kvGet: vi.fn(), kvSet: vi.fn() }))
const { ExternalPage } = await import('./external-browser')

type Say = (method: string, params: Record<string, unknown>) => void
function tab(ours = true) {
  const heard = new Set<Say>()
  const say: Say = (m, p) => [...heard].forEach((f) => f(m, p))
  const sent: [string, Record<string, unknown> | undefined][] = []
  let n = 0
  const conn = {
    ours: new Set(ours ? ['t'] : []),
    withLogin: new Set<string>(),
    onLogin: new Set<(id: string) => void>(),
    cameWithLogin(id: string): void {
      this.withLogin.add(id)
      this.onLogin.forEach((f) => f(id))
    },
    tabs: new Map([['t', { title: '', url: '' }]])
  }
  const arrive = (loaderId: string): void => {
    say('Page.frameNavigated', { frame: { loaderId } })
    say('Page.loadEventFired', {})
  }
  const page = { arrive: true }
  const session = {
    on: (f: Say) => (heard.add(f), () => heard.delete(f)),
    send: async (method: string, params?: Record<string, unknown>) => {
      sent.push([method, params])
      if (method === 'Runtime.evaluate') return { result: { value: 'the page' } }
      if (method !== 'Page.navigate') return {}
      const loaderId = `l${++n}`
      if (page.arrive) setTimeout(() => arrive(loaderId), 0)
      return { loaderId }
    }
  }
  const p = new ExternalPage('brave', session as never, 't', conn as never)
  const opened = (): unknown[] => sent.filter(([m]) => m === 'Page.navigate').map(([, q]) => q!.url)
  return { p, conn, say, arrive, sent, page, opened }
}

it('waits for the page it opened, not for one before it that says it has loaded', async () => {
  const t = tab()
  t.page.arrive = false
  let done = false
  const loading = t.p.loadURL('http://a.test/reports').then(() => (done = true))
  await new Promise((r) => setTimeout(r, 5))
  t.say('Page.loadEventFired', {})
  await new Promise((r) => setTimeout(r, 5))
  expect(done).toBe(false)
  // A frame's page is not the page.
  t.say('Page.frameNavigated', { frame: { loaderId: 'l1', parentId: 'x' } })
  t.say('Page.loadEventFired', {})
  await new Promise((r) => setTimeout(r, 5))
  expect(done).toBe(false)
  t.arrive('l1')
  await loading
  expect(done).toBe(true)
})

it.each([
  ['before it is done', []],
  ['when it is done', ['l1']]
])('goes on with the page this one moves on to by script, %s', async (_when, done) => {
  const t = tab()
  t.page.arrive = false
  const loading = t.p.loadURL('http://a.test/skip')
  await new Promise((r) => setTimeout(r, 5))
  t.say('Page.frameNavigated', { frame: { loaderId: 'l1' } })
  for (const id of done) t.arrive(id)
  t.arrive('l2')
  await loading
})

it('writes down nothing of a page with a login in its address, nor what comes in for it later', () => {
  const t = tab()
  const at = (loaderId: string, url: string): void => t.say('Page.frameNavigated', { frame: { loaderId, url } })
  let told = 0
  t.p.onLogin(() => told++)
  at('l1', 'http://a.test/')
  expect(t.p.isUnheard({ loaderId: 'l1' })).toBe(false)
  at('l2', 'http://joe:hunter2@a.test/')
  expect([told, t.p.isUnheard(), t.p.isUnheard({ loaderId: 'l2' })]).toEqual([1, true, true])
  // A frame in it asks for something of its own; then the tab is cleared.
  t.say('Network.requestWillBeSent', { loaderId: 'l3', documentURL: 'http://b.test/' })
  t.conn.withLogin.clear()
  at('l4', 'http://a.test/')
  expect(['l2', 'l3', 'l4'].map((loaderId) => t.p.isUnheard({ loaderId }))).toEqual([true, true, false])
})

it('says nothing of a page whose address has a login in it, also when it came there meanwhile', async () => {
  const t = tab()
  await expect(t.p.executeJavaScript('1')).resolves.toBe('the page')
  const asked = t.p.executeJavaScript('document.title')
  t.conn.withLogin.add('t')
  await expect(asked).rejects.toThrow('nothing of the page was given')
  const before = t.sent.length
  await expect(t.p.executeJavaScript('document.title')).rejects.toThrow('was done')
  await expect(t.p.sendCommand('Page.captureScreenshot')).rejects.toThrow()
  expect(t.sent.length).toBe(before)
})

it('starts our tab afresh once, however many steps ask at the same time', async () => {
  const t = tab()
  t.conn.withLogin.add('t')
  t.conn.tabs.set('t', { title: '', url: 'http://joe:hunter2@a.test/x' })
  await Promise.all([t.p.shedLogin(), t.p.shedLogin(), t.p.shedLogin()])
  expect(t.opened()).toEqual(['about:blank', 'http://a.test/x'])
  expect(t.p.hasLogin).toBe(false)
  await expect(t.p.executeJavaScript('1')).resolves.toBe('the page')
})

it('does not load the answer to a form again: it is refused, and left by going elsewhere', async () => {
  const t = tab()
  t.say('Network.requestWillBeSent', { type: 'Document', frameId: 't', request: { method: 'POST' } })
  t.conn.withLogin.add('t')
  await t.p.shedLogin()
  expect(t.opened()).toEqual([])
  await expect(t.p.executeJavaScript('1')).rejects.toThrow('The form was sent')
  await t.p.loadURL('http://a.test/on')
  expect(t.opened()).toEqual(['about:blank', 'http://a.test/on'])
})

it('never clears a tab the person opened', async () => {
  const t = tab(false)
  t.conn.withLogin.add('t')
  await t.p.shedLogin()
  expect(t.sent).toEqual([])
  await expect(t.p.executeJavaScript('1')).rejects.toThrow()
})
