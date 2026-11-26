import { tildify, paths } from './env.mjs'
import { readState } from './state.mjs'
import { getStatus, checkMcp } from './api.mjs'
import { WRITERS, desktopEntryCommand } from './writers.mjs'
import { skillTargets, skillInstalled } from './skill.mjs'
import { isExecutable } from './detect.mjs'
import { validateUrl } from './url.mjs'
import { NPX } from './version.mjs'
import { clean } from './text.mjs'
import { NEW, LEGACY, LEGACY_NPX_GIT } from './names.mjs'
import { legacyResidue, readLog } from './migrate.mjs'
import fs from 'node:fs'
import { say, label, readTokenFile, toolOpts, detectAll } from './common.mjs'

/** 旧名（v0.1.x）留下的东西逐项列出。返回是否有。 */
function legacyReport(ctx) {
  const r = legacyResidue(ctx)
  if (!r.any) return false
  say(ctx)
  say(ctx, `发现旧名（${LEGACY.cli}）留下的内容：`)
  if (r.dir) say(ctx, `  本地目录 ~/${LEGACY.dirName}${r.record ? `（记录状态：${r.record}）` : ''}`)
  for (const t of r.tools) say(ctx, `  ${label(t)}：配置里有 ${LEGACY.server} 项（本工具写的）`)
  for (const d of r.skills) say(ctx, `  Skill：${tildify(ctx, d)}`)
  if (r.prev && r.record === 'pending') say(ctx, `旧记录里有一张等批的重新接入申请：运行 ${NPX} install 会先撤回它、恢复原来的接入再迁移（不用重新审批），或运行 ${NPX} uninstall 清理。`)
  else if (r.prev) say(ctx, `旧记录里有一次没做完的重新接入（--force），不能直接迁移：请先用旧版命令做完它：${LEGACY_NPX_GIT}；或运行 ${NPX} uninstall 清理。`)
  else say(ctx, `运行 ${NPX} install 迁移（沿用令牌，不用重新审批），或运行 ${NPX} uninstall 清理。`)
  return true
}

export async function status(ctx, opts) {
  const code = await statusNew(ctx, opts)
  legacyReport(ctx)
  return code === 2 ? 1 : code
}

/** 返回 0、1；2 表示“没有新名记录”（交给 status 决定要不要因旧名残留换提示）。 */
async function statusNew(ctx, opts) {
  const st = readState(ctx)
  if (!st) {
    if (fs.existsSync(paths(ctx).logFile)) { say(ctx, `迁移没做完（~/${NEW.dirName}/migrate.json）。再运行 ${NPX} install 接着做完。`); return 1 }
    if (legacyResidue(ctx).any) { say(ctx, `还没有 ${NEW.cli} 的接入记录。`); return 2 }
    say(ctx, `没有接入记录。运行 ${NPX} install 开始接入。`); return 1
  }
  if (st.corrupt) { say(ctx, `~/${NEW.dirName}/state.json 损坏，无法读取。`); return 1 }
  if (opts.url && opts.url.replace(/\/+$/, '') !== st.url) say(ctx, `（status 只用接入记录里的地址 ${st.url}，忽略 --url。）`)
  const v = validateUrl(st.url, { allowHost: st.allowHost })
  if (!v.ok) { say(ctx, `接入记录里的地址不合规，没有向它发任何请求：${v.message}`); return 1 }
  say(ctx, `智能体地址：${st.url}`)
  let bad = false
  if (st.status === 'pending') {
    say(ctx, `状态：等主人批准（申请 ${st.id}，核对码 ${st.code}）。`)
    let code = 0
    try {
      const r = await getStatus(st.url, st.id)
      const s = r.json && r.json.status
      say(ctx, `智能体那边：${clean(s || 'HTTP ' + r.status, 40)}`)
      // 申请已不可能再被批准（被拒、过期、撤回、智能体那边已没有）：没做成，退出码 1
      if (r.status === 404 || (r.status === 200 && typeof s === 'string' && s !== 'pending' && s !== 'approved')) code = 1
    } catch (e) { say(ctx, `智能体那边：连不上（${e.message}）`); code = 1 }
    say(ctx, code ? `这张申请没有成功，需要的话运行 ${NPX} install --force 重新申请。` : `批准后再运行一次 ${NPX} install 即可接着做完。`)
    return code
  }
  if (st.status !== 'done') { say(ctx, `状态：${st.status}，上次没做完，再运行 ${NPX} install 接着做。`); return 1 }
  const det = detectAll(ctx)
  const connected = new Set()
  for (const t of st.tools) {
    const r = t.result || {}
    if (r.state !== 'connected') { say(ctx, `${label(t.tool)}：未接入（${r.reason || r.state}）`); continue }
    connected.add(t.tool)
    const o = toolOpts(ctx, st, t, det)
    const cfg = WRITERS[t.tool].present(ctx, o)
    const tok = readTokenFile(t.tokenFile)
    let link
    try { link = `连得上，${(await checkMcp(st.url, tok)).length} 个工具` } catch (e) { link = `连不上（${e.message}）`; bad = true }
    if (cfg !== 'ours') bad = true
    if (!tok) bad = true
    let extra = ''
    if (t.tool === 'claude-desktop' && cfg === 'ours') {
      const cmd = desktopEntryCommand(o.file)
      if (!cmd || !isExecutable(ctx, cmd)) { extra = `；配置里的 node 路径 ${cmd || '（空）'} 已经不在了，请重新运行 ${NPX} install --force`; bad = true }
    }
    say(ctx, `${label(t.tool)}：配置${cfg === 'ours' ? '在' : '不在（' + cfg + '）'}；令牌 ${t.name}${tok ? '' : '（本地令牌文件丢了）'}；${link}${extra}`)
  }
  for (const d of skillTargets(ctx, connected)) say(ctx, `HAKI. Skill：${tildify(ctx, d)} ${skillInstalled(d) ? '在' : '不在'}`)
  return bad ? 1 : 0
}
