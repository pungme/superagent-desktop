import { homedir } from 'node:os'
import { basename } from 'node:path'
import { likelyMonth } from '../shared/months'
import { createChat, getTree, setChatTitle } from './store'
import { registerAppSteps } from './user-app-steps'

/** The steps of the example apps, only in a quiet test copy (e2e/app-steps.spec.ts): what Ship check and Get my invoices do with them, at its smallest. */
export function registerExampleSteps(): void {
  registerAppSteps('example-month', {
    ready: async (_a, given) =>
      given.month === '2020-01' ? { why: 'That month is closed.' } : given.paths?.[0]?.endsWith('needs-mail') ? { why: 'Apple Mail is not connected yet.', mail: true } : undefined,
    offer: () => ({ month: likelyMonth(new Date()), folder: homedir() })
  })
  registerAppSteps('example-lines', {
    lines: async (paths) => Object.fromEntries(paths.map((p) => [p, '3 changes since 1.0'])),
    begin: async (_a, given) => (given.paths?.[0] ? { what: `Looking at ${basename(given.paths[0])}`, text: `Look at this, in my own words:\n\n${given.paths[0]}` } : undefined),
    apart: async (_id, item) => {
      const w = getTree().flatMap((g) => g.workspaces).find((w) => w.kind !== 'browser' && w.id !== '__desktop_chat__')
      if (!w) return { ok: false, why: 'Add a project first.' }
      const id = createChat(w.id)
      setChatTitle(id, `Fix: ${item}`)
      return { ok: true, chat: { id, workspace: w.id } }
    }
  })
}
