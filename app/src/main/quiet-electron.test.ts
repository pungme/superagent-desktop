import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { expect, it } from 'vitest'
import { makeQuietElectron, quietDist } from '../test/quiet-electron'
import { classify } from '../shared/agent-leftovers'

it.skipIf(process.platform !== 'darwin')('a background copy is made once, and the one it is made from is untouched', () => {
  const dir = mkdtempSync(join(tmpdir(), 'quiet-electron-'))
  try {
    const from = join(dir, 'from')
    const plist = 'Electron.app/Contents/Info.plist'
    mkdirSync(join(from, 'Electron.app/Contents'), { recursive: true })
    execFileSync('/usr/bin/plutil', ['-create', 'xml1', join(from, plist)])
    execFileSync('/usr/bin/plutil', ['-insert', 'CFBundleIdentifier', '-string', 'x.y', join(from, plist)])
    const before = readFileSync(join(from, plist), 'utf8')
    const to = join(dir, 'cache/node_modules/electron/dist')
    expect(makeQuietElectron(from, to)).toBe(to)
    const read = (key: string): string =>
      execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', join(to, plist)], { encoding: 'utf8' }).trim()
    expect(read('LSUIElement')).toBe('true')
    expect(read('CFBundleIdentifier')).toBe('x.y')
    expect(readFileSync(join(from, plist), 'utf8')).toBe(before)
    // Nothing half made stays behind, and the next run takes what is there.
    expect(readdirSync(join(to, '..'))).toEqual(['dist'])
    writeFileSync(join(to, 'mark'), '')
    makeQuietElectron(from, to)
    expect(readdirSync(to)).toContain('mark')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('its processes are still known as test copies', () => {
  const run = join(quietDist('39.0.0', '/Users/x'), 'Electron.app/Contents/MacOS/Electron')
  expect(run).toContain(join('node_modules', 'electron', 'dist') + (process.platform === 'win32' ? '\\' : '/'))
  expect(classify(run)).toBe('electron')
})
