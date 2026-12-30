import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { app, ipcMain } from 'electron'
import { besides, headline, INBOX_CALLS, INBOX_EVENT, isInboxApp, needsYou, type Card, type InboxDid, type InboxState } from '../../shared/inbox'
import { DAY, personOf, plain, repliesTo, type SentMail } from '../../shared/inbox-read'
import { allProjects } from '../dot-projects'
import { detectEnvironment, type EnvStatus } from '../environment'
import { requestApprovalOutcome } from '../hooks'
import { cipher } from '../logins'
import { callMail, mailConnected, mailForInbox, mailStatus } from '../mail'
import { DESKTOP_WORKSPACE_ID, getDb } from '../store'
import { appPaths } from '../user-app-files'
import { setInboxJob, type OwnRun } from '../user-app-own'
import { allAppRows, appRow, type AppRow } from '../user-apps-store'
import { broadcastToWindows } from '../util'
import { askBare, type ReaderId } from './agent'
import { EMPTY, Inbox, type InboxMail, type Kept, type OutMail } from './engine'
import { passagesFor } from './lookup'
import { SEND_CARD, sendPreview } from './send-card'

/**
 * Inbox, wired to this Mac. Only Superagent's own window reaches these calls, by the person's press:
 * no agent's tool, no app's page and nothing from the phone does. The app's own chat knows nothing of the mails:
 * its cards lie sealed on the disk, like saved logins, since not every agent has a guard before its file reads.
 */
const fileOf = (id: string): string => join(appPaths(join(app.getPath('userData'), 'apps'), id).dir, 'inbox', 'cards.sealed')
function load(id: string): Kept {
  try {
    const k = JSON.parse(cipher()?.open(readFileSync(fileOf(id))) ?? 'null') as Kept | null
    return Array.isArray(k?.cards) ? { ...structuredClone(EMPTY), ...k } : structuredClone(EMPTY)
  } catch {
    return structuredClone(EMPTY)
  }
}
function keep(id: string, k: Kept): void {
  const to = fileOf(id)
  try {
    // No key on this Mac to seal them with: they last until Superagent quits, and are never written in the open.
    const c = cipher()
    if (!c) return
    mkdirSync(dirname(to), { recursive: true, mode: 0o700 })
    writeFileSync(`${to}.tmp`, c.seal(JSON.stringify(k)), { mode: 0o600 })
    renameSync(`${to}.tmp`, to)
  } catch (e) {
    console.error('[inbox] could not be saved', e)
  }
}

const NAMES: Record<ReaderId, string> = { claude: 'Claude', codex: 'Codex' }
let env: { at: number; is: Promise<EnvStatus | null> } | undefined
async function reader(): Promise<InboxState['agent']> {
  if (!env || Date.now() - env.at > 30_000) env = { at: Date.now(), is: detectEnvironment().catch(() => null) }
  const e = await env.is
  const id = (['claude', 'codex'] as const).find((x) => e?.[x]?.installed && e[x].loggedIn)
  return id ? { id, name: NAMES[id] } : null
}

const say = (m: OutMail): Record<string, unknown> => ({ to: m.to, subject: m.subject, body: m.body, ...(m.from ? { from: m.from } : {}) })
const mailOf = (a: AppRow): InboxMail => ({
  addresses: async () => ((await mailForInbox({ op: 'inbox.addresses' })) as { addresses: string[] }).addresses,
  list: async (since, max) => {
    const r = (await mailForInbox({ op: 'inbox.list', since, max })) as { total: number; mails: { id: number; sender: string; subject: string; at: number; answered: boolean }[] }
    return { total: r.total, mails: r.mails.map((m) => ({ id: m.id, from: personOf(m.sender), subject: plain(m.subject), at: m.at, answered: m.answered })) }
  },
  mails: async (ids) => {
    const r = (await mailForInbox({ op: 'inbox.mails', ids })) as { mails: { id: number; gone?: true; replyTo: string; headers: string; me: string[]; to: string[]; body: string }[] }
    return r.mails
      .filter((m) => !m.gone)
      .map((m) => {
        const to = m.to.map((x) => x.toLowerCase())
        return { id: m.id, replyTo: repliesTo(m.replyTo, m.headers), headers: m.headers, me: m.me.find((x) => to.includes(x.toLowerCase())) ?? m.me[0] ?? '', body: m.body }
      })
  },
  heard: async (since) => ((await mailForInbox({ op: 'inbox.heard', since })) as { heard: { sender: string; at: number }[] }).heard.map((h) => ({ address: personOf(h.sender).address, at: h.at })),
  sent: async (since, max) =>
    ((await mailForInbox({ op: 'inbox.sent', since, max })) as { sent: (Omit<SentMail, 'to'> & { to: { name: string; address: string }[] })[] }).sent.map((s) => ({
      ...s, me: personOf(s.me).address, name: personOf(s.me).name, to: s.to.map((p) => personOf(p.name ? `${p.name} <${p.address}>` : p.address))
    })),
  // The existing draft tool: read back from Drafts before it counts as saved.
  save: async (m) => void (await callMail('draft', say(m))),
  // The existing send with a card each time that shows all of the mail. No standing yes, whatever the app's chat may do.
  send: async (m) => {
    const tool = 'mcp__cove-browser__mail_send'
    if ((await requestApprovalOutcome(DESKTOP_WORKSPACE_ID, a.chatId, tool, sendPreview(m), 'permission', undefined, false, undefined, SEND_CARD)) !== 'yes') return 'no'
    await callMail('send', say(m))
    return 'sent'
  }
})

const engines = new Map<string, Inbox>()
function rowOf(id: unknown): AppRow | undefined {
  const row = typeof id === 'string' ? appRow(getDb(), id) : undefined
  return row && isInboxApp(row) ? row : undefined
}
function engine(row: AppRow): Inbox {
  const have = engines.get(row.id)
  if (have) return have
  let telling: ReturnType<typeof setTimeout> | undefined
  const e = new Inbox({
    mail: mailOf(row),
    ask: async (system, prompt, signal) => {
      const a = await reader()
      return a ? askBare(a.id, system, prompt, signal) : { ok: false, why: 'signin', text: 'No agent is signed in.' }
    },
    passages: passagesFor,
    load: () => load(row.id),
    keep: (k) => keep(row.id, k),
    changed: () => {
      telling ??= setTimeout(() => {
        telling = undefined
        broadcastToWindows(INBOX_EVENT, row.id)
      }, 80)
    },
    // Superagent's own language: what it says about a mail. A draft is in the mail's.
    language: 'English'
  })
  engines.set(row.id, e)
  return e
}

export async function inboxState(id: string): Promise<InboxState | null> {
  const row = rowOf(id)
  if (!row) return null
  const { supported, connected } = mailStatus()
  return { supported, connected, agent: await reader(), ...engine(row).view() }
}
/** The app was deleted: nothing goes on, and nothing is written into its folder again. */
export function inboxGone(id: string): void {
  engines.get(id)?.close()
  engines.delete(id)
}

/** In the morning, when the person switched that on: the same reading, never the chat's agent. */
async function byItself(id: string): Promise<OwnRun> {
  const row = rowOf(id)
  if (!row) return { status: 'skipped', summary: 'The app is gone.', gone: true }
  if (!mailConnected()) return { status: 'skipped', summary: 'Apple Mail is not connected.' }
  const e = engine(row)
  if (e.run) return { status: 'skipped', summary: 'It was reading already.' }
  const r = await e.read({ own: true })
  const v = e.view()
  if (!r.ok || v.trouble) return { status: 'error', summary: v.trouble?.text ?? 'It could not read your mail.' }
  // The same words as in the window: a bill or a warning is said here too.
  return { status: 'ok', summary: needsYou(v.cards).length ? `${headline(v.cards)}. ${besides(v.cards)}`.trim() : 'Nobody waits for an answer.' }
}

export function registerInbox(): void {
  const on = (call: keyof typeof INBOX_CALLS, f: (e: Inbox, ...a: unknown[]) => unknown): void =>
    ipcMain.handle(`inbox:${INBOX_CALLS[call]}`, (_e, id: unknown, ...a: unknown[]) => {
      const row = rowOf(id)
      return row ? f(engine(row), ...a) : ({ ok: false, why: 'Inbox is not there any more.' } satisfies InboxDid)
    })
  ipcMain.handle('inbox:state', (_e, id: unknown) => inboxState(String(id)))
  on('read', (e, o) => {
    const days = Number((o as { days?: unknown })?.days)
    // Answered at once: the window follows the state, not this call.
    void e.read(days > 0 && days <= 30 ? { days } : {})
    return { ok: true }
  })
  on('stop', (e) => e.stop())
  on('rewrite', (e, id, words, draft) => e.rewrite(String(id), String(words ?? '').slice(0, 500), String(draft ?? '')))
  on('keep', (e, id, draft) => e.keep(String(id), String(draft ?? '')))
  on('look', (e, id) => e.look(String(id)))
  on('found', (e, id, use) => e.found(String(id), use === true))
  on('save', (e, id, draft) => e.save(String(id), String(draft ?? '')))
  on('send', (e, id, draft) => e.send(String(id), String(draft ?? '')))
  on('mark', (e, id, state) => e.mark_(String(id), String(state) as Card['state']))
  on('answerThere', (e, id, there) => e.answerThere(String(id), there === true))
  on('apart', (e, id, earlier) => e.apart(String(id), String(earlier)))
  on('mail', (e, id) => e.text(String(id)))
  on('forgetStyle', (e) => e.forgetStyle())
  on('setProjects', (e, paths) => {
    // Only the person's own projects by their own names, never any path the window hands over.
    const mine = new Map(allProjects().filter((p) => p.path && p.kind !== 'computer' && p.kind !== 'browser').map((p) => [p.path, p.name]))
    return e.setProjects((Array.isArray(paths) ? paths : []).filter((p): p is string => mine.has(p as string)).map((path) => ({ path, name: mine.get(path) || basename(path) })))
  })
  setInboxJob(byItself)
  // Old cards go also when nobody opens the app: `view` drops what is too old, on the disk too.
  const tidy = (): void => {
    try {
      for (const row of allAppRows(getDb())) if (isInboxApp(row)) engine(row).view()
    } catch (e) {
      console.error('[inbox] old cards could not be cleared', e)
    }
  }
  setTimeout(tidy, 3 * 60_000).unref()
  setInterval(tidy, DAY).unref()
}
