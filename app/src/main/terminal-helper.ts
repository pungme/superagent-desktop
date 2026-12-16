import { chmodSync, existsSync, statSync } from 'fs'
import { join } from 'path'

/**
 * node-pty starts every shell through its `spawn-helper`, which has to be executable. npm run
 * with --ignore-scripts, a copy, or an archive can drop the bit ("posix_spawnp failed"), and in
 * the packaged app the helper sits in app.asar.unpacked. Repaired before a spawn; harmless when
 * it is already right or this is not a Mac / Linux build.
 */
export function fixSpawnHelper(
  resolvePkg: () => string = () => require.resolve('node-pty/package.json')
): string | null {
  try {
    const pkg = resolvePkg().replace('app.asar' + '/', 'app.asar.unpacked/')
    const helper = join(
      pkg,
      '..',
      'prebuilds',
      `${process.platform}-${process.arch}`,
      'spawn-helper'
    )
    if (!existsSync(helper)) return null
    if ((statSync(helper).mode & 0o111) === 0) chmodSync(helper, 0o755)
    return helper
  } catch {
    return null
  }
}
