#!/usr/bin/env node
// 亮格接入：Claude 桌面版用的转发脚本（单文件、零依赖、没有任何工具定义）。
// 桌面版只认本地命令（stdio），这里把标准输入里每行一条的 JSON-RPC 原样 POST 到智能体的 /mcp，回包写到标准输出。
// 环境变量：LITCELL_URL（/mcp 的完整地址）、LITCELL_TOKEN_FILE（放令牌的文件，令牌不写在配置里）。
import { createInterface } from 'node:readline'
import { readFileSync } from 'node:fs'

const URL_ = process.env.LITCELL_URL || ''
const TOKEN_FILE = process.env.LITCELL_TOKEN_FILE || ''
const TIMEOUT_MS = Number(process.env.LITCELL_TIMEOUT_MS) > 0 ? Number(process.env.LITCELL_TIMEOUT_MS) : 60000
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n')
const fail = (id, message) => { if (id !== undefined && id !== null) out({ jsonrpc: '2.0', id, error: { code: -32000, message } }) }
let pending = 0, closed = false
const done = () => { if (closed && pending === 0) process.exit(0) }

async function forward(line) {
  let msg
  try { msg = JSON.parse(line) } catch { return out({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) }
  const id = msg && msg.id
  let token = ''
  try { token = readFileSync(TOKEN_FILE, 'utf8').trim() } catch { return fail(id, '读不到令牌文件：' + TOKEN_FILE) }
  try {
    const r = await fetch(URL_, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer ' + token },
      body: line,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: 'error',
    })
    if (r.status === 202 || r.status === 204) return
    if (r.status === 401 || r.status === 403) return fail(id, '智能体拒绝了这个令牌（HTTP ' + r.status + '）：令牌还没批准、已被吊销或已过期。请重新运行接入命令。')
    if (!r.ok) return fail(id, '智能体回了 HTTP ' + r.status + '，这次请求没有成功。')
    const text = (await r.text()).trim()
    if (!text) return
    if (text.startsWith('{') || text.startsWith('[')) process.stdout.write(text.replace(/\n/g, ' ') + '\n')
    else {
      // SSE：每个 data: 行是一条 JSON-RPC，全部转发
      const datas = [...text.matchAll(/^data:\s*(.+)$/gm)].map((m) => m[1].trim()).filter(Boolean)
      if (datas.length) for (const d of datas) process.stdout.write(d + '\n')
      else fail(id, '智能体回了无法识别的内容。')
    }
  } catch (e) {
    const redirected = /redirect/i.test(String((e && e.cause && e.cause.message) || (e && e.message) || ''))
    fail(id, redirected ? '智能体返回了重定向，已拒绝跟随。' : '连不上智能体：' + (e && e.name === 'TimeoutError' ? '请求超时' : (e && e.message) || e))
  }
}

createInterface({ input: process.stdin })
  .on('line', (l) => { if (!l.trim()) return; pending++; forward(l).finally(() => { pending--; done() }) })
  .on('close', () => { closed = true; done() })
