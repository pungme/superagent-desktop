/* eslint-disable react-hooks/refs, react-hooks/immutability -- xterm instances are imperative objects
   kept in a ref on purpose; their DOM hosts are driven by effects and handlers, not by render. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Terminal, type ITheme } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import '@xterm/xterm/css/xterm.css'
import './terminal.css'
import type { TermTab } from '../../../shared/terminal'
import { TERM_TABS_MAX } from '../../../shared/terminal'
import { termTheme } from '../lib/terminal-theme'

interface Live {
  term: Terminal
  fit: FitAddon
  host: HTMLDivElement
  ready: boolean
}

/**
 * The person's own terminal, beside the chat (2026-12-16, "a native terminal in Superagent").
 * The shells live in main (node-pty) and outlive this pane: closing it, or switching to another
 * chat, only drops the drawing; opening it again repaints each tab from main's kept output.
 * Nothing an agent does can type into it or read it (there is no tool for it).
 */
export function TerminalPane({
  deskKey,
  cwd,
  visible,
  onClose
}: {
  deskKey: string
  cwd: string
  visible: boolean
  onClose: () => void
}): React.JSX.Element {
  const [tabs, setTabs] = useState<TermTab[]>([])
  const [active, setActive] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const live = useRef(new Map<string, Live>())
  const stage = useRef<HTMLDivElement>(null)
  const activeRef = useRef<string | null>(null)
  activeRef.current = active
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  const sizeOf = (l: Live): void => {
    try {
      l.fit.fit()
    } catch {
      // not laid out yet
    }
  }

  /** Draws one tab: an xterm in a host of its own, fed from main's kept output. */
  const draw = useCallback(
    async (tab: TermTab): Promise<void> => {
      const st = stage.current
      if (!st || live.current.has(tab.id)) return
      const host = document.createElement('div')
      host.className = 'term-host'
      host.dataset.tab = tab.id
      st.appendChild(host)
      const term = new Terminal({
        fontFamily: "ui-monospace, 'SF Mono', Menlo, Monaco, monospace",
        fontSize: 12.5,
        lineHeight: 1.25,
        cursorBlink: true,
        cursorStyle: 'bar',
        scrollback: 10000,
        allowProposedApi: true,
        macOptionIsMeta: false,
        theme: termTheme()
      })
      const fit = new FitAddon()
      term.loadAddon(fit)
      term.loadAddon(
        new WebLinksAddon((_e, uri) => {
          if (/^https?:\/\//i.test(uri)) window.cove.linkOpenExternal(uri)
        })
      )
      term.open(host)
      const l: Live = { term, fit, host, ready: false }
      live.current.set(tab.id, l)
      term.onData((d) => {
        const cur = tabsRef.current.find((t) => t.id === tab.id)
        // A shell that ended: Return starts a new one in its place.
        if (cur && cur.exited !== null) {
          if (d === '\r') void restart(tab.id)
          return
        }
        window.cove.termWrite(tab.id, d)
      })
      // Copy and paste are xterm's own (⌘C copies a selection, with none Ctrl-C reaches the shell).
      term.attachCustomKeyEventHandler((e) => {
        // The app's own chord for this pane goes to the menu, not the shell.
        if (e.ctrlKey && !e.metaKey && !e.altKey && e.key === '`') return false
        return true
      })
      sizeOf(l)
      window.cove.termResize(tab.id, term.cols, term.rows)
      const kept = await window.cove.termKept(tab.id)
      if (kept) term.write(kept)
      l.ready = true
      if (tab.exited !== null) term.write(exitedLine(tab.exited))
      show(activeRef.current)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  )
  const tabsRef = useRef<TermTab[]>([])
  tabsRef.current = tabs

  const show = (id: string | null): void => {
    for (const [k, l] of live.current) {
      const on = k === id
      l.host.style.display = on ? '' : 'none'
      if (on) {
        sizeOf(l)
        window.cove.termResize(k, l.term.cols, l.term.rows)
        if (visible) l.term.focus()
      }
    }
  }

  const add = useCallback(async (): Promise<void> => {
    const st = stage.current
    const l = [...live.current.values()][0]
    const cols = l?.term.cols ?? (st ? Math.floor(st.clientWidth / 7.6) : undefined)
    const rows = l?.term.rows ?? (st ? Math.floor(st.clientHeight / 16) : undefined)
    const r = await window.cove.termCreate(deskKey, cwd, cols, rows)
    if ('error' in r) {
      setError(r.error)
      return
    }
    setError(null)
    setTabs((t) => [...t, r.tab])
    setActive(r.tab.id)
  }, [deskKey, cwd])

  const restart = async (id: string): Promise<void> => {
    window.cove.termClose(id)
    removeLive(id)
    setTabs((t) => t.filter((x) => x.id !== id))
    await add()
  }

  const removeLive = (id: string): void => {
    const l = live.current.get(id)
    if (!l) return
    l.term.dispose()
    l.host.remove()
    live.current.delete(id)
  }

  const closeTab = (id: string): void => {
    window.cove.termClose(id)
    removeLive(id)
    const rest = tabsRef.current.filter((t) => t.id !== id)
    setTabs(rest)
    if (rest.length === 0) closeRef.current()
    else if (activeRef.current === id) setActive(rest[rest.length - 1].id)
  }

  // Tabs of this conversation, or a first one. Re-run for another conversation (the pane is
  // kept mounted by the desk, only its key changes).
  useEffect(() => {
    let alive = true
    const mine = live.current
    void (async () => {
      const have = await window.cove.termList(deskKey)
      if (!alive) return
      if (have.length) {
        setTabs(have)
        setActive(have[0].id)
      } else {
        await add()
      }
    })()
    return () => {
      alive = false
      for (const id of [...mine.keys()]) removeLive(id)
      setTabs([])
      setActive(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deskKey])

  // Draw every tab we know of, and show the active one.
  useEffect(() => {
    void (async () => {
      for (const t of tabs) await draw(t)
      show(active)
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabs.map((t) => t.id).join(','), active, visible])

  // Output and exits.
  useEffect(() => {
    const offData = window.cove.onTermData(({ id, data }) => {
      const l = live.current.get(id)
      if (l?.ready) l.term.write(data)
    })
    const offExit = window.cove.onTermExit(({ id, code }) => {
      setTabs((t) => t.map((x) => (x.id === id ? { ...x, exited: code } : x)))
      live.current.get(id)?.term.write(exitedLine(code))
    })
    return () => {
      offData()
      offExit()
    }
  }, [])

  // Size follows the pane.
  useEffect(() => {
    const st = stage.current
    if (!st) return
    let raf = 0
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const id = activeRef.current
        const l = id ? live.current.get(id) : undefined
        if (!id || !l || st.clientWidth < 20) return
        sizeOf(l)
        window.cove.termResize(id, l.term.cols, l.term.rows)
      })
    })
    ro.observe(st)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [])

  // Light / dark and the accent follow the app.
  useEffect(() => {
    const apply = (): void => {
      const th: ITheme = termTheme()
      for (const l of live.current.values()) l.term.options.theme = th
    }
    const mo = new MutationObserver(apply)
    mo.observe(document.documentElement, { attributes: true })
    return () => mo.disconnect()
  }, [])

  return (
    <div className="term-pane" data-testid="terminal-pane" data-desk={deskKey} data-agent-off="">
      <div className="term-head">
        <div className="term-tabs" role="tablist">
          {tabs.map((t) => (
            <div
              key={t.id}
              role="tab"
              aria-selected={t.id === active}
              className={`term-tab${t.id === active ? ' on' : ''}${t.exited !== null ? ' ended' : ''}`}
              onClick={() => setActive(t.id)}
              title={t.cwd}
            >
              <span className="term-tab-title">{t.title}</span>
              <button
                className="term-tab-x"
                aria-label={`Close ${t.title}`}
                onClick={(e) => {
                  e.stopPropagation()
                  closeTab(t.id)
                }}
              >
                ×
              </button>
            </div>
          ))}
          <button
            className="term-add"
            title={tabs.length >= TERM_TABS_MAX ? 'Too many tabs' : 'New tab'}
            aria-label="New terminal tab"
            disabled={tabs.length >= TERM_TABS_MAX}
            onClick={() => void add()}
          >
            +
          </button>
        </div>
        <div className="term-head-spacer" />
        <button
          className="board-close"
          onClick={onClose}
          title="Hide the terminal (the shells keep running)"
        >
          ✕
        </button>
      </div>
      {error && <div className="term-error">{error}</div>}
      <div
        className="term-stage"
        ref={stage}
        onMouseDown={() => {
          const l = active ? live.current.get(active) : undefined
          l?.term.focus()
        }}
      />
    </div>
  )
}

function exitedLine(code: number): string {
  return `\r\n\x1b[2m[Process ended${code ? ` with code ${code}` : ''}. Press Return to start a new shell.]\x1b[0m\r\n`
}
