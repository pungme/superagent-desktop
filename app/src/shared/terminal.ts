/**
 * The Terminal pane's pure rules (no Electron, no node-pty): which shell, which environment,
 * how much output is kept for a pane that was closed and reopened, and the words.
 *
 * The terminal is the PERSON's own shell (2026-12-16, Niels: "a native terminal in Superagent
 * … to run some commands to unlock certain databases"). Agents have no tool for it and no
 * IPC reaches it except from the app's own window (main/terminal.ts).
 */

/** Output kept per tab for a pane that attaches later (switching chats, reopening). */
export const TERM_BUFFER_MAX = 400_000
/** Tabs per conversation. */
export const TERM_TABS_MAX = 8
export const TERM_COLS_DEFAULT = 100
export const TERM_ROWS_DEFAULT = 28

/** The shell to run: the person's `$SHELL` when it is an absolute path, else the Mac's default. */
export function pickShell(env: Record<string, string | undefined>, platform: string): string {
  const s = env.SHELL
  if (s && s.startsWith('/') && !/\s/.test(s)) return s
  if (platform === 'win32') return env.ComSpec || 'powershell.exe'
  return platform === 'darwin' ? '/bin/zsh' : '/bin/bash'
}

/** Variables that belong to Superagent or to an agent's run, never to the person's own shell. */
const DROP = [
  /^COVE_/,
  /^SUPERAGENT_/,
  /^ELECTRON_/,
  /^CLAUDE_CODE_/,
  /^CLAUDECODE$/,
  /^CLAUDE_CONFIG_DIR$/,
  /^ANTHROPIC_/,
  /^NODE_OPTIONS$/,
  /^ELECTRON_RUN_AS_NODE$/
]

/** The environment of a new tab: the app's own, minus what only the app and its agents use. */
export function termEnv(
  base: Record<string, string | undefined>,
  platform: string
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined) continue
    if (DROP.some((r) => r.test(k))) continue
    out[k] = v
  }
  out.TERM = 'xterm-256color'
  out.COLORTERM = 'truecolor'
  out.TERM_PROGRAM = 'Superagent'
  // A Mac app's PATH is short when started from the Dock; a login shell (-l) fills in the rest.
  if (!out.LANG) out.LANG = 'en_US.UTF-8'
  void platform
  return out
}

/** A login shell, like Terminal.app opens one. */
export function shellArgs(shell: string, platform: string): string[] {
  if (platform === 'win32') return []
  const name = shell.split('/').pop() ?? ''
  // fish, zsh, bash, sh, ksh and dash all take -l.
  return /^(zsh|bash|fish|sh|ksh|dash|tcsh|csh)$/.test(name) ? ['-l'] : []
}

/** Appends output to what is kept, dropping the oldest from the front once it is too long. */
export function appendKept(kept: string, chunk: string, max = TERM_BUFFER_MAX): string {
  const all = kept + chunk
  if (all.length <= max) return all
  const cut = all.length - max
  // Never start in the middle of an escape sequence: begin at the next line break.
  const nl = all.indexOf('\n', cut)
  return nl >= 0 && nl - cut < 4096 ? all.slice(nl + 1) : all.slice(cut)
}

/** Clamp a size sent by the window to something a pty takes. */
export function clampSize(cols: unknown, rows: unknown): { cols: number; rows: number } {
  const n = (v: unknown, d: number): number => {
    const x = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : d
    return Math.max(2, Math.min(500, x))
  }
  return { cols: n(cols, TERM_COLS_DEFAULT), rows: n(rows, TERM_ROWS_DEFAULT) }
}

/** A tab's title from its folder, "~" for home. */
export function tabTitle(cwd: string, home: string, n: number): string {
  const rel = home && cwd === home ? '~' : (cwd.split('/').filter(Boolean).pop() ?? cwd)
  return n > 1 ? `${rel} ${n}` : rel
}

export interface TermTab {
  id: string
  title: string
  cwd: string
  exited: number | null
}
