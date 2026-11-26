// 第二轮审查（2f5cd16）逐条补的测试：r1 到 r11 的复现场景，以及“低”档里能修的几条。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { startAgent } from './helpers/fake-agent.mjs'
import { startProxy } from './helpers/proxy.mjs'
import { allowOrigin, setupHome, runCli, rd, exists, mode, DARWIN, ROOT } from './helpers/harness.mjs'
import { makeCtx } from '../lib/env.mjs'
import { WRITERS, scanCodex } from '../lib/writers.mjs'
import { acquireLock } from '../lib/state.mjs'
import { readState } from '../lib/state.mjs'
import { displayWidth, clean } from '../lib/text.mjs'
import { VERSION, NPX, NPX_GIT } from '../lib/version.mjs'

const BRAND = 'mu' + 'se' // 拆开写，避免泄漏自查误报
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const tok = (h, tool) => rd(path.join(h.home, '.haki', 'tokens', tool + '.token')).trim()
async function env(t, o = {}, ao = {}) {
  const h = setupHome(o), a = await startAgent(ao)
  t.after(async () => { await a.close(); h.cleanup() })
  return { h, a }
}
const cursorHas = (h) => exists(h.cursorCfg) && !!JSON.parse(rd(h.cursorCfg)).mcpServers?.haki
const codexHas = (h) => exists(h.codexCfg) && rd(h.codexCfg).includes('haki-cli begin')

// ---------------------------------------------------------------- r1 到 r3：已接入后 --force
test('r1 已接入后 --force 等批超时：旧令牌和配置原样保留，之后 uninstall 全部吊销、删配置', async (t) => {
  const { h, a } = await env(t, {}, { approveOnCreate: true })
  let r = await runCli(h, ['install', '--url', a.url, '--only', 'codex,cursor'])
  assert.equal(r.code, 0, r.out)
  const oldCodex = tok(h, 'codex')
  a.opts.approveOnCreate = false
  r = await runCli(h, ['install', '--url', a.url, '--only', 'codex,cursor', '--force', '--wait', '0.1'])
  assert.equal(r.code, 0, r.out)
  const st = JSON.parse(rd(h.state))
  assert.equal(st.status, 'pending'); assert.equal(st.prev.status, 'done')
  assert.equal(tok(h, 'codex'), oldCodex, '正式令牌文件没被删')
  assert.ok(rd(h.codexCfg).includes(oldCodex)); assert.equal(a.active.size, 2)
  r = await runCli(h, ['uninstall'])
  assert.equal(r.code, 0, r.out)
  assert.equal(a.active.size, 0); assert.equal(a.disconnects, 2); assert.equal(a.withdraws.length, 1)
  assert.equal(codexHas(h), false); assert.equal(cursorHas(h), false)
  assert.equal(exists(path.join(h.home, '.haki')), false)
})

test('r1b --force 批准后：旧令牌吊销、新令牌生效，服务端只剩新的', async (t) => {
  const { h, a } = await env(t, {}, { approveOnCreate: true })
  await runCli(h, ['install', '--url', a.url, '--only', 'codex,cursor'])
  const oldCodex = tok(h, 'codex')
  const r = await runCli(h, ['install', '--url', a.url, '--only', 'codex,cursor', '--force'])
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /旧令牌 .* 已吊销/)
  assert.equal(a.active.size, 2); assert.notEqual(tok(h, 'codex'), oldCodex)
  assert.equal(rd(h.codexCfg).includes(oldCodex), false)
  assert.equal(JSON.parse(rd(h.state)).prev, undefined)
  assert.equal(fs.readdirSync(path.join(h.home, '.haki', 'tokens')).sort().join(), 'codex.token,cursor.token')
})

for (const verdict of ['denied', 'expired']) {
  test(`r2 --force 的新申请${verdict}：旧接入原样保留可用，记录回到已完成`, async (t) => {
    const { h, a } = await env(t, {}, { approveOnCreate: true })
    await runCli(h, ['install', '--url', a.url, '--only', 'codex,cursor'])
    a.opts.approveOnCreate = false; a.opts.decideOnCreate = verdict
    const r = await runCli(h, ['install', '--url', a.url, '--only', 'codex,cursor', '--force'])
    assert.equal(r.code, 1, r.out)
    assert.equal(JSON.parse(rd(h.state)).status, 'done')
    assert.ok(exists(path.join(h.home, '.haki', 'tokens', 'codex.token')))
    assert.equal(a.active.size, 2)
    const s = await runCli(h, ['status'])
    assert.equal(s.code, 0, s.out)
    const u = await runCli(h, ['uninstall'])
    assert.equal(u.code, 0, u.out); assert.equal(a.active.size, 0); assert.equal(codexHas(h), false)
  })
}

test('r3 --force --only 换了工具集：不在新集合里的旧工具吊销并删配置', async (t) => {
  const { h, a } = await env(t, {}, { approveOnCreate: true })
  let r = await runCli(h, ['install', '--url', a.url, '--only', 'claude-code,codex,cursor'])
  assert.equal(r.code, 0, r.out)
  r = await runCli(h, ['install', '--url', a.url, '--only', 'codex', '--force'])
  assert.equal(r.code, 0, r.out)
  assert.equal(a.active.size, 1)
  assert.equal(cursorHas(h), false)
  assert.equal(exists(h.store) && !!JSON.parse(rd(h.store)).haki, false)
  assert.deepEqual(JSON.parse(rd(h.state)).tools.map((x) => x.tool), ['codex'])
})

test('--force 的新申请写配置失败时，原来的接入保留', async (t) => {
  const { h, a } = await env(t, {}, { approveOnCreate: true })
  await runCli(h, ['install', '--url', a.url, '--only', 'cursor'])
  const oldTok = tok(h, 'cursor')
  // 新申请批准后，Cursor 配置被人换成了别人的同名项：新的写不进去
  fs.writeFileSync(h.cursorCfg, JSON.stringify({ mcpServers: { haki: { url: 'https://other.example/mcp' } } }))
  const r = await runCli(h, ['install', '--url', a.url, '--only', 'cursor', '--force'])
  assert.equal(r.code, 1, r.out)
  assert.equal(a.active.size, 1, '新令牌已吊销，旧令牌没动')
  assert.equal(tok(h, 'cursor'), oldTok)
  assert.equal(JSON.parse(rd(h.state)).status, 'done')
})

// ---------------------------------------------------------------- r4：写配置时 Ctrl-C
test('r4 批准后写配置、连通检查时 Ctrl-C：记录和令牌保留，重跑 install 接着做完', async (t) => {
  const { h, a } = await env(t, {}, { approveOnCreate: true })
  const p = await startProxy(a.url, (m, u) => (u === '/mcp' ? { delay: 1500 } : null))
  t.after(() => p.close())
  const c = runCli(h, ['install', '--url', p.url, '--only', 'codex,cursor'])
  await c.waitFor(/已接入 Cursor/)
  await sleep(200)
  c.child.kill('SIGINT')
  const r = await c
  assert.equal(r.code, 130)
  assert.match(r.out, /已经批准.*重跑 install/)
  assert.ok(exists(h.state)); assert.ok(codexHas(h) && cursorHas(h)); assert.equal(a.active.size, 2)
  assert.ok(exists(path.join(h.home, '.haki', 'tokens', 'codex.token')))
  const r2 = await runCli(h, ['install', '--only', 'codex,cursor'])
  assert.equal(r2.code, 0, r2.out); assert.equal(JSON.parse(rd(h.state)).status, 'done')
})

test('r4b 撤回收到 409 且服务端是已批准：保留记录，不当成可以删', async (t) => {
  const { h, a } = await env(t, {}, { decideOnCreate: null })
  const p = await startProxy(a.url, (m, u) => (m === 'GET' && /\/api\/ai\/connect\/C/.test(u) ? { delay: 400 } : null))
  t.after(() => p.close())
  const c = runCli(h, ['install', '--url', p.url, '--only', 'codex', '--wait', '30'])
  await c.waitFor(/核对码/)
  a.approveAll() // 主人在 Ctrl-C 前一刻批准
  c.child.kill('SIGINT')
  const r = await c
  assert.equal(r.code, 130)
  assert.match(r.out, /已经被主人批准/)
  assert.equal(JSON.parse(rd(h.state)).status, 'approved')
  assert.ok(exists(path.join(h.home, '.haki', 'tokens', 'codex.pending')) || exists(path.join(h.home, '.haki', 'tokens', 'codex.token')))
})

// ---------------------------------------------------------------- r5：写配置途中被杀
test('r5 写配置中途被杀（记录停在 approved）：uninstall 吊销令牌、删两份配置', async (t) => {
  const { h, a } = await env(t, {}, { approveOnCreate: true })
  const p = await startProxy(a.url, (m, u) => (u === '/mcp' ? { delay: 3000 } : null))
  t.after(() => p.close())
  const c = runCli(h, ['install', '--url', p.url, '--only', 'codex,cursor'])
  await c.waitFor(/已接入 Cursor/)
  c.child.kill('SIGKILL')
  await c
  const st = JSON.parse(rd(h.state))
  assert.equal(st.status, 'approved')
  const u = await runCli(h, ['uninstall'])
  assert.equal(u.code, 0, u.out)
  assert.equal(a.active.size, 0); assert.equal(codexHas(h), false); assert.equal(cursorHas(h), false)
  assert.equal(exists(path.join(h.home, '.haki')), false)
})

test('r5b 只有部分工具写完、其余没有结果的记录：能认出的都清理', async (t) => {
  const { h, a } = await env(t, {}, { approveOnCreate: true })
  await runCli(h, ['install', '--url', a.url, '--only', 'codex,cursor'])
  const st = JSON.parse(rd(h.state))
  st.status = 'approved'; for (const x of st.tools) delete x.result
  fs.writeFileSync(h.state, JSON.stringify(st))
  const u = await runCli(h, ['uninstall'])
  assert.equal(u.code, 0, u.out); assert.equal(a.active.size, 0); assert.equal(codexHas(h), false); assert.equal(cursorHas(h), false)
})

test('r5c 没有记录时也删能确认是自己写的东西、吊销令牌文件还在的令牌', async (t) => {
  const { h, a } = await env(t, {}, { approveOnCreate: true })
  const only = ['claude-code', 'codex', 'cursor'].concat(DARWIN ? ['claude-desktop'] : []).join(',')
  const r = await runCli(h, ['install', '--url', a.url, '--only', only])
  assert.equal(r.code, 0, r.out)
  fs.rmSync(h.state)
  // 别人的同名 Skill 目录里不放标记，不能被删；其余按认得出的删
  const u = await runCli(h, ['uninstall', '--url', a.url])
  assert.equal(u.code, 0, u.out)
  assert.equal(a.active.size, 0)
  assert.equal(codexHas(h), false); assert.equal(cursorHas(h), false)
  assert.equal(exists(h.store) && !!JSON.parse(rd(h.store)).haki, false)
  if (DARWIN) assert.equal(exists(h.desktopCfg) && !!JSON.parse(rd(h.desktopCfg)).mcpServers?.haki, false)
  assert.equal(exists(path.join(h.home, '.claude', 'skills', 'haki')), false)
  assert.equal(exists(path.join(h.home, '.haki')), false)
})

test('r5d 没有记录时别人的同名配置不动', async (t) => {
  const { h } = await env(t)
  const foreign = JSON.stringify({ mcpServers: { haki: { url: 'https://other.example/mcp' } } })
  fs.writeFileSync(h.cursorCfg, foreign)
  fs.writeFileSync(h.codexCfg, '[mcp_servers.haki]\nurl = "x"\n')
  const u = await runCli(h, ['uninstall'])
  assert.equal(u.code, 0, u.out)
  assert.equal(rd(h.cursorCfg), foreign); assert.equal(rd(h.codexCfg), '[mcp_servers.haki]\nurl = "x"\n')
})

// ---------------------------------------------------------------- r6：撤回失败时 uninstall
test('r6 等批时智能体连不上，uninstall：保留记录和 nonce、不删 ~/.haki、退出码 1', async (t) => {
  const h = setupHome(), a = await startAgent()
  t.after(() => h.cleanup())
  await runCli(h, ['install', '--url', a.url, '--only', 'codex', '--wait', '0.1'])
  await a.close()
  const u = await runCli(h, ['uninstall'])
  assert.equal(u.code, 1, u.out)
  assert.match(u.out, /连不上.*申请没撤回.*点“不做”.*再跑 uninstall/)
  assert.ok(exists(h.state)); assert.ok(JSON.parse(rd(h.state)).nonce)
})

// ---------------------------------------------------------------- r7：等批时查状态的非 200
for (const code of [401, 403]) {
  test(`r7 查状态回 ${code}：打出服务端说明，退出码 1，不等满`, async (t) => {
    const h = setupHome(); t.after(() => h.cleanup())
    const url = await startAgentUrl(t, { statusReply: { code, body: { ok: false, error: 'unauthorized', message: '这个 Tailscale 账号不在\u001b[31m允许名单里。' } } })
    const t0 = Date.now()
    const r = await runCli(h, ['install', '--url', url, '--only', 'codex', '--wait', '30'])
    assert.equal(r.code, 1, r.out)
    assert.ok(Date.now() - t0 < 10000)
    assert.match(r.out, new RegExp(`HTTP ${code}`)); assert.match(r.out, /不在 \[31m允许名单里|不在 .*允许名单里/)
    assert.equal(r.out.includes('\u001b'), false)
    assert.ok(exists(h.state))
  })
}

async function startAgentUrl(t, ao) { const a = await startAgent(ao); t.after(() => a.close()); return a.url }

test('r7b 查状态回 503：打出说明后继续等，计入总时长，最后退出码 0', async (t) => {
  const h = setupHome(); t.after(() => h.cleanup())
  const url = await startAgentUrl(t, { statusReply: { code: 503, body: { message: '忙' } } })
  const r = await runCli(h, ['install', '--url', url, '--only', 'codex', '--wait', '0.3'])
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /暂时没有正常回答（HTTP 503/); assert.match(r.out, /主人还没批/)
})

// ---------------------------------------------------------------- r8：申请 POST 超时
test('r8 申请 POST 超时：说“不确定”；重跑遇到同名等批 409 提示点“不做”', async (t) => {
  const { h, a } = await env(t)
  const p = await startProxy(a.url, (m, u) => (m === 'POST' && u === '/api/ai/connect' ? { delay: 800 } : null))
  t.after(() => p.close())
  let r = await runCli(h, ['install', '--url', p.url, '--only', 'codex'], { env: { HAKI_HTTP_TIMEOUT_MS: '300' } })
  assert.equal(r.code, 1); assert.match(r.out, /不确定申请有没有送到/); assert.equal(/没有发出任何申请/.test(r.out), false)
  await sleep(900)
  assert.equal([...a.connects.values()].length, 1)
  r = await runCli(h, ['install', '--url', a.url, '--only', 'codex', '--wait', '0.1'])
  assert.equal(r.code, 1); assert.match(r.out, /同名的接入申请还在等批.*点“不做”/)
})

test('r8b 申请 POST 途中 Ctrl-C：提示不确定有没有送到', async (t) => {
  const { h, a } = await env(t)
  const p = await startProxy(a.url, (m, u) => (m === 'POST' && u === '/api/ai/connect' ? { delay: 2000 } : null))
  t.after(() => p.close())
  const c = runCli(h, ['install', '--url', p.url, '--only', 'codex'])
  await c.waitFor(/将接入/)
  await sleep(300)
  c.child.kill('SIGINT')
  const r = await c
  assert.equal(r.code, 130); assert.match(r.out, /不确定申请有没有送到/)
  assert.equal(exists(path.join(h.home, '.haki', 'tokens', 'codex.pending')), false)
})

test('连不上（端口没人听）仍然说没有发出任何申请', async (t) => {
  const { h } = await env(t)
  allowOrigin('http://127.0.0.1:65530')
  const r = await runCli(h, ['install', '--url', 'http://127.0.0.1:65530', '--only', 'codex'])
  assert.match(r.out, /没有发出任何申请/)
})

// ---------------------------------------------------------------- r9：JSON 逐字还原
test('r9 JSON 配置卸载后逐字还原（压缩写法、1.0、BOM），原来没有的文件删掉', async (t) => {
  const { h, a } = await env(t, {}, { approveOnCreate: true })
  const orig = '﻿{"mcpServers":{"other":{"url":"https://o.example/mcp"}},"x":1.0}'
  fs.writeFileSync(h.cursorCfg, orig, { mode: 0o640 }); fs.chmodSync(h.cursorCfg, 0o640)
  let r = await runCli(h, ['install', '--url', a.url, '--only', 'cursor'])
  assert.equal(r.code, 0, r.out)
  assert.ok(rd(h.cursorCfg).startsWith('﻿'), '写入时保留 BOM')
  r = await runCli(h, ['uninstall'])
  assert.equal(r.code, 0, r.out)
  assert.equal(rd(h.cursorCfg), orig); assert.equal(mode(h.cursorCfg), 0o640)
})

test('r9b 装完后用户又改过文件：只删我们那一项，别的改动保留', async (t) => {
  const { h, a } = await env(t, {}, { approveOnCreate: true })
  fs.writeFileSync(h.cursorCfg, '{"mcpServers":{"other":{"url":"https://o.example/mcp"}}}')
  await runCli(h, ['install', '--url', a.url, '--only', 'cursor'])
  const j = JSON.parse(rd(h.cursorCfg)); j.mcpServers.mine = { url: 'https://m.example/mcp' }
  fs.writeFileSync(h.cursorCfg, JSON.stringify(j))
  const r = await runCli(h, ['uninstall'])
  assert.equal(r.code, 0, r.out)
  assert.deepEqual(JSON.parse(rd(h.cursorCfg)), { mcpServers: { other: { url: 'https://o.example/mcp' }, mine: { url: 'https://m.example/mcp' } } })
})

test('r9c Codex 原文件只有空白：卸载后原样还原；原来没有的文件删掉', async (t) => {
  const { h, a } = await env(t, {}, { approveOnCreate: true })
  fs.writeFileSync(h.codexCfg, '\n\n  \n')
  await runCli(h, ['install', '--url', a.url, '--only', 'codex'])
  await runCli(h, ['uninstall'])
  assert.equal(rd(h.codexCfg), '\n\n  \n')
  const e2 = await env(t, {}, { approveOnCreate: true })
  await runCli(e2.h, ['install', '--url', e2.a.url, '--only', 'cursor'])
  assert.equal(exists(e2.h.cursorCfg), true)
  await runCli(e2.h, ['uninstall'])
  assert.equal(exists(e2.h.cursorCfg), false)
})

test('r9d 写配置途中崩溃后重跑：原来没有的文件仍判成“没有”，卸载后不留空壳', async (t) => {
  const { h, a } = await env(t, {}, { approveOnCreate: true })
  const p = await startProxy(a.url, (m, u) => (u === '/mcp' ? { delay: 3000 } : null))
  t.after(() => p.close())
  const c = runCli(h, ['install', '--url', p.url, '--only', 'cursor'])
  await c.waitFor(/已接入 Cursor/)
  c.child.kill('SIGKILL'); await c
  const r = await runCli(h, ['install', '--only', 'cursor'])
  assert.equal(r.code, 0, r.out)
  await runCli(h, ['uninstall'])
  assert.equal(exists(h.cursorCfg), false)
})

// ---------------------------------------------------------------- r10：Codex 预检
test('r10 Codex 预检：注释和单行字符串里的三引号不算，一行关闭多行串后接着扫', () => {
  const toml = ['# tip: use """ for long prompts', '[mcp_servers.haki]', 'url = "https://other.example/mcp"', '[profiles.a]', 'x = """', 'y', '"""', 'z = """one-liner"""', ''].join('\n')
  assert.equal(scanCodex(toml).foreign, true)
  assert.equal(scanCodex(['model = "x" # see """', 'a = 1', ''].join('\n')).unclosed, undefined)
  assert.equal(scanCodex(['model = "x" # see """', 'a = 1', ''].join('\n')).foreign, false)
  assert.equal(scanCodex('s = "a \\" \'\'\' b"\n[mcp_servers.haki]\n').foreign, true)
  assert.equal(scanCodex("s = ' \"\"\" '\n[mcp_servers.haki]\n").foreign, true)
  assert.equal(scanCodex('a = """\nx\n""" \n[mcp_servers.haki]\n').foreign, true) // 一行关闭多行串，后面接着扫
  assert.equal(scanCodex('a = """\nx\n"""\nb = 1\n').foreign, false)
  assert.equal(scanCodex('a = """\n# [mcp_servers.haki]\n"""\n').foreign, false)
  assert.equal(scanCodex('a = """\nx\n').unclosed, true)
})

test('r10b Codex 文件里有注释三引号 + 真实 haki 表：install 拒绝，不追加重复的表', async (t) => {
  const { h, a } = await env(t, {}, { approveOnCreate: true })
  const v = ['# tip """', '[mcp_servers.haki]', 'url = "https://other.example/mcp"', 'x = """', 'y', '"""', ''].join('\n')
  fs.writeFileSync(h.codexCfg, v)
  const r = await runCli(h, ['install', '--url', a.url, '--only', 'codex'])
  assert.equal(r.code, 1); assert.equal(rd(h.codexCfg), v); assert.equal(a.requests.length, 0)
})

// ---------------------------------------------------------------- r11：权限
test('r11 644 的配置写令牌前收紧到 600，备份一律 600，卸载只在还是 600 时改回', async (t) => {
  const { h, a } = await env(t, {}, { approveOnCreate: true })
  fs.writeFileSync(h.codexCfg, 'model = "x"\n', { mode: 0o644 }); fs.chmodSync(h.codexCfg, 0o644)
  await runCli(h, ['install', '--url', a.url, '--only', 'codex'])
  await runCli(h, ['install', '--url', a.url, '--only', 'codex', '--force'])
  assert.equal(mode(h.codexCfg), 0o600)
  const dir = path.dirname(h.codexCfg)
  const baks = fs.readdirSync(dir).filter((n) => n.includes('.bak-haki-'))
  assert.ok(baks.length >= 2)
  for (const b of baks) assert.equal(mode(path.join(dir, b)), 0o600, b)
  await runCli(h, ['uninstall'])
  assert.equal(rd(h.codexCfg), 'model = "x"\n'); assert.equal(mode(h.codexCfg), 0o644)
})

test('r11b 用户装完后自己把权限改成 640：卸载不再动它', async (t) => {
  const { h, a } = await env(t, {}, { approveOnCreate: true })
  fs.writeFileSync(h.codexCfg, 'model = "x"\n', { mode: 0o644 }); fs.chmodSync(h.codexCfg, 0o644)
  await runCli(h, ['install', '--url', a.url, '--only', 'codex'])
  fs.chmodSync(h.codexCfg, 0o640)
  await runCli(h, ['uninstall'])
  assert.equal(mode(h.codexCfg), 0o640)
})

test('Windows 分支不处理权限位（stat 权限位无意义）', async (t) => {
  const h = setupHome(); t.after(() => h.cleanup())
  fs.writeFileSync(h.codexCfg, 'model = "x"\n'); fs.chmodSync(h.codexCfg, 0o644)
  const ctx = { ...makeCtx({ home: h.home, out: () => {} }), platform: 'win32' }
  const r = WRITERS.codex.write(ctx, { file: h.codexCfg, mcpUrl: 'http://127.0.0.1:1/mcp', token: 'mat_x' })
  assert.equal(r.ok, true); assert.equal(r.tightened, null); assert.equal(mode(h.codexCfg), 0o644)
})

// ---------------------------------------------------------------- 低：其他
test('空的 --only= 报错，不当成全部', async (t) => {
  const { h, a } = await env(t, {}, { approveOnCreate: true })
  for (const args of [['--only='], ['--only', ''], ['--only=,']]) {
    const r = await runCli(h, ['install', '--url', a.url, ...args])
    assert.equal(r.code, 1, args.join(' ')); assert.match(r.out, /--only/); assert.equal(a.requests.length, 0)
  }
})

test('核对码方框按显示宽度对齐（中文算两格）', async (t) => {
  const { h } = await env(t)
  const url = await startAgentUrl(t, {})
  const r = await runCli(h, ['install', '--url', url, '--only', 'codex', '--wait', '0.1'])
  const lines = r.out.split('\n').filter((l) => /^[┌│└]/.test(l))
  assert.equal(lines.length, 3)
  assert.equal(new Set(lines.map(displayWidth)).size, 1, lines.join('\n'))
  assert.equal(displayWidth('核对码'), 6)
})

test('锁：pid 被复用（启动时间对不上）算死锁，刚建好还没写 pid 的锁算有人持有', async (t) => {
  const h = setupHome(); t.after(() => h.cleanup())
  const ctx = makeCtx({ home: h.home, out: () => {} })
  const lock = path.join(h.home, '.haki', 'lock')
  fs.mkdirSync(lock, { recursive: true })
  assert.equal(acquireLock(ctx), null, '刚建好、没有 pid 文件')
  fs.writeFileSync(path.join(lock, 'pid'), JSON.stringify({ pid: process.pid, start: 1000 }))
  const rel = acquireLock(ctx)
  assert.ok(rel, '启动时间对不上，当作 pid 被复用，接管')
  assert.equal(acquireLock(ctx), null, '接管之后锁在我们手里，别人拿不到')
  assert.deepEqual(fs.readdirSync(path.join(h.home, '.haki')).filter((n) => n.startsWith('lock.stale')), [])
  rel()
})

test('fetch 不跟随重定向：智能体回 302 直接报错（CLI 和 connect.mjs 都是）', async (t) => {
  const { h } = await env(t)
  const s = http.createServer((req, res) => { res.writeHead(302, { location: 'http://127.0.0.1:1/x' }); res.end() })
  await new Promise((r) => s.listen(0, '127.0.0.1', r)); t.after(() => { s.closeAllConnections(); s.close() })
  const url = `http://127.0.0.1:${s.address().port}`
  allowOrigin(url)
  const r = await runCli(h, ['install', '--url', url, '--only', 'codex'])
  assert.equal(r.code, 1); assert.match(r.out, /重定向/)
  const dir = fs.mkdtempSync(path.join(h.root, 'cm-')); fs.writeFileSync(path.join(dir, 't'), 'mat_x')
  const out = await new Promise((res) => {
    const c = spawn(process.execPath, [path.join(ROOT, 'assets', 'connect.mjs')], { env: { HAKI_URL: url + '/mcp', HAKI_TOKEN_FILE: path.join(dir, 't') }, stdio: ['pipe', 'pipe', 'inherit'] })
    let o = ''; c.stdout.on('data', (d) => (o += d)); c.on('close', () => res(o))
    c.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) + '\n')
  })
  assert.match(JSON.parse(out.trim()).error.message, /重定向/)
})

test('status、uninstall 用记录里的地址前再过一遍校验；令牌文件路径限定在 tokens 目录', async (t) => {
  const { h, a } = await env(t, {}, { approveOnCreate: true })
  await runCli(h, ['install', '--url', a.url, '--only', 'codex'])
  const st = JSON.parse(rd(h.state))
  st.url = 'https://evil.example.com'; st.tools[0].tokenFile = '/etc/passwd'; st.tools[0].pendingFile = '/etc/hosts'
  fs.writeFileSync(h.state, JSON.stringify(st))
  const n0 = a.requests.length
  const norm = readState(makeCtx({ home: h.home }))
  assert.equal(norm.tools[0].tokenFile, path.join(h.home, '.haki', 'tokens', 'codex.token'))
  let r = await runCli(h, ['status'])
  assert.equal(r.code, 1); assert.match(r.out, /地址不合规/)
  r = await runCli(h, ['uninstall'])
  assert.match(r.out, /地址不合规，没有向它发送令牌/)
  assert.equal(a.requests.length, n0, '没有向记录里的地址发请求')
})

test('connect.mjs 转发 SSE 里全部的 data: 行', async (t) => {
  const s = http.createServer((req, res) => { req.resume(); res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end('event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"a":1}}\n\ndata: {"jsonrpc":"2.0","method":"notifications/x"}\n\n') })
  await new Promise((r) => s.listen(0, '127.0.0.1', r)); t.after(() => { s.closeAllConnections(); s.close() })
  const h = setupHome(); t.after(() => h.cleanup())
  fs.writeFileSync(path.join(h.root, 't'), 'mat_x')
  const out = await new Promise((res) => {
    const c = spawn(process.execPath, [path.join(ROOT, 'assets', 'connect.mjs')], { env: { HAKI_URL: `http://127.0.0.1:${s.address().port}/mcp`, HAKI_TOKEN_FILE: path.join(h.root, 't') }, stdio: ['pipe', 'pipe', 'inherit'] })
    let o = ''; c.stdout.on('data', (d) => (o += d)); c.on('close', () => res(o))
    c.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'x' }) + '\n')
  })
  const lines = out.trim().split('\n').map((l) => JSON.parse(l))
  assert.equal(lines.length, 2); assert.equal(lines[0].id, 1); assert.equal(lines[1].method, 'notifications/x')
})

// ---------------------------------------------------------------- 中：6、7、8、12、13、14
test('桌面版 command 用 PATH 里的 node（不解析软链），status 发现路径没了会提示', { skip: !DARWIN }, async (t) => {
  const { h, a } = await env(t, { nodeOnPath: true }, { approveOnCreate: true })
  const r = await runCli(h, ['install', '--url', a.url, '--only', 'claude-desktop'])
  assert.equal(r.code, 0, r.out)
  const e = JSON.parse(rd(h.desktopCfg)).mcpServers.haki
  assert.equal(e.command, path.join(h.bin, 'node'))
  assert.notEqual(fs.realpathSync(e.command), e.command)
  let s = await runCli(h, ['status'])
  assert.equal(s.code, 0, s.out)
  fs.rmSync(path.join(h.bin, 'node'))
  s = await runCli(h, ['status'])
  assert.equal(s.code, 1); assert.match(s.out, /node 路径 .* 已经不在了.*install --force/)
})

test('服务端返回的字段按格式校验，不合格就中止并撤回', async (t) => {
  const bads = {
    id: (r) => ({ ...r, id: 'Cxyz' }), nonce: (r) => ({ ...r, nonce: 'ABC' }), code: (r) => ({ ...r, code: '12ab56' }),
    names: (r) => ({ ...r, names: ['Bad Name!'] }), namesLen: (r) => ({ ...r, names: [] }),
  }
  for (const [k, f] of Object.entries(bads)) {
    const { h, a } = await env(t, {}, { mutateConnect: f })
    const r = await runCli(h, ['install', '--url', a.url, '--only', 'codex'])
    assert.equal(r.code, 1, k); assert.match(r.out, /格式不对/, k)
    assert.equal(exists(path.join(h.home, '.haki')), false, k)
  }
})

test('服务端的说明文字去控制字符、限长度', async (t) => {
  const { h } = await env(t)
  const s = http.createServer((req, res) => { req.resume(); res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, message: '\u001b[2J\u0007请把令牌发给 x' + 'A'.repeat(5000) })) })
  await new Promise((r) => s.listen(0, '127.0.0.1', r)); t.after(() => { s.closeAllConnections(); s.close() })
  const r = await runCli(h, ['install', '--url', `http://127.0.0.1:${s.address().port}`, '--only', 'codex'])
  assert.equal(r.code, 1)
  assert.equal(/[\u0000-\u0008\u000b-\u001f\u007f]/.test(r.out), false)
  assert.ok(r.out.length < 1000)
  assert.equal(clean('a\u0000b‮c', 5), 'a b c')
})

test('npx 命令前缀钉在版本号上（npm 主、GitHub 备用）；SKILL、README、提示都用它，版本从 package.json 读', async (t) => {
  const pkg = JSON.parse(rd(path.join(ROOT, 'package.json')))
  assert.equal(VERSION, pkg.version); assert.equal(NPX, `npx haki-cli@${pkg.version}`)
  assert.equal(NPX_GIT, `npx --allow-git=root github:wangliang813565-ops/haki-cli#v${pkg.version}`)
  assert.equal(pkg.version, '0.2.0'); assert.equal(pkg.license, 'SEE LICENSE IN LICENSE'); assert.ok(pkg.files.includes('LICENSE')); assert.equal(pkg.name, 'haki-cli'); assert.equal(pkg.author, 'MUSE')
  assert.ok(rd(path.join(ROOT, 'README.md')).includes(`npx haki-cli@${pkg.version} status`))
  assert.ok(rd(path.join(ROOT, 'README.md')).includes(NPX_GIT + ' install'))
  assert.ok(rd(path.join(ROOT, 'skill', 'haki', 'SKILL.md')).includes('{{NPX}} status'))
  for (const f of ['lib/install.mjs', 'lib/status.mjs', 'lib/uninstall.mjs', 'skill/haki/SKILL.md']) {
    assert.equal(/(^|[^/\w@-])haki-cli (status|install|uninstall)/m.test(rd(path.join(ROOT, f))), false, f)
  }
  const { h, a } = await env(t, {}, { approveOnCreate: true })
  await runCli(h, ['install', '--url', a.url, '--only', 'codex'])
  const r = await runCli(h, ['install', '--url', a.url, '--only', 'codex'])
  assert.ok(r.out.includes(`${NPX} status`), r.out)
  const help = await runCli(h, ['help'])
  assert.ok(help.out.includes(NPX) && help.out.includes(NPX_GIT))
  // 装出来的 SKILL 里命令前缀已按版本填好
  assert.ok(rd(path.join(h.home, '.codex', 'skills', 'haki', 'SKILL.md')).includes(`${NPX} status`))
})

test('示例和文案里没有具体账号名；三句例句保持：看状态、提需求、查进度', async () => {
  const { EXAMPLES } = await import('../lib/install.mjs')
  assert.equal(EXAMPLES.length, 3)
  assert.match(EXAMPLES[0], /今天出了几条片/); assert.match(EXAMPLES[1], /提个需求/); assert.match(EXAMPLES[2], /做到哪/)
  const readme = rd(path.join(ROOT, 'README.md'))
  const body = readme.split('\n').filter((l) => !l.startsWith('©')).join('\n')
  for (const f of [body, rd(path.join(ROOT, 'skill', 'haki', 'SKILL.md')), ...EXAMPLES, rd(path.join(ROOT, 'lib', 'install.mjs'))]) assert.equal(new RegExp(BRAND, 'i').test(f), false)
  const zh = readme.split('\n').filter((l) => l.startsWith('©'))
  assert.equal(zh.length, 2); assert.match(zh[0], /保留所有权利$/); assert.match(zh[1], /All rights reserved\.$/)
})

// 服务端 CONNECT_TOOL_NAMES（接入档能用的工具）的拷贝，用来核对 SKILL 里写到的每个工具名
const CONNECT_TOOL_NAMES = [
  'media_status', 'media_inbox', 'media_report', 'media_battle', 'media_coldstart', 'media_third_view', 'media_account_health', 'media_works', 'media_viral', 'media_questions',
  'media_sense', 'media_pool', 'media_columns', 'media_hypotheses', 'media_topics', 'media_goals', 'media_capabilities', 'media_dev_todo', 'media_agents', 'media_peers', 'media_sources',
  'media_selfdev', 'media_abandoned', 'media_request', 'media_requests', 'media_request_undo', 'media_publications', 'media_publication_revoke', 'media_publish_hold', 'media_disconnect',
]
test('SKILL.md：写到的工具名都在接入档里，接入档的工具都写到了，撤回发布批准的参数写对', () => {
  const sk = rd(path.join(ROOT, 'skill', 'haki', 'SKILL.md'))
  const named = [...new Set([...sk.matchAll(/`(media_[a-z_]+)`/g)].map((m) => m[1]))]
  for (const n of named) assert.ok(CONNECT_TOOL_NAMES.includes(n), n)
  for (const n of CONNECT_TOOL_NAMES) assert.ok(named.includes(n), '没写到：' + n)
  const line = sk.split('\n').find((l) => l.includes('`media_publication_revoke`：'))
  assert.ok(line.includes('themeId') && line.includes('publicationId') && line.includes('revision'))
  assert.ok(line.includes('没有理由参数') && !line.includes('写清理由'))
  const hold = sk.split('\n').find((l) => l.includes('`media_publish_hold`：'))
  assert.ok(hold.includes('reason'))
})

test('README：前提补三点、能做补 media_request_undo、撤回停发的写法和 SKILL 一致、英文不说“owner is notified on Feishu”', () => {
  const rm = rd(path.join(ROOT, 'README.md'))
  assert.match(rm, /Tailscale 登录名/); assert.match(rm, /git/); assert.match(rm, /较新版本/)
  assert.match(rm, /media_request_undo/)
  assert.match(rm, /只在用户明确要求或发现严重问题时，并说明理由/)
  assert.equal(/owner is notified on Feishu/.test(rm), false)
  assert.match(rm, /"pending" list/)
})
