import { afterAll, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { workMark } from './work-mark'

const dir = mkdtempSync(join(tmpdir(), 'sa-mark-'))
afterAll(() => rmSync(dir, { recursive: true }))

it('changes with a commit, an edit and a new file, in a folder of repositories too', async () => {
  const repo = join(dir, 'app')
  mkdirSync(repo)
  const git = (...a: string[]): void => void execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: repo })
  git('init', '-q')
  writeFileSync(join(repo, 'a'), '1')
  const marks = [await workMark(repo), await workMark(dir)]
  expect(await workMark(repo)).toBe(marks[0])
  for (const step of [() => git('add', '.'), () => git('commit', '-qm', 'x'), () => writeFileSync(join(repo, 'a'), '22'), () => writeFileSync(join(repo, 'a'), '333'), () => writeFileSync(join(repo, 'b'), '')]) {
    step()
    const now = [await workMark(repo), await workMark(dir)]
    expect(marks).not.toContain(now[0])
    expect(marks).not.toContain(now[1])
    marks.push(...now)
  }
  expect(await workMark(join(dir, 'none'))).toBe('none')
})
