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
  /** Its server is Next's or Vite's own: only then is a reload socket taken for one. */
  dev?: 'next' | 'vite'
}
/** Programs that serve or build an app and do nothing else by themselves. */
const SERVES =
  /^(next|vite|astro|nuxt|nuxi|remix|react-router|react-scripts|webpack|webpack-dev-server|rspack|rsbuild|ng|vue-cli-service|svelte-kit|parcel|gatsby|eleventy|docusaurus|vitepress|http-server|serve|live-server|browser-sync|nodemon|tsc|tsup|sass|tailwindcss|postcss|esbuild|rollup|storybook|wait-on|sleep|echo|true)$/
const RUNS_FILE = /^(node|tsx|ts-node|bun|deno|python3?|php|ruby|nodemon)$/
/**
 * What may stand between a program and the app's file. A closed list: `--import`, `-r`, `--exec`, `-e` and
 * whatever comes next year run something of their own, so any other one asks.
 */
const PLAIN: Record<string, RegExp> = {
  node: /^--(watch(-path|-preserve-output)?|env-file(-if-exists)?|inspect(-brk|-port|-wait)?|enable-source-maps|no-warnings|no-deprecation|trace-(warnings|deprecation|uncaught)|max-old-space-size|max-http-header-size|experimental-(strip-types|transform-types|vm-modules|sqlite|modules)|openssl-legacy-provider|preserve-symlinks|stack-trace-limit)(=|$)/,
  nodemon: /^(-w|--watch|-e|--ext|-i|--ignore|-q|--quiet|-V|--verbose|-d|--delay|-L|--legacy-watch|-I|--no-stdin|-C|--on-change-only|--signal|--inspect(-brk)?|--no-colors)(=|$)/,
  bun: /^--(hot|watch|bun|smol|no-clear-screen|inspect)(=|$)/,
  deno: /^(-A|--allow-[a-z]+|--watch|--unstable[a-z-]*|--env-file)(=|$)/,
  python: /^(-u|-B|-O|-X)$/,
  php: /^(-S|-t)$/,
  ruby: /^-W\d?$/
}
const CALLS_PLAIN = /^(-s|--silent|--if-present|--loglevel(=.*)?|--color|--no-color|--no-bail|--stream|--parallel=false)$/
/** Words that make any program run or load something more, wherever they stand. */
const MORE = /(^|[\s"'=])(--?(exec|import|require|loader|experimental-loader|on-?success|on-?failure|on-?error|script-shell|node-options|prefix|workspaces?|filter|recursive|cwd|dir|eval|print)(?![\w-])|-r\s)|\b(PATH|BASH_ENV|ENV|SHELL|PYTHONSTARTUP|PYTHONPATH|RUBYOPT|npm_config_\w+|DYLD_\w+|LD_\w+)=/i
/** A place outside the project, or on the web: what stands there is not the app's. This Mac's own addresses are. */
const OUTSIDE = /^(\.\.(\/|$)|\/|~)|^\w+:\/\/[^/]*@|^\w+:\/\/(?!(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(:|\/|$))/i
const outside = (w: string): boolean => [w, ...w.split(/[=,]/)].some((x) => OUTSIDE.test(x.replace(/^["']+/, '')) || /(^|\/)\.\.(\/|$)/.test(x))
/** What nodemon starts: a file that is not JavaScript is a program of its own. */
const oddFile = (rest: string[]): boolean => {
  const f = rest.find((x, i) => !x.startsWith('-') && !/^(-w|--watch|-e|--ext|-i|--ignore|-d|--delay|--signal)$/.test(rest[i - 1] ?? ''))
  return !!f && (/\.\w+$/.test(f) ? !/\.([cm]?[jt]sx?|json)$/.test(f) : f.includes('/'))
}
/** A folder of its own that a script is called in, where it can be read. */
const elsewhere = (words: string[]): string | undefined => {
  const i = words.findIndex((w) => /^(--prefix|-C|--cwd|--dir|-w|--workspace)(=|$)/.test(w))
  return i < 0 ? undefined : (words[i].split('=')[1] ?? words[i + 1])?.replace(/^["']|["']$/g, '')
}

export function startOf(at: string): Start | undefined {
  type Pack = { scripts?: Record<string, unknown>; nodemonConfig?: unknown }
  const pack = (dir: string): Pack => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Pack
  let scripts: Record<string, unknown>
  let watched = existsSync(join(at, 'nodemon.json'))
  try {
    const p = pack(at)
    scripts = p.scripts ?? {}
    watched ||= !!p.nodemonConfig
  } catch {
    return undefined
  }
  const has = (n: string): n is string => typeof scripts[n] === 'string'
  const name = ['dev', 'start', 'serve', 'preview', 'develop'].find(has)
  if (!name) return undefined
  const all: string[] = []
  const seen = new Set<string>()
  let asks = false
  let dev: Start['dev']
  const read = (n: string, main: boolean): void => {
    if (seen.has(n)) return
    seen.add(n)
    if (!has(n)) return void (asks = true)
    // A file that runs beside the app or before it is not the app.
    for (const x of [`pre${n}`, `post${n}`]) if (has(x)) read(x, false)
    const words = String(scripts[n])
    all.push(words)
    // What stands behind a $ is only known when it runs.
    if (/[`<>$]/.test(words) || MORE.test(words)) asks = true
    // Quotes hold commands of their own: concurrently "npm:a" "next dev".
    const parts = words.split(/&&|\|\||[;&|"']/).map((p) => p.trim()).filter(Boolean)
    const files = parts.filter((p) => RUNS_FILE.test(verb(p)[0] ?? ''))
    if (files.length > 1 || (files.length && (!main || files[0] !== parts.at(-1)))) asks = true
    for (const p of parts) {
      if (p.split(/\s+/).some(outside)) asks = true
      const [v = '', ...rest] = verb(p)
      const args = rest.filter((x) => !x.startsWith('-'))
      if (main && (v === 'next' || v === 'vite') && (!args[0] || /^(dev|serve)$/.test(args[0]) || !/^[a-z]+$/.test(args[0]))) dev = v
      // Before its file every word is the program's own; after it they are the app's.
      const file = rest.findIndex((x) => !x.startsWith('-') && /[./]/.test(x))
      const plain = PLAIN[v.replace(/3$/, '')]
      if (plain && (v === 'nodemon' ? rest : rest.slice(0, file < 0 ? undefined : file)).some((x) => x.startsWith('-') && !plain.test(x) && !(v === 'python3' || v === 'python' ? x === '-m' && /^(http\.server|flask|uvicorn|django|streamlit)$/.test(args[0] ?? '') : false))) asks = true
      if (v === 'nodemon' && (watched || oddFile(rest))) asks = true
      // A package from the web, by its name.
      if ((v === 'deno' && (args[0] === 'task' || args.some((x) => /^(npm|jsr|https?):/i.test(x) && !/^https?:\/\/(localhost|127\.0\.0\.1)\b/i.test(x)))) || (v === 'bun' && args[0] === 'x')) asks = true
      const called = /^npm:/.test(v)
        ? [v.slice(4)]
        : /^(npm|pnpm|yarn|bun)$/.test(v) && args[0] === 'run'
          ? [args[1] ?? '']
          : /^(npm|pnpm|yarn)$/.test(v) || (v === 'bun' && has(args[0] ?? ''))
            ? [args[0] ?? '']
            : /^(npm-run-all2?|run-s|run-p)$/.test(v)
              ? args
              : undefined
      if (called && /^(npm|pnpm|yarn|bun)$/.test(v) && rest.some((x) => x.startsWith('-') && !CALLS_PLAIN.test(x))) {
        // In another package, or in all of them: more than this app. What stands there is shown when it can be read.
        asks = true
        const dir = elsewhere(rest)
        const to = dir && join(at, dir)
        const n = args.find((x) => x !== 'run' && x !== dir) ?? ''
        try {
          const there = to ? pack(to).scripts?.[n] : undefined
          if (typeof there === 'string') all.push(`(in ${dir}) ${there}`)
        } catch {
          // Said as it is written, then.
        }
        if (dir || rest.some((x) => /^(-w|-r|--workspaces?|--recursive|--filter|-F)/.test(x))) continue
      }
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
  return { run: `${by} run ${name}`, runs: all.join(' && '), ...(asks ? { asks } : {}), ...(dev ? { dev } : {}) }
}

/** A command without what stands before it: PORT=3000, cross-env, npx. */
function verb(part: string): string[] {
  const w = part.split(/\s+/).filter(Boolean)
  while (w.length && (/^[A-Za-z_]\w*=/.test(w[0]) || /^(cross-env|cross-env-shell|npx|dotenv|env|exec|--)$/.test(w[0]))) w.shift()
  if (w[0]) w[0] = w[0].replace(/^\.?\/?node_modules\/\.bin\//, '')
  return w
}
