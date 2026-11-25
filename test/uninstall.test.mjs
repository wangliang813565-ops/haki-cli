import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { startAgent } from './helpers/fake-agent.mjs'
import { setupHome, runCli, rd, exists } from './helpers/harness.mjs'

async function installed(t, ao) {
  const h = setupHome(), a = await startAgent({ approveOnCreate: true, ...ao })
  t.after(async () => { await a.close(); h.cleanup() })
  const r = await runCli(h, ['install', '--url', a.url, '--only', 'claude-code,codex,cursor'])
  assert.equal(r.code, 0, r.out)
  return { h, a }
}
const allFiles = (dir) => fs.readdirSync(dir).map((n) => path.join(dir, n))

test('uninstall：吊销成功、删配置和 Skill 和 ~/.litcell', async (t) => {
  const { h, a } = await installed(t)
  const r = await runCli(h, ['uninstall'])
  assert.equal(r.code, 0, r.out)
  assert.equal(a.disconnects, 3); assert.equal(a.active.size, 0)
  assert.match(r.out, /已吊销/)
  assert.equal(exists(path.join(h.home, '.litcell')), false)
  assert.equal(exists(path.join(h.home, '.claude', 'skills', 'litcell')), false)
  assert.equal(exists(h.codexCfg), false); assert.equal(exists(h.cursorCfg), false)
  assert.ok(h.claudeCalls().some((c) => c[1] === 'remove'))
  assert.equal(exists(h.store) && JSON.parse(rd(h.store)).litcell, undefined)
})

for (const mode of ['isError', 'rpcerror', 'http403']) {
  test(`uninstall：吊销返回 ${mode} 不能报已吊销，新做的带令牌备份要删`, async (t) => {
    const { h, a } = await installed(t, { disconnect: mode })
    fs.writeFileSync(h.cursorCfg, rd(h.cursorCfg)) // 确保有内容可备份
    const tok = rd(path.join(h.home, '.litcell', 'tokens', 'cursor.token')).trim()
    const r = await runCli(h, ['uninstall'])
    assert.equal(r.code, 1, r.out)
    assert.match(r.out, /没能吊销/); assert.equal(/已吊销/.test(r.out), false)
    assert.match(r.out, /面板/)
    assert.equal(a.active.size, 3, '服务端令牌仍有效')
    assert.equal(exists(path.join(h.home, '.litcell')), false)
    for (const dir of [path.dirname(h.cursorCfg), path.dirname(h.codexCfg)])
      for (const f of allFiles(dir).filter((x) => /\.bak-litcell-/.test(x))) assert.equal(rd(f).includes(tok), false, f)
  })
}

test('uninstall 只用状态里的地址：--url 不同会被忽略', async (t) => {
  const { h, a } = await installed(t)
  const r = await runCli(h, ['uninstall', '--url', 'http://127.0.0.1:65531'])
  assert.equal(r.code, 0, r.out); assert.match(r.out, /忽略 --url/); assert.equal(a.disconnects, 3)
})

test('uninstall 没有记录时只清自己认得的东西', async (t) => {
  const h = setupHome(); t.after(() => h.cleanup())
  const sk = path.join(h.home, '.claude', 'skills', 'litcell'); fs.mkdirSync(sk, { recursive: true }); fs.writeFileSync(path.join(sk, 'SKILL.md'), 'x')
  const r = await runCli(h, ['uninstall'])
  assert.equal(r.code, 0, r.out); assert.equal(exists(sk), true)
})

test('uninstall 带等批的申请：先撤回', async (t) => {
  const h = setupHome(), a = await startAgent()
  t.after(async () => { await a.close(); h.cleanup() })
  await runCli(h, ['install', '--url', a.url, '--only', 'codex', '--wait', '0.1'])
  const r = await runCli(h, ['uninstall'])
  assert.equal(r.code, 0, r.out); assert.equal(a.withdraws.length, 1); assert.equal(exists(path.join(h.home, '.litcell')), false)
})

test('status：没有记录时退出码 1；接入后列出工具、令牌名、Skill、连通', async (t) => {
  const h0 = setupHome(); t.after(() => h0.cleanup())
  assert.equal((await runCli(h0, ['status'])).code, 1)
  const { h, a } = await installed(t)
  const r = await runCli(h, ['status'])
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /Claude Code：配置在/); assert.match(r.out, /Codex：配置在/); assert.match(r.out, /Cursor：配置在/)
  assert.match(r.out, /连得上，3 个工具/); assert.match(r.out, /亮格 Skill/)
  for (const c of a.connects.values()) for (const n of c.names) assert.ok(r.out.includes(n))
  // 配置被删后 status 能发现
  fs.writeFileSync(h.cursorCfg, '{}')
  const r2 = await runCli(h, ['status'])
  assert.equal(r2.code, 1); assert.match(r2.out, /不在/)
})
