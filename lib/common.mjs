// install、status、uninstall 共用的小函数。
import fs from 'node:fs'
import { paths, TOOLS, TOOL_LABEL } from './env.mjs'
import { detectTools } from './detect.mjs'
import { postWithdraw, getStatus } from './api.mjs'
import { readPre } from './origin.mjs'
import { clean } from './text.mjs'
import { NEW } from './names.mjs'

export const say = (ctx, s = '') => ctx.out(s)
export const label = (t) => TOOL_LABEL[t] || t

export function readTokenFile(f) { try { return fs.readFileSync(f, 'utf8').trim() } catch { return '' } }

/** 一个工具当前用的令牌文件：有刚生成的 .pending 就用它，否则用正式名。 */
export function tokenPathOf(t) { return fs.existsSync(t.pendingFile) ? t.pendingFile : t.tokenFile }

/** 清理等批申请留下的令牌：只删 .pending，不碰正式的 .token（可能是已经在用的旧令牌）。 */
export function removeTokenFiles(state) {
  for (const t of state.tools || []) fs.rmSync(t.pendingFile, { force: true })
}

export function pruneTokenDirs(ctx) {
  const p = paths(ctx)
  for (const d of [p.tokensDir, p.winLocal]) {
    if (!d) continue
    try { if (fs.readdirSync(d).length === 0) fs.rmdirSync(d) } catch { /* 不存在或不空 */ }
  }
  try { if (p.winLocal && fs.readdirSync(p.winLocal).length === 0) fs.rmdirSync(p.winLocal) } catch { /* 忽略 */ }
}

/**
 * 凭 nonce 撤回等批的申请。返回：
 *  'done'      服务端已经不再等批（撤回成功、不存在、或已被拒绝/过期），可以删本地；
 *  'approved'  撤回时发现主人已经批准了，本地记录要保留；
 *  'failed'    没撤成，本地记录保留。
 */
export async function withdraw(ctx, state, retryHint = '稍后再跑一次同一条命令') {
  const failed = (why) => {
    say(ctx, `撤回没成功（${why}），本地记录保留。请主人在飞书卡片或面板“接入的 AI”上点“不做”，或${retryHint}。`)
    return 'failed'
  }
  try {
    const r = await postWithdraw(state.url, state.id, state.nonce)
    if (r.status === 200 && r.json && r.json.ok) { say(ctx, '已向智能体撤回这张等批的接入申请。'); return 'done' }
    if (r.status === 404) { say(ctx, '这张申请在智能体那边已经不存在，本地记录一并清掉。'); return 'done' }
    if (r.status === 409) {
      // 已经不是等批状态：可能是被批准了，也可能是被拒绝、过期，要再查一次才知道
      let s
      try { s = await getStatus(state.url, state.id) } catch (e) { return failed('撤回回了 409，再查状态时连不上：' + e.message) }
      const st = s.json && s.json.status
      if (s.status === 200 && st === 'approved') { say(ctx, '这张申请已经被主人批准了，没有撤回，本地记录保留。重跑 install 会接着做完。'); return 'approved' }
      if (s.status === 200 && st) { say(ctx, `这张申请在智能体那边已经不在等批状态（${clean(st, 20)}），本地记录一并清掉。`); return 'done' }
      if (s.status === 404) { say(ctx, '这张申请在智能体那边已经不存在，本地记录一并清掉。'); return 'done' }
      return failed(`撤回回了 409，再查状态也没得到结果（HTTP ${s.status}）`)
    }
    return failed(`HTTP ${r.status}${r.json && r.json.message ? '：' + clean(r.json.message) : ''}`)
  } catch (e) {
    return failed(e.message)
  }
}

export function parseOnly(only) {
  if (only === null || only === undefined) return { ok: true, list: null }
  const list = String(only).split(',').map((s) => s.trim()).filter(Boolean)
  const bad = list.filter((x) => !TOOLS.includes(x))
  if (bad.length || !list.length) return { ok: false, message: `--only 里有不认识的工具：${bad.join('、') || '（空）'}。可选：${TOOLS.join('、')}。` }
  return { ok: true, list: [...new Set(list)] }
}

export const detectAll = (ctx) => detectTools(ctx)

export const sameSet = (a, b) => a.length === b.length && [...a].sort().join() === [...b].sort().join()

export function toolOpts(ctx, st, t, det) {
  const p = paths(ctx)
  const file = t.tool === 'codex' ? p.codexConfig : t.tool === 'cursor' ? p.cursorConfig : t.tool === 'claude-desktop' ? p.desktopConfig : null
  return {
    mcpUrl: st.url + '/mcp',
    bin: det && det['claude-code'] ? det['claude-code'].bin : null,
    file,
    token: readTokenFile(tokenPathOf(t)),
    tokenFile: t.tokenFile,
    connectScript: p.connectScript,
    pre: file ? readPre(ctx, t.tool) : null,
  }
}

/** 新名那一套目录里所有令牌的值（正式的、等批的、被换下的）。旧名那一轮吊销之前先对一下，同一枚令牌新接入正在用就不能吊销。 */
export function newTokenSet(ctx) {
  const set = new Set()
  const dir = paths({ ...ctx, prof: NEW }).tokensDir
  let names = []
  try { names = fs.readdirSync(dir) } catch { /* 没有目录 */ }
  for (const n of names) { const t = readTokenFile(ctx.P.join(dir, n)); if (t) set.add(t) }
  return set
}

/** 以 root 身份运行：配置文件会变成 root 所有。返回 true 表示已拒绝。 */
export function refuseRoot(ctx) {
  if (typeof process.getuid === 'function' && process.getuid() === 0 && !process.env.HAKI_ALLOW_ROOT) {
    say(ctx, '检测到以 root（sudo）身份运行：配置文件会变成 root 所有，普通用户之后改不了。请用平时的账号直接运行。')
    return true
  }
  return false
}
