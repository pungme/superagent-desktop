import { describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, existsSync, symlinkSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { cleanTemp } from './temp-cleanup'

const old = (p: string, days: number): void => {
  const t = new Date(Date.now() - days * 86_400_000)
  utimesSync(p, t, t)
}

describe('cleanTemp on a real folder', () => {
  it('removes old Superagent scratch and pasted images, keeps the rest', async () => {
    const T = mkdtempSync(join(tmpdir(), 'tempclean-'))
    const mk = (n: string, days: number, file = false): string => {
      const p = join(T, n)
      if (file) writeFileSync(p, 'x')
      else mkdirSync(p, { recursive: true })
      old(p, days)
      return p
    }
    mk('superagent-pasted', 0)
    const oldPaste = mk('superagent-pasted/paste-1-aa.png', 9, true)
    const newPaste = mk('superagent-pasted/paste-2-bb.png', 1, true)
    const remembered = mk('superagent-pasted/paste-3-cc.png', 30, true)
    const scratch = mk('cove-load-data-AbCdEf', 2)
    writeFileSync(join(scratch, 'cove.db'), 'x')
    old(scratch, 2)
    const fresh = mk('cove-load-data-ZzZzZz', 0)
    const xcode = mk('TemporaryDirectory.ab12CD', 40)
    const brave = mk('com.brave.Browser.x1y2z3', 40)
    // A link named like ours, pointing at something precious: never followed, never removed.
    const precious = mkdtempSync(join(tmpdir(), 'precious-'))
    writeFileSync(join(precious, 'keep.txt'), 'x')
    symlinkSync(precious, join(T, 'cove-link-data-LnKlnk'))

    const r = await cleanTemp({ dir: T, memory: () => ['see superagent-pasted/paste-3-cc.png'] })
    expect(existsSync(oldPaste)).toBe(false)
    expect(existsSync(scratch)).toBe(false)
    for (const p of [newPaste, remembered, fresh, xcode, brave, join(precious, 'keep.txt'), join(T, 'superagent-pasted')])
      expect(existsSync(p)).toBe(true)
    expect(r.removed).toBe(2)
    expect(r.before.others).toBe(r.after.others)
  })

  it('a dry run removes nothing', async () => {
    const T = mkdtempSync(join(tmpdir(), 'tempclean-'))
    const p = join(T, 'sa-attach-AbCdEf')
    mkdirSync(p)
    old(p, 3)
    const r = await cleanTemp({ dir: T, dryRun: true })
    expect(r.removed).toBe(1)
    expect(existsSync(p)).toBe(true)
  })
})
