import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { validateUrl, resolveUrl } from '../lib/url.mjs'
import { connectCode, genToken, hashToken, TOKEN_RE } from '../lib/code.mjs'
import { makeCtx, paths } from '../lib/env.mjs'
import { LEGACY } from '../lib/names.mjs'
import { winAclCommands, protect } from '../lib/proc.mjs'
import { scanCodex, findCodexBlock } from '../lib/writers.mjs'
import { findClaude } from '../lib/detect.mjs'
import { startAgent } from './helpers/fake-agent.mjs'
import { ROOT } from './helpers/harness.mjs'

const TSNET = '.ts' + '.net'

test('Windows 分支：新旧名的令牌目录、本地目录路径不同（只测分支，不实机）', () => {
  const base = { platform: 'win32', home: 'C:\\Users\\u', env: { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, nodeMajor: 20, out() {}, err() {} }
  const n = paths(makeCtx(base)), l = paths({ ...makeCtx(base), prof: LEGACY })
  assert.equal(n.tokensDir, 'C:\\Users\\u\\AppData\\Local\\haki\\tokens'); assert.equal(n.winLocal, 'C:\\Users\\u\\AppData\\Local\\haki')
  assert.equal(l.tokensDir, 'C:\\Users\\u\\AppData\\Local\\litcell\\tokens'); assert.equal(l.winLocal, 'C:\\Users\\u\\AppData\\Local\\litcell')
  assert.equal(n.stateFile, 'C:\\Users\\u\\.haki\\state.json'); assert.equal(l.stateFile, 'C:\\Users\\u\\.litcell\\state.json')
  assert.equal(n.claudeSkills, 'C:\\Users\\u\\.claude\\skills\\haki'); assert.equal(l.codexSkills, 'C:\\Users\\u\\.codex\\skills\\litcell')
})

test('resolveUrl：--url 优先；终端里问一句；非终端用默认', async () => {
  assert.equal((await resolveUrl({ flag: `https://a.n${TSNET}/`, isTTY: true, ask: async () => 'x' })).url, `https://a.n${TSNET}`)
  let asked = ''
  const r = await resolveUrl({ isTTY: true, ask: async (q) => { asked = q; return '' } })
  assert.equal(r.url, 'http://127.0.0.1:3000'); assert.match(asked, /智能体地址（直接回车用 http:\/\/127\.0\.0\.1:3000）：/)
  assert.equal((await resolveUrl({ isTTY: true, ask: async () => 'http://10.0.0.1:3000' })).ok, false)
  assert.equal((await resolveUrl({ isTTY: false })).url, 'http://127.0.0.1:3000')
})

test('validateUrl 细节', () => {
  assert.equal(validateUrl('http://127.0.0.1:3000/').url, 'http://127.0.0.1:3000')
  assert.equal(validateUrl('http://u:p@127.0.0.1').ok, false)
  assert.equal(validateUrl(`https://a.n${TSNET}/x?y=1`).ok, false)
  assert.equal(validateUrl('http://localhost.evil.example').ok, false)
  assert.equal(validateUrl('').ok, false)
})

test('核对码算法与令牌格式', () => {
  const nonce = 'a'.repeat(32), hs = ['b'.repeat(64), 'a'.repeat(64)]
  const d = createHash('sha256').update(nonce + 'a'.repeat(64) + 'b'.repeat(64)).digest()
  const want = String(BigInt('0x' + d.subarray(0, 4).toString('hex')) % 1000000n).padStart(6, '0')
  assert.equal(connectCode(nonce, hs), want); assert.equal(connectCode(nonce, [...hs].reverse()), want)
  assert.match(connectCode('0'.repeat(32), ['0'.repeat(64)]), /^\d{6}$/)
  const t = genToken(); assert.match(t, TOKEN_RE); assert.notEqual(t, genToken())
  assert.match(hashToken(t), /^[0-9a-f]{64}$/)
})

test('Windows 路径分支（打桩 platform）', () => {
  const env = { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local', APPDATA: 'C:\\Users\\u\\AppData\\Roaming', USERPROFILE: 'C:\\Users\\u' }
  const ctx = makeCtx({ platform: 'win32', env, home: 'C:\\Users\\u' })
  const p = paths(ctx)
  assert.equal(p.tokensDir, 'C:\\Users\\u\\AppData\\Local\\haki\\tokens')
  assert.equal(p.stateFile, 'C:\\Users\\u\\.haki\\state.json')
  assert.equal(p.desktopConfig, 'C:\\Users\\u\\AppData\\Roaming\\Claude\\claude_desktop_config.json')
  assert.equal(p.codexConfig, 'C:\\Users\\u\\.codex\\config.toml')
  assert.deepEqual(winAclCommands('S-1-5-21-1', 'D', true)[0][1], ['D', '/inheritance:r', '/grant:r', '*S-1-5-21-1:(OI)(CI)F'])
  assert.deepEqual(winAclCommands('S-1-5-21-1', 'F', false)[0][1], ['F', '/inheritance:r', '/grant:r', '*S-1-5-21-1:F'])
  const calls = []
  const fake = (c, bin, args) => { calls.push([bin, args]); return { code: 0, stdout: bin === 'whoami' ? '"u\\x","S-1-5-21-9"\r\n' : '', stderr: '' } }
  protect(ctx, 'C:\\t\\a.token', false, fake)
  assert.equal(calls[0][0], 'whoami'); assert.equal(calls[1][0], 'icacls'); assert.match(calls[1][1][3], /S-1-5-21-9:F$/)
  assert.equal(findClaude(makeCtx({ platform: 'win32', env: { ...env, PATH: '' }, home: 'C:\\no\\such' })), null)
})

test('Codex 扫描：别的写法和没闭合的字符串', () => {
  assert.equal(scanCodex('[mcp_servers.other]\nurl = "x"\n').foreign, false)
  assert.equal(scanCodex('[mcp_servers."haki"]\n').foreign, true)
  assert.equal(scanCodex("[ mcp_servers . 'haki' ]\n").foreign, true)
  assert.equal(scanCodex('a = \'\'\'\n[mcp_servers.haki]\n\'\'\'\n').foreign, false) // 在多行字符串里面，不算
  assert.equal(scanCodex("a = '''\nx\n").unclosed, true)
  assert.equal(findCodexBlock('x\n# >>> haki-cli begin\n').state, 'broken')
})

test('connect.mjs：转发、非 2xx 回 JSON-RPC 错误、超时', async (t) => {
  const a = await startAgent({ approveOnCreate: true })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'haki-cm-'))
  t.after(async () => { await a.close(); fs.rmSync(dir, { recursive: true, force: true }) })
  const tok = genToken(); a.active.add(hashToken(tok))
  const tf = path.join(dir, 't'); fs.writeFileSync(tf, tok)
  const hang = http.createServer(() => {}); await new Promise((r) => hang.listen(0, '127.0.0.1', r)); t.after(() => { hang.closeAllConnections(); hang.close() })
  const call = (url, lines, extra = {}) => new Promise((res) => {
    const c = spawn(process.execPath, [path.join(ROOT, 'assets', 'connect.mjs')], { env: { HAKI_URL: url, HAKI_TOKEN_FILE: tf, ...extra }, stdio: ['pipe', 'pipe', 'inherit'] })
    let out = ''; c.stdout.on('data', (d) => (out += d)); c.on('close', () => res(out.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))))
    c.stdin.end(lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  })
  let r = await call(a.url + '/mcp', [{ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { jsonrpc: '2.0', method: 'notifications/initialized' }])
  assert.equal(r.length, 1); assert.equal(r[0].result.tools.length, 3)
  a.mcpFails = 1
  r = await call(a.url + '/mcp', [{ jsonrpc: '2.0', id: 7, method: 'tools/list' }])
  assert.equal(r[0].id, 7); assert.match(r[0].error.message, /HTTP 503/)
  r = await call(`http://127.0.0.1:${hang.address().port}/mcp`, [{ jsonrpc: '2.0', id: 9, method: 'ping' }], { HAKI_TIMEOUT_MS: '200' })
  assert.equal(r[0].id, 9); assert.match(r[0].error.message, /超时/)
  assert.equal(JSON.stringify(r).includes(tok), false)
})
