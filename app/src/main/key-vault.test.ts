import { afterAll, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { KeyVault } from './key-vault'

const dir = mkdtempSync(join(tmpdir(), 'sa-vault-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** Review 4 (2026-12-29): what the older rule had given still stood in Settings as "Always allowed". */
it('an Always of an older rule does not count, is not listed and leaves the file; a new one stays', () => {
  const path = join(dir, 'keys.vault')
  let count: number | null = 3
  const open = (): KeyVault =>
    new KeyVault(path, () => ({ seal: (t: string) => Buffer.from(t), open: (b: Buffer) => b.toString() }), Date.now, {
      read: () => count,
      write: (n: number) => ((count = n), true)
    })
  const key = { id: 'k', name: 'K', workspaceId: 'w', value: 'made-up', createdAt: 1, updatedAt: 1, useCount: 0 }
  const old = { id: 'a', hash: 'old', what: 'w', label: 'sqlite3 :memory: .shell x', at: 1 }
  writeFileSync(path, JSON.stringify({ magic: 'superagent-keys', gen: 3, asks: [], keys: [{ ...key, allowed: [old] }] }))
  let v = open()
  expect(v.list()[0].allowed).toBeUndefined()
  expect(v.isAllowed(['k'], 'old')).toBe(false)
  expect(readFileSync(path, 'utf8')).not.toContain('.shell')
  expect(v.find('w', 'K')?.value).toBe('made-up')
  v.allow(['k'], 'new', 'x', 'curl https://example.com')
  v = open()
  expect(v.list()[0].allowed).toHaveLength(1)
  expect(v.isAllowed(['k'], 'new')).toBe(true)
})
