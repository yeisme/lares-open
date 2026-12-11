import { expect, test } from 'bun:test';
import { createECDH, createPublicKey, verify } from 'node:crypto';
import { decrypt } from './helpers.js';
import { b64u, encryptPayload, fromB64u, generateVapidKeys, vapidJwt } from '../../src/push/webpush.js';

const strip = (s: string) => s.replace(/\s+/g, '');

test('RFC 8291 Appendix A vector: header and ciphertext match', () => {
  const plaintext = fromB64u('V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24');
  const uaPublic = fromB64u(strip('BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4'));
  const out = encryptPayload(plaintext, uaPublic, fromB64u('BTBZMqHH6r4Tts7J_aSIgg'), {
    asPrivate: fromB64u('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'),
    salt: fromB64u('DGv6ra1nlYgDCS1FRnbzlw'),
  });
  const header = strip('DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8');
  const cipher = strip('8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ');
  expect(b64u(out.subarray(0, 86))).toBe(header);
  expect(b64u(out.subarray(86))).toBe(cipher);
});

test('random encryption round-trips and rejects bad keys', () => {
  const ua = createECDH('prime256v1'); ua.generateKeys();
  const auth = Buffer.alloc(16, 7);
  const body = encryptPayload(Buffer.from('{"a":"测试"}'), ua.getPublicKey(), auth);
  expect(decrypt(body, ua.getPrivateKey(), ua.getPublicKey(), auth).toString()).toBe('{"a":"测试"}');
  expect(() => encryptPayload(Buffer.from('x'), Buffer.alloc(10), auth)).toThrow();
  expect(() => encryptPayload(Buffer.from('x'), ua.getPublicKey(), Buffer.alloc(3))).toThrow();
});

test('VAPID JWT is ES256 with the expected claims and verifies against the public key', () => {
  const keys = generateVapidKeys();
  expect(fromB64u(keys.publicKey).length).toBe(65);
  const jwt = vapidJwt(keys, 'https://push.example', 'mailto:owner@localhost', 1_000_000_000_000);
  const [h, c, s] = jwt.split('.');
  expect(JSON.parse(Buffer.from(h, 'base64url').toString())).toEqual({ typ: 'JWT', alg: 'ES256' });
  expect(JSON.parse(Buffer.from(c, 'base64url').toString())).toEqual({ aud: 'https://push.example', exp: 1_000_000_000 + 43200, sub: 'mailto:owner@localhost' });
  const pub = fromB64u(keys.publicKey);
  const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) }, format: 'jwk' });
  expect(verify('sha256', Buffer.from(`${h}.${c}`), { key, dsaEncoding: 'ieee-p1363' }, fromB64u(s))).toBe(true);
});
