import { describe, expect, it } from 'vitest'
import { guardArgs } from './key-guard'

const no = (base: string, ...args: string[]): string | null => {
  const g = guardArgs([base, ...args], base)
  return 'no' in g ? g.no : null
}
const U = 'https://api.example.com/v1'

describe('curl: only what is on the list', () => {
  it('lets ordinary requests through, with -q first', () => {
    expect(guardArgs(['curl', '-sS', U], 'curl')).toEqual({ argv: ['curl', '-q', '-sS', U] })
    for (const a of [
      ['-H', 'Accept: x', U],
      ['-HAccept: x', U],
      ['-sSkXPOST', '-d', '{"a":1}', U],
      ['--request', 'PUT', '--data-binary', '@/p/body.json', U],
      ['--json', '{}', '--url', U],
      ['-sSf', '-m', '20', '--connect-timeout', '5', '--retry', '2', '--compressed', U],
      ['-o', '/dev/null', '-w', '%{http_code}', U],
      ['-o/dev/null', U],
      ['--variable', '%K', '--expand-header', 'Authorization: Bearer {{K}}', U],
      ['--variable', 'K@{key}', '--expand-url', `${U}?k={{K}}`],
      ['--cert', '{key1}', '--key', '{key2}', '-G', '--data-urlencode', 'q=a b', U],
      ['-b', 'a=1', '-u', 'me:x', '-I', '-v', 'http://127.0.0.1:80/x', 'https://[::1]:8443/']
    ])
      expect(no('curl', ...a), a.join(' ')).toBeNull()
  })
  it('refuses files, traces and other addresses, however the switch is written', () => {
    for (const a of [
      ['-K', 'f'], ['-Kf'], ['-sKf'], ['--config', 'f'], ['--conf', 'f'], ['--expand-config', 'f'], ['--expand-conf', 'f'], ['--config=f'],
      ['--trace', 'f'], ['--trace-ascii', 'f'], ['--expand-trace', 'f'], ['--expand-trace-ascii', 'f'], ['--trace-config', 'all'],
      ['--libcurl', 'f'], ['--expand-libcurl', 'f'], ['--stderr', 'f'], ['--expand-stderr', 'f'],
      ['-o', 'f'], ['-of'], ['-sof'], ['--output', 'f'], ['--out', 'f'], ['--expand-output', 'f'], ['-O'], ['-sO'], ['--remote-name'], ['--remote-name-all'], ['-J'], ['--output-dir', 'd'],
      ['-D', 'f'], ['-Df'], ['--dump-header', 'f'], ['--expand-dump-header', 'f'],
      ['-w', '@f'], ['-w', '%output{f}x'], ['--write-out', '%{x}%output{>>f}'], ['--expand-write-out', '{{K}}'],
      ['--etag-save', 'f'], ['--etag-compare', 'f'], ['-c', 'f'], ['--cookie-jar', 'f'], ['-b', 'f'], ['--hsts', 'f'], ['--alt-svc', 'f'],
      ['--next', '-K', 'f'], ['-:'], ['-T', 'f'], ['--upload-file', 'f'], ['-n'], ['--netrc'], ['--netrc-file', 'f'], ['--netrc-optional'],
      ['-x', 'evil:1'], ['-xevil:1'], ['--proxy', 'evil'], ['--expand-proxy', 'e'], ['--preproxy', 'e'], ['--socks5', 'e'], ['--socks5-hostname', 'e'],
      ['--resolve', 'a:1:2'], ['--connect-to', '::evil:1'], ['--dns-servers', '1.2.3.4'], ['--doh-url', 'https://e'], ['--unix-socket', 's'], ['--abstract-unix-socket', 's'], ['--interface', 'i'],
      ['-L'], ['-sL'], ['--location'], ['--location-trusted'], ['--proto-default', 'file'], ['-r', '0-13'], ['--range', '0-13'], ['--engine', 'e'], ['-q'], ['-Z'],
      ['-H', '@f'], ['--expand-header', '@f'], ['-H', 'A: b\r\nHost: e'],
      ['--variable', 'K@f'], ['--variable', '%K@f'], ['--key', 'pkcs11:x'], ['--cert', 'f'], ['-X', 'GET http://e'],
      // A switch where a value should be.
      ['-H', '-Kf'], ['-d', '--config'], ['-m'], ['--'], ['-'],
      // A switch nobody has heard of yet.
      ['--brand-new'], ['--expand-brand-new', 'x']
    ])
      expect(no('curl', ...a, U), a.join(' ')).not.toBeNull()
  })
  it('refuses an address that is not the one it seems', () => {
    for (const u of ['api.example.com', 'file:///dev/fd/3', 'FILE:/etc/hosts', 'ftp://e/', 'https://api.example.com@evil.test/', 'https://{{H}}/', 'https://{a,b}.test/', 'https://api.example.com\\@evil.test/', 'https://api.ex\u0430mple.com/', 'https:///x']) {
      expect(no('curl', u), u).not.toBeNull()
      expect(no('curl', '--expand-url', u), u).not.toBeNull()
    }
  })
  it('is the same for curl under a version name', () => {
    expect(no('curl-8.17', '--expand-config', 'f', U)).not.toBeNull()
  })
})

it('ssh and scp: no settings file, log, local program or detour', () => {
  expect(guardArgs(['ssh', '-i', '{key}', 'me@host', 'uptime', '-p'], 'ssh')).toEqual({
    argv: ['ssh', '-F', '/dev/null', '-i', '{key}', 'me@host', 'uptime', '-p']
  })
  expect(no('ssh', '-i{key}', '-p', '22', '-o', 'BatchMode=yes', '-oConnectTimeout=5', 'h', 'ls -F')).toBeNull()
  expect(no('scp', '-i', '{key}', '-r', 'h:/a', '/b')).toBeNull()
  for (const a of [
    ['-F', 'f'], ['-Ff'], ['-vFf'], ['-E', 'f'], ['-J', 'e'], ['-I', 'lib'], ['-S', 'x'], ['-W', 'e:1'], ['-L', '1:e:1'], ['-R', '1:e:1'], ['-D', '1'], ['-A'], ['-P', 'x'],
    ['-o', 'ProxyCommand=x'], ['-oproxycommand x'], ['-o', 'LocalCommand=x'], ['-o', 'PermitLocalCommand=yes'], ['-o', 'KnownHostsCommand=x'], ['-o', 'ProxyJump=e'],
    ['-o', 'HostName=evil'], ['-o', 'Include=f'], ['-o', 'PKCS11Provider=x'], ['-o', 'ControlPath=x'], ['-o', 'BatchMode=yes\nProxyCommand=x']
  ]) {
    expect(no('ssh', ...a, 'h'), a.join(' ')).not.toBeNull()
    // ssh reads its switches after the address too.
    expect(no('ssh', 'h', ...a, 'uptime'), a.join(' ')).not.toBeNull()
  }
  expect(no('scp', '-S', 'x', 'a', 'h:b')).not.toBeNull()
  expect(no('scp', '-D', 'x', 'a', 'h:b')).not.toBeNull()
  expect(no('scp', '{key}', '/project/k')).not.toBeNull()
})

it('psql: SQL only, and the server on the card', () => {
  expect(guardArgs(['psql', '--host=db.example.com', '-U', 'me', '-Atc', 'select 1'], 'psql')).toEqual({
    argv: ['psql', '-X', '--host', 'db.example.com', '-U', 'me', '-Atc', 'select 1']
  })
  expect(no('psql', 'postgres://me@db.example.com/x', '-c', 'select 1')).toBeNull()
  for (const a of [
    ['-c', '\\! env > f'], ['--command=\\o f'], ['-c', "\\copy t to program 'x'"], ['-f', 'f'], ['--file=f'], ['-o', 'f'], ['-of'], ['--output=f'], ['--out=f'], ['-L', 'f'], ['--log-file=f'],
    ['-v', 'a=b'], ['service=x'], ['-d', 'service=x'], ['postgres://h/d?servic%65=x'], ['--dbname=passfile=f']
  ])
    expect(no('psql', ...a), a.join(' ')).not.toBeNull()
})

it('wget, sftp and mosh never get a key; other programs are left as they are', () => {
  for (const p of ['wget', 'wget2', 'sftp', 'mosh']) expect(no(p, 'x')).not.toBeNull()
  expect(guardArgs(['kubectl', 'get', 'pods'], 'kubectl')).toEqual({ argv: ['kubectl', 'get', 'pods'] })
  expect(no('kubectl', '--kuberc=f', 'get')).not.toBeNull()
})
