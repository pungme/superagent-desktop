import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'

const at = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({ app: { getPath: () => at.dir }, powerMonitor: {}, webContents: {} }))

import { SimLine } from '../shared/sim-line'
import { healthLog } from './health'
import { endIncognito, hideIncognito, noteIncognito, resetIncognito } from './incognito-ids'
import { SimAppCleanup, type AppCleanupDeps } from './sim-app-cleanup-core'
import { SimOwners } from './sim-owners'

const SECRET = '3f2a9c11-1111-4222-8333-444455556666'
const PLAIN = '7b8d0e22-1111-4222-8333-444455556666'
const PHONE = 'AAAAAAAA-0000-4000-8000-000000000001'
const PAD = 'AAAAAAAA-0000-4000-8000-000000000002'

beforeAll(() => void (at.dir = mkdtempSync(join(tmpdir(), 'sim-records-'))))
afterAll(() => rmSync(at.dir, { recursive: true, force: true }))
afterEach(() => resetIncognito())

it('who has a simulator: the ordinary chat is read back after a restart, the incognito one is not in the file', () => {
  noteIncognito(SECRET)
  let file = ''
  const store = { load: () => file, save: (json: string) => void (file = hideIncognito(json)) }
  const owners = new SimOwners()
  owners.attach(store, () => true)
  owners.claim(SECRET, PHONE)
  owners.claim(PLAIN, PAD)
  expect(owners.ownerOf(PHONE)).toBe(SECRET)
  expect(file).not.toContain('3f2a9c11')
  const again = new SimOwners()
  again.attach(store, (id) => id === PLAIN)
  expect(again.entries().map(([u, o]) => [u, o.chatId])).toEqual([[PAD, PLAIN]])
})

it('whose app is on it: the same record as before for ordinary chats', () => {
  noteIncognito(SECRET)
  let raw = ''
  const deps = { now: () => 1, log: () => {}, saveApps: (json: string) => void (raw = json) } as unknown as AppCleanupDeps
  const cleaner = new SimAppCleanup(deps)
  cleaner.used(PHONE, PLAIN)
  expect(hideIncognito(raw)).toBe(raw)
  cleaner.used(PHONE, SECRET)
  expect(raw).toContain(SECRET)
  expect(JSON.parse(hideIncognito(raw))).toEqual({ [PHONE]: { had: [PLAIN, 'incognito'] } })
})

it('the line for a simulator names it by no id either', () => {
  noteIncognito(SECRET)
  let file = ''
  const line = new SimLine((json) => void (file = hideIncognito(json)))
  line.join(PHONE, SECRET, 1, false, 1)
  line.join(PHONE, PLAIN, 2, false, 2)
  expect(file).toContain(PLAIN)
  expect(file).not.toContain(SECRET)
})

it('memory.log names an ordinary chat as before, an incognito one never, also after its end', () => {
  noteIncognito(SECRET)
  endIncognito(SECRET)
  healthLog(`simulator claim released: AAAAAAAA (chat ${SECRET.slice(0, 8)})`)
  healthLog(`simulator claim released: AAAAAAAA (chat ${PLAIN.slice(0, 8)})`)
  const log = readFileSync(join(at.dir, 'memory.log'), 'utf8')
  expect(log).not.toContain('3f2a9c11')
  expect(log).toContain('(chat incognito)')
  expect(log).toContain('(chat 7b8d0e22)')
})
