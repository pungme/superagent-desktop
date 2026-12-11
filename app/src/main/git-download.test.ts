import { createHash } from 'crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { downloadGit, gitLine, GIT_FILE, type GitDeps } from './git-download'

const bytes = Buffer.from('pretend this is PortableGit '.repeat(1000))
const sha = createHash('sha256').update(bytes).digest('hex')
const stream = (b: Buffer): AsyncIterable<Uint8Array> =>
  (async function* () {
    for (let i = 0; i < b.length; i += 5000) yield b.subarray(i, i + 5000)
  })()
const deps = (over: Partial<GitDeps> = {}): GitDeps => ({
  fetch: async () => ({ ok: true, status: 200, total: bytes.length, body: stream(bytes) }),
  unpack: async (exe, dir) => {
    expect(readFileSync(exe).equals(bytes)).toBe(true)
    mkdirSync(join(dir, 'bin'), { recursive: true })
    writeFileSync(join(dir, 'bin', 'bash.exe'), 'x')
  },
  verify: async () => true,
  ...over
})

describe('first-run Git download', () => {
  it('downloads, checks the checksum, unpacks and puts the folder in place', async () => {
    const dest = join(mkdtempSync(join(tmpdir(), 'sa git ')), 'git')
    await downloadGit(dest, deps(), sha, 'https://x/' + GIT_FILE)
    expect(existsSync(join(dest, 'bin', 'bash.exe'))).toBe(true)
    expect(existsSync(`${dest}.partial`)).toBe(false)
  })
  it('throws a download that does not match its checksum, leaving nothing behind', async () => {
    const dest = join(mkdtempSync(join(tmpdir(), 'sa git ')), 'git')
    await expect(downloadGit(dest, deps(), 'f'.repeat(64))).rejects.toThrow(/checksum/)
    expect(existsSync(dest)).toBe(false)
    expect(existsSync(`${dest}.partial`)).toBe(false)
  })
  it('refuses a bash that does not start, and a bad HTTP answer', async () => {
    const dest = join(mkdtempSync(join(tmpdir(), 'sa git ')), 'git')
    await expect(downloadGit(dest, deps({ verify: async () => false }), sha)).rejects.toThrow(
      /bash/
    )
    await expect(
      downloadGit(
        dest,
        deps({ fetch: async () => ({ ok: false, status: 404, total: 0, body: null }) }),
        sha
      )
    ).rejects.toThrow(/404/)
    expect(existsSync(dest)).toBe(false)
  })
  it('words the progress line', () => {
    expect(gitLine({ state: 'downloading', percent: 34 })).toBe('Downloading Git for Windows… 34%')
    expect(gitLine({ state: 'unpacking', percent: 100 })).toContain('Setting up')
    expect(gitLine({ state: 'idle', percent: 0 })).toBe('')
  })
})
