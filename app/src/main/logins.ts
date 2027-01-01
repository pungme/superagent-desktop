import { app, BrowserWindow, ipcMain, safeStorage } from 'electron'
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'crypto'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { LoginVault, sealedGenStore, type Cipher, type GenStore } from './login-vault'
import { fillLogin, type FillOutcome } from './login-fill'
import { totpCode, totpSecondsLeft } from './totp'
import {
  agentActing,
  clearSiteCache,
  isSealed,
  loginPage,
  sealPane,
  unsealPane
} from './automation'
import { paneIdOfWebContents } from './browser'
import { registerLoginHand, siteOfFrame } from './login-hand'
import { isKnownIncognito, namesIncognito } from './incognito-ids'
import { HELD_MESSAGE, holdHooks, isHeld } from './login-hold'
import { callerAllowed } from './peer-pid'
import { findOnDisk } from './login-disk'
import { requestLoginApproval, TOOL_WAIT_MS } from './hooks'
import { isWatchTurn } from './watch-turn'
import { askSecure, openOn } from './secure-ask'
import { broadcastToWindows, workspaceIdFromPane } from './util'
import {
  askLine,
  auditLine,
  inScope,
  originAllowed,
  originOf,
  pageKey,
  redactSecrets,
  siteOf,
  type LoginInput,
  type LoginMeta
} from '../shared/logins'
import { watchSecretWhy } from '../shared/watch-message'

/**
 * Saved logins: the vault, the agent's two tools (logins_list, sign_in), the
 * Settings IPC and the "Save this login?" offer. See shared/logins.ts for the
 * rules and login-fill.ts for the filling.
 */

// --- The vault --------------------------------------------------------------

/**
 * The key: Electron's safeStorage, whose key the macOS Keychain keeps for
 * Superagent. A test instance (unpackaged, COVE_USER_DATA) never touches the
 * Keychain: it seals with a key of its own in its throwaway data folder.
 */
export function cipher(): Cipher | null {
  if (!app.isReady()) return null
  if (!app.isPackaged && process.env.COVE_USER_DATA) return testCipher()
  if (!safeStorage.isEncryptionAvailable()) return null
  return {
    seal: (text) => safeStorage.encryptString(text),
    open: (bytes) => {
      try {
        return safeStorage.decryptString(bytes)
      } catch {
        return null
      }
    }
  }
}

function testCipher(): Cipher {
  const keyFile = join(app.getPath('userData'), 'logins.test-key')
  if (!existsSync(keyFile)) writeFileSync(keyFile, randomBytes(32), { mode: 0o600 })
  const key = readFileSync(keyFile)
  return {
    seal: (text) => {
      const iv = randomBytes(12)
      const c = createCipheriv('aes-256-gcm', key, iv)
      const body = Buffer.concat([c.update(text, 'utf8'), c.final()])
      return Buffer.concat([iv, c.getAuthTag(), body])
    },
    open: (bytes) => {
      try {
        const d = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
        d.setAuthTag(bytes.subarray(12, 28))
        return Buffer.concat([d.update(bytes.subarray(28)), d.final()]).toString('utf8')
      } catch {
        return null
      }
    }
  }
}

/**
 * Where the vault's generation count lives (login-vault.ts GenStore): a Keychain
 * item read and written by this process through native/keychain.node, so its
 * access list names Superagent and a `security` command from an agent's shell
 * makes macOS ask. A test instance keeps it in a file of its throwaway folder.
 */
const GEN_SERVICE = 'Superagent Logins Guard'
const GEN_ACCOUNT = 'vault-generation'
interface KeychainModule {
  get(service: string, account: string): string | null
  set(service: string, account: string, value: string): boolean
}
let keychainMod: KeychainModule | null | undefined
function keychain(): KeychainModule | null {
  if (keychainMod !== undefined) return keychainMod
  keychainMod = null
  if (process.platform !== 'darwin') return null
  const candidates = app.isPackaged
    ? [join(process.resourcesPath, 'keychain.node')]
    : [join(__dirname, '../../native/keychain.node'), join(process.cwd(), 'native/keychain.node')]
  const path = candidates.find((p) => existsSync(p))
  if (!path) return null
  try {
    const m = { exports: {} as KeychainModule }
    process.dlopen(m as unknown as NodeJS.Module, path)
    keychainMod = m.exports
  } catch (err) {
    console.error('[logins] keychain module could not load:', String(err))
  }
  return keychainMod
}

function genRaw(
  account = GEN_ACCOUNT,
  testFile = 'logins.test-gen'
): { get(): string | null | 'unavailable'; set(value: string): boolean } {
  if (!app.isPackaged && process.env.COVE_USER_DATA) {
    const file = join(app.getPath('userData'), testFile)
    return {
      get: () => (existsSync(file) ? readFileSync(file, 'utf8') : null),
      set: (v) => (writeFileSync(file, v, { mode: 0o600 }), true)
    }
  }
  return {
    get: () => {
      const k = keychain()
      return k ? k.get(GEN_SERVICE, account) : 'unavailable'
    },
    set: (v) => !!keychain()?.set(GEN_SERVICE, account, v)
  }
}

/** The same count for the kept keys (key-vault.ts). */
export function keyGens(): GenStore {
  return sealedGenStore(genRaw('keys-generation', 'keys.test-gen'), cipher, 'superagent-keys-gen')
}

/** And for what the person allowed their own apps (app-mac-store.ts). */
export function appGens(): GenStore {
  return sealedGenStore(genRaw('apps-generation', 'apps.test-gen'), cipher, 'superagent-apps-gen')
}

let theVault: LoginVault | null = null
function vault(): LoginVault {
  if (!theVault)
    theVault = new LoginVault(
      join(app.getPath('userData'), 'logins.vault'),
      cipher,
      Date.now,
      sealedGenStore(genRaw(), cipher)
    )
  return theVault
}

/**
 * Every text an agent's tool call returns goes through here (mcp.ts): a stored
 * secret in it, in any of the forms secretForms knows, becomes "[hidden by
 * Superagent]". The seal is the wall; this is the net behind it.
 */
/** 2FA codes Superagent typed lately: hidden from agents while they could still work. */
const recentCodes = new Map<string, number>()
const CODE_HIDE_MS = 90_000

function rememberCode(code: string): void {
  recentCodes.set(code, Date.now() + CODE_HIDE_MS)
}

export function scrubForAgent(text: string): string {
  return hideKeys(scrubLogins(text))
}

/** The kept keys' part of the scrub (handed in by keys.ts, which imports this file). */
let hideKeys: (text: string) => string = (t) => t
export function setKeyScrub(fn: (text: string) => string): void {
  hideKeys = fn
}

function scrubLogins(text: string): string {
  const now = Date.now()
  for (const [c, until] of recentCodes) if (until < now) recentCodes.delete(c)
  const codes = [...recentCodes.keys()]
  if (!theVault) return codes.length ? redactSecrets(text, codes) : text
  return redactSecrets(text, [...theVault.secrets(), ...codes])
}

function changed(): void {
  broadcastToWindows('logins:changed', null)
}

// --- The agent's tools ------------------------------------------------------

/** The agent processes of a chat (agent.ts `agentPidsOf`, handed in by index.ts; none until then). */
let agentPidsProbe: (chatId: string) => number[] = () => []
export function setAgentPidsProbe(fn: (chatId: string) => number[]): void {
  agentPidsProbe = fn
}
/** A test run (unpackaged, own userData) names its stand-in caller per chat. */
const testCallers = new Map<string, number[]>()
export function agentPidsFor(chatId: string): number[] {
  return [...agentPidsProbe(chatId), ...(testCallers.get(chatId) ?? [])]
}

const projectOf = (paneOrWs: string): string => workspaceIdFromPane(paneOrWs)

function findLogin(list: LoginMeta[], key: string): LoginMeta | undefined {
  const k = key.trim().toLowerCase()
  return (
    list.find((l) => l.id === key) ??
    list.find((l) => l.name.toLowerCase() === k) ??
    list.find((l) => l.origins.some((o) => siteOf(o).toLowerCase() === k))
  )
}

/** Which agents are signing in right now, so one chat cannot start two at once. */
const busy = new Set<string>()

export function audit(chatId: string | null, text: string): void {
  if (!chatId) return
  broadcastToWindows('chat:notice', { chatId, text })
  void import('./companion/log')
    .then(({ record }) => record(chatId, { kind: 'notice', text }))
    .catch(() => {})
}

const HANDOVER: Partial<Record<Exclude<FillOutcome, { ok: true }>['code'], string>> = {
  captcha: ' Hand it to the person with browser_ask_user.',
  'needs-code': ' Hand the code to the person with browser_ask_user.',
  'frame-only': ' Hand the sign-in to the person with browser_ask_user.',
  stuck:
    ' If the page asks for something only a person can give (a passkey, a check), use browser_ask_user.',
  rejected: ' Tell the person the saved login may be out of date (Settings → Logins).',
  'not-sign-in':
    ' Superagent fills only sign-in forms; hand this one to the person with browser_ask_user.'
}

const NO_ALWAYS_INCOGNITO =
  'Always for this project is off in an incognito chat: it would keep this site after the chat.'

export function registerLoginTools(
  server: McpServer,
  ctx: {
    /** The chat's own pane (`ws::chat`): sealed as a whole, tabs included. */
    basePane: string
    /** The tab the agent drives now. */
    pane: () => string
    chatId: string
    /** The process on the other end of this request (peer-pid.ts). */
    callerPid: () => Promise<number | null>
  }
): void {
  const project = projectOf(ctx.basePane)
  const text = (t: string): { content: { type: 'text'; text: string }[] } => ({
    content: [{ type: 'text', text: scrubForAgent(t) }]
  })

  server.registerTool(
    'logins_list',
    {
      description:
        'The saved logins this project may use (Settings → Logins). You never see a password: name one to sign_in and Superagent fills it in the page itself. Never ask the person to type or paste a password into the chat, and never write one into a file (no credentials.md); ask them to save it in Settings → Logins instead.',
      inputSchema: {}
    },
    async () => {
      if (!vault().ready())
        return text('Saved logins are not available yet (the Keychain key is not ready).')
      const mine = vault()
        .list()
        .filter((l) => inScope(l, project))
      if (!mine.length)
        return text(
          'No saved logins for this project. If a site needs one, ask the person to add it in Settings → Logins (or to sign in by hand with browser_ask_user). Never ask for the password in the chat.'
        )
      return text(
        JSON.stringify(
          mine.map((l) => ({
            login: l.name,
            sites: l.origins,
            twoFactor: l.hasTotp,
            here: !isWatchTurn(ctx.chatId) && l.allowedIn.includes(project)
              ? 'allowed on the sign-in page the person approved (another page asks again)'
              : 'asks the person first'
          })),
          null,
          1
        )
      )
    }
  )

  server.registerTool(
    'sign_in',
    {
      description:
        "Sign in to the site open in your browser with a saved login (from logins_list): Superagent loads the sign-in page fresh, fills the user name, password and, when saved, the 2FA code itself, and sends the form. You get only whether it worked. First open the site's sign-in page with browser_navigate. The first use in a project asks the person. Passkeys, captchas, codes sent by text or email, and payment details stay the person's: use browser_ask_user for those.",
      inputSchema: {
        login: z.string().describe('The login, by its name from logins_list')
      }
    },
    async ({ login: key }, extra) => {
      // Only the agent process Superagent started for this chat, through its own tool
      // calls: not its shell (a curl with this address), not another project's agent
      // holding a copy of this chat's address. The token alone proves neither.
      if (!callerAllowed(await ctx.callerPid(), agentPidsFor(ctx.chatId)))
        return text(
          "Not signed in: sign_in answers only this chat's own agent through its tools, not a shell command or another conversation."
        )
      if (!vault().ready())
        return text('Saved logins are not available yet (the Keychain key is not ready).')
      const mine = vault()
        .list()
        .filter((l) => inScope(l, project))
      const meta = findLogin(mine, key)
      if (!meta)
        return text(
          mine.length
            ? `No saved login “${key}” for this project. These are: ${mine.map((l) => `“${l.name}”`).join(', ')}.`
            : 'No saved logins for this project. Ask the person to add one in Settings → Logins.'
        )
      // A page the person filled and left alone is emptied and let go first.
      if (isHeld(ctx.basePane)) await holdHooks.settle(ctx.basePane)
      if (isHeld(ctx.basePane)) return text(HELD_MESSAGE)
      if (busy.has(ctx.basePane))
        return text('A sign-in is already running in this chat. Wait for it.')
      busy.add(ctx.basePane)
      try {
        const pane = ctx.pane()
        const at = await (await loginPage(pane)).url()
        const origin = originOf(at)
        if (!originAllowed(meta.origins, at))
          return text(
            `Not signed in: this page is on ${origin ? siteOf(origin) : 'no website'}, and “${meta.name}” is only filled on ${meta.origins.map(siteOf).join(', ')}. Open its sign-in page there first (browser_navigate), then call sign_in again.`
          )
        let how: 'once' | 'always' | 'remembered' = 'remembered'
        const pageAt = pageKey(at)!
        // Work an Apple Watch message started: a kept yes does not count, and this one is not kept.
        const watch = isWatchTurn(ctx.chatId)
        if (watch || !vault().allowedAt(meta.id, project, pageAt)) {
          const asker = ctx.chatId ?? ctx.basePane
          const line = askLine(meta, origin!, pageAt)
          // It would write the site down for good, and an incognito chat leaves nothing.
          const noAlways =
            isKnownIncognito(asker) || namesIncognito(ctx.basePane) ? NO_ALWAYS_INCOGNITO : undefined
          const answer = await askSecure(
            {
              chatId: asker,
              workspaceId: project,
              mark: `${watch ? 'watch ' : ''}login ${meta.id} ${meta.updatedAt} ${project} ${pageAt}`,
              open: (signal, life) =>
                requestLoginApproval(project, asker, line, signal, {
                  ...life,
                  ...(watch ? { why: watchSecretWhy('login') } : {})
                }, noAlways),
              about: `this: ${line}`,
              thenCall: `Open ${pageAt} if it is not open any more, then call sign_in with “${meta.name}” again.`,
              signed: true,
              ...(watch || noAlways
                ? {}
                : {
                    onAlways: () => {
                      vault().allow(meta.id, project, pageAt)
                      return vault().allowedAt(meta.id, project, pageAt)
                    }
                  }, noAlways),
              still: () => vault().list().some((l) => l.id === meta.id && l.updatedAt === meta.updatedAt)
            },
            extra.signal,
            TOOL_WAIT_MS
          )
          if (answer === 'cancelled') return text('Not signed in: the call was cancelled.')
          if (answer === 'full')
            return text(
              'Not signed in: this chat already has several such questions open. Wait for those.'
            )
          if (answer === 'waiting')
            return text(
              `Not signed in yet: nobody has answered. The question stays open ${openOn(asker, ctx.basePane)}. Tell the person in one line what waits for their yes, then carry on with what does not need it, or end your turn: Superagent sends you a message when they answer. Do not ask again before that.`
            )
          if (answer === 'deny' || answer === 'changed') {
            audit(ctx.chatId, auditLine(meta, origin!, 'once', 'denied'))
            return text(
              `Not signed in: the person said no to using “${meta.name}”. Don't ask again for this; carry on without it or ask them what to do.`
            )
          }
          // Watch work always asks; hour/changed are key-only answers.
          how = !watch && !noAlways && answer === 'always' ? 'always' : 'once'
          if (how === 'always') vault().allow(meta.id, project, pageAt)
        }
        const record = vault().get(meta.id)
        if (!record) return text('Not signed in: that login was just removed.')
        // The yes was for that page: another one opened meanwhile asks for itself.
        if (pageKey(await (await loginPage(pane)).url()) !== pageAt)
          return text(
            'Not signed in: the page changed while the question was open. Open the sign-in page and call sign_in again.'
          )
        if (await (await loginPage(pane)).devtoolsOpen())
          return text(
            'Not signed in: developer tools are open in this browser, and they would keep what is typed. Ask the person to close them, or hand the sign-in over with browser_ask_user.'
          )
        // The person filled one here themselves while this waited for their yes.
        if (isHeld(ctx.basePane)) return text(HELD_MESSAGE)
        sealPane(ctx.basePane)
        let out: FillOutcome
        const page = await loginPage(pane)
        try {
          out = await fillLogin(page, record, {
            code: async () => {
              // A code about to change is not typed: wait for the next one.
              if (totpSecondsLeft() < 4)
                await new Promise((r) => setTimeout(r, totpSecondsLeft() * 1000 + 300))
              const code = totpCode(record.totp!)
              rememberCode(code)
              return code
            }
          })
          // What the site sent back while signing in (a page echoing it, an address carrying
          // it) is not left in the disk cache; again a moment later for requests still landing.
          await page.clearCache(record.origins)
          setTimeout(() => void page.clearCache(record.origins), 4000).unref?.()
        } finally {
          unsealPane(ctx.basePane)
        }
        vault().markUsed(meta.id, project)
        changed()
        // Afterwards, once Chromium had time to write: did the password reach disk anyway?
        void checkDisk(page, meta.id, meta.name, record.password, origin!, ctx.chatId)
        if (out.ok) {
          audit(ctx.chatId, auditLine(meta, origin!, how, 'signed-in'))
          return text(`Signed in to ${siteOf(origin!)} with “${meta.name}”. Now at ${out.url}`)
        }
        audit(ctx.chatId, auditLine(meta, origin!, how, 'failed', out.why))
        return text(`Not signed in: ${out.why}.${HANDOVER[out.code] ?? ''}`)
      } catch (e) {
        return text(
          `Not signed in: ${e instanceof Error && /browser|pane|stopped/i.test(e.message) ? e.message : 'the page could not be reached'}`
        )
      } finally {
        busy.delete(ctx.basePane)
      }
    }
  )
}

/** Chromium writes site storage to disk seconds after a change; look after that. */
const DISK_CHECK_MS = Number(
  process.env.COVE_USER_DATA && !app.isPackaged ? (process.env.COVE_E2E_DISK_MS ?? 8000) : 8000
)

/**
 * A site that copied the password into its own storage: Superagent removed it while
 * filling, which normally beats Chromium's write to disk. When it did not, the old
 * bytes stay in the browser's database files until Chromium compacts them, and no
 * API removes them. Not hidden: the login is marked (Settings shows the site) and
 * the chat says so.
 */
async function checkDisk(
  page: Pick<Awaited<ReturnType<typeof loginPage>>, 'storageRoots' | 'flushStorage'>,
  id: string,
  name: string,
  password: string,
  origin: string,
  chatId: string | null
): Promise<void> {
  await new Promise((r) => setTimeout(r, DISK_CHECK_MS))
  try {
    await page.flushStorage()
    await new Promise((r) => setTimeout(r, 500))
    const found = await findOnDisk(page.storageRoots(), [password])
    if (!found.length) return
    const site = siteOf(origin)
    vault().markOnDisk(id, site)
    changed()
    audit(
      chatId,
      `⚠ ${site} kept the password of “${name}” in its own storage, and a copy reached the browser's files on disk before Superagent could remove it. It can't be wiped from there safely: change that password (Settings → Logins shows the site).`
    )
  } catch {
    // a pane that went away: nothing to look at
  }
}

// --- "Save this login?" ----------------------------------------------------

interface Offer {
  id: string
  paneId: string
  origin: string
  username: string
  password: string
  existingId?: string
  at: number
}
const offers = new Map<string, Offer>()
const OFFER_TTL_MS = 10 * 60_000

function chatOfPane(paneId: string): { workspaceId: string; chatId: string | null } {
  const [ws, chat] = paneId.split('::')
  return { workspaceId: ws, chatId: chat ?? null }
}

/** The user name typed in the first of two steps, per pane, for the password that follows. */
const stepUsers = new Map<string, { origin: string; username: string; at: number }>()
const STEP_MS = 5 * 60_000
function stepUser(paneId: string, origin: string): string {
  const s = stepUsers.get(paneId)
  return s && s.origin === origin && Date.now() - s.at < STEP_MS ? s.username : ''
}
function noteStepUser(e: Electron.IpcMainEvent, raw: unknown): void {
  const site = siteOfFrame(e.senderFrame)
  const paneId = paneIdOfWebContents(e.sender)
  if (!site.ok || !paneId || namesIncognito(paneId) || agentActing(paneId) || isSealed(paneId)) return
  const username = (raw as { username?: unknown } | null)?.username
  if (typeof username !== 'string' || !username) return
  stepUsers.set(paneId, { origin: site.origin, username: username.slice(0, 300), at: Date.now() })
}

/**
 * The person signed in by hand in the built-in browser (the pane's preload saw
 * a real submit with a password). In a frame too, when everything around it is the
 * same site (shared/login-offer.ts); the site named and saved is the frame's own
 * origin, read from the browser. Offered in that chat;
 * the password stays here, in memory, until they answer or 10 minutes pass.
 * Never while an agent acts on the page or Superagent itself is filling it.
 */
export function captureLogin(
  e: Pick<Electron.IpcMainEvent, 'sender' | 'senderFrame'>,
  raw: unknown
): void {
  const site = siteOfFrame(e.senderFrame)
  if (!site.ok) return
  const paneId = paneIdOfWebContents(e.sender)
  // An incognito chat keeps nothing: not asked there, also not for a changed password.
  if (!paneId || namesIncognito(paneId)) return
  if (agentActing(paneId) || isSealed(paneId)) return
  const origin = site.origin
  const d = raw as { username?: unknown; password?: unknown }
  const typed = typeof d?.username === 'string' ? d.username.slice(0, 300) : ''
  // Two steps: the name was typed on the page before this one.
  const username = typed || stepUser(paneId, origin)
  const password = typeof d?.password === 'string' ? d.password : ''
  if (!password || password.length > 1000) return
  if (!vault().ready() || vault().neverSave().includes(origin)) return
  const same = vault()
    .list()
    .find((l) => l.origins.includes(origin) && l.username === username)
  if (same && vault().get(same.id)?.password === password) return
  for (const [id, o] of offers)
    if (o.paneId === paneId || Date.now() - o.at > OFFER_TTL_MS) offers.delete(id)
  const id = randomUUID()
  offers.set(id, { id, paneId, origin, username, password, existingId: same?.id, at: Date.now() })
  setTimeout(() => offers.delete(id), OFFER_TTL_MS).unref?.()
  const { workspaceId, chatId } = chatOfPane(paneId)
  broadcastToWindows('logins:offer', {
    offerId: id,
    workspaceId,
    chatId,
    site: siteOf(origin),
    username,
    update: !!same
  })
}

function answerOffer(
  offerId: string,
  action: 'save' | 'never' | 'dismiss',
  scope: 'project' | 'global'
): boolean {
  const o = offers.get(offerId)
  offers.delete(offerId)
  broadcastToWindows('logins:offer-gone', offerId)
  if (!o) return false
  if (action === 'never') {
    vault().setNeverSave(o.origin, true)
    changed()
    return true
  }
  if (action !== 'save') return true
  void clearSiteCache(o.paneId, [o.origin])
  const { workspaceId } = chatOfPane(o.paneId)
  const old = o.existingId ? vault().get(o.existingId) : null
  vault().upsert(
    old
      ? {
          id: old.id,
          name: old.name,
          origins: old.origins,
          username: old.username,
          password: o.password,
          scope: old.scope
        }
      : {
          name: siteOf(o.origin),
          origins: [o.origin],
          username: o.username,
          password: o.password,
          scope: scope === 'global' ? 'global' : [workspaceId]
        }
  )
  changed()
  return true
}

// --- Settings → Logins ------------------------------------------------------

/** The dot's window never counts as the app's (passed in from index.ts, so this file does not load the dot). */
let isDotWindow: (w: BrowserWindow) => boolean = () => true

/** Only the app's own window, its top frame: never a page in a pane, a sub-frame or the dot. */
export function trusted(e: Pick<Electron.IpcMainInvokeEvent, 'sender' | 'senderFrame'>): boolean {
  const win = BrowserWindow.fromWebContents(e.sender)
  return (
    !!win &&
    !win.isDestroyed() &&
    !isDotWindow(win) &&
    win.webContents === e.sender &&
    e.senderFrame === e.sender.mainFrame
  )
}

export function registerLoginIpc(isDot: (w: BrowserWindow) => boolean): void {
  isDotWindow = isDot
  if (!app.isPackaged && process.env.COVE_USER_DATA)
    (
      globalThis as unknown as { __loginTestCaller: (chat: string, pid: number) => void }
    ).__loginTestCaller = (chat, pid) => testCallers.set(chat, [pid])
  const guard =
    <A extends unknown[], R>(fn: (...args: A) => R) =>
    (e: Electron.IpcMainInvokeEvent, ...args: A): R => {
      if (!trusted(e)) throw new Error('not allowed')
      return fn(...args)
    }
  ipcMain.handle(
    'logins:list',
    guard(() => ({
      ready: vault().ready(),
      logins: vault().ready() ? vault().list() : [],
      neverSave: vault().ready() ? vault().neverSave() : [],
      guard: vault().ready() ? vault().guard() : { guarded: true, rolledBackAt: null }
    }))
  )
  ipcMain.handle(
    'logins:save',
    guard((input: LoginInput) => {
      try {
        const meta = vault().upsert(input)
        changed()
        return { ok: true as const, login: meta }
      } catch (err) {
        return {
          ok: false as const,
          error: err instanceof Error ? err.message : 'Could not save it'
        }
      }
    })
  )
  ipcMain.handle(
    'logins:remove',
    guard((id: string) => {
      const ok = vault().remove(id)
      changed()
      return ok
    })
  )
  ipcMain.handle(
    'logins:disallow',
    guard((id: string, projectId: string) => {
      vault().disallow(id, projectId)
      changed()
      return true
    })
  )
  ipcMain.handle(
    'logins:never',
    guard((origin: string, never: boolean) => {
      vault().setNeverSave(origin, never)
      changed()
      return true
    })
  )
  ipcMain.handle(
    'logins:offer-answer',
    guard((offerId: string, action: 'save' | 'never' | 'dismiss', scope: 'project' | 'global') =>
      answerOffer(offerId, action, scope)
    )
  )
  // From a page's preload (pane.ts), not the window: checked in captureLogin.
  ipcMain.on('logins:capture', (e, data) => captureLogin(e, data))
  ipcMain.on('logins:step-user', (e, data) => noteStepUser(e, data))
  // Load once the key can be had, so the scrub knows the secrets from the first tool call.
  void app.whenReady().then(() => vault().ready())
}

/** The saved logins offered to the person at a sign-in field (login-hand.ts). */
export function registerLoginOffer(): void {
  registerLoginHand({
    vault,
    changed,
    checkDisk: (page, login, origin, paneId) =>
      void checkDisk(page, login.id, login.name, login.password, origin, chatOfPane(paneId).chatId)
  })
}
