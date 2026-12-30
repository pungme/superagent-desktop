import { cardText, toolPreview } from '../guardrail'
import type { ApprovalCard } from '../hooks'
import type { OutMail } from './engine'

const TOOL = 'mcp__cove-browser__mail_send'
/**
 * The question before a mail of Inbox goes. The shared preview, with two differences: what the person has to be
 * careful about stands in the second line, so the phone and a folded card show it too, and the mail is never cut.
 */
export function sendPreview(m: OutMail): string {
  const [first, ...rest] = toolPreview(TOOL, { to: m.to, from: m.from, subject: m.subject, body: '' }).trimEnd().split('\n')
  return cardText(TOOL, [first, ...(m.careful ? [m.careful] : []), ...rest.filter(Boolean), '', m.body].join('\n'))
}
export const SEND_CARD: ApprovalCard = {
  note: 'You pressed Send in Inbox. This is the whole mail. It goes only after your yes, for this one mail.',
  says: '',
  once: 'Inbox'
}
