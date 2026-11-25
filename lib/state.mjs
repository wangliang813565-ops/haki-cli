// ~/.litcell/state.json（不存令牌）和进程锁。
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import { paths, TOOLS } from './env.mjs'
import { mkdirPrivate, writePrivate } from './proc.mjs'
import { ID_RE, NONCE_RE, CODE_RE } from './text.mjs'

/** 令牌文件路径一律按工具名在 tokens 目录里重新算，不信记录里写的路径。 */
function normalizeTools(ctx, tools) {
  const p = paths(ctx)
  return (Array.isArray(tools) ? tools : []).filter((t) => t && TOOLS.includes(t.tool)).map((t) => ({
    ...t, tokenFile: ctx.P.join(p.tokensDir, t.tool + '.token'), pendingFile: ctx.P.join(p.tokensDir, t.tool + '.pending'), oldFile: ctx.P.join(p.tokensDir, t.tool + '.old'),
  }))
}

function normalize(ctx, s) {
  if (typeof s.url !== 'string') return null
  if (s.id !== undefined && !ID_RE.test(String(s.id))) return null
  if (s.nonce !== undefined && !NONCE_RE.test(String(s.nonce))) return null
  if (s.code !== undefined && !CODE_RE.test(String(s.code))) return null
  s.tools = normalizeTools(ctx, s.tools)
  if (s.prev && typeof s.prev === 'object') { s.prev.tools = normalizeTools(ctx, s.prev.tools); if (typeof s.prev.url !== 'string') delete s.prev }
  return s
}

export function readState(ctx) {
  const p = paths(ctx)
  let raw
  try { raw = fs.readFileSync(p.stateFile, 'utf8') } catch { return null }
  try {
    const s = JSON.parse(raw)
    if (!s || typeof s !== 'object') return null
    return normalize(ctx, s) || { corrupt: true }
  } catch { return { corrupt: true } }
}

export function writeState(ctx, state) {
  const p = paths(ctx)
  mkdirPrivate(ctx, p.litcellDir)
  const tmp = p.stateFile + '.tmp'
  writePrivate(ctx, tmp, JSON.stringify(state, null, 2) + '\n')
  fs.renameSync(tmp, p.stateFile)
}

export function deleteState(ctx) { fs.rmSync(paths(ctx).stateFile, { force: true }) }

const alive = (pid) => { try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' } }

/** 进程启动时间（毫秒）。取不到返回 null（Windows 或没有 ps）。 */
function startOf(pid, platform = process.platform) {
  if (platform === 'win32') return null
  try {
    const r = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 3000, env: { ...process.env, LC_ALL: 'C' } })
    const t = Date.parse((r.stdout || '').trim())
    return Number.isFinite(t) ? t : null
  } catch { return null }
}

/** 锁里记 {pid, start}：pid 还在、启动时间也对得上才算持有者活着（pid 被复用的不算）。 */
function holderAlive(raw) {
  let info = null
  try { info = JSON.parse(raw) } catch { /* 旧格式：只有 pid */ }
  const pid = Number(info && typeof info === 'object' ? info.pid : raw)
  if (!pid || !alive(pid)) return false
  if (info && typeof info === 'object' && info.start) {
    const now = startOf(pid)
    if (now !== null && Math.abs(now - info.start) > 5000) return false
  }
  return true
}

/**
 * 目录锁：mkdir 原子；锁里记 pid 和启动时间。持有者不在了就接管：接管用 rename 把旧锁挪走（只有一个进程挪得成），再重新 mkdir。
 * 返回释放函数，拿不到返回 null。
 */
export function acquireLock(ctx) {
  const p = paths(ctx)
  mkdirPrivate(ctx, p.litcellDir)
  for (let i = 0; i < 3; i++) {
    try {
      fs.mkdirSync(p.lockDir, { mode: 0o700 })
      const start = startOf(process.pid) ?? Date.now() - Math.round(process.uptime() * 1000)
      fs.writeFileSync(p.lockDir + '/pid', JSON.stringify({ pid: process.pid, start }))
      let released = false
      const release = () => { if (released) return; released = true; fs.rmSync(p.lockDir, { recursive: true, force: true }); try { fs.rmdirSync(p.litcellDir) } catch { /* 还有别的文件 */ } }
      process.on('exit', release)
      return release
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
      let raw = null
      try { raw = fs.readFileSync(p.lockDir + '/pid', 'utf8') } catch { /* 读不到 */ }
      if (raw === null) {
        // 刚建好还没来得及写 pid：年轻的锁当作有人持有
        let age = Infinity
        try { age = Date.now() - fs.statSync(p.lockDir).mtimeMs } catch { /* 刚被释放 */ }
        if (age < 5000) return null
      } else if (holderAlive(raw)) return null
      const stale = `${p.lockDir}.stale-${process.pid}-${Date.now()}`
      try {
        fs.renameSync(p.lockDir, stale)
        let moved = null
        try { moved = fs.readFileSync(stale + '/pid', 'utf8') } catch { /* 没有 pid 文件 */ }
        if (moved !== raw) { try { fs.renameSync(stale, p.lockDir); return null } catch { /* 放不回去就算了 */ } } // 挪走的是别人刚拿到的新锁，放回去
        fs.rmSync(stale, { recursive: true, force: true })
      } catch { /* 别的进程已经接管 */ }
    }
  }
  return null
}

/** 目录里什么都没剩就删掉，不留空壳。 */
export function pruneDir(ctx) {
  const p = paths(ctx)
  for (const sub of ['orig']) { try { fs.rmdirSync(ctx.P.join(p.litcellDir, sub)) } catch { /* 没有或不空 */ } }
  try { if (fs.readdirSync(p.litcellDir).length === 0) fs.rmdirSync(p.litcellDir) } catch { /* 没有或不空 */ }
}
