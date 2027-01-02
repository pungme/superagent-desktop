import { expect, type Locator } from '@playwright/test'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/** Every launch of a test copy passes these, so it never asks for the login keychain. */
export const NO_KEYCHAIN = ['--use-mock-keychain', '--password-store=basic']
/** Electron now and then crashes while it quits; macOS then holds the next start behind its "reopen windows?" question. */
export const NO_REOPEN = ['-ApplePersistenceIgnoreState', 'YES']
/** Pages in the app under test find this Mac and nothing else: a made-up login never leaves it. */
export const OFFLINE =
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost, EXCLUDE *.localhost'

/**
 * An empty home and a stand-in `claude` that is signed in and answers every message with "ok", for a
 * spec that is not about the agent: the app under test never sees the person's own ~/.claude or runs
 * their real Claude Code.
 */
export function standIn(): { env: Record<string, string>; remove: () => void } {
  const home = mkdtempSync(join(tmpdir(), 'cove-e2e-home-'))
  const bin = join(home, 'bin')
  mkdirSync(bin)
  mkdirSync(join(home, '.claude'))
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  const claude = join(bin, 'claude')
  writeFileSync(
    claude,
    `#!${process.execPath}
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (args[0] === 'mcp' || args[0] === 'update') process.exit(0)
if (args.includes('text')) { console.log('Test chat'); process.exit(0) }
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-' + process.pid, model: 'claude-opus-5-5', tools: [] })
require('readline').createInterface({ input: process.stdin }).on('line', (l) => {
  let m; try { m = JSON.parse(l) } catch { return }
  if (m.type !== 'user') return
  out({ type: 'assistant', message: { id: 'a' + Date.now(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'ok' }] } })
  out({ type: 'result', subtype: 'success', is_error: false, result: 'ok' })
})
`
  )
  chmodSync(claude, 0o755)
  return {
    env: { HOME: home, COVE_E2E_CLAUDE_BIN: claude },
    remove: () => rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

/**
 * Press a button on a card in the chat that asks the person something. A new card takes no press for a
 * moment (press-pause.ts), and an early one starts that moment again: so wait, as a person would, until the
 * card says it is over. It is read off the card itself (its box has "wait" until then), never a fixed time.
 */
export async function pressAsk(button: Locator, timeout = 30_000): Promise<void> {
  await button.waitFor({ timeout })
  const box = (cls: string): string => `contains(concat(" ", normalize-space(@class), " "), " ${cls} ")`
  const paused = button.locator(`xpath=ancestor::*[${box('easy-pause')} or ${box('easy-guard-actions')} or ${box('dec')}]`)
  // The box is there at all: were it renamed, "nothing waits" would be true of any page.
  await expect(paused).not.toHaveCount(0)
  await expect(button.locator(`xpath=ancestor::*[${box('wait')}]`)).toHaveCount(0)
  await button.click({ timeout })
}
