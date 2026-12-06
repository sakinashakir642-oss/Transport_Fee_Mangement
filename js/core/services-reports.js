/*
 * services-reports.js — dashboards, route-wise paid/unpaid lists, semester
 * collection report and defaulters list.
 */
(function () {
  'use strict';
  const TF = (globalThis.TF = globalThis.TF || {});
  TF.services = TF.services || {};
  const U = TF.util;

  TF.services.reports = function (app) {
    const db = app.db;

    function semesters() {
      const set = new Set(db.all('enrollments').map((e) => e.semester));
      set.add(app.catalog.settings().semesterCode);
      return Array.from(set).sort().reverse();
    }

    function studentStatus(enr) {
      if (!enr) return 'not_registered';
      if (enr.status === 'active') return 'paid';
      if (enr.status === 'refunded') return 'refunded';
      const inFlight = db.find('payments', (p) => p.studentId === enr.studentId && p.semester === enr.semester && app.payments.IN_FLIGHT.includes(p.status));
      return inFlight ? 'pending' : 'unpaid';
    }

    function paidAmount(studentId, semester) {
      return db.filter('payments', (p) => p.studentId === studentId && p.semester === semester && ['succeeded', 'refunded'].includes(p.status))
        .reduce((s, p) => s + p.amount - (p.refundedAmount || 0), 0);
    }

    /** Route-wise list of paid / unpaid students. */
    function roster(routeId, semester) {
      semester = semester || app.catalog.settings().semesterCode;
      const r = app.catalog.route(routeId);
      if (!r) return [];
      return db.filter('enrollments', (e) => e.routeId === routeId && e.semester === semester)
        .map((e) => {
          const st = db.get('users', e.studentId);
          const stp = r.stops.find((x) => x.id === e.stopId);
          const pass = app.passes.activePass(e.studentId, semester);
          return {
            studentId: e.studentId, rollNo: st.loginId, name: st.name, phone: st.phone || '', stop: stp ? stp.name : '—',
            status: studentStatus(e), paidAmount: paidAmount(e.studentId, semester), paidAt: e.paidAt || null,
            passSerial: pass ? pass.serial : '', routeChanges: e.changes || 0,
          };
        })
        .sort((a, b) => a.rollNo.localeCompare(b.rollNo));
    }

    /** Students with a route but no payment, after the due date (with accrued late fee). */
    function defaulters(semester) {
      const s = app.catalog.settings();
      semester = semester || s.semesterCode;
      const now = app.now();
      const current = semester === s.semesterCode;
      return db.filter('enrollments', (e) => e.semester === semester && e.status === 'unpaid')
        .map((e) => {
          const st = db.get('users', e.studentId);
          const r = app.catalog.route(e.routeId);
          const late = current ? app.catalog.lateFeeFor(r.fee, now, s) : { lateFee: 0, daysLate: 0, isLate: true };
          return {
            studentId: e.studentId, rollNo: st.loginId, name: st.name, email: st.email, phone: st.phone || '',
            route: r.code + ' ' + r.name, fee: r.fee, lateFee: late.lateFee, daysLate: late.daysLate,
            totalDue: r.fee + late.lateFee, overdue: late.isLate, status: studentStatus(e),
          };
        })
        .sort((a, b) => Number(b.overdue) - Number(a.overdue) || a.rollNo.localeCompare(b.rollNo));
    }

    /** Semester collection report. */
    function collection(semester) {
      semester = semester || app.catalog.settings().semesterCode;
      const pays = db.filter('payments', (p) => p.semester === semester);
      const ok = pays.filter((p) => ['succeeded', 'refunded'].includes(p.status));
      const sum = (arr, f) => arr.reduce((s, x) => s + f(x), 0);
      const gross = sum(ok, (p) => p.amount);
      const refunds = sum(ok, (p) => p.refundedAmount || 0);
      const dupRefunds = sum(pays.filter((p) => p.status === 'duplicate'), (p) => p.refundedAmount || 0);
      const byRoute = app.catalog.routes(true).map((r) => {
        const rp = ok.filter((p) => p.routeId === r.id);
        const enr = db.filter('enrollments', (e) => e.routeId === r.id && e.semester === semester);
        return {
          routeId: r.id, code: r.code, name: r.name, fee: r.fee,
          enrolled: enr.length, paid: enr.filter((e) => e.status === 'active').length, unpaid: enr.filter((e) => e.status === 'unpaid').length,
          collected: sum(rp, (p) => p.amount), lateFees: sum(rp, (p) => p.lateFee || 0), refunded: sum(rp, (p) => p.refundedAmount || 0),
        };
      });
      const byMethod = Object.keys(app.payments.METHOD_LABEL).map((m) => ({
        method: app.payments.METHOD_LABEL[m], count: ok.filter((p) => p.method === m).length, amount: sum(ok.filter((p) => p.method === m), (p) => p.amount),
      }));
      const dayMap = {};
      ok.forEach((p) => { const d = U.toYMD(p.confirmedAt || p.createdAt); dayMap[d] = (dayMap[d] || 0) + p.amount; });
      const byDay = Object.keys(dayMap).sort().map((d) => ({ date: d, amount: dayMap[d] }));
      return {
        semester, gross, refunds, net: gross - refunds,
        baseCollected: sum(ok.filter((p) => p.invoiceType === 'semester'), (p) => p.baseFee),
        lateFeesCollected: sum(ok, (p) => p.lateFee || 0),
        routeChangeCollected: sum(ok.filter((p) => p.invoiceType === 'route_change'), (p) => p.amount),
        payments: ok.length,
        failed: pays.filter((p) => ['failed', 'reversed'].includes(p.status)).length,
        pending: pays.filter((p) => app.payments.IN_FLIGHT.includes(p.status)).length,
        duplicates: pays.filter((p) => p.status === 'duplicate').length, duplicateRefunds: dupRefunds,
        byRoute, byMethod, byDay,
      };
    }

    function dashboard() {
      const s = app.catalog.settings();
      const c = collection(s.semesterCode);
      const enr = db.filter('enrollments', (e) => e.semester === s.semesterCode);
      const students = db.filter('users', (u) => u.role === 'student').length;
      return {
        settings: s, collection: c, students,
        enrolled: enr.length, paid: enr.filter((e) => e.status === 'active').length,
        unpaid: enr.filter((e) => e.status === 'unpaid').length,
        noRoute: students - enr.length,
        pendingPayments: db.filter('payments', (p) => app.payments.IN_FLIGHT.includes(p.status)).length,
        unverified: db.filter('payments', (p) => p.status === 'succeeded' && !p.verifiedAt).length,
        openViolations: db.filter('violations', (v) => v.status === 'open').length,
        pendingRefunds: db.filter('refundRequests', (r) => r.status === 'pending').length,
        needsReview: db.filter('payments', (p) => p.status === 'needs_review').length,
        defaulters: defaulters(s.semesterCode).filter((d) => d.overdue).length,
      };
    }

    return { semesters, roster, defaulters, collection, dashboard, studentStatus, paidAmount };
  };
})();
