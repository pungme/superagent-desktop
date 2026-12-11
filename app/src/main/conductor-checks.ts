/**
 * Small checks the Conductor does itself instead of asking an agent or the person (2026-12-11, "more
 * tools, more smart"): is a commit or branch on origin/main, what is the latest release / tag, does a
 * live URL answer and say what it should. No Electron; `conductor_check` in conductor-tools.ts calls it.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

const PATH = ['/opt/homebrew/bin', '/usr/local/bin', process.env.PATH ?? ''].filter(Boolean).join(':')

async function sh(cmd: string, args: string[], cwd: string, timeout = 20_000): Promise<{ ok: boolean; out: string }> {
  try {
    const r = await run(cmd, args, { cwd, timeout, env: { ...process.env, PATH, GIT_TERMINAL_PROMPT: '0' }, maxBuffer: 1_000_000 })
    return { ok: true, out: r.stdout.trim() }
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; message?: string }
    return { ok: false, out: (err.stderr || err.stdout || err.message || '').toString().trim().slice(0, 400) }
  }
}

/** The branch the remote calls main: origin/HEAD, else origin/main, else origin/master. */
async function mainRef(cwd: string): Promise<string | null> {
  const h = await sh('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], cwd)
  if (h.ok && h.out) return h.out
  for (const r of ['origin/main', 'origin/master']) if ((await sh('git', ['rev-parse', '--verify', r], cwd)).ok) return r
  return null
}

/** Is `ref` (a sha, branch or tag) contained in the up-to-date main of the repo at `cwd`? */
export async function onMain(cwd: string, ref: string): Promise<string> {
  if (!/^[\w./@^~-]{1,120}$/.test(ref)) return `Not a usable ref: ${ref.slice(0, 40)}`
  const fetched = await sh('git', ['fetch', '--quiet', 'origin'], cwd, 40_000)
  const main = await mainRef(cwd)
  if (!main) return 'Could not find origin/main in that repository.'
  const sha = await sh('git', ['rev-parse', '--verify', `${ref}^{commit}`], cwd)
  const sha2 = sha.ok ? sha : await sh('git', ['rev-parse', '--verify', `origin/${ref}^{commit}`], cwd)
  if (!sha2.ok) return `${ref} is not a commit or branch in that repository.`
  const anc = await sh('git', ['merge-base', '--is-ancestor', sha2.out, main], cwd)
  const stale = fetched.ok ? '' : ' (the fetch failed, so main may be out of date)'
  if (anc.ok) return `${ref} (${sha2.out.slice(0, 8)}) IS on ${main}${stale}.`
  const ahead = await sh('git', ['rev-list', '--count', `${main}..${sha2.out}`], cwd)
  return `${ref} (${sha2.out.slice(0, 8)}) is NOT on ${main}${ahead.ok ? `: ${ahead.out} commit(s) not in main` : ''}${stale}.`
}

/** The latest releases and tags: `gh release list` when gh works, else the newest tags from git. */
export async function releaseState(cwd: string): Promise<string> {
  const gh = await sh('gh', ['release', 'list', '--limit', '4'], cwd)
  const tags = await sh('git', ['tag', '--sort=-creatordate'], cwd)
  const t = tags.ok ? tags.out.split('\n').slice(0, 4).join(', ') : 'no tags readable'
  if (gh.ok && gh.out) return `Latest releases (gh):\n${gh.out}\nNewest tags: ${t}`
  return `gh did not answer (${gh.out || 'no output'}); newest tags: ${t}`
}

/** Does a live URL answer? Status, final address and the start of the body (http / https only). */
export async function urlState(url: string, expect?: string): Promise<string> {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return `Not a URL: ${url.slice(0, 80)}`
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return 'Only http and https addresses can be checked.'
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), 12_000)
  try {
    const r = await fetch(u, { redirect: 'follow', signal: ctl.signal, headers: { 'user-agent': 'superagent-check' } })
    const body = (await r.text()).slice(0, 200_000)
    const text = body.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
    const found = expect ? (body.includes(expect) ? `contains "${expect}": YES` : `contains "${expect}": NO`) : ''
    return `${r.status} ${r.statusText} at ${r.url}${found ? `; ${found}` : ''}\nStart of the page: ${text.slice(0, 300)}`
  } catch (e) {
    return `Did not answer: ${(e as Error).name === 'AbortError' ? 'timed out after 12 s' : (e as Error).message}`
  } finally {
    clearTimeout(timer)
  }
}
