/**
 * What a person entered in their apps is not read off the disk by agents: `apps_check` is the way in,
 * which asks the person when it is not the app's own chat. Judged before a file tool or a shell
 * command runs. A list of known ways, not a sandbox (an agent's shell is the person's own user):
 * a path in the apps folder, or that folder's name in a command. Pure.
 */
const FILE_TOOL = /^(Read|Edit|MultiEdit|Write|NotebookEdit|Glob|Grep|LS|view_file)$/
const SHELL = /^(Bash|run_command|run_terminal_command|shell)$/i

export const APP_DATA_HINT =
  'Blocked by Superagent: what the person keeps in their own agents (the Agents page) is not read from the disk. Use apps_check: in the agent’s own conversation it answers at once, anywhere else the person is asked first.'

/** `a/b/../c` made plain; no file system. */
function plain(path: string): string {
  const out: string[] = []
  for (const part of path.split('/')) {
    if (part === '..') out.pop()
    else if (part && part !== '.') out.push(part)
  }
  return '/' + out.join('/')
}

/** `root`: the folder of all apps. `own`: the files folder of the app this chat builds, if it is one. */
export function appDataVerdict(
  tool: string,
  input: unknown,
  at: { root: string; own?: string; cwd?: string }
): string | null {
  const o = (input ?? {}) as Record<string, unknown>
  // The Mac's disk does not tell upper from lower case.
  const root = plain(at.root).toLowerCase()
  const own = at.own ? plain(at.own).toLowerCase() : null
  const cwd = plain(at.cwd ?? '/').toLowerCase()
  const inside = (p: string, dir: string): boolean => p === dir || p.startsWith(`${dir}/`)
  if (FILE_TOOL.test(tool)) {
    const given = [o.file_path, o.path, o.notebook_path, o.AbsolutePath, tool === 'Glob' ? o.pattern : null]
    for (const g of given) {
      if (typeof g !== 'string' || !g) continue
      const p = plain(g.startsWith('/') ? g : `${cwd}/${g}`).toLowerCase()
      if (inside(p, root) && !(own && inside(p, own))) return APP_DATA_HINT
    }
    return null
  }
  if (!SHELL.test(tool) || typeof o.command !== 'string') return null
  let text = o.command.replace(/\\(.)/g, '$1').replace(/['"]/g, '').toLowerCase()
  if (own) text = text.split(own).join('OWN')
  // "…/Application Support/SuperAgent/apps", however the way there is written; not some project's own
  // "superagent/apps". With a variable or a wildcard for the first part, spelled just as it is on disk.
  const end = (at: string, n: number): string =>
    at.split('/').slice(-n).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('/') + '(?![\\w.-])'
  if (new RegExp(end(root, 3)).test(text)) return APP_DATA_HINT
  const asTyped = o.command.replace(/\\(.)/g, '$1').replace(/['"]/g, '')
  if (new RegExp(`(?:\\$\\{?\\w+\\}?|[*?\\]][^\\s/]*)/${end(plain(at.root), 2)}`).test(asTyped)) return APP_DATA_HINT
  // From the folder above it.
  if (inside(cwd, root.split('/').slice(0, -2).join('/')) && new RegExp(end(root, 2)).test(text)) return APP_DATA_HINT
  // Up and out of its own folder, or out of any app's.
  if (/(?:^|[\s=<(/])(?:OWN)?(?:\/?\.\.\/)+(?:data\.json|history\b|inbox\b|[a-z0-9]{12}\b|\*)/.test(text) && (own || inside(cwd, root)))
    return APP_DATA_HINT
  return null
}
