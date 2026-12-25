import { useCallback, useEffect, useRef, useState } from 'react'
import { settingMark, type SettingId } from '../lib/settings-index'
import {
  EXAMPLE_RULES,
  GLOBAL_SCOPE,
  RULE_MAX,
  SAFETY_FLOOR_UI,
  touchesSafety,
  type ConductorRule
} from '../../../shared/conductor-rules'
import { askRemoveConductor } from '../lib/remove-conductor'
import { openConductor } from '../lib/open-conductor'
import { RowMenu } from './ConductorProjects'
import { ProjectTile } from './ProjectIcon'
import { useProjectIcon } from '../hooks/useProjectIcon'
import '../assets/conductor-rules.css'
import './conductor-projects.css'

/**
 * Settings → Conductor: the Conductors and their rules on one screen. A rail lists the Conductors;
 * beside it the rules for every project and the rules of the project picked in the rail sit side by
 * side (a project's win over the global ones). Edit in place, drag or the … menu to reorder, a
 * switch to pause one, delete with Undo. The Conductor changes them too when the person tells it to
 * in chat; the list follows live (`conductor:rules-changed`, `conductor:changed`).
 */
export function ConductorRules({
  activeWorkspaceId,
  onOpen
}: {
  activeWorkspaceId?: string | null
  onOpen?: () => void
}): React.JSX.Element {
  const [rules, setRules] = useState<ConductorRule[] | null>(null)
  const [projects, setProjects] = useState<
    { id: string; name: string; path: string; kind: string }[]
  >([])
  const [overview, setOverview] = useState<{ workspaceId: string; total: number }[] | null>(null)
  const [picked, setPicked] = useState<string | null>(null)
  const [undo, setUndo] = useState<ConductorRule | null>(null)
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const load = useCallback(async () => {
    const [all, tree, ov] = await Promise.all([
      window.cove.conductorRules(),
      window.cove.storeTree(),
      window.cove.conductorOverview().catch(() => [])
    ])
    setProjects(
      tree
        .flatMap((g) => g.workspaces)
        .map((w) => ({ id: w.id, name: w.name, path: w.path, kind: w.kind }))
    )
    setOverview(ov.map(({ workspaceId, total }) => ({ workspaceId, total })))
    setRules(all)
  }, [])

  useEffect(() => {
    // First read on the next tick (not inside the effect's own run), then on every change.
    const first = setTimeout(() => void load(), 0)
    const off = window.cove.onConductorRulesChanged(() => void load())
    const offC = window.cove.onConductorChanged(() => void load())
    return () => {
      clearTimeout(first)
      off()
      offC()
    }
  }, [load])
  useEffect(() => () => void (undoTimer.current && clearTimeout(undoTimer.current)), [])

  const act = async (a: Parameters<typeof window.cove.conductorRuleAction>[0]): Promise<void> => {
    await window.cove.conductorRuleAction(a)
    await load()
  }
  const remove = async (r: ConductorRule): Promise<void> => {
    await act({ action: 'remove', id: r.id })
    setUndo(r)
    if (undoTimer.current) clearTimeout(undoTimer.current)
    undoTimer.current = setTimeout(() => setUndo(null), 8000)
  }

  if (!rules || !overview) return <div className="crules-loading" />

  const inScope = (scope: string): ConductorRule[] => rules.filter((r) => r.scope === scope)
  const nameOf = (id: string): string => projects.find((p) => p.id === id)?.name ?? 'This project'
  // The rail: every project with a Conductor, in the person's order, then a project that has rules
  // of its own but no Conductor.
  const rail = [
    ...overview.map((o) => ({
      id: o.workspaceId,
      name: nameOf(o.workspaceId),
      total: o.total as number | null
    })),
    ...projects
      .filter((p) => !overview.some((o) => o.workspaceId === p.id) && inScope(p.id).length > 0)
      .map((p) => ({ id: p.id, name: p.name, total: null as number | null }))
  ]
  const sel =
    rail.find((r) => r.id === picked) ?? rail.find((r) => r.id === activeWorkspaceId) ?? rail[0]
  const none = rules.length === 0
  const global = inScope(GLOBAL_SCOPE)

  return (
    <div className="crules" data-testid="conductor-rules">
      {rail.length === 0 && (
        <p className="cprj-empty" data-testid="conductor-projects-empty">
          No project has a Conductor yet. To start one, right-click a project in the sidebar and
          choose Start Conductor.
        </p>
      )}

      <div className={`cset-layout${sel ? '' : ' solo'}`}>
        <div className="cset-main">
          {sel && (
            <div className="crules-proj-head">
              <Tile p={projects.find((p) => p.id === sel.id)} className="crules-proj-tile" />
              <div className="crules-head-text">
                <ConductorPicker
                  rail={rail}
                  selId={sel.id}
                  projects={projects}
                  onPick={setPicked}
                />
                <span className="crules-group-note">
                  {sel.total === null
                    ? 'No Conductor yet. These rules wait until it has one.'
                    : `${sel.total} ${sel.total === 1 ? 'agent' : 'agents'}`}
                </span>
              </div>
              {sel.total !== null && (
                <div className="crules-head-actions">
                  <button
                    className="cprj-btn"
                    data-testid="conductor-projects-open"
                    onClick={() => {
                      onOpen?.()
                      void openConductor(sel.id)
                    }}
                  >
                    Open
                  </button>
                  <RowMenu name={sel.name} onRemove={() => askRemoveConductor(sel.id)} />
                </div>
              )}
            </div>
          )}

          {sel && (
            <RuleList
              key={sel.id}
              setting="conductor.project-rules"
              head={<ListHead title="This project" note="Wins over the shared rules" />}
              label={sel.name}
              scope={sel.id}
              rules={inScope(sel.id)}
              onAct={act}
              onRemove={remove}
            />
          )}

          <RuleList
            setting="conductor.shared-rules"
            head={<ListHead title="Every project" note="All Conductors follow these" />}
            label="every project"
            scope={GLOBAL_SCOPE}
            rules={global}
            examples={none ? EXAMPLE_RULES : undefined}
            onAct={act}
            onRemove={remove}
          />
        </div>
      </div>

      <div className="crules-safety" data-testid="conductor-rules-safety">
        <svg viewBox="0 0 20 20" width="13" height="13" aria-hidden>
          <path
            d="M10 2.5 4 5v4.6c0 3.7 2.6 6.6 6 7.9 3.4-1.3 6-4.2 6-7.9V5l-6-2.5Z"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
        </svg>
        <span>{SAFETY_FLOOR_UI}</span>
      </div>

      {undo && (
        <div className="crules-undo" role="status" data-testid="conductor-rules-undo">
          <span>Rule removed</span>
          <button
            onClick={() => {
              const r = undo
              setUndo(null)
              void act({ action: 'restore', id: r.id })
            }}
          >
            Undo
          </button>
        </div>
      )}
    </div>
  )
}

/** The project's own icon, the same tile the sidebar draws. */
function Tile({
  p,
  className
}: {
  p?: { id: string; path: string; kind: string }
  className: string
}): React.JSX.Element {
  const icon = useProjectIcon(p?.id ?? '', p?.path ?? '', p?.kind ?? 'none')
  return <ProjectTile icon={icon} kind={p?.kind ?? ''} className={className} />
}

function ListHead({ title, note }: { title: string; note: string }): React.JSX.Element {
  return (
    <>
      <span className="crules-list-title">{title}</span>
      <span className="crules-group-note">{note}</span>
    </>
  )
}

type Act = (a: Parameters<typeof window.cove.conductorRuleAction>[0]) => Promise<void>

function RuleList({
  setting,
  head,
  label,
  scope,
  rules,
  examples,
  onAct,
  onRemove
}: {
  setting: SettingId
  head: React.ReactNode
  label: string
  scope: string
  rules: ConductorRule[]
  examples?: string[]
  onAct: Act
  onRemove: (r: ConductorRule) => Promise<void>
}): React.JSX.Element {
  const [draft, setDraft] = useState('')
  const [drag, setDrag] = useState<string | null>(null)
  const [over, setOver] = useState<string | null>(null)
  const add = async (text: string): Promise<void> => {
    if (!text.trim()) return
    await onAct({ action: 'add', scope, text })
    setDraft('')
  }
  const move = (id: string, by: number): void => {
    const ids = rules.map((r) => r.id)
    const i = ids.indexOf(id)
    const j = i + by
    if (i < 0 || j < 0 || j >= ids.length) return
    ;[ids[i], ids[j]] = [ids[j], ids[i]]
    void onAct({ action: 'reorder', scope, ids })
  }
  const dropOn = (target: string): void => {
    if (!drag || drag === target) return
    const ids = rules.map((r) => r.id).filter((x) => x !== drag)
    ids.splice(ids.indexOf(target), 0, drag)
    void onAct({ action: 'reorder', scope, ids })
  }

  return (
    <section
      className="crules-group"
      data-scope={scope || 'global'}
      {...settingMark(setting)}
    >
      <div className="crules-group-head">{head}</div>
      <div className="crules-card">
        {rules.map((r, i) => (
          <RuleRow
            key={r.id}
            rule={r}
            first={i === 0}
            last={i === rules.length - 1}
            dragging={drag === r.id}
            over={over === r.id && drag !== r.id}
            onDragStart={() => setDrag(r.id)}
            onDragEnd={() => {
              setDrag(null)
              setOver(null)
            }}
            onDragOver={() => setOver(r.id)}
            onDrop={() => {
              dropOn(r.id)
              setDrag(null)
              setOver(null)
            }}
            onAct={onAct}
            onMove={(by) => move(r.id, by)}
            onRemove={() => void onRemove(r)}
          />
        ))}
        <form
          className="crules-add"
          onSubmit={(e) => {
            e.preventDefault()
            void add(draft)
          }}
        >
          <span className="crules-add-plus" aria-hidden>
            +
          </span>
          <input
            value={draft}
            maxLength={RULE_MAX}
            placeholder={
              rules.length ? 'Add a rule' : 'Add a rule, like “always ask before merging”'
            }
            onChange={(e) => setDraft(e.target.value)}
            aria-label={`Add a rule for ${label}`}
            data-testid="conductor-rules-add"
          />
          {draft.trim() && (
            <button type="submit" className="crules-add-btn">
              Add
            </button>
          )}
        </form>
      </div>
      {examples && (
        <div className="crules-examples" data-testid="conductor-rules-examples">
          <span>No rules yet. Start with one of these:</span>
          <div>
            {examples.map((x) => (
              <button key={x} onClick={() => void add(x)}>
                {x}
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}

function RuleRow({
  rule,
  first,
  last,
  dragging,
  over,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
  onAct,
  onMove,
  onRemove
}: {
  rule: ConductorRule
  first: boolean
  last: boolean
  dragging: boolean
  over: boolean
  onDragStart: () => void
  onDragEnd: () => void
  onDragOver: () => void
  onDrop: () => void
  onAct: Act
  onMove: (by: number) => void
  onRemove: () => void
}): React.JSX.Element {
  const [editing, setEditing] = useState(false)
  const [open, setOpen] = useState(false)
  const [text, setText] = useState(rule.text)
  const startEdit = (): void => {
    setText(rule.text)
    setOpen(true)
    setEditing(true)
  }
  const save = (): void => {
    setEditing(false)
    if (text.trim() && text.trim() !== rule.text)
      void onAct({ action: 'update', id: rule.id, text: text.trim() })
    else setText(rule.text)
  }
  const from =
    rule.source === 'conductor' ? 'Added in chat' : rule.source === 'phone' ? 'Added on iPhone' : ''
  const safety = touchesSafety(rule.text)
  return (
    <div
      className={`crules-row${rule.enabled ? '' : ' off'}${open ? ' open' : ''}${dragging ? ' dragging' : ''}${over ? ' over' : ''}`}
      data-testid="conductor-rule"
      data-rule-id={rule.id}
      onDragOver={(e) => {
        e.preventDefault()
        onDragOver()
      }}
      onDrop={(e) => {
        e.preventDefault()
        onDrop()
      }}
    >
      <span
        className="crules-grip"
        draggable
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move'
          onDragStart()
        }}
        onDragEnd={onDragEnd}
        title="Drag to reorder"
        aria-hidden
      >
        <svg viewBox="0 0 10 16" width="8" height="14" fill="currentColor">
          {[3, 8, 13].flatMap((y) => [
            <circle key={`a${y}`} cx="2.5" cy={y} r="1.2" />,
            <circle key={`b${y}`} cx="7.5" cy={y} r="1.2" />
          ])}
        </svg>
      </span>
      <div className="crules-body">
        {editing ? (
          <input
            className="crules-edit"
            autoFocus
            value={text}
            maxLength={RULE_MAX}
            onChange={(e) => setText(e.target.value)}
            onBlur={save}
            onKeyDown={(e) => {
              if (e.key === 'Enter') save()
              if (e.key === 'Escape') {
                setText(rule.text)
                setEditing(false)
              }
            }}
            aria-label="Edit rule"
            data-testid="conductor-rule-edit"
          />
        ) : (
          <button
            className="crules-text"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            title={open ? 'Show less' : 'Show the whole rule'}
            data-testid="conductor-rule-text"
          >
            {rule.text}
          </button>
        )}
        {open && !editing && (
          <span className="crules-meta">
            {[!rule.enabled && 'Paused', from, safety && 'Safety asks still apply']
              .filter(Boolean)
              .map((m, i) => (
                <span key={i}>{m}</span>
              ))}
            <button
              className="crules-edit-btn"
              onClick={startEdit}
              data-testid="conductor-rule-edit-btn"
            >
              Edit
            </button>
          </span>
        )}
      </div>
      <label className="switch crules-switch" title={rule.enabled ? 'On' : 'Paused'}>
        <input
          type="checkbox"
          checked={rule.enabled}
          aria-label={rule.enabled ? 'Pause rule' : 'Turn rule on'}
          onChange={(e) => void onAct({ action: 'update', id: rule.id, enabled: e.target.checked })}
        />
        <span className="switch-slider" />
      </label>
      <RuleMenu
        items={[
          { label: 'Edit', onClick: startEdit },
          ...(first ? [] : [{ label: 'Move up', onClick: () => onMove(-1) }]),
          ...(last ? [] : [{ label: 'Move down', onClick: () => onMove(1) }]),
          { label: 'Delete', onClick: onRemove, danger: true }
        ]}
      />
    </div>
  )
}

type MenuItem = { label: string; onClick: () => void; danger?: boolean }

/** The same quiet "…" as Settings → Agents (its classes), for order and removal. */
function RuleMenu({ items }: { items: MenuItem[] }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent): void => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', away)
      document.removeEventListener('keydown', esc)
    }
  }, [open])
  return (
    <span className={`settings-account-menu ${open ? 'open' : ''}`} ref={ref}>
      <button
        className="settings-account-more"
        aria-label="Rule actions"
        title="Edit, order, delete"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        data-testid="conductor-rule-more"
      >
        <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden>
          <circle cx="3.5" cy="8" r="1.3" />
          <circle cx="8" cy="8" r="1.3" />
          <circle cx="12.5" cy="8" r="1.3" />
        </svg>
      </button>
      {open && (
        <div className="settings-account-popover" role="menu">
          {items.map((it) => (
            <button
              key={it.label}
              role="menuitem"
              className={it.danger ? 'danger' : ''}
              onClick={() => {
                setOpen(false)
                it.onClick()
              }}
            >
              {it.label}
            </button>
          ))}
        </div>
      )}
    </span>
  )
}

type RailRow = { id: string; name: string; total: number | null }

/**
 * The Conductor being edited, chosen in the header: its name with a chevron opens a short list of
 * every Conductor (2026-12-17, "why pill at the top here? its ugly"). One Conductor: just the name.
 */
function ConductorPicker({
  rail,
  selId,
  projects,
  onPick
}: {
  rail: RailRow[]
  selId: string
  projects: { id: string; name: string; path: string; kind: string }[]
  onPick: (id: string) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent): void => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', esc, true)
    return () => {
      document.removeEventListener('mousedown', away)
      document.removeEventListener('keydown', esc, true)
    }
  }, [open])
  const sel = rail.find((r) => r.id === selId)
  if (rail.length < 2) return <span className="crules-proj-name">{sel?.name}</span>
  return (
    <div className="cprj-pick" ref={ref}>
      <button
        className="crules-proj-name cprj-pick-btn"
        aria-haspopup="listbox"
        aria-expanded={open}
        data-testid="conductor-picker"
        onClick={() => setOpen((v) => !v)}
      >
        {sel?.name}
        <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden>
          <path
            d="M3 4.5 6 7.5 9 4.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      {open && (
        <div
          className="cprj"
          role="listbox"
          aria-label="Conductors"
          data-testid="conductor-projects"
        >
          {rail.map((r) => (
            <button
              key={r.id}
              role="option"
              aria-selected={r.id === selId}
              className={`cprj-row${r.id === selId ? ' active' : ''}`}
              data-ws={r.id}
              onClick={() => {
                onPick(r.id)
                setOpen(false)
              }}
            >
              <Tile p={projects.find((p) => p.id === r.id)} className="cprj-tile" />
              <span className="cprj-name">{r.name}</span>
              <span className="cprj-count">{r.total === null ? '–' : r.total}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
