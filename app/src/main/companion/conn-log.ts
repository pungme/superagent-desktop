import { app } from 'electron'
import { appendFileSync, renameSync, statSync } from 'fs'
import { join } from 'path'

/**
 * The phone link, one line per event, in userData/companion.log (rotated once
 * at ~512 KB): the relay link going up and down and why, phones attaching,
 * saying hello, being refused or asked to reconnect, and leaving.
 *
 * "Sometimes the phone doesn't connect" (2026-12-01) left nothing on the Mac
 * to read: these events only went to stdout. Never a token, a secret or a
 * message: ids, states and reasons only.
 */
let rotated = false
export function connLog(line: string): void {
  try {
    const file = join(app.getPath('userData'), 'companion.log')
    if (!rotated) {
      rotated = true
      try {
        if (statSync(file).size > 512 * 1024) renameSync(file, file + '.old')
      } catch {
        /* first run — no log yet */
      }
    }
    appendFileSync(file, `${new Date().toISOString()} ${line}\n`)
  } catch {
    /* logging must never break the link */
  }
}
