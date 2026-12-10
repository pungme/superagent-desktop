/**
 * Drafting with proof. A draft is never reported saved until it has been read
 * back from Drafts: the subject, a recipient, the From account and the body
 * (with the signature, when one was asked for). Pure logic with injected
 * Mail calls, so every branch is unit-tested without Mail.
 */

export type MailFailure =
  | 'recipient'
  | 'from'
  | 'signature'
  | 'timeout'
  | 'permission'
  | 'not-running'
  | 'unverified'
  | 'script'

export class MailError extends Error {
  constructor(
    readonly kind: MailFailure,
    message: string
  ) {
    super(message)
  }
}

export interface DraftRequest {
  to: string[]
  cc?: string[]
  bcc?: string[]
  subject: string
  body: string
  html?: string
  attachments?: string[]
  from?: string
  signature?: string
}

export interface FoundDraft {
  id: number
  subject: string
  sender: string
  to: string[]
  mailbox: string
  account: string
  accountEmails: string[]
  content: string
}
export interface Found {
  drafts: FoundDraft[]
  /** Plain text of the requested signature, null when Mail has none by that name. */
  signature: string | null
}

export interface DraftProof {
  saved: true
  verified: true
  draft: {
    id: number
    account: string
    mailbox: string
    from: string
    to: string[]
    subject: string
    bodyChecked: boolean
    signature: { name: string; verified: boolean } | null
    attachments: { requested: number; verified: false }
  }
  note?: string
}

export interface DraftDeps {
  findDrafts(subject: string, signature?: string): Promise<Found>
  compose(req: DraftRequest, timeoutMs: number): Promise<unknown>
  sleep(ms: number): Promise<void>
}

export const FIRST_TIMEOUT_MS = 45_000
export const RETRY_TIMEOUT_MS = 90_000

const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/

/** A message with no usable recipient fails before Mail is touched. */
export function validateRecipients(req: Pick<DraftRequest, 'to' | 'cc' | 'bcc'>): void {
  const to = (req.to ?? []).map((a) => String(a ?? '').trim()).filter(Boolean)
  if (to.length === 0)
    throw new MailError(
      'recipient',
      'No recipient: "to" needs at least one email address. Nothing was created.'
    )
  for (const a of [...(req.to ?? []), ...(req.cc ?? []), ...(req.bcc ?? [])])
    if (!EMAIL.test(String(a ?? '').trim()))
      throw new MailError(
        'recipient',
        `"${String(a ?? '').slice(0, 80)}" is not a valid email address. Nothing was created.`
      )
}

/** What went wrong, named from osascript's own signals, never from draft text. */
export function classifyFailure(
  error: { killed?: boolean; message?: string },
  stderr: string,
  timeoutMs: number
): MailError {
  if (/-1743|not authorized|not permitted/i.test(stderr))
    return new MailError(
      'permission',
      'Mail permission was denied. Enable Superagent → Mail in System Settings → Privacy & Security → Automation, then Connect again.'
    )
  const own = /execution error: ([\s\S]*?)\s*\((9\d{3})\)\s*$/m.exec(stderr)
  if (own) {
    const code = own[2]
    return new MailError(
      code === '9001' ? 'from' : code === '9002' ? 'signature' : 'script',
      own[1].trim()
    )
  }
  if (error.killed)
    return new MailError(
      'timeout',
      `Mail did not respond within ${Math.round(timeoutMs / 1000)} s (timeout). Mail may be busy syncing or showing a dialog.`
    )
  if (/-600|-609|-10810|isn.t running|connection is invalid/i.test(stderr))
    return new MailError(
      'not-running',
      'Mail is not running or quit during the request. Open Mail and try again.'
    )
  const detail = stderr.replace(/\s+/g, ' ').trim().slice(0, 160)
  return new MailError(
    'script',
    `Mail could not complete the request${detail ? `: ${detail}` : ''}.`
  )
}

/** Whitespace does not count: Mail lays out a body its own way. */
const norm = (s: string): string => s.replace(/[\s\u00a0\u200b-\u200d\ufeff]+/g, '')

/** A stretch of the text that must survive into the saved message, or '' when there is none. */
export function textProbe(s: string, n = 40): string {
  return norm(s).slice(0, n)
}
export function htmlText(html: string): string {
  return html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
}

const addr = (sender: string): string => {
  const m = /<([^>]+)>/.exec(sender)
  return (m ? m[1] : sender).trim().toLowerCase()
}

/** Judge a read-back against the request. Returns the proof, or why it is not one. */
export function judgeReadback(
  req: DraftRequest,
  found: Found,
  knownIds: ReadonlySet<number>
): { proof?: DraftProof; problems: string[] } {
  const want = req.to.map((a) => a.trim().toLowerCase())
  const fresh = found.drafts
    .filter((d) => !knownIds.has(d.id) && d.subject === req.subject)
    .filter((d) => want.every((a) => d.to.includes(a)))
    .sort((a, b) => b.id - a.id)
  const d = fresh[0]
  if (!d) return { problems: ['the draft is not in Drafts'] }
  const problems: string[] = []
  const from = addr(d.sender)
  if (req.from) {
    const w = req.from.trim().toLowerCase()
    if (from !== w) problems.push(`it was saved From ${from || 'an unknown address'}, not ${w}`)
    else if (!d.accountEmails.map((e) => e.toLowerCase()).includes(w))
      problems.push(`it landed in ${d.account}, which does not own ${w}`)
  }
  const content = norm(d.content)
  const html = req.html ? textProbe(htmlText(req.html)) : ''
  const body = req.html ? '' : textProbe(req.body)
  const probe = html || body
  if (probe && !content.includes(probe))
    problems.push('the saved body does not contain the text that was sent')
  let signature: DraftProof['draft']['signature'] = null
  if (req.signature) {
    const sigProbe = found.signature === null ? null : textProbe(found.signature)
    if (found.signature === null)
      problems.push(`the signature "${req.signature}" could not be read back`)
    else if (sigProbe && !content.includes(sigProbe))
      problems.push(`the signature "${req.signature}" is not in the saved draft`)
    signature = { name: req.signature, verified: !!sigProbe && content.includes(sigProbe) }
  }
  if (problems.length) return { problems }
  return {
    problems,
    proof: {
      saved: true,
      verified: true,
      draft: {
        id: d.id,
        account: d.account,
        mailbox: d.mailbox,
        from: from || '(account default)',
        to: d.to,
        subject: d.subject,
        bodyChecked: !!probe,
        signature,
        attachments: { requested: req.attachments?.length ?? 0, verified: false }
      }
    }
  }
}

const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** The request with the signature's plain text added after the body (and the HTML, when there is one). */
export function withSignature(req: DraftRequest, sig: string): DraftRequest {
  const text = sig.trim()
  if (!text) return req
  return {
    ...req,
    body: `${req.body}\n\n${text}`,
    html: req.html ? `${req.html}<br><br>${escapeHtml(text).replace(/\r?\n/g, '<br>')}` : req.html
  }
}

const notSaved = (kind: MailFailure, why: string): MailError =>
  new MailError(kind, `NOT SAVED: ${why}`)

/** Make one draft and prove it. Throws a MailError that says "NOT SAVED" whenever it cannot. */
export async function draftWithProof(req: DraftRequest, deps: DraftDeps): Promise<DraftProof> {
  validateRecipients(req)
  const find = async (): Promise<Found> => {
    try {
      return await deps.findDrafts(req.subject, req.signature)
    } catch (e) {
      const me = e as MailError
      throw notSaved(
        'unverified',
        `the draft could not be checked in Drafts (${me.message}). Do not report it saved; look in Drafts before retrying.`
      )
    }
  }
  const first = await find()
  const known = new Set(first.drafts.map((d) => d.id))
  // Mail adds a signature only when a compose window loads, and none opens here:
  // so its text is put into the body, and checked in the read-back.
  if (req.signature && first.signature === null)
    throw notSaved(
      'signature',
      `no Mail signature is named "${req.signature}". Nothing was created.`
    )
  const toCompose = req.signature ? withSignature(req, first.signature ?? '') : req
  // Poll: Mail files a saved draft a moment after `save` returns.
  const verify = async (tries: number): Promise<ReturnType<typeof judgeReadback>> => {
    let last: ReturnType<typeof judgeReadback> = { problems: ['the draft is not in Drafts'] }
    for (let i = 0; i < tries; i++) {
      if (i) await deps.sleep(1200)
      last = judgeReadback(req, await find(), known)
      if (last.proof || last.problems[0] !== 'the draft is not in Drafts') return last
    }
    return last
  }
  const fail = (problems: string[]): never => {
    throw notSaved(
      'unverified',
      `${problems.join('; ')}. Treat it as not saved; check Drafts before retrying.`
    )
  }

  for (const [attempt, timeout] of [FIRST_TIMEOUT_MS, RETRY_TIMEOUT_MS].entries()) {
    try {
      await deps.compose(toCompose, timeout)
      const r = await verify(5)
      return r.proof ?? fail(r.problems)
    } catch (e) {
      if (!(e instanceof MailError) || e.kind !== 'timeout') {
        if (e instanceof MailError && e.kind === 'unverified') throw e
        throw e instanceof MailError ? notSaved(e.kind, e.message) : e
      }
      // It may have saved just before the timeout: look before making a second.
      const r = await verify(2)
      if (r.proof)
        return { ...r.proof, note: 'Mail was slow to answer, but the draft was found in Drafts.' }
      if (attempt === 1)
        throw notSaved(
          'timeout',
          `${e.message} A retry with a longer limit (${RETRY_TIMEOUT_MS / 1000} s) also failed, and no draft is in Drafts.`
        )
    }
  }
  return fail(['no draft'])
}

export interface ItemResult {
  index: number
  to: string[]
  subject: string
  ok: boolean
  proof?: DraftProof
  /** Plain reason, set when ok is false. */
  error?: string
  kind?: MailFailure
}

/** N drafts, each proved or failed on its own: never one blanket "saved". */
export async function draftMany(
  reqs: DraftRequest[],
  one: (req: DraftRequest) => Promise<DraftProof>
): Promise<{ total: number; saved: number; failed: number; items: ItemResult[] }> {
  const items: ItemResult[] = []
  for (const [index, req] of reqs.entries()) {
    const base = { index, to: req.to ?? [], subject: req.subject ?? '' }
    try {
      items.push({ ...base, ok: true, proof: await one(req) })
    } catch (e) {
      items.push({
        ...base,
        ok: false,
        error: (e as Error).message,
        kind: e instanceof MailError ? e.kind : 'script'
      })
    }
  }
  const saved = items.filter((i) => i.ok).length
  return { total: items.length, saved, failed: items.length - saved, items }
}
