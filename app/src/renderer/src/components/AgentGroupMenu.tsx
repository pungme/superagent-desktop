import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  GROUP_NAME_MAX,
  groupOfAgent,
  orderedGroups,
  type AgentGroup,
  type GroupAction
} from '../../../shared/agent-groups'
import { agentRef, type ConductorSession } from '../../../shared/conductor'
import './agent-state-menu.css'
import './agent-groups.css'
import './delete-agent.css'
import { deleteAgent, deleteTip } from '../lib/delete-agent'
import { useStore } from '../state'

export type GroupMenuTarget =
  | { kind: 'card'; s: ConductorSession; x: number; y: number; running?: boolean }
  | { kind: 'group'; g: AgentGroup; x: number; y: number; rename?: boolean }

/**
 * The menu for custom groups (shared/agent-groups.ts): a card's right-click ("Move to group…",
 * "New group…", "Remove from …") and a group header's ⋯ (Rename…, Delete group). Drawn at the
 * point it was opened, in a portal; arrows, Return and Esc work like the state menu's.
 */
export function AgentGroupMenu({
  workspaceId,
  groups,
  target,
  onClose
}: {
  workspaceId: string
  groups: AgentGroup[]
  target: GroupMenuTarget
  onClose: () => void
}): React.JSX.Element {
  const pop = useRef<HTMLDivElement>(null)
  const [naming, setNaming] = useState<'new' | 'rename' | null>(
    target.kind === 'group' && target.rename ? 'rename' : null
  )
  const [name, setName] = useState(target.kind === 'group' ? target.g.name : '')
  const [why, setWhy] = useState('')
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)

  useLayoutEffect(() => {
    const el = pop.current
    const w = el?.offsetWidth ?? 240
    const h = el?.offsetHeight ?? 160
    setAt({
      x: Math.max(8, Math.min(target.x, window.innerWidth - w - 8)),
      y: Math.max(8, Math.min(target.y, window.innerHeight - h - 8))
    })
  }, [target.x, target.y, naming])

  useEffect(() => {
    const away = (e: MouseEvent): void => {
      if (pop.current?.contains(e.target as Node)) return
      onClose()
    }
    document.addEventListener('mousedown', away, true)
    window.addEventListener('resize', onClose)
    return () => {
      document.removeEventListener('mousedown', away, true)
      window.removeEventListener('resize', onClose)
    }
  }, [onClose])

  useEffect(() => {
    if (naming || !at) return
    if (pop.current?.contains(document.activeElement)) return
    pop.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
  }, [naming, at])

  const run = async (a: GroupAction): Promise<void> => {
    const r = await window.cove.conductorGroup(workspaceId, a)
    if (r.ok) onClose()
    else setWhy(r.why)
  }

  const onKey = (e: React.KeyboardEvent): void => {
    e.stopPropagation()
    if (e.key === 'Escape') {
      e.preventDefault()
      if (naming && !(target.kind === 'group' && target.rename)) setNaming(null)
      else onClose()
      return
    }
    if (naming) return
    const els = [...(pop.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])]
    const i = els.indexOf(document.activeElement as HTMLElement)
    const to =
      e.key === 'ArrowDown'
        ? (i + 1) % els.length
        : e.key === 'ArrowUp'
          ? (i - 1 + els.length) % els.length
          : -1
    if (to < 0) return
    e.preventDefault()
    els[to]?.focus()
  }

  const item = (
    key: string,
    label: string,
    act: () => void,
    opts: { on?: boolean; hint?: string; danger?: boolean; off?: string } = {}
  ): React.JSX.Element => (
    <button
      key={key}
      type="button"
      role="menuitem"
      className={`asm-item${opts.on ? ' on' : ''}${opts.danger ? ' agm-danger' : ''}`}
      data-testid={`agent-group-${key}`}
      aria-disabled={opts.off ? true : undefined}
      title={opts.off}
      onClick={opts.off ? undefined : act}
    >
      <span className="asm-check" aria-hidden="true">
        {opts.on ? '✓' : ''}
      </span>
      <span className="asm-word">{label}</span>
      {opts.hint && <span className="asm-hint">{opts.hint}</span>}
    </button>
  )

  // Delete Agent… (the card's own Delete, lib/delete-agent.ts): off with the reason while it runs.
  const deleteItem = (sess: ConductorSession, running: boolean): React.JSX.Element =>
    item(
      'delete-agent',
      'Delete Agent…',
      () => {
        onClose()
        void deleteAgent(workspaceId, sess.chatId, sess.title)
      },
      { danger: true, ...(running ? { off: deleteTip(true), hint: 'running' } : {}) }
    )

  let body: React.ReactNode
  if (naming) {
    const submit = (): void => {
      const nm = name.trim()
      if (!nm) return
      if (naming === 'new' && target.kind === 'card')
        void run({ kind: 'create', name: nm, members: [target.s.chatId] })
      else if (naming === 'rename' && target.kind === 'group')
        void run({ kind: 'rename', id: target.g.id, name: nm })
    }
    body = (
      <form
        className="asm-note"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <label>
          {naming === 'new'
            ? `New group for ${target.kind === 'card' ? agentRef(target.s) : ''}`
            : 'Rename group'}
          <input
            autoFocus
            value={name}
            maxLength={GROUP_NAME_MAX}
            placeholder="Waiting on Apple"
            data-testid="agent-group-name"
            onChange={(e) => {
              setName(e.target.value)
              setWhy('')
            }}
          />
        </label>
        {why && <span className="agm-why">{why}</span>}
        <span className="asm-note-row">
          <button
            type="button"
            className="asm-ghost"
            onClick={() => (target.kind === 'group' && target.rename ? onClose() : setNaming(null))}
          >
            {target.kind === 'group' && target.rename ? 'Cancel' : 'Back'}
          </button>
          <button
            type="submit"
            className="asm-go"
            data-testid="agent-group-save"
            disabled={!name.trim()}
          >
            {naming === 'new' ? 'Create' : 'Save'}
          </button>
        </span>
      </form>
    )
  } else if (target.kind === 'card' && target.s.status === 'closed') {
    body = deleteItem(target.s, !!target.running)
  } else if (target.kind === 'card') {
    const mine = groupOfAgent(groups, target.s.chatId)
    body = (
      <>
        {item('split', 'Open in Split', () => {
          useStore.getState().openBeside(workspaceId, target.s.chatId)
          onClose()
        })}
        <div className="agm-head">Move to group</div>
        {orderedGroups(groups).map((g) =>
          item(
            `move-${g.id}`,
            g.name,
            () =>
              g.id === mine?.id
                ? onClose()
                : void run({ kind: 'add', id: g.id, members: [target.s.chatId] }),
            { on: g.id === mine?.id, hint: `${g.members.length}` }
          )
        )}
        {item('new', 'New group…', () => {
          setName('')
          setNaming('new')
        })}
        {mine &&
          item(
            'remove',
            `Remove from ${mine.name}`,
            () => void run({ kind: 'remove', members: [target.s.chatId] })
          )}
        {why && <span className="agm-why">{why}</span>}
        <div className="agm-sep" role="separator" />
        {deleteItem(target.s, !!target.running)}
      </>
    )
  } else {
    const g = target.g
    body = (
      <>
        <div className="agm-head">
          {g.name} · {g.by === 'person' ? 'made by you' : 'made by the Conductor'}
        </div>
        {item('rename', 'Rename…', () => {
          setName(g.name)
          setNaming('rename')
        })}
        {item('delete', 'Delete group', () => void run({ kind: 'delete', id: g.id }), {
          hint: 'agents stay',
          danger: true
        })}
        {why && <span className="agm-why">{why}</span>}
      </>
    )
  }

  return createPortal(
    <div
      ref={pop}
      className="asm-pop agm-pop"
      role="menu"
      aria-label={target.kind === 'card' ? 'Agent' : 'Group'}
      data-testid="agent-group-menu"
      style={{
        left: at ? at.x : -999,
        top: at ? at.y : -999,
        visibility: at ? 'visible' : 'hidden'
      }}
      onKeyDown={onKey}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      {body}
    </div>,
    document.body
  )
}
