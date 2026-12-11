import { execFile, spawn } from 'child_process'
import { ipcMain, shell } from 'electron'
import { userShellPath } from './claude-cli'
import { kvDel, kvGet, kvSet } from './store'
import {
  CLOUD_PROVIDERS,
  describeForAgent,
  installRoutes,
  parseAwsIdentity,
  parseAwsVersion,
  parseAzAccount,
  parseAzSubscriptions,
  parseAzVersion,
  parseGcloudConfig,
  parseGcloudVersion,
  parseLines,
  safeScopeId,
  saysSignedOut,
  type CloudChoice,
  type CloudInstallRoute,
  type CloudProvider,
  type CloudState
} from '../shared/cloud-cli'

/**
 * The cloud CLIs on this Mac, next to the agents: is `aws`, `gcloud` or `az`
 * installed, who is it signed in as, and the controls to install, sign in,
 * switch and sign out.
 *
 * Only the CLIs' own non-secret identity commands are run (sts get-caller-identity,
 * config list, account show) and only a few named fields are kept: no key, token,
 * key id or issuer is ever read, stored, logged or sent to the window. Processes
 * are started without a shell on Mac and Linux; on Windows the CLIs are .cmd
 * scripts, so they go through cmd, with every argument checked first (safeScopeId).
 */

const IS_WIN = process.platform === 'win32'
const AWS_PROFILE_KEY = 'cloud.aws.profile'

/** The profile Superagent was told to use for AWS (shown to agents, who pass it as --profile). */
export function chosenAwsProfile(): string | null {
  const p = kvGet(AWS_PROFILE_KEY)
  return p && safeScopeId(p) ? p : null
}

/** The environment a cloud CLI runs in: the app's PATH plus the user's shell PATH. */
export function cloudEnv(): NodeJS.ProcessEnv {
  const sep = IS_WIN ? ';' : ':'
  const seen = new Set<string>()
  const path = [process.env.PATH ?? '', IS_WIN ? '' : (userShellPath() ?? '')]
    .join(sep)
    .split(sep)
    .filter((p) => p && !seen.has(p) && (seen.add(p), true))
    .join(sep)
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: path,
    AWS_PAGER: '',
    CLOUDSDK_CORE_DISABLE_PROMPTS: '1'
  }
  const profile = chosenAwsProfile()
  if (profile && !env.AWS_PROFILE) env.AWS_PROFILE = profile
  return env
}

interface Ran {
  ok: boolean
  /** The CLI could not be started at all (not installed). */
  missing: boolean
  out: string
  err: string
}

function quoteWin(a: string): string {
  return `"${a.replace(/"/g, '')}"`
}

function run(bin: string, args: string[], timeoutMs = 20000): Promise<Ran> {
  return new Promise((resolve) => {
    const useShell = IS_WIN
    execFile(
      useShell ? quoteWin(bin) : bin,
      useShell ? args.map(quoteWin) : args,
      {
        env: cloudEnv(),
        timeout: timeoutMs,
        encoding: 'utf8',
        shell: useShell,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024
      },
      (error, stdout, stderr) => {
        const code = (error as { code?: unknown } | null)?.code
        // 127 / 9009: a shell that did not find the program.
        const missing = code === 'ENOENT' || code === 127 || code === 9009
        resolve({ ok: !error, missing, out: String(stdout ?? ''), err: String(stderr ?? '') })
      }
    )
  })
}

async function probeAws(): Promise<CloudState> {
  const state: CloudState = {
    provider: 'aws',
    installed: false,
    version: null,
    signedIn: false,
    account: null,
    scope: null,
    scopeId: null
  }
  const v = await run('aws', ['--version'])
  if (!v.ok && v.missing) return state
  if (!v.ok && !v.out && !v.err) return state
  state.installed = true
  state.version = parseAwsVersion(v.out + v.err)
  const envProfile = cloudEnv().AWS_PROFILE ?? null
  state.scope = envProfile ?? 'default'
  state.scopeId = envProfile ?? 'default'
  const id = await run('aws', ['sts', 'get-caller-identity', '--output', 'json'], 25000)
  const parsed = id.ok ? parseAwsIdentity(id.out) : null
  if (parsed) {
    state.signedIn = true
    state.account = `${parsed.who} · ${parsed.account}`
  } else if (!saysSignedOut(id.err + id.out)) {
    state.issue = shortIssue(id.err || id.out || 'Could not check sign-in.')
  }
  return state
}

async function probeGcloud(): Promise<CloudState> {
  const state: CloudState = {
    provider: 'gcloud',
    installed: false,
    version: null,
    signedIn: false,
    account: null,
    scope: null,
    scopeId: null
  }
  const v = await run('gcloud', ['--version'], 30000)
  if (!v.ok && v.missing) return state
  if (!v.ok && !v.out && !v.err) return state
  state.installed = true
  state.version = parseGcloudVersion(v.out + v.err)
  const cfg = await run('gcloud', ['config', 'list', '--format=json'], 25000)
  if (cfg.ok) {
    const c = parseGcloudConfig(cfg.out)
    state.account = c.account
    state.signedIn = !!c.account
    state.scope = c.project
    state.scopeId = c.project
  } else state.issue = shortIssue(cfg.err || 'Could not read the configuration.')
  return state
}

async function probeAzure(): Promise<CloudState> {
  const state: CloudState = {
    provider: 'azure',
    installed: false,
    version: null,
    signedIn: false,
    account: null,
    scope: null,
    scopeId: null
  }
  const v = await run('az', ['version', '--output', 'json'], 30000)
  if (!v.ok && v.missing) return state
  if (!v.ok && !v.out && !v.err) return state
  state.installed = true
  state.version = parseAzVersion(v.out)
  const acc = await run('az', ['account', 'show', '--output', 'json'], 25000)
  const parsed = acc.ok ? parseAzAccount(acc.out) : null
  if (parsed) {
    state.signedIn = true
    state.account = parsed.user
    state.scope = parsed.sub.name
    state.scopeId = parsed.sub.id
  } else if (!saysSignedOut(acc.err + acc.out)) {
    state.issue = shortIssue(acc.err || 'Could not check sign-in.')
  }
  return state
}

/** An error line short enough for a card, and with nothing that looks like a secret. */
export function shortIssue(text: string): string {
  const line = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !/^traceback/i.test(l))
  return (line ?? 'Unknown error')
    .replace(/(?:AKIA|ASIA)[A-Z0-9]{12,}|eyJ[\w-]{20,}\.[\w.-]+|[A-Za-z0-9/+]{40,}/g, '…')
    .slice(0, 160)
}

const PROBES: Record<CloudProvider, () => Promise<CloudState>> = {
  aws: probeAws,
  gcloud: probeGcloud,
  azure: probeAzure
}

export async function cloudStatus(): Promise<CloudState[]> {
  return Promise.all(
    CLOUD_PROVIDERS.map((p) =>
      PROBES[p]().catch((): CloudState => ({
        provider: p,
        installed: false,
        version: null,
        signedIn: false,
        account: null,
        scope: null,
        scopeId: null
      }))
    )
  )
}

/** What an agent may see: provider, account, active profile/project. */
export async function cloudSummaryForAgent(): Promise<string> {
  return describeForAgent(await cloudStatus())
}

async function haveCommand(bin: string): Promise<boolean> {
  const r = await run(bin, ['--version'], 8000)
  return r.ok || !r.missing
}

export async function cloudInstallRoutes(provider: CloudProvider): Promise<CloudInstallRoute[]> {
  if (!CLOUD_PROVIDERS.includes(provider)) return []
  const brew = process.platform === 'darwin' ? await haveCommand('brew') : false
  const winget = IS_WIN ? await haveCommand('winget') : false
  return installRoutes(provider, process.platform, brew, winget)
}

export async function cloudInstall(
  provider: CloudProvider,
  kind: CloudInstallRoute['kind']
): Promise<{ ok: boolean; error?: string }> {
  const route = (await cloudInstallRoutes(provider)).find((r) => r.kind === kind)
  if (!route) return { ok: false, error: 'That install route is not available here.' }
  if (route.kind === 'page') {
    await shell.openExternal(route.url!)
    return { ok: true }
  }
  const parts = route.command!.split(' ')
  const r = await run(parts[0], parts.slice(1), 15 * 60 * 1000)
  return r.ok
    ? { ok: true }
    : { ok: false, error: shortIssue(r.err || r.out || 'The install failed.') }
}

/** Run a login in the background: the CLI opens the browser itself. */
function runLogin(bin: string, args: string[]): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    let err = ''
    let proc
    try {
      proc = spawn(IS_WIN ? quoteWin(bin) : bin, IS_WIN ? args.map(quoteWin) : args, {
        env: cloudEnv(),
        stdio: ['ignore', 'ignore', 'pipe'],
        shell: IS_WIN,
        windowsHide: true
      })
    } catch (e) {
      return resolve({ ok: false, error: (e as Error).message })
    }
    const timer = setTimeout(
      () => {
        proc.kill()
        resolve({ ok: false, error: 'Sign-in was not finished in 5 minutes.' })
      },
      5 * 60 * 1000
    )
    proc.stderr?.on('data', (d) => (err += String(d).slice(-2000)))
    proc.on('error', (e) => {
      clearTimeout(timer)
      resolve({ ok: false, error: e.message })
    })
    proc.on('exit', (code) => {
      clearTimeout(timer)
      resolve(
        code === 0
          ? { ok: true }
          : { ok: false, error: shortIssue(err || `Sign-in stopped (${code}).`) }
      )
    })
  })
}

/** A terminal window with a command in it, for the one setup that asks questions (aws configure sso). */
function openInTerminal(command: string): void {
  if (process.platform === 'darwin') {
    execFile(
      'osascript',
      [
        '-e',
        `tell application "Terminal" to activate`,
        '-e',
        `tell application "Terminal" to do script ${JSON.stringify(command)}`
      ],
      { env: cloudEnv() },
      () => undefined
    )
  } else if (IS_WIN) {
    spawn('cmd.exe', ['/c', 'start', 'cmd.exe', '/k', command], {
      detached: true,
      stdio: 'ignore',
      env: cloudEnv()
    }).unref()
  } else {
    spawn('x-terminal-emulator', ['-e', 'sh', '-c', `${command}; exec $SHELL`], {
      detached: true,
      stdio: 'ignore',
      env: cloudEnv()
    })
      .on('error', () => undefined)
      .unref()
  }
}

async function awsHasSso(profile: string): Promise<boolean> {
  for (const key of ['sso_session', 'sso_start_url']) {
    const r = await run('aws', ['configure', 'get', key, '--profile', profile])
    if (r.ok && r.out.trim()) return true
  }
  return false
}

export async function cloudSignIn(
  provider: CloudProvider
): Promise<{ ok: boolean; error?: string; terminal?: boolean }> {
  if (provider === 'gcloud') return runLogin('gcloud', ['auth', 'login'])
  if (provider === 'azure') return runLogin('az', ['login'])
  const profile = chosenAwsProfile() ?? 'default'
  if (await awsHasSso(profile)) return runLogin('aws', ['sso', 'login', '--profile', profile])
  // No SSO set up: the CLI's own guided setup, in a terminal. The app never takes keys.
  openInTerminal('aws configure sso')
  return { ok: true, terminal: true }
}

export async function cloudSignOut(
  provider: CloudProvider
): Promise<{ ok: boolean; error?: string }> {
  let r: Ran
  if (provider === 'gcloud') {
    r = await run('gcloud', ['auth', 'revoke', '--all'])
  } else if (provider === 'azure') {
    r = await run('az', ['logout'])
  } else {
    const profile = chosenAwsProfile()
    r = await run('aws', profile ? ['sso', 'logout', '--profile', profile] : ['sso', 'logout'])
    if (!r.ok)
      return {
        ok: false,
        error:
          'This profile signs in with keys kept in your AWS files, which Superagent does not touch. Remove them with aws configure, or switch profile.'
      }
  }
  return r.ok ? { ok: true } : { ok: false, error: shortIssue(r.err || r.out) }
}

export async function cloudChoices(provider: CloudProvider): Promise<CloudChoice[]> {
  if (provider === 'aws') {
    const r = await run('aws', ['configure', 'list-profiles'])
    return r.ok ? parseLines(r.out) : []
  }
  if (provider === 'gcloud') {
    const r = await run(
      'gcloud',
      ['projects', 'list', '--format=value(projectId)', '--limit=100'],
      30000
    )
    return r.ok ? parseLines(r.out) : []
  }
  const r = await run('az', ['account', 'list', '--output', 'json'], 30000)
  return r.ok ? parseAzSubscriptions(r.out) : []
}

export async function cloudSwitch(
  provider: CloudProvider,
  id: string
): Promise<{ ok: boolean; error?: string }> {
  if (!safeScopeId(id)) return { ok: false, error: 'That name is not valid.' }
  if (provider === 'aws') {
    // Not a CLI setting: Superagent keeps it, shows it, and tells agents to pass --profile.
    if (id === 'default') kvDel(AWS_PROFILE_KEY)
    else kvSet(AWS_PROFILE_KEY, id)
    return { ok: true }
  }
  const r =
    provider === 'gcloud'
      ? await run('gcloud', ['config', 'set', 'project', id])
      : await run('az', ['account', 'set', '--subscription', id])
  return r.ok ? { ok: true } : { ok: false, error: shortIssue(r.err || r.out) }
}

export function registerCloudIpc(): void {
  const prov = (p: unknown): CloudProvider | null =>
    CLOUD_PROVIDERS.includes(p as CloudProvider) ? (p as CloudProvider) : null
  ipcMain.handle('cloud:status', () => cloudStatus())
  ipcMain.handle('cloud:install-routes', (_e, p) => (prov(p) ? cloudInstallRoutes(prov(p)!) : []))
  ipcMain.handle('cloud:install', (_e, p, kind) =>
    prov(p) ? cloudInstall(prov(p)!, kind) : { ok: false, error: 'Unknown provider.' }
  )
  ipcMain.handle('cloud:sign-in', (_e, p) =>
    prov(p) ? cloudSignIn(prov(p)!) : { ok: false, error: 'Unknown provider.' }
  )
  ipcMain.handle('cloud:sign-out', (_e, p) =>
    prov(p) ? cloudSignOut(prov(p)!) : { ok: false, error: 'Unknown provider.' }
  )
  ipcMain.handle('cloud:choices', (_e, p) => (prov(p) ? cloudChoices(prov(p)!) : []))
  ipcMain.handle('cloud:switch', (_e, p, id) =>
    prov(p) ? cloudSwitch(prov(p)!, String(id)) : { ok: false, error: 'Unknown provider.' }
  )
}
