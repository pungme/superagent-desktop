/**
 * Which language a file is, by its name, and how to load it. Each grammar is its own chunk,
 * loaded the first time a file of that kind is opened (all local: nothing is fetched).
 */
import type { Extension } from '@codemirror/state'
import type { StreamParser } from '@codemirror/language'

export interface CodeLanguage {
  label: string
  /** Text people read (Markdown, plain text): long lines wrap. */
  prose?: boolean
  /** What one indent is when the file does not show it. */
  indent: string
  load?: () => Promise<Extension>
}

const stream = async <T>(parser: StreamParser<T>): Promise<Extension> =>
  (await import('@codemirror/language')).StreamLanguage.define(parser)

const js = (label: string, opts: { jsx?: boolean; typescript?: boolean }): CodeLanguage => ({
  label,
  indent: '  ',
  load: async () => (await import('@codemirror/lang-javascript')).javascript(opts)
})
const clike = (
  label: string,
  name: 'c' | 'cpp' | 'java' | 'csharp' | 'kotlin' | 'objectiveC'
): CodeLanguage => ({
  label,
  indent: '    ',
  load: async () => stream((await import('@codemirror/legacy-modes/mode/clike'))[name])
})
const css = (label: string, mode?: 'sCSS' | 'less'): CodeLanguage => ({
  label,
  indent: '  ',
  load: async () =>
    mode
      ? stream((await import('@codemirror/legacy-modes/mode/css'))[mode])
      : (await import('@codemirror/lang-css')).css()
})

const html: CodeLanguage = {
  label: 'HTML',
  indent: '  ',
  load: async () => (await import('@codemirror/lang-html')).html()
}
const xml: CodeLanguage = {
  label: 'XML',
  indent: '  ',
  load: async () => stream((await import('@codemirror/legacy-modes/mode/xml')).xml)
}
const shell: CodeLanguage = {
  label: 'Shell',
  indent: '  ',
  load: async () => stream((await import('@codemirror/legacy-modes/mode/shell')).shell)
}
const ruby: CodeLanguage = {
  label: 'Ruby',
  indent: '  ',
  load: async () => stream((await import('@codemirror/legacy-modes/mode/ruby')).ruby)
}
const toml: CodeLanguage = {
  label: 'TOML',
  indent: '  ',
  load: async () => stream((await import('@codemirror/legacy-modes/mode/toml')).toml)
}
const properties: CodeLanguage = {
  label: 'Config',
  indent: '  ',
  load: async () => stream((await import('@codemirror/legacy-modes/mode/properties')).properties)
}
const dockerfile: CodeLanguage = {
  label: 'Dockerfile',
  indent: '  ',
  load: async () => stream((await import('@codemirror/legacy-modes/mode/dockerfile')).dockerFile)
}
const json: CodeLanguage = {
  label: 'JSON',
  indent: '  ',
  load: async () => (await import('@codemirror/lang-json')).json()
}
const python: CodeLanguage = {
  label: 'Python',
  indent: '    ',
  load: async () => (await import('@codemirror/lang-python')).python()
}
const markdown: CodeLanguage = {
  label: 'Markdown',
  prose: true,
  indent: '  ',
  load: async () => {
    const { markdown: md, markdownLanguage } = await import('@codemirror/lang-markdown')
    const { LanguageDescription, LanguageSupport, Language } = await import('@codemirror/language')
    // Fenced code blocks get their own language's colours.
    return md({
      base: markdownLanguage,
      codeLanguages: (info) => {
        const found = BY_EXT[info.trim().split(/\s/)[0].toLowerCase()]
        if (!found?.load || found.label === 'Markdown') return null
        return LanguageDescription.of({
          name: found.label,
          load: async () => {
            const ext = await found.load!()
            return ext instanceof LanguageSupport
              ? ext
              : new LanguageSupport(ext as InstanceType<typeof Language>)
          }
        })
      }
    })
  }
}
const BY_EXT: Record<string, CodeLanguage> = {
  swift: {
    label: 'Swift',
    indent: '    ',
    load: async () => stream((await import('@codemirror/legacy-modes/mode/swift')).swift)
  },
  ts: js('TypeScript', { typescript: true }),
  mts: js('TypeScript', { typescript: true }),
  cts: js('TypeScript', { typescript: true }),
  tsx: js('TypeScript', { typescript: true, jsx: true }),
  js: js('JavaScript', { jsx: true }),
  jsx: js('JavaScript', { jsx: true }),
  mjs: js('JavaScript', {}),
  cjs: js('JavaScript', {}),
  py: python,
  go: {
    label: 'Go',
    indent: '\t',
    load: async () => stream((await import('@codemirror/legacy-modes/mode/go')).go)
  },
  rs: {
    label: 'Rust',
    indent: '    ',
    load: async () => stream((await import('@codemirror/legacy-modes/mode/rust')).rust)
  },
  kt: clike('Kotlin', 'kotlin'),
  kts: clike('Kotlin', 'kotlin'),
  java: clike('Java', 'java'),
  gradle: clike('Gradle', 'java'),
  c: clike('C', 'c'),
  h: clike('C', 'c'),
  cpp: clike('C++', 'cpp'),
  cc: clike('C++', 'cpp'),
  cxx: clike('C++', 'cpp'),
  hpp: clike('C++', 'cpp'),
  hh: clike('C++', 'cpp'),
  cs: clike('C#', 'csharp'),
  m: clike('Objective-C', 'objectiveC'),
  mm: clike('Objective-C', 'objectiveC'),
  rb: ruby,
  php: {
    label: 'PHP',
    indent: '    ',
    load: async () => (await import('@codemirror/lang-php')).php()
  },
  sql: {
    label: 'SQL',
    indent: '  ',
    load: async () => stream((await import('@codemirror/legacy-modes/mode/sql')).standardSQL)
  },
  sh: shell,
  bash: shell,
  zsh: shell,
  command: shell,
  yml: {
    label: 'YAML',
    indent: '  ',
    load: async () => stream((await import('@codemirror/legacy-modes/mode/yaml')).yaml)
  },
  yaml: {
    label: 'YAML',
    indent: '  ',
    load: async () => stream((await import('@codemirror/legacy-modes/mode/yaml')).yaml)
  },
  toml,
  ini: properties,
  env: properties,
  properties,
  conf: properties,
  xcconfig: properties,
  json,
  jsonc: json,
  json5: json,
  html,
  htm: html,
  vue: html,
  svelte: html,
  xml,
  svg: xml,
  plist: xml,
  entitlements: xml,
  storyboard: xml,
  xib: xml,
  css: css('CSS'),
  scss: css('SCSS', 'sCSS'),
  less: css('Less', 'less'),
  md: markdown,
  markdown,
  dockerfile,
  // Fence names that are not extensions.
  typescript: js('TypeScript', { typescript: true }),
  javascript: js('JavaScript', { jsx: true }),
  python,
  shell,
  ruby
}

const BY_NAME: Record<string, CodeLanguage> = {
  dockerfile,
  containerfile: dockerfile,
  gemfile: ruby,
  rakefile: ruby,
  podfile: ruby,
  fastfile: ruby,
  '.zshrc': shell,
  '.zprofile': shell,
  '.bashrc': shell,
  '.profile': shell
}

export function languageFor(path: string): CodeLanguage {
  const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1).toLowerCase()
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : ''
  if (Object.hasOwn(BY_NAME, name)) return BY_NAME[name]
  if (name.startsWith('dockerfile.')) return dockerfile
  if (name.startsWith('.env')) return properties
  if (Object.hasOwn(BY_EXT, ext)) return BY_EXT[ext]
  if (ext === 'txt' || ext === 'text' || ext === 'log') {
    return { label: 'Plain Text', prose: ext !== 'log', indent: '  ' }
  }
  return { label: ext ? ext.toUpperCase() : 'Plain Text', indent: '  ' }
}
