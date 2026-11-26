// HAKI. Skill 的安装与卸载。目标目录里有标记文件才算自己装的；没有标记的不覆盖、不删除。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { paths } from './env.mjs'
import { NEW } from './names.mjs'
import { NPX, NPX_GIT, installSource } from './version.mjs'

export const SKILL_SRC = fileURLToPath(new URL('../skill/haki', import.meta.url))

/** 按接入的工具决定装到哪些目录。Cursor 读 ~/.claude/skills，所以和 Claude Code 共用一份。 */
export function skillTargets(ctx, connected) {
  const p = paths(ctx), t = []
  if (connected.has('claude-code') || connected.has('cursor')) t.push(p.claudeSkills)
  if (connected.has('codex')) t.push(p.codexSkills)
  return t
}

export function installSkill(dest, version, prof = NEW) {
  if (fs.existsSync(dest) && !fs.existsSync(path.join(dest, prof.marker))) return { ok: false, skipped: true, message: `${dest} 已存在且不是本工具装的，没有覆盖。` }
  fs.rmSync(dest, { recursive: true, force: true })
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.cpSync(SKILL_SRC, dest, { recursive: true })
  const md = path.join(dest, 'SKILL.md') // 命令前缀（含版本号）装的时候按 package.json 填，不在文件里写死
  const git = installSource() === 'git' // 用 GitHub 备用方式装的，主写法填备用命令；判断不了就填 npm 写法，另一种写在括号里
  fs.writeFileSync(md, fs.readFileSync(md, 'utf8').split('{{NPX}}').join(git ? NPX_GIT : NPX).split('{{NPX_ALT}}').join(git ? NPX : NPX_GIT))
  fs.writeFileSync(path.join(dest, prof.marker), `${prof.cli} ${version}\n`)
  return { ok: true }
}

export const skillInstalled = (dest, prof = NEW) => fs.existsSync(path.join(dest, prof.marker))

export function removeSkill(dest, prof = NEW) {
  if (!fs.existsSync(dest)) return false
  if (!skillInstalled(dest, prof)) return false
  fs.rmSync(dest, { recursive: true, force: true })
  return true
}
