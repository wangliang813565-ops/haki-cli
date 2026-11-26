#!/usr/bin/env node
import readline from 'node:readline'
import { makeCtx } from '../lib/env.mjs'
import { VERSION, NPX, NPX_GIT } from '../lib/version.mjs'
import { LEGACY } from '../lib/names.mjs'

const HELP = `HAKI. 接入工具 haki-cli ${VERSION}
把 Claude Code、Codex、Cursor、Claude 桌面版接到 HAKI. 自媒体智能体，并安装 HAKI. Skill。

用法（用 npx 运行，命令前缀是 ${NPX}）：
  ${NPX} install [选项]   接入：装接入配置、装 Skill、发接入申请（主人批准后生效）
  ${NPX} status           查看接入状态
  ${NPX} migrate          只做迁移：把旧名（${LEGACY.cli}，v0.1.x）的接入改成新名，沿用令牌，不发新申请
  ${NPX} uninstall        吊销令牌、删除配置和 Skill（新旧两种名字下本工具写的都清）
  ${NPX} help             显示本说明

备用（从 GitHub 取同一版本）：${NPX_GIT} <命令>

install 选项：
  --url <地址>       智能体地址。http:// 只接受本机回环地址；https:// 只接受 *.ts.net 主机
                     （未指定：终端里会询问，默认 http://127.0.0.1:3000；非终端直接用默认值）
  --allow-host <主机>  确需使用别的 https 主机时，显式放行这一个主机名（会有提醒）
  --only <工具,…>    只接这几个：claude-code,codex,cursor,claude-desktop
  --dry-run          只探测并显示将做什么，不发申请、不写文件、不联网
  --force            重新接入（等批的申请先撤回；旧接入等新的批准、写好后才清理）
  --wait <秒>        等主人批准的时间，默认 90 秒

uninstall 选项：
  --legacy-only      只清旧名（${LEGACY.key}）留下的内容，新名的接入不动
`

function parse(argv) {
  const o = { cmd: argv[0], url: null, only: null, allowHost: null, dryRun: false, force: false, legacyOnly: false, wait: 90, bad: null }
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i]
    const val = () => (i + 1 < argv.length ? argv[++i] : (o.bad = `${a} 需要一个值`, ''))
    if (a === '--dry-run') o.dryRun = true
    else if (a === '--force') o.force = true
    else if (a === '--legacy-only') o.legacyOnly = true
    else if (a === '--url') o.url = val()
    else if (a.startsWith('--url=')) o.url = a.slice(6)
    else if (a === '--allow-host') o.allowHost = val()
    else if (a.startsWith('--allow-host=')) o.allowHost = a.slice(13)
    else if (a === '--only') o.only = val()
    else if (a.startsWith('--only=')) o.only = a.slice(7)
    else if (a === '--wait' || a.startsWith('--wait=')) {
      const v = a === '--wait' ? val() : a.slice(7)
      const n = Number(v)
      if (!Number.isFinite(n) || n < 0) o.bad = `--wait 要给非负数字（秒）：${v}`; else o.wait = n
    } else o.bad = `不认识的参数：${a}`
  }
  return o
}

async function main() {
  const argv = process.argv.slice(2)
  const ctx = makeCtx()
  if (ctx.nodeMajor < 18) { ctx.out('需要 Node 18 以上，当前是 ' + process.versions.node); return 1 }
  if (!argv.length || ['help', '-h', '--help'].includes(argv[0])) { ctx.out(HELP); return 0 }
  const o = parse(argv)
  if (o.bad) { ctx.out(o.bad + '\n'); ctx.out(HELP); return 1 }
  const isTTY = !!process.stdin.isTTY
  const ask = (q) => new Promise((res) => { const rl = readline.createInterface({ input: process.stdin, output: process.stdout }); rl.question(q, (a) => { rl.close(); res(a) }) })
  const opts = { ...o, isTTY, ask }
  if (o.cmd === 'install') return (await import('../lib/install.mjs')).install(ctx, opts)
  if (o.cmd === 'migrate') { const m = await (await import('../lib/migrate.mjs')).maybeMigrate(ctx, opts, 'migrate'); return m.stop ? m.code : 0 }
  if (o.cmd === 'status') return (await import('../lib/status.mjs')).status(ctx, opts)
  if (o.cmd === 'uninstall') return (await import('../lib/uninstall.mjs')).uninstall(ctx, opts)
  ctx.out(`不认识的命令：${o.cmd}\n`); ctx.out(HELP); return 1
}

main().then((c) => { process.exitCode = c }, (e) => { console.error('出错：' + (e && e.message ? e.message : e)); process.exitCode = 1 })
