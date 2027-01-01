import { execFile } from 'child_process'
import { statSync } from 'fs'
import { homedir } from 'os'
import { isAbsolute, join } from 'path'
import { ipcMain, shell } from 'electron'
import { z } from 'zod'
import { kvGet, kvSet } from './store'
import { COMPOSE_SCRIPT, MAIL_SCRIPT } from './mail-script'
import { INBOX_SCRIPT } from './inbox/mail-script'
import { createDraftDeduper, draftKey } from './mail-dedupe'
import {
  classifyFailure,
  draftMany,
  draftWithProof,
  MailError,
  validateRecipients,
  type DraftDeps,
  type DraftRequest,
  type Found
} from './mail-draft'
import type { MailConnectionStatus } from '../shared/mail'

const KEY = 'connections.appleMail'
const locator = {
  accountId: z.string().min(1).max(1000),
  mailboxPath: z.array(z.string().min(1).max(1000)).min(1).max(20),
  messageId: z.number().int().nonnegative()
}
export const mailSchemas = {
  accounts: z.object({}),
  search: z.object({
    query: z.string().max(500).default(''),
    accountId: locator.accountId.optional(),
    mailboxPath: locator.mailboxPath.optional(),
    unreadOnly: z.boolean().default(false),
    limit: z.number().int().min(1).max(50).default(20),
    offset: z.number().int().min(0).max(10000).default(0)
  }),
  read: z.object({ ...locator, maxChars: z.number().int().min(1).max(30000).default(12000) }),
  draft: z.object(compose()),
  /** Several drafts in one call; each is checked and reported on its own. */
  draftMany: z.object({ drafts: z.array(z.object(compose())).min(1).max(25) }),
  send: z.object(compose())
}

/** A message to save or send: recipients, subject, body, and files to attach. */
function compose(): {
  to: z.ZodArray<z.ZodString>
  cc: z.ZodDefault<z.ZodArray<z.ZodString>>
  bcc: z.ZodDefault<z.ZodArray<z.ZodString>>
  subject: z.ZodString
  body: z.ZodString
  html: z.ZodDefault<z.ZodString>
  attachments: z.ZodDefault<z.ZodArray<z.ZodString>>
  from: z.ZodOptional<z.ZodString>
  signature: z.ZodOptional<z.ZodString>
} {
  return {
    // Addresses are checked by validateRecipients, which says which one is wrong and
    // that nothing was created; a bare schema error would not.
    to: z.array(z.string().max(320)).max(50),
    cc: z.array(z.string().max(320)).max(50).default([]),
    bcc: z.array(z.string().max(320)).max(50).default([]),
    subject: z.string().max(1000),
    /** Plain text: the whole message, or the fallback beside the HTML. */
    body: z.string().max(50000),
    /** Formatted body (a designed signature, a newsletter). Images by https URL. */
    html: z.string().max(200000).default(''),
    /** Absolute paths of files on this Mac. */
    attachments: z.array(z.string().min(1).max(2000)).max(20).default([]),
    /** The address to send or save from: one of mail_accounts' emails. Default: Mail's default account. */
    from: z.string().max(320).optional(),
    /** Name of a Mail signature (see mail_accounts) to apply; checked in the read-back. */
    signature: z.string().max(200).optional()
  }
}

/** Attachments must be real files, named by absolute path; ~ is the home folder. */
export function resolveAttachments(paths: string[]): string[] {
  return paths.map((p) => {
    const abs = p.startsWith('~/') ? join(homedir(), p.slice(2)) : p
    if (!isAbsolute(abs)) throw new Error(`Attach files by absolute path: ${p}`)
    if (/[\n\r]/.test(abs))
      throw new Error(`A file name with a line break cannot be attached: ${abs}`)
    let st: ReturnType<typeof statSync>
    try {
      st = statSync(abs)
    } catch {
      throw new Error(`No such file to attach: ${abs}`)
    }
    if (!st.isFile()) throw new Error(`Not a file, so it cannot be attached: ${abs}`)
    if (st.size > 25 * 1024 * 1024) throw new Error(`Too large to attach (over 25 MB): ${abs}`)
    return abs
  })
}

export function mailConnected(): boolean {
  return process.platform === 'darwin' && kvGet(KEY) === '1'
}

export function mailStatus(): MailConnectionStatus {
  return { supported: process.platform === 'darwin', connected: mailConnected() }
}

/** The osascript arguments for one request: JXA for reading, AppleScript to write. */
function scriptArgs(input: { op: string } & Record<string, unknown>): string[] {
  if (input.op.startsWith('inbox.')) return ['-l', 'JavaScript', '-e', INBOX_SCRIPT, JSON.stringify(input)]
  if (input.op !== 'draft' && input.op !== 'send')
    return ['-l', 'JavaScript', '-e', MAIL_SCRIPT, JSON.stringify(input)]
  const list = (v: unknown): string => (Array.isArray(v) ? v.map(String).join('\n') : '')
  return [
    '-e',
    COMPOSE_SCRIPT,
    input.op,
    String(input.subject ?? ''),
    String(input.body ?? ''),
    String(input.html ?? ''),
    list(input.to),
    list(input.cc),
    list(input.bcc),
    list(input.attachments),
    String(input.from ?? '')
  ]
}

const READ_TIMEOUT_MS = 30_000
/** A test copy of Superagent talks to a made-up Mail (e2e/_fake-mail.cjs), never to the person's. */
const OSASCRIPT = (process.defaultApp && process.env.COVE_USER_DATA && process.env.COVE_E2E_MAIL) || '/usr/bin/osascript'

/** Any other quiet test copy never talks to Apple Mail either: its mailbox is a made-up file (main/mail-made-up.ts, COVE_E2E_MAILBOX). */
let madeUpMail: ((input: { op: string } & Record<string, unknown>) => Promise<unknown>) | undefined
if (process.env.COVE_E2E_QUIET === '1' && process.env.COVE_USER_DATA && OSASCRIPT === '/usr/bin/osascript')
  madeUpMail = async (input) => (await import('./mail-made-up')).madeUpMailbox(input)

function runMail(
  input: { op: string } & Record<string, unknown>,
  timeoutMs = input.op === 'connect' ? 120_000 : READ_TIMEOUT_MS,
  /** Only for reads: ending one changes nothing. */
  signal?: AbortSignal
): Promise<unknown> {
  const startedGeneration = generation
  if (madeUpMail) return madeUpMail(input)
  return new Promise((resolve, reject) => {
    execFile(
      OSASCRIPT,
      scriptArgs(input),
      { timeout: timeoutMs, signal, maxBuffer: (input.op === 'source' || input.op === 'between' ? 90 : 2) * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          // Never echo the command: it contains draft text and recipient addresses.
          const failure = classifyFailure(error, stderr, timeoutMs)
          if (failure.kind === 'permission' && startedGeneration === generation) kvSet(KEY, '0')
          if (failure.kind === 'timeout') {
            reject(
              new MailError(
                'timeout',
                input.op === 'connect'
                  ? 'Mail did not respond. Check for a macOS permission prompt or open Mail, then try Connect again.'
                  : input.op === 'send'
                    ? `${failure.message} The message may already have been sent; check Sent before retrying.`
                    : failure.message
              )
            )
            return
          }
          reject(failure)
          return
        }
        try {
          resolve(JSON.parse(stdout))
        } catch {
          reject(new Error('Mail returned an unreadable response.'))
        }
      }
    )
  })
}

/** Reads change nothing, so a slow Mail gets one more try with twice the time. */
async function runRead(input: { op: string } & Record<string, unknown>): Promise<unknown> {
  try {
    return await runMail(input)
  } catch (e) {
    if (!(e instanceof MailError) || e.kind !== 'timeout') throw e
    return runMail(input, READ_TIMEOUT_MS * 2)
  }
}

const draftDeps: DraftDeps = {
  findDrafts: async (subject, signature) =>
    (await runRead({ op: 'findDrafts', subject, signature: signature ?? '' })) as Found,
  compose: (req, timeoutMs) => runMail({ ...req, op: 'draft' }, timeoutMs),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms))
}

// Disconnect invalidates a connect probe that is still awaiting the macOS dialog.
let generation = 0
export async function connectMail(): Promise<MailConnectionStatus> {
  if (process.platform !== 'darwin')
    return { ...mailStatus(), error: 'Apple Mail is available on macOS.' }
  const attempt = ++generation
  try {
    await runMail({ op: 'connect' })
    if (attempt === generation) kvSet(KEY, '1')
    return mailStatus()
  } catch (error) {
    if (attempt === generation) kvSet(KEY, '0')
    return { ...mailStatus(), error: (error as Error).message }
  }
}
export function disconnectMail(): MailConnectionStatus {
  generation++
  kvSet(KEY, '0')
  return mailStatus()
}

const draftOnce = createDraftDeduper()

export async function callMail(op: keyof typeof mailSchemas, input: unknown): Promise<unknown> {
  if (!mailConnected())
    throw new Error(
      'Apple Mail is disconnected. Connect it in Settings → Connections, then start a new chat.'
    )
  const data = mailSchemas[op].parse(input)
  if (op === 'search') {
    const search = data as z.infer<typeof mailSchemas.search>
    if (!!search.accountId !== !!search.mailboxPath)
      throw new Error('Provide both accountId and mailboxPath, or neither to search all inboxes.')
  }
  const current = generation
  const guard = <T>(result: T): T => {
    if (current !== generation || !mailConnected())
      throw new Error('Apple Mail was disconnected during this request. Its result was discarded.')
    return result
  }
  if (op === 'draft' || op === 'draftMany') {
    const one = (msg: z.infer<typeof mailSchemas.send>): Promise<unknown> => {
      validateRecipients(msg)
      const req = { ...msg, attachments: resolveAttachments(msg.attachments) } as DraftRequest
      return draftOnce(draftKey(req as unknown as Record<string, unknown>), () =>
        draftWithProof(req, draftDeps)
      )
    }
    if (op === 'draft') return guard(await one(data as z.infer<typeof mailSchemas.send>))
    const batch = data as z.infer<typeof mailSchemas.draftMany>
    return guard(await draftMany(batch.drafts as DraftRequest[], one as never))
  }
  if (op === 'send') {
    const msg = data as z.infer<typeof mailSchemas.send>
    validateRecipients(msg)
    msg.attachments = resolveAttachments(msg.attachments)
    return guard(await runMail({ ...data, op }))
  }
  return guard(await runRead({ ...data, op }))
}

/**
 * Mail for "Get my invoices" (main/invoices.ts), which reads it in main and shows its agent none of it:
 * not among `mailSchemas`, so no tool can ask for a whole mailbox or a raw mail.
 */
export interface MailHead {
  accountId: string
  mailboxPath: string[]
  messageId: number
  subject: string
  sender: string
  date: string
  rfc: string
}
async function readForMain<T>(input: { op: string } & Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<T> {
  if (!mailConnected()) throw new Error('Apple Mail is not connected.')
  const current = generation
  const r = await runMail(input, timeoutMs, signal)
  if (current !== generation || !mailConnected()) throw new Error('Apple Mail was disconnected meanwhile.')
  return r as T
}
export const mailBetween = (from: string, to: string, signal?: AbortSignal, budgetMs = 45_000): Promise<{ messages: MailHead[]; cut: boolean }> =>
  readForMain({ op: 'between', from, to, budgetMs }, budgetMs + 45_000, signal)
export const mailSource = (m: Pick<MailHead, 'accountId' | 'mailboxPath' | 'messageId'>, signal?: AbortSignal): Promise<{ source: string; files: number; tooBig?: boolean }> =>
  readForMain({ op: 'source', accountId: m.accountId, mailboxPath: m.mailboxPath, messageId: m.messageId }, 60_000, signal)

/** What Inbox (main/inbox/) reads: its own questions, no agent's tool. Gated like every other. */
export async function mailForInbox(input: { op: `inbox.${string}` } & Record<string, unknown>): Promise<unknown> {
  if (!mailConnected()) throw new MailError('permission', 'Apple Mail is not connected.')
  const current = generation
  const result = await runRead(input)
  if (current !== generation || !mailConnected()) throw new MailError('permission', 'Apple Mail was disconnected meanwhile.')
  return result
}

export function registerMailIpc(): void {
  ipcMain.handle('mail:status', mailStatus)
  ipcMain.handle('mail:connect', connectMail)
  ipcMain.handle('mail:disconnect', disconnectMail)
  ipcMain.handle('mail:permissions', () =>
    shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Automation')
  )
}
