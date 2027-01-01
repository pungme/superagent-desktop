import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'

const at = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({ app: { getPath: () => at.dir } }))

import { agentLog } from './agent-log'
import { endIncognito, noteIncognito, resetIncognito } from './incognito-ids'

const SECRET = '3f2a9c11-1111-4222-8333-444455556666'
const PLAIN = '7b8d0e22-1111-4222-8333-444455556666'
const RUN = 'run00001-aaaa'
const log = (): string => readFileSync(join(at.dir, 'agents.log'), 'utf8')

beforeAll(() => void (at.dir = mkdtempSync(join(tmpdir(), 'agent-log-'))))
afterAll(() => rmSync(at.dir, { recursive: true, force: true }))
afterEach(() => resetIncognito())

it('a message a stop has overtaken is not quoted for an incognito chat, also after its end', () => {
  noteIncognito(SECRET)
  agentLog('stopped-since', RUN, `chat=${SECRET} not sent: quillfern one`)
  agentLog('nudge-held', SECRET.slice(0, 8), 'waits on the person (ask): quillfern two')
  endIncognito(SECRET)
  agentLog('stopped-since', RUN, `chat=${SECRET} not sent: quillfern three`)
  expect(log()).not.toMatch(/quillfern|3f2a9c11/)
  expect(log().match(/ incognito /g)).toHaveLength(3)
})

it('an ordinary chat keeps its whole line while an incognito one is open', () => {
  noteIncognito(SECRET)
  agentLog('stopped-since', RUN, `chat=${PLAIN} not sent: mapleroad`)
  agentLog('nudge-held', PLAIN.slice(0, 8), 'waits on the person (ask): mapleroad')
  agentLog('restart-resume', '', 'two chats')
  expect(log()).toContain(`stopped-since run00001 chat=${PLAIN} not sent: mapleroad`)
  expect(log()).toContain('nudge-held 7b8d0e22 waits on the person (ask): mapleroad')
  expect(log()).toContain('restart-resume  two chats')
})
