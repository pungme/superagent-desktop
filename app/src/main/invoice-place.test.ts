import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { putFile } from './invoice-files'
import { inPlace, reach, readIn, takePlace } from './invoice-place'

const tmp = (): string => realpathSync.native(mkdtempSync(join(tmpdir(), 'place-')))
const DATA = Buffer.from('a paper')

describe.skipIf(process.platform === 'win32')('the chosen folder, by what it is (R5)', () => {
  const made = (): { up: string; folder: string } => {
    const up = join(tmp(), 'Work')
    const folder = join(up, 'Invoices')
    mkdirSync(folder, { recursive: true })
    return { up, folder }
  }
  it('files go into the month’s folder in it', () => {
    const { folder } = made()
    const p = takePlace(folder, '2026-12')
    expect(inPlace(p, (dir) => putFile(dir, 'a.pdf', DATA))).toBe('a.pdf')
    expect(readdirSync(join(folder, '2026-12'))).toEqual(['a.pdf'])
    expect(reach(JSON.parse(JSON.stringify(p)))).toBeTruthy()
  })
  it.each(['the month', 'the folder', 'a folder above it'])('%s was replaced: nothing is written, in neither', (which) => {
    const { up, folder } = made()
    const p = takePlace(folder, '2026-12')
    const at = { 'the month': join(folder, '2026-12'), 'the folder': folder, 'a folder above it': up }[which]!
    renameSync(at, `${at}-moved`)
    mkdirSync(join(folder, '2026-12'), { recursive: true })
    expect(() => inPlace(p, (dir) => putFile(dir, 'a.pdf', DATA))).toThrow(/not the one you chose/)
    expect(readdirSync(join(folder, '2026-12'))).toEqual([])
  })
  it('a link in its place is not followed', () => {
    const { up, folder } = made()
    const p = takePlace(folder, '2026-12')
    renameSync(folder, `${folder}-moved`)
    symlinkSync(`${folder}-moved`, folder)
    expect(() => reach(p)).toThrow(/not the one you chose/)
    const elsewhere = tmp()
    symlinkSync(elsewhere, join(up, '2026-11'))
    expect(() => takePlace(up, '2026-11')).toThrow(/not a folder/)
    expect(() => takePlace(up, '../..')).toThrow()
  })
  it('swapped in the middle of the work: the stranger’s folder stays empty, and it is said', () => {
    const { folder } = made()
    const p = takePlace(folder, '2026-12')
    const month = join(folder, '2026-12')
    expect(() =>
      inPlace(p, (dir) => {
        renameSync(month, join(folder, 'was'))
        mkdirSync(month)
        return putFile(dir, 'a.pdf', DATA)
      })
    ).toThrow(/not the one you chose/)
    if (existsSync('/.vol')) expect([readdirSync(month), readdirSync(join(folder, 'was'))]).toEqual([[], ['a.pdf']])
  })
  it('reads a plain file only, never through a link and never more than allowed', () => {
    const dir = tmp()
    writeFileSync(join(dir, 'a'), DATA)
    symlinkSync(join(dir, 'a'), join(dir, 'b'))
    mkdirSync(join(dir, 'c'))
    expect(readIn(dir, 'a', 100)).toEqual(DATA)
    for (const [n, max] of [['a', 3], ['b', 100], ['c', 100], ['none', 100]] as const) expect(readIn(dir, n, max)).toBeUndefined()
  })
})
