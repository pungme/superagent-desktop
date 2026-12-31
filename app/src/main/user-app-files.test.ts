import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  APP_CSP,
  appPaths,
  applyData,
  keepVersion,
  listSource,
  newAppId,
  readAppFile,
  styleAddresses,
  readData,
  undoSteps,
  undoVersion,
  versionsOf,
  writeData,
  type AppPaths
} from './user-app-files'

const ID = 'aaaaaaaaaaaa'
const OTHER = 'bbbbbbbbbbbb'
it('a new app never gets an id its page cannot be opened at', () => {
  const made = ['907182622736', '845628931483', '90718262273a']
  expect(newAppId(() => made.shift()!)).toBe('90718262273a')
  expect(newAppId()).toMatch(/^(?=.*[a-f])[0-9a-f]{12}$/)
})
let root: string
let p: AppPaths
const at = (path: string, id = ID): ReturnType<typeof readAppFile> =>
  readAppFile(p.files, ID, `sa-app://${id}${path}`)
const page = (s: string): void => writeFileSync(join(p.files, 'index.html'), s)
const shown = (): string => readFileSync(join(p.files, 'index.html'), 'utf8')

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'uapps-'))
  p = appPaths(root, ID)
  mkdirSync(join(p.files, 'sub'), { recursive: true })
  page('one')
  writeFileSync(join(p.files, 'sub', 'a.js'), 'x')
  writeFileSync(p.data, '{"d:pin":"1234"}')
  mkdirSync(appPaths(root, OTHER).files, { recursive: true })
  writeFileSync(join(appPaths(root, OTHER).files, 'index.html'), 'other')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('only plain files of its own folder are served', () => {
  it('serves them', () => {
    expect(at('/')).toMatchObject({ ok: true, type: 'text/html; charset=utf-8' })
    expect(at('/sub/a.js?v=1#x')).toMatchObject({ ok: true, type: 'text/javascript; charset=utf-8' })
  })
  it.each([
    '/../data.json',
    '/%2e%2e/data.json',
    '/..%2fdata.json',
    '/%2e%2e%2fdata.json',
    '/sub/..%2f..%2fdata.json',
    '/%252e%252e/data.json',
    '/..%5cdata.json',
    '/sub%00.js',
    `/..%2f..%2f${OTHER}%2ffiles%2findex.html`,
    '//etc/hosts',
    '/%2fetc%2fhosts',
    '/%ff',
    '/sub',
    '/nothing.html'
  ])('refuses %s', (path) => expect(at(path).ok).toBe(false))
  it('refuses another app, another scheme and credentials', () => {
    expect(at('/index.html', OTHER)).toMatchObject({ ok: false, status: 403 })
    for (const u of [
      `file://${p.data}`,
      `https://${ID}/index.html`,
      `sa-app://x@${ID}/index.html`,
      'nonsense'
    ])
      expect(readAppFile(p.files, ID, u).ok).toBe(false)
  })
  it('refuses links that lead out, to a file or through a folder', () => {
    symlinkSync(p.data, join(p.files, 'd.json'))
    symlinkSync('../data.json', join(p.files, 'rel.json'))
    symlinkSync(appPaths(root, OTHER).files, join(p.files, 'other'))
    symlinkSync('/etc', join(p.files, 'etc'))
    for (const f of ['/d.json', '/rel.json', '/other/index.html', '/etc/hosts'])
      expect(at(f), f).toMatchObject({ ok: false, status: 403 })
  })
  it('refuses hidden files, pipes and files that are too big', () => {
    writeFileSync(join(p.files, '.env'), 'KEY=1')
    execFileSync('mkfifo', [join(p.files, 'pipe')])
    writeFileSync(join(p.files, 'big.js'), Buffer.alloc(2 * 1024 * 1024 + 1))
    expect(at('/.env').ok).toBe(false)
    expect(at('/pipe').ok).toBe(false)
    expect(at('/big.js')).toMatchObject({ ok: false, status: 413 })
  })
  it('refuses an id that is a path', () => {
    for (const id of ['..', '../x', '', 'a/b']) expect(() => appPaths(root, id)).toThrow()
  })
  it('its policy allows no other address', () => {
    expect(APP_CSP).toContain("default-src 'none'")
    expect(APP_CSP).not.toMatch(/https?:|\*|unsafe-eval|wss?:/)
  })
  it('knows when the source is too much', () => {
    expect(listSource(p.files).over).toBe(false)
    for (let i = 0; i < 301; i++) writeFileSync(join(p.files, `f${i}.txt`), '')
    expect(listSource(p.files).over).toBe(true)
  })
})

describe('Undo', () => {
  it('goes back one change at a time and leaves the data alone', () => {
    expect(keepVersion(p)).toBe(true)
    expect(keepVersion(p)).toBe(false)
    expect(undoSteps(p)).toBe(0)
    page('two')
    writeFileSync(join(p.files, 'new.js'), 'n')
    keepVersion(p)
    page('three')
    keepVersion(p)
    expect(undoSteps(p)).toBe(2)
    undoVersion(p)
    expect(shown()).toBe('two')
    undoVersion(p)
    expect(shown()).toBe('one')
    expect(existsSync(join(p.files, 'new.js'))).toBe(false)
    expect(existsSync(join(p.files, 'sub', 'a.js'))).toBe(true)
    expect(undoVersion(p)).toBe(false)
    expect(readFileSync(p.data, 'utf8')).toBe('{"d:pin":"1234"}')
    expect(readdirSync(p.dir).sort()).toEqual(['data.json', 'files', 'history'])
  })
  it('undoes edits of a turn that was cut before it was kept', () => {
    keepVersion(p)
    page('half')
    expect(undoSteps(p)).toBe(1)
    undoVersion(p)
    expect(shown()).toBe('one')
  })
  it('keeps ten steps, and never what a link points at', () => {
    symlinkSync(p.data, join(p.files, 'd.json'))
    for (let i = 0; i < 15; i++) {
      page(`v${i}`)
      keepVersion(p)
    }
    expect(versionsOf(p)).toHaveLength(11)
    expect(undoSteps(p)).toBe(10)
    expect(existsSync(join(p.history, '15', 'd.json'))).toBe(false)
  })
})

describe('what an app keeps', () => {
  it('is checked again in main', () => {
    const d = readData(p)
    expect(d['d:pin']).toBe('1234')
    const next = applyData(d, [
      ['d:a', '1'],
      ['d:pin', null],
      ['__proto__', '"x"']
    ])
    expect(next.ok && Object.keys(next.data).sort()).toEqual(['__proto__', 'd:a'])
    expect(({} as Record<string, unknown>).x).toBeUndefined()
    for (const bad of [null, 'x', [['', '1']], [['k', 1]], [['k'.repeat(301), '1']], [[1, '1']]])
      expect(applyData(d, bad).ok).toBe(false)
    expect(applyData(d, [['big', 'x'.repeat(5 * 1024 * 1024)]]).ok).toBe(false)
    expect(
      applyData(
        d,
        Array.from({ length: 5001 }, (_, i) => [`k${i}`, '1'])
      ).ok
    ).toBe(false)
  })
  it('writes and reads back, keeps an unreadable file aside, never remakes a deleted folder', () => {
    writeData(p, { a: '1' })
    expect({ ...readData(p) }).toEqual({ a: '1' })
    writeFileSync(p.data, '{broken')
    expect({ ...readData(p) }).toEqual({})
    expect(readdirSync(p.dir).some((f) => f.includes('unreadable'))).toBe(true)
    rmSync(p.dir, { recursive: true })
    writeData(p, { a: '1' })
    expect(existsSync(p.dir)).toBe(false)
  })
})

describe('the style files a page names (is it made for the dark?)', () => {
  const own = (f: string): string => `sa-app://${ID}/${f}`
  it('few, short, and each file once', () => {
    expect(styleAddresses([own('a.css'), own('a.css?1'), own('a.css#x'), own('b.css')])).toEqual([own('a.css'), own('b.css')])
    expect(styleAddresses(Array.from({ length: 100_000 }, (_, i) => own(`${i}.css`)))).toHaveLength(50)
    expect(styleAddresses([own('a/'.repeat(4_000_000)), own('b.css')])).toEqual([own('b.css')])
  })
  it('nothing but a list of words', () => {
    for (const said of [true, null, 'x', { length: 9 }, [1, null, { toString: () => own('a.css') }]]) expect(styleAddresses(said)).toEqual([])
  })
})
