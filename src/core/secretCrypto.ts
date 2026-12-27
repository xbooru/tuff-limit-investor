/**
 * Cryptography for the opt-in secret notebook.
 *
 * Argon2id comes from the pinned, dependency-free @noble/hashes package (not a
 * hand-rolled KDF). AES-256-GCM is Web Crypto. Envelopes carry their version,
 * KDF parameters, random salt and random nonce; AAD binds the key envelope and
 * every note to its purpose/id.
 */

import { argon2idAsync } from '@noble/hashes/argon2';

export const SECRET_VAULT_VERSION = 1 as const;

export interface SecretKdf {
  algorithm: 'argon2id';
  salt: string;
  t: number;
  m: number;
  p: number;
  dkLen: number;
}

export interface SecretCiphertext {
  version: 1;
  nonce: string;
  ciphertext: string;
}

export const SECRET_KDF_DEFAULTS = Object.freeze({
  algorithm: 'argon2id' as const,
  t: 2,
  m: 19456,
  p: 1,
  dkLen: 32,
});

const NONCE_BYTES = 12;
const KEY_BYTES = 32;
const SALT_BYTES = 16;
const KEY_AAD = 'lava:secret-vault:key:v1';

function subtle(): SubtleCrypto {
  const value = globalThis.crypto?.subtle;
  if (!value) throw new Error('Шифрование недоступно: Web Crypto не поддерживается');
  return value;
}

export function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(length);
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi?.getRandomValues) throw new Error('Шифрование недоступно: нет генератора случайных чисел');
  cryptoApi.getRandomValues(bytes);
  return bytes;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** Decode strict canonical base64; rejects whitespace, missing padding and alternate encodings. */
export function decodeCanonicalBase64(value: string): Uint8Array | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  try {
    const bytes = base64ToBytes(value);
    if (bytesToBase64(bytes) !== value) return null;
    return bytes;
  } catch {
    return null;
  }
}

function encoded(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function buf(bytes: Uint8Array): BufferSource {
  return bytes as unknown as BufferSource;
}

function keyAad(): Uint8Array {
  return encoded(KEY_AAD);
}

export function noteAad(id: string): Uint8Array {
  return encoded(`lava:secret-note:v1:${id}`);
}

export function secretKdfDefaults(salt: Uint8Array): SecretKdf {
  return {
    algorithm: SECRET_KDF_DEFAULTS.algorithm,
    salt: bytesToBase64(salt),
    t: SECRET_KDF_DEFAULTS.t,
    m: SECRET_KDF_DEFAULTS.m,
    p: SECRET_KDF_DEFAULTS.p,
    dkLen: SECRET_KDF_DEFAULTS.dkLen,
  };
}

export function isValidSecretKdf(value: unknown): value is SecretKdf {
  if (!value || typeof value !== 'object') return false;
  const kdf = value as Partial<SecretKdf>;
  if (kdf.algorithm !== 'argon2id') return false;
  if (typeof kdf.salt !== 'string') return false;
  if (kdf.salt.length !== 24) return false;
  const salt = decodeCanonicalBase64(kdf.salt);
  if (!salt || salt.byteLength !== 16) return false;
  // Keep locally tampered metadata from turning unlock into an unbounded
  // Argon2 CPU/memory burn. Current vaults use t=2, m=19456, p=1.
  if (!Number.isInteger(kdf.t) || (kdf.t as number) < 1 || (kdf.t as number) > 4) return false;
  if (!Number.isInteger(kdf.m) || (kdf.m as number) < 8192 || (kdf.m as number) > 65536) return false;
  if (!Number.isInteger(kdf.p) || (kdf.p as number) < 1 || (kdf.p as number) > 4) return false;
  if (kdf.dkLen !== 32) return false;
  return true;
}

async function deriveKek(password: string, kdf: SecretKdf): Promise<CryptoKey> {
  if (!isValidSecretKdf(kdf)) throw new Error('Повреждённые параметры шифрования');
  const salt = base64ToBytes(kdf.salt);
  const passwordBytes = encoded(password);
  const derived = await argon2idAsync(passwordBytes, salt, {
    t: kdf.t,
    m: kdf.m,
    p: kdf.p,
    dkLen: kdf.dkLen,
  });
  try {
    return await subtle().importKey('raw', buf(derived), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  } finally {
    derived.fill(0);
  }
}

async function importDek(raw: Uint8Array): Promise<CryptoKey> {
  if (raw.byteLength !== KEY_BYTES) throw new Error('Повреждённый ключ хранилища');
  try {
    return await subtle().importKey('raw', buf(raw), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  } finally {
    raw.fill(0);
  }
}

export async function encryptBytes(key: CryptoKey, plaintext: Uint8Array, aad: Uint8Array): Promise<SecretCiphertext> {
  const nonce = randomBytes(NONCE_BYTES);
  const ciphertext = await subtle().encrypt({ name: 'AES-GCM', iv: buf(nonce), additionalData: buf(aad) }, key, buf(plaintext));
  return {
    version: 1,
    nonce: bytesToBase64(nonce),
    ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
  };
}

export async function decryptBytes(key: CryptoKey, envelope: SecretCiphertext, aad: Uint8Array): Promise<Uint8Array> {
  if (!envelope || envelope.version !== 1) throw new Error('Неизвестная версия защищённых данных');
  let nonce: Uint8Array;
  let ciphertext: Uint8Array;
  try {
    nonce = base64ToBytes(envelope.nonce);
    ciphertext = base64ToBytes(envelope.ciphertext);
  } catch {
    throw new Error('Повреждённые защищённые данные');
  }
  if (nonce.byteLength !== NONCE_BYTES) throw new Error('Повреждённые защищённые данные');
  try {
    const plaintext = await subtle().decrypt(
      { name: 'AES-GCM', iv: buf(nonce), additionalData: buf(aad) },
      key,
      buf(ciphertext),
    );
    return new Uint8Array(plaintext);
  } catch {
    throw new Error('Неверный пароль или повреждённые данные');
  }
}

/**
 * Create a fresh random DEK, wrap it with a KEK derived from the passphrase,
 * and return the meta object to persist plus the in-memory DEK.
 */
export async function createWrappedKey(password: string): Promise<{ kdf: SecretKdf; wrapped: SecretCiphertext; dek: CryptoKey }> {
  const salt = randomBytes(SALT_BYTES);
  const kdf = secretKdfDefaults(salt);
  const kek = await deriveKek(password, kdf);
  const rawDek = randomBytes(KEY_BYTES);
  const dek = await importDek(rawDek.slice());
  try {
    const wrapped = await encryptBytes(kek, rawDek, keyAad());
    return { kdf, wrapped, dek };
  } finally {
    rawDek.fill(0);
  }
}

export async function unwrapKey(password: string, kdf: SecretKdf, wrapped: SecretCiphertext): Promise<CryptoKey> {
  const kek = await deriveKek(password, kdf);
  let raw: Uint8Array;
  try {
    raw = await decryptBytes(kek, wrapped, keyAad());
  } catch {
    throw new Error('Неверный пароль или повреждённые данные');
  }
  return importDek(raw);
}
