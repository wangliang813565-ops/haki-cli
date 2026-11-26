import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import './net-guard.mjs'
export { allowOrigin } from './net-guard.mjs'

export const GUARD = fileURLToPath(new URL('./net-guard.mjs', import.meta.url))
export const CLI = fileURLToPath(new URL('../../bin/haki-cli.mjs', import.meta.url))
export const ROOT = fileURLToPath(new URL('../..', import.meta.url))
export const DARWIN = process.platform === 'darwin'

const FAKE_CLAUDE = `#!${process.execPath}
const fs = require('fs')
const a = process.argv.slice(2)
fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify(a) + '\\n')
const sf = process.env.FAKE_CLAUDE_STORE
const st = fs.existsSync(sf) ? JSON.parse(fs.readFileSync(sf, 'utf8')) : {}
const mirror = () => { if (process.env.FAKE_CLAUDE_MIRROR) { const f = process.env.HOME + '/.claude.json'; let j = {}; try { j = JSON.parse(fs.readFileSync(f, 'utf8')) } catch {} j.mcpServers = Object.fromEntries(Object.entries(st).map(([k, v]) => [k, { type: 'http', url: v.url }])); fs.writeFileSync(f, JSON.stringify(j)) } }
if (a[0] === 'mcp' && a[1] === 'get') {
  if (process.env.FAKE_CLAUDE_HANG) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000)
  if (st[a[2]]) { console.log(a[2] + ':\\n  Scope: User config\\n  Type: http\\n  URL: ' + st[a[2]].url); process.exit(0) }
  console.error('No MCP server found with name: ' + a[2]); process.exit(1)
}
if (a[0] === 'mcp' && a[1] === 'add') {
  if (process.env.FAKE_CLAUDE_FAIL_ADD) { console.error('add failed: ' + a.join(' ')); process.exit(1) }
  const i = a.indexOf('--scope'); st[a[i + 2]] = { url: a[i + 3], args: a }
  fs.writeFileSync(sf, JSON.stringify(st)); mirror(); process.exit(0)
}
if (a[0] === 'mcp' && a[1] === 'remove') { delete st[a[2]]; fs.writeFileSync(sf, JSON.stringify(st)); mirror(); process.exit(0) }
process.exit(0)
`

/** 临时 HOME 加假工具。 */
export function setupHome(o = {}) {
  const o2 = { claude: true, codex: true, cursor: true, desktop: DARWIN, nodeOnPath: false, ...o }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'haki-test-'))
  const home = path.join(root, 'home'), bin = path.join(root, 'bin')
  fs.mkdirSync(home); fs.mkdirSync(bin)
  const h = { root, home, bin, log: path.join(root, 'claude.log'), store: path.join(root, 'claude-store.json') }
  fs.writeFileSync(h.log, '')
  // 临时目录的上层如果有 package.json（type: module），无扩展名脚本会被当成 ESM，所以在 bin 里放一个 commonjs 声明
  fs.writeFileSync(path.join(bin, 'package.json'), '{"type":"commonjs"}\n')
  if (o2.claude) { fs.writeFileSync(path.join(bin, 'claude'), FAKE_CLAUDE, { mode: 0o755 }) }
  if (o2.nodeOnPath) fs.symlinkSync(process.execPath, path.join(bin, 'node'))
  if (o2.codex) fs.mkdirSync(path.join(home, '.codex'))
  if (o2.cursor) fs.mkdirSync(path.join(home, '.cursor'))
  h.desktopDir = path.join(home, 'Library', 'Application Support', 'Claude')
  h.desktopCfg = path.join(h.desktopDir, 'claude_desktop_config.json')
  if (o2.desktop) fs.mkdirSync(h.desktopDir, { recursive: true })
  h.codexCfg = path.join(home, '.codex', 'config.toml')
  h.cursorCfg = path.join(home, '.cursor', 'mcp.json')
  h.state = path.join(home, '.haki', 'state.json')
  h.legacyDir = path.join(home, '.litcell')
  h.legacyState = path.join(h.legacyDir, 'state.json')
  h.claudeCalls = () => fs.readFileSync(h.log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  h.cleanup = () => fs.rmSync(root, { recursive: true, force: true })
  return h
}

export function runCli(h, args, o = {}) {
  const env = { HOME: h.home, PATH: `${h.bin}:/usr/bin:/bin`, FAKE_CLAUDE_LOG: h.log, FAKE_CLAUDE_STORE: h.store, HAKI_POLL_INTERVAL_MS: '40', HAKI_VERIFY_RETRY_MS: '30', HAKI_TEST: '1', HAKI_TEST_ALLOWED_ORIGINS: process.env.HAKI_TEST_ALLOWED_ORIGINS || '', NODE_OPTIONS: `--import ${pathToFileURL(GUARD).href}`, ...o.env }
  const child = spawn(process.execPath, [o.cli || CLI, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] })
  let out = ''
  const waiters = []
  const onData = (d) => { out += d; for (const w of [...waiters]) if (w.re.test(out)) { waiters.splice(waiters.indexOf(w), 1); w.res() } }
  child.stdout.on('data', onData); child.stderr.on('data', onData)
  if (o.stdin !== undefined) child.stdin.end(o.stdin); else child.stdin.end()
  const done = new Promise((res) => child.on('close', (code, sig) => res({ code, sig, out })))
  done.child = child
  done.waitFor = (re) => new Promise((res) => { if (re.test(out)) res(); else waiters.push({ re, res }) })
  return done
}

export const rd = (f) => fs.readFileSync(f, 'utf8')
export const exists = (f) => fs.existsSync(f)
export const mode = (f) => fs.statSync(f).mode & 0o777

// ---------------------------------------------------------------- 旧版（v0.1.1）相关
let legacyDir
/** 用 git archive 取出 v0.1.1 的真代码（解到临时目录，每个进程只取一次）；没有 git 标签返回 null。 */
export function legacyCliPath() {
  if (legacyDir !== undefined) return legacyDir ? path.join(legacyDir, 'bin', 'litcell-cli.mjs') : null
  legacyDir = null
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'haki-legacy-src-'))
    const a = spawnSync('git', ['-C', ROOT, 'archive', 'v0.1.1'], { maxBuffer: 64 * 1024 * 1024 })
    if (a.status !== 0) return null
    const x = spawnSync('tar', ['-x', '-C', dir], { input: a.stdout })
    if (x.status !== 0) return null
    legacyDir = dir
  } catch { return null }
  return path.join(legacyDir, 'bin', 'litcell-cli.mjs')
}

export const runLegacy = (h, args, o = {}) => runCli(h, args, { ...o, cli: legacyCliPath(), env: { LITCELL_POLL_INTERVAL_MS: '40', LITCELL_VERIFY_RETRY_MS: '30', ...o.env } })

export const sha = (b) => createHash('sha256').update(b).digest('hex')

/** 整棵目录的快照：相对路径到 {类型, 权限, 内容哈希}。用来比较“改前改后逐字一致”。 */
export function snapshot(dir, extra = []) {
  const out = {}
  const walk = (d, rel) => {
    for (const n of fs.readdirSync(d).sort()) {
      const f = path.join(d, n), r = rel ? rel + '/' + n : n
      const st = fs.lstatSync(f)
      if (st.isDirectory()) { out[r + '/'] = { mode: st.mode & 0o777 }; walk(f, r) } else out[r] = { mode: st.mode & 0o777, sha: sha(fs.readFileSync(f)) }
    }
  }
  walk(dir, '')
  for (const f of extra) if (fs.existsSync(f)) out['@' + path.basename(f)] = { sha: sha(fs.readFileSync(f)) }
  return out
}

const FIXTURE = fileURLToPath(new URL('../fixtures/legacy-v0.1.1', import.meta.url))
export const FAKE_TOKEN = (tool) => 'mat' + '_' + (tool.replace(/[^a-z]/g, '') + 'X'.repeat(48)).slice(0, 48)
const CFG_OF = (h) => ({ codex: h.codexCfg, cursor: h.cursorCfg, 'claude-desktop': h.desktopCfg })

/**
 * 把仓库里的 v0.1.1 装完后快照（假地址、假令牌占位）还原到临时家目录，并让假智能体认这几个令牌。
 * 返回各工具的令牌。占位：@@URL@@ @@HOME@@ @@NODE@@ @@TOKEN_<工具>@@ @@AFTER@@（orig 里的 afterHash 按还原出来的配置文件现算）。
 */
export function materializeLegacy(h, a) {
  const tools = ['claude-code', 'codex', 'cursor'].concat(DARWIN ? ['claude-desktop'] : [])
  const walk = (d, rel = '') => fs.readdirSync(d).flatMap((n) => (fs.statSync(path.join(d, n)).isDirectory() ? walk(path.join(d, n), rel + n + '/') : [rel + n]))
  const tok = {}
  for (const t of tools) { tok[t] = FAKE_TOKEN(t); a.allowToken(tok[t]) }
  const fill = (text) => {
    let o = text.split('@@URL@@').join(a.url).split('@@HOME@@').join(h.home).split('@@NODE@@').join(process.execPath)
    for (const t of tools) o = o.split(`@@TOKEN_${t}@@`).join(tok[t])
    return o
  }
  const put = (rel, dest) => { fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, fill(fs.readFileSync(path.join(FIXTURE, rel), 'utf8'))) }
  const origs = []
  for (const rel of walk(FIXTURE)) {
    if (rel === 'claude-store.json') { if (tools.includes('claude-code')) put(rel, h.store); continue }
    if (rel.startsWith('desktop/') && !tools.includes('claude-desktop')) continue
    const dest = rel.startsWith('desktop/') ? path.join(h.desktopDir, rel.slice(8)) : path.join(h.home, rel)
    if (rel.startsWith('.litcell/orig/')) { origs.push([rel, dest]); continue }
    put(rel, dest)
  }
  for (const [rel, dest] of origs) {
    const tool = path.basename(rel, '.json')
    if (!tools.includes(tool)) continue
    const j = JSON.parse(fs.readFileSync(path.join(FIXTURE, rel), 'utf8'))
    j.afterHash = sha(fs.readFileSync(CFG_OF(h)[tool]))
    fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, JSON.stringify(j), { mode: 0o600 })
  }
  // 状态里没有的工具不要留在记录里
  const st = JSON.parse(fs.readFileSync(h.legacyState, 'utf8'))
  st.tools = st.tools.filter((t) => tools.includes(t.tool))
  fs.writeFileSync(h.legacyState, JSON.stringify(st, null, 2) + '\n', { mode: 0o600 })
  fs.chmodSync(h.legacyDir, 0o700); fs.chmodSync(path.join(h.legacyDir, 'tokens'), 0o700)
  for (const t of tools) fs.chmodSync(path.join(h.legacyDir, 'tokens', t + '.token'), 0o600)
  for (const f of [h.codexCfg, h.cursorCfg]) fs.chmodSync(f, 0o600)
  return tok
}
