/*
 * services-catalog.js — semester settings, routes, stops, buses, student route
 * selection (enrollment) and fee quotes.
 *
 * FEE-LOCK RULE (test scenario 8):
 *   When a student presses "Proceed to payment", the system creates an invoice
 *   (a quote) that freezes the base fee and late fee for QUOTE_MINUTES (15 min).
 *   The payment charges exactly the invoice total. If the office changes the
 *   route fee meanwhile, that quote is not affected; a payment already started
 *   on a quote keeps the quote alive until the payment is settled. A quote that
 *   expires without a payment is replaced by a new one at the current fee.
 */
(function () {
  'use strict';
  const TF = (globalThis.TF = globalThis.TF || {});
  TF.services = TF.services || {};
  const U = TF.util;
  const { AppError } = U;

  const LATE_TYPES = {
    none: 'No late fee',
    flat: 'Fixed amount once late',
    per_day: 'Amount per day late (with cap)',
    percent: 'Percentage of the route fee',
  };

  TF.services.catalog = function (app) {
    const db = app.db;

    /* ------------------------------ settings ------------------------------ */

    function settings() { return db.data.meta.settings; }

    function describeLateRule(rule) {
      rule = rule || settings().lateFee;
      const grace = rule.graceDays ? ' after a ' + rule.graceDays + '-day grace period' : '';
      const cap = rule.cap ? ', capped at ' + U.money(rule.cap) : '';
      switch (rule.type) {
        case 'flat': return U.money(rule.amount) + ' once the due date has passed' + grace + '.';
        case 'per_day': return U.money(rule.amount) + ' for each day late' + grace + cap + '.';
        case 'percent': return rule.amount + '% of the route fee once late' + grace + cap + '.';
        default: return 'No late fee is charged.';
      }
    }

    /** Late fee for a base fee paid at time `now`. */
    function lateFeeFor(baseFee, now, s) {
      s = s || settings();
      const rule = s.lateFee || { type: 'none' };
      const lastFreeDay = U.addDaysYMD(s.dueDate, rule.graceDays || 0);
      if (now <= U.endOfDay(lastFreeDay) || rule.type === 'none') {
        return { lateFee: 0, daysLate: 0, isLate: now > U.endOfDay(s.dueDate) };
      }
      const daysLate = U.diffDays(lastFreeDay, U.toYMD(now));
      let fee = 0;
      if (rule.type === 'flat') fee = rule.amount;
      else if (rule.type === 'per_day') fee = rule.amount * daysLate;
      else if (rule.type === 'percent') fee = Math.round((baseFee * rule.amount) / 100);
      if (rule.cap > 0) fee = Math.min(fee, rule.cap);
      return { lateFee: Math.max(0, Math.round(fee)), daysLate, isLate: true };
    }

    function updateSettings(patch) {
      app.requireRole('office');
      const cur = settings();
      const next = Object.assign({}, cur, patch, { lateFee: Object.assign({}, cur.lateFee, patch.lateFee || {}) });
      next.semesterCode = String(next.semesterCode || '').trim().toUpperCase();
      next.semesterName = String(next.semesterName || '').trim();
      if (!/^[A-Z0-9-]{3,20}$/.test(next.semesterCode)) throw new AppError('VALIDATION', 'Semester code: 3–20 letters, digits or dashes (e.g. SPRING-2027).');
      if (!next.semesterName) throw new AppError('VALIDATION', 'Semester name is required.');
      for (const k of ['startDate', 'endDate', 'dueDate']) {
        if (!U.isYMD(next[k])) throw new AppError('VALIDATION', 'Invalid ' + k + '.');
      }
      if (next.startDate >= next.endDate) throw new AppError('VALIDATION', 'Semester end must be after the start.');
      if (next.dueDate > next.endDate) throw new AppError('VALIDATION', 'Due date must be on or before the semester end.');
      const lf = next.lateFee;
      if (!LATE_TYPES[lf.type]) throw new AppError('VALIDATION', 'Unknown late-fee type.');
      lf.amount = Number(lf.amount) || 0; lf.cap = Number(lf.cap) || 0; lf.graceDays = Number(lf.graceDays) || 0;
      if (lf.amount < 0 || lf.cap < 0 || lf.graceDays < 0 || lf.graceDays > 60) throw new AppError('VALIDATION', 'Late-fee values must be positive (grace at most 60 days).');
      if (lf.type === 'percent' && lf.amount > 100) throw new AppError('VALIDATION', 'Percentage cannot exceed 100.');
      if (!Number.isInteger(lf.amount) || !Number.isInteger(lf.cap)) throw new AppError('VALIDATION', 'Use whole rupees for late-fee values.');
      return db.tx(() => {
        db.setMeta({ settings: next });
        // Same semester, new end date: active passes follow the new end date.
        if (next.semesterCode === cur.semesterCode && next.endDate !== cur.endDate) {
          db.filter('passes', (p) => p.semester === cur.semesterCode && p.status === 'active')
            .forEach((p) => app.passes.updateValidity(p.id, U.endOfDay(next.endDate)));
        }
        const changed = Object.keys(next).filter((k) => JSON.stringify(next[k]) !== JSON.stringify(cur[k]));
        app.audit(next.semesterCode !== cur.semesterCode ? 'SEMESTER_STARTED' : 'SETTINGS_UPDATED', {
          changed, before: changed.reduce((o, k) => ((o[k] = cur[k]), o), {}), after: changed.reduce((o, k) => ((o[k] = next[k]), o), {}),
        });
        return next;
      });
    }

    function semesterProgress(now) {
      const s = settings();
      const total = U.diffDays(s.startDate, s.endDate) + 1;
      const today = U.toYMD(now == null ? app.now() : now);
      const from = today < s.startDate ? s.startDate : today;
      const remaining = today > s.endDate ? 0 : U.diffDays(from, s.endDate) + 1;
      return { totalDays: total, remainingDays: remaining, fraction: remaining / total };
    }

    /* ------------------------------ routes -------------------------------- */

    function routes(includeInactive) {
      return db.all('routes').filter((r) => includeInactive || r.active).slice().sort((a, b) => a.code.localeCompare(b.code));
    }
    function route(id) { return db.get('routes', id); }
    function stop(routeId, stopId) {
      const r = route(routeId);
      return r ? r.stops.find((s) => s.id === stopId) || null : null;
    }

    function saveRoute(input) {
      app.requireRole('office');
      const code = String(input.code || '').trim().toUpperCase();
      const name = String(input.name || '').trim();
      const fee = Number(input.fee);
      if (!/^[A-Z0-9-]{1,10}$/.test(code)) throw new AppError('VALIDATION', 'Route code: 1–10 letters/digits (e.g. R6).');
      if (name.length < 3) throw new AppError('VALIDATION', 'Route name is required.');
      if (!Number.isInteger(fee) || fee < 0 || fee > 500000) throw new AppError('VALIDATION', 'Fee must be a whole number of rupees between 0 and 500,000.');
      return db.tx(() => {
        if (db.find('routes', (r) => r.code === code && r.id !== input.id)) throw new AppError('VALIDATION', 'Route code ' + code + ' is already used.');
        const fields = { code, name, description: String(input.description || '').trim(), active: input.active !== false, updatedAt: app.now() };
        if (!input.id) {
          const r = db.insert('routes', Object.assign({ id: U.uid('rt'), fee, feeVersion: 1, stops: [], createdAt: app.now() }, fields));
          app.audit('ROUTE_CREATED', { code, name, fee });
          return r;
        }
        const r = route(input.id);
        if (!r) throw new AppError('NOT_FOUND', 'Route not found.');
        if (fee !== r.fee) {
          db.insert('feeHistory', { id: U.uid('fh'), routeId: r.id, oldFee: r.fee, newFee: fee, at: app.now(), by: app.actorLabel(), semester: settings().semesterCode });
          fields.fee = fee;
          fields.feeVersion = (r.feeVersion || 1) + 1;
          app.audit('FEE_CHANGED', { route: code, oldFee: r.fee, newFee: fee });
        }
        if (r.active && !fields.active) app.audit('ROUTE_DEACTIVATED', { route: code });
        app.audit('ROUTE_UPDATED', { route: code });
        return db.update('routes', r.id, fields);
      });
    }

    function saveStop(routeId, input) {
      app.requireRole('office');
      const name = String(input.name || '').trim();
      const pickupTime = String(input.pickupTime || '').trim();
      if (name.length < 2) throw new AppError('VALIDATION', 'Stop name is required.');
      if (pickupTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(pickupTime)) throw new AppError('VALIDATION', 'Pickup time must be HH:MM (24-hour).');
      return db.tx(() => {
        const r = route(routeId);
        if (!r) throw new AppError('NOT_FOUND', 'Route not found.');
        if (r.stops.some((s) => s.name.toLowerCase() === name.toLowerCase() && s.id !== input.id)) throw new AppError('VALIDATION', 'This route already has a stop with that name.');
        let stops;
        if (input.id) {
          if (!r.stops.some((s) => s.id === input.id)) throw new AppError('NOT_FOUND', 'Stop not found.');
          stops = r.stops.map((s) => (s.id === input.id ? Object.assign({}, s, { name, pickupTime }) : s));
        } else {
          stops = r.stops.concat([{ id: U.uid('stp'), name, pickupTime }]);
        }
        stops = stops.slice().sort((a, b) => (a.pickupTime || '99').localeCompare(b.pickupTime || '99'));
        db.update('routes', r.id, { stops, updatedAt: app.now() });
        app.audit(input.id ? 'STOP_UPDATED' : 'STOP_ADDED', { route: r.code, stop: name });
        return r;
      });
    }

    function removeStop(routeId, stopId) {
      app.requireRole('office');
      return db.tx(() => {
        const r = route(routeId);
        if (!r) throw new AppError('NOT_FOUND', 'Route not found.');
        const s = r.stops.find((x) => x.id === stopId);
        if (!s) throw new AppError('NOT_FOUND', 'Stop not found.');
        const users = db.filter('enrollments', (e) => e.stopId === stopId && e.semester === settings().semesterCode && e.status !== 'refunded');
        if (users.length) throw new AppError('IN_USE', users.length + ' student(s) use this stop this semester; it cannot be removed.');
        db.update('routes', r.id, { stops: r.stops.filter((x) => x.id !== stopId), updatedAt: app.now() });
        app.audit('STOP_REMOVED', { route: r.code, stop: s.name });
        return true;
      });
    }

    function buses() { return db.all('buses').slice().sort((a, b) => a.number.localeCompare(b.number)); }
    function bus(id) { return db.get('buses', id); }

    function saveBus(input) {
      app.requireRole('office');
      const number = String(input.number || '').trim().toUpperCase();
      const capacity = Number(input.capacity);
      if (!/^[A-Z0-9-]{2,12}$/.test(number)) throw new AppError('VALIDATION', 'Bus number: 2–12 letters/digits (e.g. B-07).');
      if (!route(input.routeId)) throw new AppError('VALIDATION', 'Choose the route this bus serves.');
      if (!Number.isInteger(capacity) || capacity < 10 || capacity > 120) throw new AppError('VALIDATION', 'Capacity must be between 10 and 120.');
      return db.tx(() => {
        if (db.find('buses', (b) => b.number === number && b.id !== input.id)) throw new AppError('VALIDATION', 'Bus ' + number + ' already exists.');
        const fields = { number, routeId: input.routeId, capacity, driver: String(input.driver || '').trim() };
        const b = input.id ? db.update('buses', input.id, fields) : db.insert('buses', Object.assign({ id: U.uid('bus') }, fields));
        app.audit(input.id ? 'BUS_UPDATED' : 'BUS_ADDED', { bus: number, route: route(input.routeId).code });
        return b;
      });
    }

    /* ---------------------------- enrollment ------------------------------ */

    function enrollment(studentId, semester) {
      semester = semester || settings().semesterCode;
      return db.find('enrollments', (e) => e.studentId === studentId && e.semester === semester);
    }

    function openInvoices(studentId, type) {
      return db.filter('invoices', (i) => i.studentId === studentId && i.status === 'open' && (!type || i.type === type));
    }

    /** Student picks (or re-picks, before paying) a route and pickup stop. */
    function selectRoute(studentId, routeId, stopId) {
      return db.tx(() => {
        const st = db.get('users', studentId);
        if (!st || st.role !== 'student') throw new AppError('NOT_FOUND', 'Student not found.');
        const r = route(routeId);
        if (!r || !r.active) throw new AppError('VALIDATION', 'Please choose an available route.');
        if (!r.stops.some((s) => s.id === stopId)) throw new AppError('VALIDATION', 'Please choose a pickup stop on this route.');
        const s = settings();
        if (app.now() > U.endOfDay(s.endDate)) throw new AppError('SEMESTER_OVER', 'The semester has ended.');
        const enr = enrollment(studentId);
        if (enr && enr.status === 'active') {
          throw new AppError('USE_ROUTE_CHANGE', 'Your fee is already paid. Use "Change route" so the fee difference is settled.');
        }
        for (const inv of openInvoices(studentId, 'semester')) {
          if (inv.lockedBy) throw new AppError('PAYMENT_IN_PROGRESS', 'A payment is being confirmed. Please wait before changing route.');
          db.update('invoices', inv.id, { status: 'void', voidReason: 'Route selection changed' });
        }
        const fields = { routeId, stopId, status: 'unpaid', updatedAt: app.now() };
        const out = enr ? db.update('enrollments', enr.id, fields)
          : db.insert('enrollments', Object.assign({ id: U.uid('enr'), studentId, semester: s.semesterCode, createdAt: app.now(), changes: 0 }, fields));
        app.audit('ROUTE_SELECTED', { route: r.code, stop: stop(routeId, stopId).name }, { id: st.id, label: st.loginId });
        return out;
      });
    }

    /** What the student would pay right now (no side effects). */
    function feePreview(studentId) {
      const s = settings();
      const enr = enrollment(studentId);
      if (!enr) return null;
      const r = route(enr.routeId);
      const now = app.now();
      const late = lateFeeFor(r.fee, now, s);
      return { enrollment: enr, route: r, stop: stop(r.id, enr.stopId), baseFee: r.fee, lateFee: late.lateFee, daysLate: late.daysLate, isLate: late.isLate, total: r.fee + late.lateFee, dueDate: s.dueDate };
    }

    /**
     * Get the student's current semester-fee quote, creating a new one when there
     * is none or the old one expired. Implements the fee-lock rule above.
     */
    function getQuote(studentId) {
      return db.tx(() => {
        const s = settings();
        const enr = enrollment(studentId);
        if (!enr) throw new AppError('NO_ROUTE', 'Choose a route and pickup stop first.');
        if (enr.status === 'active') throw new AppError('ALREADY_PAID', 'Your transport fee for this semester is already paid.');
        const now = app.now();
        if (now > U.endOfDay(s.endDate)) throw new AppError('SEMESTER_OVER', 'The semester has ended.');
        for (const inv of openInvoices(studentId, 'semester')) {
          if (inv.lockedBy) return inv; // a payment is in flight: keep its amount
          if (inv.expiresAt > now && inv.routeId === enr.routeId && inv.stopId === enr.stopId && inv.semester === s.semesterCode) return inv;
          db.update('invoices', inv.id, { status: 'expired' });
        }
        const r = route(enr.routeId);
        if (!r || !r.active) throw new AppError('ROUTE_UNAVAILABLE', 'Your route is no longer offered. Please choose another route.');
        const late = lateFeeFor(r.fee, now, s);
        const inv = db.insert('invoices', {
          id: U.uid('inv'), no: 'INV-' + U.pad(db.seq('invoice'), 6), type: 'semester',
          studentId, semester: s.semesterCode, routeId: r.id, stopId: enr.stopId,
          baseFee: r.fee, lateFee: late.lateFee, daysLate: late.daysLate, total: r.fee + late.lateFee,
          feeVersion: r.feeVersion, lateRule: Object.assign({}, s.lateFee), dueDate: s.dueDate,
          createdAt: now, expiresAt: now + app.config.QUOTE_TTL_MS, status: 'open', lockedBy: null,
        });
        return inv;
      });
    }

    return {
      LATE_TYPES, settings, describeLateRule, lateFeeFor, updateSettings, semesterProgress,
      routes, route, stop, saveRoute, saveStop, removeStop, buses, bus, saveBus,
      enrollment, selectRoute, feePreview, getQuote, openInvoices,
    };
  };
})();
