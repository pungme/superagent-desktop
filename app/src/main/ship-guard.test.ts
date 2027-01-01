import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ root: '', state: undefined as object | undefined }))
vi.mock('electron', () => ({ app: { getPath: () => h.root } }))
vi.mock('./store', () => ({ getDb: () => ({}) }))
vi.mock('./user-apps-store', () => ({ appRowByChat: (_: unknown, c: string) => (c === 'ship' ? { id: 'a', origin: 'ours', catalogId: 'ship-check' } : c === 'mine' ? { id: 'b', origin: 'own' } : undefined) }))
vi.mock('./ship-state', () => ({ shipState: () => h.state }))
import { SHIP_PAGE_ASK, SHIP_PAGE_TOOL } from '../shared/approval-words'
import { shipBeforeAgent } from './ship-guard'

h.root = realpathSync(mkdtempSync(join(tmpdir(), 'ship-guard-')))
const files = join(h.root, 'apps/a/files')
const shop = join(h.root, 'shop')
mkdirSync(files, { recursive: true })
mkdirSync(shop)
for (const f of ['.env', 'a.ts']) writeFileSync(join(shop, f), 'x')
afterAll(() => rmSync(h.root, { recursive: true, force: true }))
beforeEach(() => void (h.state = { folder: shop, at: shop, run: 'npm run dev', running: true }))
const is = (tool: string, input: object, chat = 'ship'): string => {
  const v = shipBeforeAgent(chat, tool, input, files)
  return !v ? 'go' : 'no' in v ? 'no' : 'ask'
}

it('reads the project it checks and its own page, and no keys', () => {
  expect(is('Read', { file_path: join(shop, 'a.ts') })).toBe('go')
  expect(is('Read', { file_path: 'index.html' })).toBe('go')
  expect(is('Glob', { path: shop, pattern: '**/*.ts' })).toBe('go')
  for (const p of [join(shop, '.env'), join(h.root, 'cove.db'), '/etc/passwd', '~/.ssh/id_rsa', join(shop, '../other/a.ts'), '']) expect(is('Read', { file_path: p }), p).toBe('no')
  h.state = undefined
  expect(is('Read', { file_path: join(shop, 'a.ts') })).toBe('no')
})
it('its page, which works out the verdict, is not changed while a check goes on', () => {
  expect(is('Edit', { file_path: 'index.html' })).toBe('no')
  h.state = { folder: shop, running: false }
  // Later it is the person's to say: the results stand on that page.
  expect(shipBeforeAgent('ship', 'Edit', { file_path: 'index.html' }, files)).toEqual({ ask: SHIP_PAGE_ASK, as: SHIP_PAGE_TOOL })
  // Nothing else in its folder is the page.
  for (const f of ['.claude/settings.json', '.claude/settings.local.json', 'CLAUDE.md', 'AGENTS.md', '.mcp.json', 'app.js', 'sub/index.html', 'index.html.bak', '.', '../data.json', 'from-agent.json']) for (const t of ['Write', 'Edit', 'MultiEdit', 'NotebookEdit']) expect(is(t, { file_path: f }), f).toBe('no')
  for (const f of ['from-agent.json', 'From-Agent.JSON', './FROM-AGENT.json']) expect(is('Write', { file_path: f }), f).toBe('no')
  expect(is('Write', { file_path: join(shop, 'a.ts') })).toBe('no')
})
it('commands: the start goes, the unknown is asked, and of a live app there is nothing to run', () => {
  expect(is('Bash', { command: `cd '${shop.replaceAll("'", "'\\''")}' && npm run dev` })).toBe('go')
  expect(is('Bash', { command: 'python3 x.py' })).toBe('ask')
  expect(is('Bash', { command: 'git push' })).toBe('no')
  expect(is('Monitor', { command: 'git push' })).toBe('no')
  h.state = { live: true, running: true }
  expect(is('Bash', { command: 'git log' })).toBe('no')
})
it('no other conversation is touched', () => {
  for (const c of ['mine', 'chat']) expect(is('Bash', { command: 'git push' }, c)).toBe('go')
})
