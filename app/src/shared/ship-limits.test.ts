import { describe, expect, it } from 'vitest'
import { isFinal, isLogOut, isLogOutAddress, isSecret, linkStop, plainAddress, sameApp, shipHandIn, shipId, shipRequest, viteSocket } from './ship-limits'

const own = 'http://127.0.0.1:4173'
const ask = (method: string, url: string, c: object = {}, page = false): string => shipRequest({ method, url, page }, { origin: own, live: false, ...c })

describe('what leaves the browser of a check', () => {
  it('reads go, and sending to the app is asked once', () => {
    for (const m of ['GET', 'HEAD', 'OPTIONS']) expect(ask(m, `${own}/a`)).toBe('go')
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE', 'PURGE']) {
      expect(ask(m, `${own}/pay`)).toBe('ask')
      expect(ask(m, `${own}/pay`, { yes: true })).toBe('go')
      expect(ask(m, `${own}/pay`, { yes: false })).toBe('stop')
    }
  })
  it('nothing is sent anywhere else, whatever the person allowed', () => {
    for (const u of ['http://live-shop.invalid/charge', 'http://127.0.0.1:9999/wipe', 'https://127.0.0.1:4173/pay', 'http://127.0.0.1:4173.example.com/'])
      expect(ask('POST', u, { yes: true }), u).toBe('stop')
    expect(ask('POST', 'https://shop.example/x', { origin: 'https://shop.example', live: true, yes: true })).toBe('stop')
  })
  it('sockets to the app alone, no other kind of address, and no page of another place', () => {
    // Over its own socket it can send anything: asked about like a POST.
    for (const p of ['/hmr', '/ws', '/', '/live', '/_next/webpack-hmr/x', '/?token=a']) {
      expect(ask('GET', `ws://127.0.0.1:4173${p}`), p).toBe('ask')
      expect(ask('GET', `ws://127.0.0.1:4173${p}`, { yes: true }), p).toBe('go')
      expect(ask('GET', `ws://127.0.0.1:4173${p}`, { yes: false }), p).toBe('stop')
    }
    // The reload sockets of Next and Vite, by their exact form.
    // Only for a project whose start command runs the one or the other: any server can use the same form.
    const vite = { method: 'GET', url: 'ws://127.0.0.1:4173/?token=Ab_1-c2d3e4', reload: true }
    for (const [dev, next, token] of [['next', 'go', 'ask'], ['vite', 'ask', 'go'], [undefined, 'ask', 'ask']] as const) {
      expect(ask('GET', 'ws://127.0.0.1:4173/_next/webpack-hmr', { dev }), String(dev)).toBe(next)
      expect(shipRequest(vite, { origin: own, live: false, dev }), String(dev)).toBe(token)
    }
    expect(viteSocket('ws://127.0.0.1:4173/base/?token=Ab_1-c2d3e4')).toEqual({ client: `${own}/base/@vite/client`, line: 'const wsToken = "Ab_1-c2d3e4";' })
    for (const p of ['/', '/live', '/?token=a', '/?token=Ab_1-c2d3e4&order=1', '/?token=Ab%22;c2d3e4']) expect(viteSocket(`ws://127.0.0.1:4173${p}`), p).toBeNull()
    for (const u of ['ws://live-shop.invalid/s', 'wss://127.0.0.1:4173/s', 'ftp://127.0.0.1/', 'mailto:a@example.com', 'file:///etc/passwd', 'x']) expect(ask('GET', u, { yes: true }), u).toBe('stop')
    expect(ask('GET', 'wss://shop.example/s', { origin: 'https://shop.example', live: true })).toBe('stop')
    expect(ask('GET', 'https://example.com/', {}, true)).toBe('stop')
    expect(ask('GET', 'https://cdn.example.com/a.js')).toBe('go')
    expect(shipRequest({ method: 'GET', url: own }, { live: false })).toBe('stop')
  })
})
it('reads from other places on this Mac and in the network are not the app’s to make', () => {
  for (const u of ['http://127.0.0.1:9000/wipe', 'http://localhost:4173/x', 'http://[::1]:5000/', 'http://api.localhost:3000/']) expect(ask('GET', u, { yes: true }), u).toBe('whose')
  for (const u of ['http://192.168.1.1/reboot', 'http://10.0.0.7/', 'http://172.20.0.2/', 'http://169.254.169.254/latest', 'http://nas.local/', 'http://printer/', 'http://[fe80::1]/', 'http://[fd00::1]/']) expect(ask('GET', u, { yes: true }), u).toBe('stop')
  for (const u of ['https://cdn.example.com/a.js', 'https://172.217.1.1/', 'https://8.8.8.8/']) expect(ask('GET', u), u).toBe('go')
})
it('an address is kept without its keys', () => {
  expect(plainAddress('https://shop.example/a?token=x#y')).toBe('https://shop.example/a')
  expect(plainAddress('https://me:pw@shop.example/a')).toBe('https://shop.example/a')
})
it('only the same app under another name is the same app', () => {
  for (const [a, b] of [['http://shop.example', 'https://www.shop.example/x'], ['http://localhost:3000', 'http://127.0.0.1:3000/']]) expect(sameApp(a, b)).toBe(true)
  for (const [a, b] of [['https://shop.example', 'http://shop.example'], ['http://localhost:3000', 'http://localhost:3001'], ['https://shop.example', 'https://shop.example.evil.example'], ['http://localhost:3000', 'https://shop.example']]) expect(sameApp(a, b)).toBe(false)
})
it('links that do something, by their address', () => {
  for (const p of ['/items/1/archive', '/reset-demo', '/approve?id=3', '/delete/9', '/logout', '/a?action=delete', '/a?logout=1', '/#/logout', '/account.delete', '/orders/3/ship', '/invoice/3/mark-paid', '/empty-cart', '/seed', '/switch/plan', '/impersonate/4']) expect(linkStop(own + p), p).toBe('acts')
  expect(linkStop(`${own}/menu.pdf`)).toBe('file')
  for (const p of ['/', '/orders', '/blog/how-to-delete-old-photos', '/post-office', '/#/menu']) expect(linkStop(own + p), p).toBeNull()
})
it('words of a last step, in several languages', () => {
  for (const w of ['Pay now', 'Erase everything', 'Confirm booking', 'Löschen', 'Acheter', 'Continue · pay']) expect(isFinal(w), w).toBe(true)
  for (const w of ['Continue', 'Sender', 'Payments due soon list'.slice(9), 'Add Espresso']) expect(isFinal(w), w).toBe(false)
})
it('Log out is known by its words, and signing something off is none', () => {
  for (const w of ['Log out', 'Logout', 'Log off', 'Sign out', 'Abmelden']) expect(isLogOut(w), w).toBe(true)
  for (const w of ['Sign off', 'Signoff', 'Sign off invoice', 'Log out everybody']) expect(isLogOut(w), w).toBe(false)
  expect([isLogOutAddress(`${own}/sign-off`), isLogOutAddress(`${own}/sign-out`)]).toEqual([false, true])
})
it('files with keys, and not their examples', () => {
  for (const p of ['/w/.env', '.env.local', 'a/id_rsa', 'x/.ssh/config', 'certs/a.pem', 'HEAD:.env', '.npmrc', 'credentials.json', '.git/config', 'config/database.yml', 'appsettings.json', 'appsettings.Production.json', 'terraform.tfvars', 'firebase-adminsdk.json', 'shop-firebase-adminsdk-x1.json', 'HEAD:config/prod.secrets.yml']) expect(isSecret(p), p).toBe(true)
  for (const p of ['.env.example', 'src/environment.ts', 'src/keyboard.ts', 'tokens.css', 'package.json']) expect(isSecret(p), p).toBe(false)
})
const C = 'c-0a1b2c3d'
const OLD = 'c-99999999'
const at = { check: C, today: '2026-12-31', checks: [{ id: OLD, where: '/shop' }, { id: 'c-88888888', where: '/blog' }, { id: C, where: '/shop' }], problems: [{ id: `${OLD}-s2-status`, check: OLD, title: 'A' }, { id: 'cart total', check: OLD, title: 'B' }, { id: 'old-one', check: OLD, title: 'C' }, { id: 'c-88888888-a-x', check: 'c-88888888', title: 'D' }, { id: `${C}-s1-status`, check: C, title: 'C2' }] as Record<string, unknown>[] }
const handIn = (put: object, more: object = {}): Record<string, Record<string, unknown>[]> | string => {
  const r = shipHandIn(put as Record<string, unknown>, { ...at, ...more })
  return 'no' in r ? r.no : r.put
}
it('what was measured is not the agent’s to change', () => {
  for (const id of [`${C}-s2-status`, `${C}-s1`, `${C}-m1`, `${C}-x1`]) for (const l of ['problems', 'screens', 'skipped', 'notes']) expect(handIn({ [l]: [{ id, check: C }] }), `${l} ${id}`).toMatch(/was measured/)
  expect(handIn({ problems: [{ id: `${C}-s1-status`, gone: 'today', goneIn: C }] })).toMatch(/earlier check/)
  expect(handIn({ checks: [{ id: C, looked: true }] })).toMatch(/Only Superagent/)
  for (const off of [true, false]) expect(handIn({ checks: [{ id: C, off }] })).toMatch(/Only Superagent/)
  expect(handIn({ checks: [{ id: OLD, ended: true }] })).toMatch(/begun by the person/)
  expect(handIn({ checks: [{ id: C, kind: 'mac' }] }, { kind: 'web' })).toMatch(/stays one/)
  expect(handIn({ checks: [{ id: C, kind: 'live' }] })).toMatch(/stays one/)
  expect(handIn({ checks: [{ id: C, kind: 'mac' }] })).toEqual({ checks: [{ id: C, kind: 'mac' }] })
  for (const ended of [false, 'true', 1, null]) expect(handIn({ checks: [{ id: C, ended }] })).toMatch(/ended/)
  expect(handIn({ screens: [{ id: 'a', check: C, picture: 'data:' }] })).toMatch(/ship_picture/)
  // What stands in the headline as left alone on purpose is Superagent's list, never the agent's.
  expect(handIn({ skipped: [{ id: 'a', check: C, what: 'Payment', aside: 'yes' }] })).toMatch(/Only Superagent/)
  for (const list of ['tofix', 'constructor', '__proto__x', 'toString']) expect(handIn({ [list]: [] })).toMatch(/no list/)
  for (const all of [{}, 'x', [null], [[]], ['x']]) expect(handIn({ problems: all })).toMatch(/list of entries/)
})
it('an id is plain letters, digits and "-", in every list, before anything else is looked at', () => {
  const m = `${C}-s2-status`
  const odd = [` ${m}`, `${m} `, `\t${m}`, `\n${m}`, `x\n${m}`, `\u00a0${m}`, `\u200b${m}`, `\ufeff${m}`, `\u2003${m}`, `${C}-s٣`, 'с-0a1b2c3d-s1', 'cart total', 'cart_total', 'cart.total', 'é', '-a', '', 'a'.repeat(81), 7, null, undefined, true, [m], { toString: () => m }]
  for (const id of odd) {
    for (const l of ['checks', 'screens', 'problems', 'skipped', 'notes']) expect(handIn({ [l]: [{ id, nonsense: 1 }] }), `${l} ${JSON.stringify(id)}`).toMatch(/plain letters/)
    // Nor as an old one that is gone, nor as the screen of a problem, nor behind a good entry.
    expect(handIn({ problems: [{ id, gone: 'today', goneIn: C }] })).toMatch(/plain letters/)
    expect(handIn({ screens: [{ id: 'fine', nonsense: 1 }], problems: [{ id }] })).toMatch(/plain letters/)
    if (id !== undefined && id !== '') expect(handIn({ problems: [{ id: 'a', screen: id }] }), JSON.stringify(id)).toMatch(/plain letters/)
  }
  expect(shipId('a'.repeat(61), C)).toHaveProperty('no')
})
it('an entry of the agent is of its own check alone', () => {
  const row = { title: 'x', weight: 'stops', seen: 2 }
  expect(handIn({ problems: [{ id: 'cart-total', ...row }], screens: [{ id: 'cart', check: C, name: 'Cart', state: 'fine' }] })).toEqual({ problems: [{ id: `${C}-a-cart-total`, check: C, ...row }], screens: [{ id: `${C}-a-cart`, check: C, name: 'Cart', state: 'fine' }] })
  // The same id in the next check is another entry, and the one it was given back is itself.
  expect(shipId('cart-total', OLD)).toEqual({ id: `${OLD}-a-cart-total` })
  expect(shipId(`${C}-a-cart-total`, C)).toEqual({ id: `${C}-a-cart-total` })
  for (const id of [`${OLD}-a-cart-total`, `${OLD}-s1`, OLD, C, `${C}-s`, `${C}-a`]) expect(shipId(id, C), id).toHaveProperty('no')
  for (const check of [OLD, ` ${C}`, `${C} `, '', null, 7]) for (const l of ['problems', 'screens', 'skipped', 'notes']) expect(handIn({ [l]: [{ id: 'a', check }] })).toMatch(/This check has the id/)
  const screen = (s: string): unknown => { const r = handIn({ problems: [{ id: 'a', screen: s }] }); return typeof r === 'string' ? r : r.problems[0].screen }
  expect([screen('cart'), screen(`${C}-s2`), screen(`${C}-a-cart`)]).toEqual([`${C}-a-cart`, `${C}-s2`, `${C}-a-cart`])
  expect(screen(`${OLD}-s2`)).toMatch(/screen/)
})
it('gone is said of a problem that is there, of an earlier check of the same app, and changes nothing else', () => {
  const gone = (id: string, more: object = {}, x: object = {}): unknown => handIn({ problems: [{ id, gone: 'today', goneIn: C, ...x }] }, more)
  const ok = (id: string): object => ({ problems: [{ id, gone: '2026-12-31', goneIn: C }] })
  for (const id of [`${OLD}-s2-status`, 'old-one']) expect(gone(id)).toEqual(ok(id))
  // The day is main's.
  expect(gone('old-one', {}, { gone: '2031-01-01' })).toEqual(ok('old-one'))
  expect(gone('nobody')).toMatch(/no problem/)
  expect(gone('c-88888888-a-x')).toMatch(/another app/)
  for (const x of [{ gone: '' }, { gone: null }, { gone: 'yes' }, { goneIn: OLD }, { goneIn: ` ${C}` }, { title: 'x' }, { check: C }, { seen: 0 }]) expect(gone('old-one', {}, x), JSON.stringify(x)).toMatch(/nothing else/)
  const p = (o: object): object => ({ problems: [{ ...at.problems[2], ...o }] })
  expect(gone('old-one', p({ gone: '2026-12-30', goneIn: 'c-88888888' }))).toMatch(/already/)
  expect(gone('old-one', p({ gone: '2026-12-30', goneIn: 'c-77777777' }))).toEqual(ok('old-one'))
  expect(gone('old-one', { problems: [at.problems[2], { id: `${C}-s3-status`, check: C, title: 'C' }] })).toMatch(/itself/)
  // Its check was removed, or came later.
  expect(gone('old-one', { checks: at.checks.slice(1) })).toMatch(/no problem/)
  expect(gone('old-one', { checks: [...at.checks].reverse() })).toMatch(/no problem/)
})
it('after the end, what it found is not made smaller', () => {
  const my = (l: string, o: object): object => ({ [l]: [{ id: `${C}-a-a`, check: C, ...o }] })
  const over = (now: string, was: object, x: object, end = true): unknown => {
    const r = handIn({ [now]: [{ id: 'a', ...x }] }, { checks: [{ id: C, ...(end ? { over: 5 } : {}) }], problems: [], ...my(now, was) })
    return typeof r === 'string' ? /not made smaller/.test(r) : false
  }
  const bug = { title: 'x', weight: 'stops', seen: 2 }
  for (const [l, was, x, no] of [
    ['problems', bug, { weight: 'small' }, true], ['problems', bug, { seen: 1 }, true], ['problems', bug, { seen: 'none' }, true], ['problems', bug, { weight: 'small', seen: 9 }, true],
    ['problems', { title: 'x', weight: 'stops' }, { seen: 0 }, true], ['problems', { title: 'x', weight: 'stops' }, { seen: 1 }, false],
    ['problems', bug, { ...bug, seen: 3 }, false], ['problems', { ...bug, weight: 'small', seen: 1 }, bug, false],
    ['skipped', { what: 'Payment' }, { what: 'Log out' }, true], ['skipped', { what: 'Payment' }, { what: 'Payment', why: 'x' }, false],
    ['screens', { name: 'A', state: 'unopened' }, { state: 'fine' }, true], ['screens', { name: 'A', state: 'trying' }, { state: 'fine' }, true], ['screens', { name: 'A', state: 'unopened' }, { name: 'B' }, true], ['screens', { name: 'A', state: 'fine' }, { state: 'problem' }, false]
  ] as const) {
    expect(over(l, was, x), `${l} ${JSON.stringify(x)}`).toBe(no)
    // While it goes on, trying again may show that it was less.
    expect(over(l, was, x, false)).toBe(false)
  }
  const done = { checks: [{ id: C, over: 5 }] }
  expect(handIn({ problems: [{ id: 'new', ...bug }] }, { ...done, problems: [] })).toHaveProperty('problems')
  for (const failed of [' ', 0, false]) expect(handIn({ checks: [{ id: C, failed }] }, done)).toMatch(/not made smaller/)
})
it('words that would turn what stands beside them are straightened', () => {
  expect(handIn({ skipped: [{ id: 'a', what: 'Pay\u202ement\u0007', why: 'x' }] })).toEqual({ skipped: [{ id: `${C}-a-a`, check: C, what: 'Pay ment ', why: 'x' }] })
})
