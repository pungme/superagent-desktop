import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ kv: new Map<string, string>(), touched: new Set<string>() }))
vi.mock('electron', () => ({ ipcMain: { handle: vi.fn(), on: vi.fn() } }))
vi.mock('../store', () => {
  const at = (k: string): string => (h.touched.add(k), k)
  return {
    kvGet: (k: string) => h.kv.get(at(k)),
    kvSet: (k: string, v: string) => void h.kv.set(at(k), v),
    kvDel: (k: string) => void h.kv.delete(at(k)),
    kvByPrefix: (p: string) => new Map([...h.kv].filter(([k]) => k.startsWith(at(p))))
  }
})
vi.mock('../util', () => ({ broadcastToWindows: vi.fn() }))

import { LIBRARY_PREFIX, LIBRARY_SEEDED, MAX_TEXT } from '../../shared/prompt-library'
import type { WireLibraryPrompt } from '../../shared/companion-protocol'
import { removePrompts, savePrompt } from '../prompt-library'
import { HEAD, LIST_BYTES, MAX_PROMPTS, libraryRpc } from './library-rpc'

type Any = Record<string, never>
const ok = (method: string, params?: unknown): Any => {
  const r = libraryRpc(method, params)
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`)
  return r.result as Any
}
const add = (text: string, name = ''): WireLibraryPrompt =>
  ok('prompts.save', { name, text }).prompt
const list = (): { rev: string; total: number; prompts: WireLibraryPrompt[] } =>
  ok('prompts.list') as never
const row = (id: string, text: string, at = 1): void =>
  void h.kv.set(
    LIBRARY_PREFIX + id,
    JSON.stringify({ id, name: id, text, createdAt: at, updatedAt: at })
  )

beforeEach(() => {
  h.kv.clear()
  h.kv.set(LIBRARY_SEEDED, '1')
  h.kv.set('cove.secret', 'not yours')
  h.touched.clear()
})

describe('the prompt library over the phone link', () => {
  it('lists what the Mac has, and nothing again while it is the same', () => {
    savePrompt({ name: 'On the Mac', text: 'Check [page] and `[code]`' })
    const { rev, prompts, total } = list()
    expect(total).toBe(1)
    expect(prompts[0]).toMatchObject({ name: 'On the Mac', blanks: ['[page]'] })
    expect(ok('prompts.list', { have: rev })).toEqual({ rev, same: true })
    ok('prompts.used', { id: prompts[0].id })
    expect(ok('prompts.list', { have: rev }).prompts).toHaveLength(1)
  })

  it('an edit from an old version changes nothing and hands back the newer one', () => {
    const p = add('First words')
    h.kv.set(LIBRARY_PREFIX + p.id, JSON.stringify({ ...p, text: 'Mac words', updatedAt: 9e12 }))
    const edit = { id: p.id, base: p.updatedAt, name: 'N', text: 'Phone words' }
    expect(ok('prompts.save', edit)).toMatchObject({ conflict: { text: 'Mac words' } })
    expect(list().prompts[0].text).toBe('Mac words')
    expect(ok('prompts.save', { ...edit, base: 9e12 })).toMatchObject({
      prompt: { text: 'Phone words', name: 'N' }
    })
    // Sent again because its answer was lost: saved already, not a conflict with itself.
    expect(ok('prompts.save', { ...edit, base: 9e12 })).toMatchObject({
      prompt: { text: 'Phone words' }
    })
    removePrompts([p.id])
    expect(ok('prompts.save', edit)).toEqual({ gone: true })
    expect(list().total).toBe(0)
  })

  it('the same new prompt sent twice is one', () => {
    const p = add('Once')
    expect(ok('prompts.save', { name: '', text: 'Once' })).toMatchObject({
      existed: true,
      prompt: { id: p.id }
    })
  })

  it('deletes and brings back, only what a phone deleted', () => {
    const p = add('Keep me', 'Mine')
    ok('prompts.remove', { id: p.id })
    ok('prompts.remove', { id: p.id })
    expect(list().total).toBe(0)
    expect(ok('prompts.restore', { id: p.id }).prompt).toMatchObject({ id: p.id, name: 'Mine' })
    expect(libraryRpc('prompts.restore', { id: 'never-there' })).toMatchObject({
      error: { code: 'gone' }
    })
  })

  it('a long prompt goes as its start, and whole when asked for', () => {
    row('long', 'a'.repeat(HEAD - 1) + '😀 [subject]')
    const p = list().prompts[0]
    expect(p).toMatchObject({ cut: true, length: HEAD + 11 })
    expect(p.text).toBe('a'.repeat(HEAD - 1))
    expect(p.blanks).toBeUndefined()
    const whole = ok('prompts.get', { id: 'long' })
    expect(whole).toMatchObject({ blanks: ['[subject]'] })
    expect(whole.cut).toBeUndefined()
  })

  it('stays far under the 2 MB a frame may have, whatever is in the library', () => {
    for (let i = 0; i < MAX_PROMPTS + 50; i++) row(`p${i}`, '語'.repeat(HEAD), i)
    const l = list()
    expect(l.prompts).toHaveLength(MAX_PROMPTS)
    expect(l.total).toBe(MAX_PROMPTS + 50)
    // The first ones come with their text, the rest with enough to know them by.
    expect(l.prompts[0].text).toHaveLength(HEAD)
    expect(l.prompts.at(-1)).toMatchObject({ cut: true })
    expect(Buffer.byteLength(JSON.stringify(l)) * 1.4).toBeLessThan(LIST_BYTES + 1_600_000)
    row('huge', '語'.repeat(MAX_TEXT), 9e12)
    expect(Buffer.byteLength(JSON.stringify(ok('prompts.get', { id: 'huge' }))) * 1.4).toBeLessThan(
      2_000_000
    )
  })

  it('refuses what is empty, too long, or one too many, in words', () => {
    const save = (text: string): unknown => libraryRpc('prompts.save', { name: '', text })
    expect(save('  \n')).toMatchObject({ error: { message: 'Write the prompt first.' } })
    expect(save('x'.repeat(MAX_TEXT + 1))).toMatchObject({
      error: { message: expect.stringContaining('too long') }
    })
    expect(save('x'.repeat(MAX_TEXT * 2 + 1))).toMatchObject({ ok: false })
    for (let i = 0; i < MAX_PROMPTS; i++) row(`p${i}`, `t${i}`)
    expect(save('one more')).toMatchObject({ error: { message: expect.stringContaining('full') } })
    // A full library can still be edited.
    expect(ok('prompts.save', { id: 'p1', base: 1, name: 'x', text: 'y' })).toHaveProperty('prompt')
  })

  it('reaches the library and nothing else, whatever id it is given', () => {
    const p = add('Mine')
    for (const id of ['../cove.secret', 'cove.secret', '', 'a b', 'x'.repeat(101), 5, null, {}])
      for (const m of ['get', 'save', 'remove', 'restore', 'used'])
        expect(libraryRpc(`prompts.${m}`, { id, name: 'x', text: 'y', base: 1 })).toMatchObject({
          ok: false,
          error: { code: 'bad-params' }
        })
    for (const m of ['get', 'save', 'remove', 'restore', 'used'])
      libraryRpc(`prompts.${m}`, { id: '__proto__', name: 'x', text: 'y', base: 1 })
    // Extra fields of a phone's own are not written.
    ok('prompts.save', { id: p.id, base: p.updatedAt, name: 'x', text: 'y', usedAt: 9e15, evil: 1 })
    expect(JSON.parse(h.kv.get(LIBRARY_PREFIX + p.id)!)).not.toHaveProperty('evil')
    expect(h.kv.get('cove.secret')).toBe('not yours')
    expect(
      [...h.touched].filter((k) => k !== LIBRARY_SEEDED && !k.startsWith(LIBRARY_PREFIX))
    ).toEqual([])
    expect(libraryRpc('prompts.other', { id: p.id })).toMatchObject({ ok: false })
  })
})
