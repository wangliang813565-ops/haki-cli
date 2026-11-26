import fs from 'node:fs'

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
export const VERSION = pkg.version
export const REPO = 'wangliang813565-ops/haki-cli'
/** 用 npx 运行时的完整命令前缀（钉在版本号上，版本从 package.json 读）。npx 不会把 haki-cli 放进 PATH，所有提示都写这一串。 */
export const NPX = `npx haki-cli@${VERSION}`
/** 备用：从 GitHub 取同一版本。npm 12 默认禁止 git 来源，所以带 --allow-git=root。 */
export const NPX_GIT = `npx --allow-git=root github:${REPO}#v${VERSION}`
