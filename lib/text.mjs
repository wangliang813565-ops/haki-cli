// 服务端返回的文字：打印前去控制字符、限长度；固定格式的字段按格式校验。
// eslint-disable-next-line no-control-regex
const CTRL = /[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g

export function clean(s, max = 200) {
  const t = String(s ?? '').replace(CTRL, ' ').replace(/\s+/g, ' ').trim()
  return t.length > max ? t.slice(0, max) + '…' : t
}

export const ID_RE = /^C[0-9a-f]{32}$/
export const NONCE_RE = /^[0-9a-f]{32}$/
export const CODE_RE = /^[0-9]{6}$/
export const NAME_RE = /^[a-z0-9][a-z0-9-]{1,31}$/

/** 显示宽度：东亚宽字符和全角符号算两格。 */
export function displayWidth(s) {
  let w = 0
  for (const ch of String(s)) {
    const c = ch.codePointAt(0)
    const wide = (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe6f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x20000 && c <= 0x3fffd)
    w += wide ? 2 : 1
  }
  return w
}
