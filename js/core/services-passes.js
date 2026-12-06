/*
 * services-passes.js — digital bus passes, on-bus validation, route changes,
 * and rider-violation reports.
 *
 * PASS CODE: "TFP1.<payload>.<signature>"
 *   payload   = base64url(JSON {pid, sn, sid, roll, rt, sem, vt})
 *   signature = first 32 hex chars of HMAC-SHA256(server pass secret, payload)
 * A forged or edited code fails the signature check. A genuine code is then
 * checked against the database, so a revoked pass (route change, refund) stops
 * working immediately even though its code is still "genuine".
 *
 * CONSTRAINT B — route change mid-semester (prorated by days):
 *   totalDays     = days in the semester (start..end, inclusive)
 *   remainingDays = days from the change date (today) to the end, inclusive
 *   credit  = round(feeBasis_old_route × remainingDays / totalDays)
 *   charge  = round(fee_new_route      × remainingDays / totalDays)
 *   difference = charge − credit
 *     > 0  the student pays the difference online; when that payment is
 *          confirmed, the old pass is revoked and a new pass is issued.
 *          Until then the student keeps riding the old (paid) route.
 *     = 0  switched immediately.
 *     < 0  switched immediately; the credit becomes a refund request that the
 *          transport office pays back through the payment service.
 *   feeBasis is the fee the student actually paid for their current route (the
 *   locked quote), so later fee changes by the office do not distort the credit.
 *   No late fee is charged on a route-change difference.
 */
(function () {
  'use strict';
  const TF = (globalThis.TF = globalThis.TF || {});
  TF.services = TF.services || {};
  const U = TF.util;
  const { AppError } = U;

  const REVOKE_TEXT = {
    ROUTE_CHANGED: 'This pass was replaced after a route change. Ask the student for the new pass.',
    REFUNDED: 'Transport was cancelled and the fee refunded.',
    PAYMENT_REVERSED: 'The payment for this pass was reversed by the bank.',
    SUPERSEDED: 'A newer pass has been issued to this student.',
    OFFICE: 'Revoked by the transport office.',
  };

  TF.services.passes = function (app) {
    const db = app.db;

    function secret() { return db.data.meta.passSecret; }

    function sign(payloadB64) { return TF.crypto.hmacSha256(secret(), payloadB64).slice(0, 32); }

    function makeToken(p) {
      const payload = U.b64urlEncode(JSON.stringify({ pid: p.id, sn: p.serial, sid: p.studentId, roll: p.rollNo, rt: p.routeId, sem: p.semester, vt: p.validTo }));
      return 'TFP1.' + payload + '.' + sign(payload);
    }

    function activePass(studentId, semester) {
      semester = semester || app.catalog.settings().semesterCode;
      return db.find('passes', (p) => p.studentId === studentId && p.semester === semester && p.status === 'active');
    }

    /** Issue a pass for an enrollment (inside a transaction). */
    function issue(enrollmentId) {
      return db.tx(() => {
        const enr = db.get('enrollments', enrollmentId);
        const st = db.get('users', enr.studentId);
        const s = app.catalog.settings();
        const old = activePass(enr.studentId, enr.semester);
        if (old) revoke(old.id, 'SUPERSEDED', 'Replaced by a newer pass');
        const now = app.now();
        const serial = 'P-' + enr.semester.replace(/[^A-Z0-9]/g, '').slice(0, 8) + '-' + U.pad(db.seq('pass'), 5);
        const p = db.insert('passes', {
          id: U.uid('pas'), serial, studentId: enr.studentId, rollNo: st.loginId, name: st.name,
          enrollmentId: enr.id, routeId: enr.routeId, stopId: enr.stopId, semester: enr.semester,
          validFrom: now, validTo: U.endOfDay(s.endDate), status: 'active', issuedAt: now,
        });
        db.update('passes', p.id, { token: makeToken(p) });
        app.audit('PASS_ISSUED', { serial, route: app.catalog.route(enr.routeId).code }, { id: st.id, label: st.loginId });
        return db.get('passes', p.id);
      });
    }

    function revoke(passId, reason, note) {
      return db.tx(() => {
        const p = db.get('passes', passId);
        if (!p) throw new AppError('NOT_FOUND', 'Pass not found.');
        if (p.status !== 'active') return p;
        db.update('passes', passId, { status: 'revoked', revokedAt: app.now(), revokeReason: reason, revokeNote: note || '' });
        app.audit('PASS_REVOKED', { serial: p.serial, reason });
        return db.get('passes', passId);
      });
    }

    function updateValidity(passId, validTo) {
      return db.tx(() => {
        const p = db.get('passes', passId);
        db.update('passes', passId, { validTo });
        db.update('passes', passId, { token: makeToken(db.get('passes', passId)) });
        return p;
      });
    }

    function parse(code) {
      const parts = String(code || '').trim().split('.');
      if (parts.length !== 3 || parts[0] !== 'TFP1' || !/^[A-Za-z0-9_-]+$/.test(parts[1]) || !/^[0-9a-f]{32}$/.test(parts[2])) return null;
      return { payloadB64: parts[1], sig: parts[2] };
    }

    /**
     * Validate a pass code on a given bus. Always returns a result object
     * { valid, code, title, reason, pass?, student?, route? } and logs the scan.
     */
    function validate(code, busId, staffId) {
      const now = app.now();
      const bus = app.catalog.bus(busId);
      const result = (() => {
        if (!bus) return { valid: false, code: 'NO_BUS', title: 'Select your bus', reason: 'Choose which bus you are checking before scanning.' };
        const busRoute = app.catalog.route(bus.routeId);
        const parsed = parse(code);
        if (!parsed) return { valid: false, code: 'INVALID', title: 'Not a valid pass', reason: 'This is not a FAST transport pass code (wrong format).' };
        if (!TF.crypto.safeEqual(sign(parsed.payloadB64), parsed.sig)) {
          return { valid: false, code: 'FORGED', title: 'Fake or altered pass', reason: 'The security signature does not match. The pass has been forged or edited.' };
        }
        let payload;
        try { payload = JSON.parse(U.b64urlDecode(parsed.payloadB64)); } catch (e) {
          return { valid: false, code: 'INVALID', title: 'Not a valid pass', reason: 'The pass data cannot be read.' };
        }
        const p = db.get('passes', payload.pid);
        if (!p || p.serial !== payload.sn || p.studentId !== payload.sid) {
          return { valid: false, code: 'UNKNOWN', title: 'Pass not on record', reason: 'No pass with this serial exists in the transport office records.' };
        }
        const st = db.get('users', p.studentId);
        const pr = app.catalog.route(p.routeId);
        const base = { pass: p, student: st ? { name: st.name, rollNo: st.loginId } : null, route: pr };
        if (p.status === 'revoked') {
          return Object.assign(base, { valid: false, code: 'REVOKED', title: 'Pass no longer valid', reason: (REVOKE_TEXT[p.revokeReason] || 'This pass was revoked.') + ' (since ' + U.fmtDateTime(p.revokedAt) + ')' });
        }
        const sem = app.catalog.settings().semesterCode;
        if (p.semester !== sem) {
          return Object.assign(base, { valid: false, code: 'EXPIRED', title: 'Pass expired', reason: 'This pass is for semester ' + p.semester + ', not the current semester (' + sem + ').' });
        }
        if (now > p.validTo) {
          return Object.assign(base, { valid: false, code: 'EXPIRED', title: 'Pass expired', reason: 'This pass expired on ' + U.fmtDate(p.validTo) + '.' });
        }
        if (now < p.validFrom) {
          return Object.assign(base, { valid: false, code: 'NOT_YET_VALID', title: 'Pass not yet valid', reason: 'This pass is valid from ' + U.fmtDateTime(p.validFrom) + '.' });
        }
        if (p.routeId !== bus.routeId) {
          return Object.assign(base, { valid: false, code: 'WRONG_ROUTE', title: 'Wrong route', reason: 'Pass is for ' + (pr ? pr.code + ' ' + pr.name : 'another route') + ', but bus ' + bus.number + ' serves ' + (busRoute ? busRoute.code + ' ' + busRoute.name : 'a different route') + '.' });
        }
        const stp = app.catalog.stop(p.routeId, p.stopId);
        return Object.assign(base, { valid: true, code: 'VALID', title: 'Valid pass', reason: 'Valid for ' + pr.code + ' ' + pr.name + (stp ? ' · pickup: ' + stp.name : '') + ' until ' + U.fmtDate(p.validTo) + '.' });
      })();
      db.tx(() => db.insert('scans', {
        id: U.uid('scn'), at: now, busId: busId || null, staffId: staffId || null, code: result.code, valid: result.valid,
        passId: result.pass ? result.pass.id : null, rollNo: result.student ? result.student.rollNo : null, reason: result.reason,
      }));
      return result;
    }

    function scans(limit) { return db.all('scans').slice(-(limit || 50)).reverse(); }

    /* ---------------------------- violations ------------------------------ */

    const VIOLATION_REASONS = {
      NO_PASS: 'No pass shown', EXPIRED: 'Expired pass', WRONG_ROUTE: 'Pass for another route',
      FORGED: 'Fake / altered pass', REVOKED: 'Revoked pass', OTHER: 'Other',
    };

    function reportViolation(input) {
      app.requireRole('staff', 'office');
      const bus = app.catalog.bus(input.busId);
      if (!bus) throw new AppError('VALIDATION', 'Choose the bus.');
      if (!VIOLATION_REASONS[input.reason]) throw new AppError('VALIDATION', 'Choose a reason.');
      const roll = app.auth.normalizeRoll(input.rollNo);
      if (roll && !app.auth.ROLL_RE.test(roll)) throw new AppError('VALIDATION', 'Roll number must look like 24K-1234 (or leave it blank).');
      const desc = String(input.description || '').trim();
      if (!roll && desc.length < 5) throw new AppError('VALIDATION', 'Without a roll number, describe the student (at least 5 characters).');
      return db.tx(() => {
        const st = roll ? db.find('users', (u) => u.role === 'student' && u.loginId === roll) : null;
        const v = db.insert('violations', {
          id: U.uid('vio'), no: 'VR-' + U.pad(db.seq('violation'), 5), at: app.now(), busId: bus.id, routeId: bus.routeId,
          staffId: app.currentUser ? app.currentUser.id : null, staffLabel: app.actorLabel(),
          rollNo: roll || null, studentId: st ? st.id : null, studentName: st ? st.name : null,
          description: desc, reason: input.reason, notes: String(input.notes || '').trim(), status: 'open',
        });
        app.audit('VIOLATION_REPORTED', { no: v.no, bus: bus.number, roll: roll || 'unknown', reason: input.reason });
        return v;
      });
    }

    function resolveViolation(id, note) {
      app.requireRole('office');
      return db.tx(() => {
        const v = db.get('violations', id);
        if (!v) throw new AppError('NOT_FOUND', 'Report not found.');
        db.update('violations', id, { status: 'resolved', resolvedAt: app.now(), resolvedBy: app.actorLabel(), resolution: String(note || '').trim() });
        app.audit('VIOLATION_RESOLVED', { no: v.no });
        return db.get('violations', id);
      });
    }

    return {
      REVOKE_TEXT, VIOLATION_REASONS, activePass, issue, revoke, updateValidity, validate, scans, makeToken, parse,
      reportViolation, resolveViolation,
    };
  };

  /* ============================ route changes ============================= */

  TF.services.changes = function (app) {
    const db = app.db;

    function quote(studentId, newRouteId, newStopId) {
      const s = app.catalog.settings();
      const enr = app.catalog.enrollment(studentId);
      if (!enr || enr.status !== 'active') throw new AppError('NOT_ACTIVE', 'You can change route only after your semester fee is paid. Before paying, simply choose a different route.');
      const to = app.catalog.route(newRouteId);
      if (!to || !to.active) throw new AppError('VALIDATION', 'Choose an available route.');
      if (!to.stops.some((x) => x.id === newStopId)) throw new AppError('VALIDATION', 'Choose a pickup stop on the new route.');
      if (enr.routeId === newRouteId && enr.stopId === newStopId) throw new AppError('NO_CHANGE', 'This is already your route and stop.');
      const now = app.now();
      if (now > U.endOfDay(s.endDate)) throw new AppError('SEMESTER_OVER', 'The semester has ended.');
      const from = app.catalog.route(enr.routeId);
      const prog = app.catalog.semesterProgress(now);
      const sameRoute = enr.routeId === newRouteId;
      const credit = Math.round((enr.feeBasis * prog.remainingDays) / prog.totalDays);
      const charge = sameRoute ? credit : Math.round((to.fee * prog.remainingDays) / prog.totalDays);
      return {
        enrollment: enr, fromRoute: from, toRoute: to, toStop: to.stops.find((x) => x.id === newStopId),
        effectiveDate: U.toYMD(now), totalDays: prog.totalDays, remainingDays: prog.remainingDays,
        oldFee: enr.feeBasis, newFee: sameRoute ? enr.feeBasis : to.fee, credit, charge, difference: charge - credit, sameRoute,
      };
    }

    function pending(studentId) {
      return db.find('routeChanges', (r) => r.studentId === studentId && r.status === 'awaiting_payment');
    }

    function cancelPendingInTx(studentId, why) {
      const old = pending(studentId);
      if (!old) return;
      const inv = db.get('invoices', old.invoiceId);
      if (inv && inv.lockedBy) throw new AppError('PAYMENT_IN_PROGRESS', 'A payment for your previous route-change request is being confirmed. Please wait.');
      if (inv && inv.status === 'open') db.update('invoices', inv.id, { status: 'void', voidReason: why });
      db.update('routeChanges', old.id, { status: 'cancelled', cancelledAt: app.now(), cancelReason: why });
    }

    function request(studentId, newRouteId, newStopId) {
      return db.tx(() => {
        const q = quote(studentId, newRouteId, newStopId);
        cancelPendingInTx(studentId, 'Replaced by a new route-change request');
        const st = db.get('users', studentId);
        const now = app.now();
        const rc = db.insert('routeChanges', {
          id: U.uid('rc'), no: 'RC-' + U.pad(db.seq('routeChange'), 5), studentId, enrollmentId: q.enrollment.id,
          semester: q.enrollment.semester, fromRouteId: q.fromRoute.id, fromStopId: q.enrollment.stopId,
          toRouteId: newRouteId, toStopId: newStopId, effectiveDate: q.effectiveDate, totalDays: q.totalDays,
          remainingDays: q.remainingDays, oldFee: q.oldFee, newFee: q.newFee, credit: q.credit, charge: q.charge,
          difference: q.difference, status: 'awaiting_payment', createdAt: now, invoiceId: null,
        });
        app.audit('ROUTE_CHANGE_REQUESTED', { no: rc.no, from: q.fromRoute.code, to: q.toRoute.code, difference: q.difference }, { id: studentId, label: st.loginId });
        if (q.difference > 0) {
          const inv = db.insert('invoices', {
            id: U.uid('inv'), no: 'INV-' + U.pad(db.seq('invoice'), 6), type: 'route_change', routeChangeId: rc.id,
            studentId, semester: rc.semester, routeId: newRouteId, stopId: newStopId,
            baseFee: q.difference, lateFee: 0, daysLate: 0, total: q.difference,
            description: 'Route change ' + q.fromRoute.code + ' → ' + q.toRoute.code + ' (' + q.remainingDays + '/' + q.totalDays + ' days)',
            createdAt: now, expiresAt: now + app.config.QUOTE_TTL_MS, status: 'open', lockedBy: null,
          });
          db.update('routeChanges', rc.id, { invoiceId: inv.id });
          return { change: db.get('routeChanges', rc.id), invoice: inv, completed: false };
        }
        const pass = complete(rc.id);
        let refund = null;
        if (q.difference < 0) {
          refund = db.insert('refundRequests', {
            id: U.uid('rq'), no: 'RQ-' + U.pad(db.seq('refundRequest'), 5), studentId, semester: rc.semester, routeChangeId: rc.id,
            amount: -q.difference, reason: 'Credit for route change ' + rc.no + ' (' + q.fromRoute.code + ' → ' + q.toRoute.code + ')',
            status: 'pending', createdAt: now,
          });
          db.update('routeChanges', rc.id, { refundRequestId: refund.id });
        }
        return { change: db.get('routeChanges', rc.id), pass, refund, completed: true };
      });
    }

    /** Switch the enrollment, revoke the old pass, issue the new one. Runs in a tx. */
    function complete(rcId) {
      return db.tx(() => {
        const rc = db.get('routeChanges', rcId);
        const enr = db.get('enrollments', rc.enrollmentId);
        const old = app.passes.activePass(rc.studentId, rc.semester);
        if (old) app.passes.revoke(old.id, 'ROUTE_CHANGED', 'Route change ' + rc.no);
        db.update('enrollments', enr.id, { routeId: rc.toRouteId, stopId: rc.toStopId, feeBasis: rc.newFee, changes: (enr.changes || 0) + 1, updatedAt: app.now() });
        const pass = app.passes.issue(enr.id);
        db.update('routeChanges', rc.id, { status: 'completed', completedAt: app.now(), oldPassId: old ? old.id : null, newPassId: pass.id });
        app.audit('ROUTE_CHANGE_COMPLETED', { no: rc.no, newPass: pass.serial });
        return pass;
      });
    }

    function cancel(studentId) {
      return db.tx(() => {
        if (!pending(studentId)) throw new AppError('NOT_FOUND', 'No pending route change.');
        cancelPendingInTx(studentId, 'Cancelled by student');
        return true;
      });
    }

    function history(studentId) {
      return db.filter('routeChanges', (r) => !studentId || r.studentId === studentId).slice().sort((a, b) => b.createdAt - a.createdAt);
    }

    return { quote, request, complete, cancel, pending, history };
  };
})();
