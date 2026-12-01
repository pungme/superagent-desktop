import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * Real data: what the window process holds in memory. COVE_PERF_DATA = a folder with copies of
 * cove.db and transcripts.sqlite (cloned again per run, never written). RAM_OUT=<folder> keeps
 * the numbers (ram.json), a heap summary by constructor and light/dark pictures. Opens every
 * project's Conductor and up to RAM_CARDS agents of each, then reads process memory (Electron's
 * own metrics, V8 heap after a forced GC, and a heap snapshot summed by constructor).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.RAM_OUT
const CARDS = Number(process.env.RAM_CARDS ?? 6)
const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-w', model: 'claude-opus-5-5', tools: [] }) + '\\n')
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

test.skip(!DATA, 'set COVE_PERF_DATA')

test('real data: window memory', async () => {
  test.setTimeout(600_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-ram-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const data = mkdtempSync(join(tmpdir(), 'cove-ram-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  if (OUT) mkdirSync(OUT, { recursive: true })
  const main = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
  const app = await electron.launch({
    args: [join(main, 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production'
    }
  })
  const result: Record<string, unknown> = {}
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })

    const cdp = await page.context().newCDPSession(page)
    const metrics = async (label: string): Promise<void> => {
      await cdp.send('HeapProfiler.collectGarbage')
      const heap = await cdp.send('Runtime.getHeapUsage')
      const m = await app.evaluate(({ app: a }) =>
        a.getAppMetrics().map((p) => ({
          type: p.type,
          name: p.name,
          mb: Math.round(p.memory.workingSetSize / 1024),
          priv: Math.round((p.memory.privateBytes ?? 0) / 1024)
        }))
      )
      const mainHeap = await app.evaluate(() =>
        Math.round(process.memoryUsage().heapUsed / 1048576)
      )
      result[label] = {
        rendererHeapUsedMB: Math.round(heap.usedSize / 1048576),
        rendererHeapTotalMB: Math.round(heap.totalSize / 1048576),
        mainHeapUsedMB: mainHeap,
        processes: m,
        domNodes: await page.evaluate(() => document.getElementsByTagName('*').length)
      }
      console.log(
        'RAM',
        label,
        (result[label] as { rendererHeapUsedMB: number }).rendererHeapUsedMB,
        'MB heap; ',
        m.map((p) => `${p.type}:${p.mb}`).join(' ')
      )
    }
    await page.waitForTimeout(3000)
    await metrics('0-start')

    const n = await rows.count()
    let opened = 0
    for (let i = 0; i < n; i++) {
      await rows.nth(i).locator('.sidebar-conductor-name').click()
      await page.waitForTimeout(1200)
      const cards = page.getByTestId('conductor-session').filter({ visible: true })
      const c = Math.min(await cards.count(), CARDS)
      for (let k = 0; k < c; k++) {
        await cards
          .nth(k)
          .click()
          .catch(() => {})
        await page.waitForTimeout(900)
        opened++
        await page.keyboard.press('Escape')
        await page.waitForTimeout(300)
      }
    }
    result.opened = opened
    await page.waitForTimeout(2000)
    await metrics('1-after-visiting')
    if (OUT) {
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
      await page.screenshot({ path: join(OUT, 'light.png') })
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
      await page.screenshot({ path: join(OUT, 'dark.png') })
      // Heap snapshot, summed by constructor name.
      const chunks: string[] = []
      cdp.on('HeapProfiler.addHeapSnapshotChunk', (e) => chunks.push(e.chunk))
      await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false })
      const snap = JSON.parse(chunks.join(''))
      const f = snap.snapshot.meta.node_fields as string[]
      const types = snap.snapshot.meta.node_types[0] as string[]
      const w = f.length
      const iT = f.indexOf('type'),
        iN = f.indexOf('name'),
        iS = f.indexOf('self_size')
      const by = new Map<string, { n: number; bytes: number }>()
      for (let i = 0; i < snap.nodes.length; i += w) {
        const t = types[snap.nodes[i + iT]]
        let name = snap.strings[snap.nodes[i + iN]] as string
        if (t === 'string' || t === 'concatenated string' || t === 'sliced string') name = `(${t})`
        else if (t === 'array' || t === 'code' || t === 'closure' || t === 'hidden')
          name = `(${t}) ${name.slice(0, 40)}`
        const e = by.get(name) ?? { n: 0, bytes: 0 }
        e.n++
        e.bytes += snap.nodes[i + iS]
        by.set(name, e)
      }
      const big: { len: number; head: string; type: string }[] = []
      const iL = f.indexOf('self_size')
      for (let i = 0; i < snap.nodes.length; i += w) {
        const t = types[snap.nodes[i + iT]]
        if ((t === 'string' || t === 'concatenated string') && snap.nodes[i + iS] > 200_000)
          big.push({
            len: snap.nodes[i + iS],
            type: t,
            head: String(snap.strings[snap.nodes[i + iN]]).slice(0, 90)
          })
      }
      big.sort((a, b) => b.len - a.len)
      const buckets: Record<string, { n: number; mb: number }> = {}
      for (let i = 0; i < snap.nodes.length; i += w) {
        const t = types[snap.nodes[i + iT]]
        if (t !== 'string') continue
        const sz = snap.nodes[i + iS]
        const k =
          sz > 1e6
            ? '>1MB'
            : sz > 1e5
              ? '100KB-1MB'
              : sz > 1e4
                ? '10-100KB'
                : sz > 1e3
                  ? '1-10KB'
                  : '<1KB'
        const b = (buckets[k] ??= { n: 0, mb: 0 })
        b.n++
        b.mb += sz / 1048576
      }
      result.bigStrings = big.slice(0, 15)
      result.stringBuckets = buckets
      console.log('BIG', JSON.stringify(result.bigStrings), JSON.stringify(buckets))
      result.top = [...by.entries()]
        .sort((a, b) => b[1].bytes - a[1].bytes)
        .slice(0, 25)
        .map(([k, v]) => ({ k, n: v.n, mb: +(v.bytes / 1048576).toFixed(1) }))
      console.log('TOP', JSON.stringify(result.top))
    }
  } finally {
    if (OUT)
      writeFileSync(join(OUT, process.env.RAM_NAME ?? 'ram.json'), JSON.stringify(result, null, 1))
    await app.close()
  }
})
