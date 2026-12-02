import { useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { useStore } from '../state'
import { hideAgents, showAgents } from '../lib/bulk-delete'
import {
  bulkTitle,
  projectEditsLine,
  willGo,
  type BulkAsk,
  type BulkItem,
  type ProjectEdits
} from '../../../shared/conductor-bulk-delete'
import { titleWithoutKey, trackerKey } from '../../../shared/conductor'
import type { BulkEvent, OneChoice } from '../../../main/conductor-bulk-flow'
import { DELETE_CHOOSE, DELETE_NOTE, deleteAgentAs, type DeleteChoose } from '../lib/delete-agent'
import './bulk-delete.css'

/**
 * Deleting several agents at once, in the window: the ONE confirmation (main asks for it when the
 * Conductor calls conductor_delete_sessions or "Delete all closed" is pressed) and the Undo toast
 * that follows. Main decides what may go; this only shows the plan and collects ticks.
 */

const day = (t: number | null): string =>
  t == null ? '' : new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })

const label = (i: BulkItem): string => titleWithoutKey(i.title) || i.title || 'Untitled agent'

function Row({
  item,
  on,
  toggle
}: {
  item: BulkItem
  on: boolean
  toggle: () => void
}): React.JSX.Element {
  const key = trackerKey(item.title)
  const tick = item.outcome === 'tick'
  return (
    <li className={`bd-row ${item.outcome}`} data-testid="bulk-row" data-outcome={item.outcome}>
      {tick ? (
        <label className="bd-check">
          <input
            type="checkbox"
            checked={on}
            onChange={toggle}
            aria-label={`Delete ${label(item)} anyway`}
          />
          <span className="bd-box" aria-hidden="true" />
        </label>
      ) : (
        <span className={`bd-mark ${item.outcome}`} aria-hidden="true" />
      )}
      <span className="bd-text">
        <span className="bd-title">
          {key && <b>{key}</b>} {label(item)}
          {item.ticket != null && <i>#{item.ticket}</i>}
        </span>
        {item.flag && (
          <span className={`bd-flag ${item.outcome}`} title={item.files?.join('\n')}>
            {item.flag}
          </span>
        )}
      </span>
      <span className="bd-when">{item.outcome === 'refuse' ? 'skipped' : day(item.closedAt)}</span>
    </li>
  )
}

/**
 * The project folder's own uncommitted edits, said once and calmly: deleting agents never touches
 * that folder, so they are not a reason to hold anything back. "View" lists them in place.
 */
function ProjectEditsNote({
  edits,
  agents
}: {
  edits: ProjectEdits
  agents: number
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <div className="bd-project" data-testid="bulk-project-edits">
      <p>
        {projectEditsLine(edits, agents)}{' '}
        <button
          className="bd-link"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          data-testid="bulk-project-edits-view"
        >
          {open ? 'Hide' : 'View'}
        </button>
      </p>
      {open && (
        <ul className="bd-files">
          {edits.files.map((f) => (
            <li key={f} title={f}>
              {f}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function Confirm({ ask, onDone }: { ask: BulkAsk; onDone: () => void }): React.JSX.Element {
  const [ticked, setTicked] = useState<Set<string>>(new Set())
  const enter = useStore((s) => s.enterOverlay)
  const exit = useStore((s) => s.exitOverlay)
  useEffect(() => {
    enter()
    return () => exit()
  }, [enter, exit])
  const answer = (ids: string[] | null): void => {
    void window.cove.conductorBulkAnswer(ask.requestId, ids)
    onDone()
  }
  useEffect(() => {
    const k = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        void window.cove.conductorBulkAnswer(ask.requestId, null)
        onDone()
      }
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [ask.requestId, onDone])
  const go = useMemo(() => willGo(ask.plan, ticked), [ask.plan, ticked])
  const groups = useMemo(
    () => ({
      go: ask.plan.items.filter((i) => i.outcome === 'go'),
      tick: ask.plan.items.filter((i) => i.outcome === 'tick'),
      refuse: ask.plan.items.filter((i) => i.outcome === 'refuse')
    }),
    [ask.plan]
  )
  const toggle = (id: string): void =>
    setTicked((t) => {
      const n = new Set(t)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
  const kept = ask.plan.items.length - go.length
  const one = ask.plan.items.length === 1 ? ask.plan.items[0] : null
  return (
    <div
      className="sc-scrim"
      onMouseDown={(e) => e.target === e.currentTarget && answer(null)}
      data-testid="bulk-scrim"
    >
      <div
        className="sc-modal bd-modal"
        role="dialog"
        aria-labelledby="bd-title"
        data-testid="bulk-confirm"
      >
        <h2 id="bd-title">
          {one
            ? `Delete ${label(one)}${one.ticket != null ? ` (#${one.ticket})` : ''}?`
            : bulkTitle(go.length, ask.filter)}
        </h2>
        <p className="sc-sub">
          {one
            ? 'Its chat, transcript, folder and branch go.'
            : 'Their chats, transcripts and leftover folders and branches go.'}
          {groups.tick.length > 0 &&
            (one
              ? ` ${one.flag ? `${one.flag[0].toUpperCase()}${one.flag.slice(1)}` : 'It has work that is not on main'}: tick the box to delete it anyway.`
              : ' Tick the ones with work that is not on main to delete those too.')}
          {one && groups.refuse.length > 0 && ` ${one.flag ?? 'It cannot be deleted now.'}`}
        </p>
        <div className="bd-scroll">
          {groups.go.length > 0 && (
            <>
              <div className="bd-group">Safe to delete · {groups.go.length}</div>
              <ul className="bd-list">
                {groups.go.map((i) => (
                  <Row key={i.chatId} item={i} on={false} toggle={() => undefined} />
                ))}
              </ul>
            </>
          )}
          {groups.tick.length > 0 && (
            <>
              <div className="bd-group warn">
                {groups.tick.every((i) => i.reason === 'edited-shared')
                  ? 'Changed your project folder'
                  : 'Work that may be lost'}{' '}
                · {groups.tick.length}
              </div>
              <ul className="bd-list">
                {groups.tick.map((i) => (
                  <Row
                    key={i.chatId}
                    item={i}
                    on={ticked.has(i.chatId)}
                    toggle={() => toggle(i.chatId)}
                  />
                ))}
              </ul>
            </>
          )}
          {groups.refuse.length > 0 && (
            <>
              <div className="bd-group">Not deleted · {groups.refuse.length}</div>
              <ul className="bd-list">
                {groups.refuse.map((i) => (
                  <Row key={i.chatId} item={i} on={false} toggle={() => undefined} />
                ))}
              </ul>
            </>
          )}
        </div>
        {ask.plan.projectEdits && (
          <ProjectEditsNote edits={ask.plan.projectEdits} agents={ask.plan.items.length} />
        )}
        {ask.plan.missing.length > 0 && (
          <p className="bd-note">No agent #{ask.plan.missing.join(', #')}.</p>
        )}
        <div className="bd-foot">
          <span className="bd-count">
            {go.length} to delete{kept > 0 ? ` · ${kept} kept` : ''}
          </span>
          <button className="bd-btn" onClick={() => answer(null)} data-testid="bulk-cancel">
            Cancel
          </button>
          <button
            className="bd-btn danger"
            disabled={go.length === 0}
            onClick={() => answer([...ticked])}
            data-testid="bulk-delete"
            autoFocus
          >
            {one ? 'Delete' : `Delete ${go.length}`}
          </button>
        </div>
      </div>
    </div>
  )
}

/**
 * One agent's Delete when its branch has commits not on main: the close flow's choice, in a sheet.
 * Merge first (the safe default), keep the branch, or throw the work away. Esc / Cancel: nothing.
 */
function ChooseSheet({
  ask,
  onDone
}: {
  ask: DeleteChoose
  onDone: () => void
}): React.JSX.Element {
  const enter = useStore((s) => s.enterOverlay)
  const exit = useStore((s) => s.exitOverlay)
  const [busy, setBusy] = useState<OneChoice | null>(null)
  const [why, setWhy] = useState('')
  const [mergeFailed, setMergeFailed] = useState(false)
  useEffect(() => {
    enter()
    return () => exit()
  }, [enter, exit])
  useEffect(() => {
    const k = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault()
        onDone()
      }
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [busy, onDone])
  const key = trackerKey(ask.title)
  const name = titleWithoutKey(ask.title) || ask.title || 'this agent'
  const commits =
    ask.unmerged && ask.unmerged > 0
      ? `${ask.unmerged} commit${ask.unmerged === 1 ? '' : 's'}`
      : 'Commits'
  const pick = async (c: OneChoice): Promise<void> => {
    setBusy(c)
    setWhy('')
    const r = await deleteAgentAs(ask.workspaceId, ask.chatId, c).catch(() => null)
    if (r && (r.kind === 'started' || r.kind === 'asked' || r.kind === 'gone')) return onDone()
    setBusy(null)
    if (c === 'merge') setMergeFailed(true)
    setWhy(
      !r
        ? 'Something went wrong. Nothing was deleted.'
        : r.kind === 'running'
          ? 'It started running again: stop it first, then delete it.'
          : r.kind === 'failed'
            ? r.why
            : 'Nothing was deleted.'
    )
  }
  const opt = (
    c: OneChoice,
    title: string,
    hint: string,
    extra: { tone?: 'primary' | 'danger'; disabled?: boolean; auto?: boolean } = {}
  ): React.JSX.Element => (
    <button
      type="button"
      className={`da-opt${extra.tone ? ` ${extra.tone}` : ''}`}
      disabled={!!busy || extra.disabled}
      onClick={() => void pick(c)}
      data-testid={`delete-choose-${c}`}
      autoFocus={extra.auto}
    >
      <span className="da-opt-title">
        {busy === c ? (c === 'merge' ? 'Merging…' : 'Deleting…') : title}
      </span>
      <span className="da-opt-hint">{hint}</span>
    </button>
  )
  return (
    <div
      className="sc-scrim"
      onMouseDown={(e) => e.target === e.currentTarget && !busy && onDone()}
      data-testid="delete-choose-scrim"
    >
      <div
        className="sc-modal bd-modal da-modal"
        role="alertdialog"
        aria-labelledby="da-title"
        aria-describedby="da-sub"
        data-testid="delete-choose"
      >
        <h2 id="da-title">
          Delete {key ? <b className="da-key">{key}</b> : null} {name}?
        </h2>
        <p className="sc-sub" id="da-sub">
          {commits} on {ask.branch ? <code className="da-branch">{ask.branch}</code> : 'its branch'}{' '}
          {ask.unmerged === 1 ? 'is' : 'are'} not on main yet. What should happen to{' '}
          {ask.unmerged === 1 ? 'it' : 'them'}?
        </p>
        <div className="da-opts">
          {opt(
            'merge',
            'Merge to Main & Delete',
            'Lands the work on main, then deletes the agent',
            {
              tone: 'primary',
              disabled: mergeFailed,
              auto: true
            }
          )}
          {opt(
            'keep',
            'Delete, Keep Branch',
            'The chat goes; its folder and branch stay for later'
          )}
          {opt(
            'discard',
            'Delete & Discard Work',
            'The chat, folder and branch go. The work is lost',
            {
              tone: 'danger'
            }
          )}
        </div>
        {why && (
          <p className="da-why" role="alert" data-testid="delete-choose-why">
            {why}
          </p>
        )}
        <div className="bd-foot">
          <span className="bd-count">You can undo for a few seconds after.</span>
          <button
            className="bd-btn"
            onClick={onDone}
            disabled={!!busy}
            data-testid="delete-choose-cancel"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}

interface Toast {
  batchId: string
  text: string
  undo: boolean
  ms: number
}

/** Mounted once in the app. */
export function BulkDeleteLayer(): React.JSX.Element | null {
  const [asks, setAsks] = useState<BulkAsk[]>([])
  const [toast, setToast] = useState<Toast | null>(null)
  const [choose, setChoose] = useState<DeleteChoose | null>(null)

  useEffect(() => {
    const onChoose = (e: Event): void => setChoose((e as CustomEvent<DeleteChoose>).detail)
    const onNote = (e: Event): void =>
      setToast({
        batchId: `note-${Date.now()}`,
        text: (e as CustomEvent<string>).detail,
        undo: false,
        ms: 4500
      })
    window.addEventListener(DELETE_CHOOSE, onChoose)
    window.addEventListener(DELETE_NOTE, onNote)
    return () => {
      window.removeEventListener(DELETE_CHOOSE, onChoose)
      window.removeEventListener(DELETE_NOTE, onNote)
    }
  }, [])

  useEffect(() => {
    const offAsk = window.cove.onConductorBulkAsk((a) =>
      setAsks((q) => (q.some((x) => x.requestId === a.requestId) ? q : [...q, a]))
    )
    const batches = new Map<string, string[]>()
    const offEv = window.cove.onConductorBulkEvent((e: BulkEvent) => {
      if (e.type === 'pending') {
        batches.set(e.batchId, e.ids)
        hideAgents(e.ids)
        setToast({
          batchId: e.batchId,
          text: e.label
            ? `Deleting ${e.label}…`
            : `Deleting ${e.ids.length} agent${e.ids.length === 1 ? '' : 's'}…`,
          undo: true,
          ms: e.ms
        })
      } else {
        showAgents(batches.get(e.batchId) ?? [])
        batches.delete(e.batchId)
        setToast({
          batchId: e.batchId,
          text: e.undone
            ? 'Nothing was deleted'
            : e.label && e.removed + e.kept === 1
              ? e.removed
                ? `Deleted ${e.label}`
                : `Kept ${e.label}: it could not be deleted safely`
              : `Deleted ${e.removed} agent${e.removed === 1 ? '' : 's'}${e.kept ? ` · kept ${e.kept}` : ''}`,
          undo: false,
          ms: 4000
        })
      }
    })
    return () => {
      offAsk()
      offEv()
    }
  }, [])

  useEffect(() => {
    if (!toast || toast.undo) return
    const t = setTimeout(() => setToast((x) => (x?.batchId === toast.batchId ? null : x)), toast.ms)
    return () => clearTimeout(t)
  }, [toast])

  // Where the toast goes: over the Conductor chat, just above its message box. That column is
  // always the app's own HTML; centred on the window it fell over the browser page, a native view
  // drawn above every element, which hid half of it ("…do", 2026-11-30).
  const place = useToastPlace(!!toast)

  const ask = asks[0]
  return (
    <>
      {ask && (
        <Confirm
          key={ask.requestId}
          ask={ask}
          onDone={() => setAsks((q) => q.filter((x) => x.requestId !== ask.requestId))}
        />
      )}
      {choose && !ask && (
        <ChooseSheet key={choose.chatId} ask={choose} onDone={() => setChoose(null)} />
      )}
      {toast && (
        <div
          className={`bd-toast${place ? ' placed' : ''}`}
          role="status"
          data-testid="bulk-toast"
          style={place ?? undefined}
        >
          <span className="bd-text">{toast.text}</span>
          {toast.undo && (
            <>
              <span
                className="bd-bar"
                style={{ animationDuration: `${toast.ms}ms` }}
                aria-hidden="true"
              />
              <button
                className="bd-undo"
                data-testid="bulk-undo"
                onClick={() => void window.cove.conductorBulkUndo(toast.batchId)}
              >
                Undo
              </button>
            </>
          )}
        </div>
      )}
    </>
  )
}

/** The visible Conductor chat column (full view or beside a page), or the active chat's. */
function chatColumn(): HTMLElement | null {
  const cols = [
    ...document.querySelectorAll<HTMLElement>(
      '.split-side-chat.cd-wide, .split-side-chat.cd-beside, .split-side-chat'
    )
  ]
  return (
    cols.find((c) => {
      const r = c.getBoundingClientRect()
      return r.width > 200 && r.height > 120 && c.offsetParent !== null
    }) ?? null
  )
}

/** The toast's spot over the chat column, above its message box; null = the window's centre. */
function useToastPlace(on: boolean): React.CSSProperties | null {
  const [place, setPlace] = useState<React.CSSProperties | null>(null)
  useLayoutEffect(() => {
    if (!on) return
    const measure = (): void => {
      const col = chatColumn()
      if (!col) return setPlace(null)
      const r = col.getBoundingClientRect()
      const box = col.querySelector('.easy-input-row')?.getBoundingClientRect()
      const above = box && box.top > r.top && box.top < r.bottom ? box.top : r.bottom
      setPlace({
        left: `${Math.round(r.left + r.width / 2)}px`,
        bottom: `${Math.round(window.innerHeight - above + 10)}px`,
        maxWidth: `${Math.round(r.width - 24)}px`
      })
    }
    measure()
    window.addEventListener('resize', measure)
    window.addEventListener('cove:layout-moved', measure)
    return () => {
      window.removeEventListener('resize', measure)
      window.removeEventListener('cove:layout-moved', measure)
    }
  }, [on])
  return place
}
