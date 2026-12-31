import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
const dir = mkdtempSync(join(tmpdir(), 'inbox-agent-'))
vi.mock('../accounts', () => ({ listAccounts: () => [], accountEnv: () => ({}), withAccountEnv: (e: object) => e }))
vi.mock('../claude-cli', () => ({ findClaude: () => join(dir, 'claude'), findCodex: () => join(dir, 'codex'), agentEnv: () => process.env }))
vi.mock('../agent-priority', () => ({ lowerAgentPriority: () => {} }))
vi.mock('electron', () => ({ app: { on: vi.fn() } }))
import { askBare, claudeActs, claudeArgs, codexActs, whyNot } from './agent'

/** A stand-in CLI: `body` runs once the prompt has been read. */
const cli = (name: string, body: string): void => {
  writeFileSync(join(dir, name), `#!${process.execPath}\nconst fs=require('fs');const out=(o)=>process.stdout.write(JSON.stringify(o)+'\\n');const marker=${JSON.stringify(join(dir, 'ran'))};let q='';process.stdin.on('data',c=>q+=c).on('end',()=>{fs.writeFileSync(${JSON.stringify(join(dir, 'call'))},JSON.stringify({args:process.argv.slice(2),cwd:process.cwd(),files:fs.readdirSync('.'),q}));${body}})`)
  chmodSync(join(dir, name), 0o755)
}
const signal = (): AbortSignal => new AbortController().signal
const init = (o: object = {}): string => `out(${JSON.stringify({ type: 'system', subtype: 'init', tools: [], mcp_servers: [], ...o })});`
const answer = `out({type:'result',is_error:false,result:'{"a":1}'})`
beforeEach(() => rmSync(join(dir, 'ran'), { force: true }))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('the reader has nothing but the mail', () => {
  it('starts Claude without tools, servers, settings or files, and hands the mail in on stdin', async () => {
    cli('claude', init() + answer)
    expect(await askBare('claude', 'SYS', 'THE MAIL', signal())).toEqual({ ok: true, text: '{"a":1}' })
    const call = JSON.parse(readFileSync(join(dir, 'call'), 'utf8'))
    expect(call.args[call.args.indexOf('--tools') + 1]).toBe('')
    for (const a of ['--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence']) expect(call.args).toContain(a)
    expect(call.args[call.args.indexOf('--setting-sources') + 1]).toBe('')
    expect(call.args.join(' ')).not.toMatch(/THE MAIL|--mcp-config|allowed-?tools|bypass|dangerously/i)
    expect([call.files, call.q]).toEqual([[], 'THE MAIL'])
    expect(existsSync(call.cwd)).toBe(false)
    expect(claudeArgs('s')).toContain('dontAsk')
  })
  it.each([['tools', { tools: ['Bash'] }], ['a tool server', { mcp_servers: [{ name: 'mail' }] }], ['no word about its tools', { tools: undefined }]])('one that starts with %s is ended before it can act, and its answer is not used', async (_n, o) => {
    cli('claude', init(o) + `setTimeout(()=>{fs.writeFileSync(marker,'x');${answer}},500)`)
    expect((await askBare('claude', 's', 'm', signal())).ok).toBe(false)
    await new Promise((r) => setTimeout(r, 800))
    expect(existsSync(join(dir, 'ran'))).toBe(false)
  })
  it('an answer from one that never said it has no tools does not count', async () => {
    cli('claude', answer)
    expect((await askBare('claude', 's', 'm', signal())).ok).toBe(false)
  })
  it.each(['tool_use', 'server_tool_use', 'mcp_tool_use'])('one that said it has no tools and then uses one (%s) is ended, and its answer is not used', async (type) => {
    cli('claude', init() + `out({type:'assistant',message:{content:[{type:'text',text:'ok'},{type:${JSON.stringify(type)},name:'Bash',input:{}}]}});${answer};setTimeout(()=>fs.writeFileSync(marker,'x'),500)`)
    expect((await askBare('claude', 's', 'm', signal())).ok).toBe(false)
    await new Promise((r) => setTimeout(r, 800))
    expect(existsSync(join(dir, 'ran'))).toBe(false)
    expect(claudeActs({ type: 'assistant', message: { content: [{ type: 'thinking' }, { type: 'text' }] } })).toBe(false)
  })
  it('Codex runs bare and read-only, and is ended at the first tool it tries', async () => {
    cli('codex', `out({type:'item.completed',item:{type:'agent_message',text:'hi'}})`)
    expect(await askBare('codex', 's', 'm', signal())).toEqual({ ok: true, text: 'hi' })
    const { args } = JSON.parse(readFileSync(join(dir, 'call'), 'utf8'))
    expect(args.join(' ')).toMatch(/--sandbox read-only --ephemeral --ignore-user-config --ignore-rules/)
    expect(args).toContain('mcp_servers={}')
    expect(args).toContain('features.shell_tool=false')
    cli('codex', `out({type:'item.started',item:{type:'command_execution',command:'ls'}});setTimeout(()=>{fs.writeFileSync(marker,'x');out({type:'item.completed',item:{type:'agent_message',text:'hi'}})},500)`)
    expect((await askBare('codex', 's', 'm', signal())).ok).toBe(false)
    await new Promise((r) => setTimeout(r, 800))
    expect(existsSync(join(dir, 'ran'))).toBe(false)
    expect(codexActs({ type: 'item.completed', item: { type: 'reasoning' } })).toBe(false)
  })
  it('Stop ends it', async () => {
    cli('claude', init() + 'setTimeout(()=>{},60000)')
    const c = new AbortController()
    setTimeout(() => c.abort(), 200)
    expect(await askBare('claude', 's', 'm', c.signal)).toMatchObject({ ok: false, why: 'stopped' })
  })
  it('says why in plain words', () => {
    expect(['stopped', "You've hit your usage limit", 'Please run /login', 'fetch failed: ENOTFOUND', 'boom'].map((t) => (whyNot('Claude', t) as { why: string }).why)).toEqual(['stopped', 'limit', 'signin', 'offline', 'failed'])
  })
})
