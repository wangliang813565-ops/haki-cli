// 假智能体：实现 connect、状态、withdraw 和 /mcp。批准用事件触发（新申请到达时批，或第 N 次查状态时批），不用定时器。
import http from 'node:http'
import { createHash, randomBytes } from 'node:crypto'
import { allowOrigin } from './net-guard.mjs'

const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex')
function code(nonce, hashes) {
  const d = createHash('sha256').update(nonce + [...hashes].sort().join(''), 'utf8').digest()
  return String((((d[0] * 16777216) + (d[1] << 16) + (d[2] << 8) + d[3]) >>> 0) % 1000000).padStart(6, '0')
}

export async function startAgent(opts = {}) {
  const o = { approveOnCreate: false, approveOnStatusN: 0, badCode: false, disconnect: 'ok', mcpFailFirst: 0, decideOnCreate: null, statusReply: null, mutateConnect: null, connectReply: null, ...opts }
  const a = { requests: [], connects: new Map(), active: new Set(), withdraws: [], disconnects: 0, mcpFails: o.mcpFailFirst, opts: o }
  const approve = (c) => { c.status = 'approved'; for (const h of c.hashes) a.active.add(h) }
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => {
      a.requests.push({ method: req.method, url: req.url, auth: req.headers.authorization || null, body })
      const send = (st, j) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(j === undefined ? '' : JSON.stringify(j)) }
      let j = null
      try { j = body ? JSON.parse(body) : null } catch { /* 忽略 */ }
      const u = req.url
      if (req.method === 'POST' && u === '/api/ai/connect') {
        if (o.connectReply) return send(o.connectReply.code, o.connectReply.body)
        if (req.headers.authorization) return send(403, { ok: false, error: 'connect_token_not_allowed' })
        const names = j.tools.map((t) => `${String(j.device).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${t.tool}`.slice(0, 32))
        for (const c of a.connects.values()) if (c.status === 'pending' && c.names.some((n) => names.includes(n))) return send(409, { ok: false, error: 'connect_name_pending', message: '同名的接入申请还在等批' })
        const id = 'C' + randomBytes(16).toString('hex'), nonce = randomBytes(16).toString('hex')
        const hashes = j.tools.map((t) => t.hash)
        const c = { id, nonce, hashes, names, tools: j.tools.map((t) => t.tool), status: 'pending', polls: 0, device: j.device }
        a.connects.set(id, c)
        if (o.approveOnCreate) approve(c)
        if (o.decideOnCreate) c.status = o.decideOnCreate
        const cd = o.badCode ? '000000' : code(nonce, hashes)
        const resp = { ok: true, id, code: cd, nonce, expiresAt: new Date(Date.now() + 864e5).toISOString(), names }
        return send(200, o.mutateConnect ? o.mutateConnect(resp) : resp)
      }
      let m = /^\/api\/ai\/connect\/(C[0-9a-f]{32})$/.exec(u)
      if (req.method === 'GET' && m) {
        const c = a.connects.get(m[1]); if (!c) return send(404, { ok: false, error: 'connect_unknown' })
        c.polls++
        if (o.statusReply) return send(o.statusReply.code, o.statusReply.body)
        if (o.approveOnStatusN && c.status === 'pending' && c.polls >= o.approveOnStatusN) approve(c)
        return send(200, { ok: true, status: c.status, names: c.names, expiresAt: null })
      }
      m = /^\/api\/ai\/connect\/(C[0-9a-f]{32})\/withdraw$/.exec(u)
      if (req.method === 'POST' && m) {
        const c = a.connects.get(m[1]); if (!c) return send(404, { ok: false, error: 'connect_unknown' })
        if (j.nonce !== c.nonce) return send(403, { ok: false, error: 'connect_nonce_mismatch' })
        if (c.status !== 'pending') return send(409, { ok: false, error: 'connect_already_decided' })
        c.status = 'withdrawn'; a.withdraws.push(c.id)
        return send(200, { ok: true, id: c.id, status: 'withdrawn' })
      }
      if (req.method === 'POST' && u === '/mcp') {
        const tok = /^Bearer (\S+)$/.exec(req.headers.authorization || '')
        if (!tok || !a.active.has(sha(tok[1]))) return send(401, { error: 'unauthorized' })
        if (a.mcpFails > 0) { a.mcpFails--; return send(503, { error: 'busy' }) }
        if (j.id === undefined) return send(202)
        if (j.method === 'initialize') return send(200, { jsonrpc: '2.0', id: j.id, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } })
        if (j.method === 'tools/list') return send(200, { jsonrpc: '2.0', id: j.id, result: { tools: [{ name: 'media_status' }, { name: 'media_request' }, { name: 'media_disconnect' }] } })
        if (j.method === 'tools/call' && j.params.name === 'media_disconnect') {
          a.disconnects++
          if (o.disconnect === 'isError') return send(200, { jsonrpc: '2.0', id: j.id, result: { isError: true, content: [{ type: 'text', text: '失败' }] } })
          if (o.disconnect === 'rpcerror') return send(200, { jsonrpc: '2.0', id: j.id, error: { code: -32601, message: '没有这个工具' } })
          if (o.disconnect === 'http403') return send(403, { error: 'forbidden' })
          a.active.delete(sha(tok[1]))
          return send(200, { jsonrpc: '2.0', id: j.id, result: { content: [{ type: 'text', text: '已吊销' }] } })
        }
        return send(200, { jsonrpc: '2.0', id: j.id, error: { code: -32601, message: 'nope' } })
      }
      send(404, { error: 'not_found' })
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  a.url = `http://127.0.0.1:${server.address().port}`
  allowOrigin(a.url)
  a.close = () => new Promise((r) => { server.closeAllConnections?.(); server.close(r) })
  a.allowToken = (tok) => a.active.add(sha(tok))
  a.approveAll = () => { for (const c of a.connects.values()) if (c.status === 'pending') approve(c) }
  a.connectPosts = () => a.requests.filter((r) => r.method === 'POST' && r.url === '/api/ai/connect')
  return a
}
