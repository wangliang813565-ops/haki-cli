// 写配置之前记下原文件的样子（原文、权限），卸载时能逐字还原。放在 ~/.litcell/orig/<工具>.json，权限 600（里面可能有别的服务的密钥）。
import fs from 'node:fs'
import { paths } from './env.mjs'
import { mkdirPrivate, writePrivate } from './proc.mjs'
import { readText, realPath, modeOf, sha256 } from './fsutil.mjs'

const origFile = (ctx, tool) => ctx.P.join(paths(ctx).litcellDir, 'orig', tool + '.json')

export function readPre(ctx, tool) {
  try { const j = JSON.parse(fs.readFileSync(origFile(ctx, tool), 'utf8')); return j && typeof j === 'object' ? j : null } catch { return null }
}

function savePre(ctx, tool, rec) {
  mkdirPrivate(ctx, ctx.P.join(paths(ctx).litcellDir, 'orig'))
  writePrivate(ctx, origFile(ctx, tool), JSON.stringify(rec))
}

export function dropPre(ctx, tool) { fs.rmSync(origFile(ctx, tool), { force: true }) }

/**
 * 写配置前调用。hasOurs：文件里已经有我们写的内容。
 * 文件自上次我们写完后没动过，就沿用旧记录；动过且里面已有我们的内容，原文就说不清了（text 置空，卸载时只删我们那一项）。
 */
export function takePre(ctx, tool, file, hasOurs) {
  const cur = readText(file)
  const curMode = modeOf(realPath(file))
  const prev = readPre(ctx, tool)
  if (prev && prev.afterHash && cur !== null && sha256(cur) === prev.afterHash) return prev
  const rec = { kind: cur === null ? 'absent' : cur.trim() === '' ? 'empty' : 'content', text: cur, mode: curMode, afterHash: null }
  if (prev && prev.mode && curMode === 0o600) rec.mode = prev.mode
  if (hasOurs) { rec.text = null; if (prev) { rec.kind = prev.kind; rec.mode = prev.mode ?? null } else { rec.kind = 'content'; rec.mode = curMode === 0o600 ? null : curMode } }
  savePre(ctx, tool, rec)
  return rec
}

/** 写完后记下文件内容的哈希；卸载时当前内容和它一致，才整份写回原文。 */
export function setAfter(ctx, tool, text) {
  const rec = readPre(ctx, tool)
  if (!rec) return
  rec.afterHash = text === null ? null : sha256(text)
  savePre(ctx, tool, rec)
}
