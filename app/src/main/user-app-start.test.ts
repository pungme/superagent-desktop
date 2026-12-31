import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { appPaths, type AppPaths } from './user-app-files'
import { registerAppSteps, stepsOf } from './user-app-steps'
import { shownFile, startApp, startState, sayDoing, givenJob, type StartDeps } from './user-app-start'

let dir: string
let paths: AppPaths
let sent: string[]
let kv: Map<string, string>
let d: StartDeps
const row = { id: 'abcdefabcdef', origin: 'ours', catalogId: 'example', chatId: 'c1' }
const keep = (o: Record<string, unknown>): void =>
  writeFileSync(paths.data, JSON.stringify(Object.fromEntries(Object.entries(o).map(([k, v]) => [`d:${k}`, JSON.stringify(v)]))))
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sa-start-'))
  paths = appPaths(dir, row.id)
  mkdirSync(paths.files, { recursive: true })
  sent = []
  kv = new Map()
  d = {
    app: (id) => (id === row.id ? row : undefined),
    paths: () => paths,
    working: () => false,
    online: () => true,
    send: async (_c, t) => (sent.push(t), { ok: true }),
    get: (k) => kv.get(k),
    set: (k, v) => void kv.set(k, v),
    now: () => 1000
  }
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('starting an app’s agent', () => {
  it('starts once when Return is pressed twice', async () => {
    let go = (): void => undefined
    d.send = (_c, t) => new Promise((r) => (sent.push(t), (go = () => r({ ok: true }))))
    const one = startApp(row.id, { words: 'the folder' }, d)
    expect(await startApp(row.id, { words: 'the folder' }, d)).toMatchObject({ ok: false })
    go()
    expect(await one).toEqual({ ok: true })
    expect(sent).toEqual(['Count what is here:\n\nthe folder'])
  })
  it('starts nothing for nothing, while it works, offline, or for an app that is gone', async () => {
    expect((await startApp(row.id, { words: '  ' }, d)).ok).toBe(false)
    expect((await startApp('000000000000', { words: 'x' }, d)).ok).toBe(false)
    expect((await startApp(row.id, { words: 'x' }, { ...d, working: () => true })).ok).toBe(false)
    expect(await startApp(row.id, { words: 'x' }, { ...d, online: () => false })).toMatchObject({ ok: false, offline: true })
    expect((await startApp(row.id, { action: 'Send everything' }, d)).ok).toBe(false)
    expect((await startApp(row.id, { paths: ['/no/such/file'] }, d)).ok).toBe(false)
    expect((await startApp(row.id, { paths: ['relative'] }, d)).ok).toBe(false)
    expect(sent).toEqual([])
    expect(givenJob(row.id, d.get)).toBeUndefined()
  })
  it('is not said to be running when the message did not go, and may be tried again', async () => {
    d.send = async () => ({ ok: false, error: 'the chat is gone' })
    expect(await startApp(row.id, { words: 'x' }, d)).toEqual({ ok: false, why: 'Your agent could not start: the chat is gone' })
    expect(givenJob(row.id, d.get)).toBeUndefined()
  })
  it('takes an app’s own button, with the folder it asks for, and a follow-up as it is said', async () => {
    expect((await startApp(row.id, { action: 'Save as PDF…' }, d)).ok).toBe(false)
    await startApp(row.id, { action: 'Save as PDF…', paths: [dir] }, d)
    await startApp(row.id, { words: 'Why?', follow: true }, d)
    expect(sent).toEqual([expect.stringContaining(`in this folder:\n\n${dir}`), 'Why?'])
    await startApp(row.id, { again: true }, d)
    expect(sent.at(-1)).toBe('Why?')
  })
  it('puts a typed question into Research at once, and finds one that never ran', async () => {
    const r = { ...d, app: () => ({ ...row, catalogId: 'research' }) }
    await startApp(row.id, { words: 'Where next?' }, r)
    const id = /with the id (q-\w+)/.exec(sent[0])![1]
    expect(givenJob(row.id, d.get)).toMatchObject({ what: 'Where next?', item: id })
    keep({ topics: [{ id: 'old1', question: 'Old one?', answer: '' }] })
    const s = startState({ ...row, catalogId: 'research' }, () => [], paths, { working: false, online: true, stoppedAt: 0 }, () => undefined)
    expect(s.open).toEqual([{ id: 'old1', text: 'Old one?', how: 'new' }])
    await startApp(row.id, { item: 'old1' }, r)
    expect(sent.at(-1)).toContain('Old one?\n\n(It is on your page already, with the id old1.)')
  })
  it('counts what came in since the start, and says what the agent says it is on', async () => {
    keep({ things: [{ id: 'a' }] })
    await startApp(row.id, { words: 'x' }, d)
    keep({ things: [{ id: 'a' }, { id: 'bb' }, { id: 'ccc' }] })
    sayDoing(row.id, 'Opening  the checkout', 2000)
    expect(startState(row, () => [], paths, { working: true, online: true, stoppedAt: 0 }, d.get)).toMatchObject({
      job: { what: 'x', found: '2 things' },
      now: 'Opening the checkout'
    })
  })
  it('takes a month and a folder, and nothing less', async () => {
    const m = { ...d, app: () => ({ ...row, catalogId: 'example-month' }) }
    for (const bad of [{}, { month: '2026-12' }, { paths: [dir] }, { month: '2026-13', paths: [dir] }, { month: '2026-12', paths: ['relative'] }, { month: '2026-12', paths: ['/no/such'] }])
      expect(await startApp(row.id, bad, m)).toMatchObject({ ok: false })
    expect(sent).toEqual([])
    keep({ things: [{ id: 'a' }] })
    expect(await startApp(row.id, { month: '2026-12', paths: [dir] }, m)).toEqual({ ok: true })
    expect(sent).toEqual([`Count this month:\n\nDecember 2026\n${dir}`])
    // Only what counts is counted (`having`).
    keep({ things: [{ id: 'a' }, { id: 'b' }, { id: 'c', where: '/c' }] })
    expect(startState({ ...row, catalogId: 'example-month' }, () => [], paths, { working: true, online: true, stoppedAt: 0 }, d.get).job?.found).toBe('1 counted thing')
  })
  it('an app’s own steps: refused first, its own words, a conversation elsewhere, and put back when it did not start', async () => {
    const seen: string[] = []
    const steps = {
      ready: async (_a: unknown, g: { words?: string }) => (g.words === 'no' ? { why: 'Mail first.', mail: true as const } : undefined),
      begin: async () => ({ what: 'Mine', text: 'My words', done: () => void seen.push('done') }),
      apart: async (_id: string, item: string) => ({ ok: true as const, chat: { id: `chat-${item}`, workspace: 'w' } }),
      over: () => void seen.push('over')
    }
    const s = { ...d, app: () => ({ ...row, catalogId: 'example-lines' }), steps: () => steps }
    expect(await startApp(row.id, { words: 'no' }, s)).toEqual({ ok: false, why: 'Mail first.', mail: true })
    expect([sent, seen]).toEqual([[], []])
    expect(await startApp(row.id, { words: 'x' }, s)).toEqual({ ok: true })
    expect([sent, seen]).toEqual([['My words'], ['done']])
    expect(await startApp(row.id, { item: 'i1' }, s)).toEqual({ ok: true, chat: { id: 'chat-i1', workspace: 'w' } })
    expect(sent).toHaveLength(1)
    expect(await startApp(row.id, { words: 'x' }, { ...s, send: async () => ({ ok: false, error: 'gone' }) })).toMatchObject({ ok: false })
    expect(seen).toEqual(['done', 'over'])
    expect(givenJob(row.id, d.get)?.what).toBe('Mine')
    // A step that breaks is a start that did not happen, and the next one may.
    expect(await startApp(row.id, { words: 'x' }, { ...s, steps: () => ({ ...steps, begin: async () => Promise.reject(new Error('x')) }) })).toMatchObject({ ok: false })
    expect(seen).toEqual(['done', 'over', 'over'])
    expect(await startApp(row.id, { words: 'x' }, s)).toEqual({ ok: true })
    // Without any steps, a button that goes elsewhere starts nothing.
    expect(await startApp(row.id, { item: 'i1' }, { ...s, steps: undefined })).toMatchObject({ ok: false })
  })
  it('gives steps only to an app of ours', () => {
    registerAppSteps('example-lines', {})
    expect(stepsOf({ origin: 'ours', catalogId: 'example-lines' })).toBeTruthy()
    for (const origin of ['received', 'made']) expect(stepsOf({ origin, catalogId: 'example-lines' })).toBeUndefined()
  })
  it('shows the newest saved file that is still there, for the app’s own button only', () => {
    const file = join(dir, 'one.pdf')
    writeFileSync(file, 'x')
    keep({ things: [{ id: 'a', where: file }, { id: 'b', where: join(dir, 'gone.pdf') }, { id: 'c', where: 'https://x.example' }, { id: 'd', where: 'one.pdf' }] })
    expect(shownFile(row, 'Open the folder', paths)).toBe(file)
    expect(shownFile(row, 'Count again', paths)).toBeUndefined()
    // The same file by a path that could name a server is not even looked for.
    for (const where of [`/${file}`, '\\\\server\\share\\one.pdf', '/\\server/share/one.pdf']) {
      keep({ things: [{ id: 'a', where }] })
      expect(shownFile(row, 'Open the folder', paths), where).toBeUndefined()
    }
    keep({ things: [{ id: 'b', where: join(dir, 'gone.pdf') }] })
    expect(shownFile(row, 'Open the folder', paths)).toBeUndefined()
  })
  it('leaves the page no way to start: only the window’s own channel does', () => {
    for (const f of ['user-app-view.ts', 'user-app-guard.ts', 'user-app-hand.ts', 'user-apps-tools.ts'])
      expect(readFileSync(join(__dirname, f), 'utf8')).not.toMatch(/startApp|startUserApp/)
  })
})
