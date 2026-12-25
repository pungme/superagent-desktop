import { relative, resolve, sep } from 'path'
import { cutChatBranch, cutRepo } from './chat-copy'
import { gitBranch } from './files'
import { lazyState } from './lazy-copy'
import { getChat, getWorkspace, takePendingBranch } from './store'
import { isScratch, placesOf, writesOf } from './shell-writes'
import { linkedRepos, repoAt, repoSetOf, repoSetRoot, setMembers } from './repo-set'

/**
 * A chat's copy of a folder of repos starts as links (repo-set.ts). This is
 * what turns one of them into the chat's own worktree at the moment a change to
 * it is about to happen — asked by the tool hooks, before the tool runs.
 *
 * It answers with a reason to hold the tool back, or null to let it through.
 * Holding it back is not a refusal: the repo has just been cut, and the agent
 * is told to do the same thing again, which now lands in its own worktree. The
 * call is not simply let through after the cut because the file it read a
 * moment ago was the project's checkout, unsaved changes and all, and the
 * worktree is cut from the last commit — an edit matched against the old text
 * would fail, or worse, match.
 *
 * Fail-open, like the gate it sits beside: a repo git will not cut stays a
 * link and the write goes to the shared checkout, as it did before chats had
 * copies at all. A stuck agent is the worse outcome.
 */

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const SEARCH_TOOLS = new Set(['Grep', 'Glob'])

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

const cutNote = (name: string, branch: string, path: string): string =>
  `Not an error. Superagent has just given this conversation its own copy of \`${name}\`: ` +
  `${path} is now a git worktree on the branch \`${branch}\`, cut from the last commit, in ` +
  'place of the link to the shared checkout. Nothing was changed. Read the file again from ' +
  'that path (unsaved changes in the shared checkout are not in the copy) and repeat what you ' +
  'were doing.'

/**
 * Whether a shell command changes files outside scratch space (/tmp), as far as can be told from its
 * text (shell-writes.ts). Unclear counts as a write; the agent is asked to call `work_on_repo` first
 * all the same, for what no text shows.
 */
export function writesFiles(command: string, cwd: string = sep): boolean {
  return writesOf(command, cwd).some((w) => !('path' in w) || !isScratch(w.path))
}

const within = (dir: string, path: string): boolean => path === dir || path.startsWith(dir + sep)

/** Whether a text names a repo as a path component: `cd api`, `api/src/x.ts`, `…/project/api`. */
function namesRepo(text: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?:^|[\\s"'\`=/(:,{}])${escaped}(?:$|[\\s"'\`/;&|),}:])`, 'm').test(text)
}

/**
 * The linked repos a shell command writes to: the ones its files are in. Where that is unclear, the
 * one it runs in and any it names.
 */
export function reposWritten(setPath: string, command: string, cwd: string): string[] {
  const linked = linkedRepos(setPath)
  if (linked.length === 0) return []
  const root = repoSetRoot(setPath)
  const roots = placesOf(root)
  const out = new Set<string>()
  const add = (path: string): void => {
    for (const p of placesOf(path)) {
      const base = roots.find((r) => within(r, p))
      const at = repoAt(setPath, base ? root + p.slice(base.length) : p)
      if (at?.state === 'linked') out.add(at.name)
    }
  }
  for (const w of writesOf(command, resolve(cwd))) {
    if ('path' in w) add(w.path)
    else {
      w.dirs.forEach(add)
      for (const name of linked) if (namesRepo(w.text, name)) out.add(name)
    }
  }
  return [...out].sort()
}

/**
 * Called before a tool runs. `chatCwd` is where the chat works, which is what
 * says whether it has a copy at all; `cwd` is where the tool is about to run,
 * when the hook knows — a shell that has stepped through a link reports the
 * project's own folder, which on its own looks like no copy.
 * Returns why the tool should not run as asked, or null.
 */
export async function copyBeforeWrite(
  toolName: string,
  input: unknown,
  chatCwd: string | undefined,
  toolCwd?: string,
  chatId?: string | null
): Promise<string | null> {
  if (chatId) {
    const lazy = await lazyCopyBeforeWrite(toolName, input, chatId, toolCwd)
    if (lazy) return lazy
  }
  const setPath = repoSetOf(chatCwd) ?? repoSetOf(toolCwd)
  if (!setPath) return null
  const cwd = toolCwd || setPath
  const args = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>

  if (EDIT_TOOLS.has(toolName)) {
    const target = str(args.file_path) || str(args.notebook_path)
    if (!target) return null
    const at = repoAt(setPath, target, cwd)
    if (!at) return null
    if (at.state === 'copied') {
      // Its own worktree exists and it reached past it, to the project's.
      return at.viaOriginal
        ? `That path is the shared checkout of \`${at.name}\`. This conversation has its own ` +
            `copy of it: make the change at ${at.inCopy} instead.`
        : null
    }
    const cut = await cutRepo(setPath, at.name)
    if (!cut.ok) return null
    return cutNote(at.name, cut.branch, at.inCopy)
  }

  if (toolName === 'Bash') {
    const command = str(args.command)
    if (!command) return null
    const done: string[] = []
    for (const name of reposWritten(setPath, command, cwd)) {
      const cut = await cutRepo(setPath, name)
      if (cut.ok && cut.fresh) done.push(cutNote(name, cut.branch, cut.path))
    }
    return done.length ? done.join('\n') + '\nRun the command again from the copy.' : null
  }

  if (SEARCH_TOOLS.has(toolName)) {
    // Search does not follow a link it was not pointed at: from the top of the
    // copy it sees none of the repos the chat has not changed, and says "no
    // matches" as if it had looked.
    const linked = linkedRepos(setPath)
    if (linked.length === 0) return null
    const path = str(args.path)
    const where = path ? resolve(cwd, path) : resolve(cwd)
    if (where !== setPath) return null
    const copied = setMembers(setPath).map((m) => m.name)
    return (
      'Searching from the top of the working directory would miss most of this project: ' +
      `${linked.length} of its repositories are links here, and search does not look inside a ` +
      'link unless it is given one. Search one repository at a time by passing it as `path` ' +
      `(${[...copied, ...linked]
        .slice(0, 40)
        .map((n) => `\`${n}\``)
        .join(', ')}), or search all of them from the shell with \`rg --follow\` or \`grep -R\`.`
    )
  }
  return null
}

// --- A chat that started read-only in a single repo's own checkout (lazy-copy.ts) -----------------

/** Inside `dir` and not in one of its agent copies. */
const inCheckout = (project: string, path: string): boolean =>
  within(project, path) && !within(resolve(project, '.worktrees'), path)

/**
 * Where in the shared checkout a shell command writes, or null. `named`: an unclear command that only
 * names the checkout counts too. Not once the chat has its copy: it would be refused again and again.
 */
function checkoutWrite(
  project: string,
  command: string,
  runsIn: string,
  named: boolean
): string | null {
  const roots = placesOf(project)
  const inside = (path: string): string | null => {
    for (const p of placesOf(path)) {
      const base = roots.find((r) => inCheckout(r, p))
      if (base) return project + p.slice(base.length)
    }
    return null
  }
  for (const w of writesOf(command, runsIn)) {
    if ('path' in w) {
      const at = inside(w.path)
      if (at) return at
      continue
    }
    const at = w.dirs.map(inside).find((p) => p !== null)
    if (at) return at
    const text = roots.reduce((t, r) => t.replaceAll(resolve(r, '.worktrees'), ''), w.text)
    if (named && roots.some((r) => text.includes(r))) return project
  }
  return null
}

const lazyCutNote = (project: string, copy: string, branch: string, example: string): string =>
  "Not an error. This conversation started read-only in the project's shared checkout " +
  `(${project}). It is about to change files, so Superagent has just given it its own copy: ` +
  `${copy} is a git worktree on the branch \`${branch}\`, cut from the last commit. Nothing was ` +
  `changed. Make every change there: use paths under ${copy} (for example ${example}) and run ` +
  `shell commands from it (\`cd ${copy}\` first). Never change files in ${project} itself. Read ` +
  'the file again from the copy (unsaved changes in the shared checkout are not in it) and repeat ' +
  'what you were doing.'

/**
 * A lazy chat (no copy yet, working in the project's checkout) about to write there: cut its own
 * worktree now and send it there. After the cut, while its agent still runs from the project folder,
 * a write into the shared checkout is sent to the copy. Null lets the tool run.
 *
 * Fail-open like the rest of this file: if git cannot cut, the write goes ahead in the checkout.
 */
export async function lazyCopyBeforeWrite(
  toolName: string,
  input: unknown,
  chatId: string,
  toolCwd?: string
): Promise<string | null> {
  const state = lazyState(chatId)
  if (!state) return null
  const chat = getChat(chatId)
  const ws = chat ? getWorkspace(chat.workspaceId) : undefined
  if (!chat || !ws?.path) return null
  const project = resolve(ws.path)
  const args = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const runsIn = resolve(toolCwd || chat.cwd || project)

  // Where the write lands, inside the shared checkout; null when it is not a write there.
  let target: string | null = null
  if (EDIT_TOOLS.has(toolName)) {
    const file = str(args.file_path) || str(args.notebook_path)
    if (file && inCheckout(project, resolve(runsIn, file))) target = resolve(runsIn, file)
  } else if (toolName === 'Bash') {
    const command = str(args.command)
    if (command) target = checkoutWrite(project, command, runsIn, state === 'wait')
  }
  if (!target) return null

  if (state === 'cut') {
    const copy =
      chat.cwd && within(resolve(project, '.worktrees'), resolve(chat.cwd)) ? chat.cwd : null
    if (!copy) return null
    const there = resolve(copy, relative(project, target))
    return EDIT_TOOLS.has(toolName)
      ? `That path is the shared checkout. This conversation has its own copy: make the change at ${there} instead.`
      : `This command would change the shared checkout (${project}). This conversation has its own copy: run it from ${copy} (\`cd ${copy}\` first).`
  }

  // `wait`: its first write. The same claim the first message makes, so nothing cuts twice.
  if (chat.cwd) return null
  takePendingBranch(chatId)
  const cwd = await cutChatBranch(chatId, project, chat.title || 'work')
  if (!cwd) return null
  return lazyCutNote(project, cwd, gitBranch(cwd) ?? '', resolve(cwd, relative(project, target)))
}
