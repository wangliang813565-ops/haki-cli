import { createHash, randomBytes } from 'node:crypto'

/** 核对码：(SHA-256(utf8(nonce + 哈希升序拼接)) 前 4 字节大端无符号) % 1000000，补零 6 位。 */
export function connectCode(nonce, hashes) {
  const joined = String(nonce) + [...hashes].sort().join('')
  const d = createHash('sha256').update(joined, 'utf8').digest()
  return String(d.readUInt32BE(0) % 1000000).padStart(6, '0')
}

export const TOKEN_RE = /^mat_[A-Za-z0-9_-]{40,64}$/
export function genToken() {
  const t = 'mat_' + randomBytes(32).toString('base64url').replace(/=+$/, '')
  if (!TOKEN_RE.test(t)) throw new Error('令牌生成后格式校验没通过')
  return t
}
export const hashToken = (t) => createHash('sha256').update(String(t), 'utf8').digest('hex')
