import { appendFileSync, existsSync, mkdtempSync, readFileSync, statSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { expect, it, vi } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'conn-log-'))
vi.mock('electron', () => ({ app: { getPath: () => dir } }))
import { connLog, LOG_MAX_BYTES } from './conn-log'

it('stays bounded while the app runs, whatever fills it', () => {
  const file = join(dir, 'companion.log')
  appendFileSync(file, 'from the run before\n')
  const line = 'é'.repeat(1000)
  for (let i = 0; i < 700; i++) connLog(`${i} ${line}`) // about 1.4 MB
  expect(statSync(file).size).toBeLessThanOrEqual(LOG_MAX_BYTES)
  expect(statSync(file + '.old').size).toBeLessThanOrEqual(LOG_MAX_BYTES)
  expect(existsSync(file + '.old.old')).toBe(false)
  // The newest line is there, and the one kept file joins on without a gap.
  const n = (f: string): number[] =>
    readFileSync(f, 'utf8').trim().split('\n').map((l) => Number(l.split(' ')[1]))
  const [old, now] = [n(file + '.old'), n(file)]
  expect(now.at(-1)).toBe(699)
  expect(now[0]).toBe(old.at(-1)! + 1)
})
