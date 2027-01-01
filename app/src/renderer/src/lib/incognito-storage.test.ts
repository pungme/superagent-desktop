import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { installIncognitoStorage, noteIncognito } from './incognito-storage'

/** localStorage as a class of its own: the "file" is what a restart would read back. */
const file = new Map<string, string>()
class Store {
  get length(): number {
    return file.size
  }
  key(i: number): string | null {
    return [...file.keys()][i] ?? null
  }
  getItem(k: string): string | null {
    return file.get(k) ?? null
  }
  setItem(k: string, v: string): void {
    file.set(k, String(v))
  }
  removeItem(k: string): void {
    file.delete(k)
  }
}
const store = new Store() as unknown as Storage
const mirror = { set: vi.fn(), del: vi.fn() }
const keys = (): string[] => Array.from({ length: store.length }, (_, i) => store.key(i)!)

describe('localStorage beside an incognito chat', () => {
  beforeAll(() => {
    file.set('cove.sent.left-over-1', 'old words')
    file.set('cove.sent.plain-1', 'mine')
    noteIncognito('left-over-1')
    installIncognitoStorage(store, mirror)
  })
  beforeEach(() => vi.clearAllMocks())

  it('drops what an earlier run left of one, and nothing else', () => {
    expect([...file]).toEqual([['cove.sent.plain-1', 'mine']])
  })
  it('answers as always, and the file never has it', () => {
    noteIncognito('secret-1')
    store.setItem('cove.saved.secret-1', 'a prompt')
    store.setItem('cove.saved.plain-1', 'another')
    expect(store.getItem('cove.saved.secret-1')).toBe('a prompt')
    expect(keys()).toEqual(['cove.sent.plain-1', 'cove.saved.plain-1', 'cove.saved.secret-1'])
    expect(store.key(99)).toBeNull()
    expect([...file.keys()].join()).not.toContain('secret-1')
    expect(mirror.set.mock.calls.map((c) => c[0])).toEqual(['cove.saved.secret-1', 'cove.saved.plain-1'])
    store.removeItem('cove.saved.secret-1')
    expect(store.getItem('cove.saved.secret-1')).toBeNull()
    expect(file.get('cove.saved.plain-1')).toBe('another')
  })
})
