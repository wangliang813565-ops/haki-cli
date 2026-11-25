// 亮格 Skill 的安装与卸载。目标目录里有标记文件才算自己装的；没有标记的不覆盖、不删除。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { paths } from './env.mjs'

export const MARKER = '.installed-by-litcell-cli'
export const SKILL_SRC = fileURLToPath(new URL('../skill/litcell', import.meta.url))

/** 按接入的工具决定装到哪些目录。Cursor 读 ~/.claude/skills，所以和 Claude Code 共用一份。 */
export function skillTargets(ctx, connected) {
  const p = paths(ctx), t = []
  if (connected.has('claude-code') || connected.has('cursor')) t.push(p.claudeSkills)
  if (connected.has('codex')) t.push(p.codexSkills)
  return t
}

export function installSkill(dest, version) {
  if (fs.existsSync(dest) && !fs.existsSync(path.join(dest, MARKER))) return { ok: false, skipped: true, message: `${dest} 已存在且不是本工具装的，没有覆盖。` }
  fs.rmSync(dest, { recursive: true, force: true })
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.cpSync(SKILL_SRC, dest, { recursive: true })
  fs.writeFileSync(path.join(dest, MARKER), `litcell-cli ${version}\n`)
  return { ok: true }
}

export const skillInstalled = (dest) => fs.existsSync(path.join(dest, MARKER))

export function removeSkill(dest) {
  if (!fs.existsSync(dest)) return false
  if (!skillInstalled(dest)) return false
  fs.rmSync(dest, { recursive: true, force: true })
  return true
}
