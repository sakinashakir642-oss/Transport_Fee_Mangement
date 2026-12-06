/* views-office.js — transport office: dashboard, payments, refunds, students, lists, reports, setup. */
(function () {
  'use strict';
  const TF = globalThis.TF;
  const UI = TF.ui;
  const U = TF.util;
  const esc = U.esc;
  const money = U.money;

  const G_OVER = 'Overview', G_PAY = 'Fees & payments', G_STU = 'Students', G_SETUP = 'Setup', G_REP = 'Reports';

  function studentOf(app, id) { return app.db.get('users', id) || { loginId: '?', name: '?' }; }
  function pct(a, b) { return b ? Math.round((a / b) * 100) : 0; }
  function bar(a, b) { return '<div class="bar"><span style="width:' + pct(a, b) + '%"></span></div>'; }
  function qs(obj) {
    const s = Object.entries(obj).filter(([, v]) => v !== '' && v != null).map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&');
    return s ? '?' + s : '';
  }

  /* ------------------------------ dashboard ------------------------------ */
  UI.register('/o/home', {
    role: 'office', title: 'Office dashboard', nav: 'Dashboard', navGroup: G_OVER, navOrder: 1, live: true,
    render(ctx) {
      const { app } = ctx;
      const d = app.reports.dashboard();
      const s = d.settings;
      const c = d.collection;
      const recent = app.db.all('payments').slice().sort((a, b) => b.createdAt - a.createdAt).slice(0, 8);
      const alerts = [];
      if (d.needsReview) alerts.push('<div class="notice n-bad"><strong>' + d.needsReview + ' payment(s) need review</strong> (amount mismatch or failed auto-refund). <a href="#/o/payments?status=needs_review">Open</a></div>');
      if (d.pendingPayments) alerts.push('<div class="notice n-warn"><strong>' + d.pendingPayments + ' payment(s) awaiting bank confirmation.</strong> They are reconciled automatically every 15 s. <a href="#/o/payments?status=pending_confirmation">View</a></div>');
      return '<div class="page-head"><div><h1>Transport office</h1><p>' + esc(s.semesterName) + ' (' + esc(s.semesterCode) + ') · due date ' + U.fmtDate(s.dueDate) + ' · ' + esc(app.catalog.describeLateRule()) + '</p></div>'
        + '<div class="actions"><a class="btn btn-sec" href="#/o/reports">Semester report</a><a class="btn btn-sec" href="#/o/roster">Route lists</a></div></div>'
        + alerts.join('')
        + '<div class="grid grid-4 mb">'
        + '<a class="stat ok" href="#/o/reports"><div class="label">Net collected</div><div class="value">' + money(c.net) + '</div><div class="sub">' + c.payments + ' payments · late fees ' + money(c.lateFeesCollected) + '</div></a>'
        + '<a class="stat" href="#/o/students?status=paid"><div class="label">Students paid</div><div class="value">' + d.paid + ' / ' + d.enrolled + '</div><div class="sub">' + pct(d.paid, d.enrolled) + '% of students with a route</div></a>'
        + '<a class="stat warn" href="#/o/students?status=unpaid"><div class="label">Unpaid</div><div class="value">' + d.unpaid + '</div><div class="sub">' + d.noRoute + ' registered without a route</div></a>'
        + '<a class="stat bad" href="#/o/reports"><div class="label">Defaulters (overdue)</div><div class="value">' + d.defaulters + '</div><div class="sub">past due date ' + U.fmtDate(s.dueDate) + '</div></a>'
        + '<a class="stat" href="#/o/payments?status=pending_confirmation"><div class="label">Awaiting confirmation</div><div class="value">' + d.pendingPayments + '</div><div class="sub">payment service timeouts</div></a>'
        + '<a class="stat" href="#/o/payments?verified=no"><div class="label">Not yet verified</div><div class="value">' + d.unverified + '</div><div class="sub">paid, not checked against gateway</div></a>'
        + '<a class="stat" href="#/o/refunds"><div class="label">Refund requests</div><div class="value">' + d.pendingRefunds + '</div><div class="sub">credits from route changes</div></a>'
        + '<a class="stat" href="#/o/violations"><div class="label">Open rider reports</div><div class="value">' + d.openViolations + '</div><div class="sub">from bus staff</div></a>'
        + '</div><div class="split"><div class="card"><div class="card-head"><h2>Routes</h2><a class="small" href="#/o/routes">Manage</a></div>'
        + UI.table([
          { label: 'Route', html: (r) => '<a href="#/o/roster?route=' + r.routeId + '">' + esc(r.code + ' · ' + r.name) + '</a>' },
          { label: 'Fee', num: true, html: (r) => money(r.fee) },
          { label: 'Paid / enrolled', html: (r) => r.paid + ' / ' + r.enrolled + bar(r.paid, r.enrolled) },
          { label: 'Collected', num: true, html: (r) => money(r.collected) },
        ], c.byRoute)
        + '</div><div class="card"><div class="card-head"><h2>Latest payments</h2><a class="small" href="#/o/payments">All</a></div>'
        + UI.table([
          { label: 'When', html: (p) => '<span class="small">' + U.fmtDateTime(p.createdAt) + '</span>' },
          { label: 'Student', html: (p) => esc(studentOf(app, p.studentId).loginId) },
          { label: 'Amount', num: true, html: (p) => money(p.amount) },
          { label: 'Status', html: (p) => UI.badge(p.status) },
        ], recent, 'No payments yet.') + '</div></div>';
    },
  });

  /* ------------------------------- payments ------------------------------ */
  function paymentDetails(app, p) {
    const st = studentOf(app, p.studentId);
    const inv = app.db.get('invoices', p.invoiceId) || {};
    return '<dl class="kv small"><dt>Payment</dt><dd>' + esc(p.no) + ' ' + UI.badge(p.status) + '</dd><dt>Student</dt><dd>' + esc(st.name + ' (' + st.loginId + ')') + '</dd>'
      + '<dt>Invoice</dt><dd>' + esc(inv.no || '') + ' · ' + esc(p.invoiceType === 'route_change' ? 'Route change' : 'Semester fee') + ' · ' + esc(p.semester) + '</dd>'
      + '<dt>Route</dt><dd>' + esc(UI.routeLabel(p.routeId)) + '</dd><dt>Amount</dt><dd>' + money(p.amount) + ' (fee ' + money(p.baseFee) + ' + late ' + money(p.lateFee) + ')</dd>'
      + '<dt>Method</dt><dd>' + esc(p.methodLabel + ' · ' + p.payerRef) + '</dd><dt>Idempotency key</dt><dd class="mono">' + esc(p.idempotencyKey) + '</dd>'
      + '<dt>Gateway charge</dt><dd class="mono">' + esc(p.chargeId || '—') + '</dd><dt>Sandbox behaviour</dt><dd>' + esc(TF.MockGateway.SCENARIOS[p.scenario] || p.scenario) + '</dd>'
      + '<dt>Refunded</dt><dd>' + money(p.refundedAmount || 0) + '</dd><dt>Verified</dt><dd>' + (p.verifiedAt ? '✓ ' + U.fmtDateTime(p.verifiedAt) + ' by ' + esc(p.verifiedBy) : p.verifyIssue ? '<span class="fail-mark">' + esc(p.verifyIssue) + '</span>' : 'Not yet') + '</dd></dl>'
      + '<h3 class="mt">Timeline</h3><ul class="timeline">' + (p.history || []).map((h) => '<li><strong>' + esc(app.payments.STATUS_LABEL[h.status] || h.status) + '</strong> · <span class="muted">' + U.fmtDateTime(h.at) + '</span><br>' + esc(h.note) + '</li>').join('') + '</ul>';
  }

  function openRefundModal(app, studentId) {
    const s = app.catalog.settings();
    const st = studentOf(app, studentId);
    const parts = app.payments.refundable(studentId, s.semesterCode);
    const total = parts.reduce((a, x) => a + x.left, 0);
    const prog = app.catalog.semesterProgress();
    const prorated = Math.round((total * prog.remainingDays) / prog.totalDays);
    UI.modal({
      title: 'Cancel transport & refund',
      body: '<form novalidate><div class="form-error" role="alert"></div><p><strong>' + esc(st.name) + '</strong> (' + esc(st.loginId) + ') — refundable balance this semester: <strong>' + money(total) + '</strong>.</p>'
        + '<p class="small muted">Suggested pro-rata refund for ' + prog.remainingDays + ' of ' + prog.totalDays + ' remaining days: <strong>' + money(prorated) + '</strong>. The student\'s pass is revoked immediately.</p>'
        + '<div class="field"><label for="ra">Refund amount (Rs)</label><input id="ra" name="amount" type="number" min="1" max="' + total + '" value="' + prorated + '"></div>'
        + '<div class="field"><label for="rr">Reason</label><input id="rr" name="reason" placeholder="e.g. Student withdrew from transport"></div>'
        + '<div class="actions"><button class="btn btn-danger" type="submit">Refund &amp; revoke pass</button><button class="btn btn-sec" type="button" data-close>Cancel</button></div></form>',
      async onSubmit(data, form, close) {
        await app.payments.refundEnrollment(studentId, Number(data.amount), data.reason);
        close();
        UI.toast('Refunded ' + money(Number(data.amount)) + ' and revoked the pass.', 'ok');
        UI.refresh(true);
      },
    });
  }

  UI.register('/o/payments', {
    role: 'office', title: 'Payments', nav: 'Payments & verification', navGroup: G_PAY, navOrder: 10, live: true,
    navBadge: (app) => app.db.filter('payments', (p) => app.payments.IN_FLIGHT.includes(p.status) || p.status === 'needs_review').length,
    render(ctx) {
      const { app, query } = ctx;
      const term = (query.q || '').trim().toLowerCase();
      let rows = app.db.all('payments').slice().sort((a, b) => b.createdAt - a.createdAt);
      if (query.status) rows = rows.filter((p) => p.status === query.status);
      if (query.route) rows = rows.filter((p) => p.routeId === query.route);
      if (query.verified === 'no') rows = rows.filter((p) => p.status === 'succeeded' && !p.verifiedAt);
      if (term) rows = rows.filter((p) => { const st = studentOf(app, p.studentId); return (p.no + ' ' + st.loginId + ' ' + st.name).toLowerCase().includes(term); });
      const statuses = Object.keys(app.payments.STATUS_LABEL);
      return '<div class="page-head"><div><h1>Payments &amp; verification</h1><p>Every payment attempt. "Verify" checks a paid payment against the payment service\'s own records.</p></div>'
        + '<div class="actions"><button class="btn" data-act="verify-all">Verify all paid</button><button class="btn btn-sec" data-act="reconcile">Reconcile pending now</button><button class="btn btn-sec" data-act="csv">Export CSV</button></div></div>'
        + '<div class="card mb"><form class="inline-form" data-form="filter"><div class="field"><label for="fq">Search</label><input id="fq" name="q" type="search" placeholder="Roll no., name or PAY-…" value="' + esc(query.q || '') + '"></div>'
        + '<div class="field"><label for="fs">Status</label><select id="fs" name="status"><option value="">All</option>' + statuses.map((s) => '<option value="' + s + '"' + (query.status === s ? ' selected' : '') + '>' + esc(app.payments.STATUS_LABEL[s]) + '</option>').join('') + '</select></div>'
        + '<div class="field"><label for="fr">Route</label><select id="fr" name="route"><option value="">All</option>' + app.catalog.routes(true).map((r) => '<option value="' + r.id + '"' + (query.route === r.id ? ' selected' : '') + '>' + esc(r.code) + '</option>').join('') + '</select></div>'
        + '<div class="field"><label for="fv">Verification</label><select id="fv" name="verified"><option value="">Any</option><option value="no"' + (query.verified === 'no' ? ' selected' : '') + '>Not verified</option></select></div>'
        + '<button class="btn btn-sec" type="submit">Filter</button><a class="btn btn-ghost" href="#/o/payments">Clear</a></form></div>'
        + '<div class="card">' + UI.table([
          { label: 'Date', html: (p) => '<span class="small">' + U.fmtDateTime(p.createdAt) + '</span>' },
          { label: 'Payment', html: (p) => '<a href="#" data-act="details" data-id="' + p.id + '">' + esc(p.no) + '</a>' },
          { label: 'Student', html: (p) => { const st = studentOf(app, p.studentId); return esc(st.loginId) + '<br><span class="small muted">' + esc(st.name) + '</span>'; } },
          { label: 'Route', html: (p) => esc((app.catalog.route(p.routeId) || {}).code || '') },
          { label: 'Type', html: (p) => p.invoiceType === 'route_change' ? 'Route change' : 'Semester' },
          { label: 'Method', html: (p) => '<span class="small">' + esc(p.payerRef) + '</span>' },
          { label: 'Amount', num: true, html: (p) => money(p.amount) + (p.refundedAmount ? '<br><span class="small muted">−' + money(p.refundedAmount) + ' refunded</span>' : '') },
          { label: 'Status', html: (p) => UI.badge(p.status) },
          { label: 'Verified', html: (p) => p.verifiedAt ? '<span class="pass-mark" title="' + esc(U.fmtDateTime(p.verifiedAt)) + '">✓</span>' : p.verifyIssue ? '<span class="fail-mark" title="' + esc(p.verifyIssue) + '">✗</span>' : '—' },
          { label: '', html: (p) => {
            const b = [];
            if (p.status === 'succeeded') b.push('<button class="btn btn-sm btn-sec" data-act="verify" data-id="' + p.id + '">Verify</button>');
            if (app.payments.IN_FLIGHT.includes(p.status)) b.push('<button class="btn btn-sm btn-sec" data-act="check" data-id="' + p.id + '">Check status</button>');
            const enr = app.catalog.enrollment(p.studentId, p.semester);
            if (p.status === 'succeeded' && enr && enr.status === 'active' && p.semester === app.catalog.settings().semesterCode) b.push('<button class="btn btn-sm btn-danger" data-act="refund" data-student="' + p.studentId + '">Refund</button>');
            return '<div class="actions">' + b.join('') + '</div>';
          } },
        ], rows, 'No payments match.') + '</div>';
    },
    forms: { filter(data) { UI.go('/o/payments' + qs(data)); } },
    actions: {
      details(el, ctx) { const p = ctx.app.payments.get(el.dataset.id); UI.modal({ title: 'Payment ' + p.no, body: paymentDetails(ctx.app, p), wide: true }); },
      async verify(el, ctx) {
        const r = await ctx.app.payments.verify(el.dataset.id);
        UI.toast(r.ok ? 'Verified: gateway shows ' + r.gateway.status + ' for the same amount.' : 'Mismatch: gateway shows ' + r.gateway.status, r.ok ? 'ok' : 'error');
        UI.refresh(true);
      },
      async 'verify-all'(el, ctx) {
        const r = await ctx.app.payments.verifyAll();
        UI.toast('Verified ' + r.ok + ' payment(s)' + (r.bad ? ', ' + r.bad + ' mismatch(es)' : '') + '.', r.bad ? 'error' : 'ok');
        UI.refresh(true);
      },
      async check(el, ctx) {
        const p = await ctx.app.payments.reconcile(el.dataset.id);
        UI.toast(p.no + ': ' + ctx.app.payments.STATUS_LABEL[p.status], 'ok');
        UI.refresh(true);
      },
      async reconcile(el, ctx) {
        const r = await ctx.app.payments.reconcileStale(true);
        UI.toast('Checked ' + r.checked + ' pending payment(s); ' + r.changed + ' updated.', 'ok');
        UI.refresh(true);
      },
      refund(el, ctx) { openRefundModal(ctx.app, el.dataset.student); },
      csv(el, ctx) {
        const app = ctx.app;
        const rows = app.db.all('payments').slice().sort((a, b) => a.createdAt - b.createdAt);
        UI.download('payments.csv', U.toCSV(rows, [
          { label: 'Payment', value: 'no' }, { label: 'Date', value: (p) => U.fmtDateTime(p.createdAt) }, { label: 'Roll no', value: (p) => studentOf(app, p.studentId).loginId },
          { label: 'Name', value: (p) => studentOf(app, p.studentId).name }, { label: 'Semester', value: 'semester' }, { label: 'Route', value: (p) => (app.catalog.route(p.routeId) || {}).code },
          { label: 'Type', value: 'invoiceType' }, { label: 'Method', value: 'methodLabel' }, { label: 'Base fee', value: 'baseFee' }, { label: 'Late fee', value: 'lateFee' },
          { label: 'Amount', value: 'amount' }, { label: 'Refunded', value: (p) => p.refundedAmount || 0 }, { label: 'Status', value: 'status' },
          { label: 'Gateway charge', value: 'chargeId' }, { label: 'Verified', value: (p) => (p.verifiedAt ? 'yes' : 'no') },
        ]));
      },
    },
  });

  /* ------------------------------- refunds ------------------------------- */
  UI.register('/o/refunds', {
    role: 'office', title: 'Refunds', nav: 'Refunds', navGroup: G_PAY, navOrder: 11, live: true,
    navBadge: (app) => app.db.filter('refundRequests', (r) => r.status === 'pending').length,
    render(ctx) {
      const { app } = ctx;
      const reqs = app.db.all('refundRequests').slice().sort((a, b) => b.createdAt - a.createdAt);
      const recs = app.db.all('refundRecords').slice().sort((a, b) => b.at - a.at);
      return '<div class="page-head"><div><h1>Refunds</h1><p>Credits from moves to a cheaper route wait here until paid back through the payment service. To cancel a student\'s transport, use <a href="#/o/payments">Payments → Refund</a>.</p></div></div>'
        + '<div class="card"><h2>Refund requests</h2>' + UI.table([
          { label: 'Request', html: (r) => esc(r.no) }, { label: 'Date', html: (r) => U.fmtDate(r.createdAt) },
          { label: 'Student', html: (r) => { const st = studentOf(app, r.studentId); return esc(st.loginId + ' · ' + st.name); } },
          { label: 'Reason', html: (r) => esc(r.reason) }, { label: 'Amount', num: true, html: (r) => money(r.amount) },
          { label: 'Status', html: (r) => UI.badge(r.status) },
          { label: '', html: (r) => r.status === 'pending' ? '<button class="btn btn-sm" data-act="process" data-id="' + r.id + '">Refund now</button>' : r.processedAt ? '<span class="small muted">' + U.fmtDateTime(r.processedAt) + '</span>' : '' },
        ], reqs, 'No refund requests.') + '</div>'
        + '<div class="card"><h2>Refunds paid</h2>' + UI.table([
          { label: 'Date', html: (r) => U.fmtDateTime(r.at) }, { label: 'Student', html: (r) => esc(studentOf(app, r.studentId).loginId) },
          { label: 'Kind', html: (r) => r.kind === 'credit' ? 'Route-change credit' : 'Transport cancelled' }, { label: 'Reason', html: (r) => esc(r.reason) },
          { label: 'By', html: (r) => esc(r.by) }, { label: 'Amount', num: true, html: (r) => money(r.amount) },
        ], recs, 'No refunds paid yet.') + '</div>';
    },
    actions: {
      async process(el, ctx) {
        const r = await ctx.app.payments.processRefundRequest(el.dataset.id);
        UI.toast('Refunded ' + money(r.amount) + ' to the student.', 'ok');
        UI.refresh(true);
      },
    },
  });

  /* ------------------------------- students ------------------------------ */
  UI.register('/o/students', {
    role: 'office', title: 'Students', nav: 'Students', navGroup: G_STU, navOrder: 20, live: true,
    render(ctx) {
      const { app, query } = ctx;
      const sem = app.catalog.settings().semesterCode;
      const term = (query.q || '').toLowerCase().trim();
      let rows = app.auth.students().map((u) => {
        const e = app.catalog.enrollment(u.id, sem);
        const pass = app.passes.activePass(u.id, sem);
        return { u, e, status: app.reports.studentStatus(e), paid: app.reports.paidAmount(u.id, sem), pass };
      }).sort((a, b) => a.u.loginId.localeCompare(b.u.loginId));
      if (query.status) rows = rows.filter((r) => r.status === query.status);
      if (term) rows = rows.filter((r) => (r.u.loginId + ' ' + r.u.name + ' ' + r.u.email).toLowerCase().includes(term));
      const opts = [['', 'All'], ['paid', 'Paid'], ['unpaid', 'Unpaid'], ['pending', 'Awaiting confirmation'], ['refunded', 'Refunded'], ['not_registered', 'No route']];
      return '<div class="page-head"><div><h1>Students</h1><p>' + rows.length + ' student(s) · semester ' + esc(sem) + '</p></div></div>'
        + '<div class="card mb"><form class="inline-form" data-form="filter"><div class="field"><label for="sq">Search</label><input id="sq" name="q" type="search" value="' + esc(query.q || '') + '" placeholder="Roll no., name, email"></div>'
        + '<div class="field"><label for="ss">Status</label><select id="ss" name="status">' + opts.map(([v, l]) => '<option value="' + v + '"' + ((query.status || '') === v ? ' selected' : '') + '>' + l + '</option>').join('') + '</select></div>'
        + '<button class="btn btn-sec" type="submit">Filter</button></form></div>'
        + '<div class="card">' + UI.table([
          { label: 'Roll no.', html: (r) => '<a href="#" data-act="view" data-id="' + r.u.id + '">' + esc(r.u.loginId) + '</a>' },
          { label: 'Name', html: (r) => esc(r.u.name) }, { label: 'Route', html: (r) => r.e ? esc(UI.routeLabel(r.e.routeId)) : '—' },
          { label: 'Stop', html: (r) => r.e ? esc((app.catalog.stop(r.e.routeId, r.e.stopId) || {}).name || '') : '—' },
          { label: 'Status', html: (r) => UI.badge(r.status) }, { label: 'Paid', num: true, html: (r) => r.paid ? money(r.paid) : '—' },
          { label: 'Pass', html: (r) => r.pass ? '<span class="mono small">' + esc(r.pass.serial) + '</span>' : '—' },
        ], rows, 'No students match.') + '</div>';
    },
    forms: { filter(data) { UI.go('/o/students' + qs(data)); } },
    actions: {
      view(el, ctx) {
        const app = ctx.app;
        const u = app.auth.getUser(el.dataset.id);
        const pays = app.payments.forStudent(u.id);
        const passes = app.db.filter('passes', (p) => p.studentId === u.id);
        const vios = app.db.filter('violations', (v) => v.studentId === u.id);
        const changes = app.changes.history(u.id);
        UI.modal({
          title: u.name + ' (' + u.loginId + ')', wide: true,
          body: '<dl class="kv small"><dt>Email</dt><dd>' + esc(u.email) + '</dd><dt>Mobile</dt><dd>' + esc(u.phone || '—') + '</dd><dt>Registered</dt><dd>' + U.fmtDate(u.createdAt) + '</dd></dl>'
            + '<h3 class="mt">Payments</h3>' + UI.table([{ label: 'Payment', html: (p) => esc(p.no) }, { label: 'Date', html: (p) => U.fmtDate(p.createdAt) }, { label: 'Amount', num: true, html: (p) => money(p.amount) }, { label: 'Status', html: (p) => UI.badge(p.status) }], pays, 'None')
            + '<h3 class="mt">Passes</h3>' + UI.table([{ label: 'Serial', html: (p) => esc(p.serial) }, { label: 'Route', html: (p) => esc(UI.routeLabel(p.routeId)) }, { label: 'Status', html: (p) => UI.badge(p.status) }, { label: 'Note', html: (p) => esc(p.revokeNote || '') }], passes, 'None')
            + '<h3 class="mt">Route changes</h3>' + UI.table([{ label: 'No.', html: (r) => esc(r.no) }, { label: 'From → To', html: (r) => esc(UI.routeLabel(r.fromRouteId) + ' → ' + UI.routeLabel(r.toRouteId)) }, { label: 'Difference', num: true, html: (r) => money(r.difference) }, { label: 'Status', html: (r) => UI.badge(r.status) }], changes, 'None')
            + '<h3 class="mt">Rider reports</h3>' + UI.table([{ label: 'Report', html: (v) => esc(v.no) }, { label: 'Date', html: (v) => U.fmtDate(v.at) }, { label: 'Reason', html: (v) => esc(app.passes.VIOLATION_REASONS[v.reason]) }, { label: 'Status', html: (v) => UI.badge(v.status) }], vios, 'None'),
        });
      },
    },
  });

  /* ------------------------------- roster -------------------------------- */
  UI.register('/o/roster', {
    role: 'office', title: 'Route lists', nav: 'Route-wise paid / unpaid', navGroup: G_STU, navOrder: 21, live: true,
    render(ctx) {
      const { app, query } = ctx;
      const routes = app.catalog.routes(true);
      const routeId = query.route || (routes[0] && routes[0].id);
      const sem = query.sem || app.catalog.settings().semesterCode;
      const rows = app.reports.roster(routeId, sem);
      const filtered = query.status ? rows.filter((r) => r.status === query.status) : rows;
      const n = (s) => rows.filter((r) => r.status === s).length;
      const r = app.catalog.route(routeId);
      return '<div class="page-head"><div><h1>Route-wise list</h1><p>Who on each route has paid. Bus staff and coordinators can print this.</p></div><div class="actions no-print"><button class="btn btn-sec" data-act="csv">Export CSV</button><button class="btn btn-sec" data-act="print">Print</button></div></div>'
        + '<div class="card mb no-print"><form class="inline-form" data-form="filter">'
        + '<div class="field"><label for="rr">Route</label><select id="rr" name="route">' + routes.map((x) => '<option value="' + x.id + '"' + (x.id === routeId ? ' selected' : '') + '>' + esc(x.code + ' · ' + x.name) + '</option>').join('') + '</select></div>'
        + '<div class="field"><label for="rs">Semester</label><select id="rs" name="sem">' + app.reports.semesters().map((s) => '<option' + (s === sem ? ' selected' : '') + '>' + esc(s) + '</option>').join('') + '</select></div>'
        + '<div class="field"><label for="rst">Show</label><select id="rst" name="status"><option value="">Everyone</option><option value="paid"' + (query.status === 'paid' ? ' selected' : '') + '>Paid</option><option value="unpaid"' + (query.status === 'unpaid' ? ' selected' : '') + '>Unpaid</option><option value="pending"' + (query.status === 'pending' ? ' selected' : '') + '>Awaiting confirmation</option></select></div>'
        + '<button class="btn btn-sec" type="submit">Show</button></form></div>'
        + '<h2>' + esc(r ? r.code + ' · ' + r.name : '') + ' — ' + esc(sem) + '</h2>'
        + '<div class="grid grid-4 mb"><div class="stat"><div class="label">Students</div><div class="value">' + rows.length + '</div></div><div class="stat ok"><div class="label">Paid</div><div class="value">' + n('paid') + '</div></div><div class="stat bad"><div class="label">Unpaid</div><div class="value">' + n('unpaid') + '</div></div><div class="stat warn"><div class="label">Pending / refunded</div><div class="value">' + (n('pending') + n('refunded')) + '</div></div></div>'
        + '<div class="card">' + UI.table([
          { label: 'Roll no.', html: (x) => esc(x.rollNo) }, { label: 'Name', html: (x) => esc(x.name) }, { label: 'Pickup stop', html: (x) => esc(x.stop) },
          { label: 'Status', html: (x) => UI.badge(x.status) }, { label: 'Paid', num: true, html: (x) => x.paidAmount ? money(x.paidAmount) : '—' },
          { label: 'Paid on', html: (x) => x.paidAt ? U.fmtDate(x.paidAt) : '—' }, { label: 'Pass', html: (x) => '<span class="mono small">' + esc(x.passSerial || '—') + '</span>' },
        ], filtered, 'No students on this route.') + '</div>';
    },
    forms: { filter(data) { UI.go('/o/roster' + qs(data)); } },
    actions: {
      print() { window.print(); },
      csv(el, ctx) {
        const q = ctx.query;
        const routeId = q.route || ctx.app.catalog.routes(true)[0].id;
        const r = ctx.app.catalog.route(routeId);
        UI.download('route-' + r.code + '.csv', U.toCSV(ctx.app.reports.roster(routeId, q.sem), [
          { label: 'Roll no', value: 'rollNo' }, { label: 'Name', value: 'name' }, { label: 'Phone', value: 'phone' }, { label: 'Stop', value: 'stop' },
          { label: 'Status', value: 'status' }, { label: 'Paid amount', value: 'paidAmount' }, { label: 'Pass serial', value: 'passSerial' },
        ]));
      },
    },
  });

  /* ------------------------------- reports ------------------------------- */
  UI.register('/o/reports', {
    role: 'office', title: 'Semester report', nav: 'Semester reports', navGroup: G_REP, navOrder: 40, live: true,
    render(ctx) {
      const { app, query } = ctx;
      const sem = query.sem || app.catalog.settings().semesterCode;
      const c = app.reports.collection(sem);
      const d = app.reports.defaulters(sem);
      const overdue = d.filter((x) => x.overdue);
      const maxDay = Math.max(1, ...c.byDay.map((x) => x.amount));
      const tot = (k) => c.byRoute.reduce((s, r) => s + r[k], 0);
      return '<div class="page-head"><div><h1>Semester report — ' + esc(sem) + '</h1><p>Generated ' + U.fmtDateTime(app.now()) + '</p></div>'
        + '<div class="actions no-print"><form class="inline-form" data-form="sem"><select name="sem" aria-label="Semester">' + app.reports.semesters().map((s) => '<option' + (s === sem ? ' selected' : '') + '>' + esc(s) + '</option>').join('') + '</select><button class="btn btn-sec" type="submit">Show</button></form>'
        + '<button class="btn btn-sec" data-act="csv-col">Collection CSV</button><button class="btn btn-sec" data-act="csv-def">Defaulters CSV</button><button class="btn" data-act="print">Print</button></div></div>'
        + '<div class="grid grid-4 mb">'
        + '<div class="stat ok"><div class="label">Net collection</div><div class="value">' + money(c.net) + '</div><div class="sub">gross ' + money(c.gross) + ' − refunds ' + money(c.refunds) + '</div></div>'
        + '<div class="stat"><div class="label">Semester fees</div><div class="value">' + money(c.baseCollected) + '</div><div class="sub">' + c.payments + ' successful payments</div></div>'
        + '<div class="stat warn"><div class="label">Late fees</div><div class="value">' + money(c.lateFeesCollected) + '</div><div class="sub">route-change top-ups ' + money(c.routeChangeCollected) + '</div></div>'
        + '<div class="stat bad"><div class="label">Defaulters</div><div class="value">' + overdue.length + '</div><div class="sub">' + money(overdue.reduce((s, x) => s + x.totalDue, 0)) + ' outstanding</div></div></div>'
        + '<div class="card"><h2>Collection by route</h2>' + UI.table([
          { label: 'Route', html: (r) => esc(r.code + ' · ' + r.name) }, { label: 'Fee now', num: true, html: (r) => money(r.fee) },
          { label: 'Enrolled', num: true, html: (r) => String(r.enrolled) }, { label: 'Paid', num: true, html: (r) => String(r.paid) }, { label: 'Unpaid', num: true, html: (r) => String(r.unpaid) },
          { label: 'Collected', num: true, html: (r) => money(r.collected) }, { label: 'of which late fees', num: true, html: (r) => money(r.lateFees) }, { label: 'Refunded', num: true, html: (r) => money(r.refunded) },
        ], c.byRoute, 'No routes.', '<tfoot><tr><td>Total</td><td></td><td class="num">' + tot('enrolled') + '</td><td class="num">' + tot('paid') + '</td><td class="num">' + tot('unpaid') + '</td><td class="num">' + money(tot('collected')) + '</td><td class="num">' + money(tot('lateFees')) + '</td><td class="num">' + money(tot('refunded')) + '</td></tr></tfoot>') + '</div>'
        + '<div class="grid grid-2 mt"><div class="card"><h2>By payment method</h2>' + UI.table([
          { label: 'Method', html: (m) => esc(m.method) }, { label: 'Payments', num: true, html: (m) => String(m.count) }, { label: 'Amount', num: true, html: (m) => money(m.amount) },
        ], c.byMethod) + '<p class="small muted mt">Failed / reversed attempts: ' + c.failed + ' · awaiting confirmation: ' + c.pending + ' · duplicates auto-refunded: ' + c.duplicates + ' (' + money(c.duplicateRefunds) + ')</p></div>'
        + '<div class="card"><h2>Collection by day</h2>' + (c.byDay.length ? '<div class="vbars">' + c.byDay.map((x) => '<div class="vb" style="height:' + Math.max(2, Math.round((x.amount / maxDay) * 100)) + '%" title="' + esc(U.fmtDate(x.date) + ': ' + money(x.amount)) + '"></div>').join('') + '</div><div class="vlabels">' + c.byDay.map((x) => '<span>' + esc(x.date.slice(8)) + '</span>').join('') + '</div><p class="small muted mt-s">Hover a bar for the date and amount.</p>' : '<p class="empty">No payments yet.</p>') + '</div></div>'
        + '<div class="card mt" id="defaulters"><h2>Defaulters</h2><p class="small muted">Students who chose a route but have not paid. Overdue ones are past the due date; the late fee shown is what they would pay today.</p>' + UI.table([
          { label: 'Roll no.', html: (x) => esc(x.rollNo) }, { label: 'Name', html: (x) => esc(x.name) }, { label: 'Route', html: (x) => esc(x.route) },
          { label: 'Contact', html: (x) => '<span class="small">' + esc(x.email) + '<br>' + esc(x.phone) + '</span>' },
          { label: 'Status', html: (x) => x.overdue ? UI.badge('unpaid', 'Overdue ' + x.daysLate + ' d') : UI.badge(x.status === 'pending' ? 'pending' : 'open', x.status === 'pending' ? 'Awaiting confirmation' : 'Not yet due') },
          { label: 'Fee', num: true, html: (x) => money(x.fee) }, { label: 'Late fee', num: true, html: (x) => money(x.lateFee) }, { label: 'Total due', num: true, html: (x) => money(x.totalDue) },
        ], d, 'No unpaid students. 🎉') + '</div>';
    },
    forms: { sem(data) { UI.go('/o/reports' + qs(data)); } },
    actions: {
      print() { window.print(); },
      'csv-col'(el, ctx) {
        const c = ctx.app.reports.collection(ctx.query.sem);
        UI.download('collection-' + c.semester + '.csv', U.toCSV(c.byRoute, [
          { label: 'Route', value: 'code' }, { label: 'Name', value: 'name' }, { label: 'Fee', value: 'fee' }, { label: 'Enrolled', value: 'enrolled' },
          { label: 'Paid', value: 'paid' }, { label: 'Unpaid', value: 'unpaid' }, { label: 'Collected', value: 'collected' }, { label: 'Late fees', value: 'lateFees' }, { label: 'Refunded', value: 'refunded' },
        ]));
      },
      'csv-def'(el, ctx) {
        UI.download('defaulters.csv', U.toCSV(ctx.app.reports.defaulters(ctx.query.sem), [
          { label: 'Roll no', value: 'rollNo' }, { label: 'Name', value: 'name' }, { label: 'Email', value: 'email' }, { label: 'Phone', value: 'phone' }, { label: 'Route', value: 'route' },
          { label: 'Overdue', value: (x) => (x.overdue ? 'yes' : 'no') }, { label: 'Days late', value: 'daysLate' }, { label: 'Fee', value: 'fee' }, { label: 'Late fee', value: 'lateFee' }, { label: 'Total due', value: 'totalDue' },
        ]));
      },
    },
  });

  /* -------------------------------- routes ------------------------------- */
  function routeForm(r) {
    r = r || { active: true };
    return '<form novalidate><div class="form-error" role="alert"></div><div class="row">'
      + '<div class="field"><label for="rc">Route code</label><input id="rc" name="code" value="' + esc(r.code || '') + '" placeholder="R6"></div>'
      + '<div class="field"><label for="rf">Fee per semester (Rs)</label><input id="rf" name="fee" type="number" min="0" step="1" value="' + esc(r.fee == null ? '' : r.fee) + '"></div></div>'
      + '<div class="field"><label for="rn">Route name</label><input id="rn" name="name" value="' + esc(r.name || '') + '" placeholder="e.g. Korangi / Landhi"></div>'
      + '<div class="field"><label for="rd">Description</label><input id="rd" name="description" value="' + esc(r.description || '') + '" placeholder="Via …"></div>'
      + '<label class="checkline mb"><input type="checkbox" name="active"' + (r.active ? ' checked' : '') + '> Route is offered to students</label>'
      + (r.id ? '<div class="notice n-info small">Changing the fee does not affect students who already paid or who are in the middle of paying (their amount is locked for 15 minutes). New quotes use the new fee.</div>' : '')
      + '<div class="actions"><button class="btn" type="submit">Save route</button><button class="btn btn-sec" type="button" data-close>Cancel</button></div></form>';
  }

  function busForm(app, b) {
    b = b || { capacity: 50 };
    return '<form novalidate><div class="form-error" role="alert"></div><div class="row">'
      + '<div class="field"><label for="bn">Bus number</label><input id="bn" name="number" value="' + esc(b.number || '') + '" placeholder="B-07"></div>'
      + '<div class="field"><label for="bc">Seats</label><input id="bc" name="capacity" type="number" min="10" max="120" value="' + esc(b.capacity) + '"></div></div>'
      + '<div class="field"><label for="br">Serves route</label><select id="br" name="routeId">' + app.catalog.routes(true).map((r) => '<option value="' + r.id + '"' + (r.id === b.routeId ? ' selected' : '') + '>' + esc(r.code + ' · ' + r.name) + '</option>').join('') + '</select></div>'
      + '<div class="field"><label for="bd">Driver</label><input id="bd" name="driver" value="' + esc(b.driver || '') + '"></div>'
      + '<div class="actions"><button class="btn" type="submit">Save bus</button><button class="btn btn-sec" type="button" data-close>Cancel</button></div></form>';
  }

  UI.register('/o/routes', {
    role: 'office', title: 'Routes & buses', nav: 'Routes, stops & fees', navGroup: G_SETUP, navOrder: 30,
    render(ctx) {
      const { app } = ctx;
      const sem = app.catalog.settings().semesterCode;
      const routes = app.catalog.routes(true);
      const buses = app.catalog.buses();
      return '<div class="page-head"><div><h1>Routes, stops &amp; fees</h1><p>Add or edit routes, their pickup stops and semester fees, and the buses serving them.</p></div><div class="actions"><button class="btn" data-act="add-route">Add route</button><button class="btn btn-sec" data-act="add-bus">Add bus</button></div></div>'
        + '<div class="card">' + UI.table([
          { label: 'Route', html: (r) => '<a href="#/o/routes/' + r.id + '">' + esc(r.code + ' · ' + r.name) + '</a><br><span class="small muted">' + esc(r.description || '') + '</span>' },
          { label: 'Fee', num: true, html: (r) => money(r.fee) }, { label: 'Stops', num: true, html: (r) => String(r.stops.length) },
          { label: 'Buses', html: (r) => esc(buses.filter((b) => b.routeId === r.id).map((b) => b.number).join(', ') || '—') },
          { label: 'Students', num: true, html: (r) => String(app.db.filter('enrollments', (e) => e.routeId === r.id && e.semester === sem && e.status !== 'refunded').length) },
          { label: 'Status', html: (r) => r.active ? UI.badge('active', 'Offered') : UI.badge('cancelled', 'Inactive') },
          { label: '', html: (r) => '<a class="btn btn-sm btn-sec" href="#/o/routes/' + r.id + '">Edit</a>' },
        ], routes) + '</div>'
        + '<div class="card"><h2>Buses</h2>' + UI.table([
          { label: 'Bus', html: (b) => esc(b.number) }, { label: 'Route', html: (b) => esc(UI.routeLabel(b.routeId)) }, { label: 'Seats', num: true, html: (b) => String(b.capacity) },
          { label: 'Driver', html: (b) => esc(b.driver || '—') }, { label: '', html: (b) => '<button class="btn btn-sm btn-sec" data-act="edit-bus" data-id="' + b.id + '">Edit</button>' },
        ], buses, 'No buses.') + '</div>';
    },
    actions: {
      'add-route'(el, ctx) {
        UI.modal({
          title: 'Add route', body: routeForm(),
          onSubmit(data, form, close) {
            const r = ctx.app.catalog.saveRoute({ code: data.code, name: data.name, description: data.description, fee: Number(data.fee), active: data.active });
            close(); UI.toast('Route ' + r.code + ' added. Now add its stops.', 'ok'); UI.go('/o/routes/' + r.id);
          },
        });
      },
      'add-bus'(el, ctx) {
        UI.modal({
          title: 'Add bus', body: busForm(ctx.app),
          onSubmit(data, form, close) { ctx.app.catalog.saveBus({ number: data.number, routeId: data.routeId, capacity: Number(data.capacity), driver: data.driver }); close(); UI.toast('Bus added.', 'ok'); UI.refresh(true); },
        });
      },
      'edit-bus'(el, ctx) {
        const b = ctx.app.catalog.bus(el.dataset.id);
        UI.modal({
          title: 'Edit bus ' + b.number, body: busForm(ctx.app, b),
          onSubmit(data, form, close) { ctx.app.catalog.saveBus({ id: b.id, number: data.number, routeId: data.routeId, capacity: Number(data.capacity), driver: data.driver }); close(); UI.toast('Bus saved.', 'ok'); UI.refresh(true); },
        });
      },
    },
  });

  UI.register('/o/routes/:id', {
    role: 'office', title: 'Edit route',
    render(ctx) {
      const { app, params } = ctx;
      const r = app.catalog.route(params.id);
      if (!r) return '<div class="notice n-bad">Route not found. <a href="#/o/routes">Back</a></div>';
      const hist = app.db.filter('feeHistory', (h) => h.routeId === r.id).sort((a, b) => b.at - a.at);
      return '<div class="page-head"><div><p><a href="#/o/routes">← Routes</a></p><h1>' + esc(r.code + ' · ' + r.name) + '</h1></div><div class="actions"><button class="btn" data-act="edit">Edit details / fee</button></div></div>'
        + '<div class="split"><div class="card"><div class="card-head"><h2>Pickup stops</h2></div>'
        + UI.table([
          { label: 'Pickup time', html: (s) => esc(s.pickupTime || '—') }, { label: 'Stop', html: (s) => esc(s.name) },
          { label: '', html: (s) => '<div class="actions"><button class="btn btn-sm btn-sec" data-act="edit-stop" data-id="' + s.id + '">Edit</button><button class="btn btn-sm btn-sec" data-act="del-stop" data-id="' + s.id + '">Remove</button></div>' },
        ], r.stops, 'No stops yet.')
        + '<h3 class="mt">Add stop</h3><form class="inline-form" data-form="stop"><div class="form-error" role="alert" style="flex-basis:100%"></div><div class="field" style="flex:2"><label for="sn">Stop name</label><input id="sn" name="name"></div><div class="field"><label for="sti">Pickup time</label><input id="sti" name="pickupTime" type="time"></div><button class="btn" type="submit">Add stop</button></form></div>'
        + '<div class="stack"><div class="card"><dl class="kv"><dt>Fee per semester</dt><dd>' + money(r.fee) + '</dd><dt>Status</dt><dd>' + (r.active ? 'Offered' : 'Inactive') + '</dd><dt>Description</dt><dd>' + esc(r.description || '—') + '</dd><dt>Fee version</dt><dd>' + r.feeVersion + '</dd></dl></div>'
        + '<div class="card"><h3>Fee change history</h3>' + UI.table([
          { label: 'When', html: (h) => '<span class="small">' + U.fmtDateTime(h.at) + '</span>' }, { label: 'Old', num: true, html: (h) => money(h.oldFee) },
          { label: 'New', num: true, html: (h) => money(h.newFee) }, { label: 'By', html: (h) => esc(h.by) },
        ], hist, 'No changes yet.') + '</div></div></div>';
    },
    forms: {
      stop(data, form, ctx) { ctx.app.catalog.saveStop(ctx.params.id, data); UI.toast('Stop added.', 'ok'); UI.refresh(true); },
    },
    actions: {
      edit(el, ctx) {
        const r = ctx.app.catalog.route(ctx.params.id);
        UI.modal({
          title: 'Edit ' + r.code, body: routeForm(r),
          onSubmit(data, form, close) {
            const before = r.fee;
            ctx.app.catalog.saveRoute({ id: r.id, code: data.code, name: data.name, description: data.description, fee: Number(data.fee), active: data.active });
            close();
            UI.toast(Number(data.fee) !== before ? 'Fee changed from ' + money(before) + ' to ' + money(Number(data.fee)) + '.' : 'Route saved.', 'ok');
            UI.refresh(true);
          },
        });
      },
      'edit-stop'(el, ctx) {
        const s = ctx.app.catalog.stop(ctx.params.id, el.dataset.id);
        UI.modal({
          title: 'Edit stop',
          body: '<form novalidate><div class="form-error" role="alert"></div><div class="field"><label for="esn">Stop name</label><input id="esn" name="name" value="' + esc(s.name) + '"></div><div class="field"><label for="est">Pickup time</label><input id="est" name="pickupTime" type="time" value="' + esc(s.pickupTime || '') + '"></div><div class="actions"><button class="btn" type="submit">Save</button><button class="btn btn-sec" type="button" data-close>Cancel</button></div></form>',
          onSubmit(data, form, close) { ctx.app.catalog.saveStop(ctx.params.id, { id: s.id, name: data.name, pickupTime: data.pickupTime }); close(); UI.toast('Stop saved.', 'ok'); UI.refresh(true); },
        });
      },
      async 'del-stop'(el, ctx) {
        const s = ctx.app.catalog.stop(ctx.params.id, el.dataset.id);
        if (!(await UI.confirm('Remove stop?', 'Remove "' + s.name + '" from this route?', 'Remove', true))) return;
        ctx.app.catalog.removeStop(ctx.params.id, s.id);
        UI.toast('Stop removed.', 'ok'); UI.refresh(true);
      },
    },
  });

  /* ------------------------------- settings ------------------------------ */
  function lateExamples(app, data) {
    const s = app.catalog.settings();
    const trial = Object.assign({}, s, { dueDate: data.dueDate || s.dueDate, lateFee: { type: data.lateType, amount: Number(data.lateAmount) || 0, cap: Number(data.lateCap) || 0, graceDays: Number(data.graceDays) || 0 } });
    if (!U.isYMD(trial.dueDate)) return '<p class="muted">Enter a valid due date.</p>';
    const base = (app.catalog.routes()[0] || { fee: 30000 }).fee;
    return '<table class="small"><thead><tr><th>Paid on</th><th class="num">Late fee</th></tr></thead><tbody>'
      + [0, 1, 3, 7, 15, 30, 60].map((dd) => {
        const day = U.addDaysYMD(trial.dueDate, dd);
        const lf = app.catalog.lateFeeFor(base, U.startOfDay(day) + 12 * 3600000, trial);
        return '<tr><td>' + U.fmtDate(day) + (dd ? ' (+' + dd + ' d)' : ' (due date)') + '</td><td class="num">' + money(lf.lateFee) + '</td></tr>';
      }).join('') + '</tbody></table><p class="small muted mt-s">' + esc(app.catalog.describeLateRule(trial.lateFee)) + ' Example uses a ' + money(base) + ' route fee.</p>';
  }

  UI.register('/o/settings', {
    role: 'office', title: 'Semester & late fee', nav: 'Semester, due date & late fee', navGroup: G_SETUP, navOrder: 31,
    render(ctx) {
      const { app } = ctx;
      const s = app.catalog.settings();
      const lf = s.lateFee;
      const types = app.catalog.LATE_TYPES;
      return '<div class="page-head"><div><h1>Semester, due date &amp; late fee</h1><p>These rules apply to every new fee quote.</p></div></div>'
        + '<form data-form="settings" novalidate><div class="split"><div class="card"><div class="form-error" role="alert"></div>'
        + '<h2>Semester</h2><div class="row"><div class="field"><label for="sc">Semester code</label><input id="sc" name="semesterCode" value="' + esc(s.semesterCode) + '"><div class="hint">Changing the code starts a new semester: everyone must choose a route and pay again.</div></div>'
        + '<div class="field"><label for="sn">Name</label><input id="sn" name="semesterName" value="' + esc(s.semesterName) + '"></div></div>'
        + '<div class="row"><div class="field"><label for="sd">Starts</label><input id="sd" type="date" name="startDate" value="' + esc(s.startDate) + '"></div>'
        + '<div class="field"><label for="ed">Ends</label><input id="ed" type="date" name="endDate" value="' + esc(s.endDate) + '"></div>'
        + '<div class="field"><label for="dd">Fee due date</label><input id="dd" type="date" name="dueDate" value="' + esc(s.dueDate) + '" data-input="preview"></div></div>'
        + '<h2 class="mt">Late-fee rule</h2><div class="row"><div class="field"><label for="lt">Type</label><select id="lt" name="lateType" data-change="preview">' + Object.entries(types).map(([k, l]) => '<option value="' + k + '"' + (k === lf.type ? ' selected' : '') + '>' + esc(l) + '</option>').join('') + '</select></div>'
        + '<div class="field"><label for="la">Amount (Rs, or % for percentage)</label><input id="la" type="number" min="0" name="lateAmount" value="' + lf.amount + '" data-input="preview"></div></div>'
        + '<div class="row"><div class="field"><label for="lc">Maximum late fee (Rs, 0 = no cap)</label><input id="lc" type="number" min="0" name="lateCap" value="' + lf.cap + '" data-input="preview"></div>'
        + '<div class="field"><label for="lg">Grace days after due date</label><input id="lg" type="number" min="0" max="60" name="graceDays" value="' + lf.graceDays + '" data-input="preview"></div></div>'
        + '<button class="btn" type="submit">Save settings</button></div>'
        + '<div class="card"><h2>Preview</h2><div id="lateprev">' + lateExamples(app, { dueDate: s.dueDate, lateType: lf.type, lateAmount: lf.amount, lateCap: lf.cap, graceDays: lf.graceDays }) + '</div>'
        + '<div class="notice n-info small mt">Fee-lock rule: a student\'s total is frozen for 15 minutes when they press "Proceed to payment", so a change you make here never alters an amount a student is in the middle of paying.</div></div></div></form>'
        + '<div class="card mt"><h2>Backup &amp; restore</h2><p class="small muted">Download a complete copy of all data (students, routes, payments, passes, the sandbox gateway ledger). Keep it safe: it contains password hashes and the pass-signing key. Restoring replaces <strong>all</strong> current data.</p>'
        + '<div class="inline-form"><button class="btn btn-sec" type="button" data-act="backup">Download backup</button>'
        + '<div class="field"><label for="bkfile">Restore from backup file</label><input id="bkfile" type="file" accept=".json,application/json"></div>'
        + '<button class="btn btn-danger" type="button" data-act="restore">Restore</button></div></div>';
    },
    inputs: { preview: updatePreview },
    changes: { preview: updatePreview },
    actions: {
      backup(el, ctx) {
        const text = ctx.app.exportBackup();
        UI.download('transport-backup-' + U.toYMD(ctx.app.now()) + '.json', text, 'application/json');
        UI.toast('Backup downloaded (' + Math.round(text.length / 1024) + ' KB).', 'ok');
      },
      async restore(el, ctx) {
        const input = document.getElementById('bkfile');
        const file = input && input.files && input.files[0];
        if (!file) throw new TF.AppError('VALIDATION', 'Choose a backup file first.');
        const text = await file.text();
        if (!(await UI.confirm('Restore backup?', 'All current data will be replaced by the contents of "' + file.name + '". This cannot be undone (download a backup first if unsure).', 'Restore', true))) return;
        const r = ctx.app.importBackup(text);
        UI.toast('Restored backup from ' + U.fmtDateTime(r.createdAt) + ' (' + r.users + ' users, ' + r.payments + ' payments).', 'ok');
        UI.refresh(true);
      },
    },
    forms: {
      async settings(data, form, ctx) {
        const s = ctx.app.catalog.settings();
        if (data.semesterCode.trim().toUpperCase() !== s.semesterCode) {
          if (!(await UI.confirm('Start a new semester?', 'Changing the semester code from ' + s.semesterCode + ' to ' + data.semesterCode.toUpperCase() + ' starts a new semester. Current passes stop being valid and every student must choose a route and pay again.', 'Start new semester', true))) return;
        }
        ctx.app.catalog.updateSettings({
          semesterCode: data.semesterCode, semesterName: data.semesterName, startDate: data.startDate, endDate: data.endDate, dueDate: data.dueDate,
          lateFee: { type: data.lateType, amount: Number(data.lateAmount), cap: Number(data.lateCap), graceDays: Number(data.graceDays) },
        });
        UI.toast('Settings saved.', 'ok');
        UI.refresh(true);
      },
    },
  });
  function updatePreview(el) {
    const form = el.closest('form');
    const box = document.getElementById('lateprev');
    if (form && box) box.innerHTML = lateExamples(UI.app, UI.formData(form));
  }

  /* ------------------------------ violations ----------------------------- */
  UI.register('/o/violations', {
    role: 'office', title: 'Rider reports', nav: 'Rider reports', navGroup: G_STU, navOrder: 22, live: true,
    navBadge: (app) => app.db.filter('violations', (v) => v.status === 'open').length,
    render(ctx) {
      const { app } = ctx;
      const rows = app.db.all('violations').slice().sort((a, b) => (a.status === b.status ? b.at - a.at : a.status === 'open' ? -1 : 1));
      return '<div class="page-head"><div><h1>Students riding without a valid pass</h1><p>Reported by bus staff.</p></div></div><div class="card">' + UI.table([
        { label: 'Report', html: (v) => esc(v.no) }, { label: 'When', html: (v) => '<span class="small">' + U.fmtDateTime(v.at) + '</span>' },
        { label: 'Bus / route', html: (v) => esc((app.catalog.bus(v.busId) || {}).number + ' · ' + ((app.catalog.route(v.routeId) || {}).code || '')) },
        { label: 'Student', html: (v) => v.rollNo ? esc(v.rollNo) + (v.studentName ? '<br><span class="small muted">' + esc(v.studentName) + '</span>' : '<br><span class="small muted">not registered</span>') : '<span class="small">' + esc(v.description) + '</span>' },
        { label: 'Reason', html: (v) => esc(app.passes.VIOLATION_REASONS[v.reason]) + (v.notes ? '<br><span class="small muted">' + esc(v.notes) + '</span>' : '') },
        { label: 'Reported by', html: (v) => esc(v.staffLabel) },
        { label: 'Status', html: (v) => UI.badge(v.status) + (v.resolution ? '<br><span class="small muted">' + esc(v.resolution) + '</span>' : '') },
        { label: '', html: (v) => v.status === 'open' ? '<button class="btn btn-sm btn-sec" data-act="resolve" data-id="' + v.id + '">Resolve</button>' : '' },
      ], rows, 'No reports.') + '</div>';
    },
    actions: {
      resolve(el, ctx) {
        UI.modal({
          title: 'Resolve report',
          body: '<form novalidate><div class="form-error" role="alert"></div><div class="field"><label for="vn">Action taken</label><input id="vn" name="note" placeholder="e.g. Student paid the fee; warning issued"></div><div class="actions"><button class="btn" type="submit">Mark resolved</button><button class="btn btn-sec" type="button" data-close>Cancel</button></div></form>',
          onSubmit(data, form, close) { ctx.app.passes.resolveViolation(el.dataset.id, data.note); close(); UI.toast('Report resolved.', 'ok'); UI.refresh(true); },
        });
      },
    },
  });

  /* -------------------------------- audit -------------------------------- */
  UI.register('/o/audit', {
    role: 'office', title: 'Audit log', nav: 'Audit log', navGroup: G_REP, navOrder: 41,
    render(ctx) {
      const { app, query } = ctx;
      const term = (query.q || '').toLowerCase();
      let rows = app.db.all('audit').slice().reverse();
      if (term) rows = rows.filter((a) => (a.action + ' ' + a.actor + ' ' + JSON.stringify(a.details)).toLowerCase().includes(term));
      const shown = rows.slice(0, 300);
      return '<div class="page-head"><div><h1>Audit log</h1><p>Every important action (logins, fee changes, payments, refunds, pass revocations). Passwords and card numbers are never logged. Showing ' + shown.length + ' of ' + rows.length + '.</p></div></div>'
        + '<div class="card mb"><form class="inline-form" data-form="filter"><div class="field"><label for="aq">Filter</label><input id="aq" name="q" type="search" value="' + esc(query.q || '') + '" placeholder="e.g. FEE_CHANGED, LOGIN_LOCKED, 24K-0001"></div><button class="btn btn-sec" type="submit">Filter</button></form></div>'
        + '<div class="card">' + UI.table([
          { label: 'When', html: (a) => '<span class="small nowrap">' + U.fmtDateTime(a.at) + '</span>' }, { label: 'Action', html: (a) => '<span class="mono small">' + esc(a.action) + '</span>' },
          { label: 'By', html: (a) => esc(a.actor) }, { label: 'Details', html: (a) => '<span class="mono small">' + esc(JSON.stringify(a.details)) + '</span>' },
        ], shown, 'Nothing logged.') + '</div>';
    },
    forms: { filter(data) { UI.go('/o/audit' + qs(data)); } },
  });
})();
