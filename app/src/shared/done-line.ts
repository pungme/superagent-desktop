import { afterLastReply } from './conductor-state'

/**
 * What a "done" notification says: the opening line of THIS chat's last reply,
 * read from the chat's own log.
 *
 * It used to be one line per project, sent by the window from whichever chat
 * was open on the Mac. Every agent that finished in the background then sent
 * that chat's line: on 2026-12-19 two opencrew agents finished two seconds
 * apart and the phone showed the Conductor's reply from seven minutes before,
 * twice, which read as one push arriving twice.
 *
 * Nothing (the notification falls back to "Tap to see what it did.") when the
 * chat has no reply yet, or its last reply was already answered by a newer
 * message, so a line is never from another turn or another chat.
 */
export function doneLine(events: { kind: string; data: string }[], max = 180): string | undefined {
  const { reply, after } = afterLastReply(events)
  if (!reply || after === 'a new message') return undefined
  const line = reply
    .split('\n')
    .map((l) => l.replace(/[#*_`>]/g, '').trim())
    .find((l) => l.length > 0)
  return line ? line.slice(0, max) : undefined
}
