import { accessSync, constants, lstatSync, readlinkSync, realpathSync } from 'fs'
import { join, resolve } from 'path'

/**
 * Could an agent have put this program there, or swapped it (security review #771: a made-up kubectl in a
 * home folder read like the real one)? Agents run as the person, so: does this account own, or may it
 * write to, the file, a folder on the way to it, or a link in between. When it cannot be told: yes.
 */
export function replaceable(program: string): boolean {
  const me = process.getuid?.()
  let links = 40
  const mine = (p: string): 'yes' | 'no' | 'link' => {
    const st = lstatSync(p)
    if (me !== undefined && st.uid === me) return 'yes'
    if (st.isSymbolicLink()) return 'link'
    try {
      accessSync(p, constants.W_OK)
      return 'yes'
    } catch {
      return 'no'
    }
  }
  const look = (path: string): boolean => {
    const parts = path.split('/').filter(Boolean)
    let at = '/'
    for (let i = 0; i < parts.length; i++) {
      const next = join(at, parts[i])
      const is = mine(next)
      if (is === 'yes') return true
      if (is === 'link')
        return --links < 0 || look(resolve(at, readlinkSync(next), ...parts.slice(i + 1)))
      at = next
    }
    return false
  }
  try {
    return look(resolve(program)) || look(realpathSync(program))
  } catch {
    return true
  }
}
