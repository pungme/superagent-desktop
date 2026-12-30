import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { addAside, asideText, type Aside,
  MAX_PARTS, PART_CHARS, PIECE_BYTES, Parts, dataRev, filePiece, hashOf, joinChanges, openAnswer, pageOf, pieceOf, readChanges, wellFormed,
  type PhoneChange
} from './apps-core'
import { RELAY_FRAME_MAX, sealedLength } from './fit-frame'

const root = mkdtempSync(join(tmpdir(), 'phone-apps-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const ID = 'abcdefabcdef'
let dir = ''
let n = 0
beforeEach(() => {
  dir = join(root, String(n++), 'files')
  mkdirSync(dir, { recursive: true })
})
const page = (): Exclude<ReturnType<typeof pageOf>, string> => {
  const p = pageOf(ID, dir)
  if (typeof p === 'string') throw new Error(p)
  return p
}

describe('the pages of an app, for the phone', () => {
  it('sends a small app whole in one answer, and nothing the phone holds already', () => {
    writeFileSync(join(dir, 'index.html'), '<p>hi')
    mkdirSync(join(dir, 'a b'))
    writeFileSync(join(dir, 'a b', 'ü#1.js'), 'x')
    const data = { 'd:items': '[1]' }
    const a = openAnswer(ID, dir, page(), data, { files: [] })
    expect(a.files.map((f) => [f.path, Buffer.from(f.body!, 'base64').toString()])).toEqual([
      ['a b/ü#1.js', 'x'],
      ['index.html', '<p>hi']
    ])
    expect(JSON.parse(a.data.text!)).toEqual(data)
    const b = openAnswer(ID, dir, page(), data, { files: a.files.map((f) => f.hash), data: a.data.rev })
    expect(b.files.every((f) => f.body === undefined)).toBe(true)
    expect(b.data.text).toBeUndefined()
  })
  it('never sends a link out of the folder, a hidden file, or anything else of the app', () => {
    writeFileSync(join(dir, 'index.html'), 'x')
    writeFileSync(join(dir, '.secret'), 'no')
    writeFileSync(join(dir, '..', 'data.json'), 'no')
    symlinkSync(join(dir, '..', 'data.json'), join(dir, 'out.json'))
    expect(page().files.map((f) => f.path)).toEqual(['index.html'])
    for (const p of ['../data.json', '..%2fdata.json', 'out.json', '.secret', '/etc/hosts', ''])
      expect(filePiece(ID, dir, p, hashOf('no'), 0)).toBeNull()
  })
  it('says what cannot be opened', () => {
    expect(pageOf(ID, dir)).toBe('empty')
    for (let i = 0; i < 3; i++) writeFileSync(join(dir, `${i}.png`), Buffer.alloc(1_900_000))
    expect(pageOf(ID, dir)).toBe('big')
  })
  it('sees a change of a file', () => {
    writeFileSync(join(dir, 'index.html'), 'one')
    const a = page().rev
    expect(page().rev).toBe(a)
    writeFileSync(join(dir, 'index.html'), 'three')
    expect(page().rev).not.toBe(a)
  })
  it('hands a large file over in pieces that join to the same, each within one message of the relay', () => {
    writeFileSync(join(dir, 'index.html'), 'x')
    const big = Buffer.from(Array.from({ length: 900_001 }, (_, i) => (i * 7919) % 256))
    writeFileSync(join(dir, 'big.png'), big)
    const f = page().files.find((x) => x.path === 'big.png')!
    const got: Buffer[] = []
    for (let at = 0; at < f.size; ) {
      const p = filePiece(ID, dir, 'big.png', f.hash, at)!
      expect(sealedLength(JSON.stringify(p))).toBeLessThan(RELAY_FRAME_MAX)
      got.push(Buffer.from(p.body, 'base64'))
      at += got.at(-1)!.length
    }
    expect(got.length).toBe(Math.ceil(big.length / PIECE_BYTES))
    expect(Buffer.concat(got).equals(big)).toBe(true)
    writeFileSync(join(dir, 'big.png'), 'changed')
    expect(filePiece(ID, dir, 'big.png', f.hash, 0)).toBeNull()
  })
  it('keeps the fullest first answer within one message', () => {
    writeFileSync(join(dir, 'index.html'), Buffer.alloc(PIECE_BYTES / 2, 'a'))
    for (let i = 0; i < 298; i++) writeFileSync(join(dir, `${'n'.repeat(100)}${i}.js`), String(i))
    const data = { 'd:x': JSON.stringify('"'.repeat(20_000)) }
    expect(sealedLength(JSON.stringify(openAnswer(ID, dir, page(), data, { files: [] })))).toBeLessThan(RELAY_FRAME_MAX)
  })
  it('cuts what the app keeps on bytes, not letters', () => {
    const d = { 'd:x': JSON.stringify('ü€😀'.repeat(60_000)) }
    const b = Buffer.from(JSON.stringify(d))
    const parts: Buffer[] = []
    for (let at = 0; at < b.length; at += parts.at(-1)!.length)
      parts.push(Buffer.from(pieceOf(b, dataRev(d), at)!.body, 'base64'))
    expect(JSON.parse(Buffer.concat(parts).toString())).toEqual(d)
  })
})

describe('saving from the phone', () => {
  const items = '[{"id":1}]'
  it('writes only over the value the phone started from', () => {
    const mac = { 'd:items': '[{"id":1},{"id":2}]' }
    expect(joinChanges(mac, [['d:items', '[{"id":1},{"id":3}]', hashOf(items)]])).toEqual({ ok: false, conflict: ['d:items'] })
    expect(joinChanges(mac, [['d:items', 'x', null]])).toEqual({ ok: false, conflict: ['d:items'] })
    expect(joinChanges({}, [['d:items', 'x', hashOf(items)]])).toEqual({ ok: false, conflict: ['d:items'] })
  })
  it('takes all of a save or none of it', () => {
    const mac = { a: '1', b: '2' }
    const r = joinChanges(mac, [['a', '9', hashOf('1')], ['b', '9', hashOf('7')]])
    expect(r).toEqual({ ok: false, conflict: ['b'] })
    expect(mac).toEqual({ a: '1', b: '2' })
  })
  it('is the same save when it comes twice', () => {
    const c: PhoneChange[] = [['a', '2', hashOf('1')], ['gone', null, hashOf('x')], ['new', '3', null]]
    const once = joinChanges({ a: '1', gone: 'x' }, c)
    expect(once).toMatchObject({ ok: true, data: { a: '2', new: '3' } })
    if (once.ok) expect(joinChanges(once.data, c)).toMatchObject({ ok: true, keys: [] })
  })
  it('does not take the keys every object has for entries', () => {
    expect(joinChanges({}, [['toString', '1', null], ['__proto__', '2', null]])).toMatchObject({ ok: true })
    const r = joinChanges({}, [['__proto__', '2', null]])
    if (r.ok) expect(JSON.stringify(r.data)).toBe('{"__proto__":"2"}')
  })
  it('says it is full, with the limit the Mac has', () => {
    expect(joinChanges({}, [['a', 'x'.repeat(5 * 1024 * 1024), null]])).toEqual({ ok: false, full: true })
  })
  it('reads only what a save looks like', () => {
    expect(readChanges('[["a","1",null]]')).toEqual([['a', '1', null]])
    for (const t of ['', '{}', '[["a"]]', '[["",null,null]]', '[["a",1,null]]', `[["${'k'.repeat(301)}","1",null]]`, '[["a","1",5]]'])
      expect(readChanges(t)).toBeNull()
  })
  it('joins parts in order, whatever was sent twice', () => {
    const p = new Parts()
    expect(p.add('ph', 's', 0, 3, 'a')).toBe('more')
    expect(p.add('ph', 's', 1, 3, 'b')).toBe('more')
    expect(p.add('ph', 's', 1, 3, 'b')).toBe('more')
    expect(p.add('ph', 's', 2, 3, 'c')).toBe('abc')
  })
  it('starts again when a part is missing, late or of another save', () => {
    const p = new Parts()
    expect(p.add('ph', 's', 1, 2, 'b')).toBeNull()
    p.add('ph', 's', 0, 3, 'a')
    expect(p.add('ph', 's', 2, 3, 'c')).toBeNull()
    expect(p.add('ph', 'other', 1, 3, 'c')).toBeNull()
    expect(p.add('else', 's', 1, 3, 'b')).toBeNull()
    p.add('ph', 'q', 0, 2, 'a', 0)
    expect(p.add('ph', 'q', 1, 2, 'b', 200_000)).toBeNull()
    expect(p.add('ph', 'q', 0, MAX_PARTS + 1, 'a')).toBeNull()
    expect(p.add('ph', 'q', 0, 1, 'a'.repeat(PART_CHARS + 1))).toBeNull()
  })
})

describe('half letters', () => {
  const half = '\ud83c'
  it('are made whole for the phone, and names stay apart', () => {
    const d = { [`l:${half}`]: `a${half}`, 'l:\ufffd': 'was here', 'd:ok': '"🎉"' }
    expect(wellFormed(d)).toEqual({ 'l:\ufffd\ufffd': 'a\ufffd', 'l:\ufffd': 'was here', 'd:ok': '"🎉"' })
    expect(wellFormed(d)).toBe(wellFormed(d))
  })
  it('leaves everything else alone, the same object', () => {
    const d = { 'd:é': '1', 'd:e\u0301': '2' }
    expect(wellFormed(d)).toBe(d)
  })
})

describe('what an older page on the Mac had', () => {
  const none = { entries: {}, skipped: 0 }
  it('keeps the first and the newest, and counts the rest', () => {
    let a = none as Aside
    for (let i = 0; i < 8; i++) a = addAside(a, [['d:list', `v${i}`]])
    expect(a).toEqual({ entries: { 'd:list': ['v0', 'v4', 'v5', 'v6', 'v7'] }, skipped: 3 })
    expect(addAside(a, [['d:list', 'v7']])).toBe(a)
    expect(asideText(addAside(none, [['d:a', '1'], ['l:b', '2']]))).toBe('a: 1\nb: 2')
  })
  it('stays within one app\'s room, without losing the first', () => {
    const mb = (c: string): string => c.repeat(1.6 * 1024 * 1024)
    let a = none as Aside
    for (const c of 'abcdef') a = addAside(a, [['d:x', mb(c)]])
    expect(a.entries['d:x'].map((v) => v[0])).toEqual(['a', 'e', 'f'])
    expect(a.skipped).toBe(3)
    a = addAside(a, [['d:y', mb('y')]])
    expect(a.skipped).toBe(4)
    expect(Buffer.byteLength(JSON.stringify(a))).toBeLessThanOrEqual(5 * 1024 * 1024)
  })
  it('takes thousands at once without holding the Mac up', () => {
    const at = performance.now()
    const many = addAside(none, Array.from({ length: 5000 }, (_, i) => [`d:${i}`, 'x'.repeat(100)]))
    expect([Object.keys(many.entries).length, many.skipped]).toEqual([5000, 0])
    const big = addAside(none, Array.from({ length: 6000 }, (_, i) => [`d:€${i}`, `"${'é'.repeat(500)}`]))
    expect(performance.now() - at).toBeLessThan(500)
    const n = Object.keys(big.entries).length
    expect(n + big.skipped).toBe(6000)
    // Counted right: as good as full, and never over.
    const size = Buffer.byteLength(JSON.stringify(big))
    expect(size).toBeLessThanOrEqual(5 * 1024 * 1024)
    expect(size).toBeGreaterThan(5 * 1024 * 1024 - 3000)
  })
})

it('writes a phone change under the name it has on the Mac, and nothing else', () => {
  const half = 'd:x\ud83c', d = { [half]: 'one', 'd:v': 'cut \ud83c', 'd:a': '1' }
  const j = joinChanges(d, [['d:x\ufffd', 'two', hashOf('one')]])
  expect(j).toEqual({ ok: true, keys: [half], data: { [half]: 'two', 'd:v': 'cut \ud83c', 'd:a': '1' } })
})
