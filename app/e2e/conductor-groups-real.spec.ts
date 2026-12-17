import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * Custom groups in the agents list (shared/agent-groups.ts) on a COPY of the user's real stores.
 * COVE_PERF_DATA = a folder with copies of cove.db and transcripts.sqlite that this run may write to
 * (clone it with cp -c first: the groups are saved in its kv), GROUPS_SHOTS = where the pictures go,
 * GROUPS_PROJECT = the project (default: the one with the most open agents).
 *
 *  1. The Conductor's real `conductor_group` tool (over HTTP, as Claude Code calls it) makes two
 *     groups; one holds an agent that needs the person: it stays under Needs you, tagged.
 *  2. The person makes one by hand: right-click a card → New group…, then drags another card onto
 *     its header, renames it with the header's ⋯.
 *  3. The Conductor may not delete or rename the person's group; it dissolves its own.
 *  4. Order: Needs you, the groups, then the states; members keep their state pill; search, a
 *     state filter and the compact column still work; the groups come back after a reload.
 * Pictures: light and dark, wide and narrow, the compact column, the menus.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.GROUPS_SHOTS
const WANT = process.env.GROUPS_PROJECT

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and GROUPS_SHOTS')

function quietEntry(): string {
  const to = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), to)
  return to
}

type S = { chatId: string; ticket: number | null; state?: string; status: string; group?: string; title: string }

test('real data: custom groups by the Conductor and by hand', async () => {
  test.setTimeout(400_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-groups-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const urlFile = join(mkdtempSync(join(tmpdir(), 'cove-groups-url-')), 'mcp-url.txt')
  const app = await electron.launch({
    args: [quietEntry()],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: DATA!,
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production'
    }
  })
  mkdirSync(OUT!, { recursive: true })
  const size = (w: number, h = 900): Promise<void> =>
    app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), [w, h])
  const theme = (page: Page, dark: boolean): Promise<void> =>
    page.evaluate((d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'), dark)
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      for (const k of Object.keys(localStorage))
        if (k.startsWith('cove.conductor.filter:')) localStorage.removeItem(k)
    })
    await size(1440)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await expect.poll(() => existsSync(urlFile), { timeout: 30_000 }).toBe(true)
    const mcpUrl = readFileSync(urlFile, 'utf8')

    // The project: the one asked for, else the one with the most open agents.
    const pick = await page.evaluate(async (want) => {
      const tree = await window.cove.storeTree()
      let best: { id: string; name: string; main: string; open: number } | null = null
      for (const w of tree.flatMap((g) => g.workspaces)) {
        const st = await window.cove.conductorGet(w.id)
        if (!st) continue
        const open = st.sessions.filter((s) => s.status !== 'closed').length
        if (want ? w.name === want : !best || open > best.open)
          best = { id: w.id, name: w.name, main: st.chatId, open }
      }
      return best
    }, WANT)
    expect(pick, 'a project with a Conductor').toBeTruthy()
    console.log('PROJECT', pick!.name, 'open agents', pick!.open)
    expect(pick!.open).toBeGreaterThanOrEqual(17)
    const ws = pick!.id
    const sessions = (): Promise<S[]> =>
      page.evaluate(async (w) => (await window.cove.conductorGet(w))!.sessions as S[], ws)
    const groupsNow = (): Promise<{ id: string; name: string; by: string; members: string[] }[]> =>
      page.evaluate(async (w) => (await window.cove.conductorGet(w))!.groups ?? [], ws)
    const tool = async (args: Record<string, unknown>): Promise<string> => {
      const res = await fetch(`${mcpUrl}?ws=${encodeURIComponent(ws)}&chat=${encodeURIComponent(pick!.main)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'conductor_group', arguments: args } })
      })
      const text = await res.text()
      const json = text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)
      const msg = JSON.parse(json) as { result?: { content: { text?: string }[] }; error?: { message: string } }
      if (msg.error) throw new Error(msg.error.message)
      return msg.result!.content.map((c) => c.text ?? '').join('\n')
    }
    // Start from no groups (an earlier run on the same copy).
    await page.evaluate(async (w) => {
      for (const g of (await window.cove.conductorGet(w))!.groups ?? [])
        await window.cove.conductorGroup(w, { kind: 'delete', id: g.id })
    }, ws)

    const all = (await sessions()).filter((s) => s.status !== 'closed' && s.ticket != null)
    const st = (s: S): string => s.state ?? s.status
    const needs = all.filter((s) => st(s) === 'needs-you')
    const rest = all.filter((s) => st(s) !== 'needs-you')
    console.log('STATES', JSON.stringify(all.reduce<Record<string, number>>((m, s) => ((m[st(s)] = (m[st(s)] ?? 0) + 1), m), {})))
    expect(rest.length).toBeGreaterThanOrEqual(8)
    const ref = (s: S): string => `#${s.ticket}`
    // 1. The Conductor: "Waiting on Apple" (3, plus a needs-you agent when there is one) and
    //    "Beta.89 follow-ups" (3).
    const apple = [...rest.slice(0, 3), ...needs.slice(0, 1)]
    const beta = rest.slice(3, 6)
    const r1 = await tool({ action: 'create', name: 'Waiting on Apple', icon: 'phone', agents: apple.map(ref) })
    console.log('TOOL', r1)
    expect(r1).toContain('"Waiting on Apple" now holds')
    const r2 = await tool({ action: 'create', name: 'Beta.89 follow-ups', icon: 'release', agents: beta.map(ref) })
    expect(r2).toContain('"Beta.89 follow-ups" now holds 3')

    // Open the project's Conductor.
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: pick!.name }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    await page.waitForTimeout(1500)
    const labels = (): Promise<string[]> =>
      panel.getByTestId('conductor-group-label').evaluateAll((els) => els.map((e) => (e.textContent ?? '').replace(/\d+$/, '').trim()))
    await expect.poll(labels).toContain('Waiting on Apple')
    const l1 = await labels()
    console.log('LABELS', JSON.stringify(l1))
    // Needs you and Ready to check first (when any), then the two groups, then the states.
    const gi = l1.indexOf('Waiting on Apple')
    expect(l1[gi + 1]).toBe('Beta.89 follow-ups')
    if (needs.length) expect(l1[0]).toBe('Needs you')
    if (l1.includes('Ready to check')) expect(l1.indexOf('Ready to check')).toBeLessThan(gi)
    for (const w of ['Working', 'Later', 'Waiting', 'Done'])
      if (l1.includes(w)) expect(l1.indexOf(w)).toBeGreaterThan(gi + 1)
    // The needs-you member sits under Needs you, its meta naming its group.
    if (needs.length) {
      const card = panel.locator(`[data-testid=conductor-session][data-chat="${needs[0].chatId}"]`)
      await expect(card).toHaveAttribute('data-group', /.+/)
      await expect(card.getByTestId('conductor-group-tag')).toBeVisible()
      await expect(card.getByTestId('conductor-group-tag')).toHaveText('In Waiting on Apple')
    }
    // Members keep their own state pill (not just the reason).
    const member = panel.locator(`[data-testid=conductor-session][data-chat="${beta[0].chatId}"]`)
    const pill = member.getByTestId('conductor-pill')
    await expect(pill).toBeVisible()
    expect(['Needs you', 'Working', 'Later', 'Waiting', 'Ready to check', 'Done']).toContain(
      ((await pill.textContent()) ?? '').trim()
    )

    const shoot = async (name: string): Promise<void> => {
      for (const dark of [false, true]) {
        await theme(page, dark)
        await page.waitForTimeout(400)
        await page.screenshot({ path: join(OUT!, `${name}-${dark ? 'dark' : 'light'}.png`) })
      }
      await theme(page, false)
    }
    await shoot('1-conductor-groups-wide')

    // 2. By hand: right-click a card → New group… → "iPhone".
    const hand1 = rest[6]
    const card1 = panel.locator(`[data-testid=conductor-session][data-chat="${hand1.chatId}"]`)
    await card1.scrollIntoViewIfNeeded()
    await card1.click({ button: 'right' })
    const menu = page.getByTestId('agent-group-menu')
    await expect(menu).toBeVisible()
    await expect(menu.getByTestId(/agent-group-move-/)).toHaveCount(2)
    await shoot('2-card-menu')
    await menu.getByTestId('agent-group-new').click()
    await menu.getByTestId('agent-group-name').fill('iPhone')
    await shoot('3-new-group')
    await menu.getByTestId('agent-group-save').click()
    await expect(menu).toHaveCount(0)
    await expect.poll(labels).toContain('iPhone')
    // Drag another card onto the iPhone header: one on screen together with the header (a person
    // cannot scroll the list while holding the button; Playwright's dragTo would, under the press).
    const iphone = panel.locator('[data-testid=conductor-group-label]', { hasText: 'iPhone' })
    await page.mouse.move(5, 5)
    await page.waitForTimeout(3200)
    await iphone.scrollIntoViewIfNeeded()
    const hb = (await iphone.boundingBox())!
    const vh = await page.evaluate(() => window.innerHeight)
    const taken = new Set((await groupsNow()).flatMap((g) => g.members))
    const visible = await panel.getByTestId('conductor-session').evaluateAll(
      (els, [top, bottom]) =>
        els
          .filter((e) => {
            const r = e.getBoundingClientRect()
            return r.top > top && r.bottom < bottom
          })
          .map((e) => ({ chatId: e.getAttribute('data-chat')!, state: e.getAttribute('data-state') })),
      [hb.bottom ?? hb.y + hb.height, vh - 10] as [number, number]
    )
    const hand2 = rest.find((x) => !taken.has(x.chatId) && visible.some((v) => v.chatId === x.chatId))!
    expect(hand2, 'a free card on screen with the header').toBeTruthy()
    const card2 = panel.locator(`[data-testid=conductor-session][data-chat="${hand2.chatId}"] .cr-open`)
    await card2.dragTo(iphone)
    await expect
      .poll(async () => (await groupsNow()).find((g) => g.name === 'iPhone')?.members.sort())
      .toEqual([hand1.chatId, hand2.chatId].sort())
    // Rename through the header's ⋯.
    await iphone.hover()
    await iphone.getByTestId('conductor-group-more').click()
    await shoot('4-group-menu')
    await menu.getByTestId('agent-group-rename').click()
    await menu.getByTestId('agent-group-name').fill('iPhone checks')
    await menu.getByTestId('agent-group-save').click()
    await expect.poll(labels).toContain('iPhone checks')
    const g3 = (await groupsNow()).find((g) => g.name === 'iPhone checks')!
    expect(g3.by).toBe('person')

    // 3. The Conductor may not touch the person's group, but may add to it and dissolve its own.
    expect(await tool({ action: 'delete', group: 'iPhone checks' })).toContain('made by the person')
    expect(await tool({ action: 'rename', group: 'iPhone checks', name: 'Phones' })).toContain('made by the person')
    expect(await tool({ action: 'remove', agents: [ref(hand1)] })).toContain('a group the person made')
    expect(await tool({ action: 'list' })).toContain("iPhone checks\" (the person's")
    await page.waitForTimeout(600)
    await page.locator('[data-testid=conductor-tree]').first().evaluate((el) => el.closest('.cd-list')?.scrollTo(0, 0))
    await shoot('5-three-groups-wide')
    // GROUPS_DUMP=<folder>: the real agents and groups for the phone's harness (CONDUCTOR_STATES /
    // CONDUCTOR_GROUPS, as its project "w-site").
    if (process.env.GROUPS_DUMP) {
      mkdirSync(process.env.GROUPS_DUMP, { recursive: true })
      writeFileSync(join(process.env.GROUPS_DUMP, 'states.json'), JSON.stringify({ 'w-site': await sessions() }))
      writeFileSync(join(process.env.GROUPS_DUMP, 'groups.json'), JSON.stringify({ 'w-site': await groupsNow() }))
    }

    // 4. Search, a state filter, narrow, compact.
    const search = panel.locator('input[type=search], [data-testid=conductor-search]').first()
    if (await search.count()) {
      await search.fill(String(beta[0].ticket))
      await expect(panel.getByTestId('conductor-session').first()).toHaveAttribute('data-chat', beta[0].chatId)
      await search.fill('')
    }
    const waitingSeg = panel.getByTestId('conductor-filter-waiting')
    if (await waitingSeg.isVisible().catch(() => false)) {
      await waitingSeg.click()
      await page.waitForTimeout(400)
      const st2 = await panel.getByTestId('conductor-session').evaluateAll((els) => els.map((e) => e.getAttribute('data-state')))
      for (const x of st2) expect(['waiting', 'idle']).toContain(x)
      await shoot('6-filter-waiting')
      await panel.getByTestId('conductor-filter-active').click()
    }
    for (const w of [1100, 900]) {
      await size(w)
      await page.waitForTimeout(700)
      await shoot(`7-narrow-${w}`)
    }
    await size(1440)
    await page.waitForTimeout(500)
    // The compact column beside To-dos.
    await page.getByRole('button', { name: 'Todo', exact: true }).first().click().catch(() => undefined)
    const compact = page.getByTestId('conductor-compact')
    if (await compact.isVisible({ timeout: 5000 }).catch(() => false)) {
      await expect(compact.locator('.cr-grp-label.custom')).toHaveCount(3)
      await shoot('8-compact')
      await page.getByRole('button', { name: 'Todo', exact: true }).first().click().catch(() => undefined)
    } else console.log('COMPACT not reachable')

    // The Conductor dissolves its own group; the person's stays; a reload keeps them.
    expect(await tool({ action: 'delete', group: 'Beta.89 follow-ups' })).toContain('Dissolved')
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const g = await groupsNow()
    expect(g.map((x) => x.name).sort()).toEqual(['Waiting on Apple', 'iPhone checks'])
    const ss = await sessions()
    console.log('MEMBERS', JSON.stringify(g), hand1.chatId, hand2.chatId)
    const iph = g.find((x) => x.name === 'iPhone checks')!
    for (const m of iph.members) expect(ss.find((s) => s.chatId === m)?.group).toBe(iph.id)
    console.log('GROUPS', JSON.stringify(g.map((x) => [x.name, x.by, x.members.length])))
  } finally {
    await app.close()
  }
})
