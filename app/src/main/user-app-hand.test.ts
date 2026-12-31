import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { FROM_AGENT } from '../shared/app-catalog'
import { appPaths, keepVersion, undoSteps, undoVersion, versionsOf, type AppPaths } from './user-app-files'
import { handIn, waiting } from './user-app-hand'

let root: string
let p: AppPaths
const page = (s: string): void => writeFileSync(join(p.files, 'index.html'), s)
const put = (name: string): { say: string; put: Record<string, Record<string, unknown>[]> } => ({ say: name.slice(0, 9), put: { people: [{ name }] } })
const kept = (ids: string[]): void => writeFileSync(p.data, JSON.stringify({ 'd:taken': JSON.stringify(ids) }))

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'uapps-hand-'))
  p = appPaths(root, 'aaaaaaaaaaaa')
  mkdirSync(p.files, { recursive: true })
  page('one')
  writeFileSync(join(p.files, FROM_AGENT), '[]\n')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

it('a second hand-in waits beside the first until the person’s page has taken each', () => {
  const one = handIn(p, put('one'))
  const two = handIn(p, put('two'))
  expect(waiting(p).map((b) => b.say)).toEqual(['one', 'two'])
  kept([(one as { id: string }).id])
  expect(waiting(p).map((b) => b.say)).toEqual(['two'])
  handIn(p, put('three'))
  expect(JSON.parse(readFileSync(join(p.files, FROM_AGENT), 'utf8'))).toMatchObject([{ id: (two as { id: string }).id }, { say: 'three' }])
  expect(readdirSync(p.dir).filter((n) => n.includes('tmp'))).toEqual([])
})
it('too much, or an app that is gone, is refused and what waits stays', () => {
  handIn(p, put('one'))
  expect(handIn(p, put('x'.repeat(1024 * 1024)))).toMatchObject({ ok: false })
  expect(handIn(p, put('x'.repeat(1000 * 1000)))).toMatchObject({ ok: true })
  expect(handIn(p, put('x'.repeat(1000 * 1000)))).toMatchObject({ ok: true })
  expect(handIn(p, put('x'.repeat(1000 * 1000)))).toMatchObject({ ok: false, why: expect.stringContaining('open the agent’s page') })
  expect(waiting(p)).toHaveLength(3)
  rmSync(p.files, { recursive: true })
  expect(handIn(p, put('one'))).toMatchObject({ ok: false })
})
it('is no change to the app: no Undo step for it, none pushed out, and Undo leaves it waiting', () => {
  keepVersion(p)
  for (let i = 0; i < 12; i++) {
    handIn(p, put(`${i}`))
    expect(keepVersion(p)).toBe(false)
  }
  expect([versionsOf(p), undoSteps(p)]).toEqual([[1], 0])
  page('two')
  keepVersion(p)
  expect(undoSteps(p)).toBe(1)
  expect(undoVersion(p)).toBe(true)
  expect(readFileSync(join(p.files, 'index.html'), 'utf8')).toBe('one')
  expect(waiting(p)).toHaveLength(12)
  expect(existsSync(join(p.history, '1', FROM_AGENT))).toBe(false)
})
