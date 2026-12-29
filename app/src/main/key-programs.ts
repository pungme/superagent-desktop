import { closeSync, existsSync, openSync, readSync, realpathSync, statSync } from 'fs'
import { loadAll } from 'js-yaml'
import { dirname, join } from 'path'
import { namedPaths } from './asked-files'
import { curlParts } from '../shared/key-guard'
import { kubeconfigProblem, type KeyUse } from '../shared/keys'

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

/** The real file at `program` is `kind`: the system's own (root's, in a folder of root's), or it holds that text. Never a script. */
export function isReally(kind: string, program: string): boolean {
  const st = statSync(program)
  const key = JSON.stringify([kind, program, st.ino, st.dev, st.size, st.ctimeMs])
  const known = looked.get(key)
  if (known !== undefined) return known
  const marks = (HOLDS[kind] ?? []).map((m) => Buffer.from(m, 'latin1'))
  const roots = process.platform !== 'win32' && st.uid === 0 && statSync(dirname(program)).uid === 0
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
   * `namedPaths` finds in its words, so that a change to it asks again (review 5). `args` without the program.
   */
  plain: (args: string[], given: Given) => boolean
  /** A folder that is part of the program: all of it counts. Null: it is not laid out as known. */
  folder?: (program: string) => string | null
}

const set = (s: string): Set<string> => new Set(s.split(' '))

/** Where the first word is that is neither a switch nor the value of one; -1 when an unknown switch comes before it. */
function firstWord(args: string[], values: Set<string>, flags: Set<string>): number {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (!a.startsWith('-')) return i
    if (flags.has(a)) continue
    // Joined: --region=x, -nshop.
    if (
      a.startsWith('--')
        ? a.includes('=') && values.has(a.split('=')[0])
        : a.length > 2 && values.has(a.slice(0, 2))
    )
      continue
    if (!values.has(a)) return -1
    i++
  }
  return -1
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

/**
 * A word of kubectl or aws outside the places they treat in a way of their own: text, unless it is a
 * path, or has one behind `--switch=` or `name=`. Relative paths are fine, the folder is empty; `..` leads out of it.
 */
function plainWord(v: string, word = v): boolean {
  if (v.startsWith('/') || hasKey(v)) return file(v, word)
  const m = /^[\w./-]+=(.*)$/s.exec(v)
  if (m && /^[/{~]|^[\w./-]+=/.test(m[1])) return plainWord(m[1], word)
  return !v.startsWith('~') && !/(^|[/@<=:,"'\s])\.\.(\/|$|[,"'\s])/.test(v)
}

// --- kubectl ----------------------------------------------------------------------------------------

const KUBE_VALUES = set(
  '--kubeconfig --context --cluster --user --namespace -n --server -s --request-timeout --as --as-group'
)
/** Its own commands. Not here: edit, diff, debug, kustomize, plugin, alpha, completion; any unknown word is a plugin. */
const KUBE_COMMANDS = set(
  'annotate api-resources api-versions apply attach auth autoscale certificate cluster-info config cordon cp create delete ' +
    'describe drain events exec explain expose get label logs patch port-forward proxy replace rollout run scale set taint top ' +
    'uncordon version wait'
)
/** `kubectl create foo` may start the plugin kubectl-create-foo. */
const KUBE_CREATE = set(
  'clusterrole clusterrolebinding configmap cm cronjob cj deployment deploy ingress ing job namespace ns poddisruptionbudget pdb ' +
    'priorityclass pc quota resourcequota role rolebinding secret service svc serviceaccount sa token'
)
/** Takes files: a full path and nothing else, no address, list or wildcard. In a word of its own, or joined. */
const KUBE_FILE = /^(?:--filename|--from-(?:env-)?file|-(?![nlocsLvTpP])[A-Za-z]*?f)(?:$|=?(.+)$)/s

function kubeWord(a: string, before: string | undefined, verb: string): boolean {
  // Opens an editor, whichever the PATH has; other settings files; a folder that names others.
  if (
    /^--(edit|kuberc|cache-dir|kustomize)(=|$)|^edit-last-applied$/.test(a) ||
    /^-(?![nlofcsLvTpP])[A-Za-z]*k/.test(a)
  )
    return false
  // `logs -f` follows.
  if (verb !== 'logs') {
    const joined = KUBE_FILE.exec(a)
    const v =
      joined?.[1] ?? (KUBE_FILE.exec(before ?? '') && !KUBE_FILE.exec(before!)![1] ? a : null)
    if (v !== null) return v === '-' || file(v.replace(/^[\w.-]+=/, ''), a)
    if (joined) return true
  }
  // Its settings can start a program (exec:): only the key itself, never a file from the disk.
  if (before === '--kubeconfig') return isKey(a)
  if (a.startsWith('--kubeconfig=')) return isKey(a.slice(13))
  return plainWord(a) && !(verb === 'cp' && /[*?[\\]/.test(a))
}

function kubectl(args: string[], given: Given): boolean {
  const at = firstWord(args, KUBE_VALUES, new Set())
  if (at < 0 || !KUBE_COMMANDS.has(args[at])) return false
  const next = args[at + 1]
  if (args[at] === 'create' && !(next?.startsWith('-') || KUBE_CREATE.has(next))) return false
  // What stands behind `--` is run in the cluster; right after a switch it could be that one's value.
  const end = /^(exec|run|create)$/.test(args[at])
    ? args.findIndex((a, i) => a === '--' && !args[i - 1]?.startsWith('-'))
    : -1
  const own = end < 0 ? args : args.slice(0, end)
  if (own.at(-1) === '--kubeconfig') return false
  if (!own.every((a, i) => kubeWord(a, own[i - 1], args[at]))) return false
  return given.every(({ use, value }) => {
    if (use.env && (use.env !== 'KUBECONFIG' || use.as === 'env' || use.as === 'stdin'))
      return false
    const text = use.template ? use.template.split('{{key}}').join(value) : value
    return !kubeconfigProblem(text, readYaml)
  })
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

const AWS_VALUES = set(
  '--profile --region --output --endpoint-url --query --color --ca-bundle --cli-read-timeout --cli-connect-timeout ' +
    '--cli-binary-format --cli-error-format'
)
const AWS_FLAGS = set('--no-verify-ssl --no-paginate --no-sign-request --no-cli-pager --debug')
/** Services whose commands are calls to AWS alone. ssm, ecs, emr, codeartifact, lightsail, sso… start programs. */
const AWS_SERVICES = set(
  's3 s3api sts iam lambda dynamodb sqs sns kms secretsmanager cloudwatch logs cloudfront route53 ecr rds acm apigateway ' +
    'apigatewayv2 athena ec2 events kinesis firehose elbv2 autoscaling'
)
/** Never a variable that names a settings file: a profile in it can have a credential_process. */
const AWS_ENV =
  /^AWS_(ACCESS_KEY_ID|SECRET_ACCESS_KEY|SESSION_TOKEN|BEARER_TOKEN_[A-Z_]+|(DEFAULT_)?REGION)$/

/** file:// is read when it starts a word, and behind @= inside one, where it is not found. aws also fills in $NAMES in a path. */
function awsWord(a: string): boolean {
  const m = /^fileb?:\/\/(.*)$/s.exec(a)
  if (m) return file(m[1], a)
  return !/fileb?:\/\//i.test(a) && !(a.includes('/') && a.includes('$')) && plainWord(a)
}

function aws(args: string[], given: Given): boolean {
  const at = firstWord(args, AWS_VALUES, AWS_FLAGS)
  return (
    at >= 0 &&
    // An alias has no file to stand in (the home is empty), so this is the service.
    AWS_SERVICES.has(args[at]) &&
    // help starts a pager, a wizard and the auto prompt (also shortened) ask in ways of their own.
    args.every((a) => !/^(--)?help$|^wizard$|^--cli-a/.test(a) && awsWord(a)) &&
    given.every(({ use }) => !use.env || AWS_ENV.test(use.env))
  )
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

export type ListedAnswer = 'unlisted' | 'unknown' | 'form' | { folder: string | null }

/** What the list says of this command. `names`: what the program is called, and what its file is called. */
export function listed(
  names: string[],
  program: string,
  args: string[],
  given: Given
): ListedAnswer {
  const it = names.every((n) => n === names[0]) && Object.hasOwn(LIST, names[0]) && LIST[names[0]]
  if (!it) return 'unlisted'
  const real = realpathSync(program)
  if (!isReally(names[0], real)) return 'unknown'
  if (!it.plain(args, given)) return 'form'
  if (!it.folder) return { folder: null }
  const folder = it.folder(real)
  return folder ? { folder } : 'unknown'
}
