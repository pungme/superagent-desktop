import { useEffect, useRef, useState } from 'react'
import type { Account } from '../../../preload'
import { useStore } from '../state'
import { AGENT_PROVIDERS, PROVIDER_LABEL, type AgentProvider } from '../../../shared/agent-provider'
import { ProviderLogo } from './ProviderLogo'
import { resetLabel, resetShort } from '../../../shared/usage-reset'

/** Who a CLI login is: the email `claude auth status` gave, from its "email · plan" detail. */
function loginEmail(a: Account): string {
  if (a.kind !== 'login') return ''
  const first = a.detail.split(' · ')[0]?.trim() ?? ''
  return first.includes('@') ? first : ''
}

/** Asked of a chat's own view: move it to this account (EasyChat restarts its agent). */
export const PICK_ACCOUNT_EVENT = 'cove:pick-account'

type Lists = Record<AgentProvider, Account[]>

/** The fullest window still running, 0–100, or null when nothing has been read. */
function fullest(a: Account | undefined): number | null {
  return fullestWindow(a)?.percent ?? null
}

/** Which window that is, so the foot can say whether it is the 5-hour or the week. */
function fullestWindow(a: Account | undefined): { label: string; percent: number } | null {
  const now = Date.now()
  // One model's own week (Fable's) is listed, but running it out only moves a
  // chat to the next model, so it does not make the account look full.
  const live = (a?.usage?.windows ?? []).filter(
    (w) => !w.model && (!w.resetsAt || w.resetsAt > now)
  )
  if (!live.length) return null
  return live.reduce((m, w) => (w.percent > m.percent ? w : m))
}

/** "5h" or "Week": short enough for the foot of the sidebar. */
const shortWindow = (label: string): string =>
  label === '5-hour' ? '5h' : label === 'Weekly' ? 'Week' : label.replace(/ weekly$/, ' week')

const level = (pct: number | null): string =>
  pct === null ? '' : pct >= 90 ? 'high' : pct >= 75 ? 'warn' : ''

/** "Claude" for the CLI's own login, else the account's name. */
const accountLabel = (a: Account): string => a.name.replace(/^Your (.*) login$/, '$1')

/**
 * What the narrow foot calls the account: the agent's name, never an email or a
 * long account name that would be cut to "claud…". An API key has no allowance
 * to show, so its label says that is what it is.
 */
const shortLabel = (a: Pick<Account, 'provider' | 'kind'>): string =>
  a.kind === 'apikey' ? `${PROVIDER_LABEL[a.provider]} API` : PROVIDER_LABEL[a.provider]

/** The foot's tooltip: who and how full, so the compact meter loses nothing on hover. */
function footerTitle(a: Account, which: { label: string; percent: number } | null): string {
  if (a.needsAuth) return `${accountLabel(a)}: needs sign-in`
  if (!which)
    return a.kind === 'apikey'
      ? `${accountLabel(a)}: API key, billed per use (no allowance to show)`
      : `${accountLabel(a)}: usage not read yet`
  return `${accountLabel(a)}: ${which.percent}% of the ${which.label.toLowerCase()} allowance used`
}

/**
 * The compact meter: the provider's logo inside a thin ring that fills clockwise
 * to the fullest window. With nothing read yet there is no ring at all (an empty
 * one would read as 0%), only the logo.
 */
function UsageRing({
  provider,
  pct
}: {
  provider: AgentProvider
  pct: number | null
}): React.JSX.Element {
  return (
    <span className={`usage-ring ${level(pct)}`} aria-hidden>
      {pct !== null && (
        <svg className="usage-ring-arc" viewBox="0 0 20 20" width="20" height="20">
          <circle className="usage-ring-track" cx="10" cy="10" r="8.6" />
          <circle
            className="usage-ring-fill"
            cx="10"
            cy="10"
            r="8.6"
            pathLength={100}
            strokeDasharray={`${Math.max(pct, pct > 0 ? 3 : 0)} 100`}
          />
        </svg>
      )}
      <ProviderLogo provider={provider} size={11} />
    </span>
  )
}

/**
 * How much of the allowance is used, at the foot of the sidebar: the account
 * the chat on screen is on (or, with none, the one a new chat would start on),
 * and on a click every account connected, each with its windows. One of the same
 * agent can be picked there to move the chat to it.
 */
export function UsageFooter(): React.JSX.Element | null {
  const workspaceId = useStore((s) => s.activeWorkspaceId)
  const chatId = useStore((s) => (s.activeWorkspaceId ? s.activeChatId[s.activeWorkspaceId] : null))
  const provider = useStore((s) =>
    s.activeWorkspaceId && chatId ? s.chatProvider(s.activeWorkspaceId, chatId) : s.provider
  )
  const [lists, setLists] = useState<Lists | null>(null)
  const [current, setCurrent] = useState<Account | null>(null)
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement | null>(null)

  // Opened by a click, not a hover ("can this be on click please"): it stays
  // until a second click, Esc or a click anywhere else.
  useEffect(() => {
    if (!open) return
    const outside = (e: PointerEvent): void => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
    }
    const blur = (): void => setOpen(false)
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('keydown', esc, true)
    window.addEventListener('blur', blur)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('keydown', esc, true)
      window.removeEventListener('blur', blur)
    }
  }, [open])

  useEffect(() => {
    let alive = true
    const load = (): void => {
      void Promise.all([
        window.cove.accountsList(),
        window.cove.accountsForChat(provider, chatId ?? '')
      ]).then(([list, acct]) => {
        if (!alive) return
        setLists({ claude: list.claude, codex: list.codex, antigravity: list.antigravity })
        setCurrent(acct)
      })
    }
    load()
    const off = window.cove.onAccountsChanged?.(load)
    return () => {
      alive = false
      off?.()
    }
  }, [provider, chatId])

  // Read once at launch, then every few minutes while the app is open: the
  // numbers move as you work, and nobody opens Settings to watch them.
  useEffect(() => {
    void window.cove.accountsRefreshUsage()
    const t = window.setInterval(() => void window.cove.accountsRefreshUsage(), 5 * 60_000)
    return () => window.clearInterval(t)
  }, [])

  if (!current) return null
  const name = accountLabel(current)
  const pct = fullest(current)
  const which = fullestWindow(current)
  const toggle = (): void => {
    if (!open) void window.cove.accountsRefreshUsage()
    setOpen(!open)
  }
  const pick = (a: Account): void => {
    if (!chatId || !workspaceId || a.id === current.id || a.provider !== provider) return
    window.dispatchEvent(
      new CustomEvent(PICK_ACCOUNT_EVENT, { detail: { chatId, accountId: a.id } })
    )
    setOpen(false)
  }

  return (
    <div className="usage-footer" ref={rootRef}>
      <button
        className={`usage-footer-btn ${open ? 'open' : ''} ${pct === null ? 'unread' : ''}`}
        onClick={toggle}
        aria-expanded={open}
        aria-haspopup="menu"
        title={footerTitle(current, which)}
        aria-label={footerTitle(current, which)}
      >
        {/* Narrow sidebar: the logo inside a ring that fills to the number (CSS picks). */}
        <UsageRing provider={current.provider} pct={pct} />
        <span className="usage-footer-short">{shortLabel(current)}</span>
        <span className="usage-footer-logo">
          <ProviderLogo provider={current.provider} size={12} />
        </span>
        <span className="usage-footer-name">{name}</span>
        <span className={`usage-footer-bar ${level(pct)}`} aria-hidden>
          <i style={{ width: `${pct ?? 0}%` }} />
        </span>
        <span className="usage-footer-read">
          <span className={`usage-footer-pct ${level(pct)}`}>{pct === null ? '—' : `${pct}%`}</span>
          {which && <span className="usage-footer-which">{shortWindow(which.label)}</span>}
        </span>
      </button>
      {open && lists && (
        <div className="usage-popover" role="menu">
          {AGENT_PROVIDERS.filter((p) =>
            lists[p].some((a) => a.usage || a.kind !== 'login' || p === provider)
          ).map((p) => (
            <div key={p} className="usage-popover-group">
              <div className="usage-popover-head">
                <ProviderLogo provider={p} size={12} />
                {PROVIDER_LABEL[p]}
                <span className="usage-popover-head-reset">Resets</span>
              </div>
              {lists[p].map((a) => {
                const here = a.id === current.id
                const can = !!chatId && p === provider && !here && !a.needsAuth
                return (
                  <button
                    key={a.id}
                    role="menuitem"
                    className={`usage-popover-row ${here ? 'on' : ''}`}
                    aria-current={here ? 'true' : undefined}
                    disabled={!can}
                    onClick={() => pick(a)}
                    title={
                      here
                        ? 'This chat runs on this account'
                        : can
                          ? 'Move this chat to this account'
                          : undefined
                    }
                  >
                    <span className="usage-popover-name">
                      {here && <span className="usage-popover-tick">✓</span>}
                      {a.name}
                      {loginEmail(a) && (
                        <span className="usage-popover-email" title={loginEmail(a)}>
                          {loginEmail(a)}
                        </span>
                      )}
                      {/* Where new chats start, once there is a choice. */}
                      {a.isDefault && lists[p].length > 1 && (
                        <span className="usage-popover-default">Default</span>
                      )}
                    </span>
                    <span className="usage-popover-windows">
                      {a.needsAuth
                        ? 'needs sign-in'
                        : a.usage
                          ? a.usage.windows.map((w) => {
                              const now = Date.now()
                              const over = !!w.resetsAt && w.resetsAt <= now
                              const v = over ? 0 : w.percent
                              return (
                                <span key={w.label} className={`usage-popover-window ${level(v)}`}>
                                  <span>{w.label}</span>
                                  <span className="usage-popover-bar">
                                    <i style={{ width: `${v}%` }} />
                                  </span>
                                  <b>{v}%</b>
                                  <span
                                    className="usage-popover-reset"
                                    title={
                                      w.resetsAt && !over
                                        ? `Resets ${resetLabel(w.resetsAt, now)}`
                                        : undefined
                                    }
                                  >
                                    {w.resetsAt && !over ? resetShort(w.resetsAt, now) : ''}
                                  </span>
                                </span>
                              )
                            })
                          : 'not read yet'}
                    </span>
                  </button>
                )
              })}
            </div>
          ))}
          {!chatId && (
            <div className="usage-popover-note">Open a chat to move it to another account.</div>
          )}
        </div>
      )}
    </div>
  )
}
