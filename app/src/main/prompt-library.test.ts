import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ kv: new Map<string, string>(), sent: [] as string[] }))
vi.mock('electron', () => ({ ipcMain: { handle: vi.fn(), on: vi.fn() } }))
vi.mock('./store', () => ({
  kvGet: (k: string) => h.kv.get(k),
  kvSet: (k: string, v: string) => void h.kv.set(k, v),
  kvDel: (k: string) => void h.kv.delete(k),
  kvByPrefix: (p: string) => new Map([...h.kv].filter(([k]) => k.startsWith(p)))
}))
vi.mock('./util', () => ({ broadcastToWindows: (c: string) => void h.sent.push(c) }))

import { EXAMPLES, LIBRARY_PREFIX } from '../shared/prompt-library'
import { isMainOwnedKey } from '../shared/kv-owned'
import {
  listPrompts,
  notePromptUsed,
  removePrompts,
  restoreExamples,
  restorePrompts,
  savePrompt
} from './prompt-library'

const add = (text: string, name = '', now?: number): string => {
  const r = savePrompt({ name, text }, now)
  if (!r.ok) throw new Error(r.error)
  return r.prompt.id
}

beforeEach(() => {
  h.kv.clear()
  h.sent.length = 0
})

describe('the prompt library', () => {
  it('starts with our examples once; removed, they stay away until asked for', () => {
    expect(listPrompts().map((p) => p.id)).toEqual(EXAMPLES.map((e) => e.id))
    const gone = removePrompts(EXAMPLES.map((e) => e.id))
    expect(gone).toHaveLength(EXAMPLES.length)
    expect(listPrompts()).toEqual([])
    expect(restoreExamples()).toHaveLength(EXAMPLES.length)
  })
  it('names a prompt from its text, keeps the name given, and tells the windows', () => {
    add('Look at the page. Then fix it.')
    add('Second', ' My   name ')
    const names = listPrompts().map((p) => p.name)
    expect(names).toContain('Look at the page')
    expect(names).toContain('My name')
    expect(h.sent).toContain('prompt-library:changed')
  })
  it('keeps the first line’s indentation, and drops empty lines round the text', () => {
    const r = savePrompt({ name: 'Code', text: '\n  \n    if (a) {\n      b()\n    }\n\n' })
    expect(r.ok && r.prompt.text).toBe('    if (a) {\n      b()\n    }')
  })
  it('keeps the same text once', () => {
    const id = add('Same words')
    const r = savePrompt({ name: 'Other name', text: ' Same words ' })
    expect(r).toMatchObject({ ok: true, existed: true, prompt: { id } })
  })
  it('edits in place; an example that is edited becomes the person’s own', () => {
    listPrompts()
    const id = EXAMPLES[0].id
    savePrompt({ id, name: 'Mine', text: 'Changed' })
    const p = listPrompts().find((x) => x.id === id)!
    expect(p).toMatchObject({ name: 'Mine', text: 'Changed' })
    expect(p.example).toBeUndefined()
    restoreExamples()
    expect(listPrompts().find((x) => x.id === id)!.name).toBe('Mine')
  })
  it('deletes and puts back exactly what was there', () => {
    const id = add('Keep me', 'K', 10)
    notePromptUsed(id, 20)
    const before = listPrompts()
    const gone = removePrompts([id, 'nope'])
    expect(gone).toHaveLength(1)
    expect(restorePrompts(gone)).toEqual(before)
  })
  it('moves a used prompt to the top', () => {
    const a = add('A', 'A', 1)
    add('B', 'B', 2)
    notePromptUsed(a, 3)
    expect(listPrompts()[0].id).toBe(a)
  })
  it('refuses an empty prompt and skips a damaged row', () => {
    expect(savePrompt({ name: 'x', text: '  ' }).ok).toBe(false)
    h.kv.set(LIBRARY_PREFIX + 'bad', '{nope')
    expect(listPrompts()).toHaveLength(EXAMPLES.length)
  })
  it('is main’s own: the window’s storage mirror never writes it', () => {
    expect(isMainOwnedKey(LIBRARY_PREFIX + 'x')).toBe(true)
  })
})
