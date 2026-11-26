// 放在假智能体前面的代理：按方法和路径延迟，或者直接回固定内容（比如 302）。
import http from 'node:http'
import { allowOrigin } from './net-guard.mjs'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export async function startProxy(target, rule) {
  const t = new URL(target)
  const s = http.createServer((req, res) => {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', async () => {
      const r = rule(req.method, req.url) || {}
      if (r.delay) await sleep(r.delay)
      if (r.reply) { res.writeHead(r.reply.code, r.reply.headers || { 'content-type': 'application/json' }); return res.end(r.reply.body ?? '') }
      const up = http.request({ host: t.hostname, port: t.port, method: req.method, path: req.url, headers: req.headers }, (r2) => { res.writeHead(r2.statusCode, r2.headers); r2.pipe(res) })
      up.on('error', () => { try { res.destroy() } catch { /* 忽略 */ } })
      up.end(body)
    })
  })
  await new Promise((r) => s.listen(0, '127.0.0.1', r))
  allowOrigin(`http://127.0.0.1:${s.address().port}`)
  return { url: `http://127.0.0.1:${s.address().port}`, close: () => { s.closeAllConnections?.(); s.close() } }
}
