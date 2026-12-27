import { test, expect, chromium } from '@playwright/test'
import { existsSync } from 'fs'
import { ChooserWatch, type PendingChooser } from '../src/main/file-chooser'

/**
 * In the person's own browser only the page can tell that they pressed something
 * (file-chooser.ts, `listen`). A real Brave, with the holding on one debugger session and the
 * presses on another: the agent's own are announced to it, the person's are not.
 */
const BRAVE = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'
test.skip(!existsSync(BRAVE), 'Brave is not installed')

test("Brave: the agent's press is held, the person's is not", async () => {
  const browser = await chromium.launch({
    executablePath: BRAVE,
    args: ['--use-mock-keychain', '--password-store=basic']
  })
  try {
    const page = await browser.newPage()
    await page.setContent(`<button onclick="const i = document.createElement('input'); i.type = 'file';
      i.onclick = () => { window.asked = (window.asked || 0) + 1 }; i.click()">Upload</button>`)
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Runtime.enable')
    const sent: string[] = []
    const held: PendingChooser[] = []
    const watch = new ChooserWatch(
      {
        send: (m, p) => {
          if (m === 'Page.setInterceptFileChooserDialog') sent.push(`hold ${p?.enabled}`)
          return cdp.send(m as 'Page.enable', p as never)
        },
        on: (fn) => {
          for (const m of ['Page.fileChooserOpened', 'Runtime.bindingCalled'] as const)
            cdp.on(m, (p) => fn(m, p as unknown as Record<string, unknown>))
        }
      },
      (p) => held.push(p),
      true
    )
    expect(await watch.arm()).toBe(true)
    const over = watch.expect(['pointerdown', 'pointerup'])
    await page.click('button')
    over()
    await expect.poll(() => held.length).toBe(1)
    expect(watch.personActing).toBe(false)

    watch.pending = null
    await page.click('button')
    await expect.poll(() => watch.personActing).toBe(true)
    await expect.poll(() => sent.at(-1)).toBe('hold false')
    await page.waitForTimeout(500)
    expect(watch.pending).toBeNull()
    expect(held.length).toBe(1)
    expect(await page.evaluate('window.asked')).toBeGreaterThanOrEqual(2)
    // Pages see none of it.
    expect(await page.evaluate("'__superagentHeard' in window || '__on' in window")).toBe(false)
  } finally {
    await browser.close()
  }
})
