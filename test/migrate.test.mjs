// 旧名（litcell-cli v0.1.x）到 haki-cli 的迁移。旧版产物两种来源：仓库里的 v0.1.1 装完后快照夹具，和用 git 标签 v0.1.1 的真代码现装。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { startAgent } from './helpers/fake-agent.mjs'
import { setupHome, runCli, runLegacy, legacyCliPath, materializeLegacy, snapshot, sha, rd, exists, mode, DARWIN, ROOT } from './helpers/harness.mjs'

const FIXTURE = fileURLToPath(new URL('./fixtures/legacy-v0.1.1', import.meta.url))
const origText = (tool) => JSON.parse(fs.readFileSync(path.join(FIXTURE, '.litcell', 'orig', tool + '.json'), 'utf8')).text
const TOOLS = ['claude-code', 'codex', 'cursor'].concat(DARWIN ? ['claude-desktop'] : [])
const store = (h) => (exists(h.store) ? JSON.parse(rd(h.store)) : {})
const snap = (h) => snapshot(h.home, [h.store])
const origCfg = (h) => [[h.codexCfg, origText('codex')], [h.cursorCfg, origText('cursor')]].concat(DARWIN ? [[h.desktopCfg, origText('claude-desktop')]] : [])
const tokDir = (h, d) => path.join(h.home, d, 'tokens')

async function legacyEnv(t, o = {}, ao = {}) {
  const h = setupHome(o), a = await startAgent(ao)
  t.after(async () => { try { await a.close() } catch { /* 已关 */ } h.cleanup() })
  const tok = materializeLegacy(h, a)
  return { h, a, tok }
}

/** 迁移完成后的样子：四家配置只有新名项、令牌字节不变、旧目录没了、没有发新申请。 */
function assertMigrated(h, a, tok, tools = TOOLS) {
  assert.equal(a.connectPosts().length, 0, '不能发新申请')
  assert.equal(exists(h.legacyDir), false)
  assert.equal(exists(path.join(h.home, '.claude', 'skills', 'litcell')), false)
  assert.equal(exists(path.join(h.home, '.codex', 'skills', 'litcell')), false)
  assert.ok(exists(path.join(h.home, '.claude', 'skills', 'haki', '.installed-by-haki-cli')))
  assert.equal(exists(path.join(h.home, '.codex', 'skills', 'haki', '.installed-by-haki-cli')), tools.includes('codex'))
  assert.equal(exists(path.join(h.home, '.haki', 'migrate.json')), false)
  const st = JSON.parse(rd(h.state))
  assert.equal(st.status, 'done'); assert.ok(st.migratedFrom); assert.equal(st.url, a.url)
  assert.equal(st.tools[0].tokenFile, path.join(h.home, '.haki', 'tokens', st.tools[0].tool + '.token'))
  assert.equal(mode(h.state), 0o600)
  for (const tool of tools) assert.equal(rd(path.join(tokDir(h, '.haki'), tool + '.token')), tok[tool], tool)
  if (tools.includes('claude-code')) {
    const s = store(h)
    assert.equal(s.litcell, undefined); assert.equal(s.haki.url, a.url + '/mcp')
    assert.ok(s.haki.args.includes('Authorization: Bearer ' + tok['claude-code']))
  }
  if (tools.includes('codex')) {
    const c = rd(h.codexCfg)
    assert.ok(c.includes('# >>> haki-cli begin') && c.includes('[mcp_servers.haki]') && c.includes(tok.codex))
    assert.equal(/litcell/.test(c), false); assert.ok(c.startsWith('model = "gpt-x"'))
  }
  if (tools.includes('cursor')) {
    const j = JSON.parse(rd(h.cursorCfg))
    assert.equal(j.mcpServers.litcell, undefined); assert.equal(j.mcpServers.haki.headers.Authorization, 'Bearer ' + tok.cursor)
    assert.deepEqual(Object.keys(j.mcpServers), ['other', 'haki'])
  }
  if (DARWIN && tools.includes('claude-desktop')) {
    const j = JSON.parse(rd(h.desktopCfg)), e = j.mcpServers.haki
    assert.equal(j.mcpServers.litcell, undefined); assert.equal(j.preferences.theme, 'dark')
    assert.deepEqual(e.args, [path.join(h.home, '.haki', 'connect.mjs')])
    assert.equal(e.env.HAKI_URL, a.url + '/mcp'); assert.equal(e.env.HAKI_TOKEN_FILE, path.join(h.home, '.haki', 'tokens', 'claude-desktop.token'))
    assert.equal(Object.keys(e.env).length, 2)
    assert.ok(rd(path.join(h.home, '.haki', 'connect.mjs')).includes('HAKI_URL'))
  }
}

const noSecrets = (out, tok) => { for (const k of Object.keys(tok)) assert.equal(out.includes(tok[k]), false); assert.equal(/亮格|Litcell/.test(out), false) }

test('迁移主路径：只有 haki 项、令牌字节不变、不发新申请、旧目录删除、新记录路径正确', async (t) => {
  const { h, a, tok } = await legacyEnv(t)
  const r = await runCli(h, ['install', '--url', a.url, '--only', 'codex', '--force'])
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /迁移完成/); assert.match(r.out, /重启/); assert.match(r.out, /mcp__haki__/)
  assert.match(r.out, /没有理会 --only、--force/)
  assertMigrated(h, a, tok)
  noSecrets(r.out, tok)
  // 迁移后接入照常可用：status 全绿
  const s = await runCli(h, ['status'])
  assert.equal(s.code, 0, s.out); assert.match(s.out, /连得上，3 个工具/)
  assert.equal(/旧名/.test(s.out), false)
  // 备份：这次迁移做的是新后缀，权限 600
  const baks = fs.readdirSync(path.dirname(h.cursorCfg)).filter((n) => n.startsWith('mcp.json.bak-haki-'))
  assert.ok(baks.length >= 1); for (const b of baks) assert.equal(mode(path.join(path.dirname(h.cursorCfg), b)), 0o600)
  // 再运行一次：已经接入过，不再迁移
  const r2 = await runCli(h, ['install', '--url', a.url])
  assert.equal(r2.code, 0); assert.match(r2.out, /已经接入过/); assert.equal(a.connectPosts().length, 0)
})

test('migrate 命令：只做迁移；没有旧记录时说明并退出 0', async (t) => {
  const { h, a, tok } = await legacyEnv(t)
  const r = await runCli(h, ['migrate'])
  assert.equal(r.code, 0, r.out); assertMigrated(h, a, tok)
  const r2 = await runCli(h, ['migrate'])
  assert.equal(r2.code, 0); assert.match(r2.out, /没有需要迁移的内容/)
  const h0 = setupHome(); t.after(() => h0.cleanup())
  const r3 = await runCli(h0, ['migrate'])
  assert.equal(r3.code, 0); assert.match(r3.out, /没有需要迁移的内容/); assert.equal(exists(path.join(h0.home, '.haki')), false)
})

test('install --dry-run 遇到旧记录：只打印迁移计划，不写文件、不联网', async (t) => {
  const { h, a } = await legacyEnv(t)
  const before = snap(h), n = a.requests.length
  const r = await runCli(h, ['install', '--dry-run', '--url', a.url])
  assert.equal(r.code, 0, r.out); assert.match(r.out, /dry-run.*旧名/); assert.match(r.out, /不发新申请/)
  assert.deepEqual(snap(h), before); assert.equal(a.requests.length, n)
})

test('卸载还原：旧版装、新版迁移、新版卸载：配置和最初接入前逐字一致', async (t) => {
  const { h, a, tok } = await legacyEnv(t)
  assert.equal((await runCli(h, ['install', '--url', a.url])).code, 0)
  const r = await runCli(h, ['uninstall'])
  assert.equal(r.code, 0, r.out); noSecrets(r.out, tok)
  for (const [f, text] of origCfg(h)) assert.equal(rd(f), text, f)
  assert.deepEqual(store(h), {})
  for (const d of ['.haki', '.litcell']) assert.equal(exists(path.join(h.home, d)), false)
  for (const c of ['.claude', '.codex']) for (const n of ['haki', 'litcell']) assert.equal(exists(path.join(h.home, c, 'skills', n)), false)
  assert.ok(a.disconnects >= TOOLS.length)
  assert.match(r.out, /\.bak-haki-/); assert.match(r.out, /\.bak-litcell-/)
})

test('等批：旧记录在等批，迁移只搬记录，不写配置、不发新申请；批准后按新名写完', async (t) => {
  const h = setupHome(), a = await startAgent()
  t.after(async () => { await a.close(); h.cleanup() })
  if (!legacyCliPath()) return t.skip('没有 v0.1.1 标签')
  const r0 = await runLegacy(h, ['install', '--url', a.url, '--wait', '0'])
  assert.equal(r0.code, 0, r0.out); assert.equal(JSON.parse(rd(h.legacyState)).status, 'pending')
  assert.equal(a.connectPosts().length, 1)
  const cfgBefore = [h.codexCfg, h.cursorCfg].map((f) => (exists(f) ? rd(f) : null))
  const r = await runCli(h, ['migrate'])
  assert.equal(r.code, 0, r.out); assert.match(r.out, /继续等原来那张申请/)
  assert.equal(a.connectPosts().length, 1, '没有新申请')
  assert.equal(exists(h.legacyDir), false)
  const st = JSON.parse(rd(h.state)); assert.equal(st.status, 'pending'); assert.ok(st.nonce); assert.ok(st.migratedFrom)
  assert.deepEqual([h.codexCfg, h.cursorCfg].map((f) => (exists(f) ? rd(f) : null)), cfgBefore)
  assert.ok(exists(path.join(tokDir(h, '.haki'), 'codex.pending')))
  a.approveAll()
  const r2 = await runCli(h, ['install', '--url', a.url])
  assert.equal(r2.code, 0, r2.out); assert.equal(a.connectPosts().length, 1)
  assert.match(rd(h.codexCfg), /# >>> haki-cli begin/); assert.equal(/litcell/.test(rd(h.codexCfg)), false)
  assert.equal(JSON.parse(rd(h.state)).status, 'done')
  assert.equal(exists(path.join(h.home, '.claude', 'skills', 'litcell')), false)
})

test('等批：install 迁移后接着等原来那张申请（批准用事件触发）', async (t) => {
  const h = setupHome(), a = await startAgent({ approveOnStatusN: 2 })
  t.after(async () => { await a.close(); h.cleanup() })
  if (!legacyCliPath()) return t.skip('没有 v0.1.1 标签')
  const r0 = await runLegacy(h, ['install', '--url', a.url, '--wait', '0'])
  assert.equal(r0.code, 0, r0.out)
  const r = await runCli(h, ['install', '--url', a.url, '--force', '--wait', '10'])
  assert.equal(r.code, 0, r.out); assert.equal(a.connectPosts().length, 1); assert.equal(a.withdraws.length, 0, '--force 在迁移时不生效，申请没被撤回')
  assert.equal(JSON.parse(rd(h.state)).status, 'done'); assert.equal(exists(h.legacyDir), false)
})

test('已批准但没写完：旧名项清掉，全部按新名写完', async (t) => {
  const { h, a, tok } = await legacyEnv(t)
  // 造成：批准了，claude-code 写完、codex 写到一半，cursor 和桌面版还没写（配置回到最初的样子）
  const st = JSON.parse(rd(h.legacyState))
  st.status = 'approved'; st.nonce = 'a'.repeat(32); delete st.finishedAt; delete st.skills
  for (const x of st.tools) x.result = x.tool === 'claude-code' ? { state: 'connected' } : x.tool === 'codex' ? { state: 'writing' } : undefined
  for (const x of st.tools) if (x.result === undefined) delete x.result
  fs.writeFileSync(h.legacyState, JSON.stringify(st, null, 2))
  fs.writeFileSync(h.cursorCfg, origText('cursor'))
  if (DARWIN) fs.writeFileSync(h.desktopCfg, origText('claude-desktop'))
  fs.rmSync(path.join(h.legacyDir, 'orig', 'cursor.json')); if (DARWIN) fs.rmSync(path.join(h.legacyDir, 'orig', 'claude-desktop.json'))
  const r = await runCli(h, ['install', '--url', a.url])
  assert.equal(r.code, 0, r.out); assert.match(r.out, /接着把配置写完/)
  assertMigrated(h, a, tok); assert.equal(rd(h.codexCfg).includes('litcell'), false)
  assert.equal(JSON.parse(rd(h.state)).status, 'done')
})

test('中途失败：第 4 步某个工具写不进去，回滚后和迁移前逐字一致，退出码 1', async (t) => {
  if (typeof process.getuid === 'function' && process.getuid() === 0) return t.skip('root 不受目录权限限制')
  const { h, a } = await legacyEnv(t)
  const before = snap(h)
  const cursorDir = path.dirname(h.cursorCfg), m0 = fs.statSync(cursorDir).mode & 0o777
  fs.chmodSync(cursorDir, 0o500)
  const r = await runCli(h, ['install', '--url', a.url])
  fs.chmodSync(cursorDir, m0)
  assert.equal(r.code, 1, r.out); assert.match(r.out, /迁移出错/); assert.match(r.out, /已回滚/)
  assert.deepEqual(snap(h), before)
  assert.equal(a.connectPosts().length, 0)
  // 修好以后再来：能迁移成功
  const r2 = await runCli(h, ['install', '--url', a.url])
  assert.equal(r2.code, 0, r2.out); assert.equal(exists(h.legacyDir), false)
})

for (const step of ['log', 'copy', 'write', 'swap', 'skills', 'state', 'clean']) {
  test(`被杀掉（${step} 之后）：重跑 install 接着做完`, async (t) => {
    const { h, a, tok } = await legacyEnv(t)
    const k = await runCli(h, ['install', '--url', a.url], { env: { HAKI_MIGRATE_KILL_AT: step } })
    assert.equal(k.sig, 'SIGKILL', k.out)
    assert.ok(exists(path.join(h.home, '.haki', 'migrate.json')))
    const r = await runCli(h, ['install', '--url', a.url])
    assert.equal(r.code, 0, r.out); assertMigrated(h, a, tok)
    // 迁移做完后卸载，仍然还原到最初接入前的原文
    assert.equal((await runCli(h, ['uninstall'])).code, 0)
    for (const [f, text] of origCfg(h)) assert.equal(rd(f), text, f)
  })
  test(`被杀掉（${step} 之后）：改跑 uninstall 新旧一起清干净`, async (t) => {
    const { h, a, tok } = await legacyEnv(t)
    const k = await runCli(h, ['install', '--url', a.url], { env: { HAKI_MIGRATE_KILL_AT: step } })
    assert.equal(k.sig, 'SIGKILL', k.out)
    const r = await runCli(h, ['uninstall'])
    assert.equal(r.code, 0, r.out); noSecrets(r.out, tok)
    for (const d of ['.haki', '.litcell']) assert.equal(exists(path.join(h.home, d)), false)
    for (const [f, text] of origCfg(h)) assert.equal(rd(f), text, f)
    assert.deepEqual(store(h), {})
    for (const c of ['.claude', '.codex']) for (const n of ['haki', 'litcell']) assert.equal(exists(path.join(h.home, c, 'skills', n)), false)
    assert.equal(a.connectPosts().length, 0)
  })
}

test('别人的 haki 同名项：预检整体停下，所有文件未改动，退出码 1', async (t) => {
  const variants = {
    cursor: (h) => { const j = JSON.parse(rd(h.cursorCfg)); j.mcpServers.haki = { url: 'https://other.example/mcp' }; fs.writeFileSync(h.cursorCfg, JSON.stringify(j, null, 2) + '\n') },
    codex: (h) => fs.appendFileSync(h.codexCfg, '\n[mcp_servers.haki]\nurl = "https://other.example/mcp"\n'),
    'claude-code': (h) => { const s = store(h); s.haki = { url: 'https://other.example/mcp', args: [] }; fs.writeFileSync(h.store, JSON.stringify(s)) },
    ...(DARWIN ? { 'claude-desktop': (h) => { const j = JSON.parse(rd(h.desktopCfg)); j.mcpServers.haki = { command: 'x' }; fs.writeFileSync(h.desktopCfg, JSON.stringify(j, null, 2) + '\n') } } : {}),
  }
  for (const [tool, mk] of Object.entries(variants)) {
    const { h, a } = await legacyEnv(t)
    mk(h)
    const before = snap(h)
    const r = await runCli(h, ['install', '--url', a.url])
    assert.equal(r.code, 1, tool + r.out); assert.match(r.out, /别人的 haki|已有别人的/); assert.match(r.out, /没有改动任何东西/)
    assert.deepEqual(snap(h), before, tool)
  }
})

test('别人的 litcell（地址不同）：迁移和卸载都不动，其余工具照常迁移', async (t) => {
  const { h, a, tok } = await legacyEnv(t)
  const j = JSON.parse(rd(h.cursorCfg)); j.mcpServers.litcell = { url: 'https://other.example/mcp' }
  const foreign = JSON.stringify(j, null, 2) + '\n'
  fs.writeFileSync(h.cursorCfg, foreign)
  const r = await runCli(h, ['install', '--url', a.url])
  assert.equal(r.code, 0, r.out); assert.match(r.out, /Cursor：旧配置已经不在或不是本工具写的/)
  assert.equal(rd(h.cursorCfg), foreign)
  assertMigrated(h, a, tok, TOOLS.filter((x) => x !== 'cursor'))
  const u = await runCli(h, ['uninstall'])
  assert.equal(u.code, 0, u.out); assert.equal(rd(h.cursorCfg), foreign)
})

test('别人的 Skill：skills/haki 无标记不覆盖；skills/litcell 无标记不删', async (t) => {
  const { h, a } = await legacyEnv(t)
  const mine = path.join(h.home, '.claude', 'skills', 'haki'); fs.mkdirSync(mine, { recursive: true }); fs.writeFileSync(path.join(mine, 'SKILL.md'), 'someone else')
  fs.rmSync(path.join(h.home, '.codex', 'skills', 'litcell', '.installed-by-litcell-cli'))
  const r = await runCli(h, ['install', '--url', a.url])
  assert.equal(r.code, 0, r.out); assert.match(r.out, /不是本工具装的，没有覆盖/)
  assert.equal(rd(path.join(mine, 'SKILL.md')), 'someone else')
  assert.ok(exists(path.join(h.home, '.codex', 'skills', 'litcell', 'SKILL.md')))
  assert.equal(exists(path.join(h.home, '.claude', 'skills', 'litcell')), false)
})

test('令牌已吊销：该工具清掉并提示重新接入，其余迁移成功', async (t) => {
  const { h, a, tok } = await legacyEnv(t)
  a.active.delete(sha(tok.codex))
  const r = await runCli(h, ['install', '--url', a.url])
  assert.equal(r.code, 0, r.out); assert.match(r.out, /Codex：令牌已被吊销，没有迁移/); assert.match(r.out, /install --force/)
  assertMigrated(h, a, tok, TOOLS.filter((x) => x !== 'codex'))
  assert.equal(/litcell|haki-cli begin/.test(rd(h.codexCfg)), false)
  assert.equal(exists(path.join(tokDir(h, '.haki'), 'codex.token')), false)
  const st = JSON.parse(rd(h.state)); assert.equal(st.tools.find((x) => x.tool === 'codex').result.state, 'skipped')
})

test('智能体连不上：预检停下，零改动，退出码 1', async (t) => {
  const { h, a } = await legacyEnv(t)
  await a.close()
  const before = snap(h)
  const r = await runCli(h, ['install', '--url', a.url])
  assert.equal(r.code, 1, r.out); assert.match(r.out, /连不上智能体/); assert.match(r.out, /没有改动任何东西/)
  assert.deepEqual(snap(h), before)
})

test('旧记录损坏：不迁移，退出码 1；uninstall 只清能认出的', async (t) => {
  const { h, a, tok } = await legacyEnv(t)
  fs.writeFileSync(h.legacyState, '{坏的')
  const before = snap(h)
  const r = await runCli(h, ['install', '--url', a.url])
  assert.equal(r.code, 1, r.out); assert.match(r.out, /损坏/); assert.deepEqual(snap(h), before)
  const u = await runCli(h, ['uninstall', '--url', a.url])
  assert.equal(u.code, 0, u.out); noSecrets(u.out, tok)
  assert.equal(exists(h.legacyDir), false); assert.equal(rd(h.codexCfg), origText('codex'))
  assert.equal(JSON.parse(rd(h.cursorCfg)).mcpServers.litcell, undefined)
})

test('新旧记录并存、没有迁移日志：不合并；uninstall --legacy-only 只清旧的，新的还能用', async (t) => {
  const { h, a, tok } = await legacyEnv(t)
  assert.equal((await runCli(h, ['install', '--url', a.url])).code, 0)
  const newCodex = rd(h.codexCfg)
  // 旧名那一套又冒出来（比如又跑了一次旧版）：一个独立的记录，令牌另外一枚
  const extra = 'mat' + '_' + 'Z'.repeat(48); a.allowToken(extra)
  fs.mkdirSync(path.join(h.legacyDir, 'tokens'), { recursive: true })
  fs.writeFileSync(h.legacyState, JSON.stringify({ v: 1, url: a.url, id: 'C' + '1'.repeat(32), status: 'done', tools: [{ tool: 'codex', name: 'x-codex', result: { state: 'connected' } }] }))
  fs.writeFileSync(path.join(h.legacyDir, 'tokens', 'codex.token'), extra)
  fs.appendFileSync(h.codexCfg, `\n# >>> litcell-cli begin\n[mcp_servers.litcell]\nurl = "${a.url}/mcp"\nhttp_headers = { Authorization = "Bearer ${extra}" }\n# <<< litcell-cli end\n`)
  const r = await runCli(h, ['install', '--url', a.url])
  assert.equal(r.code, 0, r.out); assert.match(r.out, /已经接入过/); assert.match(r.out, /没有合并/); assert.ok(exists(h.legacyState))
  const s = await runCli(h, ['status'])
  assert.equal(s.code, 0, s.out); assert.match(s.out, /旧名/); assert.match(s.out, /uninstall/)
  const u = await runCli(h, ['uninstall', '--legacy-only'])
  assert.equal(u.code, 0, u.out); assert.equal(exists(h.legacyDir), false)
  assert.equal(/litcell/.test(rd(h.codexCfg)), false); assert.ok(rd(h.codexCfg).includes('# >>> haki-cli begin'))
  assert.equal(rd(h.codexCfg).replace(/\n$/, ''), newCodex.replace(/\n$/, ''))
  assert.ok(exists(h.state)); assert.equal((await runCli(h, ['status'])).code, 0)
  const again = await runCli(h, ['uninstall', '--legacy-only'])
  assert.equal(again.code, 0); assert.match(again.out, /没有发现旧名/)
})

test('没有记录、只剩旧名残留：status 列出，uninstall 清掉带证据的', async (t) => {
  const { h, a } = await legacyEnv(t)
  fs.rmSync(h.legacyDir, { recursive: true })
  const s = await runCli(h, ['status'])
  assert.equal(s.code, 1, s.out); assert.match(s.out, /旧名/); assert.match(s.out, /Codex/); assert.match(s.out, /Skill/)
  const before = snap(h)
  const d = await runCli(h, ['install', '--dry-run', '--url', a.url])
  assert.equal(d.code, 0, d.out); assert.deepEqual(snap(h), before)
  const u = await runCli(h, ['uninstall', '--legacy-only'])
  assert.equal(u.code, 0, u.out)
  assert.equal(/litcell/.test(rd(h.codexCfg)), false)
  for (const c of ['.claude', '.codex']) assert.equal(exists(path.join(h.home, c, 'skills', 'litcell')), false)
  if (DARWIN) assert.equal(JSON.parse(rd(h.desktopCfg)).mcpServers?.litcell, undefined)
})

test('备份：旧后缀备份不被清理，只留 3 份只数新后缀', async (t) => {
  const { h, a } = await legacyEnv(t)
  const dir = path.dirname(h.cursorCfg)
  for (let i = 1; i <= 5; i++) fs.writeFileSync(path.join(dir, `mcp.json.bak-litcell-2026010${i}000000000`), 'old' + i)
  for (let i = 1; i <= 3; i++) fs.writeFileSync(path.join(dir, `mcp.json.bak-haki-2026010${i}000000000`), 'new' + i)
  const r = await runCli(h, ['install', '--url', a.url])
  assert.equal(r.code, 0, r.out)
  const names = fs.readdirSync(dir)
  assert.equal(names.filter((n) => n.includes('.bak-litcell-')).length, 5)
  assert.equal(names.filter((n) => n.includes('.bak-haki-')).length, 3)
  assert.ok(names.includes('mcp.json.bak-haki-20260103000000000') === true)
  for (const n of names.filter((x) => x.includes('.bak-haki-') && !x.includes('2026010'))) assert.equal(mode(path.join(dir, n)), 0o600)
})

test('锁：旧锁被活进程持有时迁移拒绝，零改动', async (t) => {
  const { h, a } = await legacyEnv(t)
  fs.mkdirSync(path.join(h.legacyDir, 'lock')); fs.writeFileSync(path.join(h.legacyDir, 'lock', 'pid'), JSON.stringify({ pid: process.pid }))
  const before = snap(h)
  const r = await runCli(h, ['install', '--url', a.url])
  assert.equal(r.code, 1, r.out); assert.match(r.out, /正在运行/)
  assert.deepEqual(snap(h), before)
})

test('输出：帮助里没有旧名，带 npm 主命令和 GitHub 备用命令', async (t) => {
  const h = setupHome(); t.after(() => h.cleanup())
  const r = await runCli(h, ['help'])
  assert.equal(r.code, 0); assert.match(r.out, /^HAKI\. 接入工具 haki-cli 0\.2\.0/)
  assert.equal(/亮格|Litcell/.test(r.out), false)
  assert.match(r.out, /npx haki-cli@0\.2\.0 install/); assert.match(r.out, /npx --allow-git=root github:wangliang813565-ops\/haki-cli#v0\.2\.0/)
  assert.match(r.out, /migrate/); assert.match(r.out, /--legacy-only/)
})

// ---------------------------------------------------------------- 旧版真代码
const haveLegacy = () => !!legacyCliPath()

async function realLegacyInstall(t) {
  const h = setupHome(), a = await startAgent({ approveOnCreate: true })
  t.after(async () => { await a.close(); h.cleanup() })
  fs.writeFileSync(h.codexCfg, 'model = "gpt-x"\n', { mode: 0o644 })
  fs.writeFileSync(h.cursorCfg, JSON.stringify({ mcpServers: { other: { url: 'https://other.example/mcp' } } }, null, 2) + '\n', { mode: 0o644 })
  if (DARWIN) fs.writeFileSync(h.desktopCfg, '{\n  "preferences": { "theme": "dark" }\n}\n', { mode: 0o644 })
  const pre = origCfg0(h)
  const r = await runLegacy(h, ['install', '--url', a.url])
  assert.equal(r.code, 0, r.out)
  const tok = Object.fromEntries(TOOLS.map((x) => [x, rd(path.join(tokDir(h, '.litcell'), x + '.token'))]))
  return { h, a, pre, tok }
}
const origCfg0 = (h) => Object.fromEntries([h.codexCfg, h.cursorCfg].concat(DARWIN ? [h.desktopCfg] : []).map((f) => [f, rd(f)]))

test('旧版真代码：用 v0.1.1 现装一遍再迁移，令牌沿用，卸载后还原到旧版装之前', async (t) => {
  if (!haveLegacy()) return t.skip('没有 v0.1.1 标签')
  const { h, a, pre, tok } = await realLegacyInstall(t)
  assert.equal(a.connectPosts().length, 1)
  const r = await runCli(h, ['install', '--url', a.url])
  assert.equal(r.code, 0, r.out); noSecrets(r.out, tok)
  assert.equal(a.connectPosts().length, 1, '迁移没有发新申请')
  assert.equal(exists(h.legacyDir), false); assert.equal(exists(path.join(h.home, '.claude', 'skills', 'litcell')), false)
  for (const x of TOOLS) assert.equal(rd(path.join(tokDir(h, '.haki'), x + '.token')), tok[x])
  assert.match(rd(h.codexCfg), /\[mcp_servers\.haki\]/); assert.equal(/litcell/.test(rd(h.codexCfg) + rd(h.cursorCfg)), false)
  assert.ok(store(h).haki); assert.equal(store(h).litcell, undefined)
  const s = await runCli(h, ['status'])
  assert.equal(s.code, 0, s.out)
  const u = await runCli(h, ['uninstall'])
  assert.equal(u.code, 0, u.out)
  for (const [f, text] of Object.entries(pre)) assert.equal(rd(f), text, f)
  assert.deepEqual(store(h), {}); assert.equal(exists(path.join(h.home, '.haki')), false)
})

test('旧版真代码：旧版装完后用户改过配置文件，迁移后卸载只删我们那一项，不覆盖用户的改动', async (t) => {
  if (!haveLegacy()) return t.skip('没有 v0.1.1 标签')
  const { h, a } = await realLegacyInstall(t)
  const j = JSON.parse(rd(h.cursorCfg)); j.mcpServers.mine = { url: 'https://mine.example/mcp' }; fs.writeFileSync(h.cursorCfg, JSON.stringify(j, null, 2) + '\n')
  assert.equal((await runCli(h, ['install', '--url', a.url])).code, 0)
  assert.equal((await runCli(h, ['uninstall'])).code, 0)
  const after = JSON.parse(rd(h.cursorCfg))
  assert.deepEqual(Object.keys(after.mcpServers).sort(), ['mine', 'other'])
})

// ---------------------------------------------------------------- npm 包
test('npm 包：pack 出 tarball，装到临时目录，用装出来的 bin 迁移旧版（GitHub 版）装过的家目录', async (t) => {
  if (!haveLegacy()) return t.skip('没有 v0.1.1 标签')
  const npm = path.join(path.dirname(process.execPath), 'npm')
  if (!exists(npm)) return t.skip('找不到 npm')
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'haki-pack-')); t.after(() => fs.rmSync(work, { recursive: true, force: true }))
  const env = { ...process.env, PATH: path.dirname(process.execPath) + path.delimiter + process.env.PATH, npm_config_cache: path.join(work, 'cache'), npm_config_update_notifier: 'false' }
  const pk = spawnSync(npm, ['pack', '--json', '--pack-destination', work, '--ignore-scripts'], { cwd: ROOT, env, encoding: 'utf8' })
  assert.equal(pk.status, 0, pk.stderr)
  const info = JSON.parse(pk.stdout)[0]
  const files = info.files.map((f) => f.path)
  assert.equal(files.some((f) => f.startsWith('test/') || f.startsWith('.git')), false)
  for (const need of ['LICENSE', 'bin/haki-cli.mjs', 'lib/migrate.mjs', 'lib/names.mjs', 'skill/haki/SKILL.md', 'assets/connect.mjs', 'README.md', 'package.json']) assert.ok(files.includes(need), need)
  const inst = path.join(work, 'inst'); fs.mkdirSync(inst)
  const ins = spawnSync(npm, ['install', '--prefix', inst, path.join(work, info.filename), '--offline', '--no-audit', '--no-fund', '--ignore-scripts'], { env, encoding: 'utf8' })
  assert.equal(ins.status, 0, ins.stderr)
  const bin = path.join(inst, 'node_modules', '.bin', 'haki-cli')
  assert.ok(exists(bin), '装出来的 bin 在')
  const { h, a, tok } = await realLegacyInstall(t)
  const r = await runCli(h, ['install', '--url', a.url], { cli: fs.realpathSync(bin) })
  assert.equal(r.code, 0, r.out); assert.match(r.out, /迁移完成/)
  assert.equal(a.connectPosts().length, 1, '没有新申请')
  for (const x of TOOLS) assert.equal(rd(path.join(tokDir(h, '.haki'), x + '.token')), tok[x])
  assert.equal(exists(h.legacyDir), false); noSecrets(r.out, tok)
  assert.match(rd(path.join(h.home, '.codex', 'skills', 'haki', 'SKILL.md')), /npx haki-cli@0\.2\.0 status/)
  const s = await runCli(h, ['status'], { cli: fs.realpathSync(bin) })
  assert.equal(s.code, 0, s.out)
})
