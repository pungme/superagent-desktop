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

import { EXAMPLES, LIBRARY_PREFIX, MAX_PROMPTS, MAX_TEXT } from '../shared/prompt-library'
import { isMainOwnedKey } from '../shared/kv-owned'
import {
  addPrompts,
  listPrompts,
  notePromptUsed,
  promptLibraryBus,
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

describe('batch addPrompts', () => {
  it('adds a batch in order, preserves existing prompts, and notifies once', () => {
    const keepId = add('Existing custom prompt', 'Keep me', 100)
    h.sent.length = 0
    const busEvents: number[] = []
    const onChanged = (list: unknown[]): void => {
      busEvents.push(list.length)
    }
    promptLibraryBus.on('changed', onChanged)
    try {
      const r = addPrompts(
        [
          { name: 'First audit', text: 'Audit [area] for edge cases.' },
          { name: 'Second audit', text: 'Check error paths in [module].' },
          { name: '', text: 'Summarize the architecture of [service].' }
        ],
        200
      )
      expect(r.ok).toBe(true)
      if (!r.ok) return
      expect(r.added).toHaveLength(3)
      expect(r.existed).toHaveLength(0)
      expect(r.list.slice(0, 4).map((p) => p.name)).toEqual([
        'First audit',
        'Second audit',
        'Summarize the architecture of [service]',
        'Keep me'
      ])
      expect(r.list.find((p) => p.id === keepId)?.text).toBe('Existing custom prompt')
      expect(h.sent).toEqual(['prompt-library:changed'])
      expect(busEvents).toEqual([EXAMPLES.length + 4])
    } finally {
      promptLibraryBus.off('changed', onChanged)
    }
  })

  it('skips duplicates on retry and within the same batch without modifying existing prompts or emitting spurious broadcasts', () => {
    const first = addPrompts(
      [
        { name: 'Perf pass', text: 'Profile [page]\r\nand fix the slowest path.' },
        { name: 'Duplicate in batch', text: 'Profile [page]\nand fix the slowest path.  ' }
      ],
      300
    )
    expect(first.ok).toBe(true)
    if (!first.ok) return
    expect(first.added).toHaveLength(1)
    expect(first.existed).toHaveLength(1)
    expect(first.added[0].name).toBe('Perf pass')
    expect(first.added[0].text).toBe('Profile [page]\nand fix the slowest path.')
    const savedId = first.added[0].id

    h.sent.length = 0
    const retry = addPrompts(
      [{ name: 'Different name on retry', text: '  Profile [page]\nand fix the slowest path.\n' }],
      400
    )
    expect(retry.ok).toBe(true)
    if (!retry.ok) return
    expect(retry.added).toHaveLength(0)
    expect(retry.existed).toHaveLength(1)
    expect(retry.existed[0].id).toBe(savedId)
    expect(retry.existed[0].name).toBe('Perf pass')
    expect(h.sent).toEqual([])
  })

  it('validates the whole batch before writing anything', () => {
    const before = listPrompts()
    h.sent.length = 0
    const badEmpty = addPrompts([
      { name: 'Good', text: 'Valid prompt text' },
      { name: 'Empty', text: '   \n  ' }
    ])
    expect(badEmpty.ok).toBe(false)
    if (!badEmpty.ok) expect(badEmpty.error).toContain('Prompt 2 ("Empty")')
    expect(listPrompts()).toEqual(before)
    expect(h.sent).toEqual([])

    const badLong = addPrompts([{ name: 'Huge', text: 'a'.repeat(MAX_TEXT + 1) }])
    expect(badLong.ok).toBe(false)
    expect(listPrompts()).toEqual(before)
  })

  it('refuses a batch that would exceed MAX_PROMPTS without partial writes', () => {
    listPrompts()
    for (let i = EXAMPLES.length; i < MAX_PROMPTS - 1; i++) {
      h.kv.set(
        LIBRARY_PREFIX + `fill-${i}`,
        JSON.stringify({
          id: `fill-${i}`,
          name: `P${i}`,
          text: `Prompt ${i}`,
          createdAt: i,
          updatedAt: i
        })
      )
    }
    const beforeCount = listPrompts().length
    expect(beforeCount).toBe(MAX_PROMPTS - 1)
    const r = addPrompts([
      { name: 'Fits', text: 'New one' },
      { name: 'Over', text: 'New two' }
    ])
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('at most')
    expect(listPrompts()).toHaveLength(beforeCount)
  })
})
