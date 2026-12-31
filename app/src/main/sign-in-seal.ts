import { anyAuthHeld } from './http-auth-guard'
/**
 * Which chats' pages Superagent is signing in on right now (logins.ts), by base pane
 * id → when it started. Its own module with no imports, so computer-tools.ts can ask
 * without pulling in the browser code (automation.ts owns sealing and unsealing).
 */
export const sealedPanes = new Map<string, number>()

/** Some page is being signed in on right now (computer use holds still meanwhile). */
export function anySealed(): boolean {
  return sealedPanes.size > 0 || anyAuthHeld()
}
