/*
 * services-auth.js — sign-up, login, rate limiting.
 *
 * Security rules (test scenario 7):
 *  - The same generic message is returned for an unregistered roll number and a
 *    wrong password, so an attacker cannot learn which roll numbers exist.
 *  - Failed attempts are counted per login identifier, registered or not.
 *    5 failures within 15 minutes lock that identifier for 15 minutes.
 *  - Passwords are stored as salted, iterated SHA-256 hashes, never in plain text.
 */
(function () {
  'use strict';
  const TF = (globalThis.TF = globalThis.TF || {});
  TF.services = TF.services || {};
  const { AppError, MIN_MS } = TF.util;

  const ROLL_RE = /^\d{2}K-\d{4}$/;
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  const PHONE_RE = /^03\d{9}$/;

  TF.services.auth = function (app) {
    const db = app.db;
    const cfg = app.config;

    function hashPassword(password, salt) {
      let h = salt + ':' + password;
      for (let i = 0; i < cfg.HASH_ITERATIONS; i++) h = TF.crypto.sha256(h + ':' + salt);
      return h;
    }

    function normalizeRoll(s) { return String(s || '').trim().toUpperCase(); }
    function normalizeId(role, s) { return role === 'student' ? normalizeRoll(s) : String(s || '').trim().toLowerCase(); }

    function publicUser(u) {
      if (!u) return null;
      const { hash, salt, ...rest } = u;
      return rest;
    }

    function validatePassword(pw) {
      if (typeof pw !== 'string' || pw.length < 8) return 'Password must be at least 8 characters.';
      if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return 'Password must contain at least one letter and one digit.';
      return null;
    }

    function createUser(data) {
      const { password, ...fields } = data;
      const salt = TF.crypto.randomHex(8);
      return db.insert('users', Object.assign({
        id: TF.util.uid('usr'), createdAt: app.now(), active: true,
      }, fields, { salt, hash: hashPassword(password, salt) }));
    }

    function register(input) {
      const rollNo = normalizeRoll(input.rollNo);
      const name = String(input.name || '').trim();
      const email = String(input.email || '').trim().toLowerCase();
      const phone = String(input.phone || '').replace(/[\s-]/g, '');
      if (!ROLL_RE.test(rollNo)) throw new AppError('VALIDATION', 'Roll number must look like 24K-1234.');
      if (name.length < 3 || name.length > 60) throw new AppError('VALIDATION', 'Please enter Sakina Shakir (3–60 characters).');
      if (!EMAIL_RE.test(email)) throw new AppError('VALIDATION', 'Please enter a valid email address.');
      if (phone && !PHONE_RE.test(phone)) throw new AppError('VALIDATION', 'Mobile number must look like 03001234567.');
      const pwErr = validatePassword(input.password);
      if (pwErr) throw new AppError('VALIDATION', pwErr);
      if (input.password !== input.confirm && input.confirm !== undefined) throw new AppError('VALIDATION', 'Passwords do not match.');
      return db.tx(() => {
        if (db.find('users', (u) => u.role === 'student' && u.loginId === rollNo)) {
          throw new AppError('ALREADY_REGISTERED', 'An account with this roll number already exists. Please log in.');
        }
        const u = createUser({ role: 'student', loginId: rollNo, rollNo, name, email, phone, password: input.password });
        app.audit('STUDENT_REGISTERED', { rollNo }, { id: u.id, label: rollNo });
        return publicUser(u);
      });
    }

    /**
     * Log in. Throws AppError('INVALID_CREDENTIALS' | 'LOCKED').
     * The failure is recorded first (committed), then the error is thrown.
     */
    function login(role, identifier, password) {
      if (!['student', 'office', 'staff'].includes(role)) throw new AppError('VALIDATION', 'Unknown role');
      const loginId = normalizeId(role, identifier);
      const key = role + ':' + loginId;
      const now = app.now();
      const generic = role === 'student' ? 'Invalid roll number or password.' : 'Invalid staff ID or password.';

      const outcome = db.tx(() => {
        const att = db.get('loginAttempts', key);
        if (att && att.lockedUntil && att.lockedUntil > now) {
          return { ok: false, code: 'LOCKED', wait: att.lockedUntil - now };
        }
        const user = db.find('users', (u) => u.role === role && u.loginId === loginId);
        // Hash even when the user does not exist so timing does not reveal it.
        const candidate = hashPassword(String(password || ''), user ? user.salt : 'no-such-user');
        const ok = !!user && user.active !== false && TF.crypto.safeEqual(candidate, user.hash);
        if (ok) {
          if (att) db.remove('loginAttempts', key);
          db.update('users', user.id, { lastLoginAt: now });
          app.audit('LOGIN_SUCCESS', { role }, { id: user.id, label: user.loginId });
          return { ok: true, user };
        }
        let failures = 1, firstAt = now;
        if (att && !(att.lockedUntil && att.lockedUntil <= now) && now - att.firstAt <= cfg.LOGIN_WINDOW_MS) {
          failures = att.failures + 1; firstAt = att.firstAt;
        }
        const lockedUntil = failures >= cfg.LOGIN_MAX_FAILURES ? now + cfg.LOGIN_LOCK_MS : null;
        const rec = { id: key, failures, firstAt, lockedUntil, lastAt: now };
        if (att) db.update('loginAttempts', key, rec); else db.insert('loginAttempts', rec);
        app.audit(lockedUntil ? 'LOGIN_LOCKED' : 'LOGIN_FAILED', { role, failures }, { id: null, label: loginId || '(blank)' });
        return lockedUntil ? { ok: false, code: 'LOCKED', wait: lockedUntil - now } : { ok: false, code: 'INVALID' };
      });

      if (outcome.ok) return publicUser(outcome.user);
      if (outcome.code === 'LOCKED') {
        const mins = Math.max(1, Math.ceil(outcome.wait / MIN_MS));
        throw new AppError('LOCKED', 'Too many failed attempts. Please try again in ' + mins + ' minute' + (mins > 1 ? 's' : '') + '.');
      }
      throw new AppError('INVALID_CREDENTIALS', generic);
    }

    function changePassword(userId, oldPw, newPw) {
      const err = validatePassword(newPw);
      if (err) throw new AppError('VALIDATION', err);
      return db.tx(() => {
        const u = db.get('users', userId);
        if (!u || !TF.crypto.safeEqual(hashPassword(oldPw, u.salt), u.hash)) throw new AppError('INVALID_CREDENTIALS', 'Current password is incorrect.');
        const salt = TF.crypto.randomHex(8);
        db.update('users', userId, { salt, hash: hashPassword(newPw, salt) });
        app.audit('PASSWORD_CHANGED', {}, { id: u.id, label: u.loginId });
        return true;
      });
    }

    function getUser(id) { return publicUser(db.get('users', id)); }
    function findStudentByRoll(roll) {
      return publicUser(db.find('users', (u) => u.role === 'student' && u.loginId === normalizeRoll(roll)));
    }
    function students() { return db.filter('users', (u) => u.role === 'student').map(publicUser); }
    function staffUsers() { return db.filter('users', (u) => u.role === 'staff').map(publicUser); }

    return {
      ROLL_RE, register, login, createUser, changePassword, getUser, findStudentByRoll, students, staffUsers,
      normalizeRoll, validatePassword, publicUser,
    };
  };
})();
