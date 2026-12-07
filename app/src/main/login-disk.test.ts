import { describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { findOnDisk, storeDirs } from './login-disk'

const PW = 'Disk-Leak-pa55word!'

function profile(): string {
  const root = mkdtempSync(join(tmpdir(), 'login-disk-'))
  for (const d of [
    'Default/Local Storage/leveldb',
    'Default/IndexedDB/https_acme.test_0.indexeddb.leveldb',
    'Default/Cache/Cache_Data',
    'Default/Preferences.d'
  ])
    mkdirSync(join(root, d), { recursive: true })
  return root
}

describe('a saved password in the browser’s files on disk', () => {
  it('is found in localStorage as Chromium writes it (UTF-16), with the file named', async () => {
    const root = profile()
    const f = join(root, 'Default/Local Storage/leveldb/000003.log')
    writeFileSync(
      f,
      Buffer.concat([
        Buffer.from('\x00\x01_https://acme.test\x00remember\x00'),
        Buffer.from(PW, 'utf16le')
      ])
    )
    expect(await findOnDisk([root], [PW])).toEqual([f])
  })

  it('is found in IndexedDB as Latin-1, and base64 or URL-encoded too', async () => {
    const root = profile()
    const a = join(root, 'Default/IndexedDB/https_acme.test_0.indexeddb.leveldb/000005.ldb')
    writeFileSync(a, Buffer.from(`junk${Buffer.from(PW).toString('base64')}junk`))
    const b = join(root, 'Default/Local Storage/leveldb/000007.ldb')
    writeFileSync(b, Buffer.from(`x${encodeURIComponent(PW)}x`))
    expect((await findOnDisk([root], [PW])).sort()).toEqual([a, b].sort())
  })

  it('across the boundary of two read chunks', async () => {
    const root = profile()
    const f = join(root, 'Default/Local Storage/leveldb/000009.log')
    writeFileSync(f, Buffer.concat([Buffer.alloc((1 << 20) - 5, 0x61), Buffer.from(PW)]))
    expect(await findOnDisk([root], [PW])).toEqual([f])
  })

  it('looks only in site storage (the HTTP cache is cleared separately), and finds nothing when nothing is there', async () => {
    const root = profile()
    writeFileSync(join(root, 'Default/Cache/Cache_Data/f_0001'), PW)
    writeFileSync(join(root, 'Default/Local Storage/leveldb/000003.log'), 'theme=dark')
    expect(await findOnDisk([root], [PW])).toEqual([])
    expect(
      storeDirs(root)
        .map((d) => d.slice(root.length))
        .sort()
    ).toEqual(['/Default/IndexedDB', '/Default/Local Storage'])
  })
})
