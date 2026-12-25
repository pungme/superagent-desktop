import { execFileSync } from 'child_process'
import { existsSync } from 'fs'
import { delimiter, join } from 'path'

/**
 * Real-git tests start thousands of git processes, and most of what each costs is not git's work:
 * `/usr/bin/git` (macOS) and `Git\cmd\git.exe` (Windows) are launchers that start the real one, and a
 * commit also starts `git maintenance`, which can still be in a test's folder when it is removed.
 * So the workers find the real git first, and maintenance, hook samples and fsync are off.
 *
 * GIT_CONFIG_COUNT and not a config file: a test that sets GIT_CONFIG_GLOBAL itself keeps this, and the
 * name, e-mail and line-ending settings of the machine stay what they are.
 */
export default function setup(): void {
  const real = realGitDir()
  if (real) process.env.PATH = `${real}${delimiter}${process.env.PATH ?? ''}`
  if (process.env.GIT_CONFIG_COUNT) return
  const config = [
    ['gc.auto', '0'],
    ['maintenance.auto', 'false'],
    ['core.fsync', 'none'],
    ['init.templateDir', '']
  ]
  process.env.GIT_CONFIG_COUNT = String(config.length)
  config.forEach(([key, value], i) => {
    process.env[`GIT_CONFIG_KEY_${i}`] = key
    process.env[`GIT_CONFIG_VALUE_${i}`] = value
  })
}

function realGitDir(): string | null {
  try {
    const libexec = execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim()
    // Windows: <git>/mingw64/libexec/git-core, and the git beside its DLLs is <git>/mingw64/bin.
    const dir = process.platform === 'win32' ? join(libexec, '..', '..', 'bin') : libexec
    return existsSync(join(dir, process.platform === 'win32' ? 'git.exe' : 'git')) ? dir : null
  } catch {
    return null
  }
}
