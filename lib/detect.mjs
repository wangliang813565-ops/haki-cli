// 探测本机装了哪些 AI 工具。
import fs from 'node:fs'
import { paths } from './env.mjs'

const isFile = (f) => { try { return fs.statSync(f).isFile() } catch { return false } }
const isDir = (d) => { try { return fs.statSync(d).isDirectory() } catch { return false } }
const isExec = (f) => { if (!isFile(f)) return false; try { fs.accessSync(f, fs.constants.X_OK); return true } catch { return false } }

const verCmp = (a, b) => {
  const x = a.split(/[.-]/).map((n) => parseInt(n, 10) || 0), y = b.split(/[.-]/).map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (y[i] || 0) - (x[i] || 0); if (d) return d }
  return 0
}

/** PATH 里第一个 node 的路径（不解析软链，比如 /opt/homebrew/bin/node）；没有返回 null。 */
export function findNode(ctx) {
  const { P, platform, env } = ctx
  const win = platform === 'win32'
  const names = win ? ['node.exe'] : ['node']
  const ok = win ? isFile : isExec
  for (const dir of String(env.PATH || env.Path || '').split(P.delimiter).filter(Boolean)) {
    for (const n of names) { const f = P.join(dir, n); if (ok(f)) return f }
  }
  return null
}

export const isExecutable = (ctx, f) => (ctx.platform === 'win32' ? isFile(f) : isExec(f))

/** 找 Claude Code 的可执行文件；不会把 Claude 桌面版的主程序当成它。 */
export function findClaude(ctx) {
  const { P, platform, env, home } = ctx
  const win = platform === 'win32'
  const names = win ? ['claude.exe', 'claude.cmd'] : ['claude']
  const ok = win ? isFile : isExec
  for (const dir of String(env.PATH || env.Path || '').split(P.delimiter).filter(Boolean)) {
    for (const n of names) { const f = P.join(dir, n); if (ok(f)) return f }
  }
  const cands = []
  if (win) {
    cands.push(P.join(home, '.local', 'bin', 'claude.exe'), P.join(home, '.claude', 'local', 'claude.exe'))
    if (env.APPDATA) cands.push(P.join(env.APPDATA, 'npm', 'claude.cmd'))
  } else cands.push(P.join(home, '.local', 'bin', 'claude'), P.join(home, '.claude', 'local', 'claude'))
  for (const f of cands) if (ok(f)) return f
  if (platform === 'darwin') {
    const base = P.join(home, 'Library', 'Application Support', 'Claude', 'claude-code')
    try {
      for (const v of fs.readdirSync(base).sort(verCmp)) {
        const vd = P.join(base, v)
        if (!isDir(vd)) continue
        const f0 = P.join(vd, 'claude')
        if (isExec(f0)) return f0
        for (const h of fs.readdirSync(vd)) {
          const f = P.join(vd, h, 'claude.app', 'Contents', 'MacOS', 'claude')
          if (isExec(f)) return f
        }
      }
    } catch { /* 没有桌面版内置的 Claude Code */ }
  }
  return null
}

export function detectTools(ctx) {
  const p = paths(ctx)
  const claude = findClaude(ctx)
  return {
    'claude-code': { found: !!claude, bin: claude },
    codex: { found: isDir(p.codexDir), file: p.codexConfig },
    cursor: { found: isDir(p.cursorDir), file: p.cursorConfig },
    'claude-desktop': { found: !!p.desktopDir && isDir(p.desktopDir) && ctx.nodeMajor >= 18, file: p.desktopConfig },
  }
}
