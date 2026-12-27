import type { AppleModelKind, AppleStatus } from './apple-model'

/**
 * Apple's models as choices in a chat's model menu (2026-12-18, "Apple Intelligence / PCC as a
 * choosable model in the model selector where the Mac supports it, with an honest unavailable
 * state elsewhere"). A chat on one of them talks to Apple's model through native/fm instead of an
 * agent CLI (main/apple/session.ts): a plain conversation, no tools, no files, nothing run.
 *
 * The values ride in the chat's model field like any CLI model, so the pick is kept per chat and
 * per agent as every other pick is; `modelBelongsTo` accepts them for every agent.
 */

export const APPLE_ON_DEVICE = 'apple:on-device'
export const APPLE_PCC = 'apple:pcc'

export function isAppleModel(model: string | null | undefined): boolean {
  return model === APPLE_ON_DEVICE || model === APPLE_PCC
}

export function appleKindOf(model: string | null | undefined): AppleModelKind | null {
  return model === APPLE_PCC ? 'pcc' : model === APPLE_ON_DEVICE ? 'on-device' : null
}

/** One row of the menu: whether it can be picked, and the honest line under its name. */
export interface AppleModelRow {
  value: string
  label: string
  hint: string
  available: boolean
  /** Where the person can fix it themselves (System Settings), when they can. */
  fix?: 'apple-intelligence-settings'
}

export const APPLE_LABEL: Record<AppleModelKind, string> = {
  'on-device': 'Apple Intelligence',
  pcc: 'Apple Private Cloud'
}

/**
 * The two rows for what this Mac can do now. `status` null = the helper cannot run here (an
 * Intel Mac, macOS before 26, or Apple's model switched off in Superagent).
 */
export function appleModelRows(status: AppleStatus | null, why?: 'off' | 'platform'): AppleModelRow[] {
  return [onDeviceRow(status, why), pccRow(status, why)]
}

function onDeviceRow(status: AppleStatus | null, why?: 'off' | 'platform'): AppleModelRow {
  const base = { value: APPLE_ON_DEVICE, label: APPLE_LABEL['on-device'] }
  if (!status)
    return {
      ...base,
      available: false,
      hint:
        why === 'off'
          ? "Switched off: Superagent doesn't use Apple's model on this Mac"
          : 'Needs a Mac with Apple silicon on macOS 26 or later'
    }
  switch (status.onDevice) {
    case 'available':
      return { ...base, available: true, hint: 'On this Mac: private, free, works offline. Chat only, no tools' }
    case 'appleIntelligenceNotEnabled':
      return {
        ...base,
        available: false,
        hint: 'Apple Intelligence is off on this Mac. Click to open its settings',
        fix: 'apple-intelligence-settings'
      }
    case 'modelNotReady':
      return { ...base, available: false, hint: "Apple's model is still downloading to this Mac" }
    case 'deviceNotEligible':
      return { ...base, available: false, hint: "This Mac can't run Apple Intelligence" }
    default:
      return { ...base, available: false, hint: "Apple's model isn't available on this Mac right now" }
  }
}

function pccRow(status: AppleStatus | null, why?: 'off' | 'platform'): AppleModelRow {
  const base = { value: APPLE_PCC, label: APPLE_LABEL.pcc }
  if (!status)
    return {
      ...base,
      available: false,
      hint:
        why === 'off'
          ? "Switched off: Superagent doesn't use Apple's models on this Mac"
          : 'Needs a Mac with Apple silicon on macOS 27 or later'
    }
  switch (status.pcc) {
    case 'available':
      return status.quota === 'reached'
        ? { ...base, available: false, hint: "Today's Private Cloud Compute allowance is used up" }
        : {
            ...base,
            available: true,
            hint:
              status.quota === 'approaching'
                ? "Apple's larger model on Apple's private servers. Today's allowance is nearly used"
                : "Apple's larger model on Apple's private servers. Chat only, no tools"
          }
    case 'notEntitled':
      return {
        ...base,
        available: false,
        hint: "Not in this build yet: Apple has to approve Private Cloud Compute for Superagent"
      }
    case 'osTooOld':
      return { ...base, available: false, hint: 'Needs macOS 27 or later' }
    case 'deviceNotEligible':
      return { ...base, available: false, hint: "This Mac can't use Private Cloud Compute" }
    case 'systemNotReady':
      return { ...base, available: false, hint: 'Private Cloud Compute is not ready on this Mac yet' }
    default:
      return { ...base, available: false, hint: "Private Cloud Compute isn't available right now" }
  }
}

/** What the chat's agent is told: it is Apple's model in a chat, and what it cannot do. */
export function appleChatInstructions(kind: AppleModelKind): string {
  return (
    `You are ${kind === 'pcc' ? "Apple's Private Cloud Compute model" : "Apple's on-device model"}, ` +
    'answering in a chat inside Superagent, a Mac app for working with coding agents. ' +
    'You cannot run commands, open files, browse or use any tool, and you cannot see the person\'s ' +
    'project. Answer from what is in the conversation. When a request needs work on files, the ' +
    'web or the Mac, say briefly that a coding agent (Claude, Codex or Antigravity from the model ' +
    'menu) can do it. Be concise; use Markdown when it helps.'
  )
}

export interface AppleTurn {
  role: 'person' | 'assistant'
  text: string
}

/**
 * The prompt for the next answer: the earlier turns as a transcript, newest kept whole, the oldest
 * dropped first. The on-device model has a 4K-token context, PCC 32K.
 */
export function appleChatPrompt(history: AppleTurn[], next: string, kind: AppleModelKind): string {
  const max = kind === 'pcc' ? 60_000 : 5_000
  const nextPart = next.length > max ? next.slice(next.length - max) : next
  let room = max - nextPart.length
  const kept: string[] = []
  for (let i = history.length - 1; i >= 0 && room > 200; i--) {
    const t = history[i]
    const line = `${t.role === 'person' ? 'Person' : 'You'}: ${t.text}`
    const piece = line.length > room ? line.slice(0, room - 1) + '…' : line
    kept.unshift(piece)
    room -= piece.length + 2
  }
  if (!kept.length) return nextPart
  return `The conversation so far:\n\n${kept.join('\n\n')}\n\nThe person now says:\n\n${nextPart}`
}

/** The new text a streamed snapshot adds to what was already shown. */
export function snapshotDelta(shown: string, snapshot: string): string {
  return snapshot.startsWith(shown) ? snapshot.slice(shown.length) : ''
}
