// 四家工具的配置读写。服务名、标记、环境变量名都从 ctx.prof（名字档案）取：NEW 是 haki，LEGACY 用来认旧名残留和迁移。
// 每个 writer 有 probe（预检）、write、remove、present、swap（迁移：同一次写入里把旧名项换成新名项）。
// 写文件：先备份（600）、同目录写临时文件再改名；写令牌的文件先收紧到 600（原权限记在 origin 里，卸载时改回）。
import fs from 'node:fs'
import { NEW } from './names.mjs'
import { run } from './proc.mjs'
import { backupFile, readText, writeAtomic, realPath, modeOf, sha256 } from './fsutil.mjs'
import { findNode } from './detect.mjs'

const redact = (s, token) => (token ? String(s).split(token).join('***') : String(s))

/** 写入并返回 {tightened}：holdsToken 的文件强制 600，否则沿用原权限。Windows 不处理权限位。 */
function commit(ctx, file, text, holdsToken) {
  const win = ctx.platform === 'win32'
  const cur = modeOf(realPath(file))
  let mode, tightened = null
  if (!win) {
    if (holdsToken) { mode = 0o600; if (cur !== null && (cur & 0o077)) tightened = { from: cur } }
    else mode = cur ?? 0o600
  }
  backupFile(ctx, file)
  writeAtomic(ctx, file, text, mode)
  return { tightened }
}

/** 卸载时的权限：现在还是 600 才改回原权限。 */
function restoreMode(ctx, file, pre) {
  if (ctx.platform === 'win32') return undefined
  const cur = modeOf(realPath(file))
  return cur === 0o600 && pre && pre.mode && pre.mode !== 0o600 ? pre.mode : cur ?? undefined
}

/** 文件现在的内容正好是我们写完后的样子，并且记着原文：整份写回原文。返回 true 表示已处理。 */
function restoreVerbatim(ctx, o, raw) {
  const pre = o.pre
  if (!pre || typeof pre.text !== 'string' && pre.kind !== 'absent') return false
  if (!pre.afterHash || sha256(raw) !== pre.afterHash) return false
  backupFile(ctx, o.file)
  if (pre.kind === 'absent') fs.rmSync(o.file, { force: true })
  else writeAtomic(ctx, o.file, pre.text, restoreMode(ctx, o.file, pre))
  return true
}

// ---------------------------------------------------------------- Claude Code
const CLAUDE_GET_TIMEOUT = () => Number(process.env.HAKI_CLAUDE_GET_TIMEOUT_MS) || 20000

/** 先读 ~/.claude.json（只读）里用户级 mcpServers：有没有这一项、地址是不是本智能体的。读不到再退回 claude mcp get。返回 null 表示这条路没法判断。 */
function claudeFromFile(ctx, mcpUrl) {
  const dir = ctx.env.CLAUDE_CONFIG_DIR || ctx.home
  const file = ctx.P.join(dir, '.claude.json')
  for (let i = 0; i < 2; i++) { // 读失败或解析失败重试一次（Claude 可能正在写它）
    let raw
    try { raw = fs.readFileSync(file, 'utf8') } catch (e) { if (e.code === 'ENOENT') return null; continue }
    let j
    try { j = JSON.parse(raw) } catch { continue }
    if (!j || typeof j !== 'object') continue
    const servers = j.mcpServers
    if (servers !== undefined && (servers === null || typeof servers !== 'object' || Array.isArray(servers))) return null
    const e = servers && servers[ctx.prof.server]
    if (e === undefined) return { state: 'absent' }
    const url = e && typeof e === 'object' && typeof e.url === 'string' ? e.url.replace(/\/+$/, '') : ''
    if (url === mcpUrl) return { state: 'ours' }
    return { state: 'foreign', where: url || '地址未知' }
  }
  return null
}

/** state: ours | foreign | absent | unknown（claude 命令超时或出错，说不准有没有这一项，调用方要停下说明，不能当成“没有”）。 */
function claudeGet(ctx, bin, mcpUrl) {
  const f = claudeFromFile(ctx, mcpUrl)
  if (f) return f
  const ms = CLAUDE_GET_TIMEOUT()
  const r = run(ctx, bin, ['mcp', 'get', ctx.prof.server], { timeout: ms })
  if (r.error && r.error.code === 'ETIMEDOUT') return { state: 'unknown', why: `claude mcp get 超过 ${Math.round(ms / 1000)} 秒没有返回（它会试连 MCP 服务）` }
  if (r.code === -1) return { state: 'unknown', why: `claude mcp get 没能运行：${(r.error && r.error.message) || '无输出'}` }
  if (r.code !== 0) return { state: 'absent' }
  const urls = ((r.stdout + '\n' + r.stderr).match(/https?:\/\/[^\s"'<>]+/g) || []).map((u) => u.replace(/[.,;)\]]+$/, '').replace(/\/+$/, ''))
  if (urls.includes(mcpUrl)) return { state: 'ours' }
  return { state: 'foreign', where: urls[0] || '地址未知' }
}

const unsure = (g, what) => ({ ok: false, unknown: true, message: `无法确认 Claude Code 里有没有 ${what} 项（${g.why}）。没有改动它，请确认 claude 命令正常、智能体可连后重试。` })

const claudeCode = {
  /** 迁移：先按 to 名字加上（带同一个令牌），确认读得到，再删 from 名字。每一步先看现状，可重复执行。 */
  swap(from, to, o) {
    const g = claudeGet(to, o.bin, o.mcpUrl)
    if (g.state === 'unknown') return unsure(g, to.prof.server)
    if (g.state === 'foreign') return { ok: false, message: `Claude Code 里已有别人的 ${to.prof.server} 项，不覆盖。` }
    if (g.state === 'absent') {
      const r = run(to, o.bin, ['mcp', 'add', '--transport', 'http', '--scope', 'user', to.prof.server, o.mcpUrl, '--header', `Authorization: Bearer ${o.token}`])
      if (r.code !== 0) return { ok: false, message: `claude mcp add 失败（退出码 ${r.code}）：${redact((r.stderr || r.stdout).trim().split('\n')[0] || '无输出', o.token).slice(0, 200)}。` }
      const chk = claudeGet(to, o.bin, o.mcpUrl)
      if (chk.state === 'unknown') return unsure(chk, to.prof.server)
      if (chk.state !== 'ours') return { ok: false, message: `claude mcp add 之后读不到 ${to.prof.server}。` }
    }
    const fg = claudeGet(from, o.bin, o.mcpUrl)
    if (fg.state === 'unknown') return unsure(fg, from.prof.server)
    if (fg.state === 'ours') {
      const rm = run(from, o.bin, ['mcp', 'remove', from.prof.server, '--scope', 'user'])
      if (rm.code !== 0) return { ok: false, message: `claude mcp remove ${from.prof.server} 失败（退出码 ${rm.code}）。` }
    }
    return { ok: true }
  },
  probe(ctx, o) {
    const g = claudeGet(ctx, o.bin, o.mcpUrl)
    if (g.state === 'unknown') return { action: 'skip', reason: unsure(g, ctx.prof.server).message }
    if (g.state === 'foreign') return { action: 'skip', reason: `Claude Code 里已有一项同名的 ${ctx.prof.server} 配置，指向 ${g.where}，不是本智能体的，不覆盖。要接入请先执行 claude mcp remove ${ctx.prof.server} --scope user。` }
    return { action: g.state === 'ours' ? 'replace' : 'add' }
  },
  present(ctx, o) { return claudeGet(ctx, o.bin, o.mcpUrl).state },
  tokenOf() { return null }, // claude mcp get 不给令牌，读不到
  write(ctx, o) {
    const g = claudeGet(ctx, o.bin, o.mcpUrl)
    if (g.state === 'unknown') return unsure(g, ctx.prof.server)
    if (g.state === 'foreign') return { ok: false, message: '同名配置不是本智能体的，未改动。' }
    if (g.state === 'ours') {
      const rm = run(ctx, o.bin, ['mcp', 'remove', ctx.prof.server, '--scope', 'user'])
      if (rm.code !== 0) return { ok: false, message: `claude mcp remove 失败（退出码 ${rm.code}），旧配置未换。` }
    }
    const r = run(ctx, o.bin, ['mcp', 'add', '--transport', 'http', '--scope', 'user', ctx.prof.server, o.mcpUrl, '--header', `Authorization: Bearer ${o.token}`])
    if (r.code !== 0) return { ok: false, message: `claude mcp add 失败（退出码 ${r.code}）：${redact((r.stderr || r.stdout).trim().split('\n')[0] || '无输出', o.token).slice(0, 200)}。这一项没有接上。` }
    return { ok: true }
  },
  remove(ctx, o) {
    const g = claudeGet(ctx, o.bin, o.mcpUrl)
    if (g.state === 'unknown') return unsure(g, ctx.prof.server)
    if (g.state === 'absent') return { ok: true, removed: false }
    if (g.state === 'foreign') return { ok: true, removed: false, message: '同名配置不是本工具写的，没动。' }
    const r = run(ctx, o.bin, ['mcp', 'remove', ctx.prof.server, '--scope', 'user'])
    return r.code === 0 ? { ok: true, removed: true } : { ok: false, message: `claude mcp remove 失败（退出码 ${r.code}）` }
  },
}

// ---------------------------------------------------------------- Codex（TOML）
export function findCodexBlock(raw, prof = NEW) {
  const CODEX_BEGIN = prof.codexBegin, CODEX_END = prof.codexEnd
  const s = raw.indexOf(CODEX_BEGIN)
  if (s < 0) return raw.includes(CODEX_END) ? { state: 'broken' } : { state: 'none' }
  if (s > 0 && raw[s - 1] !== '\n') return { state: 'broken' }
  const e = raw.indexOf(CODEX_END, s)
  if (e < 0) return { state: 'broken' }
  const lineEnd = raw.indexOf('\n', e)
  const end = lineEnd < 0 ? raw.length : lineEnd + 1
  const head = raw.slice(s, raw.indexOf('\n', s) < 0 ? raw.length : raw.indexOf('\n', s))
  return { state: 'ok', start: s, end, noeol: /\bnoeol\b/.test(head) }
}

const unq = (s) => s.replace(/\s*\.\s*/g, '.').replace(/["']/g, '').trim()

/**
 * 处理一行：剥掉 # 注释，多行字符串里的内容和边界去掉（用空字符串占位），单行字符串原样保留（表头、键名里可能有引号）。
 * 一行里关闭了多行串，后面剩下的部分接着扫。返回这一行剩下的文本和行尾的多行串状态。
 */
export function stripTomlLine(line, multi) {
  let out = '', i = 0
  if (multi) {
    const j = line.indexOf(multi)
    if (j < 0) return { text: '', multi }
    i = j + 3; multi = null
  }
  while (i < line.length) {
    const c = line[i], three = line.slice(i, i + 3)
    if (three === "'''" || three === '"""') {
      const j = line.indexOf(three, i + 3)
      out += '""'
      if (j < 0) return { text: out, multi: three }
      i = j + 3; continue
    }
    if (c === '#') break
    if (c === '"') {
      let j = i + 1
      while (j < line.length && line[j] !== '"') { if (line[j] === '\\') j++; j++ }
      out += line.slice(i, j + 1); i = j + 1; continue
    }
    if (c === "'") {
      let j = line.indexOf("'", i + 1); if (j < 0) j = line.length
      out += line.slice(i, j + 1); i = j + 1; continue
    }
    out += c; i++
  }
  return { text: out, multi }
}

/** 在去掉自己那一段之后的文本里找别的写法的同名项、没闭合的多行字符串。 */
export function scanCodex(raw, prof = NEW) {
  const NAME = prof.server
  let multi = null, table = ''
  const hit = (why) => ({ foreign: true, why })
  for (const line of raw.split(/\r?\n/)) {
    const s = stripTomlLine(line, multi)
    multi = s.multi
    const text = s.text
    if (text.trim() === '') continue
    const h = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*$/.exec(text)
    if (h) {
      table = unq(h[1])
      if (table === `mcp_servers.${NAME}` || table.startsWith(`mcp_servers.${NAME}.`)) return hit(`已有 [mcp_servers.${NAME}] 表`)
    } else {
      const k = /^\s*((?:[A-Za-z0-9_-]+|"[^"]*"|'[^']*')(?:\s*\.\s*(?:[A-Za-z0-9_-]+|"[^"]*"|'[^']*'))*)\s*=/.exec(text)
      if (k) {
        const key = unq(k[1])
        if (table === 'mcp_servers' && (key === NAME || key.startsWith(NAME + '.'))) return hit(`在 [mcp_servers] 下已有 ${NAME} 项`)
        if (table === '' && (key === `mcp_servers.${NAME}` || key.startsWith(`mcp_servers.${NAME}.`))) return hit(`已有点号写法的 mcp_servers.${NAME}`)
        if (table === '' && key === 'mcp_servers') return hit('文件里有内联写法的 mcp_servers，无法安全追加')
      }
    }
  }
  return multi ? { unclosed: true, why: '文件里有没闭合的多行字符串' } : { foreign: false }
}

function codexAnalyze(raw, prof = NEW) {
  if (raw === null) return { ok: true, block: { state: 'none' }, rest: '' }
  const b = findCodexBlock(raw, prof)
  if (b.state === 'broken') return { ok: false, why: `文件里有残缺的 ${prof.cli} 起止标记，不动。` }
  const rest = b.state === 'ok' ? raw.slice(0, b.start) + raw.slice(b.end) : raw
  const s = scanCodex(rest, prof)
  if (s.foreign || s.unclosed) return { ok: false, why: s.why + '，不动。' }
  return { ok: true, block: b, rest }
}

const codexBlockText = (prof, o, eol, noeol) => {
  const q = (s) => JSON.stringify(s)
  return [`${prof.codexBegin}${noeol ? ' noeol' : ''}`, `[mcp_servers.${prof.server}]`, `url = ${q(o.mcpUrl)}`, `http_headers = { Authorization = ${q('Bearer ' + o.token)} }`, prof.codexEnd].join(eol) + eol
}

const codex = {
  /**
   * 迁移：一次原子写入里把 from 名下本工具的段换成 to 名下的段。hooks.before(text) 在写文件前调用。
   * 返回 {ok, text, bak?}；to 名下已有别人的同名项、from 的段不完整都不动。
   */
  swap(from, to, o, hooks = {}) {
    const raw = readText(o.file)
    if (raw === null) return { ok: false, message: 'Codex 配置不存在。' }
    const fa = codexAnalyze(raw, from.prof)
    if (!fa.ok) return { ok: false, message: 'Codex 配置 ' + fa.why }
    if (fa.block.state !== 'ok') return { ok: false, message: `Codex 配置里没有 ${from.prof.cli} 写的段。` }
    const rest = raw.slice(0, fa.block.start) + raw.slice(fa.block.end)
    const ts = scanCodex(rest, to.prof)
    if (ts.foreign || ts.unclosed) return { ok: false, message: 'Codex 配置 ' + ts.why + '，不动。' }
    if (findCodexBlock(rest, to.prof).state !== 'none') return { ok: false, message: `Codex 配置里已有 ${to.prof.cli} 的起止标记，不动。` }
    const eol = raw.includes('\r\n') ? '\r\n' : '\n'
    const text = raw.slice(0, fa.block.start) + codexBlockText(to.prof, o, eol, fa.block.noeol) + raw.slice(fa.block.end)
    if (hooks.before) hooks.before(text)
    const n = to.backups.length
    const c = commit(to, o.file, text, true)
    return { ok: true, text, bak: to.backups.length > n ? to.backups[n] : null, tightened: c.tightened }
  },
  /** 配置里嵌着的令牌（读不到返回 null）。本地令牌文件丢了时，用它来吊销。 */
  tokenOf(ctx, o) {
    try {
      const raw = readText(o.file); if (raw === null) return null
      const b = findCodexBlock(raw, ctx.prof); if (b.state !== 'ok') return null
      const m = /Bearer ([^"\s]+)"/.exec(raw.slice(b.start, b.end))
      return m ? m[1] : null
    } catch { return null }
  },
  probe(ctx, o) {
    let raw
    try { raw = readText(o.file) } catch (e) { return { action: 'skip', reason: '读不了 Codex 配置：' + e.message } }
    const a = codexAnalyze(raw, ctx.prof)
    if (!a.ok) return { action: 'skip', reason: 'Codex 配置 ' + a.why }
    return { action: a.block.state === 'ok' ? 'replace' : 'add' }
  },
  present(ctx, o) {
    const raw = readText(o.file)
    if (raw === null) return 'absent'
    const b = findCodexBlock(raw, ctx.prof)
    if (b.state === 'ok') return 'ours'
    return scanCodex(raw, ctx.prof).foreign ? 'foreign' : 'absent'
  },
  write(ctx, o) {
    const raw = readText(o.file)
    const a = codexAnalyze(raw, ctx.prof)
    if (!a.ok) return { ok: false, message: 'Codex 配置 ' + a.why }
    const eol = raw && raw.includes('\r\n') ? '\r\n' : '\n'
    const mk = (noeol) => codexBlockText(ctx.prof, o, eol, noeol)
    let text
    if (a.block.state === 'ok') text = raw.slice(0, a.block.start) + mk(a.block.noeol) + raw.slice(a.block.end)
    else {
      const base = raw || ''
      const noeol = base !== '' && !base.endsWith('\n')
      text = base + (base === '' ? '' : (noeol ? eol : '') + eol) + mk(noeol)
    }
    if (text === raw) return { ok: true, text }
    const c = commit(ctx, o.file, text, true)
    return { ok: true, text, tightened: c.tightened }
  },
  remove(ctx, o) {
    const raw = readText(o.file)
    if (raw === null) return { ok: true, removed: false }
    const b = findCodexBlock(raw, ctx.prof)
    if (b.state !== 'ok') return { ok: true, removed: false }
    if (restoreVerbatim(ctx, o, raw)) return { ok: true, removed: true }
    const kind = o.pre ? o.pre.kind : 'content'
    const eol = raw.includes('\r\n') ? '\r\n' : '\n'
    let head = raw.slice(0, b.start)
    const tail = raw.slice(b.end)
    if (head !== '') {
      if (head.endsWith(eol)) head = head.slice(0, -eol.length)
      if (b.noeol && head.endsWith(eol)) head = head.slice(0, -eol.length)
    }
    const text = head + tail
    backupFile(ctx, o.file)
    if (text.trim() === '' && kind === 'absent') fs.rmSync(o.file, { force: true })
    else writeAtomic(ctx, o.file, kind === 'empty' && text.trim() === '' ? '' : text, restoreMode(ctx, o.file, o.pre))
    return { ok: true, removed: true }
  },
}

// ---------------------------------------------------------------- Cursor、Claude 桌面版（JSON）
function readJsonCfg(file) {
  const raw = readText(file)
  if (raw === null) return { kind: 'absent', data: {}, raw }
  if (raw.trim() === '') return { kind: 'empty', data: {}, raw }
  let data
  try { data = JSON.parse(raw.replace(/^﻿/, '')) } catch { return { kind: 'invalid', raw } }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { kind: 'invalid', raw }
  if (data.mcpServers !== undefined && (data.mcpServers === null || typeof data.mcpServers !== 'object' || Array.isArray(data.mcpServers))) return { kind: 'invalid', raw }
  return { kind: 'ok', data, raw }
}

const entryUrl = (e, prof = NEW) => (e && typeof e === 'object' ? e.url || (e.env && typeof e.env === 'object' ? e.env[prof.envUrl] : '') || '' : '')
const indentOf = (raw) => { const m = raw && /^([ \t]+)"/m.exec(raw); return m ? m[1] : 2 }
const BOM = '﻿'

function jsonWriter(label, entryFor, holdsToken, ownedByScript) {
  const ownerOf = (cfg, o, prof) => {
    const e = cfg.data.mcpServers && cfg.data.mcpServers[prof.server]
    if (e === undefined) return 'absent'
    if (entryUrl(e, prof) === o.mcpUrl) return 'ours'
    if (ownedByScript && e && Array.isArray(e.args) && o.connectScript && e.args.includes(o.connectScript)) return 'ours'
    return 'foreign'
  }
  const serialize = (cfg) => (cfg.raw && cfg.raw.startsWith(BOM) ? BOM : '') + JSON.stringify(cfg.data, null, indentOf(cfg.raw)) + (cfg.raw && !cfg.raw.endsWith('\n') ? '' : '\n')
  return {
    probe(ctx, o) {
      let cfg
      try { cfg = readJsonCfg(o.file) } catch (e) { return { action: 'skip', reason: `读不了${label}配置：${e.message}` } }
      if (cfg.kind === 'invalid') return { action: 'skip', reason: `${label}的配置文件不是合法 JSON（或 mcpServers 不是对象），不改。` }
      const w = ownerOf(cfg, o, ctx.prof)
      if (w === 'foreign') return { action: 'skip', reason: `${label}里已有一项同名的 ${ctx.prof.server} 配置，指向 ${entryUrl(cfg.data.mcpServers[ctx.prof.server], ctx.prof) || '地址未知'}，不是本智能体的，不覆盖。` }
      return { action: w === 'ours' ? 'replace' : 'add' }
    },
    present(ctx, o) {
      try { return ownerOf(readJsonCfg(o.file), o, ctx.prof) } catch { return 'unknown' }
    },
    write(ctx, o) {
      const cfg = readJsonCfg(o.file)
      if (cfg.kind === 'invalid') return { ok: false, message: `${label}的配置文件不是合法 JSON，不改。` }
      if (ownerOf(cfg, o, ctx.prof) === 'foreign') return { ok: false, message: '同名配置不是本智能体的，未改动。' }
      cfg.data.mcpServers = cfg.data.mcpServers || {}
      cfg.data.mcpServers[ctx.prof.server] = entryFor(ctx, o)
      const text = serialize(cfg)
      const c = commit(ctx, o.file, text, holdsToken)
      return { ok: true, text, tightened: c.tightened }
    },
    /** 迁移：一次原子写入里把 from 名下本工具的项换成 to 名下的项（保持在 mcpServers 里的原位置）。 */
    swap(from, to, o, hooks = {}) {
      const cfg = readJsonCfg(o.file)
      if (cfg.kind !== 'ok') return { ok: false, message: `${label}的配置文件读不了或不是合法 JSON，不改。` }
      if (ownerOf(cfg, o.fromOpts, from.prof) !== 'ours') return { ok: false, message: `${label}里没有 ${from.prof.server} 项，或不是本工具写的。` }
      if (ownerOf(cfg, o, to.prof) === 'foreign') return { ok: false, message: `${label}里已有别人的 ${to.prof.server} 项，不覆盖。` }
      const next = {}
      for (const [k, v] of Object.entries(cfg.data.mcpServers)) {
        if (k === from.prof.server) next[to.prof.server] = entryFor(to, o)
        else if (k !== to.prof.server) next[k] = v
      }
      cfg.data.mcpServers = next
      const text = serialize(cfg)
      if (hooks.before) hooks.before(text)
      const n = to.backups.length
      const c = commit(to, o.file, text, holdsToken)
      return { ok: true, text, bak: to.backups.length > n ? to.backups[n] : null, tightened: c.tightened }
    },
    tokenOf(ctx, o) {
      try {
        const e = readJsonCfg(o.file).data.mcpServers[ctx.prof.server]
        const m = e && e.headers && typeof e.headers.Authorization === 'string' ? /^Bearer (\S+)$/.exec(e.headers.Authorization) : null
        return m ? m[1] : null
      } catch { return null }
    },
    remove(ctx, o) {
      const cfg = readJsonCfg(o.file)
      if (cfg.kind === 'absent' || cfg.kind === 'empty' || cfg.kind === 'invalid') return { ok: true, removed: false }
      const w = ownerOf(cfg, o, ctx.prof)
      if (w !== 'ours') return { ok: true, removed: false, message: w === 'foreign' ? '同名配置不是本工具写的，没动。' : undefined }
      if (restoreVerbatim(ctx, o, cfg.raw)) return { ok: true, removed: true }
      const kind = o.pre ? o.pre.kind : 'content'
      delete cfg.data.mcpServers[ctx.prof.server]
      if (Object.keys(cfg.data.mcpServers).length === 0) delete cfg.data.mcpServers
      backupFile(ctx, o.file)
      if (Object.keys(cfg.data).length === 0 && kind === 'absent') fs.rmSync(o.file, { force: true })
      else if (Object.keys(cfg.data).length === 0 && kind === 'empty') writeAtomic(ctx, o.file, '', restoreMode(ctx, o.file, o.pre))
      else writeAtomic(ctx, o.file, serialize(cfg), restoreMode(ctx, o.file, o.pre))
      return { ok: true, removed: true }
    },
  }
}

const cursor = jsonWriter('Cursor', (ctx, o) => ({ url: o.mcpUrl, headers: { Authorization: `Bearer ${o.token}` } }), true, false)

/** 桌面版配置里 command 的值：优先 PATH 里的 node（不解析软链，升级后路径不变），没有再用当前进程的 node。 */
export const desktopCommand = (ctx) => findNode(ctx) || ctx.nodePath
const desktop = jsonWriter('Claude 桌面版', (ctx, o) => ({
  command: desktopCommand(ctx),
  args: [o.connectScript],
  env: { [ctx.prof.envUrl]: o.mcpUrl, [ctx.prof.envTokenFile]: o.tokenFile }, // 令牌不写进配置，转发脚本从令牌文件读
}), false, true)

/** 读桌面版配置里本工具那一项的 command（读不到返回 null）。 */
export function desktopEntryCommand(file, prof = NEW) {
  try { const e = readJsonCfg(file).data.mcpServers[prof.server]; return e && typeof e.command === 'string' ? e.command : null } catch { return null }
}

export const WRITERS = { 'claude-code': claudeCode, codex, cursor, 'claude-desktop': desktop }
