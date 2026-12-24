import { app } from 'electron'
import { appendFileSync, renameSync, statSync } from 'fs'
import { join } from 'path'

/**
 * The phone link, one line per event, in userData/companion.log (at 512 KB it
 * becomes companion.log.old and a new one begins): the relay link going up and down and why, phones attaching,
 * saying hello, being refused or asked to reconnect, and leaving.
 *
 * "Sometimes the phone doesn't connect" (2026-12-01) left nothing on the Mac
 * to read: these events only went to stdout. Never a token, a secret or a
 * message: ids, states and reasons only.
 */
export const LOG_MAX_BYTES = 512 * 1024
/** How long the file is; read once, then counted. */
let size: number | null = null
export function connLog(line: string): void {
  try {
    const file = join(app.getPath('userData'), 'companion.log')
    const text = `${new Date().toISOString()} ${line}\n`
    if (size === null) size = statSync(file, { throwIfNoEntry: false })?.size ?? 0
    if (size > 0 && size + Buffer.byteLength(text) > LOG_MAX_BYTES) {
      size = 0
      try {
        renameSync(file, file + '.old')
      } catch {
        /* gone already, or not ours to move: try again after as much more */
      }
    }
    appendFileSync(file, text)
    size += Buffer.byteLength(text)
  } catch {
    /* logging must never break the link */
  }
}
