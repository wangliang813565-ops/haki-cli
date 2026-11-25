import fs from 'node:fs'
import { paths, TOOLS, DEFAULT_URL } from './env.mjs'
import { readState, writeState, acquireLock } from './state.mjs'
import { disconnect } from './api.mjs'
import { WRITERS } from './writers.mjs'
import { removeSkill } from './skill.mjs'
import { validateUrl } from './url.mjs'
import { say, label, readTokenFile, toolOpts, detectAll, withdraw, removeTokenFiles } from './common.mjs'

export async function uninstall(ctx, opts) {
  const p = paths(ctx)
  const release = fs.existsSync(p.litcellDir) ? acquireLock(ctx) : () => {}
  if (!release) { say(ctx, '另一个 litcell-cli 正在运行，等它结束后再试。'); return 1 }
  try { return await run(ctx, opts, p) } finally { release() }
}

/** 没有记录时，按工具名拼出各自的令牌文件位置。 */
function synth(ctx, p) {
  return TOOLS.map((tool) => ({ tool, name: tool, tokenFile: ctx.P.join(p.tokensDir, tool + '.token'), pendingFile: ctx.P.join(p.tokensDir, tool + '.pending'), oldFile: ctx.P.join(p.tokensDir, tool + '.old'), result: null }))
}

async function run(ctx, opts, p) {
  let st = readState(ctx)
  let code = 0
  const groups = []
  if (!st || st.corrupt) {
    say(ctx, st ? '接入记录损坏，只清理能认出是本工具装的配置、Skill 和 ~/.litcell。' : '没有接入记录，只清理能认出是本工具装的配置、Skill 和 ~/.litcell。')
    groups.push({ url: opts.url ? opts.url.replace(/\/+$/, '') : DEFAULT_URL, allowHost: opts.allowHost, tools: synth(ctx, p), loose: true })
  } else {
    if (opts.url && opts.url.replace(/\/+$/, '') !== st.url) say(ctx, `（uninstall 只用接入记录里的地址 ${st.url}，忽略 --url。）`)
    let live = true
    if (st.status === 'pending' || st.abort) {
      const w = await withdraw(ctx, st, '等能连上了再跑 uninstall')
      if (w === 'failed') {
        say(ctx, '智能体连不上或没有答复，申请没撤回；请主人在飞书卡片或面板“接入的 AI”上点“不做”，或者等能连上了再跑 uninstall。接入记录和撤回凭据已保留，没有删除 ~/.litcell。')
        return 1
      }
      if (w === 'approved') { st.status = 'approved'; delete st.abort; writeState(ctx, st) } else { removeTokenFiles(st); live = false }
    }
    if (live) groups.push({ url: st.url, allowHost: st.allowHost, tools: st.tools, loose: st.status === 'approved' })
    if (st.prev) groups.push({ url: st.prev.url, allowHost: st.prev.allowHost, tools: st.prev.tools, loose: false })
  }

  const det = detectAll(ctx)
  const failedRevoke = []
  for (const g of groups) {
    const v = validateUrl(g.url, { allowHost: g.allowHost })
    for (const t of g.tools) {
      const connected = t.result && t.result.state === 'connected'
      if (!g.loose && !connected) continue
      // 吊销：正式令牌、没来得及换掉的 .pending、被换下来的 .old，有哪个吊销哪个
      const seen = new Set()
      let tried = false
      for (const f of [t.tokenFile, t.pendingFile, t.oldFile]) {
        const tok = readTokenFile(f)
        if (!tok || seen.has(tok)) continue
        seen.add(tok); tried = true
        const rv = v.ok ? await disconnect(g.url, tok) : { ok: false, why: '记录里的地址不合规，没有向它发送令牌' }
        if (rv.ok) say(ctx, `${label(t.tool)}：令牌 ${t.name} ${rv.already ? '本来就已失效' : '已吊销'}。`)
        else { say(ctx, `${label(t.tool)}：令牌 ${t.name} 没能吊销（${rv.why}）。请主人到面板“接入的 AI”里吊销它。`); failedRevoke.push(t.name); code = 1 }
      }
      if (!tried && connected && !g.loose) { say(ctx, `${label(t.tool)}：令牌 ${t.name} 没能吊销（本地令牌文件已丢）。请主人到面板“接入的 AI”里吊销它。`); failedRevoke.push(t.name); code = 1 }
      const o = toolOpts(ctx, { url: g.url }, t, det)
      if (t.tool === 'claude-code' && !o.bin) { if (connected) say(ctx, '找不到 claude 命令，Claude Code 里的 litcell 配置请手动执行 claude mcp remove litcell --scope user。'); continue }
      let rm
      try { rm = WRITERS[t.tool].remove(ctx, o) } catch (e) { rm = { ok: false, message: e.message } }
      if (!rm.ok) { say(ctx, `${label(t.tool)}：配置没删成：${rm.message}`); code = 1 }
      else if (rm.removed) say(ctx, `${label(t.tool)}：已删除配置。`)
      else if (!g.loose || tried) say(ctx, `${label(t.tool)}：配置里没有本工具写的内容${rm.message ? '（' + rm.message + '）' : ''}。`)
    }
  }
  if (failedRevoke.length && ctx.backups.length) {
    // 这次卸载新做的备份里带着令牌明文，吊销没成功就不留
    for (const b of ctx.backups) fs.rmSync(b, { force: true })
    say(ctx, '吊销没成功，这次卸载新做的带令牌备份已删除。')
  }
  for (const d of [p.claudeSkills, p.codexSkills]) if (removeSkill(d)) say(ctx, `已删除亮格 Skill：${d.replace(ctx.home, '~')}`)
  for (const d of [p.litcellDir, p.winLitcellLocal]) if (d) fs.rmSync(d, { recursive: true, force: true })
  say(ctx, '已删除 ~/.litcell。配置文件的备份（*.bak-litcell-*）留着，需要时手动清理。')
  return code
}
