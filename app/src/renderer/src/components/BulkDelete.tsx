import { useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { useStore } from '../state'
import { hideAgents, showAgents } from '../lib/bulk-delete'
import {
  checkingLine,
  deletable,
  triageHeadline,
  type TriageItem
} from '../../../shared/conductor-triage'
import {
  bulkTitle,
  foldersThatStay,
  projectEditsLine,
  type BulkAsk,
  type BulkItem,
  type ProjectEdits
} from '../../../shared/conductor-bulk-delete'
import { titleWithoutKey, trackerKey } from '../../../shared/conductor'
import type { OneChoice } from '../../../main/conductor-bulk-flow'
import {
  DELETE_CHOOSE,
  DELETE_CLOSE,
  DELETE_NOTE,
  deleteAgentAs,
  type DeleteChoose
} from '../lib/delete-agent'
import './bulk-delete.css'

/**
 * Deleting several agents at once, in the window: the ONE confirmation (main asks for it when the
 * Conductor calls conductor_delete_sessions or "Delete all closed" is pressed) and the Undo toast
 * that follows. Main decides what may go; this only shows the plan and collects ticks.
 */

const day = (t: number | null): string =>
  t == null ? '' : new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })

const label = (i: BulkItem): string => titleWithoutKey(i.title) || i.title || 'Untitled agent'

/** One agent in the "Details" list: its name and, in plain words, what happened to it. No boxes. */
function DetailRow({ item, said }: { item: BulkItem; said: string }): React.JSX.Element {
  const key = trackerKey(item.title)
  return (
    <li className="bd-row" data-testid="bulk-row" data-outcome={item.outcome}>
      <span className="bd-text">
        <span className="bd-title">
          {key && <b>{key}</b>} {label(item)}
          {item.ticket != null && <i>#{item.ticket}</i>}
        </span>
        <span className="bd-flag refuse">{said}</span>
      </span>
      <span className="bd-when">{day(item.closedAt)}</span>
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

/**
 * The question about one agent the helper could not settle on its own. The work is already saved,
 * so "Delete" is always safe; the only thing asked is whether the person still wants the agent.
 * Raw facts stay behind "Show me".
 */
function Question({
  item,
  row,
  n,
  of,
  onAnswer,
  onAnswerAll
}: {
  item: TriageItem
  row: BulkItem
  n: number
  of: number
  onAnswer: (a: 'delete' | 'keep') => void
  /** The same answer for this one and every question after it. */
  onAnswerAll: (a: 'delete' | 'keep') => void
}): React.JSX.Element {
  const [show, setShow] = useState(false)
  const key = trackerKey(row.title)
  const del = (
    <button
      key="delete"
      className={`bd-btn${item.recommend !== 'keep' ? ' primary' : ''}`}
      onClick={() => onAnswer('delete')}
      data-testid="bulk-answer-delete"
    >
      Delete (work is saved)
    </button>
  )
  const keep = (
    <button
      key="keep"
      className={`bd-btn${item.recommend === 'keep' ? ' primary' : ''}`}
      onClick={() => onAnswer('keep')}
      data-testid="bulk-answer-keep"
    >
      Keep it
    </button>
  )
  return (
    <div
      className="bd-question"
      data-agent-off=""
      data-agent-pending=""
      data-testid="bulk-question"
      role="group"
      aria-label="Quick question"
    >
      {of > 1 && (
        <div className="bd-qcount">
          Question {n} of {of}
        </div>
      )}
      <div className="bd-qtitle">
        {key && <b>{key}</b>} {label(row)}
      </div>
      <p className="bd-qwords">{item.words}</p>
      <div className="bd-qbtns">
        {item.recommend === 'keep' ? [keep, del] : [del, keep]}
        <button
          className="bd-link"
          onClick={() => setShow((v) => !v)}
          aria-expanded={show}
          data-testid="bulk-answer-show"
        >
          {show ? 'Hide' : 'Show me'}
        </button>
      </div>
      {of - n > 0 && (
        <div className="bd-qall">
          <span>The same for the other {of - n}:</span>
          <button
            className="bd-link"
            onClick={() => onAnswerAll('delete')}
            data-testid="bulk-answer-all-delete"
          >
            Delete them (work is saved)
          </button>
          <button
            className="bd-link"
            onClick={() => onAnswerAll('keep')}
            data-testid="bulk-answer-all-keep"
          >
            Keep them
          </button>
        </div>
      )}
      {show && (
        <ul className="bd-files" data-testid="bulk-question-details">
          {item.details.length ? (
            item.details.map((d) => <li key={d}>{d}</li>)
          ) : (
            <li>Nothing more to show.</li>
          )}
        </ul>
      )}
    </div>
  )
}

function Confirm({ ask, onDone }: { ask: BulkAsk; onDone: () => void }): React.JSX.Element {
  const enter = useStore((s) => s.enterOverlay)
  const exit = useStore((s) => s.exitOverlay)
  const [found, setFound] = useState<TriageItem[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [progress, setProgress] = useState({ done: 0, total: 0 })
  const [answers, setAnswers] = useState<Record<string, 'delete' | 'keep'>>({})
  const [listOpen, setListOpen] = useState(false)
  /** Delete was pressed while it was still saving: it deletes the moment the check is done. */
  const [pressed, setPressed] = useState(false)
  useEffect(() => {
    enter()
    return () => exit()
  }, [enter, exit])
  const items = ask.plan.items
  const tickRows = useMemo(() => items.filter((i) => i.outcome === 'tick'), [items])
  const goRows = useMemo(() => items.filter((i) => i.outcome === 'go'), [items])
  const refuseRows = useMemo(() => items.filter((i) => i.outcome === 'refuse'), [items])
  const checking = tickRows.length > 0 && found === null
  // The helper sorts out whatever needed a decision, as soon as the dialog is up.
  useEffect(() => {
    if (!tickRows.length) return
    const off = window.cove.onConductorTriage((e) => {
      if (e.requestId !== ask.requestId) return
      if (e.type === 'progress') setProgress({ done: e.done, total: e.total })
      else {
        setFound(e.items)
        setFailed(!!e.failed)
      }
    })
    void window.cove.conductorTriageStart(ask.requestId)
    return off
  }, [ask.requestId, tickRows.length])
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
  const byId = useMemo(() => new Map(items.map((i) => [i.chatId, i])), [items])
  const cleared = (found ?? []).filter((i) => i.verdict === 'clear')
  const asks = (found ?? []).filter((i) => i.verdict === 'ask')
  const kept = (found ?? []).filter((i) => i.verdict === 'keep')
  const nextAsk = asks.find((i) => answers[i.chatId] === undefined) ?? null
  // The person's Delete deletes (2026-12-15): a question left open counts as yes (its work was
  // saved first), only an explicit "Keep it" or an agent working right now stays.
  const yes = (found ?? []).length
    ? deletable(found ?? [], {
        ...Object.fromEntries(asks.map((i) => [i.chatId, 'delete' as const])),
        ...answers
      })
    : []
  const count = goRows.length + yes.length
  // The check may have found since the plan that a folder stays: the line over the list says so too.
  const shown = items.map((i) => {
    const stays = i.folderStays ?? found?.find((t) => t.chatId === i.chatId)?.folderStays
    return stays ? { ...i, hasFolder: false, folderStays: stays } : i
  })
  const one = shown.length === 1 ? shown[0] : null
  const total = items.length - refuseRows.length
  useEffect(() => {
    if (pressed && !checking) answer(yes)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pressed, checking])
  const said = (i: BulkItem): string => {
    if (i.outcome === 'refuse') return i.flag ?? 'Still working, so it stays.'
    if (i.outcome === 'go') return 'Nothing to lose. Deleted.'
    const t = found?.find((x) => x.chatId === i.chatId)
    if (!t) return failed ? 'Could not be checked: nothing was saved from it.' : 'Checking…'
    const done = answers[i.chatId]
    if (t.verdict === 'ask')
      return done === 'delete'
        ? 'Work saved. Deleted.'
        : done === 'keep'
          ? 'You kept it.'
          : 'Goes with Delete; its work is saved first.'
    return t.words
  }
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
            : bulkTitle(total, ask.filter)}
        </h2>
        <p className="sc-sub">
          {one
            ? one.hasFolder
              ? 'Its chat and its folder go. Anything worth keeping is saved first.'
              : 'Its chat goes. No folder is removed.'
            : `Their chats and leftover folders go${foldersThatStay(shown)}. Anything worth keeping is saved first.`}
          {one && refuseRows.length > 0 && ` ${one.flag ?? 'It cannot be deleted now.'}`}
        </p>
        <div className="bd-scroll bd-sorted">
          {checking ? (
            <div className="bd-checking" data-testid="bulk-checking" role="status">
              <div className="bd-bar" aria-hidden="true">
                <i
                  style={{
                    width: `${progress.total ? Math.round((progress.done / progress.total) * 100) : 4}%`
                  }}
                />
              </div>
              <span>
                {progress.total
                  ? checkingLine(progress.done, progress.total)
                  : `Checking ${tickRows.length === 1 ? 'it' : `${tickRows.length} agents`}…`}
              </span>
            </div>
          ) : (
            <>
              {!one && (
                <p className="bd-headline" data-testid="bulk-headline">
                  {failed
                    ? 'Some could not be checked, so nothing was saved from them. Delete still deletes them.'
                    : triageHeadline({
                        cleared: goRows.length + cleared.length,
                        asks: nextAsk ? asks.length : 0,
                        kept: kept.length + refuseRows.length
                      })}
                </p>
              )}
              {nextAsk && byId.get(nextAsk.chatId) && (
                <Question
                  key={nextAsk.chatId}
                  item={nextAsk}
                  row={byId.get(nextAsk.chatId) as BulkItem}
                  n={asks.findIndex((i) => i.chatId === nextAsk.chatId) + 1}
                  of={asks.length}
                  onAnswer={(a) => setAnswers((m) => ({ ...m, [nextAsk.chatId]: a }))}
                  onAnswerAll={(a) =>
                    setAnswers((m) => {
                      const n = { ...m }
                      for (const i of asks) if (n[i.chatId] === undefined) n[i.chatId] = a
                      // this one too, even when it was answered a moment ago
                      n[nextAsk.chatId] = a
                      return n
                    })
                  }
                />
              )}
              {!nextAsk && asks.length > 0 && (
                <p className="bd-qdone" data-testid="bulk-answered">
                  Thanks, that is everything.
                </p>
              )}
              {one && !nextAsk && found && (kept[0] ?? cleared[0]) && (
                <p className="bd-headline" data-testid="bulk-one-words">
                  {(kept[0] ?? cleared[0]).words}
                </p>
              )}
            </>
          )}
        </div>
        <div className="bd-detailsbar">
          <button
            className="bd-link"
            onClick={() => setListOpen((v) => !v)}
            aria-expanded={listOpen}
            data-testid="bulk-details-toggle"
          >
            {listOpen ? 'Hide details' : 'Details'}
          </button>
        </div>
        {listOpen && (
          <ul className="bd-list bd-detail-list" data-testid="bulk-detail-list">
            {items.map((i) => (
              <DetailRow key={i.chatId} item={i} said={said(i)} />
            ))}
          </ul>
        )}
        {ask.plan.projectEdits && (
          <ProjectEditsNote edits={ask.plan.projectEdits} agents={items.length} />
        )}
        {ask.plan.missing.length > 0 && (
          <p className="bd-note">No agent #{ask.plan.missing.join(', #')}.</p>
        )}
        <div className="bd-foot">
          <span className="bd-count">
            {checking
              ? pressed
                ? 'Saving its work first…'
                : 'Checking…'
              : `${count} to delete${items.length - count > 0 ? ` · ${items.length - count} stay` : ''}`}
          </span>
          <button className="bd-btn" onClick={() => answer(null)} data-testid="bulk-cancel">
            Cancel
          </button>
          <button
            className="bd-btn danger"
            disabled={pressed}
            onClick={() => (checking ? setPressed(true) : answer(yes))}
            data-testid="bulk-delete"
            autoFocus
          >
            {one || checking ? 'Delete' : `Delete ${count} ${count === 1 ? 'agent' : 'agents'}`}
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
      if (e.key === 'Escape' && !busy && !ask.checking) {
        e.preventDefault()
        onDone()
      }
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [busy, onDone, ask.checking])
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
      disabled={!!busy || extra.disabled || ask.checking}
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
      onMouseDown={(e) => e.target === e.currentTarget && !busy && !ask.checking && onDone()}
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
        <p
          className="sc-sub"
          id="da-sub"
          data-testid={ask.checking ? 'delete-choose-checking' : undefined}
        >
          {ask.checking ? (
            'Checking its work…'
          ) : (
            <>
              {commits} on{' '}
              {ask.branch ? <code className="da-branch">{ask.branch}</code> : 'its branch'}{' '}
              {ask.unmerged === 1 ? 'is' : 'are'} not on main yet. What should happen to{' '}
              {ask.unmerged === 1 ? 'it' : 'them'}?
            </>
          )}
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
            disabled={!!busy || ask.checking}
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
  /** On a line of its own: a folder that is still there. */
  note?: string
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
    const onClose = (e: Event): void =>
      setChoose((c) => (c?.checking && c.chatId === (e as CustomEvent<string>).detail ? null : c))
    window.addEventListener(DELETE_CHOOSE, onChoose)
    window.addEventListener(DELETE_CLOSE, onClose)
    window.addEventListener(DELETE_NOTE, onNote)
    return () => {
      window.removeEventListener(DELETE_CLOSE, onClose)
      window.removeEventListener(DELETE_CHOOSE, onChoose)
      window.removeEventListener(DELETE_NOTE, onNote)
    }
  }, [])

  useEffect(() => {
    const offAsk = window.cove.onConductorBulkAsk((a) =>
      setAsks((q) => (q.some((x) => x.requestId === a.requestId) ? q : [...q, a]))
    )
    const batches = new Map<string, string[]>()
    const offEv = window.cove.onConductorBulkEvent((e) => {
      // Answered here, in another window or on the phone, or it ran out: this copy closes too.
      if (e.type === 'settled') setAsks((q) => q.filter((x) => x.requestId !== e.requestId))
      else if (e.type === 'pending') {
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
          note: e.note,
          undo: false,
          ms: e.note ? 9000 : 4000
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
          <span className="bd-text">
            <span className="bd-toast-line">{toast.text}</span>
            {toast.note && <span className="bd-toast-more">{toast.note}</span>}
          </span>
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
