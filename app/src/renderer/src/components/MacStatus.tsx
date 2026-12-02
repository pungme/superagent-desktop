import { freedLine } from '../../../shared/agent-leftovers'
import './mac-status.css'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { MacLoad } from '../../../shared/heavy-jobs'
import {
  jobWord,
  shortStatusLine,
  statusLine,
  type ConductorLoad
} from '../../../shared/conductor-load'
import { visiblePoll } from '../lib/sight'

/**
 * The Conductor header's one status: a small dot next to "Agents 28", and a single neutral line
 * ("Mac busy · 1 agent waiting · 1/1 build slots") only when the Mac is busy or someone waits.
 * Hovering or clicking it shows the numbers: Mac CPU and load, Superagent's own CPU, build slots,
 * who waits and who builds, the Hold back switch, and the agent folders. It sits inside the header
 * row with no width of its own (flex-basis 0), so showing or hiding the words never moves anything.
 *
 * The line comes from the Conductor's state (`load`, pushed); the numbers from the governor, asked
 * every 5 s while the window can be seen (an OS call in main, no process).
 */

type Named = { chatId: string; title: string; ticket: number | null }

function openSettings(section: 'advanced' | 'agents'): void {
  window.dispatchEvent(new CustomEvent('cove:open-settings', { detail: { section } }))
}

export function MacStatus({
  load,
  sessions
}: {
  load?: ConductorLoad
  sessions: (Named & { queued?: boolean; queuedWhy?: string; status: string })[]
}): React.JSX.Element | null {
  const [m, setM] = useState<MacLoad | null>(null)
  const [open, setOpen] = useState<'hover' | 'pinned' | null>(null)
  const [folders, setFolders] = useState<number | null>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  const timer = useRef<number | undefined>(undefined)
  const [at, setAt] = useState<{ top: number; left: number } | null>(null)
  const slot = useRef<HTMLSpanElement>(null)
  const measure = useRef<HTMLSpanElement>(null)
  const [pick, setPick] = useState(0)

  const ask = useCallback((): void => {
    void window.cove
      .governorLoad?.()
      .then(setM)
      .catch(() => undefined)
  }, [])
  useEffect(() => {
    ask()
    return visiblePoll(ask, 5000)
  }, [ask])

  // The folder count is only asked for when the popover opens (nothing is measured for it).
  useEffect(() => {
    if (!open) return
    ask()
    void window.cove
      .conductorFolders?.()
      .then((v) => setFolders(v.count))
      .catch(() => undefined)
  }, [open, ask])

  useLayoutEffect(() => {
    if (!open || !btn.current) return
    const place = (): void => {
      const r = btn.current!.getBoundingClientRect()
      const w = pop.current?.offsetWidth ?? 300
      setAt({
        top: Math.round(r.bottom + 6),
        left: Math.round(Math.max(8, Math.min(r.left - 10, window.innerWidth - w - 8)))
      })
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [open])

  // A pinned popover closes on Escape or a click outside it.
  useEffect(() => {
    if (open !== 'pinned') return
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(null)
    }
    const down = (e: MouseEvent): void => {
      const t = e.target as Node
      if (!pop.current?.contains(t) && !btn.current?.contains(t)) setOpen(null)
    }
    window.addEventListener('keydown', key)
    window.addEventListener('mousedown', down)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('mousedown', down)
    }
  }, [open])
  useEffect(() => () => window.clearTimeout(timer.current), [])

  const busy = load?.busy ?? false
  const queuedAgents = sessions.filter((s) => s.queued && s.status !== 'closed')
  const running = m?.heavy.length ?? 0
  const line = statusLine({
    busy,
    waiting: load?.waiting ?? 0,
    queued: load?.queued ?? 0,
    running,
    slots: m?.slots
  })
  const short = shortStatusLine({ busy, waiting: load?.waiting ?? 0, queued: load?.queued ?? 0 })
  // Longest first: the whole line, "Busy · 1 waiting", then the first word alone.
  const forms = line ? [...new Set([line, short ?? line, (short ?? line).split(' · ')[0]])] : []
  const key = forms.join('|')

  // The longest form that fits the room beside the count (each one is measured unseen).
  useLayoutEffect(() => {
    const el = slot.current
    if (!el || !key) return
    const check = (): void => {
      const widths = [...(measure.current?.children ?? [])].map(
        (c) => (c as HTMLElement).offsetWidth + 26 // dot, gap and padding
      )
      const i = widths.findIndex((w) => w <= el.clientWidth)
      setPick(i < 0 ? widths.length - 1 : i)
    }
    check()
    const ro = new ResizeObserver(check)
    ro.observe(el)
    return () => ro.disconnect()
  }, [key])

  const enter = (): void => {
    window.clearTimeout(timer.current)
    if (open) return
    timer.current = window.setTimeout(() => setOpen((o) => o ?? 'hover'), 300)
  }
  const leave = (): void => {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setOpen((o) => (o === 'hover' ? null : o)), 200)
  }

  const name = (id: string): string => {
    const s = sessions.find((x) => x.chatId === id)
    if (!s) return 'Another chat'
    return `${s.ticket != null ? `#${s.ticket} ` : ''}${s.title || 'Untitled'}`
  }
  const tone = busy ? 'busy' : line ? 'waiting' : 'calm'

  if (!m && !load) return null
  return (
    <span className="mac-status-slot" ref={slot}>
      <button
        ref={btn}
        type="button"
        className={`mac-status ${tone}${open ? ' open' : ''}`}
        data-testid="conductor-mac-busy"
        aria-label={line ?? 'Mac is fine'}
        aria-expanded={!!open}
        onMouseEnter={enter}
        onMouseLeave={leave}
        onFocus={enter}
        onBlur={leave}
        onClick={() => setOpen((o) => (o === 'pinned' ? null : 'pinned'))}
      >
        <i aria-hidden="true" />
        {line && <span>{forms[Math.min(pick, forms.length - 1)]}</span>}
        {line && (
          <span className="ms-measure" ref={measure} aria-hidden="true">
            {forms.map((f) => (
              <span key={f}>{f}</span>
            ))}
          </span>
        )}
      </button>
      {open &&
        m &&
        createPortal(
          <div
            ref={pop}
            className="mac-status-pop"
            data-testid="mac-status-pop"
            role="dialog"
            aria-label="This Mac"
            style={at ? { top: at.top, left: at.left } : { visibility: 'hidden' }}
            onMouseEnter={enter}
            onMouseLeave={leave}
          >
            <div className="msp-head">
              <i className={tone} aria-hidden="true" />
              {busy ? 'This Mac is busy' : 'This Mac'}
            </div>
            <dl className="msp-grid">
              <dt>CPU</dt>
              <dd>{m.cpu}%</dd>
              <dt>Load</dt>
              <dd>
                {m.load1} on {m.cores} cores
              </dd>
              <dt>Superagent</dt>
              <dd>{m.superagentCpu}% CPU</dd>
              <dt>Build slots</dt>
              <dd>
                {m.slots == null
                  ? `${running} running, no limit`
                  : `${running} of ${m.slots} in use`}
              </dd>
              {m.sims && (
                <>
                  <dt>Simulators</dt>
                  <dd>
                    {m.sims.booted} booted, at most {m.sims.max}
                  </dd>
                </>
              )}
              {freedLine(m.freed) && (
                <>
                  <dt>Freed</dt>
                  <dd data-testid="mac-freed">{freedLine(m.freed)?.replace('Freed: ', '')}</dd>
                </>
              )}
            </dl>
            <Group title="Waiting to start" items={queuedAgents.map((s) => name(s.chatId))} />
            {queuedAgents.length > 0 && (load?.why ?? queuedAgents[0].queuedWhy) && (
              <div className="msp-why" data-testid="mac-status-why">
                {load?.why ?? queuedAgents[0].queuedWhy}. {queuedAgents.length === 1 ? 'It starts' : 'They start'} by {queuedAgents.length === 1 ? 'itself' : 'themselves'}.
              </div>
            )}
            <Group
              title="Waiting for a build slot"
              items={m.waiting.map((j) => `${name(j.chatId)} · ${jobWord(j.kind)}`)}
            />
            <Group
              title="Building"
              items={m.heavy.map((j) => `${name(j.chatId)} · ${jobWord(j.kind)}`)}
            />
            <div className="msp-sep" />
            <label className="msp-switch">
              <span>
                Hold back agents when busy
                <small>Builds take turns and new agents wait while the Mac is busy or low on memory.</small>
              </span>
              <span className="switch">
                <input
                  type="checkbox"
                  data-testid="mac-status-holdback"
                  checked={m.settings.holdBack}
                  onChange={(e) => {
                    void window.cove
                      .governorSet({ ...m.settings, holdBack: e.target.checked })
                      .then(ask)
                  }}
                />
                <span className="switch-slider" />
              </span>
            </label>
            <div className="msp-foot">
              <button type="button" className="msp-link" onClick={() => openSettings('agents')}>
                {folders == null
                  ? 'Agent folders…'
                  : `${folders} agent folder${folders === 1 ? '' : 's'} · Clean up…`}
              </button>
              <button type="button" className="msp-link" onClick={() => openSettings('advanced')}>
                Settings
              </button>
            </div>
          </div>,
          document.body
        )}
    </span>
  )
}

function Group({ title, items }: { title: string; items: string[] }): React.JSX.Element | null {
  if (!items.length) return null
  const shown = items.slice(0, 5)
  return (
    <div className="msp-group">
      <div className="msp-sub">
        {title} <span>{items.length}</span>
      </div>
      {shown.map((t, i) => (
        <div key={i} className="msp-item">
          {t}
        </div>
      ))}
      {items.length > shown.length && (
        <div className="msp-item more">and {items.length - shown.length} more</div>
      )}
    </div>
  )
}
