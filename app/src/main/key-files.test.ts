import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { lookAt, PlaceTaken, writeKeyFile, writeKeyVariable, type Place } from './key-files'

/** A made-up home and project; the person's own ~/.kube is never looked at. */
let root: string, home: string, proj: string, data: string
const git = (...a: string[]): void => void execFileSync('git', ['-C', proj, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a])
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'key-files-')))
  ;[home, proj, data] = ['home', 'proj', 'data'].map((n) => join(root, n))
  for (const d of [home, proj, data]) mkdirSync(d)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))
const look = (raw: string, variable?: string): Promise<Place> => lookAt(raw, variable, { cwd: proj, home, forbidden: [data] })
const mode = (p: string): string => (statSync(p).mode & 0o777).toString(8)

describe('where a key file goes', () => {
  it('a new file in the home folder: full path, outside the project, for this account only', async () => {
    const p = await look('~/.kube/ingenia-prod.yaml')
    expect(p).toMatchObject({ path: join(home, '.kube/ingenia-prod.yaml'), exists: false, outside: true, newFolder: true, checks: [] })
    writeKeyFile(p.path, 'made-up', { replace: false })
    expect([mode(p.path), mode(join(home, '.kube'))]).toEqual(['600', '700'])
    expect((await look('~/.kube/ingenia-prod.yaml')).checks).toEqual(['replace-file'])
    expect(readdirSync(join(home, '.kube'))).toEqual(['ingenia-prod.yaml'])
  })
  it('never replaces without the yes, even a file that appeared a moment ago', () => {
    writeFileSync(join(home, 'k'), 'old')
    expect(() => writeKeyFile(join(home, 'k'), 'new', { replace: false })).toThrow(PlaceTaken)
    expect(readFileSync(join(home, 'k'), 'utf8')).toBe('old')
    expect(readdirSync(home)).toEqual(['k'])
    writeKeyFile(join(home, 'k'), 'new', { replace: true })
    expect(readFileSync(join(home, 'k'), 'utf8')).toBe('new')
  })
  it('shows where a link really leads, and refuses places a key has no business in', async () => {
    symlinkSync(home, join(proj, 'inside'))
    expect(await look('inside/k')).toMatchObject({ path: join(home, 'k'), outside: true })
    expect((await look('../data/x')).blocked).toContain('own data')
    expect((await look('/etc/x')).blocked).toContain('system')
    expect((await look('.')).blocked).toContain('folder')
    writeFileSync(join(proj, 'a'), '')
    linkSync(join(proj, 'a'), join(home, 'b'))
    expect((await look('a')).blocked).toContain('second name')
  })
  it('a folder swapped for a link while the box was open is not followed', async () => {
    const p = await look('keys/k')
    symlinkSync(home, join(proj, 'keys'))
    expect(() => writeKeyFile(p.path, 'x', { replace: false })).toThrow()
    expect(readdirSync(home)).toEqual([])
  })
})

describe('git', () => {
  it('a tracked file needs a yes, one git does not ignore is pointed out, an ignored one is quiet', async () => {
    git('init', '-q')
    writeFileSync(join(proj, '.env'), 'A=1\n')
    writeFileSync(join(proj, '.gitignore'), '.env.local\n.git-hidden\n')
    git('add', '.env', '.gitignore')
    git('commit', '-qm', 'x')
    expect(await look('.env', 'KEY')).toMatchObject({ checks: ['git-tracked'], outside: false })
    expect((await look('.env', 'A')).checks).toEqual(['replace-variable', 'git-tracked'])
    expect(await look('new.env', 'KEY')).toMatchObject({ checks: [], notIgnored: true })
    expect(await look('.env.local', 'KEY')).toMatchObject({ checks: [], notIgnored: false })
    // Taken off disk, still in git.
    rmSync(join(proj, '.env'))
    expect((await look('.env')).checks).toEqual(['git-tracked'])
    expect((await look('.git/config')).blocked).toContain('git')
  })
})

it('a variable: the rest of the file and its permissions stay, never open to others', () => {
  const p = join(proj, '.env')
  writeFileSync(p, '# mine\nA=1\n', { mode: 0o644 })
  writeKeyVariable(p, 'KEY', '-----BEGIN X-----\nabc\n-----END X-----\n')
  expect(readFileSync(p, 'utf8')).toBe("# mine\nA=1\nKEY='-----BEGIN X-----\nabc\n-----END X-----\n'\n")
  expect(mode(p)).toBe('600')
})
