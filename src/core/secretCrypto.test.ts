import { describe, expect, it } from 'vitest';
import { argon2idAsync } from '@noble/hashes/argon2';
import {
  SECRET_KDF_DEFAULTS,
  bytesToBase64,
  decryptBytes,
  encryptBytes,
  isValidSecretKdf,
  randomBytes,
} from './secretCrypto';

describe('secret crypto primitives', () => {
  it('matches the RFC 9106 Argon2id test vector via the pinned library', async () => {
    const tag = await argon2idAsync(new Uint8Array(32).fill(1), new Uint8Array(16).fill(2), {
      t: 3,
      m: 32,
      p: 4,
      dkLen: 32,
      key: new Uint8Array(8).fill(3),
      personalization: new Uint8Array(12).fill(4),
    });
    expect(Array.from(tag, (byte) => byte.toString(16).padStart(2, '0')).join('')).toBe(
      '0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659',
    );
  });

  it('uses a fresh nonce per encryption and authenticates AAD', async () => {
    const raw = randomBytes(32);
    const key = await crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
    const plaintext = new TextEncoder().encode('секретное содержимое');
    const aad = new TextEncoder().encode('note-1');
    const first = await encryptBytes(key, plaintext, aad);
    const second = await encryptBytes(key, plaintext, aad);
    expect(first.nonce).not.toBe(second.nonce);
    expect(first.ciphertext).not.toBe(second.ciphertext);
    expect(new TextDecoder().decode(await decryptBytes(key, first, aad))).toBe('секретное содержимое');
    await expect(decryptBytes(key, first, new TextEncoder().encode('note-2'))).rejects.toThrow();
    const tampered = { ...first, ciphertext: bytesToBase64(Uint8Array.from([...Uint8Array.from(atob(first.ciphertext), (c) => c.charCodeAt(0))].map((b, i) => i === 0 ? b ^ 1 : b))) };
    await expect(decryptBytes(key, tampered, aad)).rejects.toThrow();
  });

  it('validates KDF parameters and refuses malformed envelopes', async () => {
    const salt = bytesToBase64(randomBytes(16));
    expect(isValidSecretKdf({ ...SECRET_KDF_DEFAULTS, salt })).toBe(true);
    expect(isValidSecretKdf({ ...SECRET_KDF_DEFAULTS, salt, m: 1 })).toBe(false);
    expect(isValidSecretKdf({ ...SECRET_KDF_DEFAULTS, salt: 'x' })).toBe(false);
    expect(isValidSecretKdf({ ...SECRET_KDF_DEFAULTS, salt: salt.replace(/=+$/, '') })).toBe(false);
    expect(isValidSecretKdf({ ...SECRET_KDF_DEFAULTS, salt: bytesToBase64(randomBytes(15)) })).toBe(false);
    expect(isValidSecretKdf({ ...SECRET_KDF_DEFAULTS, salt: ` ${salt}` })).toBe(false);
    expect(isValidSecretKdf({ ...SECRET_KDF_DEFAULTS, salt, t: 11 })).toBe(false);
    expect(isValidSecretKdf({ ...SECRET_KDF_DEFAULTS, salt, m: 262145 })).toBe(false);
    expect(isValidSecretKdf({ ...SECRET_KDF_DEFAULTS, salt, p: 17 })).toBe(false);
    expect(isValidSecretKdf({ ...SECRET_KDF_DEFAULTS, salt, t: 5 })).toBe(false);
    expect(isValidSecretKdf({ ...SECRET_KDF_DEFAULTS, salt, m: 65537 })).toBe(false);
    expect(isValidSecretKdf({ ...SECRET_KDF_DEFAULTS, salt, p: 5 })).toBe(false);
    expect(isValidSecretKdf({ ...SECRET_KDF_DEFAULTS, salt: `${salt}${'A'.repeat(100000)}` })).toBe(false);
    const key = await crypto.subtle.importKey('raw', randomBytes(32), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
    await expect(decryptBytes(key, { version: 1, nonce: 'AA==', ciphertext: 'AA==' }, new Uint8Array())).rejects.toThrow();
  });
});
