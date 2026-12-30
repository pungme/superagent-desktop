import { closeSync, existsSync, openSync, readSync, realpathSync, statSync } from 'fs'
import { loadAll } from 'js-yaml'
import { basename, dirname, join } from 'path'
import { namedPaths } from './asked-files'
import { curlParts } from '../shared/key-guard'
import { ALWAYS_FOR_PROGRAMS, kubeconfigProblem, type KeyUse } from '../shared/keys'

/**
 * The programs "Always allow" can be offered for (key-always.ts), and the forms of their commands that
 * keep to their own words. Four reviews each found one more program that starts another (arch, lockf,
 * sqlite3's .shell), so nothing is offered for a program that is not written down here.
 *
 * Before adding one: look up in its documentation every way it starts a program, or takes settings from
 * a file or the environment, and refuse those forms. Cannot be said simply: leave it out. psql is out
 * for that (\!, \copy … program, backquotes, .psqlrc, service files).
 */

/** Every document of a YAML or JSON text; throws when it is neither. */
export function readYaml(t: string): unknown[] {
  const docs: unknown[] = []
  loadAll(t, (d) => docs.push(d))
  return docs
}

/** What a standing yes would be for: a command's keys with their values. */
export type Given = { use: KeyUse; value: string }[]

// --- Which program a file is ----------------------------------------------------------------------

/**
 * Text only the real one holds, for files the person owns (nvm's node, a downloaded kubectl). A copy of
 * another program, or a link to one, under a listed name is not that program. Not proof against a program
 * built to deceive; what is in the file still counts then (`commandHash`).
 */
const HOLDS: Record<string, string[]> = {
  python: ['Py_BytesMain', 'Python.app/Contents/MacOS/Python'],
  node: ['Usage: node [options]', '_ZN4node5StartEiPPc'],
  ruby: ['ruby_run_node'],
  perl: ['perl_parse'],
  kubectl: ['path\tk8s.io/kubernetes/cmd/kubectl\n'],
  aws: ['awscli'],
  // Homebrew's reads an openssl.cnf that is not checked: only the system's.
  curl: []
}

const looked = new Map<string, boolean>()

/**
 * The real file at `program` is `kind`: the system's own (root's, in a folder of root's), or it holds that text. Never a script.
 * The system's own is any program of the system's, so the caller checks the name; `byText`: only the text counts.
 */
export function isReally(kind: string, program: string, byText = false): boolean {
  const st = statSync(program)
  const key = JSON.stringify([kind, byText, program, st.ino, st.dev, st.size, st.ctimeMs])
  const known = looked.get(key)
  if (known !== undefined) return known
  const marks = (HOLDS[kind] ?? []).map((m) => Buffer.from(m, 'latin1'))
  const roots =
    !byText && process.platform !== 'win32' && st.uid === 0 && statSync(dirname(program)).uid === 0
  const fd = openSync(program, 'r')
  let is = false
  try {
    const part = Buffer.alloc(4 * 1024 * 1024)
    const over = 64 // longer than any mark: one that lies across two parts is found
    for (let at = 0; !is; at += part.length - over) {
      const text = part.subarray(0, readSync(fd, part, 0, part.length, at))
      if (at === 0 && text.subarray(0, 2).toString('latin1') === '#!') break
      is = roots || marks.some((m) => text.includes(m))
      if (text.length < part.length) break
    }
  } finally {
    closeSync(fd)
  }
  if (looked.size > 200) looked.clear()
  looked.set(key, is)
  return is
}

// --- The commands -----------------------------------------------------------------------------------

interface Listed {
  /**
   * This command starts nothing, takes no settings from a file, and every file it reads is one that
   * `namedPaths` finds in its words, so that a change to it asks again (review 5). 'writes': it changes such a
   * file itself, so a yes would not last (review 8). `args` without the program.
   */
  plain: (args: string[], given: Given) => boolean | 'writes'
  /** A folder that is part of the program: all of it counts. Null: it is not laid out as known. */
  folder?: (program: string) => string | null
}

// --- The words ------------------------------------------------------------------------------------
//
// One check for all of them (review 6): a word is known to be good, or there is no Always. Known are a
// plain full path to a file that is watched, the key alone in its place, and text the program opens
// nothing for. Never add a bad spelling to look for; three reviews in a row found the next one.

/** The key's mark becomes a path (/dev/fd/3): alone, or right behind `name=`, `@` or `file://`. Inside a longer path another file is opened than the one watched. */
const KEY_WORD = /^(fileb?:\/\/|([\w.[\]-]+=)*([\w.[\]-]*@|<)?)\{key\d?\}$/
export const keyStandsAlone = (word: string): boolean =>
  !/\{key\d?\}/.test(word) || KEY_WORD.test(word)
const isKey = (v: string): boolean => /^\{key\d?\}$/.test(v)
const hasKey = (v: string): boolean => /\{key\d?\}/.test(v)

/** Letters, digits and . _ + @ - in every part, blanks only between them, no part that is . or .. */
const PLAIN_PATH = /^(\/(?!\.{1,2}(\/|$))[\p{L}\p{N}_.+@-]+( +[\p{L}\p{N}_.+@-]+)*)+$/u
const DEVICE = /^\/(dev|proc)(\/|$)/i

/** `path`, where it stands in `word`, is one file whose content is watched (asked-files.ts), or none yet: once there, it asks. */
function isWatched(path: string, word: string): boolean {
  if (path === '/dev/null') return true
  if (!PLAIN_PATH.test(path) || DEVICE.test(path)) return false
  if (!namedPaths(['', word], null).includes(path)) return false
  // A folder is not looked through (node_modules, links), a pipe or a terminal cannot be.
  return !existsSync(path) || (statSync(path).isFile() && !DEVICE.test(realpathSync(path)))
}
const file = (v: string, word: string): boolean => isKey(v) || isWatched(v, word)

// --- The switches of kubectl and aws ----------------------------------------------------------------
//
// Written down command by command (review 7): one that is not here, or not for this command, gets no
// Always. What stands behind the name says what it takes: nothing is one text, `!` nothing (a yes or no),
// `?` a text only when joined with `=`, `*` several words, `@` a file, `=` a file with NAME= in front,
// `%` a way to print, `^` the key and nothing else.

type Kind = 'text' | '!' | '?' | '*' | '@' | '=' | '%' | '^'
type Switches = Map<string, Kind>
const switches = (...lists: string[]): Switches =>
  new Map(
    lists
      .join(' ')
      .split(' ')
      .filter(Boolean)
      .map((s) => {
        const [, name, kind] = /^(-[\w-]+)(\W?)$/.exec(s)!
        return [name, (kind || 'text') as Kind]
      })
  )
/** The short switches whose value may be joined on (-nshop, -f/path). */
const JOINED = new Set(['-n', '-l', '-o', '-f', '-c'])

/**
 * Reads the words as the program does. `value` and `word` say whether what they get is known to be good;
 * `word` may also end the reading. Where it ended, or -1: something is not known.
 */
function read(
  args: string[],
  known: Switches,
  value: (kind: Kind, v: string, inWord: string) => boolean,
  word: (w: string, i: number) => boolean | 'stop'
): number {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (!a.startsWith('-') || a === '-' || a === '--') {
      const w = word(a, i)
      if (w === 'stop') return i
      if (!w) return -1
      continue
    }
    let name = a
    let joined: string | null = null
    const eq = a.indexOf('=')
    if (a.startsWith('--')) {
      if (eq > 0) [name, joined] = [a.slice(0, eq), a.slice(eq + 1)]
    } else if (a.length > 2) {
      if (JOINED.has(a.slice(0, 2)) && known.get(a.slice(0, 2)) !== '!')
        [name, joined] = [a.slice(0, 2), a.slice(2).replace(/^=/, '')]
      else {
        // Together (-it, -Rf): all but the last take nothing.
        if (![...a.slice(1, -1)].every((x) => known.get(`-${x}`) === '!')) return -1
        name = `-${a.at(-1)}`
      }
    }
    const kind = known.get(name)
    if (!kind) return -1
    if (kind === '!' || kind === '?') {
      const ok =
        joined === null || (kind === '!' ? /^(true|false)$/.test(joined) : value('text', joined, a))
      if (!ok) return -1
    } else if (joined !== null) {
      if (!value(kind, joined, a)) return -1
    } else {
      do {
        const v = args[++i]
        if (v === undefined || !value(kind, v, v)) return -1
      } while (kind === '*' && args[i + 1] !== undefined && !args[i + 1].startsWith('-'))
    }
  }
  return args.length
}

// --- kubectl ----------------------------------------------------------------------------------------

const KUBE_ALL =
  '--kubeconfig^ --context --cluster --user -n --namespace -s --server --request-timeout --as --as-group'
const PRINT = '-o% --output% --show-managed-fields! --allow-missing-template-keys!'
const FILES = '-f@ --filename@ -R! --recursive!'
const PICK = '-l --selector'
const CHANGE = '--dry-run? --field-manager'
const FROM = '--from-file= --from-env-file= --from-literal --append-hash!'
const ALL_NS = '-A! --all-namespaces!'
const FORCE = '--force! --grace-period --timeout --wait! --cascade?'

/** Its plain words: none, names and the like, files and pods (cp), or names and behind `--` what runs in the cluster. */
type KubeWords = 'none' | 'text' | 'cp' | 'cluster'
/** Not here on purpose: edit, diff, debug, kustomize, proxy, plugins and `apply edit-last-applied`; -k, --edit, --template, --kuberc. */
const KUBE: Record<string, [KubeWords, string]> = {
  get: [
    'text',
    `${ALL_NS} ${PRINT} ${FILES} ${PICK} --chunk-size --field-selector --ignore-not-found! -L --label-columns --no-headers! --output-watch-events! --raw --show-kind! --show-labels! --sort-by --subresource -w! --watch! --watch-only!`
  ],
  describe: ['text', `${ALL_NS} ${FILES} ${PICK} --chunk-size --show-events!`],
  logs: [
    'text',
    `${PICK} --all-containers! --all-pods! -c --container -f! --follow! --ignore-errors! --limit-bytes --max-log-requests --pod-running-timeout --prefix! -p! --previous! --since --since-time --tail --timestamps!`
  ],
  events: ['text', `${ALL_NS} ${PRINT} --for --no-headers! --types -w! --watch!`],
  explain: ['text', '--api-version --max-depth -o% --output% -R! --recursive!'],
  version: ['none', '--client! -o% --output%'],
  'cluster-info': ['none', ''],
  'api-versions': ['none', ''],
  'api-resources': [
    'none',
    '--api-group --namespaced! --no-headers! -o% --output% --sort-by --verbs'
  ],
  'top pod': [
    'text',
    `${ALL_NS} ${PICK} --containers! --field-selector --no-headers! --sort-by --sum!`
  ],
  'top node': ['text', `${PICK} --no-headers! --show-capacity! --sort-by`],
  'auth can-i': ['text', `${ALL_NS} --list! --no-headers! -q! --quiet! --subresource`],
  'auth whoami': ['none', PRINT],
  'config view': ['none', `${PRINT} --flatten! --minify! --raw!`],
  'config get-contexts': ['text', '--no-headers! -o% --output%'],
  'config get-users': ['none', ''],
  'config get-clusters': ['none', ''],
  'config current-context': ['none', ''],
  apply: [
    'none',
    `${FILES} ${PRINT} ${PICK} ${CHANGE} ${FORCE} --all! --force-conflicts! --overwrite! --prune! --prune-allowlist --server-side! --validate?`
  ],
  replace: ['none', `${FILES} ${PRINT} ${CHANGE} ${FORCE} --save-config! --validate?`],
  delete: [
    'text',
    `${ALL_NS} ${FILES} ${PICK} ${FORCE} --all! --dry-run? --field-selector --ignore-not-found! --now! -o% --output%`
  ],
  // `kubectl create foo` may start the plugin kubectl-create-foo: only files, or the commands below.
  create: ['none', `${FILES} ${PRINT} ${CHANGE} --save-config! --validate?`],
  'create namespace': ['text', `${PRINT} ${CHANGE}`],
  'create configmap': ['text', `${PRINT} ${CHANGE} ${FROM}`],
  'create secret generic': ['text', `${PRINT} ${CHANGE} ${FROM} --type`],
  'create secret tls': ['text', `${PRINT} ${CHANGE} --cert@ --key@ --append-hash!`],
  'create secret docker-registry': [
    'text',
    `${PRINT} ${CHANGE} --from-file= --docker-server --docker-username --docker-email`
  ],
  'create deployment': ['cluster', `${PRINT} ${CHANGE} --image --port --replicas`],
  'create job': ['cluster', `${PRINT} ${CHANGE} --image --from`],
  'create token': ['text', `${PRINT} --audience --duration`],
  scale: [
    'text',
    `${FILES} ${PRINT} ${PICK} --all! --current-replicas --dry-run? --replicas --resource-version --timeout`
  ],
  autoscale: ['text', `${FILES} ${PRINT} ${CHANGE} --cpu --memory --max --min --name`],
  'rollout restart': ['text', `${FILES} ${PRINT} ${PICK} --field-manager`],
  'rollout status': ['text', `${FILES} ${PICK} --revision --timeout -w! --watch!`],
  'rollout undo': ['text', `${FILES} ${PRINT} ${PICK} --dry-run? --to-revision`],
  'rollout history': ['text', `${FILES} ${PRINT} ${PICK} --revision`],
  'rollout pause': ['text', `${FILES} ${PRINT} ${PICK} --field-manager`],
  'rollout resume': ['text', `${FILES} ${PRINT} ${PICK} --field-manager`],
  'set image': ['text', `${FILES} ${PRINT} ${PICK} ${CHANGE} --all! --local!`],
  'set env': [
    'text',
    `${FILES} ${PRINT} ${PICK} ${CHANGE} --all! --local! -c --containers -e --env --from --keys --list! --overwrite! --prefix`
  ],
  'set resources': [
    'text',
    `${FILES} ${PRINT} ${PICK} ${CHANGE} --all! --local! -c --containers --limits --requests`
  ],
  label: [
    'text',
    `${ALL_NS} ${FILES} ${PRINT} ${PICK} ${CHANGE} --all! --field-selector --list! --local! --overwrite! --resource-version`
  ],
  annotate: [
    'text',
    `${ALL_NS} ${FILES} ${PRINT} ${PICK} ${CHANGE} --all! --field-selector --list! --local! --overwrite! --resource-version`
  ],
  patch: [
    'text',
    `${FILES} ${PRINT} ${CHANGE} --local! -p --patch --patch-file@ --subresource --type`
  ],
  expose: [
    'text',
    `${FILES} ${PRINT} ${CHANGE} --cluster-ip --external-ip -l --labels --name --port --protocol --selector --session-affinity --target-port --type`
  ],
  run: [
    'cluster',
    `${PRINT} ${CHANGE} ${FORCE} --annotations --attach! --command! --env --expose! --image --image-pull-policy -i! --stdin! -l --labels --overrides --override-type --pod-running-timeout --port --privileged! -q! --quiet! --restart --rm! -t! --tty!`
  ],
  exec: [
    'cluster',
    '-c --container -f@ --filename@ --pod-running-timeout -q! --quiet! -i! --stdin! -t! --tty!'
  ],
  cp: ['cp', '-c --container --no-preserve! --retries'],
  'port-forward': ['text', '--address --pod-running-timeout'],
  wait: ['text', `${ALL_NS} ${FILES} ${PRINT} ${PICK} --all! --field-selector --for --timeout`],
  cordon: ['text', `${PICK} --dry-run?`],
  uncordon: ['text', `${PICK} --dry-run?`],
  drain: [
    'text',
    `${PICK} --chunk-size --delete-emptydir-data! --disable-eviction! --dry-run? --force! --grace-period --ignore-daemonsets! --pod-selector --timeout`
  ],
  taint: ['text', `${PICK} ${CHANGE} --all! -o% --output% --overwrite!`]
}
/** kubectl's own short names for the second word of a command. */
const KUBE_SHORT = new Map([
  ['cm', 'configmap'],
  ['ns', 'namespace'],
  ['deploy', 'deployment'],
  ['po', 'pod'],
  ['pods', 'pod'],
  ['no', 'node'],
  ['nodes', 'node']
])
/** Ways to print that name no file (go-template-file=…). */
const KUBE_PRINTS =
  /^(json|yaml|kyaml|wide|name|plaintext|plaintext-openapiv2|(jsonpath|jsonpath-as-json|custom-columns|go-template)=[^]*)$/

/** pod:/path or namespace/pod:/path, as cp has it. */
const IN_POD = /^[\w.-]+(\/[\w.-]+)?:[^*?[\\]*$/

function kubeValue(kind: Kind, v: string, inWord: string): boolean {
  if (kind === '^') return isKey(v)
  if (kind === '@') return v === '-' || file(v, inWord)
  if (kind === '=') return file(v.replace(/^[\w.-]+=/, ''), inWord)
  return !hasKey(v) && (kind !== '%' || KUBE_PRINTS.test(v))
}

/** Which command it is and where its own words begin, or null. `value`: whether a switch may have what it has. */
function kubeCommand(
  args: string[],
  value: typeof kubeValue
): { command: string; from: number } | null {
  const at = read(args, switches(KUBE_ALL), value, () => 'stop')
  if (at < 0) return null
  // The longest that is written down: `create secret generic` before `create`.
  const command = [3, 2, 1]
    .map((n) =>
      args
        .slice(at, at + n)
        .map((w, i) => (i === 1 && KUBE_SHORT.get(w)) || w)
        .join(' ')
    )
    .find((c) => Object.hasOwn(KUBE, c))
  return command ? { command, from: at + command.split(' ').length } : null
}

/**
 * The words that can name a file on this Mac: behind the `--` of kubectl exec and run they are paths in the
 * cluster (review 8: `exec web -- ls /` read this Mac's whole disk). All of them when anything before it is
 * not known, or when it is not the real kubectl: the name it is called by, its path and its file all say so,
 * and so does the text in it. Belonging to the system is not enough (review 9: `/usr/bin/python3 run x -- FILE`).
 */
export function wordsHere(argv: string[], path: string): string[] {
  const args = argv.slice(1)
  if (!args.includes('--')) return argv
  try {
    const real = realpathSync(path)
    if ([argv[0], path, real].some((n) => basename(n).toLowerCase() !== 'kubectl')) return argv
    if (!isReally('kubectl', real, true)) return argv
  } catch {
    return argv
  }
  const c = kubeCommand(args, () => true)
  if (!c || (c.command !== 'exec' && c.command !== 'run')) return argv
  const rest = args.slice(c.from)
  const end = read(
    rest,
    switches(KUBE_ALL, KUBE[c.command][1]),
    () => true,
    (w) => (w === '--' ? 'stop' : true)
  )
  return end < 0 ? argv : argv.slice(0, 1 + c.from + end)
}

function kubectl(args: string[], given: Given): boolean | 'writes' {
  const c = kubeCommand(args, kubeValue)
  if (!c) return false
  const [words, own] = KUBE[c.command]
  const rest = args.slice(c.from)
  let last = ''
  const end = read(rest, switches(KUBE_ALL, own), kubeValue, (w) => {
    if (w === '--') return words === 'cluster' && 'stop'
    if (words === 'none' || w === '-' || hasKey(w)) return false
    last = w
    return words !== 'cp' || IN_POD.test(w) || file(w, w)
  })
  if (end < 0) return false
  // The last word of cp is where it goes.
  const writes = words === 'cp' && !IN_POD.test(last) && last !== '/dev/null'
  const plain = given.every(({ use, value }) => {
    if (use.env && (use.env !== 'KUBECONFIG' || use.as === 'env' || use.as === 'stdin'))
      return false
    const text = use.template ? use.template.split('{{key}}').join(value) : value
    return !kubeconfigProblem(text, readYaml)
  })
  return plain && writes ? 'writes' : plain
}

// --- curl -----------------------------------------------------------------------------------------

/** What curl may be given behind each switch that key-guard.ts lets through; one not named here gets no Always. */
function curlValue(sw: string, v: string, keyNames: Set<string>): boolean {
  const text = !hasKey(v)
  if (sw.startsWith('--expand-')) {
    // Behind @ or < curl opens a file, and a variable at the start can hold that sign: only the key's own.
    const first = /^\{\{([A-Za-z0-9_]+)[}:]/.exec(v)
    if (v.startsWith('{{') && !(first && keyNames.has(first[1]))) return false
    if (/^[@<]/.test(v) && v.includes('{{')) return false
    return curlValue('--' + sw.slice(9), v, keyNames)
  }
  switch (sw) {
    case '-d':
    case '--data':
    case '--data-ascii':
    case '--data-binary':
    case '--json':
      return v.startsWith('@') ? file(v.slice(1), v) : text
    case '--data-urlencode':
      return v.includes('=') || !v.includes('@') ? text : file(v.slice(v.indexOf('@') + 1), v)
    case '-F':
    case '--form': {
      const m = /^[\w.[\]-]+=(.*)$/s.exec(v)
      if (!m) return false
      // More behind a `;` can name a file too (headers=@…); quotes and blanks curl takes away.
      return /^[@<]/.test(m[1]) ? file(m[1].slice(1), v) : text && !/^[\s(]|[;"\\]/.test(m[1])
    }
    case '--cert':
    case '--key':
    case '--cacert':
      return file(v, v)
    case '--cert-type':
    case '--key-type':
      return /^(PEM|DER|P12)$/i.test(v)
    case '--variable':
      return (
        /^\w+@\{key\d?\}$/.test(v) || (text && /^\w+=/.test(v)) || keyNames.has(v.replace(/^%/, ''))
      )
    case '-H':
    case '--header':
    case '--data-raw':
    case '--form-string':
    case '-u':
    case '--user':
    case '--oauth2-bearer':
    case '-A':
    case '--user-agent':
    case '-e':
    case '--referer':
    case '-X':
    case '--request':
    case '--url':
    case '-b':
    case '--cookie':
    case '-w':
    case '--write-out':
      return text && !v.startsWith('@')
    case '-o':
    case '--output':
      return v === '/dev/null'
    case '-m':
    case '--max-time':
    case '--connect-timeout':
    case '--retry':
    case '--retry-delay':
    case '--retry-max-time':
      return /^[\d.]+$/.test(v)
    default:
      return false
  }
}

/** key-guard.ts has already held it to a list of switches and put -q (no .curlrc) first. */
function curl(args: string[], given: Given): boolean {
  const parts = args[0] === '-q' ? curlParts(args.slice(1)) : null
  if (!parts || given.some(({ use }) => /^(SSL|CURL)/i.test(use.env ?? ''))) return false
  // The variables that hold the key and nothing an agent wrote: %NAME as it was given, NAME@{key}.
  const keyNames = new Set<string>()
  const variables = parts.switches.filter(({ sw }) => sw === '--variable').map(({ value }) => value)
  for (const v of variables) {
    const m = /^(?:%(\w+)|(\w+)@\{key\d?\})$/.exec(v)
    if (m?.[2] || given.some(({ use }) => use.env && use.env === m?.[1]))
      keyNames.add(m![1] ?? m![2])
  }
  for (const v of variables) if (v.includes('=')) keyNames.delete(v.split('=')[0])
  // Text an agent put around the key could begin with that sign.
  const starts = given.some(({ use }) => use.template) ? new Set<string>() : keyNames
  return (
    parts.switches.every(({ sw, value }) =>
      curlValue(sw, value, sw === '--variable' ? keyNames : starts)
    ) && !parts.words.some(hasKey)
  )
}

// --- aws ------------------------------------------------------------------------------------------

const AWS_ALL =
  '--profile --region --output --endpoint-url --query --color --ca-bundle@ --cli-read-timeout --cli-connect-timeout ' +
  '--cli-binary-format --cli-error-format --no-verify-ssl! --no-paginate! --no-sign-request! --no-cli-pager!'
/** What every call to a service takes, beside the switches of `aws s3`. */
const AWS_CALL = '--cli-input-json --max-items --page-size --starting-token'
const S3_COPY =
  '--recursive! --dryrun! --quiet! --no-progress! --only-show-errors! --exclude --include --acl --storage-class ' +
  '--content-type --content-encoding --content-disposition --content-language --cache-control --expires --metadata ' +
  '--metadata-directive --sse-kms-key-id --page-size --expected-size'
/** Its plain words: none, text, s3:// addresses and files, or the file the answer goes to. */
type AwsWords = 'none' | 'text' | 's3' | 'file'
/** Everyday calls, each with its everyday switches. ssm, ecs, sso, configure… start programs or read settings; leave them out. */
const AWS: Record<string, [AwsWords, string]> = {
  's3 ls': ['s3', '--recursive! --human-readable! --summarize! --page-size'],
  's3 cp': ['s3', S3_COPY],
  's3 mv': ['s3', S3_COPY],
  's3 sync': ['s3', `${S3_COPY} --delete! --size-only! --exact-timestamps!`],
  's3 rm': [
    's3',
    '--recursive! --dryrun! --quiet! --only-show-errors! --exclude --include --page-size'
  ],
  's3 mb': ['s3', ''],
  's3 presign': ['s3', '--expires-in'],
  's3api list-buckets': ['none', AWS_CALL],
  's3api head-object': ['none', `${AWS_CALL} --bucket --key --version-id`],
  's3api list-objects-v2': ['none', `${AWS_CALL} --bucket --prefix --delimiter`],
  's3api get-object': ['file', '--cli-input-json --bucket --key --version-id --range'],
  's3api put-object': [
    'none',
    '--cli-input-json --bucket --key --body@ --acl --content-type --cache-control --metadata --storage-class'
  ],
  's3api get-bucket-policy': ['none', '--bucket'],
  's3api put-bucket-policy': ['none', '--bucket --policy'],
  'sts get-caller-identity': ['none', ''],
  'sts assume-role': [
    'none',
    `${AWS_CALL} --role-arn --role-session-name --duration-seconds --external-id --policy`
  ],
  'sqs list-queues': ['none', `${AWS_CALL} --queue-name-prefix`],
  'sqs get-queue-url': ['none', '--queue-name'],
  'sqs get-queue-attributes': ['none', '--queue-url --attribute-names*'],
  'sqs send-message': [
    'none',
    '--cli-input-json --queue-url --message-body --delay-seconds --message-attributes --message-group-id --message-deduplication-id'
  ],
  'sqs receive-message': [
    'none',
    '--cli-input-json --queue-url --max-number-of-messages --wait-time-seconds --visibility-timeout --attribute-names* --message-attribute-names*'
  ],
  'sns list-topics': ['none', AWS_CALL],
  'sns publish': [
    'none',
    '--cli-input-json --topic-arn --target-arn --message --subject --message-attributes'
  ],
  'logs tail': [
    'text',
    '--follow! --since --format --filter-pattern --log-stream-names* --log-stream-name-prefix'
  ],
  'logs describe-log-groups': [
    'none',
    `${AWS_CALL} --log-group-name-prefix --log-group-name-pattern --limit`
  ],
  'logs describe-log-streams': [
    'none',
    `${AWS_CALL} --log-group-name --log-stream-name-prefix --order-by --descending! --limit`
  ],
  'logs get-log-events': [
    'none',
    `${AWS_CALL} --log-group-name --log-stream-name --start-time --end-time --limit --start-from-head!`
  ],
  'logs filter-log-events': [
    'none',
    `${AWS_CALL} --log-group-name --log-stream-names* --log-stream-name-prefix --filter-pattern --start-time --end-time --limit`
  ],
  'lambda list-functions': ['none', AWS_CALL],
  'lambda get-function': ['none', '--function-name --qualifier'],
  'lambda invoke': [
    'file',
    '--cli-input-json --function-name --payload --invocation-type --log-type --qualifier'
  ],
  'lambda update-function-code': [
    'none',
    '--cli-input-json --function-name --zip-file --image-uri --s3-bucket --s3-key --publish! --dry-run! --architectures*'
  ],
  'lambda update-function-configuration': [
    'none',
    '--cli-input-json --function-name --timeout --memory-size --environment --handler --runtime --role --description'
  ],
  'iam list-users': ['none', AWS_CALL],
  'iam list-roles': ['none', `${AWS_CALL} --path-prefix`],
  'iam get-user': ['none', '--user-name'],
  'iam get-role': ['none', '--role-name'],
  'iam create-role': [
    'none',
    '--cli-input-json --role-name --assume-role-policy-document --description --path --tags*'
  ],
  'iam create-policy': [
    'none',
    '--cli-input-json --policy-name --policy-document --description --path --tags*'
  ],
  'iam put-role-policy': ['none', '--cli-input-json --role-name --policy-name --policy-document'],
  'iam attach-role-policy': ['none', '--role-name --policy-arn'],
  'dynamodb list-tables': ['none', AWS_CALL],
  'dynamodb describe-table': ['none', '--table-name'],
  'dynamodb get-item': [
    'none',
    '--cli-input-json --table-name --key --projection-expression --consistent-read!'
  ],
  'dynamodb put-item': ['none', '--cli-input-json --table-name --item --condition-expression'],
  'dynamodb query': [
    'none',
    `${AWS_CALL} --table-name --index-name --key-condition-expression --filter-expression --expression-attribute-names --expression-attribute-values --projection-expression --limit`
  ],
  'dynamodb scan': [
    'none',
    `${AWS_CALL} --table-name --index-name --filter-expression --expression-attribute-names --expression-attribute-values --projection-expression --limit`
  ],
  'secretsmanager list-secrets': ['none', AWS_CALL],
  'secretsmanager get-secret-value': ['none', '--secret-id --version-id --version-stage'],
  'secretsmanager put-secret-value': ['none', '--cli-input-json --secret-id --secret-string'],
  'cloudfront list-distributions': ['none', AWS_CALL],
  'cloudfront create-invalidation': [
    'none',
    '--cli-input-json --distribution-id --paths* --invalidation-batch'
  ],
  'route53 list-hosted-zones': ['none', AWS_CALL],
  'route53 list-resource-record-sets': ['none', `${AWS_CALL} --hosted-zone-id`],
  'route53 change-resource-record-sets': [
    'none',
    '--cli-input-json --hosted-zone-id --change-batch'
  ],
  'ec2 describe-instances': ['none', `${AWS_CALL} --instance-ids* --filters*`],
  'ec2 describe-security-groups': ['none', `${AWS_CALL} --group-ids* --group-names* --filters*`],
  'ec2 start-instances': ['none', '--instance-ids*'],
  'ec2 stop-instances': ['none', '--instance-ids*'],
  'ecr describe-repositories': ['none', `${AWS_CALL} --repository-names*`],
  'ecr describe-images': ['none', `${AWS_CALL} --repository-name --image-ids*`],
  'ecr list-images': ['none', `${AWS_CALL} --repository-name`],
  'rds describe-db-instances': ['none', `${AWS_CALL} --db-instance-identifier`],
  'cloudwatch list-metrics': ['none', `${AWS_CALL} --namespace --metric-name`],
  'cloudwatch put-metric-data': [
    'none',
    '--cli-input-json --namespace --metric-name --value --unit --dimensions --metric-data*'
  ]
}
/** Never a variable that names a settings file: a profile in it can have a credential_process. */
const AWS_ENV =
  /^AWS_(ACCESS_KEY_ID|SECRET_ACCESS_KEY|SESSION_TOKEN|BEARER_TOKEN_[A-Z_]+|(DEFAULT_)?REGION)$/

/** aws reads a file for any value that begins with file://, and behind @= inside one, where it is not found. */
function awsValue(kind: Kind, v: string, inWord: string): boolean {
  // aws takes such a word for the next switch.
  if (v.startsWith('-')) return false
  if (kind === '@') return file(v, inWord)
  const m = /^fileb?:\/\/(.*)$/s.exec(v)
  if (m) return file(m[1], inWord)
  return !hasKey(v) && !/fileb?:\/\//i.test(v)
}

function aws(args: string[], given: Given): boolean | 'writes' {
  const at = read(args, switches(AWS_ALL), awsValue, () => 'stop')
  const command = args.slice(at, at + 2).join(' ')
  if (at < 0 || !Object.hasOwn(AWS, command)) return false
  const [words, own] = AWS[command]
  let writes = false
  let count = 0
  const end = read(args.slice(at + 2), switches(AWS_ALL, own), awsValue, (w) => {
    count++
    if (words === 's3' && (w === '-' || (/^s3:\/\//.test(w) && !hasKey(w)))) return true
    if (words === 's3' || words === 'file') {
      // The answer's file, where a copy goes, and what mv takes away.
      if (w !== '/dev/null' && (words === 'file' || count > 1 || command === 's3 mv')) writes = true
      return file(w, w)
    }
    return words === 'text' && !w.startsWith('-') && awsValue('text', w, w)
  })
  const plain = end >= 0 && given.every(({ use }) => !use.env || AWS_ENV.test(use.env))
  return plain && writes ? 'writes' : plain
}

const LIST: Record<string, Listed> = {
  kubectl: { plain: kubectl },
  curl: { plain: curl },
  aws: {
    plain: aws,
    // The program is a small starter: its code and data lie beside it.
    folder: (p) => (existsSync(join(dirname(p), 'awscli/data/cli.json')) ? dirname(p) : null)
  }
}

export type ListedAnswer = 'unlisted' | 'unknown' | 'form' | 'writes' | { folder: string | null }

/** What the list says of this command. `names`: what the program is called, and what its file is called. */
export function listed(
  names: string[],
  program: string,
  args: string[],
  given: Given
): ListedAnswer {
  if (!ALWAYS_FOR_PROGRAMS) return 'unlisted'
  const it = names.every((n) => n === names[0]) && Object.hasOwn(LIST, names[0]) && LIST[names[0]]
  if (!it) return 'unlisted'
  const real = realpathSync(program)
  if (!isReally(names[0], real)) return 'unknown'
  const plain = it.plain(args, given)
  if (plain !== true) return plain || 'form'
  if (!it.folder) return { folder: null }
  const folder = it.folder(real)
  return folder ? { folder } : 'unknown'
}
