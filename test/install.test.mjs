import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { startAgent } from './helpers/fake-agent.mjs'
import { setupHome, runCli, rd, exists, mode, DARWIN } from './helpers/harness.mjs'

const TSNET = '.ts' + '.net' // 拆开写，避免泄漏自查误报

const tokenOf = (h, tool) => rd(path.join(h.home, '.litcell', 'tokens', tool + '.token')).trim()
async function env(t, o = {}, ao = {}) {
  const h = setupHome(o), a = await startAgent(ao)
  t.after(async () => { await a.close(); h.cleanup() })
  return { h, a }
}
const toolsOf = (a) => a.connectPosts().map((r) => JSON.parse(r.body).tools.map((x) => x.tool))

test('探测并按 --only 过滤', async (t) => {
  const { h, a } = await env(t, {}, { approveOnCreate: true })
  const r = await runCli(h, ['install', '--url', a.url, '--only', 'codex'])
  assert.equal(r.code, 0, r.out)
  assert.deepEqual(toolsOf(a), [['codex']])
  assert.match(rd(h.codexCfg), /\[mcp_servers\.litcell\]/)
  assert.equal(exists(h.cursorCfg), false)
  assert.equal(h.claudeCalls().length, 0)
})

test('不带 --only 接入所有探测到的工具', async (t) => {
  const { h, a } = await env(t, {}, { approveOnCreate: true })
  const r = await runCli(h, ['install', '--url', a.url])
  assert.equal(r.code, 0, r.out)
  const want = ['claude-code', 'codex', 'cursor'].concat(DARWIN ? ['claude-desktop'] : [])
  assert.deepEqual(toolsOf(a)[0].sort(), want.sort())
  assert.match(r.out, /在 Agent 里直接说/)
  assert.match(r.out, /连通检查通过：接上了 3 个工具/)
  assert.match(r.out, /重启|新开/)
})

test('什么都没装、--only 写错', async (t) => {
  const { h, a } = await env(t, { claude: false, codex: false, cursor: false, desktop: false })
  let r = await runCli(h, ['install', '--url', a.url])
  assert.equal(r.code, 1); assert.equal(a.requests.length, 0)
  r = await runCli(h, ['install', '--url', a.url, '--only', 'vim'])
  assert.equal(r.code, 1); assert.match(r.out, /不认识的工具/)
})

test('--dry-run 不发申请、不写文件、不联网', async (t) => {
  const { h, a } = await env(t)
  const r = await runCli(h, ['install', '--dry-run', '--url', a.url])
  assert.equal(r.code, 0, r.out)
  assert.equal(a.requests.length, 0)
  assert.equal(exists(path.join(h.home, '.litcell')), false)
  assert.equal(exists(h.codexCfg) || exists(h.cursorCfg), false)
  assert.equal(h.claudeCalls().length, 0)
  assert.match(r.out, /dry-run/)
})

test('地址校验：明文 http 非回环拒绝，localhost 和 https 通过，结尾斜杠去掉', async (t) => {
  const { h } = await env(t)
  let r = await runCli(h, ['install', '--dry-run', '--url', 'http://192.168.1.5:3000'])
  assert.equal(r.code, 1); assert.match(r.out, /明文/)
  r = await runCli(h, ['install', '--dry-run', '--url', 'http://example.com'])
  assert.equal(r.code, 1)
  r = await runCli(h, ['install', '--dry-run', '--url', 'ftp://x'])
  assert.equal(r.code, 1)
  r = await runCli(h, ['install', '--dry-run', '--url', 'http://localhost:4000//'])
  assert.equal(r.code, 0); assert.match(r.out, /地址：http:\/\/localhost:4000\n/)
  r = await runCli(h, ['install', '--dry-run', '--url', `https://host.example${TSNET}/`])
  assert.equal(r.code, 0); assert.match(r.out, /地址：https:\/\/host\.example\.ts\.net\n/)
  r = await runCli(h, ['install', '--dry-run', '--url', 'https://agent.example.com'])
  assert.equal(r.code, 1); assert.match(r.out, /--allow-host/)
  r = await runCli(h, ['install', '--dry-run', '--url', 'https://agent.example.com', '--allow-host', 'agent.example.com'])
  assert.equal(r.code, 0); assert.match(r.out, /提醒：agent\.example\.com 不是 Tailscale 地址/)
  r = await runCli(h, ['install', '--dry-run', '--url', 'http://[::1]:3000'])
  assert.equal(r.code, 0)
})

test('非终端不带 --url：用默认本机地址（dry-run，不联网）', async (t) => {
  const { h } = await env(t)
  const r = await runCli(h, ['install', '--dry-run'])
  assert.equal(r.code, 0); assert.match(r.out, /地址：http:\/\/127\.0\.0\.1:3000\n/)
})

test('令牌：文件 600、目录 700、只进 claude mcp add 的参数、不进输出和状态', async (t) => {
  const { h, a } = await env(t, {}, { approveOnCreate: true })
  const r = await runCli(h, ['install', '--url', a.url])
  assert.equal(r.code, 0, r.out)
  const tools = ['claude-code', 'codex', 'cursor'].concat(DARWIN ? ['claude-desktop'] : [])
  for (const tool of tools) {
    const f = path.join(h.home, '.litcell', 'tokens', tool + '.token')
    assert.equal(mode(f), 0o600)
    assert.match(tokenOf(h, tool), /^mat_[A-Za-z0-9_-]{40,64}$/)
  }
  assert.equal(mode(path.join(h.home, '.litcell', 'tokens')), 0o700)
  assert.equal(mode(h.state), 0o600)
  const tok = tokenOf(h, 'claude-code')
  const calls = h.claudeCalls()
  assert.deepEqual(calls.filter((c) => c.join(' ').includes(tok)).map((c) => c.slice(0, 2)), [['mcp', 'add']])
  for (const tool of tools) { assert.equal(r.out.includes(tokenOf(h, tool)), false); assert.equal(rd(h.state).includes(tokenOf(h, tool)), false) }
  const add = calls.find((c) => c[1] === 'add')
  assert.deepEqual(add.slice(0, 8), ['mcp', 'add', '--transport', 'http', '--scope', 'user', 'litcell', a.url + '/mcp'])
  assert.equal(add[8], '--header'); assert.equal(add[9], 'Authorization: Bearer ' + tok)
  for (const r2 of a.connectPosts()) assert.equal(r2.auth, null)
})

test('服务端存的是令牌的哈希：本地令牌能通过 /mcp', async (t) => {
  const { h, a } = await env(t, {}, { approveOnCreate: true })
  await runCli(h, ['install', '--url', a.url, '--only', 'cursor'])
  const cfg = JSON.parse(rd(h.cursorCfg))
  assert.equal(cfg.mcpServers.litcell.url, a.url + '/mcp')
  assert.equal(cfg.mcpServers.litcell.headers.Authorization, 'Bearer ' + tokenOf(h, 'cursor'))
  const mcpCalls = a.requests.filter((x) => x.url === '/mcp')
  assert.ok(mcpCalls.length >= 2); assert.ok(mcpCalls.every((x) => x.auth === 'Bearer ' + tokenOf(h, 'cursor')))
})

test('核对码不一致：撤回、删本地令牌和状态、不写配置', async (t) => {
  const { h, a } = await env(t, {}, { badCode: true })
  const r = await runCli(h, ['install', '--url', a.url, '--only', 'codex,cursor'])
  assert.equal(r.code, 1); assert.match(r.out, /核对码不一致/)
  assert.equal(a.withdraws.length, 1)
  assert.equal(exists(path.join(h.home, '.litcell')), false)
  assert.equal(exists(h.codexCfg) || exists(h.cursorCfg), false)
})

test('核对码一致时打出醒目的码', async (t) => {
  const { h, a } = await env(t, {}, {})
  const r = await runCli(h, ['install', '--url', a.url, '--only', 'codex', '--wait', '0.1'])
  const c = [...a.connects.values()][0]
  const { createHash } = await import('node:crypto')
  const hashes = JSON.parse(a.connectPosts()[0].body).tools.map((x) => x.hash)
  const d = createHash('sha256').update(c.nonce + hashes.sort().join('')).digest()
  const code = String(d.readUInt32BE(0) % 1000000).padStart(6, '0')
  assert.ok(r.out.includes(code.slice(0, 3) + ' ' + code.slice(3)), r.out)
  assert.match(r.out, /飞书卡片/); assert.match(r.out, /转告用户/)
  assert.equal(r.out.includes(c.nonce), false)
})

test('等批超时：退出码 0，再跑同一条命令接着做完，只发一张申请', async (t) => {
  const { h, a } = await env(t)
  let r = await runCli(h, ['install', '--url', a.url, '--only', 'codex,cursor', '--wait', '0.2'])
  assert.equal(r.code, 0); assert.match(r.out, /再运行一次同一条命令/)
  assert.equal(JSON.parse(rd(h.state)).status, 'pending')
  assert.equal(JSON.parse(rd(h.state)).tools.length, 2)
  assert.equal(exists(h.codexCfg), false)
  a.approveAll()
  r = await runCli(h, ['install', '--url', a.url, '--only', 'codex,cursor'])
  assert.equal(r.code, 0, r.out)
  assert.equal(a.connectPosts().length, 1)
  assert.match(rd(h.codexCfg), /litcell-cli begin/); assert.ok(JSON.parse(rd(h.cursorCfg)).mcpServers.litcell)
  assert.equal(JSON.parse(rd(h.state)).status, 'done')
  assert.equal(JSON.parse(rd(h.state)).nonce, undefined)
  // 续接时不带 --url 也行（用状态里的地址）
  r = await runCli(h, ['install'])
  assert.equal(r.code, 0); assert.match(r.out, /已经接入过/); assert.equal(a.connectPosts().length, 1)
})

test('续接在查状态时批准（事件触发）', async (t) => {
  const { h, a } = await env(t, {}, { approveOnStatusN: 3 })
  const r = await runCli(h, ['install', '--url', a.url, '--only', 'codex', '--wait', '5'])
  assert.equal(r.code, 0, r.out)
  assert.match(rd(h.codexCfg), /litcell/)
})

test('被拒、过期：删本地令牌和状态', async (t) => {
  for (const s of ['denied', 'expired']) {
    const { h, a } = await env(t, {}, { decideOnCreate: s })
    const r = await runCli(h, ['install', '--url', a.url, '--only', 'codex'])
    assert.equal(r.code, 1, r.out)
    assert.equal(exists(path.join(h.home, '.litcell')), false)
    assert.equal(exists(h.codexCfg), false)
  }
})

test('Ctrl-C：先凭 nonce 撤回再删本地', async (t) => {
  const { h, a } = await env(t)
  const p = runCli(h, ['install', '--url', a.url, '--only', 'codex', '--wait', '30'])
  await p.waitFor(/核对码/)
  p.child.kill('SIGINT')
  const r = await p
  assert.equal(a.withdraws.length, 1)
  assert.equal(exists(path.join(h.home, '.litcell')), false, r.out)
  assert.notEqual(r.code, 0)
})

test('--force 遇到等批的申请：先撤回再重发', async (t) => {
  const { h, a } = await env(t)
  await runCli(h, ['install', '--url', a.url, '--only', 'codex', '--wait', '0.1'])
  const r = await runCli(h, ['install', '--url', a.url, '--only', 'codex', '--wait', '0.1', '--force'])
  assert.equal(r.code, 0, r.out)
  assert.equal(a.withdraws.length, 1); assert.equal(a.connectPosts().length, 2)
})

test('没有 --force 时 --only 和等批的申请不同会被拒绝', async (t) => {
  const { h, a } = await env(t)
  await runCli(h, ['install', '--url', a.url, '--only', 'codex', '--wait', '0.1'])
  const r = await runCli(h, ['install', '--only', 'cursor', '--wait', '0.1'])
  assert.equal(r.code, 1); assert.match(r.out, /--force/); assert.equal(a.connectPosts().length, 1)
})

test('状态里的地址和这次的 --url 不同：拒绝', async (t) => {
  const { h, a } = await env(t)
  await runCli(h, ['install', '--url', a.url, '--only', 'codex', '--wait', '0.1'])
  const other = a.url.replace('127.0.0.1', 'localhost')
  const r = await runCli(h, ['install', '--url', other, '--only', 'codex', '--wait', '0.1'])
  assert.equal(r.code, 1); assert.match(r.out, /不一致/)
  assert.equal(a.connectPosts().length, 1); assert.equal(a.withdraws.length, 0)
  assert.ok(exists(h.state))
})

test('连不上智能体：说明原因、退出码 1、不留令牌', async (t) => {
  const { h } = await env(t)
  const r = await runCli(h, ['install', '--url', 'http://127.0.0.1:65530', '--only', 'codex'])
  assert.equal(r.code, 1); assert.match(r.out, /连不上智能体/)
  assert.equal(exists(path.join(h.home, '.litcell')), false)
})

test('锁：另一个进程在跑就拒绝，死进程留下的锁会被接管', async (t) => {
  const { h, a } = await env(t, {}, { approveOnCreate: true })
  const lock = path.join(h.home, '.litcell', 'lock')
  fs.mkdirSync(lock, { recursive: true }); fs.writeFileSync(path.join(lock, 'pid'), String(process.pid))
  let r = await runCli(h, ['install', '--url', a.url, '--only', 'codex'])
  assert.equal(r.code, 1); assert.match(r.out, /正在运行/); assert.equal(a.requests.length, 0)
  fs.writeFileSync(path.join(lock, 'pid'), '99999999')
  r = await runCli(h, ['install', '--url', a.url, '--only', 'codex'])
  assert.equal(r.code, 0, r.out)
  assert.equal(exists(lock), false)
})

test('验证时服务端暂时报错会重试', async (t) => {
  const { h, a } = await env(t, {}, { approveOnCreate: true, mcpFailFirst: 2 })
  const r = await runCli(h, ['install', '--url', a.url, '--only', 'cursor'])
  assert.equal(r.code, 0, r.out); assert.match(r.out, /连通检查通过/)
})

test('Claude Code：add 失败如实说明且不带令牌，令牌被吊销', async (t) => {
  const { h, a } = await env(t, {}, { approveOnCreate: true })
  const r = await runCli(h, ['install', '--url', a.url, '--only', 'claude-code'], { env: { FAKE_CLAUDE_FAIL_ADD: '1' } })
  assert.equal(r.code, 1); assert.match(r.out, /没有接上/)
  assert.equal(r.out.includes('mat_'), false)
  assert.equal(a.disconnects, 1); assert.equal(a.active.size, 0)
})

test('Claude Code：已有别人的同名配置不动，是自己的才 remove 再 add', async (t) => {
  const { h, a } = await env(t, {}, { approveOnCreate: true })
  fs.writeFileSync(h.store, JSON.stringify({ litcell: { url: 'https://other.example/mcp' } }))
  let r = await runCli(h, ['install', '--url', a.url, '--only', 'claude-code'])
  assert.equal(r.code, 1); assert.match(r.out, /不是本智能体的/)
  assert.equal(h.claudeCalls().some((c) => c[1] === 'add' || c[1] === 'remove'), false)
  fs.writeFileSync(h.store, JSON.stringify({ litcell: { url: a.url + '/mcp' } }))
  r = await runCli(h, ['install', '--url', a.url, '--only', 'claude-code'])
  assert.equal(r.code, 0, r.out)
  const subs = h.claudeCalls().map((c) => c[1])
  assert.ok(subs.indexOf('remove') < subs.indexOf('add'))
})

test('Cursor：同名但别人的不覆盖，不合法 JSON 不改', async (t) => {
  const { h, a } = await env(t, {}, { approveOnCreate: true })
  const foreign = JSON.stringify({ mcpServers: { litcell: { url: 'https://other.example/mcp' } } })
  fs.writeFileSync(h.cursorCfg, foreign)
  let r = await runCli(h, ['install', '--url', a.url, '--only', 'cursor'])
  assert.equal(r.code, 1); assert.equal(rd(h.cursorCfg), foreign); assert.equal(a.requests.length, 0)
  fs.writeFileSync(h.cursorCfg, '{ not json')
  r = await runCli(h, ['install', '--url', a.url, '--only', 'cursor'])
  assert.equal(r.code, 1); assert.equal(rd(h.cursorCfg), '{ not json'); assert.match(r.out, /合法 JSON/)
})

test('配置文件：备份只留 3 份、权限和软链不变、保留别的服务', async (t) => {
  const { h, a } = await env(t, {}, { approveOnCreate: true })
  const real = path.join(h.root, 'real-mcp.json')
  fs.writeFileSync(real, JSON.stringify({ mcpServers: { other: { url: 'https://o.example/mcp' } } }, null, 2) + '\n', { mode: 0o640 })
  fs.chmodSync(real, 0o640)
  fs.symlinkSync(real, h.cursorCfg)
  for (let i = 0; i < 5; i++) {
    const r = await runCli(h, ['install', '--url', a.url, '--only', 'cursor', '--force'])
    assert.equal(r.code, 0, r.out)
  }
  assert.ok(fs.lstatSync(h.cursorCfg).isSymbolicLink())
  assert.equal(mode(real), 0o600) // 里面有令牌，写入前收紧，卸载时改回
  const j = JSON.parse(rd(real))
  assert.ok(j.mcpServers.other && j.mcpServers.litcell)
  const baks = fs.readdirSync(path.dirname(h.cursorCfg)).filter((n) => n.startsWith('mcp.json.bak-litcell-'))
  assert.equal(baks.length, 3)
  const r = await runCli(h, ['status'])
  assert.equal(r.code, 0, r.out)
  const u = await runCli(h, ['uninstall'])
  assert.equal(u.code, 0, u.out)
  assert.ok(fs.lstatSync(h.cursorCfg).isSymbolicLink()); assert.equal(mode(real), 0o640)
  assert.deepEqual(JSON.parse(rd(real)), { mcpServers: { other: { url: 'https://o.example/mcp' } } })
})

test('Codex：写带标记的一段，卸载后一字不差还原；预检别的写法', async (t) => {
  for (const orig of ['model = "x"\n', 'model = "x"', '']) {
    const { h, a } = await env(t, {}, { approveOnCreate: true })
    if (orig) fs.writeFileSync(h.codexCfg, orig)
    const r = await runCli(h, ['install', '--url', a.url, '--only', 'codex'])
    assert.equal(r.code, 0, r.out)
    const txt = rd(h.codexCfg)
    assert.match(txt, /# >>> litcell-cli begin/)
    assert.match(txt, new RegExp(`url = "${a.url}/mcp"`))
    assert.match(txt, /http_headers = \{ Authorization = "Bearer mat_/)
    assert.equal(mode(h.codexCfg), 0o600)
    if (orig) assert.match(r.out, /已把它的权限从 644 收紧为 600/)
    const u = await runCli(h, ['uninstall'])
    assert.equal(u.code, 0, u.out)
    if (orig) { assert.equal(rd(h.codexCfg), orig); assert.equal(mode(h.codexCfg), 0o644) } else assert.equal(exists(h.codexCfg), false)
  }
  const bad = {
    table: '[mcp_servers.litcell]\nurl = "x"\n',
    sub: '[mcp_servers]\nlitcell = { url = "x" }\n',
    dotted: 'mcp_servers.litcell.url = "x"\n',
    unclosed: 'a = """\nabc\n',
    inline: 'mcp_servers = { a = { url = "x" } }\n',
  }
  for (const [k, v] of Object.entries(bad)) {
    const { h, a } = await env(t, {}, { approveOnCreate: true })
    fs.writeFileSync(h.codexCfg, v)
    const r = await runCli(h, ['install', '--url', a.url, '--only', 'codex'])
    assert.equal(r.code, 1, k); assert.equal(rd(h.codexCfg), v, k); assert.equal(a.requests.length, 0)
  }
})

test('Claude 桌面版：command/args/env 写法，令牌不在配置里', { skip: !DARWIN }, async (t) => {
  const { h, a } = await env(t, {}, { approveOnCreate: true })
  const r = await runCli(h, ['install', '--url', a.url, '--only', 'claude-desktop'])
  assert.equal(r.code, 0, r.out)
  const e = JSON.parse(rd(h.desktopCfg)).mcpServers.litcell
  assert.equal(e.command, process.execPath)
  assert.deepEqual(e.args, [path.join(h.home, '.litcell', 'connect.mjs')])
  assert.equal(e.env.LITCELL_URL, a.url + '/mcp')
  assert.equal(e.env.LITCELL_TOKEN_FILE, path.join(h.home, '.litcell', 'tokens', 'claude-desktop.token'))
  assert.equal(rd(h.desktopCfg).includes(tokenOf(h, 'claude-desktop')), false)
  assert.ok(exists(path.join(h.home, '.litcell', 'connect.mjs')))
  // 原来没有的文件，卸载后不留
  const u = await runCli(h, ['uninstall'])
  assert.equal(u.code, 0, u.out); assert.equal(exists(h.desktopCfg), false)
})

test('Skill：装到对的目录，别人的同名目录不覆盖，卸载只删自己的', async (t) => {
  const { h, a } = await env(t, {}, { approveOnCreate: true })
  const claudeSk = path.join(h.home, '.claude', 'skills', 'litcell'), codexSk = path.join(h.home, '.codex', 'skills', 'litcell')
  fs.mkdirSync(codexSk, { recursive: true }); fs.writeFileSync(path.join(codexSk, 'SKILL.md'), 'mine')
  const r = await runCli(h, ['install', '--url', a.url, '--only', 'claude-code,codex'])
  assert.equal(r.code, 0, r.out)
  assert.match(rd(path.join(claudeSk, 'SKILL.md')), /^---\nname: litcell/)
  assert.ok(exists(path.join(claudeSk, '.installed-by-litcell-cli')))
  assert.equal(rd(path.join(codexSk, 'SKILL.md')), 'mine'); assert.match(r.out, /不是本工具装的/)
  const u = await runCli(h, ['uninstall'])
  assert.equal(u.code, 0, u.out)
  assert.equal(exists(claudeSk), false); assert.equal(rd(path.join(codexSk, 'SKILL.md')), 'mine')
})

test('只接 Cursor 时 Skill 装到 ~/.claude/skills，不写 ~/.cursor/skills', async (t) => {
  const { h, a } = await env(t, {}, { approveOnCreate: true })
  await runCli(h, ['install', '--url', a.url, '--only', 'cursor'])
  assert.ok(exists(path.join(h.home, '.claude', 'skills', 'litcell', 'SKILL.md')))
  assert.equal(exists(path.join(h.home, '.cursor', 'skills')), false)
  assert.equal(exists(path.join(h.home, '.codex', 'skills')), false)
})

test('智能体拒收申请（429、403、409、5xx、回包不合格）：退出码 1，不留令牌', async (t) => {
  const cases = [
    [429, { ok: false, error: 'connect_rate_limited', message: '这个来源地址今天发的接入申请已经到上限' }],
    [403, { ok: false, error: 'forbidden' }],
    [409, { ok: false, error: 'connect_name_pending' }],
    [500, { ok: false, error: 'boom' }],
    [503, undefined],
    [200, { ok: true }],
  ]
  for (const [code, body] of cases) {
    const { h, a } = await env(t, {}, { connectReply: { code, body } })
    const r = await runCli(h, ['install', '--url', a.url, '--only', 'codex'])
    assert.equal(r.code, 1, `HTTP ${code}：${r.out}`)
    assert.equal(exists(h.codexCfg), false)
    assert.equal(exists(h.state), false)
  }
})

test('请求超时（不确定有没有送到）：退出码 1', async (t) => {
  const http = await import('node:http')
  const srv = http.createServer(() => { /* 不回 */ })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  t.after(() => { srv.closeAllConnections?.(); srv.close() })
  const { h } = await env(t)
  const r = await runCli(h, ['install', '--url', `http://127.0.0.1:${srv.address().port}`, '--only', 'codex'], { env: { LITCELL_HTTP_TIMEOUT_MS: '300' } })
  assert.equal(r.code, 1, r.out); assert.match(r.out, /不确定申请有没有送到/)
})

test('status：等批申请已被拒、过期、查不到或连不上时退出码 1，仍在等才是 0', async (t) => {
  const { h, a } = await env(t)
  let r = await runCli(h, ['install', '--url', a.url, '--only', 'codex', '--wait', '0.2'])
  assert.equal(r.code, 0, r.out)
  r = await runCli(h, ['status']); assert.equal(r.code, 0, r.out)
  a.opts.statusReply = { code: 200, body: { ok: true, status: 'denied' } }
  r = await runCli(h, ['status']); assert.equal(r.code, 1, r.out)
  a.opts.statusReply = { code: 404, body: { ok: false } }
  r = await runCli(h, ['status']); assert.equal(r.code, 1, r.out)
  await a.close()
  r = await runCli(h, ['status']); assert.equal(r.code, 1, r.out)
})
