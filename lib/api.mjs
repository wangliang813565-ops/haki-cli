// 对智能体的 HTTP 调用：申请、查状态、撤回、/mcp。不带令牌的接口不发 Authorization 头。
import { VERSION } from './version.mjs'
import { clean } from './text.mjs'

/** maybeSent：请求可能已经送到服务端（超时、中途断开），不能当成“没发出去”。 */
export class NetError extends Error {
  constructor(message, maybeSent = true) { super(message); this.maybeSent = maybeSent }
}
const NOT_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ERR_INVALID_URL'])

async function http(method, url, { body, token, timeoutMs = Number(process.env.LITCELL_HTTP_TIMEOUT_MS) || 20000 } = {}) {
  const headers = { accept: 'application/json, text/event-stream', 'user-agent': 'litcell-cli/' + VERSION }
  if (body !== undefined) headers['content-type'] = 'application/json'
  if (token) headers.authorization = 'Bearer ' + token
  let r, text
  try {
    r = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs), redirect: 'error' })
    text = await r.text()
  } catch (e) {
    const code = e && e.cause && e.cause.code
    const redirected = /redirect/i.test(String((e && e.cause && e.cause.message) || (e && e.message) || ''))
    if (redirected) throw new NetError('智能体返回了重定向，已拒绝跟随', true)
    throw new NetError(e && e.name === 'TimeoutError' ? '请求超时' : '连不上：' + (code || (e && e.message) || e), !NOT_SENT.has(code))
  }
  return { status: r.status, json: parseBody(text), text }
}

function parseBody(text) {
  const t = String(text || '').trim()
  if (!t) return null
  try { return JSON.parse(t) } catch { /* 可能是 SSE */ }
  for (const m of t.matchAll(/^data:\s*(.+)$/gm)) { try { return JSON.parse(m[1]) } catch { /* 下一行 */ } }
  return null
}

export const postConnect = (base, body) => http('POST', base + '/api/ai/connect', { body })
export const getStatus = (base, id) => http('GET', base + '/api/ai/connect/' + encodeURIComponent(id))
export const postWithdraw = (base, id, nonce) => http('POST', base + '/api/ai/connect/' + encodeURIComponent(id) + '/withdraw', { body: { nonce } })

let rpcId = 0
export const mcp = (base, token, method, params) => http('POST', base + '/mcp', { token, body: { jsonrpc: '2.0', id: ++rpcId, method, params: params || {} } })

/** initialize 加 tools/list，成功返回工具名列表，失败抛错。 */
export async function checkMcp(base, token) {
  const a = await mcp(base, token, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'litcell-cli', version: VERSION } })
  if (a.status !== 200 || !a.json || !a.json.result) throw new Error(`initialize 失败（HTTP ${a.status}）`)
  const b = await mcp(base, token, 'tools/list', {})
  const tools = b.json && b.json.result && b.json.result.tools
  if (b.status !== 200 || !Array.isArray(tools)) throw new Error(`tools/list 失败（HTTP ${b.status}）`)
  return tools.map((t) => t.name)
}

/** 吊销自己：返回 {ok, why}。HTTP 200 且有 result、没有 JSON-RPC error、没有 isError 才算成功；401 说明本来就失效。 */
export async function disconnect(base, token) {
  let r
  try { r = await mcp(base, token, 'tools/call', { name: 'media_disconnect', arguments: {} }) } catch (e) { return { ok: false, why: e.message } }
  if (r.status === 401) return { ok: true, already: true, why: '令牌本来就已失效' }
  if (r.status !== 200) return { ok: false, why: `HTTP ${r.status}` }
  const j = r.json
  if (!j || typeof j !== 'object') return { ok: false, why: '回包不是 JSON' }
  if (j.error) return { ok: false, why: 'JSON-RPC 错误：' + clean(j.error.message || JSON.stringify(j.error)) }
  if (!j.result) return { ok: false, why: '回包里没有 result' }
  if (j.result.isError === true) return { ok: false, why: '工具返回失败：' + clean(textOf(j.result)) }
  return { ok: true }
}

const textOf = (res) => (Array.isArray(res.content) ? res.content.map((c) => c && c.text).filter(Boolean).join(' ') : '')
