// 子进程与文件权限。令牌只会出现在 claude mcp add 的参数里，其余子进程（icacls、whoami）不带令牌。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'

const winQuote = (s) => '"' + String(s).replace(/"/g, '\\"') + '"'

export function run(ctx, bin, args, opts = {}) {
  let cmd = bin, a = args, o = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: opts.timeout || 60000, windowsHide: true }
  if (ctx.platform === 'win32' && /\.(cmd|bat)$/i.test(bin)) {
    cmd = ctx.env.ComSpec || 'cmd.exe'
    a = ['/d', '/s', '/c', '"' + [bin, ...args].map(winQuote).join(' ') + '"']
    o.windowsVerbatimArguments = true
  }
  const r = spawnSync(cmd, a, o)
  return { code: r.status ?? (r.error ? -1 : 1), stdout: r.stdout || '', stderr: r.stderr || '', error: r.error }
}

let sidCache = null
export function winSid(ctx, runFn = run) {
  if (sidCache) return sidCache
  const r = runFn(ctx, 'whoami', ['/user', '/fo', 'csv', '/nh'])
  const m = /"(S-1-[0-9-]+)"/.exec(r.stdout || '')
  if (!m) throw new Error('取不到当前用户的 SID')
  return (sidCache = m[1])
}

/** Windows：用 icacls 按当前用户 SID 只给本人（目录带 (OI)(CI)，文件不带）。返回要执行的命令，便于测试。 */
export function winAclCommands(sid, target, isDir) {
  return [['icacls', [target, '/inheritance:r', '/grant:r', `*${sid}:${isDir ? '(OI)(CI)F' : 'F'}`]]]
}

export function protect(ctx, target, isDir, runFn = run) {
  if (ctx.platform === 'win32') {
    for (const [c, a] of winAclCommands(winSid(ctx, runFn), target, isDir)) {
      const r = runFn(ctx, c, a)
      if (r.code !== 0) throw new Error('设置文件权限失败（icacls）：' + target)
    }
  } else fs.chmodSync(target, isDir ? 0o700 : 0o600)
}

export function mkdirPrivate(ctx, dir, runFn = run) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  protect(ctx, dir, true, runFn)
}

export function writePrivate(ctx, file, data, runFn = run) {
  fs.writeFileSync(file, data, { mode: 0o600 })
  protect(ctx, file, false, runFn)
}
