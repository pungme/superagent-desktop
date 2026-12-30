import { visible } from './keys'

/**
 * What a program that gets a key may be told (run_with_key). The person decides from the card, so
 * everything that matters has to stand on it: no settings file, no output file, no other address.
 *
 * These are lists of what is ALLOWED, written down switch by switch; all the rest is refused. A list of
 * bad switches was tried first and curl's --expand-config walked past it (security re-review, 2026-12-22):
 * curl alone has some 260 switches, takes shortened names, and gets new ones with each version.
 */

export type Guarded = { argv: string[] } | { no: string }

interface Switches {
  /** Take nothing. Short ones may stand together (-sS). */
  flags: Set<string>
  /** Take the next word, or for a short one the rest of its own. The check says what is wrong with it. */
  values: Map<string, (v: string) => string | null>
}

const words = (s: string): string[] => s.split(' ')
const fine = (): null => null
const taking = (
  ...groups: [names: string, check: (v: string) => string | null][]
): Switches['values'] => new Map(groups.flatMap(([n, c]) => words(n).map((x) => [x, c] as const)))

/**
 * Walks the switches. Words that are none go to `plain`, which may end the walk (ssh: all that follows
 * the address and its switches is the far command). A value never starts with "-": were this list ever
 * wrong about which switch takes one, the program would read a switch where a value was checked.
 */
function walk(
  args: string[],
  s: Switches,
  plain: (word: string) => string | null | 'stop'
): string | null {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (!a.startsWith('-')) {
      const p = plain(a)
      if (p === 'stop') return null
      if (p) return p
      continue
    }
    const long = a.startsWith('--')
    for (let at = 1; at < a.length; at++) {
      const sw = long ? a : `-${a[at]}`
      if (s.flags.has(sw)) {
        if (long) break
        continue
      }
      const check = s.values.get(sw)
      if (!check) return `${visible(sw.slice(0, 60))} is not a switch that may be used with a key`
      const joined = long ? '' : a.slice(at + 1)
      const v = joined || args[++i]
      if (v === undefined) return `${sw} has nothing after it`
      if (v.startsWith('-')) return `what follows ${sw} starts with "-"`
      const no = check(v)
      if (no) return `${sw}: ${no}`
      break
    }
    if (a === '-' || a === '--') return `"${a}" may not be used with a key`
  }
  return null
}

// --- curl -----------------------------------------------------------------------------------------

/** The address a person reads on the card is the address it goes to: spelled out, and nothing before an @. */
function address(v: string): string | null {
  const m = /^https?:\/\/([^/?#]*)/i.exec(v)
  if (!m) return 'write the whole address, starting with https://'
  return /^([A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(:\d+)?$/.test(m[1])
    ? null
    : 'the name of the server has to be spelled out, without a variable, a list or a sign-in in it'
}
const KEY_PATH = /^\{key\d?\}$/
const keyFile = (v: string): string | null =>
  KEY_PATH.test(v) || /^\/[^:]*$/.test(v) ? null : 'only {key} or a full path'
const header = (v: string): string | null =>
  v.startsWith('@')
    ? 'headers from a file are not on the card'
    : /[\r\n]/.test(v)
      ? 'one header, on one line'
      : null
const DATA =
  '-d --data --data-ascii --data-binary --data-raw --data-urlencode --json -F --form --form-string'

const CURL: Switches = {
  flags: new Set(
    words(
      '-s --silent -S --show-error -f --fail --fail-with-body -k --insecure -i --include -I --head -G --get -g --globoff ' +
        '-N --no-buffer -v --verbose --no-progress-meter --compressed --path-as-is --basic --digest -4 --ipv4 -6 --ipv6 ' +
        '-0 --http1.0 --http1.1 --http2 --tlsv1.2 --tlsv1.3 --retry-all-errors --retry-connrefused'
    )
  ),
  values: taking(
    ['-H --header --expand-header', header],
    [DATA, fine],
    [
      '--expand-data --expand-data-raw --expand-data-binary --expand-json --expand-form-string',
      fine
    ],
    ['-u --user --expand-user --oauth2-bearer --expand-oauth2-bearer -A --user-agent', fine],
    ['-e --referer --cert-type --key-type', fine],
    ['-X --request', (v) => (/^[A-Za-z]+$/.test(v) ? null : 'a method is letters only')],
    ['--url --expand-url', address],
    [
      '-m --max-time --connect-timeout --retry --retry-delay --retry-max-time',
      (v) => (/^[\d.]+$/.test(v) ? null : 'a number')
    ],
    ['--cert --key --cacert', keyFile],
    [
      '-b --cookie',
      (v) => (v.includes('=') && !v.startsWith('@') ? null : 'name=value, not a file')
    ],
    // The answer can repeat the key (an echo service), and a file is not cleaned.
    [
      '-o --output',
      (v) =>
        v === '/dev/null' ? null : 'the answer comes back to you, it is not written to a file'
    ],
    [
      '-w --write-out',
      (v) => (v.startsWith('@') || /%output/i.test(v) ? 'no files in the format' : null)
    ],
    [
      '--variable',
      (v) =>
        /^%?[A-Za-z0-9_]+(=|$)/.test(v) || /^[A-Za-z0-9_]+@\{key\d?\}$/.test(v)
          ? null
          : '%NAME, NAME=text or NAME@{key} only: the text of another file is not on the card'
    ]
  )
}

export interface CurlPart {
  sw: string
  value: string
}

/** A curl command that passed `guardArgs`, taken apart: each switch with its value, and the plain words. Null when it is not one. */
export function curlParts(args: string[]): { switches: CurlPart[]; words: string[] } | null {
  const switches: CurlPart[] = []
  const plain: string[] = []
  const values: Switches['values'] = new Map(
    [...CURL.values.keys()].map((sw) => [
      sw,
      (value: string) => (switches.push({ sw, value }), null)
    ])
  )
  const no = walk(args, { flags: CURL.flags, values }, (w) => (plain.push(w), null))
  return no ? null : { switches, words: plain }
}

// --- ssh and scp ----------------------------------------------------------------------------------

/** ssh's own settings that neither start a program nor change where it goes. */
const SSH_OPTION =
  /^\s*(batchmode|connecttimeout|connectionattempts|stricthostkeychecking|identitiesonly|serveraliveinterval|serveralivecountmax|port|user|loglevel|passwordauthentication|pubkeyauthentication|preferredauthentications|hostkeyalgorithms|pubkeyacceptedalgorithms|kexalgorithms|ciphers|macs|requesttty|compression)\s*[=\s]\s*[^\r\n]+$/i
const sshOption = (v: string): string | null =>
  SSH_OPTION.test(v) ? null : 'that setting may not be used with a key'
const SSH: Switches = {
  flags: new Set(words('-4 -6 -a -C -n -q -T -t -v -x')),
  values: taking(['-i', keyFile], ['-l -p -c -m', fine], ['-o', sshOption])
}
const SCP: Switches = {
  flags: new Set(words('-3 -4 -6 -B -C -O -p -q -r -s -T -v')),
  values: taking(['-i', keyFile], ['-l -P -c', fine], ['-o', sshOption])
}

// --- psql -----------------------------------------------------------------------------------------

/** A database's address: `service` would take the server from a file. */
function database(v: string): string | null {
  let t = v
  try {
    t = decodeURIComponent(v)
  } catch {
    // as it is
  }
  return /(service|servicefile|passfile|sslkeylogfile)\s*=/i.test(t)
    ? 'the server has to stand in the command'
    : null
}
// A backslash starts psql's own commands: \! runs a program, \o and \copy write files.
const sql = (v: string): string | null =>
  v.includes('\\') ? 'only SQL, no backslash commands' : null
const PSQL_LONG = 'host port username dbname command'
const PSQL: Switches = {
  flags: new Set(
    words(
      '-A --no-align -t --tuples-only -q --quiet -w --no-password -x --expanded -1 --single-transaction -l --list ' +
        '-X --no-psqlrc -E --echo-hidden -e --echo-queries --csv'
    )
  ),
  values: taking(
    ['-h --host -p --port -U --username', fine],
    ['-d --dbname', database],
    ['-c --command', sql],
    ['-F --field-separator -R --record-separator', fine]
  )
}

/** psql takes --name=value too: as two words it is the same, and on the card it reads the same. */
const psqlWords = (args: string[]): string[] =>
  args.flatMap((a) => {
    const m = /^--([a-z]+)=([\s\S]*)$/.exec(a)
    return m && words(PSQL_LONG).includes(m[1]) ? [`--${m[1]}`, m[2]] : [a]
  })

/**
 * The command as it may run, or why not. `base` is the program's real name, links followed. curl, ssh
 * and psql find the person's real home without HOME, so the switch that turns their settings files off
 * goes first, on the card too.
 */
export function guardArgs(argv: string[], base: string): Guarded {
  const [name, ...rest] = argv
  const done = (no: string | null, first: string[], args = rest): Guarded =>
    no
      ? {
          no: `${no}. A key goes only with plain switches, so the person sees on the card all that happens with it`
        }
      : { argv: [name, ...first, ...args] }
  // curl, and curl under a version's name.
  if (/^curl[-.\d]*$/.test(base)) return done(walk(rest, CURL, address), ['-q'])
  if (base === 'wget' || base === 'wget2' || base === 'sftp' || base === 'mosh')
    return {
      no: `${base} never gets a key. Use ${base.startsWith('wget') ? 'curl' : 'ssh or scp'}`
    }
  if (base === 'ssh') {
    let host = false
    // ssh reads switches after the address as well; the far command starts at the next plain word.
    const no = walk(rest, SSH, () => (host ? 'stop' : ((host = true), null)))
    return done(no, ['-F', '/dev/null'])
  }
  if (base === 'scp')
    return done(
      walk(rest, SCP, (w) => (/\{key\d?\}/.test(w) ? 'the key itself is not copied' : null)),
      ['-F', '/dev/null']
    )
  if (base === 'psql') {
    const args = psqlWords(rest)
    return done(walk(args, PSQL, database), ['-X'], args)
  }
  if (base === 'kubectl' && rest.some((a) => /^--kuberc/.test(a)))
    return done('--kuberc names a settings file', [])
  return { argv }
}
