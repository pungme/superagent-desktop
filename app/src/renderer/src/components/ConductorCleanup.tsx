import { useEffect, useState } from 'react'
import {
  CLEANUP_CHOICES,
  FOLDER_CHOICES,
  FOLDER_LABEL,
  daysLabel,
  formatBytes,
  type ConductorFolderItem,
  type ConductorFoldersView,
  type FolderChoice,
  type ConductorCleanupPreviewItem,
  type ConductorCleanupView
} from '../../../shared/conductor-cleanup'
import { titleWithoutKey, trackerKey } from '../../../shared/conductor'

/**
 * Cleaning up old finished agents (main/conductor-cleanup.ts), in the Conductor view: the one-time
 * question before the first deletion, the quiet notice for agents that were kept because they hold
 * unmerged work, and the preview behind "Clean up now". The setting itself is in Settings.
 */

/** The cleanup's state for a project; refreshed when the Conductor changes or a run starts or ends. */
/** A size, or nothing when it is not known (sizes are measured only in a dry run). */
const sizeText = (b: number): string => (b > 0 ? formatBytes(b) : '')
const sizeParen = (b: number): string => (b > 0 ? ` (${formatBytes(b)})` : '')
const freedText = (b: number): string => (b > 0 ? `, freed ${formatBytes(b)}` : '')

function useCleanupView(workspaceId: string): ConductorCleanupView | null {
  const [view, setView] = useState<ConductorCleanupView | null>(null)
  useEffect(() => {
    let live = true
    const look = (): void =>
      void window.cove.conductorCleanupView?.(workspaceId).then((v) => live && setView(v))
    look()
    const off = window.cove.onConductorChanged(() => look())
    return () => {
      live = false
      off()
    }
  }, [workspaceId])
  return view
}

const shortTitle = (t: string): string => titleWithoutKey(t) || t || 'Untitled agent'

/** The days choice: Off, 7, 14, 30, 60, 90. */
export function DaysSelect({
  value,
  onChange,
  label = 'Clean up closed agents after'
}: {
  value: number
  onChange: (days: number) => void
  label?: string
}): React.JSX.Element {
  return (
    <select
      className="settings-select"
      aria-label={label}
      data-testid="cleanup-days"
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
    >
      {CLEANUP_CHOICES.map((d) => (
        <option key={d} value={d}>
          {daysLabel(d)}
        </option>
      ))}
    </select>
  )
}

/** The list a run would act on: size and safe / kept for each agent. Nothing is changed by it. */
export function CleanupPreview({
  days,
  onClose,
  onDone
}: {
  days: number
  onClose: () => void
  onDone?: (r: { removed: number; freed: number; kept: number }) => void
}): React.JSX.Element {
  const [items, setItems] = useState<ConductorCleanupPreviewItem[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void window.cove.conductorCleanupPreview(days).then((l) => live && setItems(l))
    return () => {
      live = false
    }
  }, [days])
  const safe = (items ?? []).filter((i) => i.safe)
  const bytes = safe.reduce((n, i) => n + i.bytes, 0)
  const go = async (): Promise<void> => {
    setBusy(true)
    try {
      const r = await window.cove.conductorCleanupRun(
        days,
        safe.map((i) => i.chatId)
      )
      setResult(
        `Cleaned up ${r.removed} agent${r.removed === 1 ? '' : 's'}${freedText(r.freed)}${
          r.kept ? `; kept ${r.kept}` : ''
        }.`
      )
      setItems(await window.cove.conductorCleanupPreview(days))
      onDone?.(r)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="cc-preview" data-testid="cleanup-preview">
      <div className="cc-preview-head">
        <b>Closed or done for more than {days} days</b>
        <button className="cc-link" onClick={onClose}>
          Close
        </button>
      </div>
      {items === null && <p className="cc-note">Looking…</p>}
      {items !== null && items.some((i) => i.bytes > 0) && (
        <p className="cc-note">Sizes leave out node_modules, build output and git&apos;s data.</p>
      )}
      {items !== null && items.length === 0 && (
        <p className="cc-note">Nothing is old enough yet.</p>
      )}
      {items !== null && items.length > 0 && (
        <ul className="cc-list">
          {items.map((i) => (
            <li key={i.chatId} className={i.safe ? 'safe' : 'unsafe'} data-testid="cleanup-row">
              <span className="cc-title">
                {trackerKey(i.title) && <b>{trackerKey(i.title)}</b>} {shortTitle(i.title)}
                <em>
                  {i.project} · {i.state === 'closed' ? 'closed' : 'done'} {i.idleDays} days ago
                </em>
              </span>
              <span className="cc-size">{sizeText(i.bytes)}</span>
              <span className="cc-state">{i.safe ? 'safe to remove' : i.label}</span>
            </li>
          ))}
        </ul>
      )}
      {result && (
        <p className="cc-note" data-testid="cleanup-result">
          {result}
        </p>
      )}
      {safe.length > 0 && (
        <div className="cc-actions">
          <button
            className="cc-primary"
            disabled={busy}
            data-testid="cleanup-run"
            onClick={() => void go()}
          >
            {busy
              ? 'Cleaning up…'
              : `Clean up ${safe.length} agent${safe.length === 1 ? '' : 's'}${sizeParen(bytes)}`}
          </button>
        </div>
      )}
    </div>
  )
}

/**
 * At the top of a project's Conductor view: the one-time question, then the kept-agents notice.
 * Renders nothing when there is nothing to say.
 */
export function ConductorCleanupNotices({
  workspaceId,
  onReview
}: {
  workspaceId: string
  /** Open the agent (the inspector). */
  onReview: (chatId: string) => void
}): React.JSX.Element | null {
  const view = useCleanupView(workspaceId)
  const [days, setDays] = useState<number | null>(null)
  const [confirmDiscard, setConfirmDiscard] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (!view) return null
  const ask = view.first === 'ask' && view.days > 0 ? view.proposal : null
  const notice = view.keptNotice.filter((k) => k.workspaceId === workspaceId)
  if (!ask && notice.length === 0) return null
  return (
    <div className="cc-notices">
      {ask && (
        <section className="cc-card" data-testid="cleanup-first">
          <b>Clean up old agents?</b>
          <p>
            {ask.items.length} agent{ask.items.length === 1 ? ' has' : 's have'} been closed or done
            for more than {ask.days} days.
            {ask.bytes > 0 &&
              ` Removing ${ask.items.length === 1 ? 'it' : 'them'} frees ${formatBytes(ask.bytes)}.`}{' '}
            Each agent&apos;s one-line history stays in the Conductor&apos;s memory.
          </p>
          <ul className="cc-list compact">
            {ask.items.slice(0, 8).map((i) => (
              <li key={i.chatId}>
                <span className="cc-title">
                  {shortTitle(i.title)}
                  <em>{i.project}</em>
                </span>
                <span className="cc-size">{sizeText(i.bytes)}</span>
              </li>
            ))}
            {ask.items.length > 8 && <li className="cc-more">and {ask.items.length - 8} more</li>}
          </ul>
          {ask.kept.length > 0 && (
            <p className="cc-note">
              Staying: {ask.kept.length} ({ask.kept[0].label}
              {ask.kept.length > 1 ? ', …' : ''}).
            </p>
          )}
          <div className="cc-actions">
            <button
              className="cc-primary"
              data-testid="cleanup-first-now"
              onClick={() => void window.cove.conductorCleanupFirst('now')}
            >
              Clean up now
            </button>
            <button
              data-testid="cleanup-first-keep"
              onClick={() => void window.cove.conductorCleanupFirst('keep')}
            >
              Keep everything
            </button>
            <label className="cc-change">
              Change days
              <DaysSelect
                value={days ?? ask.days}
                label="Change days"
                onChange={(d) => {
                  setDays(d)
                  void window.cove.conductorCleanupSetDays(d)
                }}
              />
            </label>
          </div>
        </section>
      )}
      {notice.length > 0 && (
        <section className="cc-card quiet" data-testid="cleanup-kept">
          <p>
            {notice.length === 1
              ? 'One old agent was kept: removing it would lose work.'
              : `${notice.length} old agents were kept: removing them would lose work.`}
          </p>
          {notice.map((k) => (
            <div key={k.chatId} className="cc-kept-row">
              <span className="cc-title">
                {shortTitle(k.title)}
                <em>{k.label}</em>
              </span>
              <span className="cc-btns">
                <button
                  data-testid="cleanup-review"
                  onClick={() => {
                    void window.cove.conductorCleanupTold([k.chatId])
                    onReview(k.chatId)
                  }}
                >
                  Review
                </button>
                {confirmDiscard === k.chatId ? (
                  <button
                    className="danger"
                    data-testid="cleanup-discard-confirm"
                    onClick={() =>
                      void window.cove.conductorCleanupDiscard(k.chatId).then((r) => {
                        setConfirmDiscard(null)
                        setError(r.ok ? null : `Not removed: ${r.reason ?? 'unknown'}.`)
                      })
                    }
                  >
                    Discard its work?
                  </button>
                ) : (
                  <button data-testid="cleanup-discard" onClick={() => setConfirmDiscard(k.chatId)}>
                    Discard
                  </button>
                )}
                <button
                  data-testid="cleanup-keep"
                  onClick={() => void window.cove.conductorCleanupKeep(k.chatId)}
                >
                  Keep
                </button>
              </span>
            </div>
          ))}
          {error && <p className="cc-note">{error}</p>}
          <button
            className="cc-link"
            onClick={() => void window.cove.conductorCleanupTold(notice.map((k) => k.chatId))}
          >
            Dismiss
          </button>
        </section>
      )}
    </div>
  )
}

/** In Main's chat: the line the last cleanup run left. */
export function ConductorCleanupLine({
  workspaceId,
  chatId
}: {
  workspaceId: string
  chatId: string
}): React.JSX.Element | null {
  const view = useCleanupView(workspaceId)
  const [mainId, setMainId] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void window.cove.conductorMainId(workspaceId).then((m) => live && setMainId(m))
    return () => {
      live = false
    }
  }, [workspaceId])
  if (chatId !== mainId || !view?.line) return null
  return (
    <div className="cc-line" data-testid="cleanup-line">
      <span>{view.line}</span>
      <button
        className="cc-link"
        aria-label="Dismiss"
        onClick={() => void window.cove.conductorCleanupDismiss(workspaceId)}
      >
        ✕
      </button>
    </div>
  )
}

/** When a finished agent's folder goes: Off / Right away / After 30 minutes / After 1 day. */
export function FolderSelect({
  value,
  onChange
}: {
  value: FolderChoice
  onChange: (c: FolderChoice) => void
}): React.JSX.Element {
  return (
    <select
      className="settings-select"
      aria-label="Remove a finished agent's folder"
      data-testid="folders-choice"
      value={value}
      onChange={(e) => onChange(e.target.value as FolderChoice)}
    >
      {FOLDER_CHOICES.map((c) => (
        <option key={c} value={c}>
          {FOLDER_LABEL[c]}
        </option>
      ))}
    </select>
  )
}

function useFoldersView(): ConductorFoldersView | null {
  const [view, setView] = useState<ConductorFoldersView | null>(null)
  useEffect(() => {
    let live = true
    const look = (): void => void window.cove.conductorFolders?.().then((v) => live && setView(v))
    look()
    const off = window.cove.onConductorChanged(() => look())
    return () => {
      live = false
      off()
    }
  }, [])
  return view
}

/** Dry run of the folders a Clean up now would take: size, safe or why it stays. */
export function FoldersPreview({ onClose }: { onClose: () => void }): React.JSX.Element {
  const [items, setItems] = useState<ConductorFolderItem[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void window.cove.conductorFoldersPreview().then((l) => live && setItems(l))
    return () => {
      live = false
    }
  }, [])
  const safe = (items ?? []).filter((i) => i.safe)
  const bytes = safe.reduce((n, i) => n + i.bytes, 0)
  const go = async (): Promise<void> => {
    setBusy(true)
    try {
      const r = await window.cove.conductorFoldersRun(safe.map((i) => i.chatId))
      setResult(
        `Removed ${r.cleaned} folder${r.cleaned === 1 ? '' : 's'}${freedText(r.freed)}. The agents stay; a new message gives one a fresh folder.`
      )
      setItems(await window.cove.conductorFoldersPreview())
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="cc-preview" data-testid="folders-preview">
      <div className="cc-preview-head">
        <b>Folders of finished agents</b>
        <button className="cc-link" onClick={onClose}>
          Close
        </button>
      </div>
      {items === null && <p className="cc-note">Looking…</p>}
      {items !== null && items.some((i) => i.bytes > 0) && (
        <p className="cc-note">Sizes leave out node_modules, build output and git&apos;s data.</p>
      )}
      {items !== null && items.length === 0 && (
        <p className="cc-note">No finished agent has a folder left.</p>
      )}
      {items !== null && items.length > 0 && (
        <ul className="cc-list">
          {items.map((i) => (
            <li key={i.chatId} className={i.safe ? 'safe' : 'unsafe'} data-testid="folders-row">
              <span className="cc-title">
                {trackerKey(i.title) && <b>{trackerKey(i.title)}</b>} {shortTitle(i.title)}
                <em>
                  {i.project} · {i.state === 'closed' ? 'closed' : 'done'}
                </em>
              </span>
              <span className="cc-size">{sizeText(i.bytes)}</span>
              <span className="cc-state">{i.safe ? 'safe to remove' : i.label}</span>
            </li>
          ))}
        </ul>
      )}
      {result && (
        <p className="cc-note" data-testid="folders-result">
          {result}
        </p>
      )}
      {safe.length > 0 && (
        <div className="cc-actions">
          <button
            className="cc-primary"
            disabled={busy}
            data-testid="folders-run"
            onClick={() => void go()}
          >
            {busy
              ? 'Removing…'
              : `Remove ${safe.length} folder${safe.length === 1 ? '' : 's'}${sizeParen(bytes)}`}
          </button>
        </div>
      )}
    </div>
  )
}

/** "Folders: 6 agent folders, 5.8 GB · Clean up now…", with the dry run under it. */
export function FoldersLine({ compact = false }: { compact?: boolean }): React.JSX.Element | null {
  const view = useFoldersView()
  const [open, setOpen] = useState(false)
  if (!view) return null
  // Known only after a dry run measured every folder; nothing is measured just to draw this line.
  const size = view.bytes ? `, ${formatBytes(view.bytes)}` : ''
  return (
    <div className={`cc-folders${compact ? ' compact' : ''}`} data-testid="folders-line">
      <div className="cc-folders-row">
        <span>
          <b>Folders</b> {view.count} agent folder{view.count === 1 ? '' : 's'}
          {view.count ? size : ''}
          {view.choice === 'off' ? ' · auto clean-up off' : ''}
        </span>
        <button className="cc-link" data-testid="folders-open" onClick={() => setOpen((v) => !v)}>
          {open ? 'Hide' : 'Clean up now…'}
        </button>
      </div>
      {open && <FoldersPreview onClose={() => setOpen(false)} />}
    </div>
  )
}
