import crypto from 'node:crypto';

export interface EncryptionKeyEntry {
  keyId: string;
  key: string;
}

export interface DecryptedSecretResult {
  plaintext: string;
  keyId: string;
  format: 'v2' | 'v1';
  needsReencryption: boolean;
}

const AES_ALGORITHM = 'aes-256-gcm';
const IV_BYTE_LENGTH = 12;
const AUTH_TAG_BYTE_LENGTH = 16;

export function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

export function generateSecureToken(byteLength = 32): string {
  return crypto.randomBytes(byteLength).toString('hex');
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function computeEncryptionKeyId(rawKey: string): string {
  return sha256Hex(rawKey).slice(0, 8);
}

function deriveAesKey(rawKey: string): Buffer {
  if (!rawKey || !rawKey.trim()) {
    throw new Error('Encryption key is missing.');
  }
  return crypto.createHash('sha256').update(rawKey, 'utf8').digest();
}

function isStrictHex(value: string, expectedBytes?: number): boolean {
  if (!value || value.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(value)) {
    return false;
  }
  if (expectedBytes !== undefined && value.length !== expectedBytes * 2) {
    return false;
  }
  return true;
}

function tryDecryptGcm(params: {
  rawKey: string;
  ivBuf: Buffer;
  tagBuf: Buffer;
  cipherBuf: Buffer;
  aad?: string;
}): string {
  const key = deriveAesKey(params.rawKey);
  const decipher = crypto.createDecipheriv(AES_ALGORITHM, key, params.ivBuf);
  if (params.aad) {
    decipher.setAAD(Buffer.from(params.aad, 'utf8'));
  }
  decipher.setAuthTag(params.tagBuf);
  const decrypted = Buffer.concat([
    decipher.update(params.cipherBuf),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

/**
 * Encrypts sensitive strings using AES-256-GCM with a random 96-bit IV,
 * versioned metadata envelope (`v2:<keyId>:<iv>:<tag>:<ciphertext>`), and AAD
 * binding the envelope version and key identifier to the ciphertext.
 */
export function encryptSecret(
  plaintext: string,
  rawKey: string,
  keyId?: string,
): string {
  if (!plaintext) return '';
  if (!rawKey || !rawKey.trim()) {
    throw new Error('Encryption key is required to encrypt sensitive data.');
  }
  const activeKeyId = (keyId || computeEncryptionKeyId(rawKey)).replace(/[^a-zA-Z0-9_-]/g, '');
  if (!activeKeyId) {
    throw new Error('Invalid encryption key identifier.');
  }
  const key = deriveAesKey(rawKey);
  const iv = crypto.randomBytes(IV_BYTE_LENGTH);
  const aad = `v2:${activeKeyId}`;
  const cipher = crypto.createCipheriv(AES_ALGORITHM, key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  return `v2:${activeKeyId}:${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

/**
 * Decrypts AES-256-GCM payloads (versioned `v2` or legacy 3-part `v1`) with
 * key rotation support and strict authentication tag verification.
 */
export function decryptSecretWithMeta(
  payload: string | null | undefined,
  primaryKey: string,
  options?: {
    primaryKeyId?: string;
    previousKeys?: Array<string | EncryptionKeyEntry>;
  },
): DecryptedSecretResult {
  if (!payload) {
    return {
      plaintext: '',
      keyId: options?.primaryKeyId || (primaryKey ? computeEncryptionKeyId(primaryKey) : ''),
      format: 'v2',
      needsReencryption: false,
    };
  }

  if (!primaryKey || !primaryKey.trim()) {
    throw new Error('Primary encryption key is unavailable.');
  }

  const activeKeyId = options?.primaryKeyId?.trim() || computeEncryptionKeyId(primaryKey);
  const candidates: Array<{ keyId: string; key: string; isPrimary: boolean }> = [
    { keyId: activeKeyId, key: primaryKey, isPrimary: true },
  ];

  for (const prev of options?.previousKeys ?? []) {
    if (typeof prev === 'string') {
      const clean = prev.trim();
      if (clean && clean !== primaryKey) {
        candidates.push({
          keyId: computeEncryptionKeyId(clean),
          key: clean,
          isPrimary: false,
        });
      }
    } else if (prev && prev.key.trim() && prev.key !== primaryKey) {
      candidates.push({
        keyId: prev.keyId.trim() || computeEncryptionKeyId(prev.key),
        key: prev.key.trim(),
        isPrimary: false,
      });
    }
  }

  const parts = payload.split(':');

  // Version 2 envelope: v2:<keyId>:<ivHex>:<tagHex>:<cipherHex>
  if (parts.length === 5 && parts[0] === 'v2') {
    const [, payloadKeyId, ivHex, tagHex, dataHex] = parts;
    if (
      !payloadKeyId ||
      !isStrictHex(ivHex, IV_BYTE_LENGTH) ||
      !isStrictHex(tagHex, AUTH_TAG_BYTE_LENGTH) ||
      !isStrictHex(dataHex)
    ) {
      throw new Error('Encrypted payload format is invalid.');
    }

    const ivBuf = Buffer.from(ivHex, 'hex');
    const tagBuf = Buffer.from(tagHex, 'hex');
    const cipherBuf = Buffer.from(dataHex, 'hex');
    const aad = `v2:${payloadKeyId}`;

    // Try keys matching keyId first, then remaining keys in keyring
    const ordered = [
      ...candidates.filter((c) => c.keyId === payloadKeyId),
      ...candidates.filter((c) => c.keyId !== payloadKeyId),
    ];

    for (const candidate of ordered) {
      try {
        const plaintext = tryDecryptGcm({
          rawKey: candidate.key,
          ivBuf,
          tagBuf,
          cipherBuf,
          aad,
        });
        return {
          plaintext,
          keyId: candidate.keyId,
          format: 'v2',
          needsReencryption: !candidate.isPrimary || payloadKeyId !== activeKeyId,
        };
      } catch {
        // Authentication tag mismatch for this key; continue trying keyring
      }
    }

    throw new Error('Encrypted payload authentication failed.');
  }

  // Legacy Version 1 envelope: <ivHex>:<tagHex>:<cipherHex>
  if (parts.length === 3) {
    const [ivHex, tagHex, dataHex] = parts;
    if (
      !isStrictHex(ivHex, IV_BYTE_LENGTH) ||
      !isStrictHex(tagHex, AUTH_TAG_BYTE_LENGTH) ||
      !isStrictHex(dataHex)
    ) {
      throw new Error('Encrypted payload format is invalid.');
    }

    const ivBuf = Buffer.from(ivHex, 'hex');
    const tagBuf = Buffer.from(tagHex, 'hex');
    const cipherBuf = Buffer.from(dataHex, 'hex');

    for (const candidate of candidates) {
      try {
        const plaintext = tryDecryptGcm({
          rawKey: candidate.key,
          ivBuf,
          tagBuf,
          cipherBuf,
        });
        return {
          plaintext,
          keyId: candidate.keyId,
          format: 'v1',
          needsReencryption: true,
        };
      } catch {
        // Try next key in rotation keyring
      }
    }

    throw new Error('Encrypted payload authentication failed.');
  }

  throw new Error('Encrypted payload format is invalid.');
}

export function decryptSecret(
  payload: string | null | undefined,
  rawKey: string,
  options?: {
    primaryKeyId?: string;
    previousKeys?: Array<string | EncryptionKeyEntry>;
  },
): string {
  return decryptSecretWithMeta(payload, rawKey, options).plaintext;
}

export function normalizeIp(rawIp: string | undefined | null): string {
  if (!rawIp) return 'unknown';
  let ip = rawIp.trim();
  if (ip.startsWith('::ffff:')) {
    ip = ip.slice(7);
  }
  if (ip === '::1') {
    ip = '127.0.0.1';
  }
  return ip;
}
