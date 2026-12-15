import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

/**
 * Switching workspace lands on the project and chat you were last on in that workspace, every time
 * (2026-12-15, "when switching workspace, sometimes it goes to a random session"). On a CLONE of the
 * real stores:
 *
 *   COVE_PERF_DATA=<data_copy folder> npx playwright test e2e/workspace-switch-lands-real.spec.ts
 *
 * In each workspace it opens a project that is not the first and a chat that is not the newest
 * (by a sidebar click and through the paths that do not go through the sidebar: a split's window,
 * an agent focusing its project), then switches back and forth (also right after New chat and with
 * the Chats page open) and checks where each switch lands. WSL_SHOTS=<dir> saves pictures.
 */
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const SHOTS = process.env.WSL_SHOTS

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-w', model: 'claude-opus-5-5', tools: [] }) + '\\n')
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

type Where = {
  ws: string | null
  chat: string | null
  overlay: string | null
  space: string | null
}

const where = (page: Page): Promise<Where> =>
  page.evaluate(() => {
    const s = (
      window as unknown as {
        __store: {
          getState: () => {
            activeWorkspaceId: string | null
            activeChatId: Record<string, string>
            overlay: string | null
            space: string | null
          }
        }
      }
    ).__store.getState()
    const ws = s.activeWorkspaceId
    return {
      ws,
      chat: ws ? (s.activeChatId[ws] ?? null) : null,
      overlay: s.overlay,
      space: s.space
    }
  })

test('switching workspace lands where you were in that workspace', async () => {
  test.skip(!process.env.COVE_PERF_DATA, 'set COVE_PERF_DATA (copies of a store in use)')
  test.setTimeout(10 * 60_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-wsl-'))
  const data = join(tmp, 'data')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(process.env.COVE_PERF_DATA!, f), join(data, f)])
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
      COVE_NO_GIT_FETCH: '1',
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.e2e', '1')
    })
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => !x.isAlwaysOnTop())!
      w.setSize(1440, 900)
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    await page.waitForFunction(() => !!(window as unknown as { __store?: unknown }).__store)

    const st = await page.evaluate(() => window.cove.spacesList())
    expect(st.spaces.length, 'needs two workspaces').toBeGreaterThanOrEqual(2)
    const spaceA = st.active
    const spaceB = st.spaces.find((s) => s.id !== spaceA)!.id
    const nameOf = (id: string): string => st.spaces.find((s) => s.id === id)!.name
    const switchTo = async (id: string): Promise<void> => {
      await page.locator('[data-testid=workspace-switcher]').click()
      await page.getByRole('menuitemradio', { name: nameOf(id) }).click()
      await expect(page.locator('[data-testid=workspace-switcher]')).toHaveText(
        new RegExp(nameOf(id))
      )
      await expect.poll(async () => (await where(page)).space).toBe(id)
      // Let every event of the switch (projects:changed, spaces:changed, chat lists) settle.
      await page.waitForTimeout(800)
    }

    // A project with 2+ chats that is NOT the first in the sidebar, and a chat in it that is not
    // the newest (the fallbacks a lost memory lands on).
    const pick = async (
      how: 'sidebar' | 'focus',
      nth = 1
    ): Promise<{ ws: string; chat: string }> => {
      const p = await page.evaluate((nth) => {
        const s = (
          window as unknown as {
            __store: {
              getState: () => {
                tree: { workspaces: { id: string; name: string }[] }[]
                chats: Record<string, { id: string; conductorParentId?: string | null }[]>
              }
            }
          }
        ).__store.getState()
        const ws = s.tree.flatMap((g) => g.workspaces)
        const cands = ws.filter((w) => (s.chats[w.id] ?? []).length >= 2)
        const w = cands[Math.min(nth, cands.length - 1)] ?? ws[ws.length - 1]
        const list = s.chats[w.id] ?? []
        const c = list[0]
        return { ws: w.id, chat: c?.id ?? '', name: w.name, total: ws.length }
      }, nth)
      console.log(
        `WSL pick in ${(await where(page)).space}: ${p.name} (${p.total} projects), chat ${p.chat}`
      )
      await page.evaluate(
        ({ ws, chat, how }) => {
          const s = (
            window as unknown as {
              __store: {
                getState: () => {
                  setActive: (id: string) => void
                  selectChat: (w: string, c: string) => void
                }
                setState: (x: Record<string, unknown>) => void
              }
            }
          ).__store
          if (how === 'sidebar') {
            s.getState().setActive(ws)
            if (chat) s.getState().selectChat(ws, chat)
          } else {
            // What an agent's "focus this project" and a split's window do: set it directly.
            s.setState({ activeWorkspaceId: ws })
            if (chat) s.getState().selectChat(ws, chat)
          }
        },
        { ...p, how }
      )
      await page.waitForTimeout(300)
      return { ws: p.ws, chat: p.chat }
    }

    const misses: string[] = []
    // Every chat id of the workspace on screen: a switch must never make one (a browser project
    // with an empty list used to be given a "New chat" while its list had not loaded).
    const chatIds = (): Promise<string[]> =>
      page.evaluate(async () => (await window.cove.chatListAll()).map((c) => c.id))
    const before: Record<string, string[]> = {}
    before[spaceA] = []
    before[spaceB] = []
    const check = async (label: string, want: { ws: string; chat: string }): Promise<void> => {
      const got = await where(page)
      const ok = got.ws === want.ws && (!want.chat || got.chat === want.chat)
      console.log(
        `WSL ${ok ? 'ok  ' : 'MISS'} ${label}: want ${want.ws}/${want.chat} got ${got.ws}/${got.chat}`
      )
      if (!ok) misses.push(label)
    }

    // 1. By a sidebar click in both.
    before[(await where(page)).space!] = await chatIds()
    let a = await pick('sidebar')
    await switchTo(spaceB)
    before[(await where(page)).space!] = await chatIds()
    let b = await pick('sidebar')
    for (let i = 0; i < 4; i++) {
      await switchTo(spaceA)
      await check(`sidebar: back to ${nameOf(spaceA)} #${i}`, a)
      await switchTo(spaceB)
      await check(`sidebar: back to ${nameOf(spaceB)} #${i}`, b)
    }

    // 2. After New chat in B: the new chat is where B lands.
    await page.evaluate(async (ws) => {
      const s = (
        window as unknown as {
          __store: { getState: () => { newChat: (w: string) => Promise<void> } }
        }
      ).__store
      await s.getState().newChat(ws)
    }, b.ws)
    b = { ws: b.ws, chat: (await where(page)).chat! }
    for (let i = 0; i < 3; i++) {
      await switchTo(spaceA)
      await check(`after New chat: back to ${nameOf(spaceA)} #${i}`, a)
      await switchTo(spaceB)
      await check(`after New chat: back to ${nameOf(spaceB)} #${i}`, b)
    }

    // 3. Moved there without the sidebar (an agent focusing its project, a split window).
    await switchTo(spaceA)
    a = await pick('focus', 3)
    await switchTo(spaceB)
    for (let i = 0; i < 3; i++) {
      await switchTo(spaceA)
      await check(`not by sidebar: back to ${nameOf(spaceA)} #${i}`, a)
      await switchTo(spaceB)
      await check(`not by sidebar: back to ${nameOf(spaceB)} #${i}`, b)
    }

    // 4. Loose chats (Chats page): each workspace keeps its own open chat.
    const looseIn = async (): Promise<string | null> =>
      page.evaluate(async () => {
        const h = await window.cove.desktopChatHome()
        const s = (
          window as unknown as {
            __store: {
              getState: () => {
                chats: Record<string, { id: string }[]>
                activeChatId: Record<string, string>
                loadChats: (w: string) => Promise<unknown>
                selectChat: (w: string, c: string) => void
              }
            }
          }
        ).__store.getState()
        if (!h) return null
        await s.loadChats(h.workspaceId)
        const list =
          (
            window as unknown as {
              __store: { getState: () => { chats: Record<string, { id: string }[]> } }
            }
          ).__store.getState().chats[h.workspaceId] ?? []
        const c = list[0]
        if (c) s.selectChat(h.workspaceId, c.id)
        return c ? `${h.workspaceId}|${c.id}` : null
      })
    const looseNow = (): Promise<string | null> =>
      page.evaluate(async () => {
        const h = await window.cove.desktopChatHome()
        const s = (
          window as unknown as {
            __store: { getState: () => { activeChatId: Record<string, string> } }
          }
        ).__store.getState()
        return h ? `${h.workspaceId}|${s.activeChatId[h.workspaceId] ?? ''}` : null
      })
    await switchTo(spaceA)
    const la = await looseIn()
    await switchTo(spaceB)
    const lb = await looseIn()
    for (let i = 0; i < 3; i++) {
      await switchTo(spaceA)
      const ga = await looseNow()
      console.log(
        `WSL ${ga === la ? 'ok  ' : 'MISS'} loose chat in ${nameOf(spaceA)} #${i}: want ${la} got ${ga}`
      )
      if (la && ga !== la) misses.push(`loose A #${i}`)
      await switchTo(spaceB)
      const gb = await looseNow()
      console.log(
        `WSL ${gb === lb ? 'ok  ' : 'MISS'} loose chat in ${nameOf(spaceB)} #${i}: want ${lb} got ${gb}`
      )
      if (lb && gb !== lb) misses.push(`loose B #${i}`)
    }

    // 5. Fast repeated switches (the IPC straight, no waiting between), a chat mid-load, then settle:
    // each workspace still lands on its own last project and chat, never a first-in-list fallback.
    await switchTo(spaceA)
    a = await pick('sidebar', 3)
    await switchTo(spaceB)
    b = await pick('sidebar', 0)
    for (const gap of [0, 5, 15, 40]) {
      for (let round = 0; round < 3; round++) {
        await page.evaluate(
          async ({ ids, gap }) => {
            for (let i = 0; i < 9; i++) {
              await window.cove.spacesSwitch(ids[i % 2])
              if (gap) await new Promise((r) => setTimeout(r, gap))
            }
          },
          { ids: [spaceA, spaceB], gap }
        )
        // Ends on spaceB (9 calls, the last index is even => spaceA)... settle then check what is on screen.
        await page.waitForTimeout(1500)
        const g = await where(page)
        const want = g.space === spaceA ? a : b
        await check(`burst gap ${gap}ms #${round} (on ${nameOf(g.space!)})`, want)
      }
    }

    // 6. The remembered chat is gone (moved to another project): the project shows its Conductor's Main
    // (never a worker agent, never the first of the list), and a switch away and back keeps it.
    type Moved = { ws: string; want: string } | null
    const tryMove = (): Promise<Moved> =>
      page.evaluate(async () => {
        type C = {
          id: string
          conductorParentId?: string | null
          conductorClosedAt?: number | null
        }
        const st = (
          window as unknown as {
            __store: {
              getState: () => {
                tree: { workspaces: { id: string }[] }[]
                chats: Record<string, C[]>
                setActive: (w: string) => void
                selectChat: (w: string, c: string) => void
                moveChatOut: (c: string, w: string, f?: boolean) => Promise<boolean>
              }
            }
          }
        ).__store.getState()
        const ws = st.tree.flatMap((g) => g.workspaces)
        // A project with a Conductor (workers are the newest in its list) and a plain chat to lose.
        const p = ws.find((w) => {
          const l = st.chats[w.id] ?? []
          return (
            l.some((c) => c.conductorParentId) &&
            l.filter((c) => !c.conductorParentId).length >= 2 &&
            !!l[l.length - 1].conductorParentId
          )
        })
        const to = ws.find((w) => w.id !== p?.id)
        if (!p || !to) return null
        const list = st.chats[p.id]
        const mainId = list.find((c) => c.conductorParentId)!.conductorParentId!
        const first = list.find((c) => !c.conductorParentId && c.id !== mainId)!
        st.setActive(p.id)
        st.selectChat(p.id, first.id)
        await st.moveChatOut(first.id, to.id, false)
        const want = { id: mainId }
        return { ws: p.id, want: want.id }
      })
    let moved: Moved = null
    let spaceM = spaceA
    for (const sp of [spaceA, spaceB]) {
      await switchTo(sp)
      moved = await tryMove()
      if (moved) {
        spaceM = sp
        break
      }
    }
    if (moved) {
      await page.waitForTimeout(600)
      await check('remembered chat moved away: its Conductor Main, not a worker', {
        ws: moved.ws,
        chat: moved.want
      })
      const other = spaceM === spaceA ? spaceB : spaceA
      for (let i = 0; i < 2; i++) {
        await switchTo(other)
        await switchTo(spaceM)
        await check(`moved-away chat, back in ${nameOf(spaceM)} #${i}`, {
          ws: moved.ws,
          chat: moved.want
        })
      }
    } else
      console.log(
        'WSL (no project with a Conductor and a plain chat besides its Main: step 6 skipped)'
      )

    // Nothing was created by switching: both workspaces hold the chats they had (New chat in
    // step 2 added one in B, a loose chat is none of these).
    for (const sp of [spaceA, spaceB]) {
      await switchTo(sp)
      const now = await chatIds()
      const made = now.filter((id) => !before[sp].includes(id))
      console.log(
        `WSL ${made.length <= 1 ? 'ok  ' : 'MISS'} chats made in ${nameOf(sp)}: ${made.length}`
      )
      if (made.length > (sp === spaceB ? 1 : 0)) misses.push(`chats made in ${nameOf(sp)}`)
    }

    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true })
      for (const scheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: scheme })
        for (const sp of [spaceA, spaceB]) {
          await switchTo(sp)
          await page.screenshot({ path: join(SHOTS, `back-in-${nameOf(sp)}-${scheme}.png`) })
        }
      }
    }
    expect(misses, 'switches that did not land where you were').toEqual([])
  } finally {
    await app.close()
  }
})
