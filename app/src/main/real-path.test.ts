import { describe, it, expect, afterAll } from 'vitest'
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync, realpathSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { realish } from './real-path'
import { riskAfterRead } from '../shared/injection-risk'

const base = realpathSync(mkdtempSync(join(tmpdir(), 'rp-')))
const root = join(base, 'app')
const outside = join(base, 'outside')
mkdirSync(join(root, 'src'), { recursive: true })
mkdirSync(outside)
writeFileSync(join(outside, 'secret'), 'x')
writeFileSync(join(root, 'src', 'a.ts'), 'x')
symlinkSync(outside, join(root, 'lnk'))
symlinkSync(join(outside, 'secret'), join(root, 'filelink'))
afterAll(() => rmSync(base, { recursive: true, force: true }))

describe('symlinks inside the project', () => {
  const env = { root, resolve: realish }
  const sh = (command: string): unknown => ({ command })
  it('a link out of the project is not inside it, bare or with a path after it', () => {
    for (const c of ['cat lnk', 'cat lnk/secret', 'cat filelink', 'echo x > lnk/new', 'cp a lnk/b', 'touch filelink'])
      expect(riskAfterRead('Bash', sh(c), env), c).not.toBeNull()
    expect(riskAfterRead('Edit', { file_path: join(root, 'lnk', 'secret') }, env)).not.toBeNull()
  })
  it('real files inside stay ordinary, also ones that do not exist yet', () => {
    expect(riskAfterRead('Bash', sh('cat src/a.ts'), env)).toBeNull()
    expect(riskAfterRead('Edit', { file_path: join(root, 'src', 'new.ts') }, env)).toBeNull()
  })
})
