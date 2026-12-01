import { describe, expect, it } from 'vitest'
import { existsSync, lstatSync, readdirSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { cleanDerivedOrphans, cleanStoreCopies } from './store-copy-cleanup'

/**
 * Opt-in, READ-ONLY: a dry run of the store-copy cleanup over a real project folder.
 * REAL_STORE_COPIES=<project folder, e.g. ~/HOBBY/superagent> REAL_STORE_COPIES_OUT=<json file>.
 * Nothing is ever removed here (dryRun is fixed), and the live data folder is refused.
 */
const PROJECT = process.env.REAL_STORE_COPIES
describe.skipIf(!PROJECT)('store copies on a real Mac (dry run)', () => {
  it('says what the first run would free', async () => {
    const roots = [join(PROJECT!, '.superagent')]
    const wts = join(PROJECT!, '.worktrees')
    if (existsSync(wts))
      for (const n of readdirSync(wts)) {
        const sa = join(wts, n, '.superagent')
        try {
          if (lstatSync(sa).isDirectory() && !lstatSync(sa).isSymbolicLink()) roots.push(sa)
        } catch {
          /* none */
        }
      }
    const log: string[] = []
    const copies = await cleanStoreCopies({
      roots: () => roots,
      liveDirs: [join(homedir(), 'Library', 'Application Support', 'SuperAgent')],
      dryRun: true,
      log: (l) => log.push(l)
    })
    const derived = await cleanDerivedOrphans({
      dir: join(homedir(), 'Library', 'Developer', 'Xcode', 'DerivedData'),
      dryRun: true,
      log: (l) => log.push(l)
    })
    if (process.env.REAL_STORE_COPIES_OUT)
      writeFileSync(
        process.env.REAL_STORE_COPIES_OUT,
        JSON.stringify({ copies, derived, log }, null, 1)
      )
    expect(copies.dryRun).toBe(true)
  }, 180_000)
})
