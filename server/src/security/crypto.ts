import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const VERSION = 'v1';

/** AES-256-GCM secret box used for provider keys and other secrets at rest. */
export class SecretBox {
  private readonly key: Buffer;
  readonly fingerprint: string;

  constructor(key: Buffer) {
    if (key.length !== 32) throw new Error('SecretBox key must be 32 bytes');
    this.key = key;
    this.fingerprint = crypto.createHash('sha256').update(key).digest('hex').slice(0, 16);
  }

  static fromPassphrase(passphrase: string, salt: Buffer): SecretBox {
    const key = crypto.scryptSync(passphrase, salt, 32, { N: 16384, r: 8, p: 1 });
    return new SecretBox(key);
  }

  encrypt(plain: string): string {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [VERSION, iv.toString('base64'), tag.toString('base64'), enc.toString('base64')].join(':');
  }

  decrypt(payload: string): string {
    const parts = payload.split(':');
    if (parts.length !== 4 || parts[0] !== VERSION) throw new Error('Invalid encrypted payload');
    const iv = Buffer.from(parts[1], 'base64');
    const tag = Buffer.from(parts[2], 'base64');
    const data = Buffer.from(parts[3], 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  }
}

/**
 * Loads the master key: env ARSHIA_SECRET_KEY (any string, hashed to 32 bytes) or
 * a random key persisted in <dataDir>/secret.key with 0600 permissions.
 */
export function loadMasterKey(dataDir: string, envKey?: string): { key: Buffer; source: 'env' | 'file' | 'generated' } {
  if (envKey) {
    if (envKey.length < 32) throw new Error('ARSHIA_SECRET_KEY must be at least 32 characters');
    return { key: crypto.createHash('sha256').update(envKey).digest(), source: 'env' };
  }
  const file = path.join(dataDir, 'secret.key');
  if (fs.existsSync(file)) {
    const raw = fs.readFileSync(file, 'utf8').trim();
    const key = Buffer.from(raw, 'base64');
    if (key.length !== 32) throw new Error(`Invalid key file: ${file}`);
    return { key, source: 'file' };
  }
  fs.mkdirSync(dataDir, { recursive: true });
  const key = crypto.randomBytes(32);
  fs.writeFileSync(file, key.toString('base64') + '\n', { mode: 0o600 });
  return { key, source: 'generated' };
}

export function sha256(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) {
    crypto.timingSafeEqual(ab, ab);
    return false;
  }
  return crypto.timingSafeEqual(ab, bb);
}
