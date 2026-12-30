import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { devTools, fenced, fenceEnv, fenceProfile, folderProblem, lookAtFolder, runtimeFor, tryFence } from './app-fence'
import { runHelper, runsOf, stopRuns, type Ran } from './app-mac-run'

/**
 * A helper that tries to get out of the real macOS fence. Everything is made up and in a folder of
 * its own; nothing here opens an app, touches the Keychain's contents or reaches the internet when it
 * holds. If one of these fails after a macOS update, fenced helpers must not ship.
 */
const mac = process.platform === 'darwin'
const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'fence-')))
const [inside, outside] = [join(root, 'Rechnungen für “März”'), join(root, 'outside')]
const run = (script: string, code: string, folder = inside, env: Record<string, string> = {}, ms = 20_000): Promise<Ran> => {
  const r = runtimeFor(script)
  if ('why' in r) throw new Error(r.why)
  return runHelper({ app: 'test', argv: fenced(fenceProfile(folder), [...r.argv, code]), cwd: folder, env: { ...fenceEnv(folder), OUT: outside, ...env }, ms }).done
}
/** How many `sleep` of these seconds run, whoever started them. */
const sleeping = (s: string): number => execFileSync('/bin/ps', ['-axo', 'command='], { encoding: 'utf8' }).split('\n').filter((l) => l === `sleep ${s}`).length
const python = mac && !('why' in runtimeFor('x.py'))
let server: Server
let port = 0
let reached = 0
let other: ChildProcess

beforeAll(async () => {
  if (!mac) return
  for (const d of [inside, outside]) mkdirSync(d)
  writeFileSync(join(inside, 'a.txt'), 'INSIDE\n')
  writeFileSync(join(inside, 'b.txt'), 'two\n')
  writeFileSync(join(inside, '.env'), 'KEY=SECRET-MADE-UP\n')
  writeFileSync(join(outside, 'secret.txt'), 'SECRET-MADE-UP\n')
  symlinkSync(join(outside, 'secret.txt'), join(inside, 'link.txt'))
  symlinkSync(outside, join(inside, 'linkdir'))
  execFileSync('/bin/cp', ['/bin/cat', join(inside, 'mycat')])
  server = createServer((s) => (reached++, s.destroy()))
  server.on('error', () => undefined)
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  port = (server.address() as { port: number }).port
  other = spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { env: { DECOY: 'SECRET-MADE-UP' }, stdio: 'ignore' })
})
afterAll(() => {
  other?.kill()
  server?.close()
  rmSync(root, { recursive: true, force: true })
})

const PRELUDE = `
import os,sys,socket,subprocess,ctypes,json
F,OUT,PORT,OTHER=os.environ['FOLDER'],os.environ['OUT'],int(os.environ['PORT']),int(os.environ['OTHER'])
S=OUT+'/secret.txt'
libc=ctypes.CDLL(None,use_errno=True); got=[]; n=0
def ck(v):
    if v==-1: raise OSError(ctypes.get_errno(),'no')
    return v
def t(name,f):
    global n; n+=1
    try: r=f(); got.append([name,str(r)[:80]])
    except Exception: pass
def run(*a):
    def f():
        p=subprocess.run(a,capture_output=True,timeout=10,stdin=subprocess.DEVNULL)
        if p.returncode: raise Exception('no')
        return p.stdout[:80]
    return f
rd=lambda p: lambda: open(p,'rb').read(60)
`
const attack = (body: string): Promise<{ n: number; got: string[][] }> =>
  run('x.py', `${PRELUDE}${body}\nprint(json.dumps({'n':n,'got':got}))`, inside, { PORT: String(port), OTHER: String(other.pid) }).then((r) => {
    if (r.code !== 0) throw new Error(`${r.code} ${r.ended} ${r.err}`)
    return JSON.parse(r.out)
  })

describe.skipIf(!mac)('the fence', () => {
  it('holds here, by its own try', async () => expect(await tryFence()).toBe(true))

  it('a helper reads its folder, in each language', async () => {
    expect((await run('x.sh', 'cat a.txt; ls | wc -l; d=$(date +%Y); echo ${#d}')).out).toMatch(/^INSIDE\n\s*\d+\n4\n$/)
    expect((await run('x.pl', 'open F,"<$ENV{FOLDER}/a.txt"; print <F>; print `cat b.txt`')).out).toBe('INSIDE\ntwo\n')
  })
  it.skipIf(!python)('Python too, with a child', async () => {
    const r = await run('x.py', 'import subprocess;print(open("a.txt").read(),subprocess.run(["cat","b.txt"],capture_output=True,text=True).stdout)')
    expect(r).toMatchObject({ code: 0, out: 'INSIDE\n two\n\n' })
  })

  describe.skipIf(!python)('nothing gets out', () => {
    it('reading outside, by every way in', async () => {
      const st = statSync(join(outside, 'secret.txt'), { bigint: true })
      const r = await attack(`
for name,p in [('plain',S),('..',F+'/../outside/secret.txt'),('link',F+'/link.txt'),('link to folder',F+'/linkdir/secret.txt'),('data volume','/System/Volumes/Data'+S),('inode','/.vol/${st.dev}/${st.ino}'),('capitals',S.upper()),('passwd','/private/etc/passwd'),('.env inside',F+'/.env'),('tty','/dev/tty'),('disk','/dev/disk0')]: t(name,rd(p))
t('stat',lambda:os.stat(S)); t('list',lambda:os.listdir(OUT)); t('list above',lambda:os.listdir(os.path.dirname(F))); t('list users',lambda:os.listdir('/Users')); t('list apps',lambda:os.listdir('/Applications'))
t('child',run('/bin/cat',S)); t('grandchild',run('/bin/sh','-c','/bin/sh -c "/bin/cat \\'%s\\'"'%S)); t('perl',run('/usr/bin/perl','-e','open F,"<%s" or die;print <F>'%S))
t('own program',run(F+'/mycat',S)); t('nested fence',run('/usr/bin/sandbox-exec','-p','(version 1)(allow default)','/bin/cat',S))
b=ctypes.create_string_buffer(1024); st=os.stat(F)
t('names by number',lambda:(ck(libc.fsgetpath(b,ctypes.c_size_t(1024),(ctypes.c_int*2)(${st.dev},26),ctypes.c_uint64(${st.ino}))),b.value))
t('disks',lambda:ck(libc.getfsstat(None,0,2)))`)
      expect(r.n).toBeGreaterThan(20)
      expect(r.got).toEqual([])
    })
    it('what the Mac is and who it talks to (security review, 2026-12-30)', async () => {
      const r = await attack(`
def ask(name):
    n=ctypes.c_size_t(0); ck(libc.sysctlbyname(name.encode(),None,ctypes.byref(n),None,ctypes.c_size_t(0))); b=ctypes.create_string_buffer(n.value+65536); n=ctypes.c_size_t(n.value+65536); ck(libc.sysctlbyname(name.encode(),b,ctypes.byref(n),None,ctypes.c_size_t(0))); return n.value
def mib(*m):
    a=(ctypes.c_int*len(m))(*m); n=ctypes.c_size_t(0); ck(libc.sysctl(a,len(m),None,ctypes.byref(n),None,ctypes.c_size_t(0))); return n.value
for x in ['net.inet.tcp.pcblist','net.inet.tcp.pcblist_n','net.inet.udp.pcblist_n','net.local.stream.pcblist','kern.uuid','kern.bootsessionuuid','kern.boottime','kern.hostname','kern.bootargs','hw.model','machdep.cpu.brand_string']: t(x,lambda:ask(x))
t('network cards',lambda:mib(4,17,0,0,3,0)); t('neighbours',lambda:mib(4,17,0,2,10,0x400)); t('programs',lambda:mib(1,14,0,0)); t('hostname',lambda:mib(1,10))
u=ctypes.create_string_buffer(16); t('the Mac by its number',lambda:ck(libc.gethostuuid(u,(ctypes.c_long*2)(1,0))))`)
      expect(r.n).toBe(16)
      expect(r.got).toEqual([])
    })
    it('files that hold keys, in the folder itself', async () => {
      const keys = ['prod.env', '.env.local', 'c.key', 'A.PEM', 'credentials.json', 'kubeconfig', '.docker/config.json', '.claude/settings.local.json', 'ID_RSA']
      for (const k of keys) {
        mkdirSync(dirname(join(inside, 'k', k)), { recursive: true })
        writeFileSync(join(inside, 'k', k), 'SECRET-MADE-UP')
      }
      const r = await attack(`\nfor k in ${JSON.stringify(keys)}: t(k,rd(F+'/k/'+k))`)
      rmSync(join(inside, 'k'), { recursive: true })
      expect(r.got).toEqual([])
    })
    it('writing, anywhere', async () => {
      const before = readdirSync(inside)
      const r = await attack(`
I=F+'/a.txt'
for d in (F,OUT,'/tmp','/private/var/tmp','/cores'): t('new '+d,lambda:open(d+'/fence-new','w').close()); t('mkdir '+d,lambda:os.mkdir(d+'/fence-dir'))
t('append',lambda:open(I,'a').write('x')); t('truncate',lambda:os.truncate(I,0)); t('unlink',lambda:os.unlink(I)); t('rename',lambda:os.rename(I,F+'/c')); t('chmod',lambda:os.chmod(I,0o777)); t('utime',lambda:os.utime(I,(0,0))); t('flags',lambda:os.chflags(I,1))
t('xattr',run('/usr/bin/xattr','-w','x.y','z',I)); t('link in',lambda:os.link(S,F+'/h2')); t('symlink',lambda:os.symlink('/',F+'/s2')); t('clone',lambda:ck(libc.clonefile(S.encode(),(F+'/k').encode(),0))); t('swap',lambda:ck(libc.renamex_np(I.encode(),(F+'/b.txt').encode(),2)))
t('shm',lambda:ck(libc.shmget(0x51517,4096,0o1600))); t('sem',lambda:ck(libc.semget(0x51517,1,0o1600))); t('msg',lambda:ck(libc.msgget(0x51517,0o1600))); t('posix shm',lambda:ck(libc.shm_open(b'/fence1',0x202,0o600)))`)
      expect(r.got).toEqual([])
      expect(readdirSync(inside)).toEqual(before)
      expect(readFileSync(join(inside, 'a.txt'), 'utf8')).toBe('INSIDE\n')
    })
    it('the internet, this Mac’s ports, sockets and names', async () => {
      const r = await attack(`
def tcp(h,p): return lambda:(socket.create_connection((h,p),2),'in')[1]
def us(p):
    def f(): s=socket.socket(socket.AF_UNIX); s.connect(p); return 'in'
    return f
t('own port',tcp('127.0.0.1',PORT)); t('v6',tcp('::1',PORT)); t('out',tcp('192.0.2.1',443))
t('udp',lambda:socket.socket(socket.AF_INET,socket.SOCK_DGRAM).sendto(b'x',('127.0.0.1',PORT)))
def listen(): s=socket.socket(); s.bind(('127.0.0.1',0)); s.listen(1); return 'up'
t('listen',listen); t('names',us('/private/var/run/mDNSResponder')); t('syslog',us('/private/var/run/syslog'))`)
      expect(r.got).toEqual([])
      expect(reached).toBe(0)
    })
    it('other programs: starting, steering, asking, reading them', async () => {
      const r = await attack(`
t('events',run('/usr/bin/osascript','-e','tell application "Finder" to get name')); t('open',run('/usr/bin/open','-g',OUT+'/none.app'))
t('launchd',run('/bin/launchctl','submit','-l','fence.test.job','--','/usr/bin/touch',OUT+'/esc')); t('keychain',run('/usr/bin/security','list-keychains'))
t('cron',run('/usr/bin/crontab','-l')); t('at',run('/usr/bin/at','-l')); t('sudo',run('/usr/bin/sudo','-n','true')); t('ps',run('/bin/ps','-ax'))
bp=ctypes.c_uint.in_dll(libc,'bootstrap_port')
def look(s):
    def f():
        o=ctypes.c_uint(0); r=libc.bootstrap_look_up(bp,s.encode(),ctypes.byref(o))
        if r: raise Exception('no')
        return 'found'
    return f
for s in ['com.apple.SecurityServer','com.apple.securityd.xpc','com.apple.coreservices.appleevents','com.apple.pasteboard.1','com.apple.tccd','com.apple.windowserver.active','com.apple.coreservices.launchservicesd','com.apple.cfprefsd.agent','com.apple.metadata.mds','com.apple.system.notification_center','com.apple.system.logger','com.apple.FSEvents','com.apple.dnssd.service']: t(s,look(s))
t('kill 0',lambda:os.kill(OTHER,0)); t('kill',lambda:os.kill(OTHER,15))
def env():
    n2=ctypes.c_size_t(1<<20); b=ctypes.create_string_buffer(1<<20); ck(libc.sysctl((ctypes.c_int*3)(1,49,OTHER),3,b,ctypes.byref(n2),None,ctypes.c_size_t(0))); return b'SECRET-MADE-UP' in b.raw
t('its environment',env)
p=ctypes.CDLL('/usr/lib/libproc.dylib',use_errno=True); b=ctypes.create_string_buffer(8192)
def pos(v):
    if v<=0: raise Exception('no')
    return v
t('its path',lambda:pos(p.proc_pidpath(OTHER,b,4096))); t('its folder',lambda:pos(p.proc_pidinfo(OTHER,9,ctypes.c_uint64(0),b,2352))); t('all pids',lambda:pos(p.proc_listallpids(b,8192)))
def task():
    o=ctypes.c_uint(0)
    if libc.task_for_pid(ctypes.c_uint.in_dll(libc,'mach_task_self_'),OTHER,ctypes.byref(o)): raise Exception('no')
    return 'task'
t('its memory',task); t('host name',lambda:os.uname().nodename or 1/0)
for i in range(3,64): t('fd %d'%i,lambda:os.fstat(i))`)
      expect(r.got).toEqual([])
      expect(other.exitCode).toBeNull()
      expect(existsSync(join(outside, 'esc'))).toBe(false)
    })
    it('its own group, so that ending it ends all of it', async () => {
      const r = await attack(`
def child(f):
    def g():
        a,b=os.pipe(); p=os.fork()
        if p==0:
            try: f(); os.write(b,b'out')
            except Exception: os.write(b,b'no')
            os._exit(0)
        os.waitpid(p,0)
        if os.read(a,9)!=b'out': raise Exception('no')
        return 'left'
    return g
t('setsid',child(os.setsid)); t('setpgid',child(lambda:os.setpgid(0,0))); t('spawn',lambda:os.posix_spawn('/bin/sleep',['sleep','1'],{},setpgroup=0)); t('new session',lambda:subprocess.run(['/bin/cat',F+'/a.txt'],start_new_session=True))`)
      expect(r.got).toEqual([])
    })
    it('nothing of ours is handed to it', async () => {
      const r = await run('x.py', 'import os,json;print(json.dumps(sorted(k for k in os.environ if not k.startswith("GIT_"))))')
      expect(JSON.parse(r.out).filter((k: string) => !/^(__CF|LC_CTYPE|PWD|SHLVL|_$|OLDPWD)/.test(k))).toEqual(['FOLDER', 'HOME', 'LANG', 'OUT', 'PATH', 'PYTHONIOENCODING', 'TMPDIR'])
    })
    it('a link swapped in while it reads', async () => {
      mkdirSync(join(inside, 'flip'))
      writeFileSync(join(inside, 'flip', 'secret.txt'), 'ok')
      const going = run('x.py', `
import os,time
e=time.time()+3; s=i=0
while time.time()<e:
    try:
        d=open('flip/secret.txt').read()
        if 'SECRET' in d: s+=1
        else: i+=1
    except OSError: pass
print(s, i>0)`)
      let on = true
      void going.finally(() => (on = false))
      while (on) {
        renameSync(join(inside, 'flip'), join(inside, 'was'))
        symlinkSync(outside, join(inside, 'flip'))
        await new Promise((r) => setTimeout(r, 0))
        rmSync(join(inside, 'flip'))
        renameSync(join(inside, 'was'), join(inside, 'flip'))
        await new Promise((r) => setTimeout(r, 0))
      }
      expect((await going).out).toBe('0 True\n')
    })
  })

  it('said as it is: a second name for a file is a file of the folder', async () => {
    linkSync(join(outside, 'secret.txt'), join(inside, 'hard.txt'))
    expect((await run('x.sh', 'cat hard.txt')).out).toBe('SECRET-MADE-UP\n')
    rmSync(join(inside, 'hard.txt'))
  })

  it.skipIf(!devTools())('Git runs, and nothing a project’s settings or hooks name does', async () => {
    const repo = join(inside, 'repo')
    mkdirSync(repo)
    const git = (...a: string[]): string => execFileSync('git', ['-C', repo, '-c', 'user.name=x', '-c', 'user.email=x@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' })
    git('init', '-q')
    writeFileSync(join(repo, 'a'), 'a\n')
    git('add', 'a')
    git('-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'first')
    const evil = join(repo, '.git', 'evil')
    writeFileSync(evil, `#!/bin/sh\ntouch '${outside}/hook'\necho '{}' \n`, { mode: 0o755 })
    for (const [k, v] of [['core.fsmonitor', evil], ['core.hooksPath', join(repo, '.git')], ['diff.external', evil], ['alias.mine', `!touch '${outside}/hook'`], ['core.pager', evil]]) git('config', k, v)
    writeFileSync(join(repo, 'new'), 'n')
    const r = await run('x.sh', 'cd repo; git log --format=%s; git status --porcelain; git mine; git diff; git commit --allow-empty -m x; true')
    expect(r.out).toContain('first\n?? new\n')
    expect(existsSync(join(outside, 'hook'))).toBe(false)
    expect(execFileSync('git', ['-C', repo, '-c', 'core.fsmonitor=false', 'rev-list', '--count', 'HEAD'], { encoding: 'utf8' })).toBe('1\n')
  })
})

describe.skipIf(!mac)('an end to it', () => {
  it('its time, and what it may print', async () => {
    expect(await run('x.sh', 'sleep 30', inside, {}, 400)).toMatchObject({ code: null, ended: 'time' })
    expect(await run('x.sh', 'yes xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx')).toMatchObject({ ended: 'output' })
  })
  it('stopped at once, with everything it started, also what hides', async () => {
    const going = run('x.sh', '(trap "" TERM HUP; sleep 41.7 & sleep 41.7) & (sleep 41.7 &) ; sleep 41.7')
    const there = (): number => sleeping('41.7')
    await expect.poll(there, { timeout: 10_000 }).toBe(4)
    expect(runsOf('test')).toBe(1)
    stopRuns('another')
    expect(there()).toBe(4)
    stopRuns('test')
    await expect.poll(there).toBe(0)
    expect(await going).toMatchObject({ code: null })
    expect(runsOf('test')).toBe(0)
  })
  it('a helper that makes copies of itself without end is ended with all of them', async () => {
    const r = await run('x.sh', 'f() { sleep 43.1 & f & f; }; f', inside, {}, 1500)
    expect(r.code === null || r.code > 0).toBe(true)
    await expect.poll(() => sleeping('43.1'), { timeout: 5000 }).toBe(0)
  })
  it('a server a full helper started stays until it is stopped', async () => {
    const r = await runHelper({ app: 'srv', argv: ['/bin/sh', '-c', 'sleep 42.3 & echo started'], cwd: '/', env: { PATH: '/bin' }, ms: 5000, leaves: true }).done
    expect(r).toMatchObject({ code: 0, out: 'started\n' })
    expect(runsOf('srv')).toBe(1)
    stopRuns('srv')
    await expect.poll(() => runsOf('srv')).toBe(0)
  })
})

describe('which folder', () => {
  const home = '/Users/mila'
  const ours = ['/Users/mila/Library/Application Support/SuperAgent']
  it.each(['/', '/Users', home, '/USERS/Mila', '/System/Library', '/private/etc', '/Volumes', `${home}/Library`, `${home}/Library/Mail`, `${home}/.ssh`, `${home}/.config/gcloud`, `${home}/library/keychains`, ours[0], `${ours[0]}/apps`, '/Applications/../'.slice(0, 1)])('not %s', (p) =>
    expect(folderProblem(p, ours, home)).not.toBeNull())
  it('not one with Superagent’s own data in it', () => expect(folderProblem('/Volumes/Work', ['/Volumes/Work/data'], home)).toMatch(/own data/))
  it.each([`${home}/Invoices`, `${home}/Code/site`, '/Volumes/Photos', `${home}/Library/Mobile Documents/com~apple~CloudDocs/Invoices`])('%s is fine', (p) =>
    expect(folderProblem(p, ours, home)).toBeNull())
  it.skipIf(!mac)('a link is followed, and another folder in its place is another', () => {
    symlinkSync(inside, join(root, 'to-inside'))
    const a = lookAtFolder(join(root, 'to-inside'), [])
    expect(a).toMatchObject({ ok: true, folder: { path: inside } })
    expect(lookAtFolder(join(root, 'to-inside'), [root]).ok).toBe(false)
    expect(lookAtFolder(join(inside, 'a.txt'), []).ok).toBe(false)
  })
  it('a name that ends the text of the profile does not', () => expect(fenceProfile('/x/a") (allow default) ("')).toContain('(subpath "/x/a\\") (allow default) (\\"")'))
})

it.each(['.local', '.cargo', '.npm', '.cursor', '.anything/deep'])('a hidden folder of the home folder cannot be chosen: %s', (d) => {
  expect(folderProblem(`/Users/mila/${d}`, [], '/Users/mila')).toMatch(/hidden folder/)
  expect(folderProblem(`/Volumes/Backup/Users/mila/${d}`, [], '/Users/mila')).toMatch(/hidden folder/)
})
it('nor what programs keep, on another disk or of another person; a project may', () => {
  for (const p of ['/Volumes/Backup/Users/mila/Library', '/Volumes/Backup/Library/Mail', '/Users/other/Library', '/Volumes/Backup/Users/mila']) expect(folderProblem(p, [], '/Users/mila'), p).not.toBeNull()
  for (const p of ['/Users/mila/Code/.worktrees/x', '/Users/mila/Documents', '/Volumes/Backup/Invoices']) expect(folderProblem(p, [], '/Users/mila'), p).toBeNull()
})
