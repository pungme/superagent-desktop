import { cmdKey, ctrlKey, isWindows, THIS_COMPUTER } from '../lib/platform'
import { CONDUCTOR_STEP_KEY, useConductorStep } from './OnboardingConductor'
import { useEffect, useRef, useState } from 'react'
import { PHONE_STEP_KEY, usePhoneStep } from './OnboardingPhone'
import { OnboardingExample } from './OnboardingExample'
import './onboarding-frame.css'
import { useStore } from '../state'
import { ProviderLogo } from './ProviderLogo'
import {
  AGENT_PROVIDERS,
  PROVIDER_PRODUCT,
  type AgentProvider
} from '../../../shared/agent-provider'

/**
 * Setting up is two steps: connect an agent, then meet the Conductor (and start one on a
 * project). Everything else waits until it is needed: the tour is in Settings → About, the
 * Mac's behaviour (lid, computer use) in Settings, where an agent also asks in place the first
 * time, and Apple Mail is offered by a dismissible line once the app is on screen.
 * Every step can be skipped, and "Skip setup" leaves the whole flow.
 */
const afterAgents = (): 'conductor' | 'done' =>
  localStorage.getItem(CONDUCTOR_STEP_KEY) ? 'done' : 'conductor'

type BodyKey = 'checking' | 'agents' | 'conductor' | 'phone'
/** The cross-fade between steps; matches --ob-fade in onboarding-frame.css. */
const FADE_MS = 280

/** A probe's raw error is for the tooltip; the row says it in a few words. */
function shortIssue(issue: string): string {
  return /^Could not (check|confirm) sign-in/.test(issue)
    ? 'Could not confirm sign-in · try Sign in'
    : issue
}

interface OnboardingProps {
  onDone: () => void
}

type ProviderStatus = {
  installed: boolean
  version: string | null
  loggedIn: boolean
  issue?: string
  setupBlocked?: boolean
}
type EnvStatus = {
  claude: ProviderStatus
  codex: ProviderStatus
  antigravity: ProviderStatus
  claudeInstalled: boolean
  claudeVersion: string | null
  loggedIn: boolean
}

/** What each agent runs on, and how to install it by hand if the button fails. */
const COPY: Record<AgentProvider, { plan: string; manual: string }> = {
  claude: {
    plan: 'Anthropic · a Claude Pro or Max plan',
    manual: isWindows
      ? 'irm https://claude.ai/install.ps1 | iex'
      : 'curl -fsSL https://claude.ai/install.sh | bash'
  },
  codex: {
    plan: 'OpenAI · a ChatGPT Plus or Pro plan',
    manual: 'npm install -g @openai/codex'
  },
  antigravity: {
    plan: 'Google Gemini · a Google AI plan',
    manual: 'curl -fsSL https://antigravity.google/cli/install.sh | bash'
  }
}

/** A thin bar for a line that carries a percentage ("Downloading Git for Windows… 34%"). */
function PercentBar({ text }: { text: string }): React.JSX.Element | null {
  const m = /(\d{1,3})%/.exec(text)
  if (!m) return null
  return (
    <progress
      className="onboarding-progress"
      value={Math.min(100, Number(m[1]))}
      max={100}
      style={{ display: 'block', width: '100%', height: 4, marginTop: 4 }}
    />
  )
}

/** What a row is in the middle of, in the words shown under its name. */
type Busy = { provider: AgentProvider; what: 'install' | 'signin'; line: string }

const connected = (env: EnvStatus | null): AgentProvider[] =>
  env ? AGENT_PROVIDERS.filter((p) => env[p]?.installed && env[p]?.loggedIn) : []
const connectedCount = (env: EnvStatus | null): number => connected(env).length
/** "Claude Code", "Claude Code and Codex", "Claude Code, Codex and Antigravity". */
function connectedNames(env: EnvStatus | null): string {
  const names = connected(env).map((p) => PROVIDER_PRODUCT[p])
  return names.length <= 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

function isReady(env: EnvStatus | null): boolean {
  return !!env && AGENT_PROVIDERS.some((p) => env[p]?.installed && env[p]?.loggedIn)
}

export function Onboarding({ onDone }: OnboardingProps): React.JSX.Element | null {
  const [step, setStep] = useState<'agents' | 'conductor' | 'phone'>('agents')
  // The phone is offered once, last; setting up again goes past it.
  const [phoneOffered] = useState(() => !!localStorage.getItem(PHONE_STEP_KEY))
  const [conductorSeen] = useState(() => afterAgents() === 'done')
  const total = 1 + (conductorSeen ? 0 : 1) + (phoneOffered ? 0 : 1)
  const [checkError, setCheckError] = useState('')
  const [env, setEnv] = useState<EnvStatus | null>(null)
  const [checking, setChecking] = useState(true)
  const [busy, setBusy] = useState<Busy | null>(null)
  const [approval, setApproval] = useState<AgentProvider | null>(null)
  const [failed, setFailed] = useState<{ provider: AgentProvider; message: string } | null>(null)
  const setProvider = useStore((s) => s.setProvider)
  // Once Claude Code is in: let the person's own Terminal find it too (asked, never done silently).
  const [pathOffer, setPathOffer] = useState(false)

  const check = async (): Promise<EnvStatus | null> => {
    setChecking(true)
    setCheckError('')
    try {
      const status = await window.cove.envDetect()
      setEnv(status)
      return status
    } catch {
      setCheckError('Could not check your agents. Try again, or skip setup for now.')
      return null
    } finally {
      setChecking(false)
    }
  }

  // Run only the step the user approved. Re-check before offering the next step.
  const connect = async (provider: AgentProvider): Promise<void> => {
    setFailed(null)
    try {
      let status = env?.[provider]
      if (!status?.installed) {
        setBusy({ provider, what: 'install', line: 'Downloading…' })
        const res = await window.cove.installAgent(provider, (line) => {
          const last = line.trim().split('\n').filter(Boolean).pop()
          if (last) setBusy({ provider, what: 'install', line: last.slice(0, 80) })
        })
        if (!res.ok) {
          setFailed({ provider, message: res.error || 'The install did not finish.' })
          return
        }
        status = (await check())?.[provider]
        if (!status?.installed) {
          setFailed({ provider, message: 'The install finished but Superagent cannot see it yet.' })
          return
        }
        if (provider === 'claude')
          void window.cove.envPathStatus().then((r) => setPathOffer(r.offer))
        // Installing does not authorize a separate sign-in flow.
        return
      }
      if (!status.loggedIn) {
        setBusy({ provider, what: 'signin', line: 'Waiting for you to sign in…' })
        const res = await window.cove.signInAgent(provider)
        if (!res.ok) {
          if (!res.cancelled) setFailed({ provider, message: res.error })
          return
        }
        // Confirm the result before calling this connection ready.
        await check()
      }
    } catch (e) {
      setFailed({ provider, message: e instanceof Error ? e.message : 'Something went wrong.' })
    } finally {
      setBusy(null)
    }
  }

  // Windows: Git downloads by itself in the background. Look again until it has landed,
  // so the person clicks nothing (a failure stops the polling; Check again retries).
  const gettingGit = /^(Downloading|Setting up) Git for Windows/.test(env?.claude?.issue ?? '')
  useEffect(() => {
    if (!gettingGit) return
    const t = setInterval(
      () =>
        void window.cove
          .envDetect()
          .then(setEnv)
          .catch(() => undefined),
      5000
    )
    return () => clearInterval(t)
  }, [gettingGit])

  const toPhone = (): void => (phoneOffered ? onDone() : setStep('phone'))
  const next = (): void => {
    if (afterAgents() === 'done') toPhone()
    else setStep('conductor')
  }

  // Always shown, even with an agent already connected: it is where the person
  // sees which agents this Mac has (Claude Code, Codex, Gemini) and adds another.
  useEffect(() => {
    let active = true
    window.cove
      .envDetect()
      .then((status) => {
        if (!active) return
        setEnv(status)
        setChecking(false)
        const usable = AGENT_PROVIDERS.filter((p) => status[p]?.installed && status[p]?.loggedIn)
        if (usable.length === 1) setProvider(usable[0])
      })
      .catch(() => {
        if (active) {
          setChecking(false)
          setCheckError('Could not check your agents. Try again, or skip setup for now.')
        }
      })
    return () => {
      active = false
    }
  }, [setProvider])

  const conductor = useConductorStep(toPhone)
  const phone = usePhoneStep(onDone)
  const last = step === 'phone' ? phone : conductor
  const ready = isReady(env)
  const waiting = checking && !env
  const bodyKey: BodyKey = step !== 'agents' ? step : waiting ? 'checking' : 'agents'
  const [shown, setShown] = useState<BodyKey>(bodyKey)
  const [leaving, setLeaving] = useState<BodyKey | null>(null)
  // Adjusted while rendering (React's "previous value" pattern), so the old words are never
  // gone for a frame: the same render that brings the new step keeps the old one, fading out.
  if (bodyKey !== shown) {
    setLeaving(shown)
    setShown(bodyKey)
  }
  useEffect(() => {
    if (!leaving) return
    const t = window.setTimeout(() => setLeaving(null), FADE_MS + 40)
    return () => window.clearTimeout(t)
  }, [leaving])

  // The step's own ways on, in the footer's fixed places.
  const skipStep = step === 'agents' ? next : last.skip
  const primary =
    step === 'agents'
      ? {
          label: 'Continue',
          testId: 'onboarding-continue',
          disabled: !ready,
          onClick: () => {
            const usable = AGENT_PROVIDERS.filter((p) => env?.[p].installed && env?.[p].loggedIn)
            if (usable.length === 1) setProvider(usable[0])
            next()
          }
        }
      : last.primary
  const secondary =
    step === 'agents'
      ? {
          label: checking ? 'Checking…' : 'Check again',
          disabled: checking,
          onClick: () => {
            setFailed(null)
            void check()
          }
        }
      : last.secondary

  // Return goes on, Esc skips the step; neither while a button, a field or the
  // install question has the keys (a focused button takes Return itself).
  const keys = useRef({ primary, skipStep, approval })
  useEffect(() => {
    keys.current = { primary, skipStep, approval }
  })
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      // A held Return (key repeat) never walks through the steps unread.
      if (e.defaultPrevented || e.repeat || cmdKey(e) || ctrlKey(e) || e.altKey) return
      const k = keys.current
      const el = document.activeElement as HTMLElement | null
      const inControl = !!el && /^(BUTTON|INPUT|SELECT|TEXTAREA|A)$/.test(el.tagName)
      if (e.key === 'Escape') {
        e.preventDefault()
        if (k.approval) setApproval(null)
        else k.skipStep()
      } else if (e.key === 'Enter' && !inControl && !k.approval) {
        if (k.primary.disabled || k.primary.clickOnly) return
        e.preventDefault()
        k.primary.onClick()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const body = (k: BodyKey): React.JSX.Element => {
    if (k === 'conductor') return conductor.body
    if (k === 'phone') return phone.body
    if (k === 'checking')
      return (
        <div className="ob-text onboarding-waiting-in" aria-busy="true">
          <p className="ob-kicker">Welcome to Superagent</p>
          <h1>Your agents</h1>
          <p className="ob-lede">
            <span className="onboarding-spinner" /> Looking for Claude Code, Codex and Gemini on
            {THIS_COMPUTER}…
          </p>
        </div>
      )
    return (
      <div className="ob-text">
        <p className="ob-kicker">Welcome to Superagent</p>
        <h1>Your agents</h1>
        <p className="ob-lede" data-testid="onboarding-agents-intro">
          {ready
            ? `The AI tools that do the work, on plans you already have. ${connectedNames(env)} ${connectedCount(env) === 1 ? 'is' : 'are'} connected; one is enough.`
            : 'The AI tools that do the work, on plans you already have. Connect one to start; the others can wait.'}
        </p>
        <div className="onboarding-agents">
          {AGENT_PROVIDERS.map((provider) => {
            const status = env?.[provider]
            const connected = !!status?.installed && !!status?.loggedIn
            const mine = busy?.provider === provider ? busy : null
            const error = failed?.provider === provider ? failed.message : null
            return (
              <div key={provider} className={`onboarding-agent ${connected ? 'ok' : ''}`}>
                <span className="onboarding-agent-logo">
                  <ProviderLogo provider={provider} size={20} />
                </span>
                <span className="onboarding-agent-text">
                  <span className="onboarding-agent-name">{PROVIDER_PRODUCT[provider]}</span>
                  {mine ? (
                    <span className="onboarding-agent-plan busy">
                      <span className="onboarding-spinner" />
                      {mine.what === 'install' ? `Installing… ${mine.line}` : mine.line}
                      <PercentBar text={mine.line} />
                    </span>
                  ) : (
                    <span className="onboarding-agent-plan">
                      {COPY[provider].plan}
                      <br />
                      <PercentBar text={status?.issue ?? ''} />
                      {(status?.issue && shortIssue(status.issue)) ||
                        (!status
                          ? 'Could not check this agent.'
                          : connected
                            ? `Ready · ${status.version || 'Installed'}`
                            : status.installed
                              ? 'Installed · Sign-in required'
                              : 'Not installed')}
                    </span>
                  )}
                </span>
                {connected ? (
                  <span className="onboarding-agent-ready">
                    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
                      <path
                        d="M3.5 8.4l3 3 6-6.6"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                    Connected
                  </span>
                ) : mine?.what === 'signin' ? (
                  <button
                    className="onboarding-agent-btn quiet"
                    onClick={() => window.cove.cancelAgentSignIn()}
                  >
                    Cancel
                  </button>
                ) : (
                  <button
                    className="onboarding-agent-btn"
                    onClick={() => setApproval(provider)}
                    disabled={!!busy || checking || !status}
                  >
                    {error ? 'Retry' : status?.installed ? 'Sign in' : 'Install'}
                  </button>
                )}
                {approval === provider && (
                  <section
                    role="region"
                    aria-label="Approve agent setup"
                    className="onboarding-approval"
                  >
                    <h2>
                      {env?.[approval].installed
                        ? 'Allow sign-in?'
                        : `Install ${PROVIDER_PRODUCT[approval]}?`}
                    </h2>
                    <p>
                      {env?.[approval].installed
                        ? `Superagent will start ${PROVIDER_PRODUCT[approval]}'s sign-in flow. You will sign in yourself in the window that opens.`
                        : `Superagent will download and install ${PROVIDER_PRODUCT[approval]} on ${THIS_COMPUTER}. Sign-in is a separate step.`}
                    </p>
                    <code>
                      {env?.[approval].installed
                        ? approval === 'codex'
                          ? 'codex app-server → account/login/start'
                          : approval === 'claude'
                            ? 'claude auth login'
                            : 'agy models'
                        : COPY[approval].manual}
                    </code>
                    <div className="onboarding-actions">
                      <button
                        className="onboarding-agent-btn quiet"
                        onClick={() => setApproval(null)}
                      >
                        Cancel
                      </button>
                      <button
                        className="onboarding-agent-btn"
                        onClick={() => {
                          const provider = approval
                          setApproval(null)
                          void connect(provider)
                        }}
                      >
                        {env?.[approval].installed ? 'Allow sign-in' : 'Allow install'}
                      </button>
                    </div>
                  </section>
                )}
                {error && (
                  <span role="alert" className="onboarding-agent-error">
                    {error}
                  </span>
                )}
              </div>
            )
          })}
        </div>

        {pathOffer && (
          <p className="onboarding-foot">
            Want <code>claude</code> to work in your own Terminal too?{' '}
            <button
              className="onboarding-agent-btn quiet"
              onClick={() => void window.cove.envAddToPath().then(() => setPathOffer(false))}
            >
              Add it to Terminal
            </button>
          </p>
        )}
        {checkError && (
          <p role="alert" className="onboarding-install-error">
            {checkError}
          </p>
        )}
      </div>
    )
  }

  const index = step === 'agents' ? 0 : step === 'conductor' ? 1 : total - 1

  // The footer's buttons stay the same elements from step to step, so the one just
  // pressed would keep the focus and a second Return would press the next step's
  // button. A new step starts with nothing focused: each step waits for its own click.
  useEffect(() => {
    ;(document.activeElement as HTMLElement | null)?.blur?.()
  }, [step])

  return (
    <div className="onboarding ob-shell">
      <section
        className="ob-frame"
        data-agent-off=""
        role="dialog"
        aria-label="Set up Superagent"
        data-step={step}
        data-testid="onboarding-frame"
      >
        <header className="ob-head">
          <span className="ob-step" data-testid="onboarding-step">
            Step {index + 1} of {total} ·{' '}
            {step === 'agents'
              ? 'Your agents'
              : step === 'conductor'
                ? 'The Conductor'
                : 'Your phone'}
          </span>
          <button className="ob-skip-all" onClick={onDone} data-testid="onboarding-skip-all">
            Skip setup
          </button>
        </header>

        <div className="ob-main">
          {/* The same picture on every step: a step only lights up its own part of it. */}
          <OnboardingExample
            focus={step === 'agents' ? 'agents' : 'conductor'}
            connected={
              env
                ? (Object.fromEntries(
                    AGENT_PROVIDERS.map((p) => [p, !!env[p]?.installed && !!env[p]?.loggedIn])
                  ) as Record<AgentProvider, boolean>)
                : null
            }
          />
          {/* The words cross-fade: the old step fades out as the new one fades in, in the
              same place, so there is never an empty frame between them. */}
          <div className="ob-stage">
            {[leaving, shown]
              .filter((k): k is BodyKey => !!k)
              .map((k) => (
                <div
                  key={k}
                  className={`ob-body ${k === leaving ? 'leaving' : 'entering'}`}
                  data-body={k}
                  inert={k === leaving}
                  aria-hidden={k === leaving}
                >
                  {body(k)}
                </div>
              ))}
          </div>
        </div>

        <footer className="ob-foot">
          <div className="ob-dots" aria-hidden="true">
            {Array.from({ length: total }, (_, i) => (
              <i key={i} className={index === i ? 'on' : ''} />
            ))}
          </div>
          <button className="ob-quiet" onClick={skipStep} data-testid="onboarding-skip">
            Skip
          </button>
          <span className="ob-gap" />
          {secondary && (
            <button
              className="ob-quiet"
              onClick={secondary.onClick}
              disabled={secondary.disabled}
              data-testid="onboarding-secondary"
            >
              {secondary.label}
            </button>
          )}
          <button
            className="ob-primary"
            onClick={primary.onClick}
            disabled={primary.disabled}
            data-testid={primary.testId}
          >
            {primary.label}
            {!primary.clickOnly && <kbd aria-hidden="true">↩</kbd>}
          </button>
        </footer>
      </section>
    </div>
  )
}
