import { createECDH, createCipheriv, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign } from 'node:crypto';

/** RFC 8291 (aes128gcm Web Push encryption, RFC 8188 framing) and RFC 8292 (VAPID, ES256). No third-party dependency. */
export const b64u = (b: Uint8Array): string => Buffer.from(b).toString('base64url');
export const fromB64u = (s: string): Buffer => Buffer.from(s, 'base64url');

const RECORD_SIZE = 4096;
const hkdf = (salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, len: number): Buffer => Buffer.from(hkdfSync('sha256', ikm, salt, info, len));

export type EncryptOverrides = { asPrivate?: Buffer; salt?: Buffer };

/** Encrypts `plaintext` for a subscription; returns the full request body (header || ciphertext). */
export function encryptPayload(plaintext: Uint8Array, uaPublic: Uint8Array, authSecret: Uint8Array, o: EncryptOverrides = {}): Buffer {
  if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error('invalid p256dh key');
  if (authSecret.length !== 16) throw new Error('invalid auth secret');
  if (plaintext.length > RECORD_SIZE - 17) throw new Error('payload too large');
  const ecdh = createECDH('prime256v1');
  if (o.asPrivate) ecdh.setPrivateKey(o.asPrivate); else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = hkdf(authSecret, shared, keyInfo, 32);
  const salt = o.salt ?? randomBytes(16);
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(RECORD_SIZE);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
}

export type VapidKeys = { publicKey: string; privateKey: string };

/** Raw uncompressed public point and raw private scalar, both base64url (the format browsers and web-push tooling use). */
export function generateVapidKeys(): VapidKeys {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = privateKey.export({ format: 'jwk' });
  return { publicKey: b64u(Buffer.concat([Buffer.from([4]), fromB64u(jwk.x!), fromB64u(jwk.y!)])), privateKey: jwk.d! };
}

export function vapidJwt(keys: VapidKeys, audience: string, subject: string, nowMs = Date.now(), ttlSec = 12 * 3600): string {
  const pub = fromB64u(keys.publicKey);
  const key = createPrivateKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)), d: keys.privateKey }, format: 'jwk' });
  const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const input = `${enc({ typ: 'JWT', alg: 'ES256' })}.${enc({ aud: audience, exp: Math.floor(nowMs / 1000) + ttlSec, sub: subject })}`;
  return `${input}.${b64u(sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' }))}`;
}

export const vapidAuthorization = (keys: VapidKeys, endpoint: string, subject: string): string =>
  `vapid t=${vapidJwt(keys, new URL(endpoint).origin, subject)}, k=${keys.publicKey}`;
