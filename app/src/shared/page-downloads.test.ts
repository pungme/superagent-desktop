import { describe, expect, it } from 'vitest'
import {
  MAX_OPEN,
  MAX_OPEN_PER_PANE,
  createGestures,
  downloadLine,
  freeName,
  isRisky,
  noRoomFor,
  safeName,
  sizeWords,
  takeChoice,
  waitsForPerson,
  type DownloadRow
} from './page-downloads'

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

it('one click is one download; no click is none', () => {
  let t = 0
  const use = createGestures(() => t)
  expect(use(null)).toBe(false)
  expect(use('1 500')).toBe(true)
  expect(use('1 500')).toBe(false)
  t = 5000
  expect(use('1 500')).toBe(false)
  expect(use('1 900')).toBe(true)
})

it('there is a limit for a page and for all; waiting rows elsewhere never stop a click', () => {
  const rows = (n: number, state: DownloadRow['state']): DownloadRow[] =>
    Array.from({ length: n }, () => ({ id: '', name: '', from: '', state, got: 0, total: 0, risky: false }))
  for (const state of ['ask', 'going', 'paused'] as const) {
    expect(noRoomFor(rows(MAX_OPEN_PER_PANE - 1, state), [], false)).toBeNull()
    for (const byPerson of [true, false]) expect(noRoomFor(rows(MAX_OPEN_PER_PANE, state), [], byPerson)).toBe('here')
    expect(noRoomFor([], rows(MAX_OPEN, state), false)).toBe('elsewhere')
  }
  expect(noRoomFor([], rows(500, 'ask'), true)).toBeNull()
  expect(noRoomFor([], rows(MAX_OPEN, 'going'), true)).toBe('elsewhere')
  expect(noRoomFor(rows(50, 'done'), rows(50, 'failed'), false)).toBeNull()
})

it('a picked place is for its address, once, and not for long', () => {
  const pick = (url: string, path: string, until = 100) => ({ url, path, until })
  const mine = [pick('https://a.example/x.png#top', '/1'), pick('https://a.example/x.png', '/2'), pick('https://a.example/old', '/3', 10)]
  expect(takeChoice(mine, 'https://a.example/y.png', 50)).toBeNull()
  expect(takeChoice(mine, 'https://a.example/old', 50)).toBeNull()
  expect(takeChoice(mine, undefined, 50)).toBeNull()
  expect(takeChoice(mine, 'https://a.example/x.png', 50)?.path).toBe('/1')
  expect(takeChoice(mine, 'https://a.example/x.png', 50)?.path).toBe('/2')
  expect(takeChoice(mine, 'https://a.example/x.png', 50)).toBeNull()
})

it('says where a file went and what is wrong with it', () => {
  const d: DownloadRow = { id: '1', name: 'a.png', from: 'x', state: 'done', got: 900, total: 900, risky: false }
  expect(downloadLine({ ...d, where: 'Desktop' })).toBe('Saved in Desktop, 900 B')
  expect(downloadLine({ ...d, unmarked: true })).toContain('macOS will not check it')
  expect(downloadLine({ ...d, state: 'failed', why: 'Not kept: x' })).toBe('Not kept: x')
})
