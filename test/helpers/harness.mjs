import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const CLI = fileURLToPath(new URL('../../bin/litcell-cli.mjs', import.meta.url))
export const ROOT = fileURLToPath(new URL('../..', import.meta.url))
export const DARWIN = process.platform === 'darwin'

const FAKE_CLAUDE = `#!${process.execPath}
const fs = require('fs')
const a = process.argv.slice(2)
fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify(a) + '\\n')
const sf = process.env.FAKE_CLAUDE_STORE
const st = fs.existsSync(sf) ? JSON.parse(fs.readFileSync(sf, 'utf8')) : {}
if (a[0] === 'mcp' && a[1] === 'get') {
  if (st[a[2]]) { console.log(a[2] + ':\\n  Scope: User config\\n  Type: http\\n  URL: ' + st[a[2]].url); process.exit(0) }
  console.error('No MCP server found with name: ' + a[2]); process.exit(1)
}
if (a[0] === 'mcp' && a[1] === 'add') {
  if (process.env.FAKE_CLAUDE_FAIL_ADD) { console.error('add failed: ' + a.join(' ')); process.exit(1) }
  const i = a.indexOf('--scope'); st[a[i + 2]] = { url: a[i + 3], args: a }
  fs.writeFileSync(sf, JSON.stringify(st)); process.exit(0)
}
if (a[0] === 'mcp' && a[1] === 'remove') { delete st[a[2]]; fs.writeFileSync(sf, JSON.stringify(st)); process.exit(0) }
process.exit(0)
`

/** 临时 HOME 加假工具。 */
export function setupHome(o = {}) {
  const o2 = { claude: true, codex: true, cursor: true, desktop: DARWIN, nodeOnPath: false, ...o }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'litcell-test-'))
  const home = path.join(root, 'home'), bin = path.join(root, 'bin')
  fs.mkdirSync(home); fs.mkdirSync(bin)
  const h = { root, home, bin, log: path.join(root, 'claude.log'), store: path.join(root, 'claude-store.json') }
  fs.writeFileSync(h.log, '')
  if (o2.claude) { fs.writeFileSync(path.join(bin, 'claude'), FAKE_CLAUDE, { mode: 0o755 }) }
  if (o2.nodeOnPath) fs.symlinkSync(process.execPath, path.join(bin, 'node'))
  if (o2.codex) fs.mkdirSync(path.join(home, '.codex'))
  if (o2.cursor) fs.mkdirSync(path.join(home, '.cursor'))
  h.desktopDir = path.join(home, 'Library', 'Application Support', 'Claude')
  h.desktopCfg = path.join(h.desktopDir, 'claude_desktop_config.json')
  if (o2.desktop) fs.mkdirSync(h.desktopDir, { recursive: true })
  h.codexCfg = path.join(home, '.codex', 'config.toml')
  h.cursorCfg = path.join(home, '.cursor', 'mcp.json')
  h.state = path.join(home, '.litcell', 'state.json')
  h.claudeCalls = () => fs.readFileSync(h.log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  h.cleanup = () => fs.rmSync(root, { recursive: true, force: true })
  return h
}

export function runCli(h, args, o = {}) {
  const env = { HOME: h.home, PATH: `${h.bin}:/usr/bin:/bin`, FAKE_CLAUDE_LOG: h.log, FAKE_CLAUDE_STORE: h.store, LITCELL_POLL_INTERVAL_MS: '40', LITCELL_VERIFY_RETRY_MS: '30', ...o.env }
  const child = spawn(process.execPath, [CLI, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] })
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
