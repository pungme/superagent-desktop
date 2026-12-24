import { isMac } from '../lib/platform'
import { useAutoAllow } from './AutoAllow'
import { AccountSignInButton } from './SignInCard'
import { defaultSlots, SLOT_CHOICES, type SlotChoice } from '../../../shared/heavy-jobs'
import { AGENT_CEILING_CHOICES, AGENT_LIMITS, parseCeiling } from '../../../shared/load-policy'
import { SLEEP_CHOICES_MIN, SLEEP_KEY, sleepLabel, sleepMinutes } from '../../../shared/agent-sleep'
import {
  FAV_AUTO_KEY,
  FAV_KEEP_CHOICES,
  FAV_KEEP_KEY,
  favAutoOn,
  favKeepDays
} from '../../../shared/favorites'
import { CLEANUP_KEY } from '../lib/dictation'
import { cue, SOUNDS_KEY } from '../lib/dictation-sounds'
import { visiblePoll } from '../lib/sight'
import type { ComputerStatus } from '../../../preload'
import {
  DOT_HOTKEYS,
  NO_DOT_HOTKEY,
  TALK_HOTKEYS,
  dotHotkeyLabel,
  talkHotkeyLabel
} from '../../../shared/dot-hotkey'
import { APP_HOTKEYS, NO_APP_HOTKEY, appHotkeyLabel } from '../../../shared/app-hotkey'
import { resetLabel } from '../../../shared/usage-reset'
import { DICTATE_ANYWHERE_LABEL } from '../../../shared/dictate-anywhere'
import { AccountUsage, KeySpend } from './AccountUsage'
import { StatisticsPanel } from './StatisticsPanel'
import { MailConnection } from './MailConnection'
import { CloudConnections } from './CloudConnections'
import { LoginsSettings } from './LoginsSettings'
import { CloudEnvSettings } from './CloudEnvSettings'
import {
  DEFAULT_SIDEBAR_KEY,
  acceleratorFromEvent,
  acceleratorLabel,
  clashOf
} from '../../../shared/shortcuts'
import { useSidebarKey } from '../lib/sidebar-key'
import { useCallback, useEffect, useRef, useState } from 'react'
import { takeSettingFocus } from '../lib/settings-focus'
import type { Account, Connector, SimCleanupState } from '../../../preload'
import { useCleanup } from './CleanupCard'
import { DiskBiggest } from './DiskBiggest'
import { IDLE_DAYS, sizeLabel, type SimKeep } from '../../../shared/sim-cleanup'
import { SkillsPanel } from './SkillsPanel'
import { useStore, ACCENTS, ICON_COLOURS, applyAccent, iconFill } from '../state'
import { IconEditor } from './IconEditor'
import type { IconPlace } from '../app-icon'
import { PhoneSettings } from './PhoneSettings'
import {
  CleanupPreview,
  DaysSelect,
  FolderSelect,
  FoldersPreview,
  useFoldersView
} from './ConductorCleanup'
import { ConductorRules } from './ConductorRules'
import type { FolderChoice } from '../../../shared/conductor-cleanup'
import { REPLAY_TOUR_EVENT } from '../tour/tour-keys'
import {
  AGENT_BROWSER_KEY,
  LINK_TARGET_KEY,
  agentBrowserOf,
  linkTargetOf,
  type AgentBrowser,
  type LinkTarget
} from '../../../shared/link-open'
import {
  AGENT_PROVIDERS,
  PROVIDER_LABEL,
  PROVIDER_PRODUCT,
  type AgentProvider
} from '../../../shared/agent-provider'

type ProviderStatus = { installed: boolean; version: string | null; loggedIn: boolean }
type EnvStatus = Record<AgentProvider, ProviderStatus> & { loggedIn: boolean }

/** How each agent is signed in, and where to get it. */
const AGENT_COPY: Record<AgentProvider, { signIn: string }> = {
  claude: { signIn: 'Sign in with a Claude Pro/Max plan or API credits.' },
  codex: { signIn: 'Sign in with a ChatGPT Plus/Pro plan or an API key.' },
  antigravity: { signIn: 'Sign in with your Google account.' }
}

interface SettingsProps {
  initialSection?: SettingsSection
  onClose: () => void
}

export type SettingsSection =
  | 'general'
  | 'agents'
  | 'statistics'
  | 'conductor'
  | 'skills'
  | 'connections'
  | 'logins'
  | 'cloud'
  | 'phone'
  | 'keyboard'
  | 'advanced'
  | 'about'
type SectionId = SettingsSection

/** Each section: its name in the list, and the line under its heading. */
const SECTIONS: { id: SectionId; label: string; blurb: string; keywords: string }[] = [
  {
    id: 'general',
    label: 'General',
    blurb:
      'How Superagent looks, where links open, when it tells you things, and Superagent Control in the menu bar.',
    keywords:
      'appearance theme dark light accent colour color icon notifications lid awake battery browser links open brave chrome edge favorites favourites star sidebar dot menu bar computer use screen mouse'
  },
  {
    id: 'agents',
    label: 'Agents',
    blurb: 'The coding agents on this Mac, their accounts, and how new chats start.',
    keywords:
      'claude codex antigravity accounts sign in login token permissions provider limits update'
  },
  {
    id: 'statistics',
    label: 'Statistics',
    blurb: 'How much you and your agents have done, and what it used. All counted on this Mac.',
    keywords:
      'stats usage tokens cost spend dashboard activity turns streak projects limits plan history'
  },
  {
    id: 'conductor',
    label: 'Conductor',
    blurb:
      "Each project's Conductor runs its agents and follows your rules. You can also tell it a rule in chat.",
    keywords: 'rules cleanup finished agents done auto-allow permission answer questions folders'
  },
  {
    id: 'skills',
    label: 'Skills',
    blurb: 'What your agents know how to do, for this project and everywhere.',
    keywords: 'skill install plugins abilities'
  },
  {
    id: 'connections',
    label: 'Connections',
    blurb: 'The apps your agents can reach.',
    keywords: 'mail email apple mail calendar integrations connectors'
  },
  {
    id: 'logins',
    label: 'Logins',
    blurb: 'Sign-ins your agents can use without ever seeing the password.',
    keywords:
      'logins passwords credentials sign in keychain 2fa totp two-factor autofill secure saved accounts'
  },
  {
    id: 'cloud',
    label: 'Cloud',
    blurb: 'Run an agent on your own server, so it keeps going when this Mac sleeps.',
    keywords: 'cloud server ssh vps hetzner remote environment tmux linux host'
  },
  {
    id: 'phone',
    label: 'Phone',
    blurb: 'Follow this Mac from your iPhone.',
    keywords: 'iphone ios companion pair qr mobile'
  },
  {
    id: 'keyboard',
    label: 'Keyboard',
    blurb: 'Shortcuts, and dictation.',
    keywords: 'shortcuts hotkey keys dictation voice microphone sounds bring forward sidebar'
  },
  {
    id: 'advanced',
    label: 'Advanced',
    blurb: 'Disk, memory, busy-Mac limits, simulators, developer tools, and starting over.',
    keywords:
      'storage disk clean developer dev tools reset data cpu simulators sleep idle memory busy load limit agents at once'
  },
  {
    id: 'about',
    label: 'About',
    blurb: 'This version, and updates.',
    keywords: 'version update beta release'
  }
]

/** The sections a search in the list matches: every word, in the name or its keywords. */
function matchSections(query: string): SectionId[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return SECTIONS.filter((s) => {
    const hay = `${s.label} ${s.keywords}`.toLowerCase()
    return words.every((w) => hay.includes(w))
  }).map((s) => s.id)
}

/**
 * The section list's icons: one family, drawn as lines in the text colour. They
 * were a mix of emoji and symbol characters, which came out in three sizes and
 * two styles, and the emoji ignored the theme.
 */
const NAV_ICONS: Record<SectionId, React.JSX.Element> = {
  cloud: (
    <>
      <path d="M5.5 14.5h8.2a3 3 0 0 0 .5-5.96A4.5 4.5 0 0 0 5.6 7.9 3.3 3.3 0 0 0 5.5 14.5Z" />
    </>
  ),
  keyboard: (
    <>
      <rect x="2.5" y="5" width="15" height="10" rx="2" />
      <path d="M6 8.5h.01M10 8.5h.01M14 8.5h.01M6.5 11.8h7" />
    </>
  ),
  general: (
    <>
      <path d="M3 5h6M13 5h4M3 10h2M9 10h8M3 15h8M15 15h2" />
      <circle cx="11" cy="5" r="2" />
      <circle cx="7" cy="10" r="2" />
      <circle cx="13" cy="15" r="2" />
    </>
  ),
  connections: (
    <>
      <path d="M8.5 11.5a3.5 3.5 0 0 0 5 0l2.5-2.5a3.5 3.5 0 0 0-5-5L10 5" />
      <path d="M11.5 8.5a3.5 3.5 0 0 0-5 0L4 11a3.5 3.5 0 0 0 5 5l1-1" />
    </>
  ),
  agents: (
    <>
      <path d="M10 2.5l1.7 4.3 4.3 1.7-4.3 1.7L10 14.5l-1.7-4.3L4 8.5l4.3-1.7z" />
      <path d="M15.5 13.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z" />
    </>
  ),
  skills: <path d="M10 2.7l2.2 4.8 5.1.5-3.9 3.5 1.2 5L10 13.9l-4.6 2.6 1.2-5-3.9-3.5 5.1-.5z" />,
  logins: (
    <>
      <circle cx="7" cy="10" r="3.5" />
      <path d="M10.5 10h7M15 10v2.5M17.5 10v2" />
    </>
  ),
  phone: (
    <>
      <rect x="6" y="2.5" width="8" height="15" rx="2" />
      <path d="M9 15h2" />
    </>
  ),
  conductor: (
    <>
      <circle cx="10" cy="4.5" r="2" />
      <circle cx="4.5" cy="15" r="2" />
      <circle cx="15.5" cy="15" r="2" />
      <path d="M10 6.5v3.5M10 10 5.6 13.3M10 10l4.4 3.3" />
    </>
  ),
  advanced: (
    <>
      <path d="M12.5 3.5a4 4 0 0 0-4.6 5.3L3 13.7 6.3 17l4.9-4.9a4 4 0 0 0 5.3-4.6l-2.6 2.6-2.4-.6-.6-2.4z" />
    </>
  ),
  statistics: (
    <>
      <path d="M3.5 16.5h13" />
      <path d="M5.5 13.5v-3M9 13.5v-8M12.5 13.5V9M16 13.5V6.5" />
    </>
  ),
  about: (
    <>
      <circle cx="10" cy="10" r="7.5" />
      <path d="M10 9v5M10 6.2v.1" />
    </>
  )
}

function NavIcon({ id }: { id: SectionId }): React.JSX.Element {
  return (
    <svg
      className="settings-nav-icon"
      viewBox="0 0 20 20"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {NAV_ICONS[id]}
    </svg>
  )
}

/** The small label above a group of settings. */
/**
 * Computer use inside Superagent: an agent never presses what widens its own powers. Two markers
 * with no size of their own fence off everything between them on the page (lib/agent-guard.ts).
 */
function AgentFence({ end = false }: { end?: boolean }): React.JSX.Element {
  return end ? (
    <div data-agent-fence-end="" aria-hidden="true" style={{ height: 0, margin: 0, padding: 0 }} />
  ) : (
    <div data-agent-fence="" aria-hidden="true" style={{ height: 0, margin: 0, padding: 0 }} />
  )
}

/** Settings pages an agent never works in: sign-ins, the phone's remote control, connections. */
const AGENT_OPEN_SECTIONS: ReadonlySet<string> = new Set([
  'general',
  'keyboard',
  'statistics',
  'about'
])
const AGENT_SEALED_SECTIONS = { has: (id: string): boolean => !AGENT_OPEN_SECTIONS.has(id) }

function GroupLabel({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <div className="settings-group-label">{children}</div>
}

/** "just now", "12 min ago", "3 h ago": how old the numbers are. */
function ago(at: number, now: number): string {
  const min = Math.round((now - at) / 60_000)
  if (min < 1) return 'just now'
  if (min < 60) return `${min} min ago`
  const h = Math.round(min / 60)
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`
}

type MenuItem = { label: string; onClick: () => void; danger?: boolean }

/** The one quiet "…" beside an account: order and removal live here, not as a row of tiny controls. */
function AccountMenu({
  label,
  items
}: {
  label: string
  items: MenuItem[]
}): React.JSX.Element | null {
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
  if (!items.length) return null
  return (
    <span className={`settings-account-menu ${open ? 'open' : ''}`} ref={ref}>
      <button
        className="settings-account-more"
        aria-label={label}
        title="Order, remove"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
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

/** A labeled row: title + description on the left, a control on the right. */
/** What a token account cannot do, said once under it. */
const TOKEN_NOTE =
  'Added with a token, so claude.ai connectors and Claude in Chrome are not available.'

/**
 * A Claude account's claude.ai connectors, under it: each with Connected, or a
 * Connect that signs it in in a window of ours (main/connectors.ts). Nothing
 * is shown until the list has been read, and nothing for an account with none.
 */
function AccountConnectors({ accountId }: { accountId: string }): React.JSX.Element | null {
  const [list, setList] = useState<Connector[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    let alive = true
    const load = (): void =>
      void window.cove.connectorsList(accountId).then((l) => {
        if (alive) setList(l)
      })
    load()
    const off = window.cove.onConnectorsChanged?.((id) => {
      if (id === accountId) load()
    })
    return () => {
      alive = false
      off?.()
    }
  }, [accountId])
  if (!list?.length) return null
  const connect = async (name: string): Promise<void> => {
    setBusy(name)
    setError(null)
    try {
      const r = await window.cove.connectorsConnect(accountId, name)
      if (r.error) setError(r.error)
      setList(await window.cove.connectorsList(accountId))
    } finally {
      setBusy(null)
    }
  }
  const on = list.filter((c) => c.status === 'connected')
  const off = list.filter((c) => c.status !== 'connected')
  return (
    <div className="settings-connectors">
      {on.map((c) => (
        <span key={c.name} className="settings-connector connected" title="Connected">
          <i className="settings-connector-dot" />
          <span className="settings-connector-name">{c.name}</span>
        </span>
      ))}
      {/* Not connected on this account: one quiet line until asked for, so
          an account that does not use them is not a wall of Connect buttons. */}
      {off.length > 0 && !open && (
        <button className="settings-connectors-more" onClick={() => setOpen(true)}>
          {on.length ? `+${off.length} not connected` : `${off.length} connectors not connected`}
        </button>
      )}
      {open &&
        off.map((c) => (
          <span key={c.name} className={`settings-connector ${c.status}`}>
            <i className="settings-connector-dot" />
            <span className="settings-connector-name">{c.name}</span>
            <button
              className="settings-connector-connect"
              disabled={!!busy}
              onClick={() => void connect(c.name)}
            >
              {busy === c.name ? 'Connecting…' : 'Connect'}
            </button>
          </span>
        ))}
      {open && off.length > 0 && (
        <button className="settings-connectors-more" onClick={() => setOpen(false)}>
          Hide
        </button>
      )}
      {error && <p className="settings-accounts-error">{error}</p>}
    </div>
  )
}

/**
 * More than one subscription per agent. The CLI's own login is always there;
 * extra Claude accounts sign in fully in a window of ours, each in a config
 * folder of its own (or, as a fallback, with a token from `claude
 * setup-token`); extra Codex accounts sign in through the browser into their
 * own home. (Antigravity has
 * the one login only.) When the account
 * a chat is on runs dry, the chat asks to switch — or just does, in auto.
 */
function AgentsPanel({
  env,
  envChecking,
  onRecheck
}: {
  env: Record<AgentProvider, ProviderStatus> | null
  envChecking: boolean
  onRecheck: () => void
}): React.JSX.Element {
  const [list, setListState] = useState<{
    claude: Account[]
    codex: Account[]
    antigravity: Account[]
    mode: 'ask' | 'auto'
    order?: 'smart' | 'manual'
  } | null>(null)
  // When the list was read: what "today" means for the reset times beside it.
  const [readAt, setReadAt] = useState(0)
  const setList = useCallback((l: NonNullable<typeof list>): void => {
    setListState(l)
    setReadAt(Date.now())
  }, [])
  const [adding, setAdding] = useState<AgentProvider | null>(null)
  const [name, setName] = useState('')
  const [token, setToken] = useState('')
  /** Adding a Claude account by token instead of signing in. */
  const [byToken, setByToken] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const refresh = (recheck = false): Promise<void> => {
    if (recheck) setChecking(true)
    return window.cove
      .accountsList(recheck)
      .then(setList)
      .finally(() => setChecking(false))
  }
  const setOrder = async (order: 'smart' | 'manual'): Promise<void> => {
    await window.cove.accountsSetOrder(order)
    await refresh()
  }
  useEffect(() => {
    void window.cove.accountsList().then(setList)
    // How much of each allowance is used: asked for on opening, and kept
    // current by every chat that runs (accounts:changed).
    void window.cove.accountsRefreshUsage().then(() => window.cove.accountsList().then(setList))
    return window.cove.onAccountsChanged?.(() => void window.cove.accountsList().then(setList))
  }, [setList])
  const fixHint = (a: Account): string =>
    a.kind === 'login'
      ? 'Use Sign in on the agent above.'
      : a.kind === 'token'
        ? 'Choose Sign in fully below, or make a new token with `claude setup-token` and add it again.'
        : a.kind === 'apikey'
          ? 'Make a new key at console.anthropic.com, remove this account and add the new key.'
        : 'Remove it and add it again to sign in afresh.'
  /** Install or sign in, here, with progress in place and a Retry on failure. */
  const [working, setWorking] = useState<{ provider: AgentProvider; line: string } | null>(null)
  const [workError, setWorkError] = useState<{ provider: AgentProvider; message: string } | null>(
    null
  )
  const installOrSignIn = async (p: AgentProvider, installed: boolean): Promise<void> => {
    setWorkError(null)
    try {
      if (!installed) {
        setWorking({ provider: p, line: 'Downloading…' })
        const res = await window.cove.installAgent(p, (line) => {
          const last = line.trim().split('\n').filter(Boolean).pop()
          if (last) setWorking({ provider: p, line: `Installing… ${last.slice(0, 80)}` })
        })
        if (!res.ok) {
          setWorkError({ provider: p, message: res.error || 'The install did not finish.' })
          return
        }
      }
      setWorking({ provider: p, line: 'Waiting for you to sign in…' })
      const res = await window.cove.signInAgent(p)
      if (!res.ok && !res.cancelled) setWorkError({ provider: p, message: res.error })
    } catch (e) {
      setWorkError({
        provider: p,
        message: e instanceof Error ? e.message : 'Something went wrong.'
      })
    } finally {
      setWorking(null)
      recheckAll()
    }
  }
  const startAdd = (p: AgentProvider): void => {
    setAdding(p)
    setName('')
    setToken('')
    setByToken(false)
    setError(null)
  }
  const failed = (e: unknown): void => {
    const why = String((e as Error)?.message ?? e).replace(
      /^Error invoking remote method '[^']*': (Error: )?/,
      ''
    )
    // Closing the window is an answer, not an error.
    setError(why === 'Cancelled.' ? null : why)
  }
  /** A token account of the same person, signed in fully: it takes the token's place. */
  const [upgrading, setUpgrading] = useState<string | null>(null)
  const [upgradeError, setUpgradeError] = useState<{ id: string; why: string } | null>(null)
  const signInFully = async (a: Account): Promise<void> => {
    setUpgrading(a.id)
    setUpgradeError(null)
    try {
      await window.cove.accountsAddClaudeLogin('', a.id)
      await refresh()
    } catch (e) {
      const why = String((e as Error)?.message ?? e).replace(
        /^Error invoking remote method '[^']*': (Error: )?/,
        ''
      )
      if (why !== 'Cancelled.') setUpgradeError({ id: a.id, why })
    } finally {
      setUpgrading(null)
    }
  }
  const reorder = async (p: AgentProvider, newIds: string[]): Promise<void> => {
    await window.cove.accountsReorder(p, newIds)
    await refresh()
  }
  const prioritizeFirst = async (p: AgentProvider, id: string): Promise<void> => {
    const currentList = list?.[p] ?? []
    const ids = currentList.map((a) => a.id)
    const newIds = [id, ...ids.filter((x) => x !== id)]
    await reorder(p, newIds)
  }
  const moveAccountOrder = async (
    p: AgentProvider,
    fromIndex: number,
    delta: number
  ): Promise<void> => {
    const currentList = list?.[p] ?? []
    const toIndex = fromIndex + delta
    if (toIndex < 0 || toIndex >= currentList.length) return
    const ids = currentList.map((a) => a.id)
    const [moved] = ids.splice(fromIndex, 1)
    ids.splice(toIndex, 0, moved)
    await reorder(p, ids)
  }
  const add = async (): Promise<void> => {
    if (!adding) return
    setError(null)
    try {
      if (adding === 'claude' && byToken) {
        await window.cove.accountsAddClaude(name, token)
      } else if (adding === 'claude') {
        setBusy('Finish signing in in the window…')
        await window.cove.accountsAddClaudeLogin(name)
      } else {
        setBusy('Finish signing in in your browser…')
        await window.cove.accountsAddCodex(name)
      }
      setAdding(null)
      await refresh()
    } catch (e) {
      failed(e)
    } finally {
      setBusy(null)
    }
  }
  const remove = async (id: string): Promise<void> => {
    await window.cove.accountsRemove(id)
    await refresh()
  }
  /** Both questions at once: is each agent installed and signed in, and as whom. */
  const recheckAll = (): void => {
    onRecheck()
    void refresh(true)
  }
  return (
    <div className="settings-accounts">
      {/* One card per agent: whether it is installed and signed in, and under
          that the accounts it can run on with how much of each is used. These
          were two lists — the agents, then further down the same agents again
          with their accounts — and a third of the page said things twice. */}
      {AGENT_PROVIDERS.map((p) => {
        const status = env?.[p]
        const pending = envChecking && !env
        const connected = !!status?.installed && !!status?.loggedIn
        const unknown = !status && !pending
        const state = pending
          ? 'checking'
          : unknown
            ? 'checking'
            : connected
              ? 'connected'
              : status?.installed
                ? 'signed-out'
                : 'missing'
        const copy = AGENT_COPY[p]
        return (
          <div key={p} className={`settings-agent settings-accounts-provider ${state}`}>
            <div className="settings-agent-head">
              <span className={`settings-agent-dot ${state}`} aria-hidden />
              <strong>{PROVIDER_PRODUCT[p]}</strong>
              <span className="settings-agent-version">
                {status?.installed ? `Version ${status.version}` : ''}
              </span>
              <span className="settings-agent-state">
                {pending
                  ? 'Checking…'
                  : unknown
                    ? 'Not checked yet'
                    : connected
                      ? 'Connected'
                      : status?.installed
                        ? 'Not signed in'
                        : 'Not installed'}
              </span>
            </div>
            {!pending && !unknown && !status?.installed && (
              <>
                <div className="settings-agent-detail">
                  Not installed. Superagent installs it for you, then signs you in.
                </div>
                <div className="settings-agent-actions">
                  <button
                    className="settings-agent-btn"
                    onClick={() => void installOrSignIn(p, false)}
                    disabled={!!working}
                  >
                    {workError?.provider === p ? 'Retry' : 'Install'}
                  </button>
                  {working?.provider === p && (
                    <span className="settings-agent-hint">{working.line}</span>
                  )}
                </div>
              </>
            )}
            {workError?.provider === p && (
              <div role="alert" className="settings-agent-detail">
                {workError.message}
              </div>
            )}
            {status?.installed && !status.loggedIn && (
              <>
                <div className="settings-agent-detail">{copy.signIn}</div>
                <div className="settings-agent-actions">
                  <button
                    className="settings-agent-btn"
                    onClick={() => void installOrSignIn(p, true)}
                    disabled={!!working}
                  >
                    {workError?.provider === p ? 'Retry' : 'Sign in'}
                  </button>
                  <button
                    className="settings-agent-btn ghost"
                    onClick={recheckAll}
                    disabled={envChecking || checking}
                  >
                    Re-check
                  </button>
                  {working?.provider === p && (
                    <span className="settings-agent-hint">{working.line}</span>
                  )}
                </div>
              </>
            )}
            {/* Its accounts: there at once, while the agent itself is still
                being asked whether it is installed — that answer takes seconds,
                and the list does not depend on it. Gone only when there turns
                out to be no agent to run them. */}
            {(pending || unknown || status?.installed) && (list?.[p]?.length ?? 0) > 1 && (
              <div className="settings-accounts-order">
                {(list?.order ?? 'smart') === 'smart'
                  ? 'The numbers are your own order, used for ties and in Manual.'
                  : 'Used in this order, top first.'}
              </div>
            )}
            {(pending || unknown || status?.installed) && (
              <ul className="settings-accounts-list">
                {(list?.[p] ?? []).map((a, idx, all) => {
                  const many = all.length > 1
                  const chip = a.needsAuth
                    ? { kind: 'bad', text: 'Sign-in expired' }
                    : a.blockedReason
                      ? {
                          kind: 'bad',
                          text: `Access refused · retry ${resetLabel(a.limitedUntil ?? Date.now(), readAt)}`
                        }
                      : a.limitedUntil
                        ? { kind: 'warn', text: `Out until ${resetLabel(a.limitedUntil, readAt)}` }
                        : { kind: 'ok', text: 'Active' }
                  const items: MenuItem[] = [
                    ...(many && idx > 0
                      ? [{ label: 'Use first', onClick: () => void prioritizeFirst(p, a.id) }]
                      : []),
                    ...(many && idx > 0
                      ? [{ label: 'Move up', onClick: () => void moveAccountOrder(p, idx, -1) }]
                      : []),
                    ...(many && idx < all.length - 1
                      ? [{ label: 'Move down', onClick: () => void moveAccountOrder(p, idx, 1) }]
                      : []),
                    ...(a.kind !== 'login'
                      ? [
                          {
                            label: 'Remove account',
                            danger: true,
                            onClick: () => void remove(a.id)
                          }
                        ]
                      : [])
                  ]
                  return (
                    <li
                      key={a.id}
                      className={`settings-account ${a.limitedUntil ? 'limited' : ''} ${a.needsAuth ? 'needs-auth' : ''}`}
                    >
                      <div className="settings-account-top">
                        {many && (
                          <span
                            className={`settings-account-priority ${idx === 0 ? 'first' : ''}`}
                            title={
                              idx === 0
                                ? 'Used first for new chats'
                                : `Takes over when the accounts above it are out`
                            }
                          >
                            {idx + 1}
                          </span>
                        )}
                        <span className="settings-account-name" title={a.name}>
                          {a.name}
                        </span>
                        <span className={`settings-account-chip ${chip.kind}`}>
                          <i aria-hidden />
                          {chip.text}
                        </span>
                        <AccountMenu label={`More for ${a.name}`} items={items} />
                      </div>
                      {((a.detail && !/^checking/i.test(a.detail)) ||
                        a.needsAuth ||
                        a.blockedReason) && (
                        <span className="settings-account-detail" title={a.detail ?? undefined}>
                          {a.needsAuth
                            ? a.provider === 'antigravity'
                              ? `${a.needsAuth}. ${fixHint(a)}`
                              : a.needsAuth
                            : (a.blockedReason ?? a.detail)}
                        </span>
                      )}
                      {!a.needsAuth && a.usage && <AccountUsage key={a.usage.at} usage={a.usage} />}
                      {a.spend && <KeySpend spend={a.spend} />}
                      {a.needsAuth && a.provider !== 'antigravity' && (
                        <AccountSignInButton accountId={a.id} />
                      )}
                      {a.kind === 'token' && !a.needsAuth && (
                        <div className="settings-account-note">
                          <span>{TOKEN_NOTE}</span>
                          <button
                            className="settings-account-action strong"
                            disabled={!!upgrading}
                            onClick={() => void signInFully(a)}
                          >
                            {upgrading === a.id ? 'Finish in the window…' : 'Sign in fully'}
                          </button>
                          {upgradeError?.id === a.id && (
                            <p className="settings-accounts-error">{upgradeError.why}</p>
                          )}
                        </div>
                      )}
                      {p === 'claude' &&
                        (a.kind === 'login' || a.kind === 'config') &&
                        !a.needsAuth && <AccountConnectors accountId={a.id} />}
                    </li>
                  )
                })}
              </ul>
            )}
            {/* Antigravity keeps its sign-in in the keychain, one per machine:
                there is no second home or token to add an account with. */}
            {(pending || unknown || status?.installed) && adding !== p && p !== 'antigravity' && (
              <button className="settings-account-add" onClick={() => startAdd(p)}>
                Add account…
              </button>
            )}
            {adding === p && (
              <div className="settings-accounts-add">
                {p === 'claude' && byToken ? (
                  <p className="settings-agent-hint">
                    Paste an API key from console.anthropic.com (billed to its credits), or run{' '}
                    <code>claude setup-token</code> in Terminal, sign in with the other account,
                    and paste the token it prints.
                  </p>
                ) : p === 'claude' ? (
                  <p className="settings-agent-hint">
                    Sign in with the other Claude account in the window that opens.
                  </p>
                ) : (
                  <p className="settings-agent-hint">
                    Codex opens your browser to sign in; use the other account there.
                  </p>
                )}
                <input
                  className="settings-accounts-input"
                  placeholder={p === 'claude' && !byToken ? 'Name (optional)' : 'Name, e.g. Work'}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  autoFocus
                />
                {p === 'claude' && byToken && (
                  <input
                    className="settings-accounts-input"
                    placeholder="sk-ant-… key or sk-ant-oat01-… token"
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                    spellCheck={false}
                  />
                )}
                {error && <p className="settings-accounts-error">{error}</p>}
                <div className="settings-accounts-actions">
                  {p === 'claude' && (
                    <button
                      className="settings-account-action settings-accounts-other"
                      onClick={() => {
                        setByToken((t) => !t)
                        setError(null)
                      }}
                      disabled={!!busy}
                    >
                      {byToken ? 'Sign in instead' : 'Use an API key or token'}
                    </button>
                  )}
                  <button
                    className="settings-agent-btn ghost"
                    onClick={() => {
                      if (busy) window.cove.cancelAgentSignIn()
                      setAdding(null)
                    }}
                  >
                    Cancel
                  </button>
                  <button
                    className="settings-agent-btn"
                    onClick={() => void add()}
                    disabled={!!busy || (p === 'claude' && byToken && !token.trim())}
                  >
                    {busy ?? (p === 'claude' && byToken ? 'Add' : 'Sign in…')}
                  </button>
                </div>
              </div>
            )}
          </div>
        )
      })}
      <div className="settings-agents-foot">
        <button
          className="settings-agent-btn ghost"
          onClick={recheckAll}
          disabled={envChecking || checking}
        >
          {envChecking || checking ? 'Checking…' : 'Re-check'}
        </button>
        <span className="settings-agent-hint settings-agents-foot-note">
          Superagent has no AI of its own: it runs on the agents you already pay for. One is enough;
          a second account takes over when the first hits its limit.
        </span>
      </div>
      <GroupLabel>Accounts and limits</GroupLabel>
      <Row
        title="Account order"
        desc="Smart: the account that resets soonest goes first. Manual: your own order."
      >
        <div className="mode-switch" data-testid="account-order">
          {(['smart', 'manual'] as const).map((o) => (
            <button
              key={o}
              className={`mode-switch-btn ${(list?.order ?? 'smart') === o ? 'active' : ''}`}
              onClick={() => void setOrder(o)}
            >
              {o === 'smart' ? 'Smart' : 'Manual order'}
            </button>
          ))}
        </div>
      </Row>
      <span className="settings-group-note" data-testid="limit-auto-hint">
        When one runs out, the chat moves to the next account in line, whichever agent it belongs
        to, and carries on where it stopped.
      </span>
      <AccountPriority />
    </div>
  )
}

/**
 * One order across every agent's accounts: when one runs out the chat moves to
 * the next in it, whichever agent that is. Untouched, it is each agent's own
 * accounts in turn, Claude then Codex then Antigravity.
 */
function AccountPriority(): React.JSX.Element | null {
  const [state, setState] = useState<{ custom: boolean; list: Account[] } | null>(null)
  useEffect(() => {
    const load = (): void => void window.cove.accountsPriority?.().then(setState)
    load()
    return window.cove.onAccountsChanged?.(load)
  }, [])
  if (!state || state.list.length < 2) return null
  const ids = state.list.map((a) => a.id)
  const set = async (next: string[]): Promise<void> => {
    await window.cove.accountsSetPriority(next)
    setState(await window.cove.accountsPriority())
  }
  const move = (from: number, delta: number): void => {
    const to = from + delta
    if (to < 0 || to >= ids.length) return
    const next = [...ids]
    const [m] = next.splice(from, 1)
    next.splice(to, 0, m)
    void set(next)
  }
  return (
    <>
      {!state.custom && (
        <span className="settings-group-note">Now: each agent’s accounts in turn.</span>
      )}
      <ul className="settings-accounts-list settings-priority-list">
        {state.list.map((a, idx) => (
          <li
            key={a.id}
            className={`settings-account ${a.limitedUntil ? 'limited' : ''} ${a.needsAuth ? 'needs-auth' : ''}`}
          >
            <div className="settings-account-top">
              <span className={`settings-account-priority ${idx === 0 ? 'first' : ''}`}>
                {idx + 1}
              </span>
              <span className="settings-account-name">
                {PROVIDER_PRODUCT[a.provider]} · {a.name}
              </span>
              {a.needsAuth && <span className="settings-account-badge">Sign-in expired</span>}
              <div className="settings-account-reorder">
                <button
                  className="settings-account-move"
                  title="Move up"
                  aria-label={`Move ${a.name} up`}
                  disabled={idx === 0}
                  onClick={() => move(idx, -1)}
                >
                  ↑
                </button>
                <button
                  className="settings-account-move"
                  title="Move down"
                  aria-label={`Move ${a.name} down`}
                  disabled={idx === ids.length - 1}
                  onClick={() => move(idx, 1)}
                >
                  ↓
                </button>
              </div>
            </div>
          </li>
        ))}
      </ul>
      {state.custom && (
        <button className="settings-agent-btn ghost" onClick={() => void set([])}>
          Back to each agent in turn
        </button>
      )}
    </>
  )
}

/** Settings → Keyboard: the app's main shortcuts; Toggle sidebar can be rebound (main/sidebar-key.ts). */
function KeyboardSettings({
  appKey,
  onAppKey
}: {
  appKey: { hotkey: string; ok: boolean }
  onAppKey: (k: { hotkey: string; ok: boolean }) => void
}): React.JSX.Element {
  const { key, label } = useSidebarKey()
  const [recording, setRecording] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const isDefault = key === DEFAULT_SIDEBAR_KEY
  useEffect(() => {
    if (!recording) return
    const onKey = (e: KeyboardEvent): void => {
      if (['Meta', 'Control', 'Alt', 'Shift'].includes(e.key)) return
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') {
        setRecording(false)
        setNote(null)
        return
      }
      const acc = acceleratorFromEvent(e)
      if (!acc) {
        setNote('Hold ⌘ or ⌃ with a letter, number or punctuation key.')
        return
      }
      const clash = clashOf(acc)
      if (clash?.kind === 'system') {
        setNote(`${acceleratorLabel(acc)} belongs to macOS (${clash.who}). Try another.`)
        return
      }
      void window.cove.setSidebarKey(acc).then(() => {
        setRecording(false)
        setNote(
          clash?.kind === 'app'
            ? `${acceleratorLabel(acc)} is also "${clash.who}" in Superagent. Both will fire.`
            : clash
              ? `${acceleratorLabel(acc)} is a common hotkey of ${clash.who}, which may take it first.`
              : null
        )
      })
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [recording])
  return (
    <section className="settings-section">
      <GroupLabel>Shortcuts</GroupLabel>
      <Row
        title="Toggle sidebar"
        desc={
          note ??
          'Click, then press the keys you want. ⌘\\ keeps working. If the key does nothing, another app (1Password, say) owns it: pick another.'
        }
      >
        <div className="kbd-row">
          <button
            className={`settings-agent-btn ${recording ? '' : 'ghost'}`}
            aria-label="Shortcut for Toggle sidebar"
            onClick={() => {
              setNote(null)
              setRecording((r) => !r)
            }}
          >
            {recording ? 'Press keys… (Esc cancels)' : label}
          </button>
          {!isDefault && (
            <button
              className="settings-agent-btn ghost"
              onClick={() => {
                setNote(null)
                setRecording(false)
                void window.cove.setSidebarKey(null)
              }}
            >
              Reset
            </button>
          )}
        </div>
      </Row>
      <Row
        title="Bring Superagent forward"
        desc={
          appKey.ok
            ? 'From any app: brings this window forward; press again to go back.'
            : `${appHotkeyLabel(appKey.hotkey)} is already used by another app, so it does nothing here. Pick another.`
        }
      >
        <select
          className={`settings-select ${appKey.ok ? '' : 'warn'}`}
          aria-label="Shortcut that brings Superagent forward"
          value={appKey.hotkey}
          onChange={(e) => void window.cove.setAppHotkey(e.target.value).then(onAppKey)}
        >
          {APP_HOTKEYS.map((h) => (
            <option key={h.accelerator} value={h.accelerator}>
              {h.label}
            </option>
          ))}
          <option value={NO_APP_HOTKEY}>None</option>
        </select>
      </Row>
      <DictationSettings />
      <GroupLabel>All shortcuts</GroupLabel>
      <Row title="Every shortcut" desc="One list of all of them, any time.">
        <button
          className="settings-agent-btn ghost"
          data-testid="settings-all-shortcuts"
          onClick={() => window.dispatchEvent(new CustomEvent('cove:show-shortcuts'))}
        >
          Show (⌘/)
        </button>
      </Row>
    </section>
  )
}

function Row({
  title,
  desc,
  stacked,
  children
}: {
  title: string
  desc: string
  /** The control goes under the words, at full width: for one too big to sit beside them. */
  stacked?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className={`settings-row${stacked ? ' stacked' : ''}`}>
      <div className="settings-label">
        <strong>{title}</strong>
        <span>{desc}</span>
      </div>
      {children}
    </div>
  )
}

/**
 * Keep the agents' CLIs up to date (main/cli-updater.ts): Claude Code, Antigravity
 * and Codex. The model picker is the CLI's own list, so a new model reaches the
 * user once the CLI is new enough.
 */
const CLI_NAMES = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' } as const

/**
 * Settings → General → Browser (shared/link-open.ts): where clicked links open, and which browser
 * a new conversation's agent starts on. Both default to the Superagent browser, for existing users
 * too (nothing stored = the default). Kept in localStorage, mirrored to kv for main.
 */
function BrowserSettings(): React.JSX.Element {
  const [links, setLinks] = useState<LinkTarget>(() =>
    linkTargetOf(localStorage.getItem(LINK_TARGET_KEY))
  )
  const [agents, setAgents] = useState<AgentBrowser>(() =>
    agentBrowserOf(localStorage.getItem(AGENT_BROWSER_KEY))
  )
  const pickLinks = (v: LinkTarget): void => {
    localStorage.setItem(LINK_TARGET_KEY, v)
    setLinks(v)
  }
  const pickAgents = (v: AgentBrowser): void => {
    localStorage.setItem(AGENT_BROWSER_KEY, v)
    setAgents(v)
  }
  return (
    <>
      <GroupLabel>Browser</GroupLabel>
      <Row
        title="Open links in"
        desc="Links in chats and reports. ⌘-click opens one in your default browser."
      >
        <div className="mode-switch" role="radiogroup" aria-label="Open links in">
          {(
            [
              ['pane', 'Superagent browser'],
              ['system', 'System browser']
            ] as const
          ).map(([v, label]) => (
            <button
              key={v}
              role="radio"
              aria-checked={links === v}
              data-testid={`link-target-${v}`}
              className={`mode-switch-btn ${links === v ? 'active' : ''}`}
              onClick={() => pickLinks(v)}
            >
              {label}
            </button>
          ))}
        </div>
      </Row>
      <Row
        title="Agents use"
        desc={
          agents === 'builtin'
            ? "New chats browse in Superagent's pane. An agent moves to your browser itself when a site needs your sign-in."
            : 'New chats browse in your own Brave, Chrome or Edge, with a Superagent profile of its own.'
        }
      >
        <div className="mode-switch" role="radiogroup" aria-label="Agents use">
          {(
            [
              ['builtin', 'Superagent browser'],
              ['yours', 'My browser']
            ] as const
          ).map(([v, label]) => (
            <button
              key={v}
              role="radio"
              aria-checked={agents === v}
              data-testid={`agent-browser-${v}`}
              className={`mode-switch-btn ${agents === v ? 'active' : ''}`}
              onClick={() => pickAgents(v)}
            >
              {label}
            </button>
          ))}
        </div>
      </Row>
    </>
  )
}

function ClaudeCodeUpdates(): React.JSX.Element {
  const [on, setOn] = useState(localStorage.getItem('cove.cliAutoUpdate') !== '0')
  const [all, setAll] = useState<Awaited<ReturnType<typeof window.cove.cliStatusAll>> | null>(null)
  const [checking, setChecking] = useState(false)
  useEffect(() => {
    void window.cove.cliStatusAll?.().then(setAll)
  }, [])
  const toggle = (v: boolean): void => {
    localStorage.setItem('cove.cliAutoUpdate', v ? '1' : '0')
    setOn(v)
  }
  const checkNow = async (): Promise<void> => {
    setChecking(true)
    try {
      setAll(await window.cove.cliUpdateAllNow())
    } finally {
      setChecking(false)
    }
  }
  const lines = (Object.keys(CLI_NAMES) as (keyof typeof CLI_NAMES)[])
    .map((k) => {
      const i = all?.[k]
      if (!i || !i.version) return null
      return `${CLI_NAMES[k]} ${i.version}${i.updatedFrom ? ` (updated from ${i.updatedFrom})` : ''}${
        i.skipped ? ` — ${i.skipped}` : ''
      }${i.error ? ` — ${i.error}` : ''}`
    })
    .filter(Boolean)
  return (
    <>
      <GroupLabel>Agent updates</GroupLabel>
      <Row
        title="Update the agents automatically"
        desc={`${lines.length ? lines.join(' · ') + '. ' : ''}Checked every 12 hours, so new models show up in the picker. Open chats keep the version they started with.`}
      >
        <button className="settings-cli-check" disabled={checking} onClick={() => void checkNow()}>
          {checking ? 'Checking…' : 'Check now'}
        </button>
        <Toggle checked={on} onChange={toggle} />
      </Row>
    </>
  )
}

/**
 * Favorites in the sidebar (shared/favorites.ts): whether the chats you worked
 * in are added each day, and when an added one that sits untouched goes again.
 * Per Mac in localStorage, mirrored to main's kv where the sweep reads it; a
 * change is applied at once (a shorter keep prunes now).
 */
function FavoritesSettings(): React.JSX.Element {
  const [auto, setAuto] = useState(() => favAutoOn(localStorage.getItem(FAV_AUTO_KEY)))
  const [keep, setKeep] = useState(() => favKeepDays(localStorage.getItem(FAV_KEEP_KEY)))
  const apply = (): void => {
    // The mirror into kv is a send; the sweep is an invoke on the same channel
    // order, so it reads the new value.
    void window.cove.favoritesSweep()
  }
  return (
    <>
      <GroupLabel>Favorites</GroupLabel>
      <Row
        title="Add the chats you work in"
        desc="Each morning, chats you wrote in the day before are added to Favorites."
      >
        <Toggle
          checked={auto}
          onChange={() => {
            const v = !auto
            localStorage.setItem(FAV_AUTO_KEY, v ? '1' : '0')
            setAuto(v)
            apply()
          }}
        />
      </Row>
      <Row
        title="Remove added chats"
        desc={
          keep === 0
            ? 'Added chats stay until you take them out.'
            : `An added chat you have not used for ${keep} days leaves Favorites. Starred chats stay.`
        }
      >
        <select
          className="settings-select"
          aria-label="Remove added favorites"
          data-testid="settings-favorites-keep"
          value={keep}
          onChange={(e) => {
            const v = Number(e.target.value)
            localStorage.setItem(FAV_KEEP_KEY, String(v))
            setKeep(v)
            apply()
          }}
        >
          {FAV_KEEP_CHOICES.map((d) => (
            <option key={d} value={d}>
              {d === 0 ? 'Never' : `After ${d} days untouched`}
            </option>
          ))}
        </select>
      </Row>
    </>
  )
}

/**
 * Idle agents go to sleep (shared/agent-sleep.ts): the minutes, per Mac in localStorage (mirrored
 * to main's kv, which the sleeper in companion/reaper.ts reads on every tick).
 */
function AgentSleep(): React.JSX.Element {
  const [min, setMin] = useState(() => sleepMinutes(localStorage.getItem(SLEEP_KEY)))
  const pick = (v: number): void => {
    localStorage.setItem(SLEEP_KEY, String(v))
    setMin(v)
  }
  return (
    <>
      <GroupLabel>Agent memory</GroupLabel>
      <Row
        title="Put idle agents to sleep"
        desc={
          min === 0
            ? 'Every agent keeps running until it is closed, about 300 MB each.'
            : `An agent idle for ${sleepLabel(min)} stops its process and frees about 300 MB. Its conversation and files are kept; the next message wakes it. Never while it works, waits for you or is open.`
        }
      >
        <select
          className="settings-select"
          aria-label="Put idle agents to sleep after"
          data-testid="settings-agent-sleep"
          value={min}
          onChange={(e) => pick(Number(e.target.value))}
        >
          {SLEEP_CHOICES_MIN.map((m) => (
            <option key={m} value={m}>
              {m === 0 ? 'Never' : `After ${sleepLabel(m)}`}
            </option>
          ))}
        </select>
      </Row>
    </>
  )
}

/**
 * Dictation (lib/dictation.ts): the cleanup pass and the start/stop sounds,
 * both per Mac in localStorage, both on unless turned off.
 */
function DictationSettings(): React.JSX.Element {
  const [cleanup, setCleanup] = useState(() => localStorage.getItem(CLEANUP_KEY) !== '0')
  const [sounds, setSounds] = useState(() => localStorage.getItem(SOUNDS_KEY) !== '0')
  return (
    <>
      <GroupLabel>Dictation</GroupLabel>
      <Row
        title="Clean up what I say"
        desc={
          cleanup
            ? 'Hold ⌥Space or the microphone and speak. Your voice becomes text on this Mac; Claude Haiku then tidies the text (no "um", punctuation, names spelled right). Only the text goes, never the audio.'
            : 'Off: your voice becomes text on this Mac and nothing leaves it. Words go in as heard.'
        }
      >
        <Toggle
          checked={cleanup}
          onChange={(v) => {
            localStorage.setItem(CLEANUP_KEY, v ? '1' : '0')
            setCleanup(v)
          }}
        />
      </Row>
      <Row title="Dictation sounds" desc="A soft tone when listening starts and stops.">
        <Toggle
          checked={sounds}
          onChange={(v) => {
            localStorage.setItem(SOUNDS_KEY, v ? '1' : '0')
            setSounds(v)
            if (v) void cue('start')
          }}
        />
      </Row>
    </>
  )
}

/**
 * "Answers: Off / Obvious" per Conductor (2026-12-21, "lets do it per conductor please"): the switch itself
 * is the pill in each Conductor's composer bar beside Routing; this is the overview of all of them. Off
 * by default: every question an agent asks comes to the person (main/self-answer-setting.ts).
 */
function ConductorSelfAnswerSetting(): React.JSX.Element {
  const [list, setList] = useState<{ workspaceId: string; name: string; on: boolean }[] | null>(null)
  useEffect(() => {
    let alive = true
    void window.cove.conductorOverview().then(async (rows) => {
      const withOn = await Promise.all(
        rows.map(async (r) => ({
          workspaceId: r.workspaceId,
          name: r.name,
          on: (await window.cove.conductorSelfAnswerGet?.(r.workspaceId)) === true
        }))
      )
      if (alive) setList(withOn)
    })
    return () => {
      alive = false
    }
  }, [])
  if (!list?.length) return <></>
  return (
    <>
      <GroupLabel>Questions from agents</GroupLabel>
      <p className="settings-group-note">
        One switch per Conductor, also in the settings under its message box as Answers. Off: every question an agent
        asks comes to you. Obvious: the Conductor answers the obvious, low-risk ones itself and tells
        you each in one line; never releases, deploys, merges, deleting, mail, tickets, payments,
        logins, settings or permissions.
      </p>
      {list.map((c) => (
        <Row
          key={c.workspaceId}
          title={c.name}
          desc={c.on ? 'Answers obvious questions for you.' : 'Every question comes to you.'}
        >
          <Toggle
            checked={c.on}
            onChange={(v) => {
              setList((l) => l?.map((x) => (x.workspaceId === c.workspaceId ? { ...x, on: v } : x)) ?? l)
              void window.cove.conductorSelfAnswerSet(c.workspaceId, v)
            }}
          />
        </Row>
      ))}
    </>
  )
}

/** The Conductor splits a project's CLAUDE.md / AGENTS.md when it grows past ~40 KB (shared/agent-notes.ts). */
function ConductorLeanNotesSetting(): React.JSX.Element {
  const [on, setOn] = useState<boolean | null>(null)
  useEffect(() => {
    void window.cove.conductorLeanNotesGet?.().then(setOn)
  }, [])
  if (on === null) return <></>
  return (
    <>
      <GroupLabel>Tokens</GroupLabel>
      <Row
        title="Keep instruction files lean"
        desc="When a project's CLAUDE.md or AGENTS.md grows past 40 KB, the Conductor has an agent split it into a short index plus topic files, word for word. Agents send that file with every request, so this saves tokens on every step. Files your colleagues also edit are asked about first."
      >
        <Toggle
          checked={on}
          onChange={(v) => {
            setOn(v)
            void window.cove.conductorLeanNotesSet(v)
          }}
        />
      </Row>
    </>
  )
}

/** Auto-allow agents' permission requests, one switch per Conductor (AutoAllow.tsx). */
function ConductorAutoAllowSettings(): React.JSX.Element {
  const [list, setList] = useState<{ workspaceId: string; name: string }[] | null>(null)
  useEffect(() => {
    void window.cove
      .conductorOverview()
      .then((rows) => setList(rows.map((r) => ({ workspaceId: r.workspaceId, name: r.name }))))
  }, [])
  if (!list?.length) return <></>
  return (
    <>
      <GroupLabel>Auto-allow permission requests</GroupLabel>
      <p className="settings-group-note">
        One switch per Conductor: its agents' permission requests are allowed at once, each with a
        line in its chat. Computer use, saved logins and the phone remote still ask. A switch turns
        itself off when Superagent restarts, unless you tick Keep.
      </p>
      {list.map((c) => (
        <ConductorAutoAllowSetting key={c.workspaceId} workspaceId={c.workspaceId} name={c.name} />
      ))}
    </>
  )
}

function ConductorAutoAllowSetting({
  workspaceId,
  name
}: {
  workspaceId: string
  name: string
}): React.JSX.Element {
  const [st, set] = useAutoAllow(workspaceId)
  if (!st) return <></>
  return (
    <Row title={name} desc={st.on ? 'Allowing every request.' : 'Asks you each time.'}>
      <div className="aa-set-ctl">
        {st.on && (
          <label className="aa-keep-inline">
            <input
              type="checkbox"
              checked={st.keep}
              onChange={(e) => set(true, e.target.checked)}
            />
            Keep after restart
          </label>
        )}
        <Toggle checked={st.on} onChange={(v) => set(v)} />
      </div>
    </Row>
  )
}

/** Old finished Conductor agents: how long they stay (per Mac), and a preview before a manual clean-up. */
function ConductorCleanupSetting(): React.JSX.Element {
  const [days, setDays] = useState<number | null>(null)
  const [folders, setFolders] = useState<FolderChoice | null>(null)
  const [open, setOpen] = useState(false)
  const daysRef = useRef<HTMLDivElement>(null)
  const fview = useFoldersView()
  const ready = days !== null && folders !== null
  // "Change" on top of the agents list's Closed lands here.
  useEffect(() => {
    if (!ready || !takeSettingFocus('cleanup-days')) return
    // The rules above load on their own and push it down: look again until the page settles.
    const go = (): void => daysRef.current?.scrollIntoView({ block: 'center' })
    go()
    const timers = [200, 500, 1000].map((ms) => setTimeout(go, ms))
    return () => timers.forEach(clearTimeout)
  }, [ready])
  useEffect(() => {
    void window.cove.conductorCleanupView?.('').then((v) => setDays(v.days))
    void window.cove.conductorFolders?.().then((v) => setFolders(v.choice))
  }, [])
  if (days === null || folders === null) return <></>
  return (
    <>
      <Row
        title="Closed agents' folders"
        desc={
          (folders === 'off'
            ? "Off. A finished agent's folder stays on disk (often about 1 GB with its node_modules) until the agent is cleaned up."
            : 'When an agent is closed, its folder and branch are removed once nothing in them is unsaved, unmerged or in use. A Done agent keeps its folder so a follow-up starts warm.') +
          (fview
            ? ` Now: ${fview.count} agent folder${fview.count === 1 ? '' : 's'}${fview.count && fview.bytes ? `, ${fmtBytes(fview.bytes)}` : ''}.`
            : '')
        }
      >
        <FolderSelect
          value={folders}
          onChange={(c) => {
            setFolders(c)
            void window.cove.conductorFoldersSet(c)
          }}
        />
      </Row>
      <div ref={daysRef} />
      <Row
        title="Clean up old closed agents"
        desc={
          days === 0
            ? 'Off. Closed agents and their folders stay until you remove them. "Clean up now" still works.'
            : `Closed agents older than ${days} days lose their folder and record, only when nothing in them is unmerged or uncommitted. The Conductor keeps one line of history. Applies to every project.`
        }
      >
        <div className="aa-set-ctl">
          <button
            className="settings-cli-check"
            data-testid="cleanup-now"
            onClick={() => setOpen((v) => !v)}
          >
            {open ? 'Hide' : 'Clean up now…'}
          </button>
          <DaysSelect
            value={days}
            onChange={(d) => {
              setDays(d)
              void window.cove.conductorCleanupSetDays(d)
            }}
          />
        </div>
      </Row>
      {open && <FoldersPreview onClose={() => setOpen(false)} />}
      {open && <CleanupPreview days={days || 30} onClose={() => setOpen(false)} />}
    </>
  )
}

const KEEP_WORDS: Record<NonNullable<SimKeep>, string> = {
  running: 'running',
  held: 'in use by a conversation',
  kept: 'kept',
  stock: 'Apple’s own: kept',
  recent: 'used lately'
}

/**
 * The simulators on this Mac. Agents create them and never delete them, and each is
 * 2 to 14 GB. Cleared by hand from this list, or (switch on, the default) by
 * themselves once they are shut down, held by no conversation, not Apple's own, not
 * marked Keep, and three days unused. See main/sim-cleanup.ts.
 */
function SimulatorCleanup(): React.JSX.Element | null {
  const [st, setSt] = useState<SimCleanupState | null | undefined>(undefined)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const load = useCallback(async (): Promise<void> => {
    setSt(await window.cove.simCleanupState?.())
  }, [])
  useEffect(() => {
    void load()
  }, [load])
  const [hidden, setHidden] = useState<boolean | null>(null)
  const [guard, setGuard] = useState<boolean | null>(null)
  useEffect(() => {
    void window.cove.simCrashDialogsHidden?.().then(setHidden)
    void window.cove.simCrashGuard?.().then(setGuard)
  }, [])
  if (st === undefined) return null
  const guardRow = (
    <Row
      title="Stop simulators that crash in a loop"
      desc="A simulator that keeps crashing is restarted once; if it crashes again right away, Superagent shuts it down and tells you."
    >
      <Toggle
        checked={guard !== false}
        onChange={(v) => {
          setGuard(v)
          void window.cove.simSetCrashGuard(v).then(setGuard)
        }}
      />
    </Row>
  )
  const popups = (
    <Row
      title="Hide “quit unexpectedly” pop-ups"
      desc="Turns macOS's crash pop-ups off for every app on this Mac (the simulator crashes a lot on the macOS 27 beta). Crash reports are still kept."
    >
      <Toggle
        checked={!!hidden}
        onChange={(v) => {
          setHidden(v)
          void window.cove.simSetCrashDialogsHidden(v).then(setHidden)
        }}
      />
    </Row>
  )
  if (st === null || st.rows.length === 0)
    return (
      <>
        <GroupLabel>Simulators</GroupLabel>
        {guardRow}
        {popups}
      </>
    )
  const rows = st.rows
  const pickedBytes = rows.filter((r) => picked.has(r.udid)).reduce((n, r) => n + r.sizeBytes, 0)
  const now = Date.now()
  // What the automatic clean-up would delete now.
  const idleRows = rows.filter((r) => r.keep === null)
  const toggle = (udid: string): void =>
    setPicked((p) => {
      const n = new Set(p)
      if (n.has(udid)) n.delete(udid)
      else n.add(udid)
      return n
    })
  const remove = async (): Promise<void> => {
    if (!picked.size) return
    if (
      !window.confirm(
        `Delete ${picked.size} simulator${picked.size === 1 ? '' : 's'} (${sizeLabel(pickedBytes)})? Their apps and data go with them. They can be created again.`
      )
    )
      return
    setBusy(true)
    try {
      const r = await window.cove.simCleanupDelete(Array.from(picked))
      setNote(
        `Deleted ${r.deleted}, freed ${sizeLabel(r.freedBytes)}${r.skipped ? `; ${r.skipped} skipped (running or in use)` : ''}.`
      )
      setPicked(new Set())
      await load()
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <GroupLabel>Simulators</GroupLabel>
      <Row
        title="Clear out unused simulators"
        desc={`${rows.length} simulators here take ${sizeLabel(st.totalBytes)}. One nobody used for ${IDLE_DAYS} days is deleted every few hours. Apple's own devices, ones in use and ones you mark Keep stay.`}
      >
        <Toggle
          checked={st.auto}
          onChange={(v) => {
            setSt({ ...st, auto: v })
            void window.cove.simCleanupAuto(v)
          }}
        />
      </Row>
      {guardRow}
      {popups}
      <div className="settings-sim-list">
        {rows.map((r) => (
          <label
            key={r.udid}
            className={`settings-sim-row${r.removable ? '' : ' fixed'}`}
            title={r.udid}
          >
            <input
              type="checkbox"
              disabled={!r.removable || busy}
              checked={picked.has(r.udid)}
              onChange={() => toggle(r.udid)}
            />
            <span className="settings-sim-name">{r.name}</span>
            <span className="settings-sim-meta">
              {r.keep && r.keep !== 'recent'
                ? KEEP_WORDS[r.keep]
                : r.lastUsedAt
                  ? `used ${ago(r.lastUsedAt, now)}`
                  : 'never used'}
            </span>
            {r.removable && r.keep !== 'stock' && (
              <button
                className="settings-sim-keep"
                title={
                  r.keep === 'kept'
                    ? 'Let the clean-up delete it again'
                    : 'Never delete this one automatically'
                }
                onClick={(e) => {
                  e.preventDefault()
                  void window.cove.simCleanupKeep(r.udid, r.keep !== 'kept').then(load)
                }}
              >
                {r.keep === 'kept' ? 'Kept' : 'Keep'}
              </button>
            )}
            <span className="settings-sim-size">{sizeLabel(r.sizeBytes)}</span>
          </label>
        ))}
      </div>
      <div className="settings-sim-actions">
        <button
          className="settings-cli-check"
          disabled={busy || !idleRows.length}
          onClick={() => setPicked(new Set(idleRows.map((r) => r.udid)))}
        >
          Select the {idleRows.length} the clean-up would delete
        </button>
        <button
          className="settings-cli-check"
          disabled={busy || !picked.size}
          onClick={() => void remove()}
        >
          {picked.size ? `Delete ${picked.size} (${sizeLabel(pickedBytes)})` : 'Delete selected'}
        </button>
        {note && <span className="settings-sim-note">{note}</span>}
      </div>
    </>
  )
}

function Toggle({
  checked,
  onChange
}: {
  checked: boolean
  onChange: (v: boolean) => void
}): React.JSX.Element {
  return (
    <label className="switch">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="switch-slider" />
    </label>
  )
}

function fmtBytes(b: number): string {
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(1)} GB`
  if (b >= 1024 ** 2) return `${Math.round(b / 1024 ** 2)} MB`
  if (b >= 1024) return `${Math.round(b / 1024)} KB`
  return `${b} B`
}

/** The last agent check, kept while Settings is closed so reopening it shows agents at once. */
let lastEnv: EnvStatus | null = null

/** Settings → Advanced → Disk: whether the clean-up agent runs by itself, asks first, or never. */
function CleanupAgentRow({ rulesOn }: { rulesOn: boolean }): React.JSX.Element {
  const [view] = useCleanup()
  return (
    <Row
      title="Clean-up agent"
      desc={
        rulesOn
          ? 'When space or memory runs short, or something large is new, a light agent looks for what the automatic clean-up cannot judge, at most once a day. It removes only what is made again by itself and asks you about everything else. With “Ask me first”, too, the wallpaper previews and logs of unused simulators are cleared without a question.'
          : 'Works after the automatic clean-up above, so it does nothing while that is off.'
      }
    >
      <select
        className="settings-select"
        aria-label="Clean-up agent"
        disabled={!rulesOn}
        value={view?.mode ?? ''}
        onChange={(e) => void window.cove.cleanupSetMode(e.target.value as 'auto' | 'ask' | 'off')}
      >
        {view?.mode == null && <option value="">Not chosen yet</option>}
        <option value="auto">Automatic</option>
        <option value="ask">Ask me first</option>
        <option value="off">Off</option>
      </select>
    </Row>
  )
}

/** Sections that are data to look at, not settings to read: they grow with the window (to
 *  ~1160px) and lay their sections side by side (2026-12-08, "we waste a lot of space"). */
const WIDE_SECTIONS: ReadonlySet<string> = new Set(['statistics'])

export function Settings({
  onClose,
  initialSection = 'general'
}: SettingsProps): React.JSX.Element {
  const theme = useStore((s) => s.theme)
  const accent = useStore((s) => s.accent)
  // 'default', one of the named colours, or any #rrggbb of your own.
  const [iconColour, setIconColour] = useState<string>(
    () => localStorage.getItem('cove.iconColour') || 'default'
  )
  const [iconPhoto, setIconPhoto] = useState(() => !!localStorage.getItem('cove.iconPhoto'))
  /** A small picture of the icon as it is, for the swatch that stands for it. */
  const [iconThumbUrl, setIconThumbUrl] = useState(() => localStorage.getItem('cove.iconThumb'))
  /** The picture being placed, while the editor is open. */
  const [placing, setPlacing] = useState<{
    image: HTMLImageElement
    url: string
    place: IconPlace
  } | null>(null)
  const iconFileRef = useRef<HTMLInputElement>(null)
  const [accentCustom, setAccentCustom] = useState(() => localStorage.getItem('cove.accentCustom'))

  /** A colour replaces the dark of the icon; the white square stays. */
  const chooseIconColour = async (a: string): Promise<void> => {
    for (const k of ['cove.iconPhoto', 'cove.iconPlace', 'cove.iconThumb'])
      localStorage.removeItem(k)
    localStorage.setItem('cove.iconColour', a)
    setIconPhoto(false)
    setIconThumbUrl(null)
    setIconColour(a)
    const { renderAppIcon, iconThumb } = await import('../app-icon')
    // 'default' means the shipped icon, so hand back nothing and let main
    // restore the real one rather than redrawing an imitation of it.
    const fill = iconFill(a)
    // The Default workspace wears the same icon.
    useStore.setState({ appIconPicture: fill ? iconThumb(fill) || null : null })
    const png = fill ? await renderAppIcon(fill) : null
    await window.cove.setAppIcon?.(png)
  }

  /** A picture was picked: open it in the editor. Nothing changes until "Use this icon". */
  const pickIconPhoto = async (file?: File): Promise<void> => {
    if (!file) return
    const { loadImage, loadImageUrl, shrinkForKeeping, CENTRED } = await import('../app-icon')
    try {
      // Kept small enough to store: it has to survive a restart.
      const url = shrinkForKeeping(await loadImage(file))
      if (!url) return
      setPlacing({ image: await loadImageUrl(url), url, place: CENTRED })
    } catch {
      // Not an image, or too large to decode — the icon simply does not change.
    }
  }

  /** The picture swatch: place the picture you have again, or pick one. */
  const openIconPhoto = async (): Promise<void> => {
    const url = localStorage.getItem('cove.iconPhoto')
    if (!url) return iconFileRef.current?.click()
    const { loadImageUrl, clampPlace } = await import('../app-icon')
    try {
      let place: unknown = null
      try {
        place = JSON.parse(localStorage.getItem('cove.iconPlace') ?? 'null')
      } catch {
        // an unreadable placement is just "centred"
      }
      setPlacing({ image: await loadImageUrl(url), url, place: clampPlace(place as IconPlace) })
    } catch {
      iconFileRef.current?.click()
    }
  }

  /** The picture goes where the dark was, as placed, with the white square on top. */
  const applyIconPhoto = async (place: IconPlace): Promise<void> => {
    if (!placing) return
    const { renderAppIcon, iconThumb } = await import('../app-icon')
    const png = await renderAppIcon(placing.image, place)
    if (!png) return
    const thumb = iconThumb(placing.image, place)
    try {
      localStorage.setItem('cove.iconPhoto', placing.url)
      localStorage.setItem('cove.iconPlace', JSON.stringify(place))
      localStorage.setItem('cove.iconThumb', thumb)
      localStorage.removeItem('cove.iconColour')
    } catch {
      // Out of room to keep it: it still applies now, and is gone on restart.
    }
    setIconPhoto(true)
    setIconThumbUrl(thumb)
    useStore.setState({ appIconPicture: thumb || null })
    setPlacing(null)
    await window.cove.setAppIcon?.(png)
  }
  // Keep working with the lid closed: off unless turned on; the main process
  // owns it, since it is a system setting that needs an administrator.
  // The floating dot (main/dot.ts): on unless turned off.
  // The Dot and computer use are beta-only: a stable build shows none of this group.
  const [dotAvail, setDotAvail] = useState(false)
  useEffect(() => {
    void window.cove.dotAvailable?.().then((on) => setDotAvail(!!on))
  }, [])
  const [dotOn, setDotOn] = useState(true)
  useEffect(() => {
    void window.cove.dotEnabled?.().then((on) => setDotOn(!!on))
  }, [])
  const [dotKey, setDotKey] = useState<{ hotkey: string; ok: boolean }>({
    hotkey: DOT_HOTKEYS[0].accelerator,
    ok: true
  })
  useEffect(() => {
    void window.cove.dotHotkey?.().then(setDotKey)
    return window.cove.onDotHotkey?.(setDotKey)
  }, [])
  const [talkKey, setTalkKey] = useState<{ hotkey: string; ok: boolean }>({
    hotkey: TALK_HOTKEYS[0].accelerator,
    ok: true
  })
  useEffect(() => {
    void window.cove.talkHotkey?.().then(setTalkKey)
    return window.cove.onTalkHotkey?.(setTalkKey)
  }, [])
  const [appKey, setAppKey] = useState<{ hotkey: string; ok: boolean }>({
    hotkey: APP_HOTKEYS[0].accelerator,
    ok: true
  })
  useEffect(() => {
    void window.cove.appHotkey?.().then(setAppKey)
    return window.cove.onAppHotkey?.(setAppKey)
  }, [])
  const toggleDot = async (on: boolean): Promise<void> => {
    setDotOn(on)
    setDotOn(await window.cove.setDotEnabled(on))
  }
  // Opened from the menu bar's right-click menu: land on this group.
  const dotGroupRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const go = (): void => {
      if (sessionStorage.getItem('cove.settingsScrollTo') !== 'dot') return
      dotGroupRef.current?.scrollIntoView({ block: 'start' })
    }
    go()
    const timers = [150, 500, 1000].map((ms) => setTimeout(go, ms))
    const on = (): void => go()
    window.addEventListener('cove:settings-scroll', on)
    return () => {
      timers.forEach(clearTimeout)
      window.removeEventListener('cove:settings-scroll', on)
      sessionStorage.removeItem('cove.settingsScrollTo')
    }
  }, [])
  // Computer use (main/computer-use.ts): off unless turned on, and then it
  // needs two permissions only macOS can give.
  const [computer, setComputer] = useState<ComputerStatus>({
    supported: true,
    enabled: false,
    screen: false,
    accessibility: false,
    helper: true
  })
  useEffect(() => {
    void window.cove.computerStatus?.().then(setComputer)
  }, [])
  // The permissions are granted in another app; notice when they have been.
  useEffect(() => {
    if (!computer.enabled || (computer.screen && computer.accessibility)) return
    const t = setInterval(() => void window.cove.computerStatus().then(setComputer), 2000)
    return () => clearInterval(t)
  }, [computer.enabled, computer.screen, computer.accessibility])
  // What agents have done with the Mac, shown on request.
  const [computerLog, setComputerLog] = useState<
    { at: number; chat: string; what: string; kind?: string }[] | null
  >(null)
  const toggleComputerLog = (): void => {
    if (computerLog) setComputerLog(null)
    else void window.cove.computerLog().then(setComputerLog)
  }
  const toggleComputer = async (on: boolean): Promise<void> => {
    setComputer((c) => ({ ...c, enabled: on }))
    setComputer(await window.cove.setComputerUse(on))
  }
  // What macOS reports as granted can lag behind what works (until a restart),
  // so there is a way to really try.
  const [computerCheck, setComputerCheck] = useState<Awaited<
    ReturnType<typeof window.cove.computerCheck>
  > | null>(null)
  const [computerChecking, setComputerChecking] = useState(false)
  const checkComputer = async (): Promise<void> => {
    setComputerChecking(true)
    setComputerCheck(await window.cove.computerCheck())
    setComputerChecking(false)
  }
  // Both permissions granted and never checked: do the check in place, so
  // the walk ends on "it works" (or what is missing) without another click.
  useEffect(() => {
    if (!computer.enabled || !computer.screen || !computer.accessibility) return
    if (computerCheck || computerChecking) return
    void checkComputer()
  }, [computer.enabled, computer.screen, computer.accessibility]) // eslint-disable-line react-hooks/exhaustive-deps
  const grantComputer = async (which: 'screen' | 'accessibility'): Promise<void> => {
    // macOS's own prompt the first time; its settings page in any case, since
    // after a refusal the prompt never comes back.
    setComputer(await window.cove.computerRequest(which))
    await window.cove.computerOpenSettings(which)
  }
  // "Also float on screen" and the spoken-replies mute (main/dot.ts, main/dot-speak.ts).
  const [dotFloat, setDotFloatOn] = useState(false)
  const [dotMuted, setDotMutedOn] = useState(false)
  // Dictate anywhere (beta): speak into any app, shaped for where you are writing.
  const [dictAny, setDictAny] = useState<{ on: boolean; registered: boolean; helper: boolean }>({
    on: false,
    registered: false,
    helper: true
  })
  useEffect(() => {
    void window.cove.dictateAnywhere?.().then((d) => d && setDictAny(d))
  }, [])
  const toggleDictAny = async (on: boolean): Promise<void> => {
    setDictAny((d) => ({ ...d, on }))
    const r = await window.cove.setDictateAnywhere?.(on)
    if (r?.ok) setDictAny((d) => ({ ...d, on: !!r.on, registered: !!r.registered }))
    else setDictAny((d) => ({ ...d, on: !on }))
  }
  useEffect(() => {
    void window.cove.dotFloat?.().then(setDotFloatOn)
    void window.cove.dotMuted?.().then(setDotMutedOn)
    const offF = window.cove.onDotFloat?.(setDotFloatOn)
    const offM = window.cove.onDotMuted?.(setDotMutedOn)
    const offE = window.cove.onDotEnabled?.((on) => {
      setDotOn(on)
      void window.cove.computerStatus?.().then(setComputer)
    })
    return () => {
      offF?.()
      offM?.()
      offE?.()
    }
  }, [])
  const toggleFloat = async (on: boolean): Promise<void> => {
    setDotFloatOn(on)
    setDotFloatOn(await window.cove.setDotFloat(on))
  }
  const toggleMuted = async (muted: boolean): Promise<void> => {
    setDotMutedOn(muted)
    setDotMutedOn(await window.cove.setDotMuted(muted))
  }
  // The one switch: on turns the Dot on and lets it use the Mac (then the
  // permission rows below walk Screen Recording, Accessibility and the check);
  // off turns Mac use off and leaves the menu-bar Dot as it is.
  const toggleDotMac = async (on: boolean): Promise<void> => {
    if (on && !dotOn) await toggleDot(true)
    await toggleComputer(on)
  }
  const [lidAwake, setLidAwakeState] = useState(false)
  const [lidAwakeError, setLidAwakeError] = useState('')
  const [hasLid, setHasLid] = useState(true)
  const [batteryFloor, setBatteryFloorState] = useState(20)
  useEffect(() => {
    void window.cove.lidAwake?.().then((on) => setLidAwakeState(!!on))
    void window.cove.hasLid?.().then((yes) => setHasLid(yes !== false))
    void window.cove.batteryFloor?.().then((f) => setBatteryFloorState(f))
  }, [])
  const toggleLidAwake = async (on: boolean): Promise<void> => {
    setLidAwakeError('')
    // Shown at once; put back if macOS says no or the password is cancelled.
    setLidAwakeState(on)
    const res = await window.cove.setLidAwake(on)
    if (res.ok) setLidAwakeState(res.enabled)
    else {
      setLidAwakeState(!on)
      setLidAwakeError(res.error)
    }
  }
  // Automatic clean-up of build junk (Xcode DerivedData and the like): on unless switched off.
  const [diskClean, setDiskClean] = useState<{
    enabled: boolean
    free?: number
    total?: number
    totalFreed?: number
    rescue?: { bytes: number; copies: number; at: number } | null
    kept?: {
      path: string
      project: string
      title: string
      ticket: number | null
      reason: 'unsaved' | 'unmerged'
    }[]
    last: { at: number; bytes: number; items: number; why: string } | null
  }>({ enabled: true, last: null })
  const [diskCleaning, setDiskCleaning] = useState(false)
  const [diskCleanMsg, setDiskCleanMsg] = useState('')
  const [diskMeasuring, setDiskMeasuring] = useState(false)
  useEffect(() => {
    void window.cove.diskAutoClean?.().then((d) => d && setDiskClean(d))
    const offRescue = window.cove.onDiskRescueSize?.((rescue) =>
      setDiskClean((d) => ({ ...d, rescue }))
    )
    const offSwept = window.cove.onDiskSwept?.((last) => setDiskClean((d) => ({ ...d, last })))
    return () => {
      offRescue?.()
      offSwept?.()
    }
  }, [])
  const diskMeasured = useCallback(() => setDiskMeasuring(false), [])
  const toggleDiskClean = (on: boolean): void => {
    setDiskClean((d) => ({ ...d, enabled: on }))
    void window.cove.setDiskAutoClean(on)
  }
  const cleanDiskNow = async (): Promise<void> => {
    setDiskCleaning(true)
    setDiskCleanMsg('')
    const res = await window.cove.diskCleanNow()
    setDiskCleaning(false)
    setDiskMeasuring(res.measuring === true)
    // What it kept may have changed (a folder cleaned, a new one with work).
    void window.cove.diskAutoClean?.().then((d) => d && setDiskClean(d))
    if (res.skipped) setDiskCleanMsg('Nothing to clean right now (or a build is running).')
    else if (res.note) setDiskCleanMsg(`Just freed ${fmtBytes(res.note.bytes)}.`)
  }
  const setAccent = useStore((s) => s.setAccent)
  const setTheme = useStore((s) => s.setTheme)
  const permissionMode = useStore((s) => s.permissionMode)
  const setPermissionMode = useStore((s) => s.setPermissionMode)
  const [section, setSection] = useState<SectionId>(initialSection)
  // Asked for a section while already open (the palette's "Statistics"):
  // go there rather than stay where the page was.
  const [askedFor, setAskedFor] = useState(initialSection)
  if (askedFor !== initialSection) {
    setAskedFor(initialSection)
    setSection(initialSection)
  }
  const [query, setQuery] = useState('')
  const shown = query.trim() ? matchSections(query) : SECTIONS.map((s) => s.id)
  const goTo = (id: SectionId): void => {
    setSection(id)
    // Probe on the way in, not on mount: the sign-in check costs a real (tiny)
    // call on Claude's side, and Settings usually opens for something else.
    if (id === 'agents' && !env && !envChecking) checkAgents()
  }
  // Skills belong to a project (or to all): the one you are in.
  const skillsProject = useStore((s) => {
    const id = s.activeWorkspaceId
    return id ? s.tree.flatMap((g) => g.workspaces).find((w) => w.id === id) : undefined
  })
  const [diagCopied, setDiagCopied] = useState(false)
  // "Superagent is using X% CPU": the CPU every few seconds while the window can be seen. The agent
  // folders' size (du walks gigabytes) is only measured when the person clicks Calculate.
  const [usage, setUsage] = useState<{ cpu: number } | null>(null)
  const [folders, setFolders] = useState<
    { state: 'idle' } | { state: 'busy' } | { state: 'done'; bytes: number | null; off: boolean }
  >({ state: 'idle' })
  const calcFolders = (): void => {
    setFolders({ state: 'busy' })
    void window.cove.perfFolders?.().then(
      (r) => setFolders({ state: 'done', bytes: r.bytes, off: r.disabled }),
      () => setFolders({ state: 'done', bytes: null, off: false })
    )
  }
  const [gov, setGov] = useState<import('../../../shared/heavy-jobs').GovernorSettings | null>(null)
  const [cores, setCores] = useState(0)
  useEffect(() => {
    if (section !== 'advanced') return
    let alive = true
    void window.cove.governorSettings?.().then((g) => alive && setGov(g))
    void window.cove.governorLoad?.().then((m) => alive && setCores(m.cores))
    const cpu = (): void => {
      void window.cove.perfUsage?.().then((u) => alive && setUsage({ cpu: u.cpu }))
    }
    cpu()
    const stop = visiblePoll(cpu, 3000)
    return () => {
      alive = false
      stop()
    }
  }, [section])
  /** Measured on entering Advanced, not on every render — du walks gigabytes. */
  const [storage, setStorage] = useState<{ key: string; label: string; bytes: number }[] | null>(
    null
  )
  useEffect(() => {
    if (section !== 'advanced' || storage !== null) return
    void window.cove.storageUsage?.().then((s) => setStorage(s ?? []))
  }, [section, storage])
  // Compacting the conversation stores: how much it gives back, and what the last one did.
  const [space, setSpace] = useState<{ file: string; bytes: number; freeBytes: number }[] | null>(
    null
  )
  const [compactDone, setCompactDone] = useState<{
    before: number
    after: number
    failed?: string
  } | null>(null)
  useEffect(() => {
    if (section !== 'advanced' || space !== null) return
    void window.cove.storageSpace?.().then((s) => setSpace(s ?? []))
    void window.cove.storageCompactResult?.().then((r) => r && setCompactDone(r))
  }, [section, space])
  // What the automatic cleanup of agents' copies of the stores freed (main/store-copy-cleanup.ts).
  const [copiesFreed, setCopiesFreed] = useState<{
    last: {
      at: number
      copies: number
      bytes: number
      derivedFolders: number
      derivedBytes: number
    } | null
    total: number
  } | null>(null)
  useEffect(() => {
    if (section !== 'advanced') return
    void window.cove.storageStoreCopies?.().then((r) => r && setCopiesFreed(r))
  }, [section])
  const reclaimable = (space ?? []).reduce((n, s) => n + s.freeBytes, 0)
  const [clearing, setClearing] = useState(false)
  const clearCaches = async (): Promise<void> => {
    setClearing(true)
    try {
      await window.cove.clearBrowserCaches?.()
    } finally {
      setClearing(false)
      // Null re-arms the measuring effect, so the numbers show what was freed.
      setStorage(null)
    }
  }
  // Conversations, broken down by project — collapsed by default (it's a
  // second SQL query on top of storageUsage's own, no need to run it until
  // someone actually wants to see it).
  const [showByProject, setShowByProject] = useState(false)
  const [byProject, setByProject] = useState<
    { workspaceId: string; name: string; bytes: number; chatCount: number }[] | null
  >(null)
  useEffect(() => {
    if (!showByProject || byProject !== null) return
    void window.cove.storageByProject?.().then((p) => setByProject(p ?? []))
  }, [showByProject, byProject])
  const [clearingProject, setClearingProject] = useState<string | null>(null)
  const clearProject = async (workspaceId: string, name: string): Promise<void> => {
    if (
      !window.confirm(
        `Clear every chat in "${name}"?\n\nTranscripts are wiped and each conversation starts fresh — the project, its files and its chats' titles are untouched. This can't be undone.`
      )
    )
      return
    setClearingProject(workspaceId)
    try {
      await window.cove.clearWorkspaceChats?.(workspaceId)
    } finally {
      setClearingProject(null)
      setByProject(null)
      setStorage(null)
    }
  }
  const [devMode, setDevMode] = useState(localStorage.getItem('cove.devMode') === '1')
  const [notifyDone, setNotifyDone] = useState(localStorage.getItem('cove.notifyDone') !== '0')
  const [notifyNeedsYou, setNotifyNeedsYou] = useState(
    localStorage.getItem('cove.notifyNeedsYou') !== '0'
  )
  const toggleNotifyDone = (v: boolean): void => {
    localStorage.setItem('cove.notifyDone', v ? '1' : '0')
    setNotifyDone(v)
    window.cove.setNotifyPrefs({ done: v })
  }
  const toggleNotifyNeedsYou = (v: boolean): void => {
    localStorage.setItem('cove.notifyNeedsYou', v ? '1' : '0')
    setNotifyNeedsYou(v)
    window.cove.setNotifyPrefs({ needsYou: v })
  }
  // Which agents are connected — installed AND signed in. Fetched when the
  // Agents section is opened rather than on mount: the sign-in probe costs a
  // real (tiny) call on Claude's side, and Settings usually opens for something
  // else entirely.
  const [env, setEnv] = useState<EnvStatus | null>(lastEnv)
  const [envChecking, setEnvChecking] = useState(false)
  const provider = useStore((s) => s.provider)
  const setProvider = useStore((s) => s.setProvider)
  const checkAgents = (): void => {
    setEnvChecking(true)
    // A slow probe (a sign-in check can take half a minute) must not leave "Checking…" on every
    // agent: after 6 s the label gives way to "Not checked yet" with Re-check, and the answer
    // still fills in when it arrives. The last answer is kept, so reopening shows it at once.
    const slow = setTimeout(() => setEnvChecking(false), 6_000)
    window.cove
      .envDetect()
      .then((e) => {
        lastEnv = e as EnvStatus
        setEnv(e as EnvStatus)
      })
      .finally(() => {
        clearTimeout(slow)
        setEnvChecking(false)
      })
  }
  const [version, setVersion] = useState<string | null>(null)
  const [betaUpdates, setBetaUpdates] = useState(false)
  const [appVersion, setAppVersion] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const [updateMsg, setUpdateMsg] = useState<string | null>(null)
  const progress = useStore((s) => s.updateProgress)
  const updateError = useStore((s) => s.updateError)

  const checkUpdates = async (): Promise<void> => {
    setChecking(true)
    setUpdateMsg(null)
    const r = await window.cove.updateCheck()
    setChecking(false)
    if (r.error) setUpdateMsg(r.error)
    else {
      useStore.setState({ updateError: null })
      if (r.latest && r.latest !== r.current)
        setUpdateMsg(`${r.latest} is downloading — you'll get a restart prompt when it's ready.`)
      else setUpdateMsg(`You're on the latest version.`)
    }
  }

  useEffect(() => {
    // Both agents' versions, so About shows what is actually on this machine.
    window.cove.envVersion().then((e) =>
      setVersion(
        AGENT_PROVIDERS.filter((p) => e[p].installed)
          .map((p) => `${PROVIDER_PRODUCT[p]} ${e[p].version}`)
          .join(' · ')
      )
    )
    window.cove.appVersion().then(setAppVersion)
    window.cove.updateGetBeta?.().then((v) => setBetaUpdates(!!v))
  }, [])

  const toggleBeta = (v: boolean): void => {
    setBetaUpdates(v)
    void window.cove.updateSetBeta?.(v)
    setUpdateMsg(
      v
        ? 'Beta updates on — checking for the newest beta.'
        : 'Beta updates off — you’ll stay on stable releases.'
    )
  }

  // Escape closes the page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  // Irreversible, so a plain-words confirm first. The window's own memory
  // (localStorage) goes too; main wipes the rest and restarts the app.
  const resetApp = async (): Promise<void> => {
    const ok = window.confirm(
      'Reset Superagent?\n\nThis removes every project, group, chat and its history, the Todo ' +
        'board, routines and loops, then restarts Superagent like a new install.\n\nYour files ' +
        'and folders, paired phones and browser logins stay. This can’t be undone.'
    )
    if (!ok) return
    localStorage.clear()
    await window.cove.resetApp()
    // Tests stay in the same window (no relaunch); start it over.
    window.location.reload()
  }
  const toggleDev = (v: boolean): void => {
    localStorage.setItem('cove.devMode', v ? '1' : '0')
    setDevMode(v)
  }

  return (
    <div className="settings-page">
      <header className="settings-page-head">
        <h1>Settings</h1>
        <button className="settings-done" onClick={onClose}>
          Done
        </button>
      </header>
      <div className="settings-page-body">
        <nav className="settings-nav">
          <input
            className="settings-search"
            type="search"
            placeholder="Search"
            aria-label="Search settings"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              // Enter goes to the first match; Escape clears before it closes.
              if (e.key === 'Enter' && shown[0]) goTo(shown[0])
              if (e.key === 'Escape' && query) {
                e.stopPropagation()
                e.nativeEvent.stopImmediatePropagation()
                setQuery('')
              }
            }}
          />
          {SECTIONS.filter((s) => shown.includes(s.id)).map((s) => (
            <button
              key={s.id}
              className={`settings-nav-item ${section === s.id ? 'on' : ''}`}
              onClick={() => goTo(s.id)}
              title={s.label}
            >
              <NavIcon id={s.id} />
              <span className="settings-nav-label">{s.label}</span>
            </button>
          ))}
          {shown.length === 0 && (
            <div className="settings-search-none">Nothing matches &ldquo;{query.trim()}&rdquo;</div>
          )}
        </nav>

        {/* Data pages (Statistics) take the room a wide window gives; form pages keep their
            readable column. */}
        <div
          className={`settings-content ${WIDE_SECTIONS.has(section) ? 'wide' : ''} ${section === 'conductor' ? 'mid' : ''}`}
          data-agent-sealed={AGENT_SEALED_SECTIONS.has(section) ? '' : undefined}
        >
          {/* One heading for whichever section is showing: the list on the left
              says where you are, this says what it is for. */}
          <header className="settings-section-head">
            <h2>{SECTIONS.find((s) => s.id === section)?.label}</h2>
            <p>{SECTIONS.find((s) => s.id === section)?.blurb}</p>
          </header>
          {section === 'general' && (
            <section className="settings-section">
              <GroupLabel>Look</GroupLabel>
              <Row title="Appearance" desc="Light, dark, or match your system.">
                <div className="mode-switch">
                  {(['light', 'dark', 'system'] as const).map((t) => (
                    <button
                      key={t}
                      className={`mode-switch-btn ${theme === t ? 'active' : ''}`}
                      onClick={() => setTheme(t)}
                    >
                      {t === 'light' ? 'Light' : t === 'dark' ? 'Dark' : 'Auto'}
                    </button>
                  ))}
                </div>
              </Row>
              <Row title="App icon" desc="Recolour the Dock icon, or use your own picture.">
                <div className="accent-swatches">
                  {ACCENTS.map((a) => (
                    <button
                      key={a}
                      className={`accent-swatch icon-swatch ${iconColour === a && !iconPhoto ? 'active' : ''}`}
                      style={{ background: ICON_COLOURS[a], color: ICON_COLOURS[a] }}
                      onClick={() => void chooseIconColour(a)}
                      title={a === 'default' ? 'Original' : a[0].toUpperCase() + a.slice(1)}
                      aria-label={a === 'default' ? 'Original icon' : `${a} icon`}
                      aria-pressed={iconColour === a && !iconPhoto}
                    >
                      <span className="icon-swatch-dot" />
                    </button>
                  ))}
                  <ColourWell
                    className="icon-swatch"
                    value={/^#/.test(iconColour) && !iconPhoto ? iconColour : null}
                    title="Any colour"
                    label="Pick any colour for the icon"
                    onPick={(hex) => void chooseIconColour(hex)}
                  >
                    <span className="icon-swatch-dot" />
                  </ColourWell>
                  {/* With a picture in use this swatch IS that icon, so Settings
                      shows what the Dock shows; pressing it places it again. */}
                  <button
                    className={`accent-swatch icon-swatch icon-swatch-photo ${iconPhoto ? 'active' : ''}`}
                    style={
                      iconPhoto && iconThumbUrl
                        ? { backgroundImage: `url(${iconThumbUrl})`, backgroundSize: 'cover' }
                        : undefined
                    }
                    onClick={() => void openIconPhoto()}
                    title={iconPhoto ? 'Your picture — click to adjust' : 'Use a picture'}
                    aria-label="Use your own picture as the icon"
                    aria-pressed={iconPhoto}
                  >
                    {!(iconPhoto && iconThumbUrl) && <span className="icon-swatch-dot" />}
                  </button>
                  <input
                    ref={iconFileRef}
                    type="file"
                    accept="image/*"
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      void pickIconPhoto(e.target.files?.[0])
                      e.target.value = '' // allow re-picking the same file
                    }}
                  />
                </div>
              </Row>
              {placing && (
                <IconEditor
                  image={placing.image}
                  initial={placing.place}
                  onUse={(place) => void applyIconPhoto(place)}
                  onCancel={() => setPlacing(null)}
                  onAnother={() => iconFileRef.current?.click()}
                />
              )}
              <Row title="Accent" desc="The colour on your messages, and on whatever is selected.">
                <div className="accent-swatches">
                  {ACCENTS.map((a) => (
                    <button
                      key={a}
                      className={`accent-swatch accent-${a} ${accent === a && !accentCustom ? 'active' : ''}`}
                      onClick={() => {
                        setAccentCustom(null)
                        setAccent(a)
                      }}
                      title={a === 'default' ? 'Default' : a[0].toUpperCase() + a.slice(1)}
                      aria-label={a === 'default' ? 'Default accent' : `${a} accent`}
                      aria-pressed={accent === a && !accentCustom}
                    />
                  ))}
                  <ColourWell
                    value={accentCustom}
                    title="Any colour"
                    label="Pick any colour for the accent"
                    onPick={(hex) => {
                      localStorage.setItem('cove.accentCustom', hex)
                      setAccentCustom(hex)
                      applyAccent(accent)
                    }}
                  />
                </div>
              </Row>
              <BrowserSettings />
              <FavoritesSettings />
              <GroupLabel>Notifications</GroupLabel>
              <Row
                title="Agent finished"
                desc="A banner when an agent finishes while you're in another app."
              >
                <Toggle checked={notifyDone} onChange={toggleNotifyDone} />
              </Row>
              <Row
                title="Agent needs you"
                desc="A banner when an agent is waiting for your answer."
              >
                <Toggle checked={notifyNeedsYou} onChange={toggleNotifyNeedsYou} />
              </Row>
              {dotAvail && (
                <>
                  <GroupLabel>Superagent Control</GroupLabel>
                  <div id="settings-dot-group" ref={dotGroupRef} />
                  {/* An agent never flips what widens its own powers: the whole group is fenced. */}
                  <AgentFence />
                  {!isMac ? (
                    <Row
                      title="Let agents use this computer"
                      desc="Mac only for now. On Windows an agent works through its tools, files and the browser, but cannot see the screen or use the mouse and keyboard."
                    >
                      <span className="settings-granted">Mac only</span>
                    </Row>
                  ) : (
                    <Row
                      title="Let Superagent Control use this Mac"
                      desc={
                        computer.stopKeyRefused
                          ? 'Superagent Control, and any agent, can see your screen and work the mouse and keyboard in any app. Each conversation asks you first. Another app has ⌥Esc, so it will NOT stop it here: use Stop in the menu-bar icon’s menu or in its panel.'
                          : "Superagent Control, and any agent, can see your screen and work the mouse and keyboard in any app, for what only an app's own window can do. Each conversation asks you first, and ⌥Esc stops it from anywhere. Turning it on takes you through Screen Recording, Accessibility and a check, here."
                      }
                    >
                      <Toggle checked={computer.enabled} onChange={(v) => void toggleDotMac(v)} />
                    </Row>
                  )}
                  {isMac &&
                    computer.enabled &&
                    (
                      [
                        ['screen', 'Screen Recording', 'So it can see the screen.'],
                        ['accessibility', 'Accessibility', 'So it can move the pointer and type.']
                      ] as const
                    ).map(([which, name, why]) => (
                      <Row
                        key={which}
                        title={name}
                        desc={
                          computer[which]
                            ? `${why} Granted.`
                            : `${why} Not granted yet: allow Superagent in System Settings, then come back. macOS may ask you to restart Superagent.`
                        }
                      >
                        {computer[which] ? (
                          <span className="settings-granted">Granted</span>
                        ) : (
                          <button
                            className="settings-agent-btn"
                            onClick={() => void grantComputer(which)}
                          >
                            Grant…
                          </button>
                        )}
                      </Row>
                    ))}
                  {computer.enabled && (
                    <Row
                      title="Check it works"
                      desc={
                        !computerCheck
                          ? 'One screenshot, and a question to macOS. Nothing is clicked or typed.'
                          : computerCheck.see && computerCheck.act
                            ? `It can see the screen (${computerCheck.size}) and use the mouse and keyboard.`
                            : computerCheck.error ||
                              'It is not ready yet. Grant the permissions above, then restart Superagent.'
                      }
                    >
                      <button
                        className="settings-agent-btn"
                        disabled={computerChecking}
                        onClick={() => void checkComputer()}
                      >
                        {computerChecking ? 'Checking…' : 'Check'}
                      </button>
                    </Row>
                  )}
                  <Row
                    title="Show Superagent Control in the menu bar"
                    desc="Superagent's icon in your menu bar. Click to ask or hand over a job; hold to talk."
                  >
                    <Toggle checked={dotOn} onChange={(v) => void toggleDot(v)} />
                  </Row>
                  {dotOn && (
                    <Row
                      title="Also float on screen"
                      desc="A small tile in a screen corner, over every app."
                    >
                      <Toggle checked={dotFloat} onChange={(v) => void toggleFloat(v)} />
                    </Row>
                  )}
                  {dotOn && (
                    <Row
                      title="Speak answers aloud"
                      desc="When you spoke the request, the answer is read aloud. Typed requests get silent answers."
                    >
                      <Toggle checked={!dotMuted} onChange={(v) => void toggleMuted(!v)} />
                    </Row>
                  )}
                  {/* Not tied to the menu-bar icon being on: it listens through its own hidden page
                      (main/dot.ts barPageForDictation), so it stays reachable with it off. */}
                  <Row
                    title="Dictate anywhere"
                    desc={
                      !dictAny.helper
                        ? 'Not in this build.'
                        : dictAny.on && !dictAny.registered
                          ? `${DICTATE_ANYWHERE_LABEL} is already used by another app, so it does nothing here.`
                          : `Press ${DICTATE_ANYWHERE_LABEL} in any app, speak, press it again. Your words are shaped for where you are writing (an email, a text message, a note) and typed there. Runs on this Mac; nothing is sent out. Beta.`
                    }
                  >
                    <Toggle checked={dictAny.on} onChange={(v) => void toggleDictAny(v)} />
                  </Row>
                  {dotOn && (
                    <Row
                      title="Open the menu-bar panel"
                      desc={
                        dotKey.ok
                          ? 'From any app: opens the panel, and closes it again.'
                          : `${dotHotkeyLabel(dotKey.hotkey)} is already used by another app, so it does nothing here. Pick another, or click the menu-bar icon.`
                      }
                    >
                      <select
                        className={`settings-select ${dotKey.ok ? '' : 'warn'}`}
                        aria-label="Shortcut for the menu-bar panel"
                        value={dotKey.hotkey}
                        onChange={(e) =>
                          void window.cove.setDotHotkey(e.target.value).then(setDotKey)
                        }
                      >
                        {DOT_HOTKEYS.map((h) => (
                          <option key={h.accelerator} value={h.accelerator}>
                            {h.label}
                          </option>
                        ))}
                        <option value={NO_DOT_HOTKEY}>None</option>
                      </select>
                    </Row>
                  )}
                  {dotOn && (
                    <Row
                      title="Talk to Superagent Control"
                      desc={
                        talkKey.ok
                          ? 'From any app: press once and speak, press again to send.'
                          : `${talkHotkeyLabel(talkKey.hotkey)} is already used by another app, so it does nothing here. Pick another, or use the microphone button in the panel.`
                      }
                    >
                      <select
                        className={`settings-select ${talkKey.ok ? '' : 'warn'}`}
                        aria-label="Shortcut for talking to Superagent Control"
                        value={talkKey.hotkey}
                        onChange={(e) =>
                          void window.cove.setTalkHotkey(e.target.value).then(setTalkKey)
                        }
                      >
                        {TALK_HOTKEYS.map((h) => (
                          <option key={h.accelerator} value={h.accelerator}>
                            {h.label}
                          </option>
                        ))}
                        <option value={NO_DOT_HOTKEY}>None</option>
                      </select>
                    </Row>
                  )}
                  {computer.enabled && (
                    <Row
                      title="Show where it is about to act"
                      desc="A ring shows where an agent is about to click, a moment before it does."
                    >
                      <Toggle
                        checked={computer.ring !== false}
                        onChange={(v) => void window.cove.setComputerRing(v).then(setComputer)}
                      />
                    </Row>
                  )}
                  {computer.enabled && (
                    <Row title="Cursor speed" desc="How fast the pointer moves.">
                      <select
                        className="settings-select"
                        aria-label="Cursor speed"
                        value={computer.cursorSpeed ?? 'normal'}
                        onChange={(e) =>
                          void window.cove
                            .setComputerSpeed(e.target.value as 'slow' | 'normal' | 'fast')
                            .then(setComputer)
                        }
                      >
                        <option value="slow">Slow</option>
                        <option value="normal">Normal</option>
                        <option value="fast">Fast</option>
                      </select>
                    </Row>
                  )}
                  {computer.enabled && (
                    <Row
                      title="Colour of what it draws on your screen"
                      desc="Circles, arrows and notes an agent draws to show you something."
                    >
                      <select
                        className="settings-select"
                        aria-label="Overlay colour"
                        value={computer.overlayColor ?? 'blue'}
                        onChange={(e) =>
                          void window.cove.setComputerOverlayColor(e.target.value).then(setComputer)
                        }
                      >
                        <option value="blue">Blue</option>
                        <option value="green">Green</option>
                        <option value="orange">Orange</option>
                        <option value="pink">Pink</option>
                      </select>
                    </Row>
                  )}
                  {computer.enabled && (
                    <Row
                      title="Let Superagent Control see the screen when you ask"
                      desc="A question typed in the panel carries one picture of your screen as you asked. Looking only."
                    >
                      <Toggle
                        checked={computer.glance !== false}
                        onChange={(v) => void window.cove.setComputerGlance(v).then(setComputer)}
                      />
                    </Row>
                  )}
                  {computer.enabled && (
                    <Row
                      title="Ask before the first time in each app"
                      desc="Asks the first time a conversation works in an app. Password managers and the lock screen stay out either way."
                    >
                      <Toggle
                        checked={computer.askApps !== false}
                        onChange={(v) => void window.cove.setComputerAskApps(v).then(setComputer)}
                      />
                    </Row>
                  )}
                  {computer.enabled && (
                    <Row
                      title="Pause before it sends"
                      desc="A countdown before Send, Post, Submit or quitting an app. Deleting, payments and logins always wait for your yes."
                    >
                      <select
                        className="settings-select"
                        aria-label="Review pause length"
                        value={String(computer.pauseSecs ?? 4)}
                        disabled={computer.pauseAlwaysAsk === true}
                        onChange={(e) =>
                          void window.cove
                            .setComputerPause({ secs: Number(e.target.value) })
                            .then(setComputer)
                        }
                      >
                        {[2, 4, 6, 10].map((n) => (
                          <option key={n} value={n}>
                            {n} seconds
                          </option>
                        ))}
                      </select>
                    </Row>
                  )}
                  {computer.enabled && (
                    <Row
                      title="Take over by moving the mouse, pressing a key, or Esc twice"
                      desc={
                        computer.keyWatch === 'on'
                          ? 'On. Moving the mouse or pressing a key halts the agent; Esc twice stops computer use. Which key you press is never read.'
                          : computer.keyWatch === 'missing'
                            ? 'Not available in this build. Stop and ⌥Esc still work.'
                            : 'Needs Input Monitoring. Without it, only Stop and ⌥Esc halt it.'
                      }
                    >
                      {computer.keyWatch !== 'on' && computer.keyWatch !== 'missing' && (
                        <button
                          className="settings-agent-btn"
                          onClick={() => void window.cove.requestKeyWatch().then(setComputer)}
                        >
                          Allow…
                        </button>
                      )}
                    </Row>
                  )}
                  {computer.enabled && (
                    <Row
                      title="Always ask before it sends"
                      desc="Send, Post, Submit and quit wait for your yes instead of a countdown."
                    >
                      <Toggle
                        checked={computer.pauseAlwaysAsk === true}
                        onChange={(v) =>
                          void window.cove.setComputerPause({ alwaysAsk: v }).then(setComputer)
                        }
                      />
                    </Row>
                  )}
                  {computer.enabled && (
                    <Row
                      title="Ask before each step"
                      desc="Every click and keystroke is put to you first. Slower, nothing unseen."
                    >
                      <Toggle
                        checked={computer.steps === true}
                        onChange={(v) => void window.cove.setComputerSteps(v).then(setComputer)}
                      />
                    </Row>
                  )}
                  {computer.enabled && (
                    <Row
                      title="Show it only the apps you allowed"
                      desc="Everything but allowed apps is greyed out in an agent's screenshots."
                    >
                      <Toggle
                        checked={computer.focused === true}
                        onChange={(v) => void window.cove.setComputerFocused(v).then(setComputer)}
                      />
                    </Row>
                  )}
                  {computer.enabled && (
                    <Row
                      title="Apps it stays out of"
                      desc={`Never ${(computer.builtInDenied ?? []).slice(0, 3).join(', ') || 'password managers'}, other password managers, password prompts or the lock screen. Add any app to leave alone.`}
                    >
                      <div className="settings-keepout">
                        {(computer.denied ?? []).map((a) => (
                          <span key={a.id} className="settings-keepout-app">
                            {a.name}
                            <button
                              aria-label={`Let computer use work in ${a.name} again`}
                              title="Remove"
                              onClick={() =>
                                void window.cove.computerUndeny(a.id).then(setComputer)
                              }
                            >
                              ×
                            </button>
                          </span>
                        ))}
                        <button
                          className="settings-agent-btn"
                          onClick={() => void window.cove.computerDenyPick().then(setComputer)}
                        >
                          Add app…
                        </button>
                      </div>
                    </Row>
                  )}
                  {computer.enabled && (
                    <Row
                      title="Apps with a standing answer"
                      desc="Always: works there without asking. Look only: sees the app, never clicks or types. Click a name to switch."
                    >
                      <div className="settings-keepout">
                        {(computer.rules ?? []).map((a) => (
                          <span key={a.id} className={`settings-keepout-app rule-${a.level}`}>
                            <button
                              className="settings-rule-level"
                              title={
                                a.level === 'allow'
                                  ? 'Always allowed. Click for look only.'
                                  : 'Look only. Click for always allowed.'
                              }
                              onClick={() =>
                                void window.cove
                                  .computerRule(a, a.level === 'allow' ? 'look' : 'allow')
                                  .then(setComputer)
                              }
                            >
                              {a.name} · {a.level === 'allow' ? 'always' : 'look only'}
                            </button>
                            <button
                              aria-label={`Ask about ${a.name} again`}
                              title="Remove"
                              onClick={() =>
                                void window.cove.computerRule(a, null).then(setComputer)
                              }
                            >
                              ×
                            </button>
                          </span>
                        ))}
                        <button
                          className="settings-agent-btn"
                          onClick={() =>
                            void window.cove.computerRulePick('allow').then(setComputer)
                          }
                        >
                          Always allow…
                        </button>
                        <button
                          className="settings-agent-btn ghost"
                          onClick={() =>
                            void window.cove.computerRulePick('look').then(setComputer)
                          }
                        >
                          Look only…
                        </button>
                      </div>
                    </Row>
                  )}
                  {computer.enabled && (
                    <Row
                      title="What it has done"
                      desc="Every look and action on this Mac, with when and which conversation. What it typed is not kept."
                    >
                      <button className="settings-agent-btn ghost" onClick={toggleComputerLog}>
                        {computerLog ? 'Hide' : 'Show'}
                      </button>
                    </Row>
                  )}
                  {computer.enabled && computerLog && (
                    <div
                      className="settings-computer-log"
                      role="log"
                      aria-label="What computer use has done"
                    >
                      {computerLog.length === 0 && (
                        <div className="settings-computer-log-empty">Nothing yet.</div>
                      )}
                      {computerLog.map((e, i) => (
                        <div key={i} className={`settings-computer-log-row ${e.kind ?? 'did'}`}>
                          <time>
                            {new Date(e.at).toLocaleString(undefined, {
                              month: 'short',
                              day: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit'
                            })}
                          </time>
                          <span className="what">{e.what}</span>
                          <span className="chat">{e.chat}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  <AgentFence end />
                </>
              )}
              {hasLid && (
                <>
                  <GroupLabel>Power</GroupLabel>
                  <Row
                    title="Keep working with the lid closed"
                    desc="Agents carry on with the lid closed. macOS asks for your password once."
                  >
                    <Toggle checked={lidAwake} onChange={(v) => void toggleLidAwake(v)} />
                  </Row>
                  {lidAwakeError && (
                    <p role="alert" className="settings-row-error">
                      {lidAwakeError}
                    </p>
                  )}
                  {lidAwake && (
                    <Row
                      title="Let it sleep when the battery is low"
                      desc="On battery, under this level a closed Mac sleeps and you are told."
                    >
                      <select
                        className="settings-select"
                        aria-label="Battery level under which a closed Mac sleeps"
                        value={batteryFloor}
                        onChange={(e) =>
                          void window.cove
                            .setBatteryFloor(Number(e.target.value))
                            .then(setBatteryFloorState)
                        }
                      >
                        <option value={0}>Never</option>
                        <option value={10}>Under 10%</option>
                        <option value={20}>Under 20%</option>
                        <option value={30}>Under 30%</option>
                        <option value={50}>Under 50%</option>
                      </select>
                    </Row>
                  )}
                </>
              )}
            </section>
          )}

          {section === 'connections' && (
            <section className="settings-section">
              <MailConnection />
              <CloudConnections />
            </section>
          )}

          {section === 'logins' && (
            <section className="settings-section">
              <LoginsSettings activeWorkspaceId={skillsProject?.id} />
            </section>
          )}

          {section === 'agents' && (
            <section className="settings-section">
              <AgentFence />
              <AgentsPanel env={env} envChecking={envChecking} onRecheck={checkAgents} />
              <AgentFence end />
              <ClaudeCodeUpdates />
              <GroupLabel>New chats</GroupLabel>
              <Row
                title="Agent"
                desc="Which agent a new chat starts with. Change one chat from the pill under its message box."
              >
                <div className="mode-switch">
                  {AGENT_PROVIDERS.map((p) => (
                    <button
                      key={p}
                      className={`mode-switch-btn ${provider === p ? 'active' : ''}`}
                      onClick={() => setProvider(p)}
                    >
                      {PROVIDER_LABEL[p]}
                    </button>
                  ))}
                </div>
              </Row>
              <Row
                title="Permissions"
                desc={
                  permissionMode === 'bypassPermissions'
                    ? 'Full access — runs commands and edits files without asking, like your terminal.'
                    : 'Edits only — file changes go through, but commands may be refused.'
                }
              >
                <div className="mode-switch" data-agent-off="">
                  <button
                    className={`mode-switch-btn ${permissionMode === 'bypassPermissions' ? 'active' : ''}`}
                    onClick={() => setPermissionMode('bypassPermissions')}
                  >
                    Full
                  </button>
                  <button
                    className={`mode-switch-btn ${permissionMode === 'acceptEdits' ? 'active' : ''}`}
                    onClick={() => setPermissionMode('acceptEdits')}
                  >
                    Edits
                  </button>
                </div>
              </Row>
            </section>
          )}

          {section === 'conductor' && (
            <section className="settings-section settings-conductor">
              <ConductorRules activeWorkspaceId={skillsProject?.id} onOpen={onClose} />
              <div className="cset-bottom">
                <ConductorSelfAnswerSetting />
                <ConductorLeanNotesSetting />
                <AgentFence />
                <ConductorAutoAllowSettings />
                <AgentFence end />
                <ConductorCleanupSetting />
              </div>
            </section>
          )}

          {section === 'skills' && (
            <section className="settings-section settings-skills">
              {skillsProject ? (
                <SkillsPanel
                  embedded
                  workspaceId={skillsProject.id}
                  projectPath={skillsProject.path}
                  onClose={() => {}}
                />
              ) : (
                <p className="settings-agent-hint">
                  Open a project first: skills are added to a project, or to all of them.
                </p>
              )}
            </section>
          )}

          {section === 'statistics' && <StatisticsPanel onOpenAgents={() => goTo('agents')} />}

          {section === 'cloud' && (
            <section className="settings-section">
              <CloudEnvSettings />
            </section>
          )}

          {section === 'phone' && <PhoneSettings />}

          {section === 'keyboard' && <KeyboardSettings appKey={appKey} onAppKey={setAppKey} />}
          {section === 'advanced' && (
            <section className="settings-section">
              <GroupLabel>Disk</GroupLabel>
              <Row
                title="Clean build junk automatically"
                desc="Clears build caches, old simulator logs and screenshots, agents' test copies of the stores, and the worktree folders of finished agents (Done and idle a day, or closed) once their work is on main, daily and when the disk is under 15% free. Never touches your chats, kept screenshots or unsaved work."
              >
                <Toggle checked={diskClean.enabled} onChange={toggleDiskClean} />
              </Row>
              <div className="disk-clean-line">
                <span className="disk-clean-note">
                  {diskClean.last
                    ? `Freed ${fmtBytes(diskClean.last.bytes)} on ${new Date(diskClean.last.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`
                    : 'Nothing cleaned yet.'}
                  {diskClean.free != null && diskClean.total
                    ? ` · ${fmtBytes(diskClean.free)} free of ${fmtBytes(diskClean.total)} (${Math.round((diskClean.free / diskClean.total) * 100)}%)`
                    : ''}
                  {diskClean.totalFreed
                    ? ` · ${fmtBytes(diskClean.totalFreed)} freed in total`
                    : ''}
                  {diskClean.rescue?.copies
                    ? ` · ${fmtBytes(diskClean.rescue.bytes)} in files saved from agents (${diskClean.rescue.copies} folder${diskClean.rescue.copies === 1 ? '' : 's'})`
                    : ''}
                  {diskCleanMsg ? ` ${diskCleanMsg}` : ''}
                </span>
                <button
                  className="storage-clear"
                  disabled={diskCleaning}
                  onClick={() => void cleanDiskNow()}
                >
                  {diskCleaning ? 'Cleaning…' : 'Clean now'}
                </button>
              </div>
              <DiskBiggest
                measuring={diskMeasuring}
                onMeasured={diskMeasured}
              />
              {!!diskClean.kept?.length && (
                <div className="disk-kept" data-testid="disk-kept">
                  <div className="disk-kept-head">
                    {diskClean.kept.length} worktree{diskClean.kept.length === 1 ? '' : 's'} kept:
                    unsaved work
                  </div>
                  <ul className="disk-kept-list">
                    {diskClean.kept.map((k) => (
                      <li key={k.path} className="disk-kept-row" title={k.path}>
                        <span className="disk-kept-title">
                          {k.ticket != null ? `#${k.ticket} ` : ''}
                          {k.title}
                        </span>
                        <span className="disk-kept-why">
                          {k.project ? `${k.project} · ` : ''}
                          {k.reason === 'unsaved' ? 'uncommitted changes' : 'commits not pushed'}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <CleanupAgentRow rulesOn={diskClean.enabled} />
              <GroupLabel>Busy Mac</GroupLabel>
              <Row
                title="What Superagent uses"
                desc="All its processes together (100% is one core), and the copies agents work in."
              >
                <span className="settings-usage" data-testid="settings-usage">
                  {usage ? `Superagent is using ${usage.cpu}% CPU` : 'Measuring…'}
                  {folders.state === 'done' &&
                    `, ${folders.off ? 'folder size is off in a test copy' : folders.bytes === null ? 'agent folders: unknown' : `${fmtBytes(folders.bytes)} for agent folders`}`}
                </span>
                {folders.state !== 'done' && (
                  <button
                    className="settings-agent-btn ghost"
                    data-testid="settings-folders-calc"
                    disabled={folders.state === 'busy'}
                    onClick={calcFolders}
                  >
                    {folders.state === 'busy' ? 'Calculating…' : 'Calculate agent folders'}
                  </button>
                )}
              </Row>
              <Row
                title="Hold back agents when the Mac is busy"
                desc="When the Mac is busy, only a few builds and tests run at a time and agents wait their turn. Type checks never wait. Off: agents run as they ask."
              >
                <Toggle
                  checked={gov?.holdBack ?? true}
                  onChange={(v) =>
                    gov && void window.cove.governorSet({ ...gov, holdBack: v }).then(setGov)
                  }
                />
              </Row>
              <Row
                title="Most agents working at once"
                desc="A ceiling per project. Past it, a new agent waits until one finishes."
              >
                <select
                  className="settings-select"
                  aria-label="Most agents working at once"
                  data-testid="settings-max-agents"
                  value={String(gov?.maxAgents ?? AGENT_LIMITS.ceilingDefault)}
                  onChange={(e) => {
                    const v = e.target.value
                    if (gov)
                      void window.cove
                        .governorSet({ ...gov, maxAgents: parseCeiling(v) })
                        .then(setGov)
                  }}
                >
                  {[
                    ...new Set([
                      ...AGENT_CEILING_CHOICES,
                      gov && gov.maxAgents !== 'none' ? gov.maxAgents : 12
                    ])
                  ]
                    .sort((a, b) => a - b)
                    .map((n) => (
                      <option key={n} value={String(n)}>
                        {n}
                        {n === AGENT_LIMITS.ceilingDefault ? ' (default)' : ''}
                      </option>
                    ))}
                  <option value="none">No limit</option>
                </select>
              </Row>
              <Row
                title="Builds and tests at once while busy"
                desc="How many builds, test suites and installs run together while the Mac is busy. Nothing waits more than ten minutes; Run now on a card skips the line."
              >
                <select
                  className="settings-select"
                  aria-label="Heavy jobs at once"
                  data-testid="settings-heavy-slots"
                  value={String(gov?.slots ?? 'auto')}
                  onChange={(e) => {
                    const v = e.target.value
                    const slots = v === 'auto' || v === 'none' ? v : (Number(v) as SlotChoice)
                    if (gov) void window.cove.governorSet({ ...gov, slots }).then(setGov)
                  }}
                >
                  <option value="auto">
                    Automatic{cores ? ` (${defaultSlots(cores)} on this Mac)` : ''}
                  </option>
                  {SLOT_CHOICES.map((n) => (
                    <option key={n} value={String(n)}>
                      {n}
                    </option>
                  ))}
                  <option value="none">No limit</option>
                </select>
              </Row>
              <Row
                stacked
                title="Storage"
                desc="What Superagent keeps on this Mac. Browsing data is the caches and logins of sites an agent visited."
              >
                <div className="storage-usage">
                  {storage === null ? (
                    <span className="storage-total">Measuring…</span>
                  ) : (
                    <>
                      <span className="storage-total">
                        {fmtBytes(storage.reduce((a, g) => a + g.bytes, 0))} total
                      </span>
                      <div className="storage-bar" aria-hidden>
                        {storage
                          .filter((g) => g.bytes > 0)
                          .map((g) => (
                            <span
                              key={g.key}
                              className={`storage-seg storage-${g.key}`}
                              style={{ flexGrow: g.bytes }}
                            />
                          ))}
                      </div>
                      {storage.map((g) => (
                        <div key={g.key} className="storage-row-group">
                          <div className="storage-row">
                            <span className={`storage-dot storage-${g.key}`} />
                            <span className="storage-label">{g.label}</span>
                            <span className="storage-bytes">{fmtBytes(g.bytes)}</span>
                            {g.key === 'logs' && (
                              <button
                                className="storage-byproject-toggle"
                                title="Copy what we need to find out why the app crashed. No conversations in it."
                                onClick={() =>
                                  void window.cove.diagnostics().then(async (text) => {
                                    await navigator.clipboard.writeText(text)
                                    setDiagCopied(true)
                                    setTimeout(() => setDiagCopied(false), 2500)
                                  })
                                }
                              >
                                {diagCopied ? 'Copied' : 'Copy diagnostics'}
                              </button>
                            )}
                            {g.key === 'logs' && g.bytes > 0 && (
                              <button
                                className="storage-byproject-toggle"
                                onClick={() =>
                                  void window.cove.clearLogs().then(() => setStorage(null))
                                }
                              >
                                Clear
                              </button>
                            )}
                            {g.key === 'conversations' && g.bytes > 0 && (
                              <button
                                className="storage-byproject-toggle"
                                onClick={() => setShowByProject((v) => !v)}
                              >
                                {showByProject ? 'Hide by project' : 'By project'}
                              </button>
                            )}
                          </div>
                          {g.key === 'conversations' && showByProject && (
                            <div className="storage-byproject">
                              {byProject === null ? (
                                <span className="storage-byproject-note">Measuring…</span>
                              ) : byProject.length === 0 ? (
                                <span className="storage-byproject-note">Nothing to show.</span>
                              ) : (
                                byProject.map((p) => (
                                  <div key={p.workspaceId} className="storage-byproject-row">
                                    <span className="storage-byproject-name">{p.name}</span>
                                    <span className="storage-byproject-count">
                                      {p.chatCount} chat{p.chatCount === 1 ? '' : 's'}
                                    </span>
                                    <span className="storage-byproject-bytes">
                                      {fmtBytes(p.bytes)}
                                    </span>
                                    <button
                                      className="storage-byproject-clear"
                                      disabled={clearingProject === p.workspaceId}
                                      onClick={() => void clearProject(p.workspaceId, p.name)}
                                    >
                                      {clearingProject === p.workspaceId ? 'Clearing…' : 'Clear'}
                                    </button>
                                  </div>
                                ))
                              )}
                            </div>
                          )}
                        </div>
                      ))}
                      <div className="storage-compact" data-testid="storage-compact">
                        <div className="storage-compact-text">
                          <b>Compact conversations</b>
                          <span>
                            {space === null
                              ? 'Measuring…'
                              : reclaimable > 0
                                ? `${fmtBytes(reclaimable)} of free space inside the conversation stores can be given back. Superagent restarts to do it (about a minute). Nothing is deleted; working chats carry on after.`
                                : 'Nothing to give back: the conversation stores have no free space inside.'}
                          </span>
                          {compactDone && (
                            <span className="storage-compact-done">
                              {compactDone.failed
                                ? `Last compaction stopped: ${compactDone.failed}`
                                : `Last compaction: ${fmtBytes(compactDone.before)} → ${fmtBytes(compactDone.after)}.`}
                            </span>
                          )}
                        </div>
                        <button
                          className="storage-compact-btn"
                          disabled={space === null || reclaimable === 0}
                          onClick={() => void window.cove.storageCompact?.()}
                        >
                          Compact…
                        </button>
                      </div>
                      {copiesFreed?.last && (
                        <div className="storage-copies" data-testid="storage-copies">
                          Superagent cleared {copiesFreed.last.copies} unused data{' '}
                          {copiesFreed.last.copies === 1 ? 'copy' : 'copies'} agents had left
                          {copiesFreed.last.derivedFolders
                            ? ` and ${copiesFreed.last.derivedFolders} old Xcode build ${copiesFreed.last.derivedFolders === 1 ? 'folder' : 'folders'}`
                            : ''}
                          , freeing up to{' '}
                          {fmtBytes(copiesFreed.last.bytes + copiesFreed.last.derivedBytes)} on{' '}
                          {new Date(copiesFreed.last.at).toLocaleDateString()}.{' '}
                          {copiesFreed.total >
                          copiesFreed.last.bytes + copiesFreed.last.derivedBytes
                            ? `${fmtBytes(copiesFreed.total)} so far. `
                            : ''}
                          It looks again every few hours.
                        </div>
                      )}
                      <button
                        className="storage-clear"
                        disabled={clearing}
                        onClick={() => void clearCaches()}
                      >
                        {clearing ? 'Clearing…' : 'Clear caches'}
                      </button>
                      <span className="storage-clear-note">
                        Removes rebuildable caches and service workers. Logins and site data stay.
                      </span>
                    </>
                  )}
                </div>
              </Row>
              <AgentSleep />
              <SimulatorCleanup />
              <GroupLabel>Developer</GroupLabel>
              <Row title="Developer mode" desc="Show DevTools and verbose details.">
                <Toggle checked={devMode} onChange={toggleDev} />
              </Row>
              <GroupLabel>Start over</GroupLabel>
              <Row
                title="Reset Superagent"
                desc="Removes every project, chat, board and routine. Your files, paired phones and logins stay."
              >
                <button className="storage-clear settings-reset" onClick={() => void resetApp()}>
                  Reset…
                </button>
              </Row>
            </section>
          )}

          {section === 'about' && (
            <section className="settings-section">
              <div className="settings-about">
                <div className="settings-about-id">
                  <div className="settings-about-app">Superagent</div>
                  <div className="settings-about-ver">Version {appVersion ?? '—'}</div>
                  <div className="settings-about-agents">{version || 'No agent found'}</div>
                </div>
                <div className="settings-about-update">
                  <button
                    className="settings-update-check"
                    onClick={checkUpdates}
                    disabled={checking || !!progress}
                  >
                    {progress ? 'Downloading…' : checking ? 'Checking…' : 'Check for updates'}
                  </button>
                  {progress ? (
                    <span className="settings-update-msg">
                      Downloading {progress.version ?? 'update'} — {Math.round(progress.percent)}%
                    </span>
                  ) : updateError ? (
                    <span className="settings-update-msg">Update failed: {updateError}</span>
                  ) : (
                    updateMsg && <span className="settings-update-msg">{updateMsg}</span>
                  )}
                </div>
              </div>
              <Row title="Beta updates" desc="Get pre-release builds early. They can be rough.">
                <Toggle checked={betaUpdates} onChange={toggleBeta} />
              </Row>
              <Row title="How it works" desc="A short tour of what Superagent does.">
                <button
                  className="settings-update-check"
                  onClick={() => {
                    onClose()
                    window.dispatchEvent(new CustomEvent(REPLAY_TOUR_EVENT))
                  }}
                >
                  Show me
                </button>
              </Row>
            </section>
          )}
        </div>
      </div>
    </div>
  )
}

/**
 * A swatch that opens the system colour picker: any colour at all, beside the
 * handful on offer. Shows the rainbow until one is chosen, then that colour.
 */
function ColourWell({
  value,
  onPick,
  title,
  label,
  className = '',
  children
}: {
  value: string | null
  onPick: (hex: string) => void
  title: string
  label: string
  className?: string
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <label
      className={`accent-swatch colour-well ${className} ${value ? 'active' : ''}`}
      style={value ? { background: value, color: value } : undefined}
      title={title}
    >
      {children}
      <input
        type="color"
        aria-label={label}
        value={value ?? '#7c6cf0'}
        // On every move of the picker, so the choice is seen as it is made.
        onInput={(e) => onPick((e.target as HTMLInputElement).value)}
        onChange={(e) => onPick(e.target.value)}
      />
    </label>
  )
}
