import { describe, expect, it } from 'vitest'
import { downloadLine, freeName, isRisky, safeName, sizeWords, waitsForPerson } from './page-downloads'

describe('names', () => {
  it('stays one plain file name', () => {
    expect(safeName('../../.zshrc')).toBe('_.._.zshrc')
    expect(safeName('.bashrc')).toBe('bashrc')
    expect(safeName('a/b:c.pdf')).toBe('a_b_c.pdf')
    expect(safeName('photo\u202egpj.exe')).toBe('photogpj.exe')
    expect(safeName('...')).toBe('download')
    expect(safeName('x'.repeat(300) + '.pdf')).toHaveLength(180)
    expect(safeName('x'.repeat(300) + '.pdf').endsWith('.pdf')).toBe(true)
  })
  it('never writes over a file', () => {
    const have = new Set(['a.pdf', 'a (1).pdf', 'README'])
    expect(freeName('a.pdf', (n) => have.has(n))).toBe('a (2).pdf')
    expect(freeName('README', (n) => have.has(n))).toBe('README (1)')
    expect(freeName('b.pdf', (n) => have.has(n))).toBe('b.pdf')
  })
})

it('knows what can run', () => {
  for (const n of ['a.dmg', 'a.PKG', 'a.command', 'a.exe', 'a.webloc', 'a.jpg.app', 'a.exe . '])
    expect(isRisky(n)).toBe(true)
  for (const n of ['a.pdf', 'a.png', 'a.zip', 'a.csv', 'exe']) expect(isRisky(n)).toBe(false)
})

it('waits for the person unless they started it and it cannot run', () => {
  expect(waitsForPerson(true, false)).toBe(false)
  expect(waitsForPerson(false, false)).toBe(true)
  expect(waitsForPerson(true, true)).toBe(true)
})

it('says it in plain words', () => {
  const d = { id: '1', name: 'a.pdf', from: 'shop.example', got: 1500, total: 12_300_000, risky: false }
  expect(sizeWords(999)).toBe('999 B')
  expect(downloadLine({ ...d, state: 'going' })).toBe('2 KB of 12 MB')
  expect(downloadLine({ ...d, state: 'ask' })).toBe('shop.example wants to save a.pdf (12 MB)')
  expect(downloadLine({ ...d, state: 'ask', risky: true, name: 'a.pkg' })).toContain('can run programs')
})
