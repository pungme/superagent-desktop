import { expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildAppsHost, startAppsHost, type Host } from './_apps-host-build'
import { HOST_ROWS, ID, THEIRS } from './_apps-host-rows'

/**
 * The same app open on the Mac and on the phone (companion/apps-rpc.ts, savePhoneChanges): neither writes over the other,
 * "saved" means on this Mac's disk, and somebody else's app is not handed out. Real pages in the real lock; the phone is a
 * plain request, so the link itself is not in it.
 */
const aside = (): { entries?: Record<string, string[]>; skipped?: number } => {
  const f = join(data, 'apps', ID, 'kept-aside.json')
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {}
}
const hash = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 32)

let data: string, host: Host, saves = 0
const disk = (): Record<string, string> => JSON.parse(readFileSync(join(data, 'apps', ID, 'data.json'), 'utf8'))
const rpc = (method: string, params: object = {}): Promise<any> => host.ask('/rpc', { method, params }) // eslint-disable-line @typescript-eslint/no-explicit-any
const save = async (rows: [string, string | null, string | null][], id = ID): Promise<any> => { // eslint-disable-line @typescript-eslint/no-explicit-any
  const text = JSON.stringify(rows.map(([k, v, from]) => [k, v, from === null ? null : hash(from)]))
  return rpc('apps.save', { id, save: `s${++saves}`, part: 0, of: 1, text })
}
const onMac = (code: string): Promise<unknown> => host.ask('/in', { id: ID, code }).then((r) => r.value)
const shown = (): Promise<unknown> => onMac('document.readyState === "complete" ? a.textContent : ""')

test.beforeAll(async () => {
  test.setTimeout(120_000)
  await buildAppsHost()
})
test.beforeEach(async () => {
  data = mkdtempSync(join(tmpdir(), 'cove-apps-host-'))
  host = await startAppsHost(data, HOST_ROWS)
})
test.afterEach(async () => {
  await host.stop()
  rmSync(data, { recursive: true, force: true })
})

test('what the phone saves is on the disk and on the Mac page, with what was just typed there', async () => {
  await host.ask('/show', { id: ID, on: true })
  await expect.poll(shown).toBe('a=1,b=1')
  // Typed on the Mac and not handed over yet (the page waits 200 ms): the phone's save asks for it first.
  const [, answer] = await Promise.all([onMac('set("b", "mac")'), save([['d:a', '"phone"', '"1"']])])
  expect(answer).toMatchObject({ ok: true, result: { saved: true } })
  expect(disk()['d:a']).toBe('"phone"')
  await expect.poll(shown).toBe('a=phone,b=mac')
  await expect.poll(() => disk()['d:b']).toBe('"mac"')
  // And the page goes on saving by itself.
  await onMac('set("c", "3")')
  await expect.poll(() => disk()['d:c']).toBe('"3"')
  expect(readdirSync(join(data, 'apps', ID)).filter((f) => f.startsWith('kept-aside'))).toEqual([])
})

test('the same entry on both sides: the phone is told, and nothing of its save is written', async () => {
  await host.ask('/show', { id: ID, on: true })
  await expect.poll(shown).toBe('a=1,b=1')
  await onMac('set("a", "mac")')
  expect(await save([['d:a', '"phone"', '"1"'], ['d:n', '"new"', null]])).toMatchObject({ ok: true, result: { conflict: ['d:a'] } })
  await expect.poll(disk).toEqual({ 'd:a': '"mac"', 'd:b': '"1"' })
  // Not held any longer: the page still saves.
  await onMac('set("b", "after")')
  await expect.poll(() => disk()['d:b']).toBe('"after"')
  // The person chose the phone's.
  expect(await save([['d:a', '"phone"', '"mac"']])).toMatchObject({ result: { saved: true } })
  await expect.poll(shown).toBe('a=phone,b=after')
})

test('open on the Mac but off screen: its older page cannot write over the phone', async () => {
  await host.ask('/show', { id: ID, on: true })
  await expect.poll(shown).toBe('a=1,b=1')
  await host.ask('/show', { id: ID, on: false })
  expect(await save([['d:a', '"phone"', '"1"']])).toMatchObject({ result: { saved: true } })
  await onMac('set("a", "old page"); set("b", "old page")')
  await new Promise((r) => setTimeout(r, 1000))
  expect(disk()['d:a']).toBe('"phone"')
  await host.ask('/show', { id: ID, on: true })
  await expect.poll(shown).toContain('a=phone')
  // Nothing thrown away in silence: what the older page had for it is beside its entries, and only that.
  await expect.poll(aside).toEqual({ entries: { 'd:a': ['"old page"'] }, skipped: 0 })
  await expect.poll(disk).toEqual({ 'd:a': '"phone"', 'd:b': '"old page"' })
})

test('an older page cannot fill the disk with what is kept aside, or end the hold with an event of its own', async () => {
  await host.ask('/show', { id: ID, on: true })
  await expect.poll(shown).toBe('a=1,b=1')
  await host.ask('/show', { id: ID, on: false })
  expect(await save([['d:a', '"phone"', '"1"']])).toMatchObject({ result: { saved: true } })
  // 60 times a megabyte, each sent at once if a page's own pagehide were taken for the browser's.
  await onMac(`(async () => { for (let i = 0; i < 60; i++) { superagent.data.set('a', String(i).padEnd(1e6, 'x'));
    dispatchEvent(new PageTransitionEvent('pagehide')); document.dispatchEvent(new Event('visibilitychange')); if (i % 10 === 9) await new Promise((r) => setTimeout(r, 250)) } })()`)
  await new Promise((r) => setTimeout(r, 1000))
  expect(disk()['d:a']).toBe('"phone"')
  const dir = join(data, 'apps', ID)
  expect(readdirSync(dir).filter((f) => f.startsWith('kept-aside'))).toEqual(['kept-aside.json'])
  expect(statSync(join(dir, 'kept-aside.json')).size).toBeLessThan(5 * 1024 * 1024 + 1)
  // The first one and the newest stayed, and it is said how many did not.
  const kept = aside().entries!['d:a']
  expect(kept[0]).toMatch(/^"9x/)
  expect(kept.at(-1)).toMatch(/^"59x/)
  expect(kept.length + aside().skipped!).toBe(6)
})

test('half an emoji kept on the Mac opens on the phone, and saves back', async () => {
  await host.ask('/show', { id: ID, on: true })
  await expect.poll(shown).toBe('a=1,b=1')
  await onMac("localStorage.setItem('cut 🎉'.slice(0, 5), 'party 🎉'.slice(0, 7))")
  await expect.poll(() => Object.keys(disk()).length).toBe(3)
  const o = (await rpc('apps.open', { id: ID, files: [] })).result
  expect(o.data.text.isWellFormed() && !/\\ud[89a-f]/i.test(o.data.text)).toBe(true)
  expect(JSON.parse(o.data.text)).toMatchObject({ 'l:cut \ufffd': 'party \ufffd' })
  expect((await rpc('apps.state', { id: ID })).result.data).toBe(o.data.rev)
  expect(await save([['l:cut \ufffd', 'whole', 'party \ufffd']])).toMatchObject({ result: { saved: true } })
  // Under its own name here, so the app on this Mac still finds it.
  expect(disk()).toEqual({ 'd:a': '"1"', 'd:b': '"1"', ['l:' + 'cut 🎉'.slice(0, 5)]: 'whole' })
  await expect.poll(() => onMac("localStorage.getItem('cut 🎉'.slice(0, 5))")).toBe('whole')
  // And a save of something else leaves it alone.
  await onMac("localStorage.setItem('other 🎉'.slice(0, 7), 'x 🎉'.slice(0, 3))")
  await expect.poll(() => Object.keys(disk()).length).toBe(4)
  expect(await save([['d:a', '"phone"', '"1"']])).toMatchObject({ result: { saved: true } })
  expect(disk()['l:' + 'other 🎉'.slice(0, 7)]).toBe('x 🎉'.slice(0, 3))
})

test('the disk takes nothing: "unsaved", and saved by the same request once it does', async () => {
  const dir = join(data, 'apps', ID)
  chmodSync(dir, 0o555)
  const rows: [string, string | null, string | null][] = [['d:a', '"phone"', '"1"']]
  try {
    expect(await save(rows)).toMatchObject({ result: { unsaved: true } })
    expect(disk()['d:a']).toBe('"1"')
    expect((await rpc('apps.state', { id: ID })).result.unsaved).toBe(true)
  } finally {
    chmodSync(dir, 0o755)
  }
  expect(await save(rows)).toMatchObject({ result: { saved: true } })
  expect(disk()['d:a']).toBe('"phone"')
})

test('the Mac stops right after "saved": it is there after a start', async () => {
  expect(await save([['d:a', '"phone"', '"1"']])).toMatchObject({ result: { saved: true } })
  await host.stop()
  host = await startAppsHost(data, HOST_ROWS)
  const o = await rpc('apps.open', { id: ID, files: [] })
  expect(JSON.parse(o.result.data.text)['d:a']).toBe('"phone"')
  // Sent once more because the answer was lost: no clash.
  expect(await save([['d:a', '"phone"', '"1"']])).toMatchObject({ result: { saved: true } })
})

test("somebody else's app: counted, never named, opened, read or saved", async () => {
  const l = await rpc('apps.list')
  expect(l.result).toMatchObject({ apps: [{ id: ID, name: 'Notes' }], others: 1 })
  expect(JSON.stringify(l)).not.toContain('heirs')
  for (const [m, p] of [['apps.open', { files: [] }], ['apps.state', {}], ['apps.piece', { hash: hash('x'), offset: 0 }]] as const) {
    const r = await rpc(m, { id: THEIRS, ...p })
    expect(r).toMatchObject({ ok: false, error: { code: 'unavailable' } })
    expect(JSON.stringify(r)).not.toContain('secret')
  }
  expect((await save([['d:x', '"1"', null]], THEIRS)).ok).toBe(false)
  expect((await rpc('apps.open', { id: '../../../../', files: [] })).ok).toBe(false)
})

/** For superagent-ios AppHostTests.swift: APPS_HOST_PORT=47123 npx playwright test e2e/user-app-on-phone.spec.ts -g "stays up"; stays until stopped. */
test('stays up for iOS', async () => {
  test.skip(!process.env.APPS_HOST_PORT, 'only for the iOS tests')
  test.setTimeout(0)
  await host.stop()
  host = await startAppsHost(data, HOST_ROWS, Number(process.env.APPS_HOST_PORT))
  console.log(`up on ${host.port}`)
  await new Promise((r) => setTimeout(r, Number(process.env.APPS_HOST_MS || 600_000)))
})
