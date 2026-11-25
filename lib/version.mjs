import fs from 'node:fs'

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
export const VERSION = pkg.version
export const REPO = 'wangliang813565-ops/litcell-cli'
/** 用 npx 运行时的完整命令前缀（钉在版本 tag 上）。npx 不会把 litcell-cli 放进 PATH，所有提示都写这一串。 */
export const NPX = `npx github:${REPO}#v${VERSION}`
