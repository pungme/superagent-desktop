/**
 * Where a build stands at Apple, in words. Pure: main/app-store-connect.ts reads App Store Connect, this
 * says it. The states are those of Apple's OpenAPI specification 4.6.1 (InternalBetaState,
 * ExternalBetaState, AppVersionState, Build.processingState); one it does not know is quoted, never guessed.
 */

/** How it looks beside the word, which says it alone too. 'off': over, or nothing known. */
export type StatusTone = 'good' | 'now' | 'wait' | 'bad' | 'off'

export interface BuildStatus {
  word: string
  tone: StatusTone
}

/** On a row of the Builds page, and sent to the phone as it is. */
export interface AppleStatus extends BuildStatus {
  /** App Store Connect has a build of this commit. Else the word says there is none. */
  found: boolean
  /** "1.0.7 (231)" */
  name?: string
  /** Testing and the App Store apart, a line each. */
  detail?: string
}

/** One build as App Store Connect gives it. */
export interface AppleFacts {
  app: string
  platform?: string
  version?: string
  number: string
  uploadedAt: number
  processing?: string
  expired?: boolean
  internal?: string
  external?: string
  /** The state of the App Store version it is attached to. */
  store?: string
}

/** What the page knows of its connection to App Store Connect; absent: there is none. */
export interface AppleLink {
  /** The last look, and whether Apple answered it. */
  at: number
  ok: boolean
  /** 'silent': no answer. 'refused': the key is not accepted. 'forbidden': its role is too small, or an
   *  agreement is open. 'locked': the kept key cannot be read just now. */
  problem?: AppleProblem
  /** Connected, and Apple has not answered yet for the first time. */
  asking?: true
  /** The last look Apple answered: the statuses shown are from then. */
  checkedAt?: number
}
export type AppleProblem = 'silent' | 'refused' | 'forbidden' | 'locked'

const s = (word: string, tone: StatusTone): BuildStatus => ({ word, tone })

const quoted = (state: string): BuildStatus =>
  s(
    `Apple says “${state
      .replace(/[^A-Za-z]+/g, ' ')
      .trim()
      .toLowerCase()
      .slice(0, 40)}”`,
    'off'
  )

const STORE: Record<string, BuildStatus> = {
  WAITING_FOR_REVIEW: s('Waiting for App Store review', 'wait'),
  IN_REVIEW: s('In App Store review', 'now'),
  WAITING_FOR_EXPORT_COMPLIANCE: s('In export compliance review', 'wait'),
  ACCEPTED: s('Accepted, not released', 'wait'),
  PENDING_DEVELOPER_RELEASE: s('Approved, not released yet', 'wait'),
  PENDING_APPLE_RELEASE: s('Approved, held by Apple', 'wait'),
  PROCESSING_FOR_DISTRIBUTION: s('Approved, going live', 'now'),
  READY_FOR_DISTRIBUTION: s('Live on the App Store', 'good'),
  REPLACED_WITH_NEW_VERSION: s('Replaced on the App Store', 'off'),
  REJECTED: s('Refused by App Review', 'bad'),
  METADATA_REJECTED: s('App Store details refused', 'bad'),
  INVALID_BINARY: s('Invalid for the App Store', 'bad')
}
/** Nothing is under way at the App Store: what testers have says more. */
const STORE_IDLE: Record<string, string> = {
  PREPARE_FOR_SUBMISSION: 'Being prepared, not submitted',
  READY_FOR_REVIEW: 'Ready, not submitted',
  DEVELOPER_REJECTED: 'Withdrawn from review'
}

const TESTING: Record<string, BuildStatus> = {
  PROCESSING: s('Processing at Apple', 'now'),
  PROCESSING_EXCEPTION: s('Processing failed at Apple', 'bad'),
  MISSING_EXPORT_COMPLIANCE: s('Needs export compliance', 'bad'),
  IN_EXPORT_COMPLIANCE_REVIEW: s('In export compliance review', 'wait'),
  EXPIRED: s('Expired', 'off')
}
const EXTERNAL: Record<string, BuildStatus> = {
  ...TESTING,
  BETA_REJECTED: s('Refused for external testers', 'bad'),
  WAITING_FOR_BETA_REVIEW: s('Waiting for Apple’s review', 'wait'),
  IN_BETA_REVIEW: s('In Apple’s review', 'now'),
  BETA_APPROVED: s('Approved for external testers', 'good'),
  READY_FOR_BETA_TESTING: s('Ready for external testers', 'good'),
  IN_BETA_TESTING: s('With external testers', 'good')
}
/** Nobody outside the team is meant to have it yet: the team's own testing says more. */
const EXTERNAL_IDLE: Record<string, string> = {
  READY_FOR_BETA_SUBMISSION: 'Not submitted',
  NOT_APPLICABLE: 'Not for external testers'
}
const INTERNAL: Record<string, BuildStatus> = {
  ...TESTING,
  READY_FOR_BETA_TESTING: s('Ready for internal testers', 'good'),
  IN_BETA_TESTING: s('With internal testers', 'good')
}

const has = <T>(o: Record<string, T>, k: string): T | undefined =>
  Object.hasOwn(o, k) ? o[k] : undefined

/** One build's status: the App Store before testers, testers outside before the team. */
export function appleStatus(f: AppleFacts): BuildStatus {
  if (f.store && !has(STORE_IDLE, f.store)) return has(STORE, f.store) ?? quoted(f.store)
  if (f.expired || f.external === 'EXPIRED' || f.internal === 'EXPIRED') return TESTING.EXPIRED
  if (f.processing === 'PROCESSING') return TESTING.PROCESSING
  if (f.processing === 'FAILED') return TESTING.PROCESSING_EXCEPTION
  if (f.processing === 'INVALID') return s('Refused: invalid build', 'bad')
  if (f.external && !has(EXTERNAL_IDLE, f.external))
    return has(EXTERNAL, f.external) ?? quoted(f.external)
  if (f.internal) return has(INTERNAL, f.internal) ?? quoted(f.internal)
  return s('At Apple, status not given', 'off')
}

const PLATFORM: Record<string, string> = {
  IOS: 'iPhone',
  MAC_OS: 'Mac',
  TV_OS: 'Apple TV',
  VISION_OS: 'Vision Pro'
}
const TONES: StatusTone[] = ['bad', 'wait', 'now', 'good', 'off']

/** What a commit's builds came to: one word where they agree, else each platform's (or app's) own. */
export function appleRow(builds: AppleFacts[]): AppleStatus {
  // Built twice from one commit: the newest of each app and platform counts.
  const newest = new Map<string, AppleFacts>()
  for (const b of builds.toSorted((x, y) => x.uploadedAt - y.uploadedAt))
    newest.set(`${b.app}\n${b.platform ?? ''}`, b)
  const all = [...newest.values()].sort((a, b) =>
    `${a.app}${a.platform}`.localeCompare(`${b.app}${b.platform}`)
  )
  const apps = new Set(all.map((b) => b.app)).size
  const label = (b: AppleFacts): string => {
    const p = has(PLATFORM, b.platform ?? '') ?? ''
    return apps > 1 ? [b.app, p].filter(Boolean).join(' ') : p || b.app
  }
  const each = all.map((b) => ({ b, ...appleStatus(b) }))
  const agree = new Set(each.map((x) => x.word)).size === 1
  const names = [...new Set(all.map((b) => (b.version ? `${b.version} (${b.number})` : `Build ${b.number}`)))]
  const lines = all.flatMap((b) => {
    const pre = all.length > 1 ? `${label(b)}, ` : ''
    const say = (
      where: string,
      state: string | undefined,
      idle: Record<string, string>,
      busy: Record<string, BuildStatus>
    ): string[] =>
      state
        ? [`${pre}${where}: ${has(idle, state) ?? has(busy, state)?.word ?? quoted(state).word}`]
        : []
    return [
      ...say('App Store', b.store, STORE_IDLE, STORE),
      ...say('External testing', b.external, EXTERNAL_IDLE, EXTERNAL),
      ...say('Internal testing', b.internal, {}, INTERNAL)
    ]
  })
  return {
    found: true,
    word: agree ? each[0].word : each.map((x) => `${label(x.b)}: ${x.word}`).join(' · '),
    tone: agree ? each[0].tone : TONES.find((t) => each.some((x) => x.tone === t))!,
    name: names.join(' / '),
    ...(lines.length ? { detail: lines.join('\n') } : {})
  }
}

/** No build of this commit at Apple. `going`: its Xcode Cloud run has not ended, so one may still come. */
export function notAtApple(going: boolean): AppleStatus {
  return going
    ? { found: false, word: 'Built, not at Apple yet', tone: 'now' }
    : { found: false, word: 'Built, not found at Apple', tone: 'off' }
}

/** Apple has more runs than are read, and this commit is in none of those that were. */
export const APPLE_UNKNOWN: AppleStatus = {
  found: false,
  word: 'Built, status not known',
  tone: 'off'
}

/** Why the statuses are not from now; `when` is the day they are from, '' when there are none. */
export function appleProblemWord(problem: AppleProblem, when: string): string {
  const why = {
    silent: 'App Store Connect didn’t answer.',
    refused: 'Apple doesn’t accept the saved key any more.',
    forbidden: 'The key may not read builds: its role is too small, or an agreement is open.',
    locked: 'The saved key can’t be read just now.'
  }[problem]
  return when ? `${why} Statuses are from ${when}.` : `${why} Statuses at Apple are not known.`
}
