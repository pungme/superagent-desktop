import { z } from 'zod'
import { getChat, getChatProvider, getWorkspaceName } from '../store'
import { resolveSecureGate } from '../hooks'
import { askAgain } from '../secure-ask'
import { answerBytes, askDigest, isApprovalKey, signedBy } from '../secure-answer'
import { approvalKeyOf, enrollApprovalKey } from './devices'
import { machineId } from './identity'
import { connLog } from './conn-log'
import { describeApproval } from '../../shared/approval-words'
import { PROVIDER_LABEL } from '../../shared/agent-provider'
import type { RpcErrorCode, SecureAsk } from '../../shared/companion-protocol'

/**
 * Keys and saved logins answered from a paired phone (2026-12-27). The Mac decides: a yes counts only
 * with a signature by that phone's own key (Face ID, Touch ID or the passcode, each time) over this
 * one request and over everything its card showed. See main/secure-answer.ts for the bytes and
 * hooks.ts `resolveSecureGate` for the last look at what is really waiting.
 */

/** A command longer than this does not fit a phone's frame, or a person's patience: the Mac's alone. */
export const PHONE_COMMAND_MAX = 60_000

/** Cards that are up, as the phones got them. */
const cards = new Map<string, SecureAsk>()
/** Waiting too, but too long for a phone: said so when one asks for it. */
const tooLong = new Set<string>()

export function secureCard(a: {
  requestId: string
  workspaceId: string
  toolName: string
  preview: string
  card?: { note: string; says: string }
  expiresAt: number
  chatId: string
}): SecureAsk | null {
  if (a.preview.length > PHONE_COMMAND_MAX) {
    tooLong.add(a.requestId)
    return null
  }
  const key = a.toolName.endsWith('__run_with_key')
  const ask: SecureAsk = {
    id: a.requestId,
    what: key ? 'key' : 'login',
    title: key
      ? describeApproval(a.preview, a.toolName).line
      : `Wants to ${a.preview.replace(/^Sign/, 'sign')}`,
    command: a.preview,
    note:
      a.card?.note ??
      'Superagent fills the password itself; the agent never sees it, only whether the sign-in worked.',
    says: a.card?.says ?? '',
    agent: PROVIDER_LABEL[getChatProvider(a.chatId)],
    project: getWorkspaceName(a.workspaceId) ?? '',
    chat: getChat(a.chatId)?.title ?? '',
    expiresAt: a.expiresAt
  }
  cards.set(ask.id, ask)
  return ask
}

export function secureCardEnded(id: string): void {
  cards.delete(id)
  tooLong.delete(id)
}

/** Whether this phone can answer such a card: what its push says goes by it. */
export const answersSecurely = (deviceId: string): boolean => approvalKeyOf(deviceId) !== null

let allowedFromPhone: (what: SecureAsk['what']) => void = () => {}
let enrolled: (deviceId: string) => void = () => {}
export function setSecureNotices(n: {
  allowed: (what: SecureAsk['what']) => void
  enrolled: (deviceId: string) => void
}): void {
  allowedFromPhone = n.allowed
  enrolled = n.enrolled
}

const enrollParams = z.object({ key: z.string().max(200) })
const idParams = z.object({ id: z.string().min(1).max(200) })
const answerParams = z.object({
  id: z.string().min(1).max(200),
  approve: z.boolean(),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  sig: z.string().max(400).optional()
})

type Res = { ok: true; result?: unknown } | { ok: false; error: { code: RpcErrorCode; message: string } }
const no = (code: RpcErrorCode, message: string): Res => ({
  ok: false,
  error: { code, message }
})

export const isSecureMethod = (m: string): boolean =>
  m === 'approval.enroll' || m === 'approval.secure' || m === 'approval.again' || m === 'approval.card'

/** `deviceId`: the phone whose connection this came over, after its hello. Never what a frame says. */
export function handleSecureRpc(deviceId: string, method: string, params: unknown): Res {
  if (method === 'approval.enroll') {
    const p = enrollParams.safeParse(params)
    if (!p.success || !isApprovalKey(p.data.key)) return no('bad-params', 'not a P-256 public key')
    const r = enrollApprovalKey(deviceId, p.data.key)
    if (r === 'refused') {
      connLog(`approval key of ${deviceId} refused: another one is kept`)
      return no('unavailable', 'This phone changed since it was paired. Pair it again to answer keys and logins here.')
    }
    if (r === 'new') {
      connLog(`approval key of ${deviceId} kept`)
      enrolled(deviceId)
    }
    return { ok: true }
  }
  if (method === 'approval.again') {
    const p = idParams.safeParse(params)
    if (!p.success) return no('bad-params', p.error.message)
    return askAgain(p.data.id, approvalKeyOf(deviceId) !== null) === 'open'
      ? { ok: true }
      : no('gone', 'This one can no longer be shown again. Ask the agent to try once more.')
  }
  // The card that waits, for a phone whose copy of the chat does not hold it (it connected later, the
  // agent went on for hundreds of steps). The same words every paired phone gets with the chat; it
  // answers nothing.
  if (method === 'approval.card') {
    const p = idParams.safeParse(params)
    if (!p.success) return no('bad-params', p.error.message)
    const ask = cards.get(p.data.id)
    if (ask && Date.now() < ask.expiresAt) return { ok: true, result: { ask } }
    return tooLong.has(p.data.id)
      ? no('unavailable', 'This command is too long for a phone. Answer it on your Mac.')
      : no('gone', 'This request is no longer waiting: it was answered, or its time ran out.')
  }
  const p = answerParams.safeParse(params)
  if (!p.success) return no('bad-params', p.error.message)
  const { id, approve, digest, sig } = p.data
  const card = cards.get(id)
  if (!card || Date.now() >= card.expiresAt) return no('gone', 'That question is no longer waiting.')
  if (askDigest(card) !== digest) {
    connLog(`secure answer from ${deviceId} refused: its card is not the one waiting`)
    return no('unavailable', 'What this phone showed is not what is waiting on your Mac. Nothing was allowed.')
  }
  // A no needs no proof of who holds the phone: it only stops something.
  if (approve) {
    const key = approvalKeyOf(deviceId)
    const bytes = answerBytes({ machineId: machineId(), deviceId, id, digest, approve })
    if (!key || !sig || !signedBy(key, bytes, sig)) {
      connLog(`secure answer from ${deviceId} refused: ${key ? 'bad signature' : 'no key kept'}`)
      return no('unavailable', 'This phone could not prove it was you, so nothing was allowed. Answer on your Mac.')
    }
  }
  const done = resolveSecureGate(id, card.command, approve)
  if (!done) return no('gone', 'That question is no longer waiting.')
  if (done === 'changed')
    return no('unavailable', 'The code or the key changed on your Mac meanwhile, so nothing was allowed. The agent has to ask again.')
  if (approve) allowedFromPhone(card.what)
  return { ok: true }
}
