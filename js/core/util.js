/*
 * util.js — shared helpers: errors, money and date formatting, ids, base64url.
 */
(function () {
  'use strict';
  const TF = (globalThis.TF = globalThis.TF || {});

  const DAY_MS = 86400000;
  const MIN_MS = 60000;

  class AppError extends Error {
    constructor(code, message, details) {
      super(message);
      this.name = 'AppError';
      this.code = code;
      this.details = details || null;
    }
  }

  function pad(n, w) { return String(n).padStart(w || 2, '0'); }

  function money(n) {
    const v = Math.round(Number(n) || 0);
    const s = Math.abs(v).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (v < 0 ? '-Rs ' : 'Rs ') + s;
  }

  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function isYMD(s) {
    if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    const [y, m, d] = s.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
  }
  /** 'YYYY-MM-DD' -> local midnight timestamp */
  function startOfDay(ymd) {
    const [y, m, d] = ymd.split('-').map(Number);
    return new Date(y, m - 1, d).getTime();
  }
  /** 'YYYY-MM-DD' -> local 23:59:59.999 timestamp */
  function endOfDay(ymd) {
    const [y, m, d] = ymd.split('-').map(Number);
    return new Date(y, m - 1, d, 23, 59, 59, 999).getTime();
  }
  function toYMD(ts) {
    const d = new Date(ts);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function addDaysYMD(ymd, days) {
    const [y, m, d] = ymd.split('-').map(Number);
    return toYMD(new Date(y, m - 1, d + days).getTime());
  }
  /** Whole calendar days from a to b ('YYYY-MM-DD'), DST-safe. */
  function diffDays(aYMD, bYMD) {
    const [y1, m1, d1] = aYMD.split('-').map(Number);
    const [y2, m2, d2] = bYMD.split('-').map(Number);
    return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / DAY_MS);
  }
  function fmtDate(ts) {
    if (ts == null || ts === '') return '—';
    if (typeof ts === 'string') ts = startOfDay(ts);
    const d = new Date(ts);
    return pad(d.getDate()) + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear();
  }
  function fmtTime(ts) {
    const d = new Date(ts);
    let h = d.getHours();
    const ap = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    return h + ':' + pad(d.getMinutes()) + ' ' + ap;
  }
  function fmtDateTime(ts) {
    if (ts == null) return '—';
    return fmtDate(ts) + ', ' + fmtTime(ts);
  }
  function fmtDuration(ms) {
    if (ms <= 0) return '0s';
    const s = Math.ceil(ms / 1000);
    if (s < 60) return s + 's';
    const m = Math.floor(s / 60);
    if (m < 60) return m + 'm ' + pad(s % 60) + 's';
    const h = Math.floor(m / 60);
    if (h < 48) return h + 'h ' + pad(m % 60) + 'm';
    return Math.floor(h / 24) + ' days';
  }

  function uid(prefix) { return prefix + '_' + TF.crypto.randomHex(6); }

  function b64urlEncode(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function b64urlDecode(s) {
    let b = String(s).replace(/-/g, '+').replace(/_/g, '/');
    while (b.length % 4) b += '=';
    const bin = atob(b);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function clone(o) { return o == null ? o : JSON.parse(JSON.stringify(o)); }

  function percentile(sorted, p) {
    if (!sorted.length) return 0;
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return sorted[idx];
  }

  function toCSV(rows, columns) {
    const q = (v) => {
      const s = v == null ? '' : String(v);
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const head = columns.map((c) => q(c.label)).join(',');
    const body = rows.map((r) => columns.map((c) => q(typeof c.value === 'function' ? c.value(r) : r[c.value])).join(','));
    return [head].concat(body).join('\n');
  }

  function luhn(num) {
    const s = String(num).replace(/\D/g, '');
    if (s.length < 12 || s.length > 19) return false;
    let sum = 0, dbl = false;
    for (let i = s.length - 1; i >= 0; i--) {
      let d = s.charCodeAt(i) - 48;
      if (dbl) { d *= 2; if (d > 9) d -= 9; }
      sum += d; dbl = !dbl;
    }
    return sum % 10 === 0;
  }

  function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

  TF.util = {
    DAY_MS, MIN_MS, AppError, pad, money, isYMD, startOfDay, endOfDay, toYMD, addDaysYMD, diffDays,
    fmtDate, fmtTime, fmtDateTime, fmtDuration, uid, b64urlEncode, b64urlDecode, esc, clone,
    percentile, toCSV, luhn, sleep,
  };
  TF.AppError = AppError;
})();
