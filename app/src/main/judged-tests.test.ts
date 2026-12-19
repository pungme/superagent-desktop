import { describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, unlinkSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { judgedChanges, judgedFile, setJudged } from './judged-tests'

const fakeKv = () => {
  const m = new Map<string, string>()
  return { get: (k: string) => m.get(k), set: (k: string, v: string) => void m.set(k, v) }
}

describe('judged tests on disk', () => {
  it('catches an edit, a removal and a new file in a judged folder, whatever made them', () => {
    const root = mkdtempSync(join(tmpdir(), 'judged-'))
    try {
      mkdirSync(join(root, 'tests/acceptance'), { recursive: true })
      writeFileSync(join(root, 'tests/acceptance/a.test.ts'), 'expect(1).toBe(1)')
      writeFileSync(join(root, 'tests/acceptance/b.test.ts'), 'expect(2).toBe(2)')
      writeFileSync(join(root, 'e2e.spec.ts'), 'spec')
      const kv = fakeKv()
      expect(setJudged(kv, 'c1', root, ['tests/acceptance/', join(root, 'e2e.spec.ts')])).toEqual([
        'tests/acceptance/',
        'e2e.spec.ts'
      ])
      expect(judgedChanges(kv, 'c1', root)).toEqual([])
      writeFileSync(join(root, 'tests/acceptance/a.test.ts'), 'expect(1).toBe(2)')
      unlinkSync(join(root, 'e2e.spec.ts'))
      writeFileSync(join(root, 'tests/acceptance/c.test.ts'), 'new')
      expect(judgedChanges(kv, 'c1', root)).toEqual([
        'e2e.spec.ts',
        'tests/acceptance/a.test.ts',
        'tests/acceptance/c.test.ts'
      ])
      // Naming them again does not bless the edit.
      setJudged(kv, 'c1', root, ['tests/acceptance/'])
      expect(judgedChanges(kv, 'c1', root)).toContain('tests/acceptance/a.test.ts')
      expect(judgedFile(kv, 'c1', root, join(root, 'tests/acceptance/a.test.ts'))).toBe(
        'tests/acceptance/a.test.ts'
      )
      expect(judgedFile(kv, 'c1', root, 'src/app.ts')).toBeNull()
      expect(judgedFile(kv, 'other', root, 'e2e.spec.ts')).toBeNull()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
