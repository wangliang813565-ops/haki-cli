// 智能体地址的校验与确定。
import { DEFAULT_URL } from './env.mjs'

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])
const isTailnet = (h) => /^[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net$/i.test(h)

/**
 * 返回 {ok:true,url,warn?} 或 {ok:false,message}。
 * http:// 只认本机回环；https:// 只认 *.ts.net（和智能体 /mcp 的 Host 白名单一致），别的主机要显式 allowHost。
 */
export function validateUrl(raw, { allowHost } = {}) {
  let u
  try { u = new URL(String(raw || '').trim()) } catch { return { ok: false, message: `地址格式不对：${raw}。写法示例：http://127.0.0.1:3000 或 https://<设备名>.<网络名>.ts.net` } }
  if (u.username || u.password) return { ok: false, message: '地址里不能带用户名或密码。' }
  if (u.search || u.hash) return { ok: false, message: '地址里不能带查询参数或锚点。' }
  let warn = null
  if (u.protocol === 'https:') {
    if (!isTailnet(u.hostname)) {
      if (allowHost && allowHost.toLowerCase() === u.hostname.toLowerCase()) warn = `提醒：${u.hostname} 不是 Tailscale 地址（*.ts.net），只因为你用了 --allow-host 才放行。请确认它确实是你的智能体。`
      else return { ok: false, message: `https 地址只接受 *.ts.net 主机（和智能体的访问白名单一致），${u.hostname} 不在其内。确需使用请加 --allow-host ${u.hostname}。` }
    }
  } else if (u.protocol === 'http:') {
    if (!LOOPBACK.has(u.hostname)) return { ok: false, message: `拒绝明文 http 地址 ${u.host}：令牌会在网络上明文传输。非本机的智能体请使用 https:// 地址。` }
  } else return { ok: false, message: `不支持的协议 ${u.protocol}，只接受 http://（仅限本机回环地址）和 https://。` }
  const url = (u.origin + u.pathname).replace(/\/+$/, '')
  return { ok: true, url, warn, host: u.hostname, offList: !!warn }
}

/** 确定这次用的地址。flag 优先；没给时终端里问一句，非终端用默认的本机地址。ask 由调用方注入。 */
export async function resolveUrl({ flag, isTTY, ask, allowHost }) {
  if (flag) return validateUrl(flag, { allowHost })
  if (isTTY && ask) {
    const a = String(await ask(`智能体地址（直接回车用 ${DEFAULT_URL}）：`) || '').trim()
    return validateUrl(a || DEFAULT_URL, { allowHost })
  }
  return validateUrl(DEFAULT_URL, { allowHost })
}
