import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { RATE } from '../../shared/meetings'
import { Meetings } from './engine'
import { MeetingStore, readWav } from './store'

/** The Mac's own speech engine on a real sound file, everything but the window. MEETINGS_HOUR=<16 kHz mono .wav>. */
const FILE = process.env.MEETINGS_HOUR
const HELPER = join(__dirname, '../../../native/dictate')
const make = (dir: string): Meetings =>
  new Meetings(new MeetingStore(dir), {
    speech: HELPER, callSound: null, afconvert: '/usr/bin/afconvert', tell: () => {},
    ask: async () => ({ ok: true, by: 'claude', text: '{"title":"Long","summary":[],"decisions":[],"todos":[],"questions":[]}' })
  })
const packed = async (m: Meetings, id: string): Promise<void> => {
  while (!existsSync(m.store.path(id, 'audio.m4a')) || existsSync(m.store.path(id, 'audio.wav'))) await new Promise((r) => setTimeout(r, 100))
}

it.skipIf(!FILE)('a long file: words, minutes, packed sound', { timeout: 600_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'meetings-real-'))
  const m = make(dir)
  let most = 0
  const beat = setInterval(() => (most = Math.max(most, process.memoryUsage().rss)), 200)
  const before = process.memoryUsage().rss
  const t0 = Date.now()
  const { id } = await m.addFile(FILE!, 'en-US')
  await m.go(id)
  const t1 = Date.now()
  await packed(m, id)
  clearInterval(beat)
  const x = m.store.get(id)!
  console.log({ seconds: x.seconds, lines: m.store.lines(id).length, ms: t1 - t0, packedAfter: Date.now() - t0, m4aMB: statSync(m.store.path(id, 'audio.m4a')).size / 1e6, mainMB: [before, most].map((b) => Math.round(b / 1e6)) })
  expect(x).toMatchObject({ step: 'ready', title: 'Long' })
  expect(x.heardTo).toBe(x.seconds)
  rmSync(dir, { recursive: true, force: true })
})

it.skipIf(!FILE)('live, killed after a minute, goes on where it was', { timeout: 300_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'meetings-real-'))
  const a = make(dir)
  const { id } = a.start({ lang: 'en-US', call: false })
  const all = Int16Array.from(readWav(FILE!, 0, 60), (v) => v * 32767)
  for (let i = 0; i < all.length; i += 4000) {
    a.add(id, all.subarray(i, i + 4000))
    await new Promise((r) => setTimeout(r, 12))
  }
  // Nothing is closed or told: a second engine finds the folder as a crash leaves it.
  const live = new MeetingStore(dir).lines(id).length
  const b = make(dir)
  await Promise.all(b.resume())
  const x = b.store.get(id)!
  const lines = new MeetingStore(dir).lines(id)
  console.log({ live, after: lines.length, seconds: x.seconds, last: lines.at(-1) })
  expect(x).toMatchObject({ cut: true, step: 'ready', seconds: all.length / RATE })
  for (let i = 1; i < lines.length; i++) expect(lines[i].from).toBeGreaterThanOrEqual(lines[i - 1].to - 0.6)
  await packed(b, id)
  a.close()
  rmSync(dir, { recursive: true, force: true })
})
