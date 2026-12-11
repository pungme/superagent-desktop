import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { groupOf, type ConductorSession } from '../../../shared/conductor'
import './agent-state-menu.css'

type MarkPick = 'idle' | 'later' | 'done'

/** The items, in order. Reopen is for a closed agent only; the others for an open one. */
function menuItems(s: globalThis.Pick<ConductorSession, 'status' | 'state'>): {
  id: MarkPick | 'reopen'
  label: string
  hint: string
  note?: boolean
}[] {
  if (groupOf(s) === 'closed')
    return [{ id: 'reopen', label: 'Reopen', hint: 'Bring it back into the list' }]
  return [
    { id: 'idle', label: 'Not finished', hint: 'Work is left on it', note: true },
    { id: 'later', label: 'Later', hint: 'Work left, nothing running', note: true },
    { id: 'done', label: 'Finished', hint: 'It is done' }
  ]
}

/**
 * The ⋯ menu on an agent's card and in its details: set where it stands by hand (Not finished,
 * Later, Finished), or Reopen a closed one. A hand-set state holds until the agent starts a new
 * turn. Not finished and Later take a one-line note. Keyboard: Enter / Space / ↓ opens, ↑ ↓ move,
 * Enter picks, Esc closes and gives the focus back. The list is drawn in a portal so a scrolling
 * list never clips it.
 */
export function AgentStateMenu({
  workspaceId,
  s,
  variant = 'card'
}: {
  workspaceId: string
  s: ConductorSession
  variant?: 'card' | 'details' | 'bar'
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [asking, setAsking] = useState<MarkPick | null>(null)
  const [note, setNote] = useState('')
  const [at, setAt] = useState<{ x: number; y: number; up: boolean } | null>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  const items = menuItems(s)
  const current: MarkPick | null =
    s.hand && s.hand.state !== 'needs-you' && s.hand.state !== 'waiting'
      ? (s.hand.state as MarkPick)
      : null

  const close = useCallback((refocus: boolean) => {
    setOpen(false)
    setAsking(null)
    if (refocus) btn.current?.focus()
  }, [])

  useLayoutEffect(() => {
    if (!open || !btn.current) return
    const r = btn.current.getBoundingClientRect()
    const h = pop.current?.offsetHeight ?? 130
    const up = r.bottom + h + 8 > window.innerHeight && r.top > h + 8
    setAt({
      x: Math.max(8, Math.min(r.right, window.innerWidth - 8)),
      y: up ? r.top : r.bottom,
      up
    })
  }, [open, asking])

  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent): void => {
      const t = e.target as Node
      if (pop.current?.contains(t) || btn.current?.contains(t)) return
      close(false)
    }
    const scroll = (): void => close(false)
    document.addEventListener('mousedown', away, true)
    window.addEventListener('resize', scroll)
    return () => {
      document.removeEventListener('mousedown', away, true)
      window.removeEventListener('resize', scroll)
    }
  }, [open, close])

  // Focus the first item once the list is placed (a hidden element cannot take focus).
  const placed = at !== null
  useEffect(() => {
    if (!open || !placed || asking) return
    if (pop.current?.contains(document.activeElement)) return
    pop.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus()
  }, [open, placed, asking])

  const apply = (id: MarkPick | 'reopen', text?: string): void => {
    if (id === 'reopen') void window.cove.conductorReopen(workspaceId, s.chatId)
    else void window.cove.conductorMark(workspaceId, s.chatId, id, text?.trim() || undefined)
    close(true)
  }

  const pick = (it: (typeof items)[number]): void => {
    if (it.note && it.id !== 'reopen') {
      setAsking(it.id)
      setNote(current === it.id ? (s.hand?.note ?? '') : '')
    } else apply(it.id)
  }

  const onMenuKey = (e: React.KeyboardEvent): void => {
    e.stopPropagation()
    if (e.key === 'Escape') {
      e.preventDefault()
      if (asking) setAsking(null)
      else close(true)
      return
    }
    if (e.key === 'Tab') return close(false)
    if (asking) return
    const els = [...(pop.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])]
    const i = els.indexOf(document.activeElement as HTMLElement)
    const to =
      e.key === 'ArrowDown'
        ? (i + 1) % els.length
        : e.key === 'ArrowUp'
          ? (i - 1 + els.length) % els.length
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? els.length - 1
              : -1
    if (to < 0) return
    e.preventDefault()
    els[to]?.focus()
  }

  return (
    <>
      <button
        ref={btn}
        type="button"
        className={`${variant === 'bar' ? 'cr-act ' : ''}asm-btn ${variant}${open ? ' open' : ''}${s.hand ? ' set' : ''}`}
        aria-label="Set this agent's state"
        aria-haspopup="menu"
        aria-expanded={open}
        {...(variant === 'bar'
          ? { 'data-tip': 'Set state: Finished, Later or Not finished' }
          : { title: 'Mark this agent Finished, Later or Not finished' })}
        data-testid={variant === 'details' ? 'agent-state-menu-details' : 'agent-state-menu'}
        onClick={(e) => {
          e.stopPropagation()
          setOpen((o) => !o)
          setAsking(null)
        }}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            setOpen(true)
          }
        }}
      >
        {variant === 'bar' ? (
          <>
            <svg
              viewBox="0 0 16 16"
              width="13"
              height="13"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="8" cy="8" r="5.8" />
              <path d="M5.4 8.2l1.8 1.8 3.4-3.6" />
            </svg>
          </>
        ) : variant === 'details' ? (
          <>
            <svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor" aria-hidden="true">
              <circle cx="3.5" cy="8" r="1.2" />
              <circle cx="8" cy="8" r="1.2" />
              <circle cx="12.5" cy="8" r="1.2" />
            </svg>
            State
          </>
        ) : (
          <svg
            viewBox="0 0 16 16"
            width="14"
            height="14"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="8" cy="8" r="5.8" />
            <path d="M5.4 8.2l1.8 1.8 3.4-3.6" />
          </svg>
        )}
      </button>
      {open &&
        createPortal(
          <div
            ref={pop}
            className={`asm-pop${at?.up ? ' up' : ''}`}
            role="menu"
            aria-label="Set state"
            data-testid="agent-state-pop"
            style={{
              left: at ? at.x : -999,
              top: at ? at.y : -999,
              visibility: at ? 'visible' : 'hidden'
            }}
            onKeyDown={onMenuKey}
            onClick={(e) => e.stopPropagation()}
          >
            {!asking &&
              items.map((it) => (
                <button
                  key={it.id}
                  type="button"
                  role="menuitem"
                  className={`asm-item${current === it.id ? ' on' : ''}`}
                  data-testid={`agent-state-${it.id}`}
                  onClick={() => pick(it)}
                >
                  <span className="asm-check" aria-hidden="true">
                    {current === it.id ? '✓' : ''}
                  </span>
                  <span className="asm-word">{it.label}</span>
                  <span className="asm-hint">{it.hint}</span>
                </button>
              ))}
            {!asking && groupOf(s) !== 'closed' && (
              <>
                <div className="asm-sep" role="separator" />
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={!!s.keepUntilDone}
                  className={`asm-item${s.keepUntilDone ? ' on' : ''}`}
                  data-testid="agent-keep-until-done"
                  onClick={() => {
                    void window.cove.conductorSetKeepUntilDone(workspaceId, s.chatId, !s.keepUntilDone)
                    close(true)
                  }}
                >
                  <span className="asm-check" aria-hidden="true">
                    {s.keepUntilDone ? '✓' : ''}
                  </span>
                  <span className="asm-word">Keep going until done</span>
                  <span className="asm-hint">Until DONE</span>
                </button>
              </>
            )}
            {asking && (
              <form
                className="asm-note"
                onSubmit={(e) => {
                  e.preventDefault()
                  apply(asking, note)
                }}
              >
                <label>
                  {asking === 'later' ? 'Later' : 'Not finished'} · a note (optional)
                  <input
                    autoFocus
                    value={note}
                    maxLength={140}
                    placeholder="still need the iPad check"
                    data-testid="agent-state-note"
                    onChange={(e) => setNote(e.target.value)}
                  />
                </label>
                <span className="asm-note-row">
                  <button type="button" className="asm-ghost" onClick={() => setAsking(null)}>
                    Back
                  </button>
                  <button type="submit" className="asm-go" data-testid="agent-state-save">
                    Save
                  </button>
                </span>
              </form>
            )}
          </div>,
          document.body
        )}
    </>
  )
}
