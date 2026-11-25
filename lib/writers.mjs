// 四家工具的配置读写。服务名统一叫 litcell。每个 writer 有 probe（预检）、write、remove、present。
// 写文件：先备份（600）、同目录写临时文件再改名；写令牌的文件先收紧到 600（原权限记在 origin 里，卸载时改回）。
import fs from 'node:fs'
import { SERVER_NAME } from './env.mjs'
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
function claudeGet(ctx, bin, mcpUrl) {
  const r = run(ctx, bin, ['mcp', 'get', SERVER_NAME])
  if (r.code !== 0) return { state: 'absent' }
  const urls = ((r.stdout + '\n' + r.stderr).match(/https?:\/\/[^\s"'<>]+/g) || []).map((u) => u.replace(/[.,;)\]]+$/, '').replace(/\/+$/, ''))
  if (urls.includes(mcpUrl)) return { state: 'ours' }
  return { state: 'foreign', where: urls[0] || '地址未知' }
}

const claudeCode = {
  probe(ctx, o) {
    const g = claudeGet(ctx, o.bin, o.mcpUrl)
    if (g.state === 'foreign') return { action: 'skip', reason: `Claude Code 里已有一项同名的 ${SERVER_NAME} 配置，指向 ${g.where}，不是本智能体的，不覆盖。要接入请先执行 claude mcp remove ${SERVER_NAME} --scope user。` }
    return { action: g.state === 'ours' ? 'replace' : 'add' }
  },
  present(ctx, o) { return claudeGet(ctx, o.bin, o.mcpUrl).state },
  write(ctx, o) {
    const g = claudeGet(ctx, o.bin, o.mcpUrl)
    if (g.state === 'foreign') return { ok: false, message: '同名配置不是本智能体的，未改动。' }
    if (g.state === 'ours') {
      const rm = run(ctx, o.bin, ['mcp', 'remove', SERVER_NAME, '--scope', 'user'])
      if (rm.code !== 0) return { ok: false, message: `claude mcp remove 失败（退出码 ${rm.code}），旧配置未换。` }
    }
    const r = run(ctx, o.bin, ['mcp', 'add', '--transport', 'http', '--scope', 'user', SERVER_NAME, o.mcpUrl, '--header', `Authorization: Bearer ${o.token}`])
    if (r.code !== 0) return { ok: false, message: `claude mcp add 失败（退出码 ${r.code}）：${redact((r.stderr || r.stdout).trim().split('\n')[0] || '无输出', o.token).slice(0, 200)}。这一项没有接上。` }
    return { ok: true }
  },
  remove(ctx, o) {
    const g = claudeGet(ctx, o.bin, o.mcpUrl)
    if (g.state === 'absent') return { ok: true, removed: false }
    if (g.state === 'foreign') return { ok: true, removed: false, message: '同名配置不是本工具写的，没动。' }
    const r = run(ctx, o.bin, ['mcp', 'remove', SERVER_NAME, '--scope', 'user'])
    return r.code === 0 ? { ok: true, removed: true } : { ok: false, message: `claude mcp remove 失败（退出码 ${r.code}）` }
  },
}

// ---------------------------------------------------------------- Codex（TOML）
export const CODEX_BEGIN = '# >>> litcell-cli begin'
export const CODEX_END = '# <<< litcell-cli end'

export function findCodexBlock(raw) {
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
export function scanCodex(raw) {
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
      if (table === 'mcp_servers.litcell' || table.startsWith('mcp_servers.litcell.')) return hit('已有 [mcp_servers.litcell] 表')
    } else {
      const k = /^\s*((?:[A-Za-z0-9_-]+|"[^"]*"|'[^']*')(?:\s*\.\s*(?:[A-Za-z0-9_-]+|"[^"]*"|'[^']*'))*)\s*=/.exec(text)
      if (k) {
        const key = unq(k[1])
        if (table === 'mcp_servers' && (key === 'litcell' || key.startsWith('litcell.'))) return hit('在 [mcp_servers] 下已有 litcell 项')
        if (table === '' && (key === 'mcp_servers.litcell' || key.startsWith('mcp_servers.litcell.'))) return hit('已有点号写法的 mcp_servers.litcell')
        if (table === '' && key === 'mcp_servers') return hit('文件里有内联写法的 mcp_servers，无法安全追加')
      }
    }
  }
  return multi ? { unclosed: true, why: '文件里有没闭合的多行字符串' } : { foreign: false }
}

function codexAnalyze(raw) {
  if (raw === null) return { ok: true, block: { state: 'none' }, rest: '' }
  const b = findCodexBlock(raw)
  if (b.state === 'broken') return { ok: false, why: '文件里有残缺的 litcell-cli 起止标记，不动。' }
  const rest = b.state === 'ok' ? raw.slice(0, b.start) + raw.slice(b.end) : raw
  const s = scanCodex(rest)
  if (s.foreign || s.unclosed) return { ok: false, why: s.why + '，不动。' }
  return { ok: true, block: b, rest }
}

const codex = {
  probe(ctx, o) {
    let raw
    try { raw = readText(o.file) } catch (e) { return { action: 'skip', reason: '读不了 Codex 配置：' + e.message } }
    const a = codexAnalyze(raw)
    if (!a.ok) return { action: 'skip', reason: 'Codex 配置 ' + a.why }
    return { action: a.block.state === 'ok' ? 'replace' : 'add' }
  },
  present(ctx, o) {
    const raw = readText(o.file)
    if (raw === null) return 'absent'
    const b = findCodexBlock(raw)
    if (b.state === 'ok') return 'ours'
    return scanCodex(raw).foreign ? 'foreign' : 'absent'
  },
  write(ctx, o) {
    const raw = readText(o.file)
    const a = codexAnalyze(raw)
    if (!a.ok) return { ok: false, message: 'Codex 配置 ' + a.why }
    const eol = raw && raw.includes('\r\n') ? '\r\n' : '\n'
    const q = (s) => JSON.stringify(s)
    const mk = (noeol) => [`${CODEX_BEGIN}${noeol ? ' noeol' : ''}`, `[mcp_servers.${SERVER_NAME}]`, `url = ${q(o.mcpUrl)}`, `http_headers = { Authorization = ${q('Bearer ' + o.token)} }`, CODEX_END].join(eol) + eol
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
    const b = findCodexBlock(raw)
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

const entryUrl = (e) => (e && typeof e === 'object' ? e.url || (e.env && typeof e.env === 'object' ? e.env.LITCELL_URL : '') || '' : '')
const indentOf = (raw) => { const m = raw && /^([ \t]+)"/m.exec(raw); return m ? m[1] : 2 }
const BOM = '﻿'

function jsonWriter(label, entryFor, holdsToken, ownedByScript) {
  const ownerOf = (cfg, o) => {
    const e = cfg.data.mcpServers && cfg.data.mcpServers[SERVER_NAME]
    if (e === undefined) return 'absent'
    if (entryUrl(e) === o.mcpUrl) return 'ours'
    if (ownedByScript && e && Array.isArray(e.args) && o.connectScript && e.args.includes(o.connectScript)) return 'ours'
    return 'foreign'
  }
  const serialize = (cfg) => (cfg.raw && cfg.raw.startsWith(BOM) ? BOM : '') + JSON.stringify(cfg.data, null, indentOf(cfg.raw)) + (cfg.raw && !cfg.raw.endsWith('\n') ? '' : '\n')
  return {
    probe(ctx, o) {
      let cfg
      try { cfg = readJsonCfg(o.file) } catch (e) { return { action: 'skip', reason: `读不了${label}配置：${e.message}` } }
      if (cfg.kind === 'invalid') return { action: 'skip', reason: `${label}的配置文件不是合法 JSON（或 mcpServers 不是对象），不改。` }
      const w = ownerOf(cfg, o)
      if (w === 'foreign') return { action: 'skip', reason: `${label}里已有一项同名的 ${SERVER_NAME} 配置，指向 ${entryUrl(cfg.data.mcpServers[SERVER_NAME]) || '地址未知'}，不是本智能体的，不覆盖。` }
      return { action: w === 'ours' ? 'replace' : 'add' }
    },
    present(ctx, o) {
      try { return ownerOf(readJsonCfg(o.file), o) } catch { return 'unknown' }
    },
    write(ctx, o) {
      const cfg = readJsonCfg(o.file)
      if (cfg.kind === 'invalid') return { ok: false, message: `${label}的配置文件不是合法 JSON，不改。` }
      if (ownerOf(cfg, o) === 'foreign') return { ok: false, message: '同名配置不是本智能体的，未改动。' }
      cfg.data.mcpServers = cfg.data.mcpServers || {}
      cfg.data.mcpServers[SERVER_NAME] = entryFor(ctx, o)
      const text = serialize(cfg)
      const c = commit(ctx, o.file, text, holdsToken)
      return { ok: true, text, tightened: c.tightened }
    },
    remove(ctx, o) {
      const cfg = readJsonCfg(o.file)
      if (cfg.kind === 'absent' || cfg.kind === 'empty' || cfg.kind === 'invalid') return { ok: true, removed: false }
      const w = ownerOf(cfg, o)
      if (w !== 'ours') return { ok: true, removed: false, message: w === 'foreign' ? '同名配置不是本工具写的，没动。' : undefined }
      if (restoreVerbatim(ctx, o, cfg.raw)) return { ok: true, removed: true }
      const kind = o.pre ? o.pre.kind : 'content'
      delete cfg.data.mcpServers[SERVER_NAME]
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
  env: { LITCELL_URL: o.mcpUrl, LITCELL_TOKEN_FILE: o.tokenFile }, // 令牌不写进配置，转发脚本从令牌文件读
}), false, true)

/** 读桌面版配置里 litcell 项的 command（读不到返回 null）。 */
export function desktopEntryCommand(file) {
  try { const e = readJsonCfg(file).data.mcpServers[SERVER_NAME]; return e && typeof e.command === 'string' ? e.command : null } catch { return null }
}

export const WRITERS = { 'claude-code': claudeCode, codex, cursor, 'claude-desktop': desktop }
