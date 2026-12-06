/*
 * crypto.js — SHA-256 and HMAC-SHA256 in plain JavaScript.
 * Written in synchronous JS (not crypto.subtle) so it works when index.html
 * is opened straight from disk (file://), where crypto.subtle may be missing.
 * Used for: password hashing, signing digital bus passes, signing webhooks.
 */
(function () {
  'use strict';
  const TF = (globalThis.TF = globalThis.TF || {});

  // SHA-256 round constants: first 32 bits of the fractional parts of the
  // cube roots of the first 64 primes; initial hash from square roots of the first 8.
  const K = new Int32Array(64);
  const H0 = new Int32Array(8);
  (function initConstants() {
    const primes = [];
    for (let n = 2; primes.length < 64; n++) {
      let isPrime = true;
      for (const p of primes) {
        if (p * p > n) break;
        if (n % p === 0) { isPrime = false; break; }
      }
      if (isPrime) primes.push(n);
    }
    const frac = (x) => ((x - Math.floor(x)) * 4294967296) | 0;
    for (let i = 0; i < 64; i++) K[i] = frac(Math.cbrt(primes[i]));
    for (let i = 0; i < 8; i++) H0[i] = frac(Math.sqrt(primes[i]));
  })();

  const encoder = new TextEncoder();

  function sha256Bytes(msg) {
    const len = msg.length;
    const bitLen = len * 8;
    const total = (((len + 9 + 63) >> 6) << 6);
    const buf = new Uint8Array(total);
    buf.set(msg);
    buf[len] = 0x80;
    const dv = new DataView(buf.buffer);
    dv.setUint32(total - 4, bitLen >>> 0);
    dv.setUint32(total - 8, Math.floor(bitLen / 4294967296));

    const H = Int32Array.from(H0);
    const W = new Int32Array(64);
    for (let off = 0; off < total; off += 64) {
      for (let i = 0; i < 16; i++) W[i] = dv.getInt32(off + i * 4);
      for (let i = 16; i < 64; i++) {
        const w15 = W[i - 15], w2 = W[i - 2];
        const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
        const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
        W[i] = (W[i - 16] + s0 + W[i - 7] + s1) | 0;
      }
      let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (let i = 0; i < 64; i++) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + K[i] + W[i]) | 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0;
        d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
      H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
    }
    const out = new Uint8Array(32);
    const odv = new DataView(out.buffer);
    for (let i = 0; i < 8; i++) odv.setInt32(i * 4, H[i]);
    return out;
  }

  function toHex(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
    return s;
  }

  function sha256(str) {
    return toHex(sha256Bytes(encoder.encode(String(str))));
  }

  function hmacSha256(key, message) {
    let k = encoder.encode(String(key));
    if (k.length > 64) k = sha256Bytes(k);
    const ipad = new Uint8Array(64), opad = new Uint8Array(64);
    for (let i = 0; i < 64; i++) {
      const kb = i < k.length ? k[i] : 0;
      ipad[i] = kb ^ 0x36;
      opad[i] = kb ^ 0x5c;
    }
    const m = encoder.encode(String(message));
    const inner = new Uint8Array(64 + m.length);
    inner.set(ipad); inner.set(m, 64);
    const ih = sha256Bytes(inner);
    const outer = new Uint8Array(96);
    outer.set(opad); outer.set(ih, 64);
    return toHex(sha256Bytes(outer));
  }

  function randomHex(bytes) {
    const arr = new Uint8Array(bytes || 16);
    if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
      globalThis.crypto.getRandomValues(arr);
    } else {
      for (let i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 256);
    }
    return toHex(arr);
  }

  /** Constant-time string comparison (avoids leaking how many characters matched). */
  function safeEqual(a, b) {
    a = String(a); b = String(b);
    let diff = a.length ^ b.length;
    const n = Math.max(a.length, b.length);
    for (let i = 0; i < n; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
    return diff === 0;
  }

  TF.crypto = { sha256, hmacSha256, randomHex, safeEqual };
})();
