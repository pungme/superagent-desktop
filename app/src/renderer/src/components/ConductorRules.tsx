import { useCallback, useEffect, useRef, useState } from 'react'
import {
  EXAMPLE_RULES,
  GLOBAL_SCOPE,
  RULE_MAX,
  SAFETY_FLOOR_UI,
  touchesSafety,
  type ConductorRule
} from '../../../shared/conductor-rules'
import '../assets/conductor-rules.css'

/**
 * Settings → Conductor → Rules: short plain-language rules for how the Conductor works, global
 * and per project (a project's win over the global ones). Edit in place, drag or the … menu to
 * reorder, a switch to pause one, delete with Undo. The Conductor changes them too when the person
 * tells it to in chat; the list follows live (`conductor:rules-changed`).
 */
export function ConductorRules({
  activeWorkspaceId
}: {
  activeWorkspaceId?: string | null
}): React.JSX.Element {
  const [rules, setRules] = useState<ConductorRule[] | null>(null)
  const [projects, setProjects] = useState<{ id: string; name: string; conductor: boolean }[]>([])
  const [extra, setExtra] = useState<string[]>([])
  const [undo, setUndo] = useState<ConductorRule | null>(null)
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const load = useCallback(async () => {
    const [all, tree, overview] = await Promise.all([
      window.cove.conductorRules(),
      window.cove.storeTree(),
      window.cove.conductorOverview().catch(() => [])
    ])
    const withConductor = new Set(overview.map((o) => o.workspaceId))
    setProjects(
      tree
        .flatMap((g) => g.workspaces)
        .map((w) => ({ id: w.id, name: w.name, conductor: withConductor.has(w.id) }))
    )
    setRules(all)
  }, [])

  useEffect(() => {
    // First read on the next tick (not inside the effect's own run), then on every change.
    const first = setTimeout(() => void load(), 0)
    const off = window.cove.onConductorRulesChanged(() => void load())
    return () => {
      clearTimeout(first)
      off()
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

  if (!rules) return <div className="crules-loading" />

  const inScope = (scope: string): ConductorRule[] => rules.filter((r) => r.scope === scope)
  // A project gets its own list when it has rules, a Conductor, is the one open, or was just added.
  const shown = projects.filter(
    (p) => inScope(p.id).length > 0 || p.id === activeWorkspaceId || extra.includes(p.id)
  )
  const others = projects.filter((p) => !shown.includes(p))
  const none = rules.length === 0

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

      <RuleList
        title="For every project"
        note="Every Conductor follows these"
        scope={GLOBAL_SCOPE}
        rules={inScope(GLOBAL_SCOPE)}
        examples={none ? EXAMPLE_RULES : undefined}
        onAct={act}
        onRemove={remove}
      />
      {(shown.length > 0 || others.length > 0) && (
        <div className="crules-projects" data-testid="conductor-rules-projects">
          <div className="crules-sub">
            <span className="settings-group-label">For one project only</span>
            <p>
              These apply to that project&rsquo;s Conductor, on top of the rules above. If the two
              disagree, the project&rsquo;s rule wins.
            </p>
          </div>
          {shown.map((p) => (
            <RuleList
              key={p.id}
              title={p.name}
              scope={p.id}
              rules={inScope(p.id)}
              onAct={act}
              onRemove={remove}
            />
          ))}
          {others.length > 0 && (
            <label className="crules-more">
              <span>
                {shown.length ? 'Add rules for another project' : 'Add rules for a project'}
              </span>
              <select
                value=""
                onChange={(e) => e.target.value && setExtra((x) => [...x, e.target.value])}
                data-testid="conductor-rules-project"
              >
                <option value="">Choose a project…</option>
                {others.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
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

type Act = (a: Parameters<typeof window.cove.conductorRuleAction>[0]) => Promise<void>

function RuleList({
  title,
  note,
  scope,
  rules,
  examples,
  onAct,
  onRemove
}: {
  title: string
  note?: string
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
      <div className="crules-group-head">
        <span className={scope === GLOBAL_SCOPE ? 'settings-group-label' : 'crules-proj-name'}>
          {title}
        </span>
        {note && <span className="crules-group-note">{note}</span>}
      </div>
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
            aria-label={`Add a rule for ${title}`}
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
