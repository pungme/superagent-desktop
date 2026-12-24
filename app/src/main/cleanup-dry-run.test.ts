import { execFileSync } from 'child_process'
import { writeFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { expect, it, vi } from 'vitest'

/**
 * Opt-in, read-only: what the clean-up would clear, keep and show on this Mac, with sizes. Nothing here calls a
 * function that deletes or stops anything, and the store is a clone of a data_copy (its writes stay in memory).
 *   CLEANUP_DRY_RUN=<clone folder> CLEANUP_DRY_OUT=<file.md> npx vitest run src/main/cleanup-dry-run.test.ts
 */
const DATA = process.env.CLEANUP_DRY_RUN
const h = vi.hoisted(() => ({ kv: new Map<string, string>(), db: null as unknown }))
vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '/nowhere' }, ipcMain: { handle: () => undefined }, dialog: {}, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./util', () => ({ broadcastToWindows: () => undefined }))
vi.mock('./health', () => ({ healthLog: () => undefined }))
vi.mock('./conductor-load', () => ({ loadSample: () => ({}) }))
// Who holds a folder comes from the clone's own rows; which chat is mid-turn right now it cannot know (marked below).
vi.mock('./agent', () => ({ listSessions: () => [] }))
vi.mock('./agent-reclaim', () => ({ chatActive: () => false }))
vi.mock('./conductor-cleanup', () => ({ foldersView: () => ({ count: 0, bytes: null }) }))
type Q = { prepare: (s: string) => { get: (...a: unknown[]) => unknown; all: (...a: unknown[]) => unknown[] } }
vi.mock('./store', () => {
  const db = (): Q => h.db as Q
  return {
    getDb: db,
    kvGet: (k: string) => h.kv.get(k) ?? (db().prepare('SELECT value FROM kv WHERE key = ?').get(k) as { value: string } | undefined)?.value ?? null,
    kvSet: (k: string, v: string) => void h.kv.set(k, v),
    getChat: (id: string) => db().prepare('SELECT id FROM chats WHERE id = ?').get(id),
    chatCwd: () => null,
    getFullTree: () => [{ workspaces: db().prepare('SELECT id, name, path FROM workspaces WHERE path IS NOT NULL').all() }]
  }
})
vi.mock('./simulator', async () => {
  const { SimOwners } = await import('./sim-owners')
  const simOwners = new SimOwners()
  return {
    simOwners,
    chatHoldingSimulator: (u: string) => simOwners.ownerOf(u),
    chatsOnSimulator: () => [], openSimulators: () => [], isMirroring: () => false,
    releaseSimulatorHelpers: () => undefined, releaseSimulatorClaims: () => undefined
  }
})

it.skipIf(!DATA)('what would happen on this Mac', { timeout: 600_000 }, async () => {
  const { DatabaseSync } = await import('node:sqlite')
  h.db = new DatabaseSync(join(DATA!, 'cove.db'), { readOnly: true })
  const store = await import('./store')
  const { simOwners } = await import('./simulator')
  simOwners.attach({ load: () => store.kvGet('sim.owners') ?? undefined, save: () => undefined }, (c) => !!store.getChat(c))
  const run = (cmd: string, a: string[]): string => {
    try {
      return execFileSync(cmd, a, { encoding: 'utf8', maxBuffer: 64e6, stdio: ['ignore', 'pipe', 'ignore'] })
    } catch (e) {
      return String((e as { stdout?: string }).stdout ?? '')
    }
  }
  const procs = await import('../shared/agent-processes')
  const ps = (): ReturnType<typeof procs.parseProcRows> =>
    procs.parseProcRows(run('/bin/ps', ['-axo', 'pid=,ppid=,lstart=,pcpu=,rss=,cputime=,etime=,args=']))
  const rows1 = ps() // everything measured below is the sample's waiting time
  const { trimPlan } = await import('./sim-cleanup')
  const { measureBiggest, oldSupport } = await import('./disk-biggest')
  const { provable } = await import('./big-caches')
  const { sizeText } = await import('../shared/big-items')
  const rules = await import('./disk-sweep-rules')
  const leftovers = await import('../shared/agent-leftovers')
  const idle = await import('../shared/idle-sweep')
  const { parseTopMem } = await import('../shared/big-procs')
  const home = homedir()
  const now = Date.now()
  const out: string[] = [`# Clean-up dry run, ${new Date(now).toISOString().slice(0, 16)}Z (read-only)`, '', 'The app itself was not asked, so agents that are mid-turn right now do not count here; in the app they do.', '']

  out.push('## Simulators')
  for (const why of ['auto', 'low-disk'] as const)
    for (const { device, keep } of await trimPlan(why))
      if (device.sizeBytes > 2e9 || !keep)
        out.push(`- ${why === 'auto' ? 'by itself' : 'low disk / Clean now'}: ${device.name} ${sizeText(device.sizeBytes)}: ${keep ? `KEEP (${keep})` : 'CLEAR previews and logs'}`)

  const { simulatorsToAsk } = await import('./sim-cleanup')
  for (const s of await simulatorsToAsk())
    out.push(`- the card would ask: ${s.switchOff ? 'switch off and clear' : 'clear'} ${s.name}, ${sizeText(s.bytes)} of ${sizeText(s.sizeBytes)}`)

  out.push('', '## The fixed rules (build folders, tool caches, test copies)')
  const psText = run('/bin/ps', ['-axo', 'command='])
  const cands = [
    ...rules.derivedDataCandidates(join(home, 'Library/Developer/Xcode/DerivedData')).filter((c) => !rules.ddInUse(c, psText)),
    ...rules.dataCopyCandidates(join(home, 'Library/Caches/SuperAgent/data-copies')),
    ...rules.pkgCacheCandidates(home),
    ...rules.tmpCopyCandidates('/private/tmp', process.getuid!()).filter((c) => !rules.namedByProcess(c.path, psText))
  ]
  for (const [name, mode] of [['daily', { aggressive: false }], ['low disk / Clean now', { aggressive: true }]] as const) {
    const stale = rules.pickStale(cands, mode, now)
    let kb = 0
    for (let i = 0; i < stale.length; i += 50)
      for (const l of run('/usr/bin/du', ['-skx', ...stale.slice(i, i + 50).map((c) => c.path)]).split('\n')) kb += Number(l.split('\t')[0]) || 0
    out.push(`- ${name}: would clear ${stale.length} of ${cands.length} (${[...new Set(stale.map((c) => c.kind))].join(', ') || 'nothing'}), ${sizeText(kb * 1024)}`)
  }

  const big = (await measureBiggest(now))!
  out.push('', '## Clean-up agent')
  for (const c of big.caches)
    out.push(`- ${provable(c, home, now) ? 'may clear by itself' : 'asks the person'}: ${c.title} ${sizeText(c.bytes)}, last changed ${((now - c.touchedAt) / 3_600_000).toFixed(0)} h ago`)
  for (const s of await oldSupport(now)) out.push(`- asks the person: Xcode files for ${s.name} ${sizeText(s.bytes)}`)

  out.push('', '## Biggest things left (what Settings → Advanced shows)')
  for (const i of big.items) out.push(`- ${i.title} ${sizeText(i.bytes)}: ${i.detail}${i.canDelete ? ' [Delete button]' : ''}`)

  out.push('', '## Processes (if they stay as quiet as in a 30 s sample, and no agent in the project folder is mid-turn)')
  const clock = new idle.QuietClock()
  clock.update(rows1, now - 40 * 60_000)
  await new Promise((r) => setTimeout(r, Math.max(0, 30_000 - (Date.now() - now))))
  const rows = ps()
  clock.update(rows, now)
  const app = rows.find((r) => /\/Superagent\.app\/Contents\/MacOS\/[^/]+$/.test(r.args.trim()))
  const ours = new Set<number>(app ? [app.pid, ...leftovers.descendants(rows.map((r) => ({ ...r, pgid: 0 })), app.pid).map((d) => d.pid)] : [])
  const lsof = run('/usr/sbin/lsof', ['-nP', '-u', String(process.getuid!()), '-a', '-d', 'cwd', '-Fpn'])
  const cwd = new Map<number, string>()
  let pid = 0
  for (const l of lsof.split('\n'))
    if (l[0] === 'p') pid = Number(l.slice(1))
    else if (l[0] === 'n') cwd.set(pid, l.slice(1))
  const listeners = procs.parseListeners(run('/usr/sbin/lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpn']))
  const realMb = parseTopMem(run('/usr/bin/top', ['-l', '1', '-stats', 'pid,mem']))
  const busyFolders = rows.filter((r) => /(^|\/)(claude|codex)(\s|$)/.test(r.args)).flatMap((r) => cwd.get(r.pid) ?? [])
  const due = idle.decideIdleStops({
    rows, now, clock, ownerOf: () => null, ours, listeners, cwdOf: (p) => cwd.get(p) ?? null,
    busyFolders, workingFolders: [], pressure: false, selfPid: app?.pid ?? 1, connections: procs.parseConnections(run('/usr/sbin/lsof', ['-nP', '-iTCP', '-sTCP:ESTABLISHED', '-Fpn'])), realMb
  })
  // Whose it is, by its folder: in the app a working or waiting agent keeps it.
  const { heldNow } = await import('./held-folders')
  const { heldBy } = await import('../shared/held-folders')
  const held = heldNow() ?? []
  for (const d of due) if (d.folder && heldBy(d.folder, held)) out.push(`- keep: ${leftovers.processName(d.args)} in ${d.folder} (an agent that is not done has that folder)`)
  for (const d of due.filter((d) => !d.folder || !heldBy(d.folder, held))) out.push(`- STOP: ${leftovers.processName(d.args)} (${d.kind}) ${realMb.get(d.pid) ?? d.memMb} MB, in ${d.folder}`)
  if (!due.length) out.push('- nothing to stop')
  for (const r of rows)
    if (/java|firebase|emulator|qemu/.test(r.args.split(' ').slice(0, 3).join(' ')) && !due.some((d) => d.pid === r.pid) && (realMb.get(r.pid) ?? 0) > 100)
      out.push(`- keep: ${leftovers.processName(r.args)} ${realMb.get(r.pid)} MB${ours.has(r.pid) ? ' (belongs to a running agent)' : ''}`)
  const text = out.join('\n') + '\n'
  console.log(text)
  if (process.env.CLEANUP_DRY_OUT) writeFileSync(process.env.CLEANUP_DRY_OUT, text)
  expect(big.items.length).toBeGreaterThan(0)
})
