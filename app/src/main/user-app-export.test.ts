import { spawn } from 'node:child_process'
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readSourceFile } from './user-app-files'

/** What leaves this Mac is read from the app's own files, whatever is swapped in meanwhile. */
const SECRET = 'OUTSIDE_THE_APP'
let root: string
let dir: string
let outside: string
const read = (rel: string, max = 1000): string => {
  const r = readSourceFile(dir, rel, max)
  return r.ok ? r.body.toString() : r.why
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'app-export-'))
  dir = join(root, 'apps', 'aaaaaaaaaaaa', 'files')
  outside = join(root, 'outside')
  mkdirSync(join(dir, 'js', 'deep'), { recursive: true })
  mkdirSync(join(outside, 'deep'), { recursive: true })
  writeFileSync(join(dir, 'index.html'), 'page')
  writeFileSync(join(dir, 'js', 'deep', 'a.js'), 'mine')
  writeFileSync(join(outside, 'index.html'), SECRET)
  writeFileSync(join(outside, 'deep', 'a.js'), SECRET)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('reading an app’s file to send it', () => {
  it('reads its own files', () => {
    expect(read('index.html')).toBe('page')
    expect(read('js/deep/a.js')).toBe('mine')
  })
  it('refuses a link in the file’s place, in any folder’s place, and in the app’s own', () => {
    rmSync(join(dir, 'index.html'))
    symlinkSync(join(outside, 'index.html'), join(dir, 'index.html'))
    expect(read('index.html')).toBe('unsafe')

    renameSync(join(dir, 'js'), join(root, 'js-was'))
    symlinkSync(outside, join(dir, 'js'))
    expect(read('js/deep/a.js')).toBe('unsafe')

    renameSync(dir, join(root, 'files-was'))
    symlinkSync(outside, dir)
    expect(read('index.html')).toBe('unsafe')

    rmSync(dir)
    renameSync(join(root, 'apps', 'aaaaaaaaaaaa'), join(root, 'app-was'))
    mkdirSync(join(root, 'fake', 'files'), { recursive: true })
    writeFileSync(join(root, 'fake', 'files', 'index.html'), SECRET)
    symlinkSync(join(root, 'fake'), join(root, 'apps', 'aaaaaaaaaaaa'))
    expect(read('index.html')).toBe('unsafe')
  })
  it('refuses a second name for a file from elsewhere, a folder, and a way out', () => {
    linkSync(join(outside, 'index.html'), join(dir, 'hard.html'))
    expect(read('hard.html')).toBe('unsafe')
    expect(read('js')).toBe('unsafe')
    expect(read('../../../outside/index.html')).toBe('unsafe')
    expect(read('gone.html')).toBe('unsafe')
  })
  it('counts the bytes it reads', () => {
    expect(read('index.html', 4)).toBe('page')
    expect(read('index.html', 3)).toBe('big')
    writeFileSync(join(dir, 'large.js'), 'x'.repeat(200_000))
    expect(read('large.js', 200_000)).toHaveLength(200_000)
    expect(read('large.js', 199_999)).toBe('big')
  })

  // Not at a chosen moment: another process swaps the folder for a link and back, all the time.
  it('never returns the other file while its folder is being swapped', async () => {
    const js = join(dir, 'js')
    const swapper = spawn(process.execPath, [
      '-e',
      `const fs=require('fs');const [js,was,out]=process.argv.slice(1);process.stdout.write('go');
       const end=Date.now()+3000;while(Date.now()<end){fs.renameSync(js,was);fs.symlinkSync(out,js);fs.unlinkSync(js);fs.renameSync(was,js)}`,
      js,
      join(root, 'js-was'),
      outside
    ])
    const over = new Promise((r) => swapper.on('close', r))
    await new Promise((r) => swapper.stdout.once('data', r))
    const seen = { mine: 0, refused: 0, plain: 0 }
    const end = Date.now() + 2500
    while (Date.now() < end) {
      const got = read('js/deep/a.js')
      expect(got).not.toBe(SECRET)
      if (got === 'mine') seen.mine++
      else seen.refused++
      // The control: an ordinary read does fall for it.
      try {
        if (readFileSync(join(js, 'deep', 'a.js'), 'utf8') === SECRET) seen.plain++
      } catch {
        // between two swaps
      }
    }
    await over
    expect(seen.plain).toBeGreaterThan(0)
    expect(seen.mine).toBeGreaterThan(0)
    expect(seen.refused).toBeGreaterThan(0)
  }, 15_000)
})
