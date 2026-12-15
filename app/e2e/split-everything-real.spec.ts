import { test, expect, _electron as electron, type Locator, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Real data (2026-12-15, "why i still cannot do chat split screen. i said it should work for
 * everything"): on a CLONE of the person's stores (COVE_PERF_DATA), in every workspace, every KIND
 * of sidebar row (project, branch, chat in a project, Pinned, Recents, Favorites, a loose chat in
 * Chats, a Conductor card, an agent of a Conductor) is dragged onto the window and ⌘-clicked, from a
 * chat on screen and from nothing on screen. Each must open that chat in a window beside.
 * SPLITALL_SHOTS=<dir> saves a light and a dark picture of each kind split. SPLITALL_EXPECT=0
 * records an old build without failing. SPLITALL_KINDS=a,b limits the kinds.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.SPLITALL_SHOTS
const STRICT = process.env.SPLITALL_EXPECT !== '0'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const ONLY = process.env.SPLITALL_KINDS?.split(',')
const FAKE = `#!${process.execPath}
const a = process.argv.slice(2)
if (a[0] === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (a[0] === 'auth' && a[1] === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`
test.skip(!DATA, 'set COVE_PERF_DATA')

type Store = {
  getState: () => {
    split: { tiles: { ws: string; chat: string }[] } | null
    closeTile: (i: number) => void
    setOverlay: (o: string | null) => void
    activeWorkspaceId: string | null
    activeChatId: Record<string, string>
    overlay: string | null
  }
}
const KINDS: Record<string, string> = {
  project: '.sidebar .sidebar-item-wrap > .sidebar-item[data-split-ws]',
  branch: '.sidebar .sidebar-branch[data-chat-id]',
  'project-chat': '.sidebar .chat-tree-row[data-chat-id]',
  pinned: '.sidebar .sidebar-pinned-shortcuts .activity-row',
  recents: '.sidebar .sidebar-recents .activity-row',
  favorites: '.sidebar [data-fav-chat] .activity-row',
  chats: '.sidebar .sidebar-chat-row[data-chat-id]:not(.sidebar-conductor-row)',
  conductor: '.sidebar [data-testid=sidebar-conductor-row]',
  agent: '.sidebar [data-testid=sidebar-conductor-agent]'
}

const state = (
  p: Page
): Promise<{ tiles: { ws: string; chat: string }[]; overlay: string | null }> =>
  p.evaluate(() => {
    const s = (window as unknown as { __store: Store }).__store.getState()
    return { tiles: s.split?.tiles ?? [], overlay: s.overlay }
  })
const closeAll = (p: Page): Promise<void> =>
  p.evaluate(() => {
    const st = (
      window as unknown as {
        __store: {
          getState: () => Store['getState'] extends () => infer R ? R : never
          setState: (x: unknown) => void
        }
      }
    ).__store
    const s = st.getState()
    for (let i = (s.split?.tiles.length ?? 0) - 1; i > 0; i--) s.closeTile(i)
    // Whatever is left of a split, and its saved copy, goes: the next try starts clean.
    st.setState({ split: null })
  })

/** What a row stands for, read off the row (the chat it opens, or only its project). */
const target = (row: Locator): Promise<{ ws: string | null; chat: string | null }> =>
  row.evaluate((e) => {
    const el = e as HTMLElement
    const d = (k: string): string | null =>
      el.dataset[k] ??
      el.closest<HTMLElement>(`[data-${k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}]`)
        ?.dataset[k] ??
      null
    return {
      ws: d('splitWs') ?? d('ws'),
      chat: d('splitChat') || d('chatId') || d('favChat') || d('agentChat')
    }
  })

test('real data: every kind of row opens beside, dragged or ⌘-clicked, in every workspace', async () => {
  test.setTimeout(900_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-splitall-'))
  const data = join(tmp, 'data')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
      NODE_ENV: 'production'
    }
  })
  const page = await app.firstWindow()
  const fails: string[] = []
  const seen = new Set<string>()
  try {
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.e2e', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1920, 1080))
    await page.reload()
    await page.waitForSelector('.sidebar', { state: 'attached', timeout: 90_000 })
    const spaces = await page.evaluate(() => window.cove.spacesList())

    const dragOnto = async (row: Locator): Promise<boolean> => {
      await row.scrollIntoViewIfNeeded()
      const from = (await row.boundingBox())!
      const to = (await page.locator('.content').first().boundingBox())!
      await page.mouse.move(from.x + Math.min(30, from.width / 2), from.y + from.height / 2)
      await page.mouse.down()
      await page.mouse.move(from.x + Math.min(30, from.width / 2) + 30, from.y + from.height / 2, {
        steps: 4
      })
      await page.mouse.move(to.x + to.width * 0.85, to.y + to.height / 2, { steps: 14 })
      const ghost = await page.locator('.split-ghost.new').isVisible()
      if (process.env.SPLITALL_DEBUG)
        console.log(
          'SPLITALL drag',
          JSON.stringify({
            from,
            to,
            drag: await page.evaluate(
              () =>
                (window as unknown as { __store: { getState: () => any } }).__store.getState()
                  .splitDrag
            ),
            side: await page.evaluate(
              () => document.querySelector('aside.sidebar')?.getBoundingClientRect().right
            )
          })
        )
      await page.mouse.up()
      await page.waitForTimeout(900)
      return ghost
    }

    for (const sp of spaces.spaces) {
      await page.evaluate((id) => window.cove.spacesSwitch(id), sp.id)
      await page.waitForTimeout(2500)
      // Start on an ordinary project chat: a Conductor with a page open folds the sidebar away.
      await page.evaluate(() => {
        const st = (window as unknown as { __store: { getState: () => any } }).__store.getState()
        const ws = st.tree
          .flatMap((g: any) => g.workspaces)
          .find(
            (w: any) =>
              w.kind !== 'browser' &&
              (st.chats[w.id] ?? []).some((c: any) => !c.conductorParentId && !c.cwd)
          )
        if (!ws) return
        const c = st.chats[ws.id].find((x: any) => !x.conductorParentId && !x.cwd)
        st.setActive(ws.id)
        st.selectChat(ws.id, c.id)
      })
      await page.waitForTimeout(1500)
      // The sidebar can be folded away by a Conductor desk that has no room; bring it back.
      const sideW = (): Promise<number> =>
        page.evaluate(
          () => document.querySelector('aside.sidebar')?.getBoundingClientRect().width ?? 0
        )
      if ((await sideW()) < 100) {
        await page.evaluate(() => window.dispatchEvent(new Event('cove:toggle-sidebar')))
        await page.waitForTimeout(800)
      }
      console.log(`SPLITALL ${sp.name}: sidebar ${Math.round(await sideW())}px wide`)
      for (const [kind, sel] of Object.entries(KINDS)) {
        if (ONLY && !ONLY.includes(kind)) continue
        for (const from of ['chat on screen', 'nothing on screen'] as const) {
          for (const how of ['drag', 'cmd-click'] as const) {
            if (how === 'cmd-click' && from === 'nothing on screen') continue
            await closeAll(page)
            // A chat on screen: the first project row's chat; nothing: the start surface.
            await page.evaluate((nothing) => {
              const s = (window as unknown as { __store: Store }).__store.getState()
              s.setOverlay(null)
              if (nothing) {
                const ws = s.activeWorkspaceId
                if (ws)
                  (
                    window as unknown as { __store: { setState: (p: unknown) => void } }
                  ).__store.setState((st: { activeChatId: Record<string, string> }) => ({
                    activeChatId: { ...st.activeChatId, [ws]: '' }
                  }))
              }
            }, from === 'nothing on screen')
            await page.waitForTimeout(400)
            if (process.env.SPLITALL_DEBUG && how === 'drag' && from === 'chat on screen')
              console.log(
                'SPLITALL dbg',
                kind,
                JSON.stringify(
                  await page.evaluate((sel) => {
                    const e = document.querySelector(sel) as HTMLElement | null
                    const st = (
                      window as unknown as { __store: { getState: () => any } }
                    ).__store.getState()
                    return {
                      html: e?.outerHTML.slice(0, 300),
                      overlay: st.overlay,
                      active: st.activeWorkspaceId,
                      chat: st.activeChatId[st.activeWorkspaceId],
                      splitLayer: !!document.querySelector('.split-drop'),
                      canvas: st.splitCanvas
                    }
                  }, sel)
                )
              )
            const rows = page.locator(`${sel}:visible`)
            const n = await rows.count()
            if (n === 0) {
              const key = `${sp.name}/${kind}`
              if (!seen.has(key))
                console.log(`SPLITALL ${sp.name} ${kind}: no such row in this workspace`)
              seen.add(key)
              continue
            }
            const base = await page.evaluate(() => {
              const s = (window as unknown as { __store: Store }).__store.getState()
              return s.activeWorkspaceId ? s.activeChatId[s.activeWorkspaceId] || null : null
            })
            if (from === 'chat on screen' && !base) {
              console.log(`SPLITALL ${sp.name} ${kind}: no chat to start from in this workspace`)
              continue
            }
            for (const i of [0, Math.min(1, n - 1)].filter((v, k, a) => a.indexOf(v) === k)) {
              const row = rows.nth(i)
              const t = await target(row)
              if (!t.ws || (t.chat && t.chat === base)) {
                console.log(
                  `SPLITALL ${sp.name} ${kind}: row ${i} skipped (${JSON.stringify(t)} base ${base})`
                )
                continue
              }
              const name = (await row.innerText()).split('\n')[0].trim().slice(0, 40)
              let ghost = false
              try {
                if (how === 'drag') ghost = await dragOnto(row)
                else {
                  await row.click({ modifiers: ['Meta'], timeout: 5000 })
                  await page.waitForTimeout(900)
                }
              } catch (e) {
                console.log(
                  `SPLITALL ${sp.name} ${kind} (${from}, ${how}) "${name}": row not usable (${String(e).split('\n')[0].slice(0, 80)})`
                )
                await page.mouse.up().catch(() => {})
                continue
              }
              const st = await state(page)
              if (process.env.SPLITALL_DEBUG)
                console.log(
                  'SPLITALL post',
                  JSON.stringify(
                    await page.evaluate((t) => {
                      const g = (
                        window as unknown as { __store: { getState: () => any } }
                      ).__store.getState()
                      return {
                        t,
                        inList: !!t.ws && (g.chats[t.ws] ?? []).some((c: any) => c.id === t.chat),
                        row: (g.chats[t.ws!] ?? []).find((c: any) => c.id === t.chat),
                        active: g.activeWorkspaceId,
                        activeChat: g.activeChatId[g.activeWorkspaceId],
                        split: g.split?.tiles
                      }
                    }, t)
                  )
                )
              const got = st.tiles.map((x) => x.ws)
              const shown = await page.evaluate(() => {
                const g = (
                  window as unknown as { __store: { getState: () => any } }
                ).__store.getState()
                const w = g.overlay === 'chats' ? null : g.activeWorkspaceId
                return {
                  ws: w,
                  chat: w ? g.activeChatId[w] : null,
                  home: g.activeChatId['__desktop_chat__'] ?? null
                }
              })
              const ok =
                from === 'nothing on screen'
                  ? (got.includes(t.ws) || shown.ws === t.ws || t.ws === '__desktop_chat__') &&
                    (!t.chat ||
                      st.tiles.some((x) => x.chat === t.chat) ||
                      shown.chat === t.chat ||
                      shown.home === t.chat)
                  : st.tiles.length >= 2 &&
                    got.includes(t.ws) &&
                    (!t.chat || st.tiles.some((x) => x.chat === t.chat))
              console.log(
                `SPLITALL ${sp.name} ${kind} (${from}, ${how}) "${name}": preview ${ghost}, ${ok ? 'OPENED' : 'FAILED'} tiles ${st.tiles.length}`
              )
              if (!ok) fails.push(`${sp.name} ${kind} ${from} ${how}: ${name}`)
              if (OUT && ok && i === 0 && from === 'chat on screen' && how === 'drag') {
                mkdirSync(OUT, { recursive: true })
                for (const theme of ['light', 'dark']) {
                  await page.evaluate(
                    (th) => document.documentElement.setAttribute('data-theme', th),
                    theme
                  )
                  await page.waitForTimeout(350)
                  await page.screenshot({
                    path: join(OUT, `${sp.name}-${kind}-${theme}.png`.replace(/[^\w.-]+/g, '_'))
                  })
                }
                await page.evaluate(() => document.documentElement.removeAttribute('data-theme'))
              }
            }
          }
        }
      }
    }
    console.log(`SPLITALL failures: ${fails.length}`)
    if (STRICT) expect(fails).toEqual([])
  } finally {
    await app.close().catch(() => {})
    rmSync(tmp, { recursive: true, force: true })
  }
})
