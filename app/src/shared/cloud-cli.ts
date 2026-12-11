/**
 * Cloud CLIs (AWS, Google Cloud, Azure): what Superagent shows about each and
 * the pure parsing of what they print. No secrets pass through here: only the
 * non-secret identity commands are ever asked (aws sts get-caller-identity,
 * gcloud config list, az account show), and the parsers keep a few named
 * fields and drop the rest (never keys, tokens, key ids or issuers).
 */

export const CLOUD_PROVIDERS = ['aws', 'gcloud', 'azure'] as const
export type CloudProvider = (typeof CLOUD_PROVIDERS)[number]

export const CLOUD_NAME: Record<CloudProvider, string> = {
  aws: 'AWS',
  gcloud: 'Google Cloud',
  azure: 'Azure'
}

/** The executable each CLI is called by. */
export const CLOUD_BIN: Record<CloudProvider, string> = {
  aws: 'aws',
  gcloud: 'gcloud',
  azure: 'az'
}

/** What the person can switch between, per provider. */
export const CLOUD_SCOPE_LABEL: Record<CloudProvider, string> = {
  aws: 'Profile',
  gcloud: 'Project',
  azure: 'Subscription'
}

export interface CloudChoice {
  /** What is passed to the CLI (a profile name, a project id, a subscription id). */
  id: string
  /** What the person reads. */
  label: string
}

export interface CloudState {
  provider: CloudProvider
  installed: boolean
  version: string | null
  signedIn: boolean
  /** Who the CLI is signed in as: an account id, an email, a user name. */
  account: string | null
  /** The active profile / project / subscription, as shown. */
  scope: string | null
  /** The id of the active scope, to mark it in a list. */
  scopeId: string | null
  /** Something went wrong that is not simply "signed out". */
  issue?: string
}

export interface CloudInstallRoute {
  /** brew / winget / a page */
  kind: 'brew' | 'winget' | 'page'
  label: string
  /** The command that will run, shown in the confirm (brew/winget only). */
  command?: string
  /** The official page, opened for `page`. */
  url?: string
}

const PAGE: Record<CloudProvider, string> = {
  aws: 'https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html',
  gcloud: 'https://cloud.google.com/sdk/docs/install',
  azure: 'https://learn.microsoft.com/cli/azure/install-azure-cli'
}
const BREW: Record<CloudProvider, string> = {
  aws: 'brew install awscli',
  gcloud: 'brew install --cask gcloud-cli',
  azure: 'brew install azure-cli'
}
const WINGET: Record<CloudProvider, string> = {
  aws: 'winget install -e --id Amazon.AWSCLI',
  gcloud: 'winget install -e --id Google.CloudSDK',
  azure: 'winget install -e --id Microsoft.AzureCLI'
}

/** The install routes for a platform, the quickest first, the official page always last. */
export function installRoutes(
  provider: CloudProvider,
  platform: NodeJS.Platform,
  haveBrew: boolean,
  haveWinget = true
): CloudInstallRoute[] {
  const routes: CloudInstallRoute[] = []
  if (platform === 'darwin' && haveBrew)
    routes.push({ kind: 'brew', label: 'Install with Homebrew', command: BREW[provider] })
  if (platform === 'win32' && haveWinget)
    routes.push({ kind: 'winget', label: 'Install with winget', command: WINGET[provider] })
  routes.push({ kind: 'page', label: 'Open the official install page', url: PAGE[provider] })
  return routes
}

/** A name that is safe to hand to a CLI as one argument (profile, project id, subscription). */
export function safeScopeId(value: unknown): value is string {
  return (
    typeof value === 'string' && /^[\w@.:/ \-+=,]{1,200}$/.test(value) && !value.startsWith('-')
  )
}

function json(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null
}

/** "aws-cli/2.15.30 Python/3.11 Darwin/23 …" → "2.15.30". */
export function parseAwsVersion(out: string): string | null {
  return out.match(/aws-cli\/(\d+\.\d+\.\d+)/)?.[1] ?? null
}
/** "Google Cloud SDK 467.0.0" → "467.0.0". */
export function parseGcloudVersion(out: string): string | null {
  return out.match(/Google Cloud SDK\s+(\d+\.\d+\.\d+)/)?.[1] ?? null
}
/** `az version -o json` → "2.58.0". */
export function parseAzVersion(out: string): string | null {
  const j = json(out) as Record<string, unknown> | null
  return str(j?.['azure-cli']) ?? out.match(/azure-cli\s+(\d+\.\d+\.\d+)/)?.[1] ?? null
}

/**
 * `aws sts get-caller-identity` → the account number and the name of who it is
 * (the last part of the ARN). UserId is dropped: it is not for display.
 */
export function parseAwsIdentity(out: string): { account: string; who: string } | null {
  const j = json(out) as Record<string, unknown> | null
  const account = str(j?.Account)
  if (!account) return null
  const arn = str(j?.Arn) ?? ''
  const who = arn.split(':').pop()?.split('/').slice(1).join('/') || arn
  return { account, who: who || account }
}

/** `gcloud config list --format=json` → the signed-in account and the active project. */
export function parseGcloudConfig(out: string): { account: string | null; project: string | null } {
  const core = (json(out) as { core?: Record<string, unknown> } | null)?.core
  return { account: str(core?.account), project: str(core?.project) }
}

export interface AzSub {
  id: string
  name: string
  isDefault: boolean
}
/** `az account show -o json` → the user and subscription. Tenant ids and tokens are not read. */
export function parseAzAccount(out: string): { user: string; sub: AzSub } | null {
  const j = json(out) as Record<string, unknown> | null
  const user = str((j?.user as Record<string, unknown> | undefined)?.name)
  const id = str(j?.id)
  if (!user || !id) return null
  return { user, sub: { id, name: str(j?.name) ?? id, isDefault: true } }
}

/** `az account list -o json` → the subscriptions one can switch to. */
export function parseAzSubscriptions(out: string): CloudChoice[] {
  const j = json(out)
  if (!Array.isArray(j)) return []
  const rows: CloudChoice[] = []
  for (const s of j as Record<string, unknown>[]) {
    const id = str(s?.id)
    if (id) rows.push({ id, label: str(s?.name) ?? id })
  }
  return rows
}

/** `aws configure list-profiles` → profile names, one per line. */
export function parseLines(out: string): CloudChoice[] {
  return out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && safeScopeId(l))
    .map((l) => ({ id: l, label: l }))
}

/** True when the output says nobody is signed in (as opposed to the CLI failing). */
export function saysSignedOut(text: string): boolean {
  return /please run 'az login'|az login|not logged in|run:?\s*aws (sso )?login|unable to locate credentials|no credentials|token has expired|sso session .* expired|you do not currently have an active account|gcloud auth login|expiredtoken|invalidclienttokenid|could not be found|error loading sso token/i.test(
    text
  )
}

/** The read-only picture for an agent: one line per connected provider, never a secret. */
export function describeForAgent(states: CloudState[]): string {
  const lines = states.map((s) => {
    const n = `${CLOUD_NAME[s.provider]} (${CLOUD_BIN[s.provider]})`
    if (!s.installed) return `${n}: not installed`
    if (!s.signedIn)
      return `${n}: installed${s.version ? ' ' + s.version : ''}, signed out${s.issue ? ' (' + s.issue + ')' : ''}`
    return `${n}: signed in as ${s.account ?? 'unknown'}; ${CLOUD_SCOPE_LABEL[s.provider].toLowerCase()} ${s.scope ?? 'none set'}`
  })
  return lines.join('\n')
}
