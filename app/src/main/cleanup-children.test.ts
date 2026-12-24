import { describe, it, expect } from 'vitest'
import { spawn } from 'child_process'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join } from 'path'
import { _liveChildren, killCleanupChildren, measureSize, trackChild } from './cleanup-children'

describe('cleanup children', () => {
  it('kills what is still running (no orphans after quit)', async () => {
    const child = trackChild(spawn('/bin/sleep', ['30']))
    expect(_liveChildren()).toBe(1)
    const gone = new Promise<string | null>((r) => child.once('exit', (_c, sig) => r(sig)))
    expect(killCleanupChildren()).toBe(1)
    expect(await gone).toBe('SIGKILL')
    expect(_liveChildren()).toBe(0)
  })

  it('measures with nice + du skipping the heavy folders, with a timeout', async () => {
    let seen: { cmd: string; args: string[]; opts: { timeout?: number } } | null = null
    const fake = ((
      cmd: string,
      args: string[],
      opts: { timeout?: number },
      cb: (e: null, o: string) => void
    ) => {
      seen = { cmd, args, opts }
      cb(null, '42\t/x\n')
      return null
    }) as never
    expect(await measureSize('/p/.worktrees/a', fake)).toBe(42 * 1024)
    expect(seen!.cmd).toBe('/usr/bin/nice')
    expect(seen!.args).toContain('node_modules')
    expect(seen!.opts.timeout).toBeGreaterThan(0)
  })
})

/** Every source file of the app, tests and fixtures aside. */
function sources(dir: string): string[] {
  const out: string[] = []
  for (const e of readdirSync(dir)) {
    const p = join(dir, e)
    if (statSync(p).isDirectory()) out.push(...sources(p))
    else if (/\.(ts|tsx)$/.test(e) && !/\.test\.tsx?$/.test(e)) out.push(p)
  }
  return out
}

describe('no du over a whole worktree', () => {
  it('du is only ever started through sizeCommand (or on the app’s own data folder)', () => {
    const root = join(__dirname, '..')
    // The one other du: Settings → Storage, over the app's own userData folders, never a project.
    const allowed = new Set([
      join(root, 'shared', 'conductor-cleanup.ts'),
      join(root, 'main', 'index.ts'),
      // The disk sweep's one figure: du of each project's .superagent/from-agents (rescue copies), never a worktree.
      join(root, 'main', 'disk-sweep.ts'),
      // "Biggest things left": du of ~/Library/Caches, Xcode's folders and folders marked CACHEDIR.TAG, never a worktree.
      join(root, 'main', 'disk-biggest.ts')
    ])
    const offenders: string[] = []
    for (const f of sources(root)) {
      const text = readFileSync(f, 'utf8')
      if (/(['"`])(\/usr\/bin\/)?du\1|\bdu -s/.test(text) && !allowed.has(f)) offenders.push(f)
    }
    expect(offenders).toEqual([])
    // index.ts's du stays on userData paths.
    const idx = readFileSync(join(root, 'main', 'index.ts'), 'utf8')
    const uses = idx.match(/execFile\('du'[^\n]*/g) ?? []
    expect(uses.length).toBeLessThanOrEqual(1)
    expect(idx).toMatch(/const duK = \(path: string\)[\s\S]{0,200}execFile\('du', \['-sk', path\]/)
    expect(idx).toMatch(/groups\.map\(async \(g\)[\s\S]{0,200}g\.paths\.map\(duK\)/)
  })

  it('the Conductor cleanup never measures from a scheduled run or the Folders line', () => {
    const src = readFileSync(join(__dirname, 'conductor-cleanup.ts'), 'utf8')
    // Only the two dry runs the person opens ask for measured sizes.
    expect(src.match(/deps\(true\)/g)?.length).toBe(2)
    expect(src).toMatch(/previewCleanup[\s\S]{0,200}deps\(true\)/)
    expect(src).toMatch(/foldersPreview[\s\S]{0,200}deps\(true\)/)
    const view = src.slice(src.indexOf('export function foldersView'))
    expect(view.slice(0, view.indexOf('\n}\n'))).not.toMatch(/measure|sizeOf|execFile/)
  })
})
