// 测试护栏本身的测试：测试里任何 fetch 打不到 127.0.0.1:3000 和 ts.net；子进程里的 haki-cli 和 v0.1.1 旧代码也一样。
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { startAgent } from './helpers/fake-agent.mjs'
import { GUARD, setupHome, runCli, runLegacy, legacyCliPath } from './helpers/harness.mjs'
import { pathToFileURL } from 'node:url'

const TS = 'https://example.tail1234' + '.ts' + '.net'

test('护栏：进程内 fetch 打 127.0.0.1:3000 和 ts.net 直接抛错，假服务放行', async () => {
  await assert.rejects(fetch('http://127.0.0.1:3000/api/ai/connect'), /测试护栏/)
  await assert.rejects(fetch(TS + '/mcp'), /测试护栏/)
  const a = await startAgent()
  try { assert.equal((await fetch(a.url + '/nope')).status, 404) } finally { await a.close() }
})

test('护栏：子进程里（NODE_OPTIONS 注入）同样拦住；HAKI_TEST_ALLOW_REAL=1 才放行', async () => {
  const script = "fetch(process.argv[1]).then(()=>console.log('SENT'),(e)=>console.log('ERR '+e.message))"
  const run = (url, env = {}) => spawnSync(process.execPath, ['-e', script, url], { env: { NODE_OPTIONS: `--import ${pathToFileURL(GUARD).href}`, ...env }, encoding: 'utf8' }).stdout
  assert.match(run('http://127.0.0.1:3000/'), /ERR 测试护栏/)
  assert.match(run(TS + '/'), /ERR 测试护栏/)
  assert.doesNotMatch(run('http://127.0.0.1:9/', { HAKI_TEST_ALLOW_REAL: '1' }), /测试护栏/) // 放行后走真实网络（这个端口没人听）
})

test('护栏：haki-cli 不带 --url 非终端运行（默认 127.0.0.1:3000）被拦，没有任何请求出去', async (t) => {
  const h = setupHome(); t.after(() => h.cleanup())
  const r = await runCli(h, ['install', '--only', 'codex'])
  assert.equal(r.code, 1); assert.match(r.out, /测试护栏/)
})

test('护栏：v0.1.1 旧代码也被拦住', async (t) => {
  if (!legacyCliPath()) return t.skip('没有 v0.1.1 标签')
  const h = setupHome(); t.after(() => h.cleanup())
  const r = await runLegacy(h, ['install', '--only', 'codex'])
  assert.match(r.out, /测试护栏/)
})
