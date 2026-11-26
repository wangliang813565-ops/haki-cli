// 运行环境与路径：所有路径都由 ctx 算出，测试可以传入假的 platform、home、env 来覆盖 Windows 分支。
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { NEW } from './names.mjs'

export const TOOLS = ['claude-code', 'codex', 'cursor', 'claude-desktop']
export const TOOL_LABEL = { 'claude-code': 'Claude Code', codex: 'Codex', cursor: 'Cursor', 'claude-desktop': 'Claude 桌面版' }
export const DEFAULT_URL = 'http://127.0.0.1:3000'

export function makeCtx(over = {}) {
  const platform = over.platform || process.platform
  const env = over.env || process.env
  const P = platform === 'win32' ? path.win32 : path.posix
  const home = over.home || (platform === 'win32' ? env.USERPROFILE || os.homedir() : env.HOME || os.homedir())
  return {
    platform, env, P, home,
    nodePath: over.nodePath || process.execPath,
    nodeMajor: over.nodeMajor ?? Number(process.versions.node.split('.')[0]),
    out: over.out || ((s) => process.stdout.write(s + '\n')),
    err: over.err || ((s) => process.stderr.write(s + '\n')),
    prof: NEW, // 名字档案：NEW 或 LEGACY（迁移、卸载旧名时换成 LEGACY）
    backups: [], // 本次运行新做的备份（卸载吊销失败时要删）
  }
}

export function paths(ctx) {
  const { P, home, env, platform } = ctx
  const prof = ctx.prof || NEW
  const dataDir = P.join(home, prof.dirName)
  const localApp = env.LOCALAPPDATA || P.join(home, 'AppData', 'Local')
  const tokensDir = platform === 'win32' ? P.join(localApp, prof.winDir, 'tokens') : P.join(dataDir, 'tokens')
  return {
    dataDir,
    stateFile: P.join(dataDir, 'state.json'),
    lockDir: P.join(dataDir, 'lock'),
    connectScript: P.join(dataDir, 'connect.mjs'),
    logFile: P.join(dataDir, 'migrate.json'),
    tokensDir,
    winLocal: platform === 'win32' ? P.join(localApp, prof.winDir) : null,
    codexDir: P.join(home, '.codex'),
    codexConfig: P.join(home, '.codex', 'config.toml'),
    cursorDir: P.join(home, '.cursor'),
    cursorConfig: P.join(home, '.cursor', 'mcp.json'),
    claudeSkills: P.join(home, '.claude', 'skills', prof.skillDir),
    codexSkills: P.join(home, '.codex', 'skills', prof.skillDir),
    desktopDir: desktopDir(ctx),
    desktopConfig: desktopDir(ctx) ? P.join(desktopDir(ctx), 'claude_desktop_config.json') : null,
  }
}

function desktopDir(ctx) {
  const { P, home, env, platform } = ctx
  if (platform === 'darwin') return P.join(home, 'Library', 'Application Support', 'Claude')
  if (platform === 'win32') {
    const localApp = env.LOCALAPPDATA || P.join(home, 'AppData', 'Local')
    // MSIX 版的配置在 Packages\Claude_*\LocalCache\Roaming\Claude；这个位置官方没有写明，未核实，存在才用
    try {
      const pk = P.join(localApp, 'Packages')
      for (const d of fs.readdirSync(pk)) {
        if (/^Claude_/.test(d)) {
          const c = P.join(pk, d, 'LocalCache', 'Roaming', 'Claude')
          if (fs.existsSync(c)) return c
        }
      }
    } catch { /* 没有 Packages 目录 */ }
    return P.join(env.APPDATA || P.join(home, 'AppData', 'Roaming'), 'Claude')
  }
  return null
}

export function tildify(ctx, p) {
  if (typeof p === 'string' && p.startsWith(ctx.home)) return '~' + p.slice(ctx.home.length)
  return p
}
