import { describe, expect, it } from 'vitest'
import {
  goodAppPath,
  packApp,
  privateFindings,
  readPackage,
  type AppPackage
} from './user-app-package'

const enc = (s: string): Uint8Array => Buffer.from(s)
const base: AppPackage = {
  name: 'Bill',
  line: 'Split it',
  icon: 'money',
  color: 'teal',
  files: { 'index.html': enc('<p>hi</p>') }
}
const raw = (files: Record<string, string>, extra: object = {}): string =>
  JSON.stringify({ superagentApp: 1, name: 'x', files, ...extra })
const b64 = (s: string): string => Buffer.from(s).toString('base64')

describe('an app as a file', () => {
  it('comes back as it was packed', () => {
    const r = readPackage(packApp(base))
    expect(r.ok && r.app.name).toBe('Bill')
    expect(r.ok && Buffer.from(r.app.files['index.html']).toString()).toBe('<p>hi</p>')
  })
  it.each([
    ['name', { name: { toString: 1 } }],
    ['name', { name: ['x'] }],
    ['description', { line: { toString: 1 } }]
  ])('says in words that its %s is not text, instead of failing', (what, extra) => {
    expect(readPackage(raw({ 'index.html': b64('a') }, extra))).toEqual({
      ok: false,
      why: `This agent’s file is damaged: its ${what} is not text.`
    })
  })
  it('takes a file with no name, or an icon and colour it does not know', () => {
    const r = readPackage(raw({ 'index.html': b64('a') }, { name: null, icon: { toString: 1 }, color: { toString: 1 } }))
    expect(r.ok && [r.app.name, r.app.icon, r.app.color]).toEqual(['Agent', 'app', 'graphite'])
  })
  it('refuses paths that leave the folder, settings and orders for an agent', () => {
    for (const p of [
      '../x.js',
      '/etc/x.js',
      'a/../../x.js',
      '.claude/settings.json',
      '.mcp.json',
      'CLAUDE.md',
      'agents.txt',
      'sub/CLAUDE.local.md',
      'a\\b.js',
      'x.sh',
      'x.md',
      'a/.hidden.js',
      'run',
      'x.js ',
      '_agents/hooks.json',
      '_agent/plugins/p/plugin.json',
      'a/mcp_config.json'
    ])
      expect(goodAppPath(p), p).toBe(false)
    for (const p of ['index.html', 'js/app.mjs', 'img/a b.png', 'data.json'])
      expect(goodAppPath(p), p).toBe(true)
  })
  it('one bad entry refuses the whole file', () => {
    expect(readPackage(raw({ 'index.html': b64('a'), 'CLAUDE.md': b64('do this') })).ok).toBe(false)
    expect(readPackage(raw({ 'index.html': b64('a'), 'Index.html': b64('b') })).ok).toBe(false)
    expect(
      readPackage(raw({ 'index.html': b64('a'), 'x.js': b64('b'), 'x.js/y.js': b64('c') })).ok
    ).toBe(false)
    expect(readPackage(raw({ 'a.js': b64('a') })).ok).toBe(false)
    expect(readPackage('{"superagentApp":2}').ok).toBe(false)
    expect(readPackage('nonsense').ok).toBe(false)
  })
  it('cleans what is shown', () => {
    const r = readPackage(
      raw({ 'index.html': b64('a') }, { name: 'A\u202Eb\nc', icon: 'nope', color: 'nope' })
    )
    expect(r.ok && [r.app.name, r.app.icon, r.app.color]).toEqual(['A b c', 'app', 'graphite'])
  })
  it('finds what should not leave', () => {
    const f = privateFindings(
      {
        'index.html': enc(
          '<p>Rent €1,150.00</p><p>write ada@lovelace.org</p><p>Grandma Rosalind</p>'
        )
      },
      { 'd:people': JSON.stringify([{ name: 'Grandma Rosalind', drawer: 'top' }]) }
    )
    expect(f.map((x) => x.what).sort()).toEqual(
      ['Something you typed into it', 'An amount of money', 'An email address'].sort()
    )
    expect(privateFindings({ 'index.html': enc('<input placeholder="0.00">') }, {})).toEqual([])
  })
})
