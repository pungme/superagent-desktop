import { closeSync, existsSync, openSync, readSync, realpathSync, statSync } from 'fs'
import { loadAll } from 'js-yaml'
import { dirname, join } from 'path'
import { namedPaths } from './asked-files'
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

/** `..` in a path: from the empty folder it leads anywhere, and past a link not where it reads. */
const goesUp = (a: string): boolean => /(^|[/@<=:,"'\s])\.\.(\/|$|[,"'\s])/.test(a)
/** A folder's node_modules, .git and links are not looked into, but the command may read them. */
const namesFolder = (args: string[]): boolean =>
  namedPaths(['', ...args], null).some((p) => existsSync(p) && statSync(p).isDirectory())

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
const KUBE_FILE = /^(-[A-Za-z]*f|--filename|--from-(env-)?file)$/
const KUBE_FILE_JOINED = /^(-[A-Za-z]*f.|--filename=|--from-(env-)?file=)/
const KEY_PATH = /^\{key\d?\}$/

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
  const no = own.some(
    (a, i) =>
      // Its settings can start a program (exec:): only the key itself, never a file from the disk.
      (a === '--kubeconfig' && !KEY_PATH.test(own[i + 1] ?? '')) ||
      (a.startsWith('--kubeconfig=') && !KEY_PATH.test(a.slice(13))) ||
      // Opens an editor, whichever the PATH has; other settings files; a folder that names others.
      /^--(edit|kuberc|cache-dir|kustomize)(=|$)|^edit-last-applied$/.test(a) ||
      /^-(?![nlofcsLvTpP])[A-Za-z]*k/.test(a) ||
      goesUp(a) ||
      // Several files, quotes and wildcards: kubectl takes them apart in its own way.
      ((KUBE_FILE.test(own[i - 1] ?? '') || KUBE_FILE_JOINED.test(a)) && /[,"'`*?[\]\\]/.test(a))
  )
  if (no || namesFolder(own)) return false
  return given.every(({ use, value }) => {
    if (use.env && (use.env !== 'KUBECONFIG' || use.as === 'env' || use.as === 'stdin'))
      return false
    const text = use.template ? use.template.split('{{key}}').join(value) : value
    return !kubeconfigProblem(text, readYaml)
  })
}

/** key-guard.ts has already held it to a list of switches and put -q (no .curlrc) first. */
function curl(args: string[], given: Given): boolean {
  if (args[0] !== '-q') return false
  if (given.some(({ use }) => /^(SSL|CURL)/i.test(use.env ?? ''))) return false
  const variables = args.filter((_, i) => args[i - 1] === '--variable')
  // Any other variable of the surroundings (%USER) could hide a part of a path.
  const known = variables.every(
    (v) => !v.startsWith('%') || given.some(({ use }) => use.env === v.slice(1).split('=')[0])
  )
  const vars = variables.some((v) => v.includes('='))
  const form = args.some((a) => a === '--form' || /^-[A-Za-z0-9]*F/.test(a))
  return (
    known &&
    !args.some((a, i) => {
      const expands = /^--expand-/.test(args[i - 1] ?? '')
      return (
        goesUp(a) ||
        // The file behind @ is found by `namedPaths`, but not with more behind it, or put together by curl.
        (form && /[@<].*[;,"\\]/s.test(a)) ||
        (expands && /^[@<].*\{\{/s.test(a)) ||
        (vars && /^--expand-(data|json)/.test(args[i - 1] ?? '') && a.startsWith('{{'))
      )
    })
  )
}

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

function aws(args: string[], given: Given): boolean {
  const at = firstWord(args, AWS_VALUES, AWS_FLAGS)
  return (
    at >= 0 &&
    // An alias has no file to stand in (the home is empty), so this is the service.
    AWS_SERVICES.has(args[at]) &&
    // help starts a pager, a wizard and the auto prompt (also shortened) ask in ways of their own.
    !args.some(
      (a) =>
        /^(--)?help$|^wizard$|^--cli-a/.test(a) ||
        goesUp(a) ||
        // aws puts the home of ~ and ~name, and variables, into a path.
        (a.includes('/') && /[~$]/.test(a)) ||
        // file:// is found where it starts the word and a whole path follows, not inside a longer one (a={B@=file://…}).
        /.fileb?:\/\//s.test(a) ||
        /^fileb?:\/\/(?!\/|\{key\d?\}$)/.test(a)
    ) &&
    !namesFolder(args) &&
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
