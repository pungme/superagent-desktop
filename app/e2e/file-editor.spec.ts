import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let app: ElectronApplication
let window: Page
let userDataDir: string
let projectDir: string

const DOC = `# WePush: How we build in 2026
*Tech & Product Vision, draft by pung*

---

## 1. Everything has changed

In 2026, writing software is no longer the hard part. What matters now is **knowing what to build** and building it **fast, safely and well**.

### Three shifts that change our game

**1. Code is cheap now.**
Small teams now build what used to take big ones. See [Gamma](https://gamma.app) and \`lovable\`.

- our creators and brands
- our data on what 21,800 real deals delivered

> People do the judging. Agents do the work.

| Focus area | What it covers | Who |
|---|---|---|
| **Product** | What we build and why. Organises customer conversations for the whole team. Writes the 1-page spec, measures. | Product manager |
| **Experience** | How it looks and feels. Web apps, iOS, Android. The "wow" moments. | UI/UX, app builders |
| **Platform** | Backend, cloud, data, security. Fast, safe, cheap, always on. | Backend & infrastructure |
| **AI agents (shared)** | Build, review, test. Watch production 24/7. Answer support. | Used by everyone |
`

test.beforeAll(async () => {
  userDataDir = mkdtempSync(join(tmpdir(), 'cove-e2e-data-'))
  projectDir = mkdtempSync(join(tmpdir(), 'cove-e2e-proj-'))
  writeFileSync(join(projectDir, 'vision.md'), DOC)
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: userDataDir,
      COVE_E2E_PROJECT: projectDir,
      NODE_ENV: 'production'
    }
  })
  window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  // The editor draws only the lines on screen: zoomed out, the whole short file is drawn.
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(0.5)
  )
  // The seeded project has no conversation, and Files sits on a chat's desk.
  await window.evaluate(async () => {
    const tree = await window.cove.storeTree()
    const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!
    await window.cove.chatCreate(ws.id)
  })
})

test.afterAll(async () => {
  await app?.close()
  for (const dir of [userDataDir, projectDir]) rmSync(dir, { recursive: true, force: true })
})

/** The editor's text, line by line (the file is short, so every line is drawn). */
const editorText = (): Promise<string> =>
  window.evaluate(() =>
    [...document.querySelectorAll('.cm-content .cm-line')].map((l) => l.textContent).join('\n')
  )

/** The project on screen with Files open and vision.md in the viewer; each test starts here. */
async function openDoc(): Promise<void> {
  if (!(await window.locator('.file-tree').count())) {
    await window.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      // A new install's desk has no tools yet: give it Files, as the Agents page would.
      localStorage.setItem('cove.stripApps.v1', '{"builtins":["files"],"removed":[]}')
    })
    await window.reload()
    await window.waitForSelector('.sidebar', { timeout: 20_000 })
    await window.click('.sidebar-item:has-text("e2e-project")')
    await window.waitForSelector('.workspace-toolbar', { timeout: 10_000 })
    await window.click('.toolbar-btn[data-tab="files"]:visible')
  }
  const close = window.locator('.file-viewer-close')
  if (await close.count()) await close.click()
  await window.click('.file-tree :text("vision.md")')
  await window.waitForSelector('.file-viewer-md', { timeout: 10_000 })
}

test('the Markdown editor colours, continues lists and saves', async () => {
  await openDoc()
  if (process.env.SHOT) await window.screenshot({ path: process.env.SHOT + '/file-view.png' })

  await window.click('.file-viewer-tab:has-text("Source")')
  const ta = window.locator('.cm-content')
  await ta.waitFor()
  await expect(ta.locator('.cv-heading').first()).toBeVisible()
  await expect(ta.locator('.cv-strong').first()).toBeVisible()
  expect(await editorText()).toBe(DOC)
  await expect(window.locator('.file-viewer-foot')).toContainText('Markdown')
  await expect(window.locator('.file-viewer-foot')).toContainText('Saved')
  if (process.env.SHOT) await window.screenshot({ path: process.env.SHOT + '/file-edit.png' })
  if (process.env.SHOT) {
    await window.locator('.cm-scroller').evaluate((el) => (el.scrollTop = el.scrollHeight))
    await window.screenshot({ path: process.env.SHOT + '/file-edit-table.png' })
  }

  // Return at the end of a list item starts the next one; Return on an empty one ends the list.
  await ta.locator('.cm-line', { hasText: 'delivered' }).click()
  await ta.press('Meta+ArrowRight')
  await ta.press('Enter')
  await ta.pressSequentially('the trust that we handle the money correctly')
  await ta.press('Enter')
  await ta.press('Enter')
  const value = await editorText()
  expect(value).toContain('delivered\n- the trust that we handle the money correctly\n\n')
  // Saved by itself, without ⌘S: what the agent reads is what you see.
  await expect.poll(() => readFileSync(join(projectDir, 'vision.md'), 'utf8')).toBe(value)
  await expect(window.locator('.file-viewer-save')).toHaveCount(0)

  // ⌘Z and ⌘⇧Z.
  await ta.press('Meta+z')
  expect(await editorText()).not.toBe(value)
  await ta.press('Meta+Shift+z')
  expect(await editorText()).toBe(value)

  await ta.press('Meta+s')
  await expect(window.locator('.file-viewer-foot')).toContainText('Saved')
  expect(readFileSync(join(projectDir, 'vision.md'), 'utf8')).toBe(value)
  if (process.env.SHOT) await window.screenshot({ path: process.env.SHOT + '/file-edit-typed.png' })

  // An agent edits the file while it is open in Edit with nothing unsaved: it shows the new text.
  const file = join(projectDir, 'vision.md')
  writeFileSync(file, value + '\nAdded by the agent.\n')
  await window.evaluate(() => window.dispatchEvent(new Event('cove:workspace-idle')))
  await expect.poll(editorText).toBe(value + '\nAdded by the agent.\n')

  // With unsaved edits of yours, it never replaces them: it asks, and Save does not write over it.
  await ta.press('Meta+ArrowUp')
  await ta.pressSequentially('MINE ')
  writeFileSync(file, 'Agent rewrote everything.\n')
  await window.evaluate(() => window.dispatchEvent(new Event('cove:workspace-idle')))
  await expect(window.locator('.file-viewer-conflict')).toBeVisible()
  expect(await editorText()).toContain('MINE ')
  // Autosave stops at the choice: neither version is written over the other.
  await window.waitForTimeout(1000)
  expect(readFileSync(file, 'utf8')).toBe('Agent rewrote everything.\n')
  await expect(window.locator('.file-viewer-foot')).toContainText('Not saved')
  if (process.env.SHOT)
    await window.screenshot({ path: process.env.SHOT + '/file-edit-conflict.png' })
  // Keep my edits: Save writes mine.
  await window.click('.file-viewer-conflict button:has-text("Keep Mine")')
  await expect.poll(() => readFileSync(file, 'utf8')).toContain('MINE ')
  await expect(window.locator('.file-viewer-foot')).toContainText('Saved')

  // Forgot to save and sent the agent a message: the send writes it first, at once.
  await ta.pressSequentially('sent ')
  await window.evaluate(() => window.dispatchEvent(new Event('cove:flush-edits')))
  await expect.poll(() => readFileSync(file, 'utf8'), { timeout: 400 }).toContain('sent ')

  // Save checks the disk too: a change that landed without a turn ending is not overwritten.
  await ta.pressSequentially('again ')
  writeFileSync(file, 'Agent, mid-turn.\n')
  await ta.press('Meta+s')
  await expect(window.locator('.file-viewer-conflict')).toBeVisible()
  expect(readFileSync(file, 'utf8')).toBe('Agent, mid-turn.\n')
  await window.click('.file-viewer-conflict button:has-text("Use New Version")')
  await expect.poll(editorText).toBe('Agent, mid-turn.\n')
})

test('Markdown edits as the page (WYSIWYG) and keeps the file Markdown', async () => {
  const file = join(projectDir, 'vision.md')
  writeFileSync(file, DOC)
  // Reopen so it loads the fresh file.
  await openDoc()
  await window.click('.file-viewer-tab:has-text("Edit")')
  const doc = window.locator('.fv-wysiwyg-doc')
  await expect(doc).toBeVisible()
  // A real heading and a real table, not marks.
  await expect(doc.locator('h1')).toContainText('WePush: How we build in 2026')
  await expect(doc.locator('table th').first()).toContainText('Focus area')
  await expect(doc.locator('table tr')).toHaveCount(5)
  // Opening it in the editor writes nothing.
  await window.waitForTimeout(1200)
  expect(readFileSync(file, 'utf8')).toBe(DOC)
  if (process.env.SHOT) {
    await doc.locator('table').scrollIntoViewIfNeeded()
    await window.screenshot({ path: process.env.SHOT + '/file-wysiwyg.png' })
  }

  // Type into a table cell: it saves by itself, still as a Markdown table.
  const cell = doc.locator('table td:has-text("Used by everyone")')
  await cell.click()
  await doc.press('End')
  await doc.pressSequentially(' (and Codex)')
  await expect
    .poll(() => readFileSync(file, 'utf8'), { timeout: 5000 })
    .toContain('Used by everyone (and Codex)')
  const saved = readFileSync(file, 'utf8')
  if (process.env.SHOT) writeFileSync(process.env.SHOT + '/wysiwyg-saved.md', saved)
  expect(saved).toMatch(/\|\s*\*\*AI agents \(shared\)\*\*\s*\|/)
  expect(saved).toContain('# WePush: How we build in 2026')

  // An agent's change shows up in the page.
  writeFileSync(file, saved.replace('Everything has changed', 'Everything changed again'))
  await window.evaluate(() => window.dispatchEvent(new Event('cove:workspace-idle')))
  await expect(doc.locator('h2').first()).toContainText('Everything changed again')
})

test('a save that fails says so and keeps the words and the file open', async () => {
  const file = join(projectDir, 'vision.md')
  const doc = '# Shopping list\n\n- apples\n- bread\n- coffee\n'
  writeFileSync(file, doc)
  await openDoc()
  // Normal size here, so the pictures can be read.
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1)
  )
  await window.click('.file-viewer-tab:has-text("Source")')
  const ta = window.locator('.cm-content')
  await ta.waitFor()
  chmodSync(file, 0o444)
  await ta.locator('.cm-line').first().click()
  await ta.pressSequentially('KEPT ')
  const bar = window.locator('.file-viewer-conflict')
  await expect(bar).toContainText('Could not save')
  await expect(window.locator('.file-viewer-foot')).toContainText('Could not save')
  if (process.env.SHOT)
    for (const theme of ['light', 'dark']) {
      await window.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
      await window.waitForTimeout(400)
      await window.screenshot({ path: `${process.env.SHOT}/could-not-save-${theme}.png` })
    }
  await window.click('.file-viewer-close')
  await expect(window.locator('.file-viewer')).toBeVisible()
  expect(await editorText()).toContain('KEPT ')
  expect(readFileSync(file, 'utf8')).toBe(doc)
  chmodSync(file, 0o644)
  await bar.locator('button:has-text("Try Again")').click()
  await expect.poll(() => readFileSync(file, 'utf8')).toContain('KEPT ')
  await expect(bar).toHaveCount(0)
})
