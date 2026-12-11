import { useCallback, useEffect, useRef, useState } from 'react'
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
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([])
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
    setProjects(tree.flatMap((g) => g.workspaces).map((w) => ({ id: w.id, name: w.name })))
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
      <div className="crules-safety" data-testid="conductor-rules-safety">
        <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden>
          <path
            d="M10 2.5 4 5v4.6c0 3.7 2.6 6.6 6 7.9 3.4-1.3 6-4.2 6-7.9V5l-6-2.5Z"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
          <path d="m7.4 10 1.9 1.9 3.4-3.6" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
        <span>{SAFETY_FLOOR_UI}</span>
      </div>
      {rail.length === 0 && (
        <p className="cprj-empty" data-testid="conductor-projects-empty">
          No project has a Conductor yet. To start one, right-click a project in the sidebar and
          choose Start Conductor.
        </p>
      )}

      <div className={`cset-layout${sel ? '' : ' solo'}`}>
        {rail.length > 0 && (
          <nav className="cset-rail" data-testid="conductor-projects" aria-label="Conductors">
            <span className="settings-group-label">Your Conductors</span>
            <div className="cprj">
              {rail.map((r) => (
                <button
                  key={r.id}
                  className={`cprj-row${r.id === sel?.id ? ' active' : ''}`}
                  data-ws={r.id}
                  aria-current={r.id === sel?.id}
                  onClick={() => setPicked(r.id)}
                >
                  <span className="cprj-name">{r.name}</span>
                  <span className="cprj-count">
                    {r.total === null
                      ? 'no Conductor'
                      : `${r.total} ${r.total === 1 ? 'agent' : 'agents'}`}
                  </span>
                </button>
              ))}
            </div>
          </nav>
        )}

        <RuleList
          head={<PaneHead title="Every project" sub="Every Conductor follows these" />}
          label="every project"
          scope={GLOBAL_SCOPE}
          rules={global}
          examples={none ? EXAMPLE_RULES : undefined}
          onAct={act}
          onRemove={remove}
        />

        {sel && (
          <RuleList
            key={sel.id}
            head={
              <PaneHead
                title={sel.name}
                sub={
                  sel.total === null
                    ? 'No Conductor. These wait until it has one.'
                    : 'Only this project. Wins over the rules for every project.'
                }
              >
                {sel.total !== null && (
                  <>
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
                  </>
                )}
              </PaneHead>
            }
            label={sel.name}
            scope={sel.id}
            rules={inScope(sel.id)}
            onAct={act}
            onRemove={remove}
          />
        )}
      </div>

      <p className="crules-foot">
        You can also just tell a Conductor in its chat: “from now on, always…” or “drop the rule
        about…”. It changes this list and tells you in one line.
      </p>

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

function PaneHead({
  title,
  sub,
  children
}: {
  title: string
  sub: string
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <>
      <div className="crules-head-text">
        <span className="crules-proj-name">{title}</span>
        <span className="crules-group-note">{sub}</span>
      </div>
      {children && <div className="crules-head-actions">{children}</div>}
    </>
  )
}

type Act = (a: Parameters<typeof window.cove.conductorRuleAction>[0]) => Promise<void>

function RuleList({
  head,
  label,
  scope,
  rules,
  examples,
  onAct,
  onRemove
}: {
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
    <section className="crules-group" data-scope={scope || 'global'}>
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
  const [text, setText] = useState(rule.text)
  const startEdit = (): void => {
    setText(rule.text)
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
      className={`crules-row${rule.enabled ? '' : ' off'}${dragging ? ' dragging' : ''}${over ? ' over' : ''}`}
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
            onClick={startEdit}
            title="Click to edit"
            data-testid="conductor-rule-text"
          >
            {rule.text}
          </button>
        )}
        {(from || safety || !rule.enabled) && !editing && (
          <span className="crules-meta">
            {[
              !rule.enabled && 'Paused',
              from,
              safety && 'Still asks you first for the things above'
            ]
              .filter(Boolean)
              .join(' · ')}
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
