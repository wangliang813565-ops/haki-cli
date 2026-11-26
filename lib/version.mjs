import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
export const VERSION = pkg.version
export const REPO = 'wangliang813565-ops/haki-cli'
/** 用 npx 运行时的完整命令前缀（钉在版本号上，版本从 package.json 读）。npx 不会把 haki-cli 放进 PATH，所有提示都写这一串。 */
export const NPX = `npx haki-cli@${VERSION}`
/** 备用：从 GitHub 取同一版本。npm 12 默认禁止 git 来源，所以带 --allow-git=root。 */
export const NPX_GIT = `npx --allow-git=root github:${REPO}#v${VERSION}`

/**
 * 这份代码是怎么装来的：看 npm 在 node_modules/.package-lock.json 里记的来源。返回 'git'（GitHub 备用方式）、'npm'（注册表）、'unknown'。
 * 判断不了就当 npm 写法（见 skill.mjs），SKILL 里两种写法都有。
 */
export function installSource(startDir = path.dirname(fileURLToPath(import.meta.url))) {
  let d = startDir
  for (let i = 0; i < 6; i++) {
    const parent = path.dirname(d)
    if (path.basename(parent) === 'node_modules') {
      try {
        const lock = JSON.parse(fs.readFileSync(path.join(parent, '.package-lock.json'), 'utf8'))
        const r = lock.packages && lock.packages['node_modules/' + path.basename(d)] && lock.packages['node_modules/' + path.basename(d)].resolved
        if (typeof r !== 'string') return 'unknown'
        if (/^git\+|github\.com/.test(r) && !/registry\./.test(r)) return 'git'
        return /^https?:\/\//.test(r) ? 'npm' : 'unknown'
      } catch { return 'unknown' }
    }
    if (parent === d) break
    d = parent
  }
  return 'unknown'
}
