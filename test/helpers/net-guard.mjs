// 测试护栏：测试进程和子进程（NODE_OPTIONS=--import 注入）里的全局 fetch 只能打到本次测试登记过的假服务。
// 目标不在登记表里（含 127.0.0.1:3000、任何 ts.net 地址）一律抛错；只有显式设了 HAKI_TEST_ALLOW_REAL=1 才放行。
// 登记表放在环境变量 HAKI_TEST_ALLOWED_ORIGINS（逗号分隔的 origin），假服务起来时调用 allowOrigin 登记。只在测试里用，不进发布包。
const KEY = 'HAKI_TEST_ALLOWED_ORIGINS'

export function allowOrigin(origin) {
  const set = new Set((process.env[KEY] || '').split(',').filter(Boolean))
  set.add(origin)
  process.env[KEY] = [...set].join(',')
}

export function checkTarget(input) {
  if (process.env.HAKI_TEST_ALLOW_REAL === '1') return
  let u
  try { u = new URL(typeof input === 'string' ? input : input && input.url ? input.url : String(input)) } catch { return }
  const allowed = (process.env[KEY] || '').split(',').filter(Boolean)
  if (!allowed.includes(u.origin)) throw new Error(`测试护栏：拒绝向 ${u.origin} 发请求（不是本次测试起的假服务；确需放行请设 HAKI_TEST_ALLOW_REAL=1）`)
}

if (!globalThis.__hakiNetGuard) {
  globalThis.__hakiNetGuard = true
  const real = globalThis.fetch
  globalThis.fetch = function guardedFetch(input, init) {
    try { checkTarget(input) } catch (e) { return Promise.reject(e) }
    return real.call(this, input, init)
  }
}
