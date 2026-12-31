/**
 * An agent's sign-in that stopped working, in words (2026-12-03).
 *
 * The person asked "show me how it looks like first" and got the CLI's raw
 * "Failed to authenticate: this login reached its time limit and cannot be
 * renewed. Run `claude auth login` …", then "Claude ended the turn without a
 * response", then nothing, while Settings said they were signed in. The
 * detector did not know that wording, so no account was marked and nothing
 * moved the chat. Every way a CLI says it was refused is matched here, and the
 * card and the Conductor's words come from the same place.
 */

/**
 * What the CLIs say when an account's credentials were refused (not that it
 * is out of allowance: that is `limitFromEvent`). Order does not matter; the
 * first match in the text is reported.
 */
const AUTH_FAILURE =
  /(failed to authenticate|(?:login|session|token|sign-?in)[^\n]{0,40}(?:reached its time limit|cannot be renewed|can ?not be refreshed|could not be refreshed)|cannot be renewed|invalid api key|invalid (?:oauth|bearer|access|auth|external auth) token|invalid authorization header|fix external auth token|replacement character|invalid[_ ]grant|authentication[_ ](?:error|failed)|oauth token (?:has )?(?:expired|been revoked|revoked|invalid)|(?:access |auth )?token (?:has )?expired|credentials? (?:have |has )?expired|not logged in|please run \/login|please log ?in|run `?claude (?:auth )?login`?|api error: 401|status(?: code)? 401|\b401\b[^\n]{0,20}unauthori[sz]ed|unauthori[sz]ed)/i

/** The line that says it, trimmed of colour codes; null when the text says nothing of the kind. */
export function authFailureIn(text: string): string | null {
  if (!text) return null
  const m = AUTH_FAILURE.exec(text)
  if (!m) return null
  const line = text
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.toLowerCase().includes(m[0].toLowerCase()))
  // eslint-disable-next-line no-control-regex
  return (line ?? m[0]).replace(/\x1b\[[0-9;]*m/g, '').slice(0, 160)
}

/** Who an account is to the person: its email when it has one, else its name. */
export function accountWho(a: { name: string; detail?: string | null }): string {
  const fromDetail = (a.detail ?? '').split(' · ')[0]?.trim()
  if (fromDetail && fromDetail.includes('@')) return fromDetail
  const fromName = a.name.split(' · ')[0]?.trim()
  return fromName || a.name
}

/** The card's one sentence. */
export function signInExpiredText(who: string): string {
  return `${who}'s sign-in expired. Sign in again to continue.`
}

/** The card's button, the phone's one option, and what its answer reads. */
export const SIGN_IN_LABEL = 'Sign in'

/** A reply from the phone (or a card) that means "sign it in", not a message for the agent. */
export function isSignInAnswer(text: string): boolean {
  return /^\s*sign ?in(?: again)?(?: on (?:the|my) mac)?\s*\.?\s*$/i.test(text)
}

/** The line a chat shows when it moved on by itself. `stopped`: by the person meanwhile, so nothing is sent again. */
export function authSwitchNote(from: string, to: string, stopped = false): string {
  return `${from}'s sign-in expired, so this chat moved to ${to}${stopped ? '' : ' and carries on'}.`
}

/** The line a chat shows when the same account worked again on a fresh start. */
export function authRefreshedNote(who: string, stopped = false): string {
  return `${who}'s sign-in was renewed${stopped ? '' : ', so the message was sent again'}.`
}

/** What Main is told when an agent of its project waits for a sign-in. */
export function authMainNotice(agent: string, who: string): string {
  return (
    `[Superagent] ${agent} stopped: ${who}'s sign-in expired and no other signed-in account could take it. ` +
    `Its card shows a Sign in button, and its message is sent again by itself once the person has signed in. ` +
    `Tell the person in one line: "${signInExpiredText(who)}" Do not resend or restart it yourself.`
  )
}

/** What main tells a chat's window about a refused sign-in (`accounts:auth`). */
export interface AuthNotice {
  chatId: string
  /**
   * checking: hold the generic error note back, recovery is under way. refreshed: the same
   * account works again; switched: moved to another account; both send the message again.
   * waiting: nothing worked; the Sign in card shows (from `accounts:auth-wait`).
   */
  phase: 'checking' | 'refreshed' | 'switched' | 'waiting'
  account: { id: string; who: string }
  switchedTo?: { id: string; who: string }
  /** The quiet line the chat shows. */
  note?: string
  /** What to send again: main's carry-on (same conversation) or the message itself. */
  carryOn?: { text: string; quiet: boolean; place?: number } | null
  /** The window owns the session: it restarts the agent and sends. Else main did. */
  byWindow: boolean
}

/** A chat that waits on a sign-in, as its window and card show it (`accounts:auth-wait`). */
export interface AuthWaitView {
  chatId: string
  accountId: string
  provider: string
  who: string
  since: number
}
