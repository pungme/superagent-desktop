/**
 * The command that starts a project's app, from its package.json, and what it really runs: a script may call
 * others, or a file of its own before the app. Each is looked at. What would deploy or delete is not offered
 * at all; what runs more than the app itself is offered, but asks the person first.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { shipShellRefusal } from '../shared/ship-check'

export interface Start {
  run: string
  runs: string
  asks?: boolean
}
/** Programs that serve or build an app and do nothing else by themselves. */
const SERVES =
  /^(next|vite|astro|nuxt|nuxi|remix|react-router|react-scripts|webpack|webpack-dev-server|rspack|rsbuild|ng|vue-cli-service|svelte-kit|parcel|gatsby|eleventy|docusaurus|vitepress|http-server|serve|live-server|browser-sync|nodemon|tsc|tsup|sass|tailwindcss|postcss|esbuild|rollup|storybook|wait-on|sleep|echo|true)$/
const RUNS_FILE = /^(node|tsx|ts-node|bun|deno|python3?|php|ruby|nodemon)$/

export function startOf(at: string): Start | undefined {
  let scripts: Record<string, unknown>
  try {
    scripts = (JSON.parse(readFileSync(join(at, 'package.json'), 'utf8')) as { scripts?: Record<string, unknown> }).scripts ?? {}
  } catch {
    return undefined
  }
  const has = (n: string): n is string => typeof scripts[n] === 'string'
  const name = ['dev', 'start', 'serve', 'preview', 'develop'].find(has)
  if (!name) return undefined
  const all: string[] = []
  const seen = new Set<string>()
  let asks = false
  const read = (n: string, main: boolean): void => {
    if (seen.has(n)) return
    seen.add(n)
    if (!has(n)) return void (asks = true)
    // A file that runs beside the app or before it is not the app.
    for (const x of [`pre${n}`, `post${n}`]) if (has(x)) read(x, false)
    const words = String(scripts[n])
    all.push(words)
    if (/[`<>]|\$\(/.test(words)) asks = true
    // Quotes hold commands of their own: concurrently "npm:a" "next dev".
    const parts = words.split(/&&|\|\||[;&|"']/).map((p) => p.trim()).filter(Boolean)
    const files = parts.filter((p) => RUNS_FILE.test(verb(p)[0] ?? ''))
    if (files.length > 1 || (files.length && (!main || files[0] !== parts.at(-1)))) asks = true
    for (const p of parts) {
      const [v = '', ...rest] = verb(p)
      const args = rest.filter((x) => !x.startsWith('-'))
      const called = /^npm:/.test(v)
        ? [v.slice(4)]
        : /^(npm|pnpm|yarn|bun)$/.test(v) && args[0] === 'run'
          ? [args[1] ?? '']
          : /^(npm|pnpm|yarn)$/.test(v) || (v === 'bun' && has(args[0] ?? ''))
            ? [args[0] ?? '']
            : /^(npm-run-all2?|run-s|run-p)$/.test(v)
              ? args
              : undefined
      if (called)
        for (const c of called) {
          const like = new RegExp(`^${c.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`)
          const found = c.includes('*') ? Object.keys(scripts).filter((k) => like.test(k)) : [c]
          if (!found.length) asks = true
          for (const f of found) read(f, main && called.length === 1 && parts.length === 1)
        }
      else if (v && v !== 'concurrently' && !SERVES.test(v) && !RUNS_FILE.test(v)) asks = true
    }
  }
  read(name, true)
  if (all.some((x) => shipShellRefusal(x)) || [...seen].some((n) => shipShellRefusal(`npm run ${n}`))) return undefined
  const by = ([['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lock', 'bun'], ['bun.lockb', 'bun']] as const).find(([f]) => existsSync(join(at, f)))?.[1] ?? 'npm'
  return { run: `${by} run ${name}`, runs: all.join(' && '), ...(asks ? { asks } : {}) }
}

/** A command without what stands before it: PORT=3000, cross-env, npx. */
function verb(part: string): string[] {
  const w = part.split(/\s+/).filter(Boolean)
  while (w.length && (/^[A-Za-z_]\w*=/.test(w[0]) || /^(cross-env|cross-env-shell|npx|dotenv|env|exec|--)$/.test(w[0]))) w.shift()
  if (w[0]) w[0] = w[0].replace(/^\.?\/?node_modules\/\.bin\//, '')
  return w
}
