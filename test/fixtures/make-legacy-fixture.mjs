// 重新生成 test/fixtures/legacy-v0.1.1/：用 git 标签 v0.1.1 的真代码，在临时家目录里对假智能体装一遍，再把地址、路径、令牌换成占位符。
// 用法：node test/fixtures/make-legacy-fixture.mjs
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startAgent } from '../helpers/fake-agent.mjs'
import { setupHome, runLegacy, rd } from '../helpers/harness.mjs'

const OUT = fileURLToPath(new URL('./legacy-v0.1.1', import.meta.url))
const a = await startAgent({ approveOnCreate: true })
const h = setupHome({ desktop: true })
h.desktopDir = path.join(h.home, 'Library', 'Application Support', 'Claude'); fs.mkdirSync(h.desktopDir, { recursive: true })
fs.writeFileSync(h.codexCfg, 'model = "gpt-x"\n\n[profiles.demo]\nmodel = "gpt-y"\n', { mode: 0o644 })
fs.writeFileSync(h.cursorCfg, JSON.stringify({ mcpServers: { other: { url: 'https://other.example/mcp' } } }, null, 2) + '\n', { mode: 0o644 })
fs.writeFileSync(h.desktopCfg, JSON.stringify({ preferences: { theme: 'dark' } }, null, 2) + '\n', { mode: 0o644 })
const r = await runLegacy(h, ['install', '--url', a.url])
if (r.code !== 0) throw new Error(r.out)
const tools = ['claude-code', 'codex', 'cursor', 'claude-desktop']
const tokens = Object.fromEntries(tools.map((t) => [t, rd(path.join(h.legacyDir, 'tokens', t + '.token')).trim()]))
const names = JSON.parse(rd(h.legacyState)).tools.map((t) => t.name)
const clean = (s) => {
  let o = s.split(a.url).join('@@URL@@').split(h.home).join('@@HOME@@').split(process.execPath).join('@@NODE@@')
  for (const t of tools) o = o.split(tokens[t]).join(`@@TOKEN_${t}@@`)
  for (const n of names) o = o.split(n).join('fake-device-' + n.split('-').slice(-1)[0])
  return o.replace(/"device": "[^"]*"/, '"device": "fake-device"')
}
fs.rmSync(OUT, { recursive: true, force: true })
const put = (src, rel, tx = clean) => { const d = path.join(OUT, rel); fs.mkdirSync(path.dirname(d), { recursive: true }); fs.writeFileSync(d, tx(rd(src))) }
put(h.store, 'claude-store.json')
put(h.codexCfg, '.codex/config.toml'); put(h.cursorCfg, '.cursor/mcp.json'); put(h.desktopCfg, 'desktop/claude_desktop_config.json')
put(path.join(h.legacyDir, 'state.json'), '.litcell/state.json')
put(path.join(h.legacyDir, 'connect.mjs'), '.litcell/connect.mjs', () => '// 旧版转发脚本（夹具里只留占位）\n')
for (const t of tools) {
  put(path.join(h.legacyDir, 'tokens', t + '.token'), `.litcell/tokens/${t}.token`)
  if (t !== 'claude-code') put(path.join(h.legacyDir, 'orig', t + '.json'), `.litcell/orig/${t}.json`, (s) => JSON.stringify({ ...JSON.parse(clean(s)), afterHash: '@@AFTER@@' }, null, 1))
}
for (const d of ['.claude', '.codex']) for (const f of fs.readdirSync(path.join(h.home, d, 'skills', 'litcell'), { recursive: true })) {
  const src = path.join(h.home, d, 'skills', 'litcell', f)
  if (fs.statSync(src).isFile()) put(src, `${d}/skills/litcell/${f}`, f === 'SKILL.md' ? () => '# 旧版 Skill（夹具里只留占位）\n' : clean)
}
await a.close(); h.cleanup()
console.log('已生成', OUT)
