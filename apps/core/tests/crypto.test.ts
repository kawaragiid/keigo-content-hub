import { describe, expect, it } from 'vitest';
import {
  decryptSecret,
  encryptSecret,
  signWebhookPayload,
  verifyWebhookSignature,
} from '../src/security/crypto.js';

const KEY = 'a'.repeat(64);

describe('crypto helpers', () => {
  it('encrypts and decrypts AES-256-GCM secrets round-trip', () => {
    const secret = JSON.stringify({ sessionid: 'abc123', ds_user_id: '999' });
    const encrypted = encryptSecret(secret, KEY);
    expect(encrypted.startsWith('v1:')).toBe(true);
    expect(encrypted).not.toContain('abc123');
    expect(decryptSecret(encrypted, KEY)).toBe(secret);
  });

  it('rejects tampered ciphertext', () => {
    const encrypted = encryptSecret('top-secret', KEY);
    const parts = encrypted.split(':');
    parts[3] = parts[3].slice(0, -2) + (parts[3].endsWith('00') ? 'ff' : '00');
    expect(() => decryptSecret(parts.join(':'), KEY)).toThrow();
  });

  it('signs and verifies HMAC-SHA256 outbound webhook payloads', () => {
    const secret = 'my-hmac-secret';
    const ts = '1733500000';
    const body = JSON.stringify({ event: 'content.published', archive_code: 'ARC-0001' });
    const sig = signWebhookPayload(secret, ts, body);

    expect(sig.startsWith('sha256=')).toBe(true);
    expect(verifyWebhookSignature(secret, ts, body, sig)).toBe(true);
    expect(verifyWebhookSignature(secret, ts, body + ' ', sig)).toBe(false);
    expect(verifyWebhookSignature('wrong-secret', ts, body, sig)).toBe(false);
  });
});
