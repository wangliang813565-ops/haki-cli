// 第三轮审查（deb5354）逐条补的测试：复现场景加边界。全部只连假智能体。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startAgent } from './helpers/fake-agent.mjs'
import { setupHome, runCli, materializeLegacy, snapshot, sha, rd, exists, mode, DARWIN } from './helpers/harness.mjs'
import { makeCtx } from '../lib/env.mjs'
import { WRITERS } from '../lib/writers.mjs'
import { backupFile } from '../lib/fsutil.mjs'
import { installSource } from '../lib/version.mjs'
import { maybeMigrate } from '../lib/migrate.mjs'

const TOOLS = ['claude-code', 'codex', 'cursor'].concat(DARWIN ? ['claude-desktop'] : [])
const store = (h) => (exists(h.store) ? JSON.parse(rd(h.store)) : {})
const snap = (h) => snapshot(h.home, [h.store])
const isRoot = typeof process.getuid === 'function' && process.getuid() === 0
const active = (a, tok, tool) => a.active.has(sha(tok[tool]))

async function legacyEnv(t, o = {}, ao = {}) {
  const h = setupHome(o), a = await startAgent(ao)
  t.after(async () => { try { await a.close() } catch { /* 已关 */ } h.cleanup() })
  const tok = materializeLegacy(h, a)
  return { h, a, tok }
}

/** 把旧记录改成“已批准没写完”或“等批”。 */
function makeEarly(h, md) {
  const st = JSON.parse(rd(h.legacyState))
  st.status = md; st.nonce = 'a'.repeat(32); delete st.finishedAt; delete st.skills
  for (const x of st.tools) delete x.result
  fs.writeFileSync(h.legacyState, JSON.stringify(st, null, 2))
  if (md === 'pending') for (const x of st.tools) fs.renameSync(path.join(h.legacyDir, 'tokens', x.tool + '.token'), path.join(h.legacyDir, 'tokens', x.tool + '.pending'))
  return st
}
const stuckDir = (h) => { const d = path.join(h.legacyDir, 'stuck'); fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'f'), 'x'); fs.chmodSync(d, 0o500); return d }

// ---------------------------------------------------------------- 第 1 条：提交之后出错不回滚
for (const md of ['approved', 'pending']) {
  test(`第1条：${md} 态写完新记录后清旧目录出错：不回滚、不丢记录和令牌，修好后重跑接着做完`, async (t) => {
    if (isRoot) return t.skip('root 不受目录权限限制')
    const { h, a, tok } = await legacyEnv(t)
    makeEarly(h, md)
    const stuck = stuckDir(h)
    t.after(() => { try { fs.chmodSync(stuck, 0o700) } catch { /* 已删 */ } })
    const r = await runCli(h, [md === 'pending' ? 'migrate' : 'install', '--url', a.url, '--wait', '0'])
    assert.equal(r.code, 1, r.out)
    assert.doesNotMatch(r.out, /已回滚/); assert.match(r.out, /没有回滚/); assert.match(r.out, /迁移日志/)
    const st = JSON.parse(rd(h.state)); assert.equal(st.status, md); assert.ok(st.nonce, '等批的 nonce 还在')
    assert.ok(exists(path.join(h.home, '.haki', 'migrate.json')))
    for (const x of TOOLS) assert.ok(exists(path.join(h.home, '.haki', 'tokens', x + (md === 'pending' ? '.pending' : '.token'))), x)
    if (md === 'approved') for (const x of TOOLS) assert.ok(active(a, tok, x), '服务端令牌仍有效：' + x)
    fs.chmodSync(stuck, 0o700)
    const r2 = await runCli(h, [md === 'pending' ? 'migrate' : 'install', '--url', a.url, '--wait', '0'])
    assert.equal(r2.code, 0, r2.out)
    assert.equal(a.connectPosts().length, 0, '没有发新申请'); assert.equal(a.withdraws.length, 0)
    assert.equal(exists(h.legacyDir), false); assert.equal(exists(path.join(h.home, '.haki', 'migrate.json')), false)
    assert.equal(JSON.parse(rd(h.state)).status, md === 'approved' ? 'done' : 'pending')
  })
}

test('第1条：旧记录已经不在时回滚不删新目录、不说“已回滚”', async (t) => {
  if (isRoot) return t.skip('root 不受目录权限限制')
  const { h, a } = await legacyEnv(t)
  // 做到“新记录已写”之后再触发回滚的唯一办法是人为：先被杀在 state，再删掉旧记录，然后让提交前的步骤出错
  const k = await runCli(h, ['install', '--url', a.url], { env: { HAKI_MIGRATE_KILL_AT: 'copy' } })
  assert.equal(k.sig, 'SIGKILL')
  fs.rmSync(h.legacyState)
  const r = await runCli(h, ['install', '--url', a.url])
  assert.equal(r.code, 1, r.out); assert.doesNotMatch(r.out, /已回滚/)
  assert.ok(exists(path.join(h.home, '.haki', 'migrate.json')), '日志还在')
})

// ---------------------------------------------------------------- 第 2 条：--legacy-only 不吊销新接入在用的令牌
test('第2条：提交阶段被杀后 uninstall --legacy-only：不吊销正在用的令牌，改为把迁移做完', async (t) => {
  const { h, a, tok } = await legacyEnv(t)
  const k = await runCli(h, ['install', '--url', a.url], { env: { HAKI_MIGRATE_KILL_AT: 'state' } })
  assert.equal(k.sig, 'SIGKILL')
  const s = await runCli(h, ['status'])
  assert.match(s.out, /旧名/)
  const u = await runCli(h, ['uninstall', '--legacy-only'])
  assert.equal(u.code, 0, u.out); assert.match(u.out, /接着做完/)
  assert.equal(a.disconnects, 0, '没有吊销任何令牌')
  for (const x of TOOLS) assert.ok(active(a, tok, x), x)
  assert.equal(exists(h.legacyDir), false); assert.equal(exists(path.join(h.home, '.haki', 'migrate.json')), false)
  assert.equal(exists(path.join(h.home, '.claude', 'skills', 'litcell')), false)
  const s2 = await runCli(h, ['status'])
  assert.equal(s2.code, 0, s2.out); assert.doesNotMatch(s2.out, /旧名/)
})

test('第2条：迁移日志还在、新记录没写时 --legacy-only 同样不吊销（先把迁移做完）', async (t) => {
  const { h, a, tok } = await legacyEnv(t)
  const k = await runCli(h, ['install', '--url', a.url], { env: { HAKI_MIGRATE_KILL_AT: 'copy' } })
  assert.equal(k.sig, 'SIGKILL')
  const u = await runCli(h, ['uninstall', '--legacy-only'])
  assert.equal(u.code, 0, u.out); assert.equal(a.disconnects, 0)
  for (const x of TOOLS) assert.ok(active(a, tok, x), x)
  assert.equal((await runCli(h, ['status'])).code, 0)
})

test('第2条：清旧目录删到一半被杀（旧记录已没）：重跑 install 收尾旧 Skill 和旧配置，不吊销新接入的令牌', async (t) => {
  const { h, a, tok } = await legacyEnv(t)
  const k = await runCli(h, ['install', '--url', a.url], { env: { HAKI_MIGRATE_KILL_AT: 'clean' } })
  assert.equal(k.sig, 'SIGKILL')
  assert.equal(exists(h.legacyState), false); assert.ok(exists(path.join(h.legacyDir, 'tokens')), '旧令牌副本还在')
  const r = await runCli(h, ['install', '--url', a.url])
  assert.equal(r.code, 0, r.out)
  assert.equal(exists(h.legacyDir), false); assert.equal(exists(path.join(h.home, '.haki', 'migrate.json')), false)
  for (const c of ['.claude', '.codex']) assert.equal(exists(path.join(h.home, c, 'skills', 'litcell')), false)
  assert.equal(a.disconnects, 0)
  for (const x of TOOLS) assert.ok(active(a, tok, x), x)
})

test('第2条：旧名 Skill 的卸载输出写“旧版 Skill”，不写 HAKI. Skill', async (t) => {
  const { h, a } = await legacyEnv(t)
  fs.rmSync(h.legacyDir, { recursive: true })
  const u = await runCli(h, ['uninstall', '--legacy-only', '--url', a.url])
  assert.equal(u.code, 0, u.out); assert.match(u.out, /已删除旧版 Skill/); assert.doesNotMatch(u.out, /已删除 HAKI\. Skill/)
})

// ---------------------------------------------------------------- 杀点：等批、已批准
for (const md of ['approved', 'pending']) for (const step of ['log', 'copy', 'state']) {
  test(`杀点：${md} 态在 ${step} 之后被杀，重跑接着做完，不发新申请`, async (t) => {
    const { h, a, tok } = await legacyEnv(t)
    makeEarly(h, md)
    const cmd = md === 'pending' ? 'migrate' : 'install' // 等批的申请在假智能体里没有记录，只做迁移那一步
    const k = await runCli(h, [cmd, '--url', a.url, '--wait', '0'], { env: { HAKI_MIGRATE_KILL_AT: step } })
    assert.equal(k.sig, 'SIGKILL', k.out)
    const r = await runCli(h, [cmd, '--url', a.url, '--wait', '0'])
    assert.equal(r.code, 0, r.out); assert.equal(a.connectPosts().length, 0)
    assert.equal(exists(h.legacyDir), false); assert.equal(exists(path.join(h.home, '.haki', 'migrate.json')), false)
    assert.equal(JSON.parse(rd(h.state)).status, md === 'approved' ? 'done' : 'pending')
    if (md === 'approved') for (const x of TOOLS) assert.equal(rd(path.join(h.home, '.haki', 'tokens', x + '.token')), tok[x])
  })
}

// ---------------------------------------------------------------- setAfter 和写入之间被杀
test('写入前被杀、用户又改了文件：重跑后卸载不覆盖用户这次的修改', async (t) => {
  const { h, a } = await legacyEnv(t)
  const k = await runCli(h, ['install', '--url', a.url], { env: { HAKI_MIGRATE_KILL_AT: 'write' } })
  assert.equal(k.sig, 'SIGKILL')
  fs.appendFileSync(h.codexCfg, '\n[profiles.mine]\nmodel = "z"\n')
  const r = await runCli(h, ['install', '--url', a.url])
  assert.equal(r.code, 0, r.out)
  assert.equal((await runCli(h, ['uninstall'])).code, 0)
  const c = rd(h.codexCfg)
  assert.match(c, /\[profiles\.mine\]/); assert.doesNotMatch(c, /haki|litcell/)
})

// ---------------------------------------------------------------- 第 7 条：旧记录带 prev
function makePrev(h, a, kind) {
  const prev = JSON.parse(rd(h.legacyState))
  const st = JSON.parse(JSON.stringify(prev))
  st.status = kind === 'approved' ? 'approved' : 'pending'; st.id = 'C' + '2'.repeat(32); st.nonce = 'b'.repeat(32); st.prev = prev
  if (kind === 'abort') st.abort = true
  for (const x of st.tools) delete x.result
  fs.writeFileSync(h.legacyState, JSON.stringify(st, null, 2))
  if (kind !== 'approved') for (const x of st.tools) fs.writeFileSync(path.join(h.legacyDir, 'tokens', x.tool + '.pending'), 'mat' + '_' + 'Q'.repeat(48))
}
for (const kind of ['pending', 'abort']) {
  test(`第7条：旧记录带 prev（${kind}）：撤回等批的申请，恢复原来的接入，再迁移，不发新申请`, async (t) => {
    const { h, a, tok } = await legacyEnv(t)
    makePrev(h, a, kind)
    const r = await runCli(h, ['install', '--url', a.url])
    assert.equal(r.code, 0, r.out); assert.match(r.out, /撤回/); assert.match(r.out, /迁移完成/)
    assert.equal(a.connectPosts().length, 0)
    for (const x of TOOLS) assert.equal(rd(path.join(h.home, '.haki', 'tokens', x + '.token')), tok[x])
    assert.equal(exists(h.legacyDir), false)
    assert.equal((await runCli(h, ['status'])).code, 0)
  })
}
test('第7条：旧记录带 prev 且已批准：拒绝并给出完整的旧命令；status 和 dry-run 说法一致', async (t) => {
  const { h, a } = await legacyEnv(t)
  makePrev(h, a, 'approved')
  const before = snap(h)
  const r = await runCli(h, ['install', '--url', a.url])
  assert.equal(r.code, 1, r.out); assert.match(r.out, /npx --allow-git=root github:\S+#v0\.1\.1 install/)
  assert.deepEqual(snap(h), before)
  const s = await runCli(h, ['status'])
  assert.match(s.out, /旧版命令/); assert.doesNotMatch(s.out, /运行 npx haki-cli@\S+ install 迁移/)
  const d = await runCli(h, ['install', '--dry-run', '--url', a.url])
  assert.match(d.out, /不会迁移/); assert.match(d.out, /#v0\.1\.1/)
})

// ---------------------------------------------------------------- 第 5 条：旧令牌文件丢了
test('第5条：Cursor 的旧令牌文件丢了：用配置里的令牌吊销，不留孤立令牌', async (t) => {
  const { h, a, tok } = await legacyEnv(t)
  fs.rmSync(path.join(h.legacyDir, 'tokens', 'cursor.token'))
  const r = await runCli(h, ['install', '--url', a.url])
  assert.equal(r.code, 0, r.out); assert.match(r.out, /本地令牌文件丢了/)
  assert.equal(active(a, tok, 'cursor'), false, '服务端令牌已吊销')
  assert.equal(JSON.parse(rd(h.cursorCfg)).mcpServers.haki, undefined)
})
test('第5条：Claude Code 的旧令牌文件丢了（读不到令牌）：提示主人到面板吊销，写出令牌名', async (t) => {
  const { h, a, tok } = await legacyEnv(t)
  const name = JSON.parse(rd(h.legacyState)).tools.find((x) => x.tool === 'claude-code').name
  fs.rmSync(path.join(h.legacyDir, 'tokens', 'claude-code.token'))
  const r = await runCli(h, ['install', '--url', a.url])
  assert.equal(r.code, 0, r.out); assert.ok(r.out.includes(name), r.out); assert.match(r.out, /面板“接入的 AI”/)
  assert.ok(active(a, tok, 'claude-code'))
})

// ---------------------------------------------------------------- 第 6 条：旧名没有记录时的地址
test('第6条：旧名没有记录、没有 --url、也没有新记录和日志：不向任何地址发令牌，只提示主人吊销', async (t) => {
  const { h, a, tok } = await legacyEnv(t)
  fs.rmSync(h.legacyState)
  const n = a.requests.length
  const u = await runCli(h, ['uninstall', '--legacy-only'])
  assert.doesNotMatch(u.out, /测试护栏/); assert.match(u.out, /不会向任何地址发送令牌/)
  assert.equal(a.requests.length, n, '假智能体没收到任何请求（更不可能是 127.0.0.1:3000）')
  for (const x of TOOLS) assert.ok(active(a, tok, x))
  assert.equal(u.code, 1)
})
test('第6条：给了 --url 才发令牌；有新记录时地址取新记录', async (t) => {
  const { h, a, tok } = await legacyEnv(t)
  fs.rmSync(h.legacyState)
  const u = await runCli(h, ['uninstall', '--legacy-only', '--url', a.url])
  assert.equal(u.code, 0, u.out); assert.ok(a.disconnects >= TOOLS.length); for (const x of TOOLS) assert.equal(active(a, tok, x), false)
  // 新记录在：迁完后再放一个旧令牌文件，不给 --url，地址取新记录
  const e = await legacyEnv(t)
  assert.equal((await runCli(e.h, ['install', '--url', e.a.url])).code, 0)
  const extra = 'mat' + '_' + 'Y'.repeat(48); e.a.allowToken(extra)
  fs.mkdirSync(path.join(e.h.legacyDir, 'tokens'), { recursive: true }); fs.writeFileSync(path.join(e.h.legacyDir, 'tokens', 'codex.token'), extra)
  const d0 = e.a.disconnects
  const u2 = await runCli(e.h, ['uninstall', '--legacy-only'])
  assert.equal(u2.code, 0, u2.out); assert.equal(e.a.disconnects, d0 + 1); assert.equal(e.a.active.has(sha(extra)), false)
  for (const x of TOOLS) assert.ok(active(e.a, e.tok, x), '新接入的令牌不动')
})

// ---------------------------------------------------------------- 第 8 条：migrate 也查 root
test('第8条：以 root 跑 migrate 被拒绝，什么都不动', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'haki-root-')); t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const out = []
  const ctx = makeCtx({ home, env: { HOME: home }, out: (s) => out.push(s) })
  const real = process.getuid
  process.getuid = () => 0
  try {
    const m = await maybeMigrate(ctx, {}, 'migrate')
    assert.equal(m.stop, true); assert.equal(m.code, 1)
  } finally { process.getuid = real }
  assert.match(out.join('\n'), /root/); assert.deepEqual(fs.readdirSync(home), [])
})

// ---------------------------------------------------------------- 第 9 条：权限
test('第9条：Codex 配置原本 644：迁移时收紧到 600 并提示', async (t) => {
  const { h, a } = await legacyEnv(t)
  fs.chmodSync(h.codexCfg, 0o644)
  const r = await runCli(h, ['install', '--url', a.url])
  assert.equal(r.code, 0, r.out); assert.match(r.out, /Codex：配置里要放令牌，文件权限已从 644 收紧到 600/)
  assert.equal(mode(h.codexCfg), 0o600)
})
test('第9条：中途失败回滚后，原本 644 的配置权限也改回 644，内容一致', async (t) => {
  if (isRoot) return t.skip('root 不受目录权限限制')
  const { h, a } = await legacyEnv(t)
  fs.chmodSync(h.codexCfg, 0o644)
  const before = snap(h)
  const cdir = path.dirname(h.cursorCfg), m0 = fs.statSync(cdir).mode & 0o777
  fs.chmodSync(cdir, 0o500)
  const r = await runCli(h, ['install', '--url', a.url])
  fs.chmodSync(cdir, m0)
  assert.equal(r.code, 1, r.out); assert.match(r.out, /已回滚/)
  assert.equal(mode(h.codexCfg), 0o644)
  assert.deepEqual(snap(h), before)
})

// ---------------------------------------------------------------- 第 10 条：claude 健康检查
const fakeClaude = (h) => path.join(h.bin, 'claude')
const mkCtx = (h, env = {}) => makeCtx({ home: h.home, env: { HOME: h.home, PATH: h.bin + ':/usr/bin:/bin', ...env }, out: () => {} })

test('第10条：先读 ~/.claude.json：有、没有、别人的三种判断都不用启动 claude', async (t) => {
  const h = setupHome(); t.after(() => h.cleanup())
  const ctx = mkCtx(h)
  const o = { bin: '/nonexistent/claude', mcpUrl: 'http://127.0.0.1:3999/mcp' }
  const w = (j) => fs.writeFileSync(path.join(h.home, '.claude.json'), JSON.stringify(j))
  w({ mcpServers: { haki: { type: 'http', url: 'http://127.0.0.1:3999/mcp' } } }); assert.equal(WRITERS['claude-code'].present(ctx, o), 'ours')
  w({ mcpServers: { haki: { type: 'http', url: 'https://other.example/mcp' } } }); assert.equal(WRITERS['claude-code'].present(ctx, o), 'foreign')
  w({ mcpServers: { other: {} } }); assert.equal(WRITERS['claude-code'].present(ctx, o), 'absent')
  w({ projects: {} }); assert.equal(WRITERS['claude-code'].present(ctx, o), 'absent')
  // 解析失败重试一次后退回 claude mcp get；claude 又用不了，就是“不确定”，不是“没有”
  fs.writeFileSync(path.join(h.home, '.claude.json'), '{坏的'); assert.equal(WRITERS['claude-code'].present(ctx, o), 'unknown')
  fs.rmSync(path.join(h.home, '.claude.json')); assert.equal(WRITERS['claude-code'].present(ctx, o), 'unknown')
})

test('第10条：claude mcp get 超时按“不确定”处理，不当成“没有这一项”', async (t) => {
  const h = setupHome(); t.after(() => h.cleanup())
  const old = { ...process.env }
  Object.assign(process.env, { FAKE_CLAUDE_LOG: h.log, FAKE_CLAUDE_STORE: h.store, FAKE_CLAUDE_HANG: '1', HAKI_CLAUDE_GET_TIMEOUT_MS: '300', HOME: h.home })
  try {
    const ctx = mkCtx(h)
    const o = { bin: fakeClaude(h), mcpUrl: 'http://127.0.0.1:3999/mcp', token: 'x' }
    assert.equal(WRITERS['claude-code'].present(ctx, o), 'unknown')
    const rm = WRITERS['claude-code'].remove(ctx, o); assert.equal(rm.ok, false); assert.match(rm.message, /无法确认/)
    assert.equal(WRITERS['claude-code'].probe(ctx, o).action, 'skip')
  } finally { for (const k of ['FAKE_CLAUDE_LOG', 'FAKE_CLAUDE_STORE', 'FAKE_CLAUDE_HANG', 'HAKI_CLAUDE_GET_TIMEOUT_MS']) delete process.env[k]; process.env.HOME = old.HOME }
})

test('第10条：迁移遇到 claude mcp get 超时：停下说明，零改动，退出码 1', async (t) => {
  const { h, a } = await legacyEnv(t)
  const before = snap(h)
  const r = await runCli(h, ['install', '--url', a.url], { env: { FAKE_CLAUDE_HANG: '1', HAKI_CLAUDE_GET_TIMEOUT_MS: '300' } })
  assert.equal(r.code, 1, r.out); assert.match(r.out, /无法确认/); assert.match(r.out, /没有改动任何东西/)
  assert.deepEqual(snap(h), before)
})

test('第10条：~/.claude.json 在时迁移完全不调用 claude mcp get（即使它会卡住）', async (t) => {
  const { h, a, tok } = await legacyEnv(t)
  fs.writeFileSync(path.join(h.home, '.claude.json'), JSON.stringify({ mcpServers: { litcell: { type: 'http', url: a.url + '/mcp' } } }))
  const r = await runCli(h, ['install', '--url', a.url], { env: { FAKE_CLAUDE_HANG: '1', FAKE_CLAUDE_MIRROR: '1', HAKI_CLAUDE_GET_TIMEOUT_MS: '300' } })
  assert.equal(r.code, 0, r.out)
  assert.equal(h.claudeCalls().filter((c) => c[0] === 'mcp' && c[1] === 'get').length, 0)
  assert.ok(store(h).haki); assert.equal(store(h).litcell, undefined)
  assert.equal(JSON.parse(rd(path.join(h.home, '.claude.json'))).mcpServers.haki.url, a.url + '/mcp')
  assert.ok(active(a, tok, 'claude-code'))
})

// ---------------------------------------------------------------- 低档
test('低：HAKI_MIGRATE_KILL_AT 没有 HAKI_TEST=1 时不生效', async (t) => {
  const { h, a } = await legacyEnv(t)
  const r = await runCli(h, ['install', '--url', a.url], { env: { HAKI_MIGRATE_KILL_AT: 'copy', HAKI_TEST: '' } })
  assert.equal(r.sig, null); assert.equal(r.code, 0, r.out)
})

test('低：dry-run 和实际运行说法一致（有日志、新旧两份记录）', async (t) => {
  const e1 = await legacyEnv(t)
  const k = await runCli(e1.h, ['install', '--url', e1.a.url], { env: { HAKI_MIGRATE_KILL_AT: 'state' } })
  assert.equal(k.sig, 'SIGKILL')
  const before = snap(e1.h)
  const d = await runCli(e1.h, ['install', '--dry-run', '--url', e1.a.url])
  assert.equal(d.code, 0, d.out); assert.match(d.out, /接着做完/); assert.doesNotMatch(d.out, /残缺/); assert.deepEqual(snap(e1.h), before)
  const r = await runCli(e1.h, ['install', '--url', e1.a.url])
  assert.match(r.out, /接着做完/)
  // 新旧两份记录并存
  const e2 = await legacyEnv(t)
  assert.equal((await runCli(e2.h, ['install', '--url', e2.a.url])).code, 0)
  fs.mkdirSync(path.join(e2.h.legacyDir, 'tokens'), { recursive: true })
  fs.writeFileSync(e2.h.legacyState, JSON.stringify({ v: 1, url: e2.a.url, id: 'C' + '1'.repeat(32), status: 'done', tools: [] }))
  const d2 = await runCli(e2.h, ['install', '--dry-run', '--url', e2.a.url])
  assert.match(d2.out, /不会合并/); assert.doesNotMatch(d2.out, /将迁移/)
  const r2 = await runCli(e2.h, ['install', '--url', e2.a.url])
  assert.match(r2.out, /没有合并/)
})

test('低：结尾提示只在真给了 --only、--force、--url 时才说；没接桌面版不提转发脚本', async (t) => {
  const e = await legacyEnv(t)
  const st = JSON.parse(rd(e.h.legacyState)); st.tools = st.tools.filter((x) => x.tool !== 'claude-desktop'); fs.writeFileSync(e.h.legacyState, JSON.stringify(st, null, 2))
  const r = await runCli(e.h, ['install', '--url', e.a.url])
  assert.equal(r.code, 0, r.out); assert.doesNotMatch(r.out, /没有理会/); assert.doesNotMatch(r.out, /转发脚本/); assert.match(r.out, /重启/)
  const e2 = await legacyEnv(t)
  const r2 = await runCli(e2.h, ['install', '--url', 'http://127.0.0.1:1', '--only', 'codex'])
  assert.equal(r2.code, 0, r2.out); assert.match(r2.out, /没有理会 --only/); assert.doesNotMatch(r2.out, /没有理会 --only、--force/); assert.match(r2.out, /没有理会 --url/)
  if (DARWIN) assert.match(r2.out, /转发脚本/)
})

test('低：找不到 claude：只跳过 Claude Code，其余照迁，旧配置和令牌原样保留', async (t) => {
  const { h, a, tok } = await legacyEnv(t, { claude: false })
  const r = await runCli(h, ['install', '--url', a.url])
  assert.equal(r.code, 0, r.out); assert.match(r.out, /找不到 claude 命令/); assert.match(r.out, /原样保留/)
  assert.ok(active(a, tok, 'claude-code'), '没吊销')
  assert.ok(JSON.parse(rd(h.cursorCfg)).mcpServers.haki); assert.match(rd(h.codexCfg), /haki-cli begin/)
  assert.equal(JSON.parse(rd(h.state)).tools.find((x) => x.tool === 'claude-code').result.state, 'skipped')
  assert.equal(exists(h.legacyDir), false)
})

test('低：备份一开始就是 600（即使事后 chmod 不起作用）', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'haki-bak-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const f = path.join(dir, 'c.json'); fs.writeFileSync(f, 'x', { mode: 0o644 }); fs.chmodSync(f, 0o644)
  const ctx = makeCtx({ home: dir, env: {} })
  const real = fs.chmodSync
  fs.chmodSync = () => {}
  try { const b = backupFile(ctx, f); assert.equal(mode(b), 0o600); assert.equal(rd(b), 'x') } finally { fs.chmodSync = real }
})

test('低：SKILL 里的命令前缀按安装方式填，另一种写法写在括号里', async (t) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'haki-src-')); t.after(() => fs.rmSync(d, { recursive: true, force: true }))
  const mk = (resolved) => { const nm = path.join(d, String(Math.random()), 'node_modules'); fs.mkdirSync(path.join(nm, 'haki-cli', 'lib'), { recursive: true }); if (resolved) fs.writeFileSync(path.join(nm, '.package-lock.json'), JSON.stringify({ packages: { 'node_modules/haki-cli': { resolved } } })); return path.join(nm, 'haki-cli', 'lib') }
  assert.equal(installSource(mk('git+ssh://git@github.com/wangliang813565-ops/haki-cli.git#abc')), 'git')
  assert.equal(installSource(mk('https://registry.npmjs.org/haki-cli/-/haki-cli-0.2.0.tgz')), 'npm')
  assert.equal(installSource(mk(null)), 'unknown')
  assert.equal(installSource(d), 'unknown')
  const { h, a } = await legacyEnv(t)
  assert.equal((await runCli(h, ['install', '--url', a.url])).code, 0)
  const md = rd(path.join(h.home, '.claude', 'skills', 'haki', 'SKILL.md'))
  assert.ok(md.includes('npx haki-cli@0.2.0 status') && md.includes('npx --allow-git=root github:'), md.slice(-300))
  assert.doesNotMatch(md, /\{\{/)
})

test('低：README 的 git 前提中英一致，迁移一节写明例外，平台说明写“测试环境”', async (t) => {
  const md = rd(path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'README.md'))
  assert.match(md, /macOS（测试环境）/); assert.doesNotMatch(md, /macOS 已实测/); assert.match(md, /Tested in a macOS test environment/)
  assert.match(md, /只有用 GitHub 备用方式运行时/); assert.match(md, /Git is needed only if you use the GitHub fallback/)
  assert.match(md, /重新接入/); assert.match(md, /prev|没做完的重新接入/)
})

test('迁移后再 install --force：正常走重新接入，没有旧名残留', async (t) => {
  const { h, a } = await legacyEnv(t, {}, { approveOnCreate: true })
  assert.equal((await runCli(h, ['install', '--url', a.url])).code, 0)
  const r = await runCli(h, ['install', '--url', a.url, '--force', '--wait', '5'])
  assert.equal(r.code, 0, r.out); assert.equal(a.connectPosts().length, 1)
  assert.equal(exists(h.legacyDir), false)
  const s = await runCli(h, ['status'])
  assert.equal(s.code, 0, s.out); assert.doesNotMatch(s.out, /旧名/)
})
