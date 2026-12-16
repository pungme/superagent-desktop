import { useEffect, useRef, useState } from 'react'
import './auto-allow.css'

type St = { on: boolean; keep: boolean }

/** One Conductor's Auto-allow switch, live (main/auto-allow.ts). Null until read. */
export function useAutoAllow(
  workspaceId: string
): [St | null, (on: boolean, keep?: boolean) => void] {
  const [st, setSt] = useState<St | null>(null)
  useEffect(() => {
    let live = true
    void window.cove.conductorAutoAllowGet?.(workspaceId).then((v) => live && setSt(v))
    const off = window.cove.onConductorAutoAllow?.((p) => {
      if (p.workspaceId === workspaceId) setSt({ on: p.on, keep: p.keep })
    })
    return () => {
      live = false
      off?.()
    }
  }, [workspaceId])
  const set = (on: boolean, keep?: boolean): void => {
    setSt((prev) => ({ on, keep: on ? (keep ?? prev?.keep ?? false) : false }))
    void window.cove.conductorAutoAllowSet(workspaceId, on, keep).then(setSt)
  }
  return [st, set]
}

/**
 * The amber chip in the Conductor's header while Auto-allow is on: says so, and a click opens
 * "Keep on after restart" and Turn off. Nothing while off (the strip and the header menu turn it on).
 */
export function AutoAllowChip({ workspaceId }: { workspaceId: string }): React.JSX.Element | null {
  const [st, set] = useAutoAllow(workspaceId)
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent): void => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
      }
    }
    window.addEventListener('pointerdown', away, true)
    window.addEventListener('keydown', esc, true)
    return () => {
      window.removeEventListener('pointerdown', away, true)
      window.removeEventListener('keydown', esc, true)
    }
  }, [open])
  if (!st?.on) return null
  return (
    <span className="aa-wrap" ref={box}>
      <button
        type="button"
        className="aa-chip"
        data-agent-off=""
        aria-expanded={open}
        title="Every permission request of this Conductor's agents is allowed at once (not computer use, saved logins or the phone remote)"
        onClick={() => setOpen((v) => !v)}
        data-testid="auto-allow-chip"
      >
        <span className="aa-dot" aria-hidden />
        Auto-allow on
      </button>
      {open && (
        <div className="aa-pop" data-agent-off="" role="dialog" aria-label="Auto-allow" data-testid="auto-allow-pop">
          <p className="aa-pop-say">
            Agents&apos; permission requests are allowed at once, each with a line in this chat.
            Computer use, saved logins and the phone remote still ask.
          </p>
          <label className="aa-keep">
            <input
              type="checkbox"
              checked={st.keep}
              onChange={(e) => set(true, e.target.checked)}
              data-testid="auto-allow-keep"
            />
            Keep on after restart
          </label>
          <button
            type="button"
            className="aa-off"
            onClick={() => {
              set(false)
              setOpen(false)
            }}
            data-testid="auto-allow-off"
          >
            Turn off
          </button>
        </div>
      )}
    </span>
  )
}

/** In the approval strip: one click allows this and every later request of the project's agents. */
export function AutoAllowStripButton({
  workspaceId
}: {
  workspaceId: string
}): React.JSX.Element | null {
  const [st, set] = useAutoAllow(workspaceId)
  if (!st || st.on) return null
  return (
    <button
      type="button"
      className="aps-link aa-strip"
      title="Allow this and every later permission request of this Conductor's agents, until you turn it off or restart"
      onClick={() => set(true)}
      data-testid="auto-allow-strip"
    >
      Auto-allow all
    </button>
  )
}
