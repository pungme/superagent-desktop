import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import type { MailHead } from './mail'

/**
 * The mailbox of a quiet test copy (COVE_E2E_QUIET): the messages in the file COVE_E2E_MAILBOX names, or no Mail at
 * all. Drafts are written down beside it and nothing is ever sent. Never loaded in the app people use.
 */
interface MadeUp extends MailHead {
  source: string
}
export async function madeUpMailbox(input: { op: string } & Record<string, unknown>): Promise<unknown> {
  const file = process.env.COVE_E2E_MAILBOX
  if (!file || !existsSync(file)) throw new Error('There is no Apple Mail in a test copy.')
  const all = JSON.parse(readFileSync(file, 'utf8')) as MadeUp[]
  const drafts = existsSync(`${file}.drafts`) ? readFileSync(`${file}.drafts`, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : []
  switch (input.op) {
    case 'connect':
      return { accountCount: 1 }
    case 'between':
      return { messages: all.filter((m) => m.date > String(input.from) && m.date < String(input.to)).map(({ source: _, ...m }) => m), cut: false }
    case 'source': {
      const m = all.find((x) => x.messageId === input.messageId)
      if (!m) throw new Error('Message moved or removed. Search again.')
      return { source: m.source, files: (m.source.match(/filename=/g) ?? []).length }
    }
    case 'draft':
      // Mail that takes its time: it answers once the file is gone.
      while (existsSync(`${file}.slow`)) await new Promise((r) => setTimeout(r, 100))
      appendFileSync(`${file}.drafts`, JSON.stringify({ to: input.to, subject: input.subject, body: input.body, attachments: input.attachments }) + '\n')
      return { saved: true, sent: false, attachments: (input.attachments as string[]).length, strayWindowsClosed: 0 }
    case 'findDrafts':
      return { signature: null, drafts: drafts.filter((d) => d.subject === input.subject).map((d, i) => ({ id: i + 1, subject: d.subject, sender: 'me@studio.example', to: d.to, mailbox: 'Drafts', account: 'Made up', accountEmails: ['me@studio.example'], content: d.body })) }
    default:
      throw new Error('A test copy cannot do that with mail.')
  }
}
