import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import { isSelfApp } from '../shared/computer-use'

const dir = __dirname
const sources = readdirSync(dir)
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
  .map((f) => [f, readFileSync(join(dir, f), 'utf8')] as const)

describe('the Terminal is the person’s own', () => {
  it('only terminal.ts handles term:* channels, and each one checks the sender', () => {
    for (const [f, src] of sources) {
      if (f === 'terminal.ts') continue
      expect(src.includes("'term:"), f).toBe(false)
    }
    const t = readFileSync(join(dir, 'terminal.ts'), 'utf8')
    const parts = t
      .split('ipcMain.')
      .slice(1)
      .filter((x) => x.startsWith("handle('term:") || x.startsWith("on('term:"))
    expect(parts.length).toBe(6)
    for (const h of parts)
      expect(/guard\(e|ok\(e\)/.test(h.slice(0, 260)), h.slice(0, 80)).toBe(true)
  })
  it('has no agent tool: no MCP / hook file mentions the terminal manager', () => {
    for (const [f, src] of sources) {
      if (
        f === 'terminal.ts' ||
        f === 'terminal-core.ts' ||
        f === 'terminal-gone.ts' ||
        f === 'store.ts' ||
        f === 'index.ts'
      )
        continue
      expect(/terminal-core|from '\.\/terminal'|registerTerminalIpc/.test(src), f).toBe(false)
    }
  })
  it('is a refused region for computer use inside Superagent’s own window', () => {
    // Computer use works in Superagent's window except where marked data-agent-off
    // (shared/self-guard.ts; the window reports the marks). The pane's root must carry it, or an
    // agent could click or type into the shell.
    const pane = readFileSync(join(dir, '../renderer/src/components/TerminalPane.tsx'), 'utf8')
    expect(/className="term-pane"[^>]*data-agent-off=""/.test(pane)).toBe(true)
    // Remote control (the phone) still refuses every window of Superagent's.
    expect(isSelfApp('dev.superagent.app')).toBe(true)
  })
})
