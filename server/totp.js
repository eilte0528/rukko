// Authenticator-app codes (RFC 6238: SHA-1, 6 digits, 30 seconds).
import { createHmac, randomBytes } from 'node:crypto';

const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const newSecret = () => Array.from(randomBytes(32), (b) => ABC[b % 32]).join('');

function decode(secret) {
  const bits = [...secret].map((c) => ABC.indexOf(c).toString(2).padStart(5, '0')).join('');
  return Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
}

export function codeAt(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', decode(secret)).update(counter).digest();
  const at = mac[mac.length - 1] & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** The matching time step, or null. Allows one step of clock drift and refuses steps already used. */
export function matchStep(secret, code, lastStep = 0, now = Date.now()) {
  const current = Math.floor(now / 30_000);
  return [current - 1, current, current + 1].find((s) => s > lastStep && codeAt(secret, s) === String(code ?? '').trim()) ?? null;
}
