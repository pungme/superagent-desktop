import { randomUUID } from 'crypto'
import {
  TERM_TABS_MAX,
  appendKept,
  clampSize,
  pickShell,
  shellArgs,
  tabTitle,
  termEnv,
  type TermTab
} from '../shared/terminal'

/** What of node-pty's IPty the manager uses (a fake in tests). */
export interface PtyLike {
  pid: number
  onData(cb: (d: string) => void): { dispose(): void }
  onExit(cb: (e: { exitCode: number }) => void): { dispose(): void }
  write(d: string): void
  resize(cols: number, rows: number): void
  kill(signal?: string): void
}

export interface TermDeps {
  spawn(
    file: string,
    args: string[],
    opts: { cwd: string; env: Record<string, string>; cols: number; rows: number }
  ): PtyLike
  env: Record<string, string | undefined>
  platform: string
  home: string
  dirExists(p: string): boolean
  /** Output for a window that shows this tab. */
  emitData(id: string, data: string): void
  emitExit(id: string, code: number): void
}

interface Session {
  id: string
  desk: string
  cwd: string
  title: string
  pty: PtyLike
  kept: string
  exited: number | null
  n: number
}

/**
 * The person's shells. One map of tabs per conversation (`desk`: the chat id, else the project's),
 * kept alive while the pane is closed or the chat is not on screen, killed with the chat or the
 * app. Nothing here is reachable by an agent: no MCP tool, no hook, and the IPC that drives it
 * answers only the app's own window (terminal.ts).
 */
export class Terminals {
  private sessions = new Map<string, Session>()
  constructor(private d: TermDeps) {}

  list(desk: string): TermTab[] {
    return [...this.sessions.values()]
      .filter((s) => s.desk === desk)
      .map((s) => ({ id: s.id, title: s.title, cwd: s.cwd, exited: s.exited }))
  }

  create(desk: string, cwd: string, cols?: unknown, rows?: unknown): TermTab | null {
    const mine = [...this.sessions.values()].filter((s) => s.desk === desk)
    if (mine.length >= TERM_TABS_MAX) return null
    const dir = cwd && this.d.dirExists(cwd) ? cwd : this.d.home
    const size = clampSize(cols, rows)
    const shell = pickShell(this.d.env, this.d.platform)
    const pty = this.d.spawn(shell, shellArgs(shell, this.d.platform), {
      cwd: dir,
      env: termEnv(this.d.env, this.d.platform),
      cols: size.cols,
      rows: size.rows
    })
    const n = Math.max(0, ...mine.map((s) => s.n)) + 1
    const s: Session = {
      id: randomUUID(),
      desk,
      cwd: dir,
      title: tabTitle(dir, this.d.home, n),
      pty,
      kept: '',
      exited: null,
      n
    }
    pty.onData((chunk) => {
      s.kept = appendKept(s.kept, chunk)
      this.d.emitData(s.id, chunk)
    })
    pty.onExit(({ exitCode }) => {
      s.exited = exitCode
      this.d.emitExit(s.id, exitCode)
    })
    this.sessions.set(s.id, s)
    return { id: s.id, title: s.title, cwd: s.cwd, exited: null }
  }

  /** What a window that attaches later needs to draw the tab as it is. */
  kept(id: string): string {
    return this.sessions.get(id)?.kept ?? ''
  }

  write(id: string, data: unknown): void {
    const s = this.sessions.get(id)
    if (!s || s.exited !== null || typeof data !== 'string' || data.length > 1_000_000) return
    s.pty.write(data)
  }

  resize(id: string, cols: unknown, rows: unknown): void {
    const s = this.sessions.get(id)
    if (!s || s.exited !== null) return
    const z = clampSize(cols, rows)
    try {
      s.pty.resize(z.cols, z.rows)
    } catch {
      // the shell just ended
    }
  }

  /** Closes one tab: the shell is killed and the tab forgotten. */
  close(id: string): void {
    const s = this.sessions.get(id)
    if (!s) return
    this.sessions.delete(id)
    this.kill(s)
  }

  /** The conversation is gone: every tab of it goes. */
  closeDesk(desk: string): void {
    for (const s of [...this.sessions.values()]) if (s.desk === desk) this.close(s.id)
  }

  closeAll(): void {
    for (const id of [...this.sessions.keys()]) this.close(id)
  }

  private kill(s: Session): void {
    if (s.exited !== null) return
    try {
      s.pty.kill()
    } catch {
      // already gone
    }
  }

  /** Whether a shell of this desk is running something (for a quit warning). */
  count(): number {
    return [...this.sessions.values()].filter((s) => s.exited === null).length
  }
}
