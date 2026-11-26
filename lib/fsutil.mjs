// 改用户配置文件的通用做法：先备份（权限一律 600，留最近 3 份）、同目录写临时文件再改名（软链指向的真实文件被替换，软链本身保留）。
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { NEW } from './names.mjs'

const pad = (n, w = 2) => String(n).padStart(w, '0')
function stamp(d = new Date()) {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}${pad(d.getMilliseconds(), 3)}`
}

export const sha256 = (s) => createHash('sha256').update(String(s), 'utf8').digest('hex')

/** 软链指向的真实路径；文件不存在就返回原路径。 */
export function realPath(file) { try { return fs.realpathSync(file) } catch { return file } }

/** 备份 file 到 <file>.bak-haki-<时间>，权限一律 600（备份里可能有令牌），只留最近 3 份（只数新后缀，旧后缀的历史备份不动）。文件不存在就不备份，返回 null。 */
export function backupFile(ctx, file) {
  if (!fs.existsSync(file)) return null
  let bak = `${file}${NEW.bak}${stamp()}`
  for (let i = 1; fs.existsSync(bak); i++) bak = `${file}${NEW.bak}${stamp()}-${i}`
  fs.writeFileSync(bak, fs.readFileSync(file), { mode: 0o600, flag: 'wx' }) // 一开始就是 600，不先沿用原权限
  if (ctx.platform !== 'win32') { try { fs.chmodSync(bak, 0o600) } catch { /* 忽略 */ } }
  ctx.backups.push(bak)
  const dir = path.dirname(file), prefix = path.basename(file) + NEW.bak
  const all = fs.readdirSync(dir).filter((n) => n.startsWith(prefix)).sort()
  for (const old of all.slice(0, Math.max(0, all.length - 3))) fs.rmSync(path.join(dir, old), { force: true })
  return bak
}

export function readText(file) {
  try { return fs.readFileSync(file, 'utf8') } catch (e) { if (e.code === 'ENOENT') return null; throw e }
}

/** 真实文件当前的权限位（取不到返回 null）。 */
export function modeOf(file) { try { return fs.statSync(file).mode & 0o777 } catch { return null } }

/**
 * 原子写：在真实路径同目录写临时文件、设好权限、再改名。
 * mode 不给就沿用原文件权限，原文件不存在则 600。
 */
export function writeAtomic(ctx, file, text, mode) {
  const real = realPath(file)
  const m = mode ?? modeOf(real) ?? 0o600
  const tmp = path.join(path.dirname(real), `.${path.basename(real)}.${NEW.tmp}-${process.pid}`)
  try {
    fs.writeFileSync(tmp, text, { mode: m })
    if (ctx.platform !== 'win32') fs.chmodSync(tmp, m)
    fs.renameSync(tmp, real)
  } catch (e) { fs.rmSync(tmp, { force: true }); throw e }
}
