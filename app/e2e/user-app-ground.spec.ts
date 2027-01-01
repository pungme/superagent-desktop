import { expect, test } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildAppsHost, startAppsHost } from './_apps-host-build'

/**
 * Whether a page is made for the dark is asked of the page (`groundOf`, user-app-view.ts), and main, which
 * runs every window, agent and phone link, reads the answer. A page that wants to hold main up cannot
 * (security review 872: fifty addresses of 8 MB stood it still for five seconds). Real main code, hidden.
 */
const ID = 'notesnotes12'
const page = (body: string): string => `<!doctype html><title>t</title><h1>x</h1><script>${body}</script>`
const links = (n: number, href: string): string =>
  `const s=${href};const f=document.createDocumentFragment();for(let i=0;i<${n};i++){const l=document.createElement('link');l.rel='stylesheet';l.disabled=true;l.href=s+i;f.append(l)};document.head.append(f);`
const AGAIN = `addEventListener('load',()=>setTimeout(()=>location.reload(),20));`
const PAGES: Record<string, string> = {
  'fifty addresses of 8 MB': page(links(50, `'a/'.repeat(4e6)`)),
  'fifty of 1 MB, and it starts itself again and again': page(links(50, `'a/'.repeat(5e5)`) + AGAIN),
  'a hundred thousand addresses': page(links(100_000, `'a.css?'`)),
  'fifty big style files, and it starts itself again and again': page(links(50, `'big.css?'`) + links(50, `'./big.css#'`) + AGAIN)
}

test.beforeAll(() => buildAppsHost())

for (const [name, html] of Object.entries(PAGES))
  test(`a page cannot hold main up: ${name}`, async () => {
    test.setTimeout(60_000)
    const data = mkdtempSync(join(tmpdir(), 'cove-ground-'))
    const host = await startAppsHost(data, [{ id: ID, name: 'N', origin: 'made', page: html }])
    try {
      mkdirSync(join(data, 'apps', ID, 'files'), { recursive: true })
      writeFileSync(join(data, 'apps', ID, 'files', 'big.css'), `body{margin:0}/*${'x'.repeat(1_900_000)}*/`)
      let [on, longest, held] = [true, 0, 0]
      const watch = (async (): Promise<void> => {
        while (on) {
          const t = performance.now()
          await host.ask('/rpc', { method: 'apps.list', params: {} })
          const took = performance.now() - t
          longest = Math.max(longest, took)
          if (took > 50) held += took
          await new Promise((r) => setTimeout(r, 5))
        }
      })()
      // A page that is still busy with itself is not opened yet: only main has to go on.
      void host.ask('/show', { id: ID, on: true }).catch(() => undefined)
      await new Promise((r) => setTimeout(r, 6000))
      on = false
      await watch
      console.log(`${name}: main's longest pause ${Math.round(longest)} ms, ${Math.round(held)} of 6000 ms in pauses over 50`)
      expect(longest).toBeLessThan(1500)
      expect(held).toBeLessThan(2000)
    } finally {
      await host.stop()
      rmSync(data, { recursive: true, force: true })
    }
  })
