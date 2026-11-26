import fs from 'node:fs'
import os from 'node:os'
import { VERSION, NPX } from './version.mjs'
import { paths, TOOLS, tildify } from './env.mjs'
import { resolveUrl, validateUrl } from './url.mjs'
import { connectCode, genToken, hashToken } from './code.mjs'
import { mkdirPrivate, writePrivate, protect } from './proc.mjs'
import { postConnect, getStatus, checkMcp, disconnect } from './api.mjs'
import { readState, writeState, deleteState, acquireLock, pruneDir } from './state.mjs'
import { detectAll } from './common.mjs'
import { WRITERS } from './writers.mjs'
import { takePre, setAfter, dropPre } from './origin.mjs'
import { installSkill, skillTargets } from './skill.mjs'
import { clean, displayWidth, ID_RE, NONCE_RE, CODE_RE, NAME_RE } from './text.mjs'
import { maybeMigrate } from './migrate.mjs'
import { say, label, readTokenFile, removeTokenFiles, pruneTokenDirs, withdraw, parseOnly, sameSet, toolOpts } from './common.mjs'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const POLL_MS = () => Number(process.env.HAKI_POLL_INTERVAL_MS) || 5000
const RETRY_MS = () => Number(process.env.HAKI_VERIFY_RETRY_MS) || 1500

export const EXAMPLES = [
  '看看 HAKI. 今天出了几条片，有什么要我处理的',
  '给 HAKI. 提个需求：这周多做两条新能源车的知识科普',
  '我上周提的需求做到哪了',
]

export function codeBox(ctx, code) {
  const line = `  核对码  ${code.slice(0, 3)} ${code.slice(3)}  `
  const bar = '─'.repeat(displayWidth(line))
  say(ctx)
  say(ctx, '┌' + bar + '┐'); say(ctx, '│' + line + '│'); say(ctx, '└' + bar + '┘')
  say(ctx, '请主人在飞书卡片（或面板“接入的 AI”）上核对这串数字，和这里的一样再点“照做”。')
  say(ctx, '（如果你是 AI 工具，请把上面这句话和核对码原样转告用户。）')
  say(ctx)
}

export async function install(ctx, opts) {
  if (typeof process.getuid === 'function' && process.getuid() === 0 && !process.env.HAKI_ALLOW_ROOT) {
    say(ctx, '检测到以 root（sudo）身份运行：配置文件会变成 root 所有，普通用户之后改不了。请用平时的账号直接运行。')
    return 1
  }
  const only = parseOnly(opts.only)
  if (!only.ok) { say(ctx, only.message); return 1 }
  // 旧名（v0.1.x）的接入记录：自动迁移，不发新申请；迁移时不理会 --only、--force
  const mg = await maybeMigrate(ctx, opts, 'install')
  if (mg.stop) return mg.code
  if (mg.moved) { opts = { ...opts, force: false }; only.list = null }
  if (opts.dryRun) return dryRun(ctx, opts, only.list)

  const release = acquireLock(ctx)
  if (!release) { say(ctx, `另一个 haki-cli 正在运行（~/.haki/lock），等它结束后再试。`); return 1 }
  try { return await locked(ctx, opts, only.list) } finally { release() }
}

async function chooseUrl(ctx, opts, st) {
  if (!opts.url && st && st.url) return validateUrl(st.url, { allowHost: st.allowHost })
  return resolveUrl({ flag: opts.url, isTTY: opts.isTTY, ask: opts.ask, allowHost: opts.allowHost })
}

function plan(ctx, onlyList, url, probeClaude) {
  const det = detectAll(ctx)
  const p = paths(ctx)
  const chosen = [], skipped = []
  for (const t of onlyList || TOOLS) {
    if (!det[t].found) { if (onlyList) skipped.push([t, '本机没有探测到']); continue }
    const o = { mcpUrl: url + '/mcp', bin: det['claude-code'].bin, file: det[t].file, tokenFile: p.tokensDir, connectScript: p.connectScript }
    if (t === 'claude-code' && !probeClaude) { chosen.push(t); continue }
    const r = WRITERS[t].probe(ctx, o)
    if (r.action === 'skip') skipped.push([t, r.reason]); else chosen.push(t)
  }
  return { det, chosen, skipped }
}

function dryRun(ctx, opts, onlyList) {
  return resolveUrl({ flag: opts.url, isTTY: opts.isTTY, ask: opts.ask, allowHost: opts.allowHost }).then((u) => {
    if (!u.ok) { say(ctx, u.message); return 1 }
    if (u.warn) say(ctx, u.warn)
    const { chosen, skipped } = plan(ctx, onlyList, u.url, false)
    say(ctx, `[dry-run] 智能体地址：${u.url}`)
    for (const [t, why] of skipped) say(ctx, `[dry-run] 跳过 ${label(t)}：${why}`)
    if (!chosen.length) { say(ctx, '[dry-run] 没有可接入的工具。'); return 1 }
    say(ctx, `[dry-run] 将接入：${chosen.map(label).join('、')}`)
    say(ctx, '[dry-run] 不会发接入申请，也不会写任何文件（Claude Code 的同名配置检查留到正式运行时做）。')
    return 0
  })
}

/** 等批的申请不要了：删 .pending；有旧的已完成记录就恢复它，没有就清掉。 */
export function dropPending(ctx, st) {
  removeTokenFiles(st)
  if (st.prev) writeState(ctx, st.prev)
  else deleteState(ctx)
  pruneTokenDirs(ctx); pruneDir(ctx)
}

async function locked(ctx, opts, onlyList) {
  let st = readState(ctx)
  let prev = null
  if (st && st.corrupt) {
    if (!opts.force) { say(ctx, '~/.haki/state.json 损坏。确认没有在等批的申请后，加 --force 重新来过。'); return 1 }
    st = null
  }
  const u = await chooseUrl(ctx, opts, st)
  if (!u.ok) { say(ctx, u.message); return 1 }
  if (u.warn) say(ctx, u.warn)
  const url = u.url
  const allowHost = u.offList ? u.host : undefined

  // 中断处理：按当前走到哪一步决定怎么收尾
  const sig = { phase: null, live: null, posting: false, tools: null }
  const onSignal = async () => {
    say(ctx, '\n收到中断。')
    if (sig.phase === 'finish') {
      if (sig.live) { try { writeState(ctx, sig.live) } catch { /* 忽略 */ } }
      say(ctx, '这张申请已经批准，配置可能写了一半。重跑 install 会接着做完；不想要了就运行 uninstall 清理。')
    } else if (sig.live) {
      const w = await withdraw(ctx, sig.live)
      if (w === 'done') dropPending(ctx, sig.live)
      else if (w === 'approved') { sig.live.status = 'approved'; writeState(ctx, sig.live) }
    } else if (sig.posting) {
      removeTokenFiles({ tools: sig.tools || [] })
      say(ctx, '不确定申请有没有送到智能体。请主人在飞书卡片或面板“接入的 AI”里看有没有这台电脑的等批申请，有就点“不做”。')
    } else if (sig.tools) { removeTokenFiles({ tools: sig.tools }); say(ctx, '已删除刚生成的本地令牌。') }
    pruneTokenDirs(ctx)
    process.exit(130)
  }
  process.once('SIGINT', onSignal); process.once('SIGTERM', onSignal)
  try {
    if (st) {
      if (st.url !== url && !opts.force) {
        say(ctx, `已有一份接入记录用的是 ${st.url}，这次给的地址是 ${url}，不一致，已拒绝。继续用原地址请去掉 --url；要换地址请加 --force（会先撤回等批的申请再重来）。`)
        return 1
      }
      if (opts.force) {
        if (st.status === 'approved') {
          say(ctx, '上次批准后配置没写完，这时不能 --force。先不带 --force 再运行一次接着做完，或者运行 uninstall 清理。')
          return 1
        }
        if (st.status === 'pending' || st.abort) {
          const w = await withdraw(ctx, st)
          if (w === 'approved') { st.status = 'approved'; writeState(ctx, st); return 1 }
          if (w === 'failed') return 1
          prev = st.prev || null
          dropPending(ctx, st)
        } else { prev = { ...st }; delete prev.prev }
        st = null
      }
    }

    if (st) {
      if (onlyList && !sameSet(onlyList, st.tools.map((t) => t.tool))) {
        say(ctx, `已有的接入记录针对 ${st.tools.map((t) => label(t.tool)).join('、')}，和这次的 --only 不一样。要换请加 --force。`)
        return 1
      }
      if (st.abort) {
        const w = await withdraw(ctx, st)
        if (w === 'done') { dropPending(ctx, st); say(ctx, '上一次中止留下的申请已清掉，请重新运行命令。') }
        else if (w === 'approved') { st.status = 'approved'; writeState(ctx, st) }
        return 1
      }
      if (st.status === 'done') {
        say(ctx, `已经接入过：${st.tools.filter((t) => t.result && t.result.state === 'connected').map((t) => label(t.tool)).join('、') || '（无）'}。查看状态：${NPX} status；重新接入：加 --force。`)
        return 0
      }
      if (st.status === 'approved') { say(ctx, '上次批准后没写完，接着做。'); sig.phase = 'finish'; sig.live = st; return finish(ctx, st) }
      return resume(ctx, st, opts, false, sig)
    }

    // ---- 新申请
    const { chosen, skipped } = plan(ctx, onlyList, url, true)
    for (const [t, why] of skipped) say(ctx, `跳过 ${label(t)}：${why}`)
    if (!chosen.length) {
      say(ctx, onlyList ? '指定的工具都没法接入。' : '本机没有探测到 Claude Code、Codex、Cursor 或 Claude 桌面版，没有可接入的工具。')
      return 1
    }
    say(ctx, `智能体地址：${url}`)
    say(ctx, `将接入：${chosen.map(label).join('、')}`)

    const p = paths(ctx)
    const tools = chosen.map((t) => ({ tool: t, tokenFile: ctx.P.join(p.tokensDir, t + '.token'), pendingFile: ctx.P.join(p.tokensDir, t + '.pending'), oldFile: ctx.P.join(p.tokensDir, t + '.old'), hash: '' }))
    const secrets = {}
    sig.tools = tools
    mkdirPrivate(ctx, p.dataDir); mkdirPrivate(ctx, p.tokensDir)
    for (const t of tools) { secrets[t.tool] = genToken(); writePrivate(ctx, t.pendingFile, secrets[t.tool]); t.hash = hashToken(secrets[t.tool]) }
    const device = os.hostname() || 'device'
    const osName = ctx.platform === 'darwin' ? 'macos' : ctx.platform === 'win32' ? 'windows' : 'linux'
    const fail = () => { removeTokenFiles({ tools }); pruneTokenDirs(ctx); pruneDir(ctx) }
    let r
    sig.posting = true
    try { r = await postConnect(url, { device, os: osName, tools: tools.map((t) => ({ tool: t.tool, hash: t.hash })) }) }
    catch (e) {
      fail()
      if (e.maybeSent) say(ctx, `不确定申请有没有送到智能体 ${url}（${e.message}）。它可能已经收下了。请主人在飞书卡片或面板“接入的 AI”里看有没有这台电脑的等批申请，有就点“不做”，然后再重试。`)
      else say(ctx, `连不上智能体 ${url}（${e.message}）。请确认地址正确、智能体在运行，并且这台电脑能访问它。没有发出任何申请。`)
      return 1
    } finally { sig.posting = false }
    const j = r.json
    if (r.status !== 200 || !j || !j.ok) {
      fail()
      if (r.status === 409 && j && j.error === 'connect_name_pending') say(ctx, '同名的接入申请还在等批：请主人在飞书卡片或面板“接入的 AI”上点“不做”后再试。')
      else say(ctx, `智能体没有接受申请（HTTP ${r.status}）：${clean((j && (j.message || j.error)) || '无说明')}`)
      return 1
    }
    const names = j.names === undefined ? null : j.names
    const bad = !ID_RE.test(String(j.id)) || !NONCE_RE.test(String(j.nonce)) || !CODE_RE.test(String(j.code))
      || (names !== null && !(Array.isArray(names) && names.length === tools.length && names.every((n) => typeof n === 'string' && NAME_RE.test(n))))
    if (bad) {
      fail()
      say(ctx, '智能体的回包缺字段或格式不对，已中止，不接入。')
      if (ID_RE.test(String(j.id)) && NONCE_RE.test(String(j.nonce))) await withdraw(ctx, { url, id: j.id, nonce: j.nonce })
      return 1
    }
    const expiresAt = typeof j.expiresAt === 'string' ? clean(j.expiresAt, 40) : null
    st = {
      v: 1, url, id: j.id, nonce: j.nonce, code: String(j.code), device, os: osName, createdAt: new Date().toISOString(), expiresAt, status: 'pending',
      tools: tools.map((t, i) => ({ tool: t.tool, name: (names && names[i]) || `haki-${t.tool}`, tokenFile: t.tokenFile, pendingFile: t.pendingFile, oldFile: t.oldFile })),
    }
    if (allowHost) st.allowHost = allowHost
    if (prev) st.prev = prev
    writeState(ctx, st)
    sig.live = st
    const mine = connectCode(j.nonce, tools.map((t) => t.hash))
    if (mine !== String(j.code)) {
      say(ctx, `核对码不一致（本地 ${mine}，智能体 ${j.code}）：智能体收到的内容和这里发出的不同。已中止，不接入。`)
      st.abort = true; writeState(ctx, st)
      if ((await withdraw(ctx, st)) === 'done') dropPending(ctx, st)
      return 1
    }
    return await resume(ctx, st, opts, true, sig)
  } finally {
    process.removeListener('SIGINT', onSignal); process.removeListener('SIGTERM', onSignal)
  }
}

async function resume(ctx, st, opts, fresh, sig) {
  say(ctx, fresh ? '接入申请已发出，等待主人批准。' : `接入申请 ${st.id} 还在，继续查批准结果。`)
  codeBox(ctx, st.code)
  const waitSec = opts.wait ?? 90
  const deadline = Date.now() + waitSec * 1000
  let fails = 0
  const noted = new Set()
  for (;;) {
    let r = null
    try { r = await getStatus(st.url, st.id); fails = 0 } catch (e) {
      if (++fails >= 3) { say(ctx, `连不上智能体（${e.message}），申请记录保留，稍后再跑一次同一条命令。`); return 1 }
    }
    if (r) {
      const s = r.json && r.json.status
      if (r.status === 404) { dropPending(ctx, st); say(ctx, '智能体那边已经没有这张申请，本地记录清掉了，请重新运行命令。'); return 1 }
      if (r.status === 401 || r.status === 403) {
        say(ctx, `智能体拒绝了查询（HTTP ${r.status}）：${clean((r.json && (r.json.message || r.json.error)) || '无说明')}`)
        say(ctx, '常见原因：这台电脑的 Tailscale 登录名不在主人的允许名单里。请主人确认后再运行一次同一条命令；申请记录保留。')
        return 1
      }
      if (r.status === 200 && s === 'approved') { sig.phase = 'finish'; sig.live = st; return finish(ctx, st) }
      if (r.status === 200 && typeof s === 'string' && s !== 'pending') {
        dropPending(ctx, st)
        const shown = clean(s, 20)
        say(ctx, s === 'expired' ? '申请过期了，没人批。已删除本地令牌，需要的话重新运行命令。' : `申请被拒绝（状态：${shown}）。已删除本地令牌。`)
        return 1
      }
      if (r.status !== 200 && !noted.has(r.status)) {
        noted.add(r.status)
        say(ctx, `智能体暂时没有正常回答（HTTP ${r.status}${r.json && (r.json.message || r.json.error) ? '：' + clean(r.json.message || r.json.error) : ''}），继续等。`)
      }
    }
    const left = deadline - Date.now()
    if (left <= 0) break
    await sleep(Math.min(POLL_MS(), left))
  }
  say(ctx, `等了 ${waitSec} 秒，主人还没批。申请 24 小时内有效，令牌在批准前不生效。`)
  say(ctx, '主人批准后，再运行一次同一条命令，会接着做完（不会重发申请）。')
  return 0
}

/** 旧记录里的工具：新的接入写完后，把旧令牌吊销、不在新集合里的工具删配置。 */
async function cleanupPrev(ctx, st, det, connected, kept) {
  const prev = st.prev
  for (const pt of prev.tools) {
    if (!pt.result || pt.result.state !== 'connected' || kept.has(pt.tool)) continue
    const inNew = connected.has(pt.tool)
    if (!inNew) {
      const o = toolOpts(ctx, prev, pt, det)
      if (pt.tool === 'claude-code' && !o.bin) say(ctx, `找不到 claude 命令，Claude Code 里旧的 ${ctx.prof.server} 配置请手动执行 claude mcp remove ${ctx.prof.server} --scope user。`)
      else {
        try { const rm = WRITERS[pt.tool].remove(ctx, o); say(ctx, rm.ok ? `${label(pt.tool)}：旧配置已删除（新接入里没有它）。` : `${label(pt.tool)}：旧配置没删成：${rm.message}`) } catch (e) { say(ctx, `${label(pt.tool)}：旧配置没删成：${e.message}`) }
      }
    }
    const f = inNew || fs.existsSync(pt.oldFile) ? pt.oldFile : pt.tokenFile
    const tok = readTokenFile(f)
    if (tok) {
      const d = await disconnect(prev.url, tok)
      say(ctx, d.ok ? `${label(pt.tool)}：旧令牌 ${pt.name} 已吊销。` : `${label(pt.tool)}：旧令牌 ${pt.name} 没能吊销（${d.why}），请主人到面板“接入的 AI”里吊销它。`)
    }
    fs.rmSync(pt.oldFile, { force: true })
    if (!inNew) { fs.rmSync(pt.tokenFile, { force: true }); dropPre(ctx, pt.tool) }
  }
  delete st.prev
}

export async function finish(ctx, st) {
  const p = paths(ctx)
  st.status = 'approved'; writeState(ctx, st)
  const det = detectAll(ctx)
  const connected = new Set(), unused = [], kept = new Set()
  let desktopScript = false
  const tight = []
  const prev = st.prev
  const prevByTool = new Map(((prev && prev.tools) || []).filter((t) => t.result && t.result.state === 'connected').map((t) => [t.tool, t]))
  for (const t of st.tools) {
    if (fs.existsSync(t.pendingFile)) {
      if (prevByTool.has(t.tool) && fs.existsSync(t.tokenFile)) { fs.rmSync(t.oldFile, { force: true }); fs.renameSync(t.tokenFile, t.oldFile) } else fs.rmSync(t.tokenFile, { force: true })
      fs.renameSync(t.pendingFile, t.tokenFile)
    }
    try { protect(ctx, t.tokenFile, false) } catch { /* 权限设置失败不影响写配置，status 会提示 */ }
    t.result = { state: 'writing' }; writeState(ctx, st)
    const w = WRITERS[t.tool]
    const o = toolOpts(ctx, st, t, det)
    if (t.tool === 'claude-code' && !o.bin) { t.result = { state: 'skipped', reason: '找不到 claude 命令' } }
    else {
      const pr = w.probe(ctx, o)
      if (pr.action === 'skip') t.result = { state: 'skipped', reason: pr.reason }
      else {
        if (t.tool === 'claude-desktop' && !desktopScript) {
          fs.copyFileSync(new URL('../assets/connect.mjs', import.meta.url), p.connectScript); desktopScript = true
        }
        let wr
        try {
          if (o.file) takePre(ctx, t.tool, o.file, w.present(ctx, o) === 'ours')
          wr = w.write(ctx, o)
        } catch (e) { wr = { ok: false, message: e.message } }
        if (wr.ok && o.file && typeof wr.text === 'string') setAfter(ctx, t.tool, wr.text)
        t.result = wr.ok ? { state: 'connected' } : { state: 'failed', reason: wr.message }
        if (wr.ok && wr.tightened) tight.push([o.file, wr.tightened.from])
      }
      if (t.result.state !== 'connected' && o.file && !prevByTool.has(t.tool)) dropPre(ctx, t.tool)
    }
    writeState(ctx, st)
    if (t.result.state === 'connected') { connected.add(t.tool); say(ctx, `已接入 ${label(t.tool)}（令牌 ${t.name}）`) }
    else { say(ctx, `未接入 ${label(t.tool)}：${t.result.reason}`); unused.push(t) }
  }
  for (const t of unused) {
    const tok = readTokenFile(t.tokenFile)
    if (tok) { const d = await disconnect(st.url, tok); say(ctx, d.ok ? `${label(t.tool)} 的令牌没用上，已吊销。` : `${label(t.tool)} 的令牌没用上，但吊销没成功（${d.why}），请主人到面板“接入的 AI”里吊销 ${t.name}。`) }
    fs.rmSync(t.tokenFile, { force: true })
    const pt = prevByTool.get(t.tool)
    if (pt && prev.url === st.url && fs.existsSync(t.oldFile)) {
      // 新的没写成，原来的接入还在用：把旧令牌放回去，保留旧记录
      fs.renameSync(t.oldFile, t.tokenFile)
      t.result = pt.result; t.name = pt.name; connected.add(t.tool); kept.add(t.tool)
      say(ctx, `${label(t.tool)}：新接入没成功，保留原来的接入（令牌 ${pt.name}）。`)
    }
  }
  if (!connected.size) {
    if (prev) writeState(ctx, prev); else deleteState(ctx)
    pruneTokenDirs(ctx); pruneDir(ctx)
    say(ctx, prev ? '一个工具都没接上，原来的接入没有动。' : '一个工具都没接上，没有改动。')
    return 1
  }
  if (prev) await cleanupPrev(ctx, st, det, connected, kept)
  st.skills = []
  for (const dest of skillTargets(ctx, connected)) {
    let r
    try { r = installSkill(dest, VERSION) } catch (e) { r = { ok: false, message: `HAKI. Skill 没装成（${dest.replace(ctx.home, '~')}）：${e.message}` } }
    if (r.ok) { st.skills.push(dest); say(ctx, `已安装 HAKI. Skill：${tildify(ctx, dest)}`) } else say(ctx, r.message)
  }
  for (const [f, from] of tight) say(ctx, `提醒：${tildify(ctx, f)} 里有令牌，已把它的权限从 ${from.toString(8)} 收紧为 600（卸载时会改回）。`)

  let n = null, lastErr = ''
  for (const t of st.tools.filter((x) => connected.has(x.tool))) {
    const tok = readTokenFile(t.tokenFile)
    let names = null
    for (let i = 0; i < 4 && !names; i++) {
      try { names = await checkMcp(st.url, tok) } catch (e) { lastErr = e.message; if (i < 3) await sleep(RETRY_MS()) }
    }
    if (!names) {
      try { const r = await getStatus(st.url, st.id); lastErr += `（申请状态：${clean(r.json && r.json.status, 20)}）` } catch { /* 忽略 */ }
      continue
    }
    if (n === null) n = names.length
  }
  delete st.nonce
  st.status = 'done'; st.finishedAt = new Date().toISOString()
  writeState(ctx, st)
  say(ctx)
  if (n === null) {
    say(ctx, `配置已写好，但用新令牌连智能体没通过：${lastErr}。稍后运行 ${NPX} status 再查。`)
    return 1
  }
  say(ctx, `连通检查通过：接上了 ${n} 个工具。`)
  say(ctx)
  say(ctx, '在 Agent 里直接说：')
  for (const e of EXAMPLES) say(ctx, `  “${e}”`)
  say(ctx)
  say(ctx, '提醒：已接入的工具要重启，或新开一个会话，才会看到 HAKI. 的工具和 Skill。')
  return 0
}
