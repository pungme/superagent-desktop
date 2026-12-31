import { describe, expect, it } from 'vitest'
import { handInRefusal, isFinal, isLogOut, isLogOutAddress, isSecret, linkStop, plainAddress, sameApp, shipRequest, viteSocket } from './ship-limits'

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
it('what was measured is not the agent’s to change', () => {
  const c = 'c-0a1b2c3d'
  const no = (put: object, kind?: string): string | null => handInRefusal(put as Record<string, unknown>, c, kind)
  expect(no({ screens: [{ id: 'cart', check: c, name: 'Cart', state: 'fine' }], problems: [{ id: 'p', check: c, title: 'x', seen: 2 }] })).toBeNull()
  expect(no({ problems: [{ id: `${c}-s2-status`, seen: 0 }] })).toMatch(/was measured/)
  for (const id of [`${c}-s1`, `${c}-m1`]) expect(no({ screens: [{ id, state: 'fine' }] })).toMatch(/was measured/)
  expect(no({ skipped: [{ id: `${c}-x1`, check: c, what: 'nothing' }] })).toMatch(/was measured/)
  expect(no({ problems: [{ id: `${c}-s2-status`, gone: 'today', goneIn: c }] })).toMatch(/earlier check/)
  expect(no({ problems: [{ id: 'c-99999999-s2-status', gone: 'today', goneIn: c }] })).toBeNull()
  expect(no({ checks: [{ id: c, looked: true }] })).toMatch(/Only Superagent/)
  expect(no({ checks: [{ id: 'c-99999999', ended: true }] })).toMatch(/begun by the person/)
  expect(no({ checks: [{ id: c, kind: 'mac' }] }, 'web')).toMatch(/stays one/)
  expect(no({ checks: [{ id: c, kind: 'mac' }] })).toBeNull()
  expect(no({ screens: [{ id: 'a', check: c, picture: 'data:' }] })).toMatch(/ship_picture/)
  // What stands in the headline as left alone on purpose is Superagent's list, never the agent's.
  expect(no({ skipped: [{ id: 'a', check: c, what: 'Payment', aside: 'yes' }] })).toMatch(/Only Superagent/)
  expect(no({ tofix: [] })).toMatch(/no list/)
})
