import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { formatReset } from '../../../shared/account-limits'
import type { ConductorAccountChoices } from '../../../preload'
import './agent-account-pill.css'

type Choice = ConductorAccountChoices['accounts'][number]

/** "Weekly 4%" / "5-hour 100%" for the fullest of an account's own windows. */
function usageLine(a: Choice): string {
  if (a.needsAuth) return 'Needs sign-in'
  if (a.limitedUntil) return `Out until ${formatReset(a.limitedUntil)}`
  const own = (a.usage?.windows ?? []).filter((w) => !w.model)
  if (!own.length) return 'Room unknown'
  const top = own.reduce((x, y) => (y.percent > x.percent ? y : x))
  return `${top.label} ${top.percent}% used`
}

/**
 * An account menu: which accounts the agent can run on, how full each is and when a
 * full one resets, and "Best available" (the preferred account while it has room, else
 * the most room). Picking one calls `onPick` with the account id or 'best'.
 *
 * Used as the Account pill on a Conductor agent (card and opened agent) and for "Move
 * all limited agents to…". The list is read when it opens: limits change by the minute.
 */
export function AccountMenuButton({
  listFor,
  label,
  title,
  className,
  onPick,
  testId
}: {
  /** A chat whose agent's accounts are listed. */
  listFor: string
  label: React.ReactNode
  title?: string
  className?: string
  onPick: (target: string, name: string) => Promise<string | null>
  testId?: string
}): React.JSX.Element {
  const [open, setOpen] = useState<DOMRect | null>(null)
  const [choices, setChoices] = useState<ConductorAccountChoices | null>(null)
  const [said, setSaid] = useState<string | null>(null)
  const btn = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    let alive = true
    void window.cove.conductorAccounts(listFor).then((c) => alive && setChoices(c))
    const close = (e: Event): void => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return
      setOpen(null)
    }
    window.addEventListener('keydown', close)
    return () => {
      alive = false
      window.removeEventListener('keydown', close)
    }
  }, [open, listFor])
  useEffect(() => {
    if (!said) return
    const t = window.setTimeout(() => setSaid(null), 4000)
    return () => window.clearTimeout(t)
  }, [said])

  const pick = async (target: string, name: string): Promise<void> => {
    setOpen(null)
    const r = await onPick(target, name)
    if (r) setSaid(r)
  }
  const best = choices?.accounts.find((a) => a.id === choices.best)
  return (
    <>
      <button
        ref={btn}
        type="button"
        className={`acct-pill ${className ?? ''}`}
        title={title}
        data-testid={testId}
        onClick={(e) => {
          e.stopPropagation()
          setOpen(open ? null : btn.current!.getBoundingClientRect())
        }}
      >
        {said ?? label}
        <svg viewBox="0 0 10 10" width="8" height="8" aria-hidden="true">
          <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
        </svg>
      </button>
      {open &&
        createPortal(
          <div className="acct-menu-scrim" onMouseDown={() => setOpen(null)}>
            <div
              className="acct-menu"
              role="menu"
              data-testid="account-menu"
              style={{
                top: Math.min(open.bottom + 4, window.innerHeight - 280),
                left: Math.max(8, Math.min(open.left, window.innerWidth - 268))
              }}
              onMouseDown={(e) => e.stopPropagation()}
            >
              {!choices ? (
                <p className="acct-menu-note">Reading the accounts…</p>
              ) : (
                <>
                  <button
                    role="menuitem"
                    className="acct-item best"
                    disabled={!best}
                    data-testid="account-best"
                    onClick={() => void pick('best', best?.name ?? '')}
                  >
                    <span className="acct-name">Best available</span>
                    <span className="acct-use">
                      {best ? best.name : 'Every account is out'}
                    </span>
                  </button>
                  {choices.accounts.map((a) => (
                    <button
                      key={a.id}
                      role="menuitem"
                      className={`acct-item${a.limitedUntil ? ' out' : ''}${a.id === choices.current ? ' here' : ''}`}
                      data-testid="account-item"
                      data-account={a.name}
                      onClick={() => void pick(a.id, a.name)}
                    >
                      <span className="acct-name">
                        {a.id === choices.current && <i className="acct-tick">✓</i>}
                        {a.name}
                        {a.isDefault && <em className="acct-pref">preferred</em>}
                      </span>
                      <span className="acct-use">{usageLine(a)}</span>
                    </button>
                  ))}
                  <p className="acct-menu-note">
                    From its next turn, in the same conversation. One that stopped on a limit is
                    sent its last instruction again.
                  </p>
                </>
              )}
            </div>
          </div>,
          document.body
        )}
    </>
  )
}

/** The Account pill on one Conductor agent. */
export function AgentAccountPill({
  chatId,
  name,
  limitedUntil,
  compact
}: {
  chatId: string
  name: string
  limitedUntil?: number
  compact?: boolean
}): React.JSX.Element {
  return (
    <AccountMenuButton
      listFor={chatId}
      testId="agent-account-pill"
      className={`${compact ? 'compact' : ''}${limitedUntil ? ' out' : ''}`}
      title={
        limitedUntil
          ? `${name} is out of allowance until ${formatReset(limitedUntil)}. Click to move this agent.`
          : `Runs on ${name}. Click to move this agent to another account.`
      }
      label={
        <>
          <span className="acct-pill-name">{name}</span>
          {limitedUntil ? (
            <span className="acct-pill-out">out until {formatReset(limitedUntil)}</span>
          ) : null}
        </>
      }
      onPick={async (target) => {
        const r = await window.cove.conductorSetAccount(chatId, target)
        if (!r.ok) return r.error ?? 'Could not move it'
        return r.resent ? `On ${r.account?.name}, sent again` : `On ${r.account?.name}`
      }}
    />
  )
}
