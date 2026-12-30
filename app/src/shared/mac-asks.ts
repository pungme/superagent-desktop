import type { CleanupAnswer, CleanupCard } from './cleanup-agent'
import { sizeText } from './big-items'
import { CLEANUP_CHOICES, daysLabel, formatBytes, type ConductorCleanupProposal } from './conductor-cleanup'

/**
 * A question of the Mac's own as a phone draws it (2026-12-27, "ios should support everything from
 * desktop"): closing an agent that holds work, deleting one, and the two clean-up questions. The Mac
 * writes all of it; the phone shows it and sends back which button of that very question was pressed
 * (main/companion/mac-asks.ts). Pure: the words, and what each button means.
 */
export interface WireMacAskButton {
  id: string
  label: string
  /** A second line: what it does. */
  hint?: string
  look: 'primary' | 'plain' | 'danger'
  /** The phone asks for Face ID, Touch ID or the passcode first: something is lost, or lands on main. */
  proof?: true
  /** Counts only with something ticked. */
  needsItems?: true
}
export interface WireMacAsk {
  /** Of this one question as it reads now. Another wording is another id. */
  id: string
  kind: 'close' | 'delete' | 'clean-up' | 'old-agents'
  workspaceId?: string
  title: string
  text: string
  items?: { id: string; title: string; text?: string; size?: string }[]
  /** The items are ticked; without it they only say what is meant. */
  pick?: true
  /** Under the items: "and 12 more", what stays. */
  note?: string
  buttons: WireMacAskButton[]
  /** A setting changed from the question itself; each option answers like a button. */
  menu?: { label: string; value: string; options: { id: string; label: string }[] }
}
export type MacAskWords = Omit<WireMacAsk, 'id'>

export function closeAskWords(
  workspaceId: string,
  w: { title: string; detail: string; keep: string; close: string }
): MacAskWords {
  return {
    kind: 'close',
    workspaceId,
    title: w.title,
    text: w.detail,
    buttons: [
      { id: 'keep', label: w.keep, look: 'primary' },
      { id: 'close', label: w.close, look: 'danger' }
    ]
  }
}

/** The Mac's sheet for an agent with commits not on main (renderer BulkDelete.tsx). */
export function deleteAskWords(
  workspaceId: string,
  a: { title: string; unmerged: number | null; branch: string | null },
  mergeFailed?: string
): MacAskWords {
  const one = a.unmerged === 1
  const commits = a.unmerged === null ? 'Commits' : `${a.unmerged} commit${one ? '' : 's'}`
  return {
    kind: 'delete',
    workspaceId,
    title: `Delete ${a.title || 'this agent'}?`,
    text:
      (mergeFailed ? `${mergeFailed}\n\n` : '') +
      `${commits} on ${a.branch || 'its branch'} ${one ? 'is' : 'are'} not on main yet. What should happen to ${one ? 'it' : 'them'}?`,
    buttons: [
      ...(mergeFailed
        ? []
        : [
            {
              id: 'merge',
              label: 'Merge to Main & Delete',
              hint: 'Lands the work on main, then deletes the agent',
              look: 'primary',
              proof: true
            } as const
          ]),
      {
        id: 'keep',
        label: 'Delete, Keep Branch',
        hint: 'The chat goes; its folder and branch stay for later',
        look: 'plain'
      },
      {
        id: 'discard',
        label: 'Delete & Discard Work',
        hint: 'The chat, folder and branch go. The work is lost',
        look: 'danger',
        proof: true
      }
    ]
  }
}

/** The clean-up agent's three questions (renderer CleanupCard.tsx). */
export function cleanupAskWords(card: CleanupCard): MacAskWords {
  if (card.type === 'question') {
    const processes = card.items.every((i) => i.kind === 'process')
    const mixed = card.items.some((i) => i.kind === 'process' || i.kind === 'simulator')
    return {
      kind: 'clean-up',
      title: 'Can any of these go?',
      text: 'Tick what may go. Everything else stays.',
      items: card.items.map((i) => ({
        id: i.id,
        title: i.title,
        text: i.detail !== i.what ? `${i.what}\n${i.detail}` : i.what,
        size: sizeText(i.bytes) + (i.kind === 'process' ? ' memory' : '')
      })),
      pick: true,
      buttons: [
        {
          id: 'go',
          label: processes ? 'Stop selected' : mixed ? 'Clean up selected' : 'Delete selected',
          look: 'danger',
          proof: true,
          needsItems: true
        },
        { id: 'none', label: 'Keep all', look: 'plain' }
      ]
    }
  }
  if (card.type === 'ask')
    return {
      kind: 'clean-up',
      title: 'Clean up now?',
      text: `${card.why} ${card.estimate}`,
      buttons: [
        { id: 'start', label: 'Start', look: 'primary' },
        { id: 'skip', label: 'Skip', look: 'plain' }
      ]
    }
  return {
    kind: 'clean-up',
    title: 'Should an agent clean up from time to time?',
    text: `${card.why} ${card.estimate} It removes only what is made again by itself, and asks you about everything else. With Ask me first, too, it clears the wallpaper previews and logs of unused simulators by itself. You can change this on your Mac in Settings → Advanced.`,
    buttons: [
      { id: 'auto', label: 'Automatic', look: 'primary' },
      { id: 'ask', label: 'Ask me first', look: 'plain' },
      { id: 'off', label: 'Off', look: 'plain' },
      { id: 'later', label: 'Not now', look: 'plain' }
    ]
  }
}

/** What a button of the card above says to main/cleanup-agent.ts. */
export function cleanupAnswerOf(card: CleanupCard, button: string, ids: string[]): CleanupAnswer | null {
  if (card.type === 'question')
    return button === 'go' ? { type: 'question', ids } : button === 'none' ? { type: 'question', ids: [] } : null
  if (card.type === 'ask')
    return button === 'start' || button === 'skip' ? { type: 'ask', pick: button } : null
  return button === 'auto' || button === 'ask' || button === 'off' || button === 'later'
    ? { type: 'choose', pick: button }
    : null
}

const SHOWN = 40

/** The one question before old agents are deleted for the first time (renderer ConductorCleanup.tsx). */
export function oldAgentsAskWords(p: ConductorCleanupProposal): MacAskWords {
  const n = p.items.length
  const more = n - SHOWN
  const note = [
    more > 0 ? `And ${more} more.` : '',
    p.kept.length
      ? `Staying: ${p.kept.length} (${p.kept[0].label}${p.kept.length > 1 ? ', …' : ''}).`
      : ''
  ]
    .filter(Boolean)
    .join(' ')
  return {
    kind: 'old-agents',
    title: 'Clean up old agents?',
    text:
      `${n} agent${n === 1 ? ' has' : 's have'} been closed or done for more than ${p.days} days.` +
      (p.bytes > 0 ? ` Removing ${n === 1 ? 'it' : 'them'} frees ${formatBytes(p.bytes)}.` : '') +
      ' Each agent’s one-line history stays in the Conductor’s memory.',
    items: p.items.slice(0, SHOWN).map((i) => ({
      id: i.chatId,
      title: i.title || 'Untitled agent',
      text: i.project,
      ...(i.bytes > 0 ? { size: formatBytes(i.bytes) } : {})
    })),
    ...(note ? { note } : {}),
    buttons: [
      { id: 'now', label: 'Clean up now', look: 'danger', proof: true },
      { id: 'keep', label: 'Keep everything', look: 'plain' }
    ],
    menu: {
      label: 'Change days',
      value: `days:${p.days}`,
      options: CLEANUP_CHOICES.map((d) => ({ id: `days:${d}`, label: daysLabel(d) }))
    }
  }
}
