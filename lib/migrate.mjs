// 从旧名（v0.1.x）迁移到 haki-cli：沿用已批准的令牌，不发新申请。
// 原则：旧目录只复制、到最后一步才删；文件类配置在一次写入里把旧项换成新项；出错按现状回滚；被杀后重跑接着做（每一步先看现状再动手）。
// 迁移日志 ~/.haki/migrate.json（600，不含令牌）只用来标记“迁移做到一半”和记录备份位置。
import fs from 'node:fs'
import { paths, TOOLS, DEFAULT_URL, tildify } from './env.mjs'
import { NEW, LEGACY, LEGACY_NPX_GIT, withProf } from './names.mjs'
import { VERSION, NPX } from './version.mjs'
import { readState, writeState, acquireLock } from './state.mjs'
import { mkdirPrivate, writePrivate } from './proc.mjs'
import { validateUrl } from './url.mjs'
import { mcp, disconnect } from './api.mjs'
import { WRITERS } from './writers.mjs'
import { readPre, setAfter } from './origin.mjs'
import { readText, sha256, writeAtomic, modeOf, realPath } from './fsutil.mjs'
import { installSkill, skillTargets, removeSkill, skillInstalled } from './skill.mjs'
import { say, label, readTokenFile, toolOpts, detectAll, withdraw, newTokenSet, refuseRoot } from './common.mjs'

const STOP = (code) => ({ stop: true, code })
const GO = { stop: false }

// ---------------------------------------------------------------- 迁移日志
export const readLog = (ctx) => { try { return JSON.parse(fs.readFileSync(paths(ctx).logFile, 'utf8')) } catch { return null } }
function writeLog(ctx, log) {
  const f = paths(ctx).logFile
  mkdirPrivate(ctx, paths(ctx).dataDir)
  writePrivate(ctx, f + '.tmp', JSON.stringify(log, null, 2) + '\n')
  fs.renameSync(f + '.tmp', f)
}

/** 测试用：在指定步骤之后把自己杀掉，模拟中途被杀（HAKI_MIGRATE_KILL_AT=log|copy|write|swap|skills|state|clean）。必须同时设 HAKI_TEST=1 才生效，平时设了也不会杀。 */
const killAt = (step) => { if (process.env.HAKI_TEST === '1' && process.env.HAKI_MIGRATE_KILL_AT === step) process.kill(process.pid, 'SIGKILL') }

// ---------------------------------------------------------------- 小工具
const retarget = (ctx, t) => {
  const p = paths(ctx)
  return { ...t, tokenFile: ctx.P.join(p.tokensDir, t.tool + '.token'), pendingFile: ctx.P.join(p.tokensDir, t.tool + '.pending'), oldFile: ctx.P.join(p.tokensDir, t.tool + '.old') }
}
const connectedTools = (st) => (st.tools || []).filter((t) => t.result && t.result.state === 'connected')
const shown = (ctx, f) => tildify(ctx, f)

/** 用令牌连一次智能体：ok 带工具数；revoked 表示令牌已失效；连不上或别的错误抛出。 */
async function probeToken(url, tok) {
  const a = await mcp(url, tok, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: NEW.cli, version: VERSION } })
  if (a.status === 401 || a.status === 403) return { state: 'revoked' }
  if (a.status !== 200 || !a.json || !a.json.result) throw new Error(`智能体回了 HTTP ${a.status}`)
  const b = await mcp(url, tok, 'tools/list', {})
  const tools = b.json && b.json.result && b.json.result.tools
  if (b.status !== 200 || !Array.isArray(tools)) throw new Error(`tools/list 回了 HTTP ${b.status}`)
  return { state: 'ok', n: tools.length }
}

function copyFile(ctx, from, to) { writePrivate(ctx, to, fs.readFileSync(from)) }

// ---------------------------------------------------------------- 旧名残留
/** 本机上还留着多少旧名的东西：目录、记录、能确认是本工具写入的配置和 Skill。 */
export function legacyResidue(ctx) {
  const L = withProf(ctx, LEGACY)
  const lp = paths(L), det = detectAll(L)
  const st = readState(L)
  const url = (st && !st.corrupt && st.url) || DEFAULT_URL
  const out = { dir: fs.existsSync(lp.dataDir), record: st ? (st.corrupt ? 'corrupt' : st.status || 'unknown') : null, prev: !!(st && !st.corrupt && st.prev), url, tools: [], skills: [] }
  for (const tool of TOOLS) {
    if (!det[tool].found) continue
    const o = { mcpUrl: url + '/mcp', bin: det['claude-code'].bin, file: det[tool].file, connectScript: lp.connectScript }
    try { if (WRITERS[tool].present(L, o) === 'ours') out.tools.push(tool) } catch { /* 读不了就不算 */ }
  }
  for (const d of [lp.claudeSkills, lp.codexSkills]) if (skillInstalled(d, LEGACY)) out.skills.push(d)
  out.any = out.dir || out.tools.length > 0 || out.skills.length > 0
  return out
}

// ---------------------------------------------------------------- 入口
/**
 * install 和 migrate 共用。via: 'install' | 'migrate'。
 * 返回 {stop:false}：没有要迁移的（或只搬了记录），调用方继续往下走；{stop:true, code}：到此为止。
 */
export async function maybeMigrate(ctx, opts, via) {
  if (via === 'migrate' && refuseRoot(ctx)) return STOP(1)
  const L = withProf(ctx, LEGACY)
  const lp = paths(L), np = paths(ctx)
  const ls0 = readState(L)
  const hasLog = fs.existsSync(np.logFile)
  if (!ls0 && !hasLog) {
    if (via === 'migrate') { say(ctx, '没有需要迁移的内容。'); return STOP(0) }
    return GO
  }
  if (opts.dryRun) return dryRun(ctx, ls0, readState(ctx), hasLog)
  const relL = fs.existsSync(lp.dataDir) ? acquireLock(L) : () => {}
  if (!relL) { say(ctx, `另一个 ${LEGACY.cli} 或 ${NEW.cli} 正在运行（~/${LEGACY.dirName}/lock），等它结束后再试。`); return STOP(1) }
  const relN = acquireLock(ctx)
  if (!relN) { relL(); say(ctx, `另一个 ${NEW.cli} 正在运行（~/${NEW.dirName}/lock），等它结束后再试。`); return STOP(1) }
  try { return await locked(ctx, L, opts, via) } finally { relN(); relL() }
}

/** 和 locked 走同一棵判断树，只说将做什么，不联网、不写文件。 */
function dryRun(ctx, ls, ns, hasLog) {
  const D = (s) => say(ctx, '[dry-run] ' + s)
  const nlog = shown(ctx, paths(ctx).logFile)
  if (!ls) {
    if (hasLog && ns && !ns.corrupt) D(`${nlog} 是上次迁移留下的，新记录已在：将清掉日志和旧名下残留的配置、Skill、目录，沿用令牌，不发新申请。`)
    else D(`${nlog} 在，但旧名记录和新记录都找不到：迁移状态残缺，正式运行会停下，需要先运行 ${NPX} uninstall 清理。`)
  } else if (ls.corrupt) {
    if (ns && !ns.corrupt) D(`旧名记录 ~/${LEGACY.dirName}/state.json 损坏，不会迁移，只提醒；新记录照常使用。`)
    else D(`旧名记录 ~/${LEGACY.dirName}/state.json 损坏，不会迁移，正式运行会停下。`)
  } else if (ns && ns.corrupt) D(`~/${NEW.dirName}/state.json 损坏，不会迁移，正式运行会停下。`)
  else if (ns) {
    if (hasLog) D('上次迁移做到最后一步被中断：将接着做完，清掉旧名下残留的内容，沿用令牌，不发新申请。')
    else if (ns.migratedFrom && ns.id === ls.id) D('新记录来自迁移，旧名下还有残留：将清掉它们，沿用令牌，不发新申请。')
    else D(`旧名和新名各有一份记录，不会合并，只提醒；新记录照常使用，要清旧的运行 ${NPX} uninstall --legacy-only。`)
  } else {
    say(ctx, `[dry-run] 发现旧名（${LEGACY.cli}）记录：智能体地址 ${ls.url}，状态 ${ls.status}${hasLog ? '，上次迁移没做完，将接着做' : ''}。`)
    if (ls.abort || (ls.prev && ls.status === 'pending')) D('旧记录里有一张等批的重新接入申请：将先撤回它，恢复原来的接入，再迁移，不用重新审批。')
    else if (ls.prev) D(`旧记录里有一次没做完的重新接入（--force）：不会迁移，需要先用旧版命令（${LEGACY_NPX_GIT}）做完，或运行 ${NPX} uninstall 清理。`)
    const names = (ls.tools || []).filter((t) => t.result && t.result.state === 'connected').map((t) => label(t.tool))
    D(`将迁移：${names.join('、') || '（记录里没有已接入的工具）'}；沿用已批准的令牌，不发新申请。`)
  }
  D('不会联网，也不会写任何文件。')
  return STOP(0)
}

/** 迁移时被忽略的参数：只在真给了才说。 */
function ignoredNote(ctx, opts, ls) {
  const ign = []
  if (opts.only) ign.push('--only')
  if (opts.force) ign.push('--force')
  if (ign.length) say(ctx, `这次只做了迁移，没有理会 ${ign.join('、')}。要调整接入范围，请再运行一次 ${NPX} install。`)
  if (opts.url && opts.url.replace(/\/+$/, '') !== ls.url) say(ctx, `没有理会 --url：迁移沿用旧记录里的地址 ${ls.url}。`)
}

async function locked(ctx, L, opts, via) {
  const np = paths(ctx), lp = paths(L)
  let ls = readState(L)
  const ns = readState(ctx), log = readLog(ctx)
  const det = detectAll(ctx)
  const keep = via === 'migrate' ? STOP(0) : GO

  if (!ls) {
    if (log && ns && !ns.corrupt) { await purgeLegacyResidue(ctx, L, ns, det); fs.rmSync(np.logFile, { force: true }); return keep }
    if (log) { say(ctx, `~/${NEW.dirName}/migrate.json 在，但旧记录和新记录都找不到，迁移状态残缺。请运行 ${NPX} uninstall 清理后重新 install。`); return STOP(1) }
    return keep
  }
  if (ls.corrupt) {
    if (ns && !ns.corrupt) { say(ctx, `提醒：旧名记录 ~/${LEGACY.dirName}/state.json 损坏，没有迁移。需要清理时运行 ${NPX} uninstall --legacy-only。`); return keep }
    say(ctx, `旧名记录 ~/${LEGACY.dirName}/state.json 损坏，不迁移。请运行 ${NPX} uninstall（只清理能认出是本工具写入的内容），再重新 install。`)
    return STOP(1)
  }
  if (ns && ns.corrupt) { say(ctx, `~/${NEW.dirName}/state.json 损坏，不迁移。确认没有在等批的申请后，运行 ${NPX} uninstall 再重新 install。`); return STOP(1) }

  if (ns) {
    if (log) return resumeCommit(ctx, L, ls, ns, det, via)
    if (ns.migratedFrom && ns.id === ls.id) { await cleanupLegacy(ctx, L, ls, ns, det); return keep }
    say(ctx, `提醒：${shown(ctx, lp.dataDir)} 里还有旧名记录，和新记录是两份，没有合并。新记录照常使用；要清理旧的，运行 ${NPX} uninstall --legacy-only。`)
    return keep
  }

  // ---- 没有新记录：开始（或接着）迁移
  if (ls.abort || (ls.prev && ls.status === 'pending')) {
    // 等批的（重新接入）申请先撤回：有 prev 就恢复原来的接入再迁移它，不需要新审批
    const w = await withdraw(L, ls)
    const { dropPending } = await import('./install.mjs')
    if (w === 'done') {
      dropPending(L, ls)
      ls = readState(L)
      if (!ls || ls.corrupt) { say(ctx, '上一次中止留下的申请已清掉，请重新运行命令。'); return STOP(1) }
      say(ctx, '已撤回那张等批的重新接入申请，恢复原来的接入后继续迁移。')
    } else if (w === 'approved') { ls.status = 'approved'; delete ls.abort; writeState(L, ls) } else return STOP(1)
  }
  if (ls.prev) {
    say(ctx, `旧记录里有一次没做完的重新接入（--force），不迁移。请先用旧版命令把它做完：${LEGACY_NPX_GIT}；或运行 ${NPX} uninstall 清理，再重新 install。`)
    return STOP(1)
  }
  const mode = ls.status
  if (!['pending', 'approved', 'done'].includes(mode)) { say(ctx, `旧记录的状态 ${mode} 不认识，不迁移。请运行 ${NPX} uninstall 清理后重新 install。`); return STOP(1) }
  const v = validateUrl(ls.url, { allowHost: ls.allowHost })
  if (!v.ok) { say(ctx, `旧记录里的地址不合规，不迁移：${v.message}`); return STOP(1) }

  say(ctx, `发现旧名（${LEGACY.cli}）的接入记录（状态 ${mode}），迁移到 ${NEW.cli}：沿用原来的令牌，不发新申请。`)

  // 预检（只读）
  const plan = await preflight(ctx, L, ls, mode, det)
  if (!plan.ok) { say(ctx, plan.message + ' 没有改动任何东西。'); return STOP(1) }

  const lg = log || { v: 1, startedAt: new Date().toISOString(), mode, from: { url: ls.url, id: ls.id, status: mode }, tools: {}, skills: [] }
  const early = mode === 'pending' || mode === 'approved'
  let phase = 'start'
  let st2 = null
  try {
    // 步骤 2、3：日志，复制令牌和原文记录
    mkdirPrivate(ctx, np.dataDir); mkdirPrivate(ctx, np.tokensDir)
    writeLog(ctx, lg)
    killAt('log')
    const copySet = mode === 'done' ? plan.migrate.map((x) => x.t) : (ls.tools || [])
    for (const t of copySet) {
      for (const ext of ['token', 'pending', 'old']) {
        const from = ctx.P.join(lp.tokensDir, `${t.tool}.${ext}`)
        if (fs.existsSync(from)) copyFile(ctx, from, ctx.P.join(np.tokensDir, `${t.tool}.${ext}`))
      }
      if (mode === 'done') {
        const o = ctx.P.join(lp.dataDir, 'orig', t.tool + '.json')
        if (fs.existsSync(o)) { mkdirPrivate(ctx, ctx.P.join(np.dataDir, 'orig')); copyFile(ctx, o, ctx.P.join(np.dataDir, 'orig', t.tool + '.json')) }
      }
    }
    if (mode === 'done' && plan.migrate.some((x) => x.t.tool === 'claude-desktop')) fs.copyFileSync(new URL('../assets/connect.mjs', import.meta.url), np.connectScript)
    killAt('copy')

    if (early) {
      // 等批、已批准：只有“写新记录”之前出错才回滚；记录一写好就越过不可回退点，后面的步骤出错留着日志等重跑
      st2 = newState(ctx, ls, [], [])
      writeState(ctx, st2)
      killAt('state')
    } else {
      // 步骤 4：逐个工具换配置
      phase = 'swap'
      let first = true
      for (const x of plan.migrate) {
        const r = swapTool(ctx, L, ls, x.t, det, lg)
        if (!r.ok) throw new Error(`${label(x.t.tool)}：${r.message}`)
        say(ctx, `${label(x.t.tool)}：配置已改为 ${NEW.server}。`)
        if (r.tightened) say(ctx, `${label(x.t.tool)}：配置里要放令牌，文件权限已从 ${r.tightened.from.toString(8)} 收紧到 600。`)
        if (first) { first = false; killAt('swap') }
      }
      // 步骤 5：装新 Skill（旧 Skill 留到提交时再删，出错才回滚得了）
      phase = 'skills'
      const set = new Set(plan.migrate.map((x) => x.t.tool))
      for (const dest of skillTargets(ctx, set)) {
        const r = installSkill(dest, VERSION, NEW)
        if (r.ok) { if (!lg.skills.includes(dest)) lg.skills.push(dest); writeLog(ctx, lg); say(ctx, `已安装 HAKI. Skill：${shown(ctx, dest)}`) } else say(ctx, r.message)
      }
      killAt('skills')
      // 步骤 6：验证
      phase = 'verify'
      for (const x of plan.migrate) {
        const nt = retarget(ctx, x.t)
        const o = toolOpts(ctx, ls, nt, det)
        if (WRITERS[x.t.tool].present(ctx, o) !== 'ours') throw new Error(`${label(x.t.tool)}：新配置读不到。`)
        const pr = await probeToken(ls.url, readTokenFile(nt.tokenFile))
        if (pr.state !== 'ok') throw new Error(`${label(x.t.tool)}：令牌连不上智能体。`)
        if (pr.n !== x.n) throw new Error(`${label(x.t.tool)}：工具数和迁移前对不上（${pr.n} 对 ${x.n}）。`)
      }
    }
  } catch (e) {
    say(ctx, `迁移出错（${phase}）：${e.message}`)
    rollback(ctx, L, ls, lg, plan, det)
    return STOP(1)
  }

  // 提交之后的每一步都出不了回滚：新记录已经写好，出错留着迁移日志，重跑 install 接着做完
  const afterCommit = async (fn) => {
    try { return await fn() } catch (e) {
      say(ctx, `迁移在提交之后出错：${e.message}`)
      say(ctx, `新记录和令牌都已写好，没有回滚，迁移日志留在 ${shown(ctx, np.logFile)}。排除原因后再运行 ${NPX} install（或 ${NPX} migrate）接着做完；要全部清掉运行 ${NPX} uninstall。`)
      return STOP(1)
    }
  }

  if (mode === 'pending') {
    return afterCommit(async () => {
      await cleanupLegacy(ctx, L, ls, st2, det)
      fs.rmSync(np.logFile, { force: true })
      say(ctx, '记录已搬到新名下，继续等原来那张申请，没有发新申请。')
      ignoredNote(ctx, opts, ls)
      if (via === 'migrate') { say(ctx, `主人批准后，运行 ${NPX} install 接着做完。`); return STOP(0) }
      return { stop: false, moved: true }
    })
  }
  if (mode === 'approved') return afterCommit(async () => { ignoredNote(ctx, opts, ls); return await finishApproved(ctx, L, ls, st2, det, lg) })

  // 步骤 7：提交
  return afterCommit(async () => {
    const dropped = plan.drop
    const st3 = newState(ctx, ls, dropped, lg.skills)
    writeState(ctx, st3)
    killAt('state')
    await cleanupLegacy(ctx, L, ls, st3, det, new Map(dropped.filter((d) => d.cfgTok).map((d) => [d.t.tool, d.cfgTok])))
    fs.rmSync(np.logFile, { force: true })
    // 步骤 8：告知
    say(ctx)
    say(ctx, `迁移完成：${plan.migrate.map((x) => label(x.t.tool)).join('、') || '（没有可迁移的工具）'} 已改用 ${NEW.server}，令牌沿用，智能体那边没有新申请。`)
    for (const d of dropped) say(ctx, `${label(d.t.tool)}：${d.reason}。这个工具需要重新接入，请运行 ${NPX} install --force。`)
    say(ctx, `提醒：已接入的工具要重启，或新开一个会话；工具名从 mcp__${LEGACY.server}__… 变成 mcp__${NEW.server}__…。`)
    if (plan.migrate.some((x) => x.t.tool === 'claude-desktop')) say(ctx, 'Claude 桌面版正在运行时，旧的转发脚本已不在，重启后恢复。')
    ignoredNote(ctx, opts, ls)
    return STOP(0)
  })
}

// ---------------------------------------------------------------- 预检
async function preflight(ctx, L, ls, mode, det) {
  const bad = (message) => ({ ok: false, message })
  if (mode !== 'done') return { ok: true, migrate: [], drop: [] }
  const migrate = [], drop = []
  for (const t of ls.tools || []) {
    if (!t.result || t.result.state !== 'connected') continue
    const lo = toolOpts(L, ls, t, det)
    if (t.tool === 'claude-code' && !lo.bin) { drop.push({ t, reason: '找不到 claude 命令，Claude Code 里的旧配置和令牌原样保留，没有迁移', keep: true }); continue }
    const w = WRITERS[t.tool]
    const nt = retarget(ctx, t)
    const no = toolOpts(ctx, ls, nt, det)
    let leg, newp
    try { leg = w.present(L, lo); newp = w.present(ctx, no) } catch (e) { return bad(`${label(t.tool)}：读配置出错：${e.message}。`) }
    if (leg === 'unknown' || newp === 'unknown') return bad(`${label(t.tool)}：无法确认配置现在的样子（claude 命令超时，或配置文件读不了）。`)
    if (newp === 'foreign') return bad(`${label(t.tool)}：里面已有别人的 ${NEW.server} 项，不是本智能体的。请先处理掉那一项再运行（本工具不会覆盖它）。`)
    const tok = readTokenFile(t.tokenFile) || readTokenFile(nt.tokenFile)
    if (leg !== 'ours' && newp !== 'ours') { drop.push({ t, reason: `旧配置已经不在或不是本工具写的，没有迁移` }); continue }
    if (!tok) {
      // 本地令牌文件丢了：配置里嵌着的令牌趁配置还在先读出来，清理时吊销；读不到就提示主人去面板吊销
      let cfgTok = null
      try { cfgTok = w.tokenOf(L, lo) } catch { /* 读不到 */ }
      drop.push({ t, reason: `本地令牌文件丢了，没有迁移${cfgTok ? '（会用配置里的令牌吊销它）' : `，读不到令牌，请主人到面板“接入的 AI”里吊销 ${t.name}`}`, cfgTok })
      continue
    }
    let pr
    try { pr = await probeToken(ls.url, tok) } catch (e) { return bad(`连不上智能体 ${ls.url}（${e.message}），迁移需要先确认令牌还有效。`) }
    if (pr.state === 'revoked') { drop.push({ t, reason: '令牌已被吊销，没有迁移' }); continue }
    migrate.push({ t, n: pr.n })
  }
  for (const x of migrate) say(ctx, `预检通过：${label(x.t.tool)}（令牌 ${x.t.name}，连得上，${x.n} 个工具）`)
  for (const x of drop) say(ctx, `${label(x.t.tool)}：${x.reason}。`)
  return { ok: true, migrate, drop }
}

// ---------------------------------------------------------------- 换配置、回滚
function swapTool(ctx, L, ls, t, det, lg) {
  const w = WRITERS[t.tool]
  const nt = retarget(ctx, t)
  const lo = toolOpts(L, ls, t, det), no = toolOpts(ctx, ls, nt, det)
  no.fromOpts = lo
  const leg = w.present(L, lo), newp = w.present(ctx, no)
  const rec = (lg.tools[t.tool] ||= {})
  if (leg === 'unknown' || newp === 'unknown') return { ok: false, message: '无法确认配置现在的样子（claude 命令超时，或配置文件读不了）' }
  if (newp === 'ours' && leg !== 'ours') { rec.phase = 'swapped'; writeLog(ctx, lg); return { ok: true } } // 上一次已经换过
  if (leg !== 'ours') return { ok: false, message: `旧配置已经不在（${leg}）` }
  if (no.file) {
    const raw = readText(no.file), cur = raw === null ? null : sha256(raw)
    if (rec.untouched === undefined) {
      const pre = readPre(ctx, t.tool)
      rec.untouched = !!(pre && pre.afterHash && raw !== null && cur === pre.afterHash) // 装完后这份文件没人动过，卸载时才能整份还原
      rec.rawHash = cur
      writeLog(ctx, lg)
    } else if (rec.untouched && cur !== rec.rawHash && cur !== rec.intended) {
      // 上次在写入前被杀，这期间文件被人改过：不能再当“没动过”整份还原
      rec.untouched = false
      writeLog(ctx, lg)
    }
  }
  const hooks = { before: (text) => {
    if (!no.file) return
    rec.intended = sha256(text) // 写入前先落盘：计划写成什么样、原文哈希，被杀后重跑能核对
    writeLog(ctx, lg)
    setAfter(ctx, t.tool, rec.untouched ? text : null)
    killAt('write')
  } }
  const r = w.swap(L, ctx, no, hooks)
  if (!r.ok) return r
  rec.phase = 'swapped'
  if (r.bak) rec.bak = r.bak
  if (typeof r.text === 'string') rec.after = sha256(r.text)
  if (r.tightened) rec.tightenedFrom = r.tightened.from
  writeLog(ctx, lg)
  return { ok: true, tightened: r.tightened }
}

/** 出错回滚：按现状把新名项换回旧名项，删新 Skill、新目录、这次做的备份。返回是否回滚干净。旧记录不在了就什么都不删。 */
function rollback(ctx, L, ls, lg, plan, det) {
  const np = paths(ctx)
  const old = readState(L)
  if (!old || old.corrupt) {
    say(ctx, `旧名记录已经不在，没有回滚，也没有删除 ~/${NEW.dirName}。新记录和令牌都还在，迁移日志留在 ${shown(ctx, np.logFile)}。排除原因后再运行 ${NPX} install 接着做完；要全部清掉运行 ${NPX} uninstall。`)
    return false
  }
  let clean = true
  const tools = (mode(ls) === 'done' ? plan.migrate.map((x) => x.t) : [])
  for (const t of [...tools].reverse()) {
    try {
      const w = WRITERS[t.tool]
      const nt = retarget(ctx, t)
      const lo = toolOpts(L, ls, t, det), no = toolOpts(ctx, ls, nt, det)
      if (w.present(ctx, no) !== 'ours') continue
      const rec = lg.tools[t.tool] || {}
      const back = () => { if (no.file && rec.tightenedFrom && ctx.platform !== 'win32') { try { fs.chmodSync(realPath(no.file), rec.tightenedFrom) } catch { /* 忽略 */ } } } // 迁移时收紧过权限，回滚时改回原权限
      if (no.file) {
        const cur = readText(no.file)
        if (rec.bak && rec.after && cur !== null && sha256(cur) === rec.after && fs.existsSync(rec.bak)) { writeAtomic(ctx, no.file, fs.readFileSync(rec.bak, 'utf8'), rec.tightenedFrom ?? modeOf(realPath(no.file))); back(); continue }
      }
      lo.fromOpts = no
      const r = w.swap(ctx, L, lo, {})
      if (!r.ok) { clean = false; say(ctx, `${label(t.tool)}：回滚没成功：${r.message}`) } else back()
    } catch (e) { clean = false; say(ctx, `${label(t.tool)}：回滚没成功：${e.message}`) }
  }
  if (!clean) {
    say(ctx, `回滚没做完，迁移日志留在 ${shown(ctx, np.logFile)}。再运行 ${NPX} install 会接着往前做完；运行 uninstall 则新旧一起清。`)
    return false
  }
  for (const d of lg.skills || []) { try { removeSkill(d, NEW) } catch { clean = false } }
  for (const b of [...ctx.backups, ...Object.values(lg.tools || {}).map((r) => r.bak).filter(Boolean)]) fs.rmSync(b, { force: true })
  fs.rmSync(np.dataDir, { recursive: true, force: true })
  if (np.winLocal) fs.rmSync(np.winLocal, { recursive: true, force: true })
  say(ctx, '已回滚，和迁移前一样：旧接入照常使用。')
  return true
}
const mode = (ls) => ls.status

// ---------------------------------------------------------------- 新记录、提交、清理旧名
function newState(ctx, ls, dropped, skills) {
  const dropSet = new Map(dropped.map((d) => [d.t.tool, d.reason]))
  const st = JSON.parse(JSON.stringify(ls))
  st.tools = (ls.tools || []).map((t) => {
    const nt = retarget(ctx, t)
    return dropSet.has(t.tool) ? { ...nt, result: { state: 'skipped', reason: dropSet.get(t.tool) } } : nt
  })
  if (ls.status === 'done') st.skills = skills
  st.migratedFrom = { app: LEGACY.cli, at: new Date().toISOString() }
  return st
}

/**
 * 提交之后：旧名下属于本工具的东西（没迁移的工具的配置、旧 Skill、旧目录）全部清掉。每一步都可重复执行。
 * 吊销令牌前先对一下：和新名下正在用的令牌相同就不吊销。extra：本地令牌文件丢了、从配置里读出的令牌（工具名到令牌）。
 */
async function cleanupLegacy(ctx, L, ls, ns, det, extra = new Map()) {
  const lp = paths(L)
  const mine = newTokenSet(ctx)
  for (const t of connectedTools(ls)) {
    const nt = (ns.tools || []).find((x) => x.tool === t.tool)
    if (nt && nt.result && nt.result.state === 'connected') continue
    const lo = toolOpts(L, ls, t, det)
    if (t.tool === 'claude-code' && !lo.bin) { say(ctx, `${label(t.tool)}：找不到 claude 命令，旧配置和令牌 ${t.name} 原样保留（工具名还是 mcp__${LEGACY.server}__…）。claude 可用后运行 ${NPX} install --force 重新接入，再手动执行 claude mcp remove ${LEGACY.server} --scope user；要吊销旧令牌，请主人到面板“接入的 AI”里操作。`); continue }
    try { WRITERS[t.tool].remove(L, lo) } catch { /* 删不掉就留着，status 会列出 */ }
    const tok = readTokenFile(t.tokenFile) || extra.get(t.tool) || ''
    if (!tok) { say(ctx, `${label(t.tool)}：旧令牌 ${t.name} 的本地文件丢了，读不到它，没能吊销。请主人到面板“接入的 AI”里吊销它。`); continue }
    if (mine.has(tok)) { say(ctx, `${label(t.tool)}：旧令牌 ${t.name} 和新接入正在用的是同一枚，没有吊销。`); continue }
    const d = await disconnect(ls.url, tok)
    say(ctx, d.ok ? `${label(t.tool)}：没迁移的旧令牌 ${t.name} ${d.already ? '本来就已失效' : '已吊销'}。` : `${label(t.tool)}：旧令牌 ${t.name} 没能吊销（${d.why}），请主人到面板“接入的 AI”里吊销它。`)
  }
  for (const d of [lp.claudeSkills, lp.codexSkills]) removeSkill(d, LEGACY)
  fs.rmSync(lp.stateFile, { force: true })
  killAt('clean')
  fs.rmSync(lp.dataDir, { recursive: true, force: true })
  if (lp.winLocal) fs.rmSync(lp.winLocal, { recursive: true, force: true })
}

/**
 * 旧记录已经没了（清旧目录时被杀）、新记录在：把旧名下还认得出的东西收尾。
 * 配置里本工具写的旧项删掉；旧令牌副本里和新名下相同的不吊销，其余吊销；旧 Skill、旧目录删掉。
 */
async function purgeLegacyResidue(ctx, L, ns, det) {
  const lp = paths(L)
  const mine = newTokenSet(ctx)
  const v = validateUrl(ns.url, { allowHost: ns.allowHost })
  for (const tool of TOOLS) {
    if (!det[tool].found || (tool === 'claude-code' && !det[tool].bin)) continue
    const o = toolOpts(L, { url: ns.url }, { tool, name: tool, tokenFile: ctx.P.join(lp.tokensDir, tool + '.token') }, det)
    try { if (WRITERS[tool].present(L, o) === 'ours') { WRITERS[tool].remove(L, o); say(ctx, `${label(tool)}：清掉旧名（${LEGACY.server}）留下的配置。`) } } catch { /* 删不掉就留着 */ }
  }
  let names = []
  try { names = fs.readdirSync(lp.tokensDir) } catch { /* 目录已删 */ }
  for (const n of names) {
    if (n.startsWith('claude-code.') && !det['claude-code'].bin) continue
    const tok = readTokenFile(ctx.P.join(lp.tokensDir, n))
    if (!tok || mine.has(tok)) continue
    if (!v.ok) { say(ctx, `旧令牌文件 ${n} 没能吊销（记录里的地址不合规，没有向它发送令牌），请主人到面板“接入的 AI”里吊销。`); continue }
    const d = await disconnect(ns.url, tok)
    say(ctx, d.ok ? `旧令牌文件 ${n}：${d.already ? '本来就已失效' : '已吊销'}。` : `旧令牌文件 ${n} 没能吊销（${d.why}），请主人到面板“接入的 AI”里吊销。`)
  }
  for (const d of [lp.claudeSkills, lp.codexSkills]) removeSkill(d, LEGACY)
  fs.rmSync(lp.dataDir, { recursive: true, force: true })
  if (lp.winLocal) fs.rmSync(lp.winLocal, { recursive: true, force: true })
}

/** 已批准但没写完：清掉旧名下属于本工具的项，再按新名把配置写完（沿用 install 的收尾）。 */
async function finishApproved(ctx, L, ls, st2, det, lg) {
  const np = paths(ctx)
  for (const t of ls.tools || []) {
    const lo = toolOpts(L, ls, t, det)
    if (t.tool === 'claude-code' && !lo.bin) continue
    try { WRITERS[t.tool].remove(L, lo) } catch (e) { say(ctx, `${label(t.tool)}：旧名配置没清掉：${e.message}`) }
  }
  await cleanupLegacy(ctx, L, ls, st2, det)
  fs.rmSync(np.logFile, { force: true })
  say(ctx, '记录已搬到新名下，接着把配置写完。')
  const { finish } = await import('./install.mjs')
  return STOP(await finish(ctx, st2))
}

async function resumeCommit(ctx, L, ls, ns, det, via) {
  say(ctx, '上次迁移做到最后一步被中断，接着做完。')
  try {
    if (ls.status === 'approved' && ns.status === 'approved') return await finishApproved(ctx, L, ls, ns, det, readLog(ctx))
    await cleanupLegacy(ctx, L, ls, ns, det)
    fs.rmSync(paths(ctx).logFile, { force: true })
  } catch (e) {
    say(ctx, `接着做完时出错：${e.message}。迁移日志留着，排除原因后再运行 ${NPX} install。`)
    return STOP(1)
  }
  return via === 'migrate' ? STOP(0) : GO
}
