import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url')

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

/**
 * AES-256-GCM encryption for third-party tokens at rest (Notion, Google).
 * Key comes from APP_ENCRYPTION_KEY. Without a key the server refuses to store
 * live tokens (except in tests that pass an explicit key).
 */
export class TokenCipher {
  private key: Buffer
  constructor(secret: string) {
    this.key = scryptSync(secret, 'thinking-glasses-token-cipher-v1', 32)
  }
  encrypt(plain: string): string {
    const iv = randomBytes(12)
    const c = createCipheriv('aes-256-gcm', this.key, iv)
    const data = Buffer.concat([c.update(plain, 'utf8'), c.final()])
    return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), data.toString('base64url')].join('.')
  }
  decrypt(blob: string): string {
    const [v, iv, tag, data] = blob.split('.')
    if (v !== 'v1') throw new Error('Unknown token cipher version')
    const d = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64url'))
    d.setAuthTag(Buffer.from(tag, 'base64url'))
    return Buffer.concat([d.update(Buffer.from(data, 'base64url')), d.final()]).toString('utf8')
  }
}
